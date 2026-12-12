// T&C Factory — Disconoscimento firma GLS (Brand → Resi e reclami, pacchi "consegnati ma non ricevuti")
//
// Pagina pubblica disconoscimento.html?t=<token della pratica>: il cliente
//   1. vede la spedizione (numero, consegna e firma registrate da GLS)
//   2. scarica la "Dichiarazione autografa per disconoscimento firma" della sede GLS di Lucca già compilata
//      con i suoi dati (azione pdf), la stampa e la firma a mano
//   3. carica il modulo firmato e il documento d'identità (azione carica)
// Al caricamento la funzione manda tutto a GLS (lucca@gls-italy.com, da riccardo@tcfactory.it), segna la
// pratica "inviata a GLS: da rispedire" e conferma al cliente dalla casella del negozio.
// Il cliente non vede mai il nome T&C Factory: solo il negozio.
//
// Va pubblicata con --no-verify-jwt: la chiave è il token della pratica (uuid casuale, uno per pratica).

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { PDFDocument, StandardFonts, rgb, PDFFont, PDFPage } from 'npm:pdf-lib@1.17.1';
import { inviaNuova, type Allegato } from '../_shared/mail.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const GLS_MAIL = 'lucca@gls-italy.com';
const GLS_CASELLA = 'tcfactory';           // a GLS si scrive sempre da riccardo@tcfactory.it
const MAX_FILE = 15 * 1024 * 1024;
const MAX_FILES = 6;
const TIPI_OK = ['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp'];
const FASI_CARICA = ['verifica', 'modulo_inviato'];   // dopo il caricamento il link mostra solo la conferma

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Il tipo del file si decide dai primi byte, non da nome ed etichetta mandati dal browser
function tipoVero(b: Uint8Array): { tipo: string; est: string } | null {
  const ascii = (i: number, n: number) => String.fromCharCode(...b.slice(i, i + n));
  if (ascii(0, 5) === '%PDF-') return { tipo: 'application/pdf', est: 'pdf' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { tipo: 'image/jpeg', est: 'jpg' };
  if (b[0] === 0x89 && ascii(1, 3) === 'PNG') return { tipo: 'image/png', est: 'png' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return { tipo: 'image/webp', est: 'webp' };
  if (ascii(4, 4) === 'ftyp' && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(ascii(8, 4))) return { tipo: 'image/heic', est: 'heic' };
  return null;
}
const pulito = (x: unknown, max = 80) => String(x ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const maiuscole = (s: string) => s.replace(/\b\p{L}/gu, c => c.toUpperCase());
const giorno = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
const ora = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' }) : '';

// Pratica dal token, con ordine, spedizione e negozio
// Il codice arriva in due forme: il token intero (disconoscimento.html?t=…) oppure, dall'indirizzo per negozio
// cs.pngs.it/<negozio>/modulodisconoscimentofirma/<numero ordine>-<codice>, "negozio:numero-codice", dove il codice
// sono i primi 6 caratteri del token: senza, il numero d'ordine da solo non apre nulla.
const BREVE = /^([a-z]{3,30}):([A-Za-z0-9-]{1,20})-([0-9a-f]{6})$/;
async function tokenDaBreve(db: SupabaseClient, t: string): Promise<string | null> {
  const m = t.match(BREVE);
  if (!m) return null;
  const [, negozio, numero, codice] = m;
  const { data: ord } = await db.from('shopify_orders').select('id').eq('store_id', negozio)
    .in('numero', [`#${numero.toUpperCase()}`, numero.toUpperCase()]);
  if (!ord?.length) return null;
  const { data: pr } = await db.from('pratiche').select('token').eq('tipo', 'non_ricevuto').eq('negozio', negozio)
    .in('ordine_id', ord.map((o: Row) => o.id))
    .gte('token', `${codice}00-0000-0000-0000-000000000000`).lte('token', `${codice}ff-ffff-ffff-ffff-ffffffffffff`)
    .order('created_at', { ascending: false }).limit(1);
  return pr?.[0]?.token || null;
}

async function pratica(db: SupabaseClient, codice: string) {
  const token = UUID.test(codice) ? codice : await tokenDaBreve(db, codice);
  if (!token) return null;
  const { data: p } = await db.from('pratiche').select('*').eq('token', token).eq('tipo', 'non_ricevuto').maybeSingle();
  if (!p) return null;
  const [{ data: o }, { data: s }, { data: casella }] = await Promise.all([
    p.ordine_id ? db.from('shopify_orders').select('numero, cliente, indirizzo, store_id').eq('id', p.ordine_id).maybeSingle() : { data: null },
    p.ordine_id ? db.from('spedizioni_tracking').select('numero, stato, consegnata_at, eventi').eq('ordine_id', p.ordine_id).maybeSingle()
      : p.tracking ? db.from('spedizioni_tracking').select('numero, stato, consegnata_at, eventi').eq('numero', p.tracking).limit(1).maybeSingle() : { data: null },
    db.from('mail_caselle').select('*').eq('brand', p.negozio).order('id').limit(1).maybeSingle(),
  ]);
  // Firma registrata da GLS: la nota dell'evento di consegna (codice 906)
  const consegna = (s?.eventi || []).find((e: Row) => String(e.codice) === '906') || null;
  return {
    p: p as Row, ordine: o as Row | null, casella: casella as Row | null,
    tracking: (p.tracking || s?.numero || '') as string,
    consegnata_at: (s?.consegnata_at || consegna?.at || null) as string | null,
    firma: pulito(consegna?.nota, 60),
  };
}
type Pratica = NonNullable<Awaited<ReturnType<typeof pratica>>>;

const negozioNome = (x: Pratica) => x.casella?.nome && x.casella.brand !== 'tcfactory' ? x.casella.nome : '';

// Dati del cliente: quelli scritti nella pagina, altrimenti nome e indirizzo di consegna dell'ordine
function dati(x: Pratica, d: Row = {}) {
  const ind = x.ordine?.indirizzo || {};
  const prov = String(ind.provincia || '');
  return {
    nome: pulito(d.nome, 60) || maiuscole(pulito(x.p.cliente || ind.nome, 60)),
    cf: pulito(d.cf, 16).toUpperCase(),
    nato_a: pulito(d.nato_a, 50),
    nato_il: pulito(d.nato_il, 12),
    citta: pulito(d.citta ?? maiuscole(String(ind.citta || '')), 50),
    prov: pulito(d.prov ?? (prov.length === 2 ? prov.toUpperCase() : ''), 2).toUpperCase(),
    cap: pulito(d.cap ?? ind.cap, 5),
    via: pulito(d.via ?? maiuscole(String(ind.via || '')), 70),
  };
}

// ── Il modulo: "Dichiarazione autografa per disconoscimento firma" della sede GLS di Lucca, ricomposto pulito ──
// Con firma (PNG disegnato col dito sulla pagina): firma e data stampate nel modulo, più la riga che dice come è stato firmato
async function modulo(x: Pratica, d: ReturnType<typeof dati>, firma?: { png: Uint8Array; at: Date }): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Disconoscimento firma ${x.tracking}`);
  const page = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const nero = rgb(0.08, 0.08, 0.1), grigio = rgb(0.45, 0.45, 0.5), blu = rgb(0.05, 0.2, 0.55);
  const L = 70, R = 525;

  const testo = (t: string, x0: number, y: number, f: PDFFont = font, size = 11.5, color = nero) => page.drawText(t, { x: x0, y, size, font: f, color });
  const centrato = (t: string, y: number, f: PDFFont = font, size = 11.5) => testo(t, (595.28 - f.widthOfTextAtSize(t, size)) / 2, y, f, size);
  // Etichetta seguita da un campo con riga: il valore battuto a macchina sopra la riga, oppure riga vuota da scrivere a mano
  function campi(p: PDFPage, y: number, parti: [string, string, number][]) {
    let x0 = L;
    for (const [etichetta, valore, larghezza] of parti) {
      if (etichetta) { testo(etichetta, x0, y); x0 += font.widthOfTextAtSize(etichetta, 11.5) + 6; }
      const fine = larghezza ? Math.min(x0 + larghezza, R) : R;
      p.drawLine({ start: { x: x0, y: y - 3 }, end: { x: fine, y: y - 3 }, thickness: 0.6, color: grigio });
      if (valore) {
        let size = 12;
        while (size > 8 && bold.widthOfTextAtSize(valore, size) > fine - x0 - 6) size -= 0.5;
        testo(valore, x0 + 3, y, bold, size, blu);
      }
      x0 = fine + 10;
    }
  }
  function paragrafo(t: string, y: number, size = 11.5, f: PDFFont = font, lead = 19): number {
    const parole = t.split(' ');
    let riga = '';
    for (const w of parole) {
      const prova = riga ? `${riga} ${w}` : w;
      if (f.widthOfTextAtSize(prova, size) > R - L) { testo(riga, L, y, f, size); y -= lead; riga = w; } else riga = prova;
    }
    if (riga) { testo(riga, L, y, f, size); y -= lead; }
    return y;
  }

  testo('Spett.le GLS', 380, 770, bold, 11);
  testo('Sede di Lucca', 380, 755, font, 11);
  testo(GLS_MAIL, 380, 740, font, 10, grigio);

  centrato('DICHIARAZIONE AUTOGRAFA PER DISCONOSCIMENTO FIRMA', 660, bold, 13);

  let y = 610;
  campi(page, y, [['Io sottoscritto/a', d.nome, 230], ['C.F.', d.cf, 0]]); y -= 34;
  campi(page, y, [['nato/a a', d.nato_a, 250], ['il', d.nato_il, 0]]); y -= 34;
  campi(page, y, [['residente a', d.citta, 280], ['Prov.', d.prov, 0]]); y -= 34;
  campi(page, y, [['C.A.P.', d.cap, 80], [/^(via|viale|piazza|piazzale|corso|largo|vicolo|strada|località|loc\.|contrada|frazione)\b/i.test(d.via) ? 'in' : 'in Via', d.via, 0]]); y -= 46;

  centrato('dichiaro', y, bold, 12); y -= 32;
  y = paragrafo('di non aver ricevuto la merce a me destinata e di disconoscere la firma,', y);
  campi(page, y, [['tracciabile con n° di spedizione', x.tracking, 0]]); y -= 30;
  if (x.consegnata_at || x.firma) {
    y = paragrafo(`(consegna registrata da GLS${x.consegnata_at ? ` il ${giorno(x.consegnata_at)} alle ${ora(x.consegnata_at)}` : ''}${x.firma ? ` con firma «${x.firma}»` : ''})`, y, 10, font, 15);
    y -= 10;
  }
  y = paragrafo('A seguito di opportune verifiche con riscontro del vicinato e/o familiari sono a confermare che la spedizione non è stata ricevuta e non è stata recapitata presso l\'indirizzo indicato per la consegna.', y);

  y -= 60;
  campi(page, y, [['FIRMA', '', 300]]);
  if (firma) {
    const img = await pdf.embedPng(firma.png);
    const h = 52, w = Math.min(260, img.width * h / img.height);
    page.drawImage(img, { x: L + 52, y: y - 4, width: w, height: h });
  }
  y -= 46;
  campi(page, y, [['DATA', firma ? giorno(firma.at.toISOString()) : '', 180]]);
  if (firma) testo(`Compilata e firmata a mano sul touchscreen dal destinatario il ${giorno(firma.at.toISOString())} alle ${ora(firma.at.toISOString())}.`, L, y - 30, font, 9, grigio);

  testo('Allegare copia di un documento d\'identità valido.', L, 90, font, 9.5, grigio);
  return await pdf.save();
}

// ── Caricamento: file nello storage, pratica aggiornata, mail a GLS e conferma al cliente ──
async function carica(db: SupabaseClient, x: Pratica, form: FormData) {
  const p = x.p;

  let moduli = form.getAll('modulo').filter((f): f is File => f instanceof File && f.size > 0);
  const documenti = form.getAll('documento').filter((f): f is File => f instanceof File && f.size > 0);
  const firmaFile = form.get('firma');
  let campiPagina: Row = {};
  try { campiPagina = JSON.parse(String(form.get('dati') || '{}')); } catch { /* campi facoltativi */ }
  const d = dati(x, campiPagina);

  // Firma dal telefono: il modulo lo componiamo noi con i dati scritti e la firma disegnata
  let firmatoTelefono = false;
  if (!moduli.length && firmaFile instanceof File && firmaFile.size > 0) {
    if (firmaFile.size > 2 * 1024 * 1024) return json({ success: false, error: 'Firma non valida, rifalla' }, 400);
    const png = new Uint8Array(await firmaFile.arrayBuffer());
    if (tipoVero(png)?.tipo !== 'image/png') return json({ success: false, error: 'Firma non valida, rifalla' }, 400);
    const manca = [['nome', 'nome e cognome'], ['cf', 'codice fiscale'], ['nato_a', 'luogo di nascita'], ['nato_il', 'data di nascita'],
      ['via', 'indirizzo di residenza'], ['citta', 'città'], ['cap', 'CAP'], ['prov', 'provincia']].filter(([k]) => !String((d as Row)[k] || '').trim()).map(([, l]) => l);
    if (manca.length) return json({ success: false, error: `Manca: ${manca.join(', ')}` }, 400);
    if (!/^[A-Z0-9]{16}$/.test(d.cf)) return json({ success: false, error: 'Il codice fiscale deve avere 16 caratteri' }, 400);
    const bytes = await modulo(x, d, { png, at: new Date() });
    moduli = [new File([bytes], 'modulo.pdf', { type: 'application/pdf' })];
    firmatoTelefono = true;
  }
  if (!moduli.length) return json({ success: false, error: 'Firma il modulo o carica il modulo firmato' }, 400);
  if (!documenti.length) return json({ success: false, error: 'Carica il documento d\'identità' }, 400);
  const tutti = [...moduli.map(f => ['modulo', f] as const), ...documenti.map(f => ['documento', f] as const)];
  if (tutti.length > MAX_FILES) return json({ success: false, error: `Al massimo ${MAX_FILES} file` }, 400);
  const letti: { cosa: string; contenuto: Uint8Array; tipo: string; est: string; dimensione: number }[] = [];
  for (const [cosa, f] of tutti) {
    const nomeFile = pulito(f.name, 60) || 'file';
    if (f.size > MAX_FILE) return json({ success: false, error: `${nomeFile}: il file supera 15 MB` }, 400);
    const contenuto = new Uint8Array(await f.arrayBuffer());
    const vero = tipoVero(contenuto);
    if (!vero || !TIPI_OK.includes(vero.tipo)) return json({ success: false, error: `${nomeFile}: carica un PDF o una foto (JPG, PNG, HEIC)` }, 400);
    letti.push({ cosa, contenuto, ...vero, dimensione: f.size });
  }
  // Prenota il caricamento: due invii insieme (doppio clic) non mandano il modulo due volte a GLS
  const { data: preso } = await db.from('pratiche').update({ fase: 'modulo_firmato', updated_at: new Date().toISOString() })
    .eq('id', p.id).or('fase.is.null,fase.in.(verifica,modulo_inviato)').select('id');
  if (!preso?.length) return json({ success: true, gia: true });
  const annulla = () => db.from('pratiche').update({ fase: p.fase }).eq('id', p.id);

  const file: Row[] = [], allegati: Allegato[] = [];
  const stamp = Date.now();
  for (const [i, { cosa, contenuto, tipo, est, dimensione }] of letti.entries()) {
    const nome = `${cosa === 'modulo' ? 'Disconoscimento firma' : 'Documento identità'} ${x.tracking}${letti.filter(t => t.cosa === cosa).length > 1 ? ` ${i + 1}` : ''}.${est}`;
    const percorso = `${p.id}/${stamp}-${i + 1}-${cosa}.${est}`;
    const { error } = await db.storage.from('disconoscimenti').upload(percorso, contenuto, { contentType: tipo, upsert: false });
    if (error) { await annulla(); return json({ success: false, error: 'Caricamento non riuscito, riprova' }, 500); }
    file.push({ percorso, nome, tipo, dimensione, cosa });
    allegati.push({ nome, tipo, contenuto });
  }
  const caricato_at = new Date().toISOString();
  await db.from('pratiche').update({ modulo: { dati: d, file, caricato_at, firmato_telefono: firmatoTelefono }, fase: 'modulo_firmato', stato: 'aperta', updated_at: caricato_at }).eq('id', p.id);
  await db.from('pratiche_note').insert({ pratica_id: p.id, testo: firmatoTelefono ? `Il cliente ha compilato e firmato il modulo dal telefono e caricato il documento (${file.length} file)` : `Il cliente ha caricato il modulo firmato e il documento (${file.length} file)` });

  // A GLS
  const cliente = d.nome || maiuscole(String(p.cliente || ''));
  const ind = x.ordine?.indirizzo || {};
  const indirizzo = [maiuscole(String(ind.via || '')), [ind.cap, maiuscole(String(ind.citta || ''))].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const consegna = [x.consegnata_at ? `il ${giorno(x.consegnata_at)} alle ${ora(x.consegnata_at)}` : '', x.firma ? `con firma «${x.firma}»` : ''].filter(Boolean).join(' ');
  const oggetto = `Disconoscimento firma - Spedizione ${x.tracking}${p.numero ? ` - rif. ${p.numero}` : ''} - ${cliente}`;
  const testoGls = [
    'Buongiorno,',
    `il destinatario della spedizione ${x.tracking}${p.numero ? ` (rif. ${p.numero})` : ''}, ${cliente}${indirizzo ? `, ${indirizzo}` : ''}, risulta consegnata${consegna ? ` ${consegna}` : ''}, ma dichiara di non aver ricevuto la merce e disconosce la firma.`,
    '',
    'In allegato la dichiarazione autografa di disconoscimento firma e il documento d\'identità del destinatario.',
    'Vi chiediamo di aprire la pratica e di farci sapere l\'esito.',
    '',
    'Grazie,',
  ].join('\n');
  const { data: casellaGls } = await db.from('mail_caselle').select('*').eq('id', GLS_CASELLA).maybeSingle();
  let inviataGls = false, erroreGls = '';
  try {
    if (!casellaGls) throw new Error('casella riccardo@tcfactory.it non trovata');
    // Pratica di prova: la mail "per GLS" arriva a noi
    await inviaNuova(db, casellaGls, p.prova ? casellaGls.indirizzo : GLS_MAIL, 'GLS', p.prova ? `[PROVA] ${oggetto}` : oggetto, testoGls, 'negozio', allegati);
    inviataGls = true;
  } catch (e) {
    erroreGls = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    console.error('Disconoscimento → GLS', p.id, erroreGls);
  }
  const ora_ = new Date().toISOString();
  if (inviataGls) {
    await db.from('pratiche').update({ fase: 'inviato_gls', gls_inviata_at: ora_, stato: 'aperta', updated_at: ora_ }).eq('id', p.id);
    await db.from('pratiche_note').insert({ pratica_id: p.id, testo: p.prova ? 'PROVA: mail "per GLS" e conferma al cliente mandate a riccardo@tcfactory.it' : `Disconoscimento mandato a GLS (${GLS_MAIL}) con il modulo e il documento: ora va rispedito l'ordine` });
  } else {
    await db.from('pratiche_note').insert({ pratica_id: p.id, testo: `Invio a GLS NON riuscito (${erroreGls}): manda tu il modulo a ${GLS_MAIL} dalla scheda` });
  }

  // Conferma al cliente dal negozio: abbiamo il modulo, è partito a GLS, prepariamo la nuova spedizione
  if (x.casella && (p.email || p.prova) && inviataGls) {
    const nome = maiuscole(String(cliente).split(' ')[0] || '');
    const conferma = [
      `Ciao${nome ? ` ${nome}` : ''},`,
      `abbiamo ricevuto il modulo firmato per la spedizione ${x.tracking} e l'abbiamo inviato a GLS per aprire la verifica sulla consegna.`,
      `Intanto prepariamo di nuovo il tuo ordine${p.numero ? ` ${p.numero}` : ''}: ti scriviamo il nuovo tracking appena parte.`,
      '',
      'A presto,',
      negozioNome(x) || x.casella.nome,
    ].join('\n');
    try {
      const { data: noi } = p.prova ? await db.from('mail_caselle').select('indirizzo').eq('id', GLS_CASELLA).maybeSingle() : { data: null };
      await inviaNuova(db, x.casella, p.prova ? noi?.indirizzo : p.email, p.cliente || null, `${p.prova ? '[PROVA] ' : ''}Il tuo ordine ${p.numero || ''}`.trim(), conferma);
    } catch (e) {
      console.error('Disconoscimento → conferma cliente', p.id, e instanceof Error ? e.message : e);
    }
  }
  return json({ success: true, inviata_gls: inviataGls });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ success: false, error: 'Metodo non consentito' }, 405);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    if ((req.headers.get('content-type') || '').includes('multipart/form-data')) {
      const form = await req.formData();
      const x = await pratica(db, String(form.get('t') || ''));
      if (!x) return json({ success: false, error: 'Link non valido' }, 404);
      if (x.p.stato === 'chiusa') return json({ success: false, error: 'Questa pratica è chiusa: scrivici rispondendo alla nostra mail' }, 400);
      return await carica(db, x, form);
    }

    const body = await req.json().catch(() => ({}));
    const x = await pratica(db, String(body.t || ''));
    if (!x) return json({ success: false, error: 'Link non valido' }, 404);

    if (body.azione === 'pdf') {
      if (x.p.stato === 'chiusa') return json({ success: false, error: 'Pratica chiusa' }, 400);
      const bytes = await modulo(x, dati(x, body.dati || {}));
      return new Response(bytes, { headers: { ...cors, 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="Disconoscimento firma ${x.tracking}.pdf"` } });
    }

    // leggi. Pratica chiusa: nessun dato personale, solo l'avviso
    if (x.p.stato === 'chiusa') return json({ success: true, chiusa: true, negozio: negozioNome(x) });
    const d = dati(x);
    return json({
      success: true,
      negozio: negozioNome(x),
      numero: x.p.numero, tracking: x.tracking,
      consegnata_il: x.consegnata_at ? `${giorno(x.consegnata_at)} alle ${ora(x.consegnata_at)}` : null,
      firma: x.firma || null,
      dati: d,
      chiusa: x.p.stato === 'chiusa',
      caricato: !FASI_CARICA.includes(x.p.fase || 'verifica'),
    });
  } catch (e) {
    console.error('Disconoscimento', e);
    return json({ success: false, error: 'Errore, riprova tra poco' }, 500);
  }
});
