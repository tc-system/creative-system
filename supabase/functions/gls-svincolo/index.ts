// T&C Factory — Svincolo di un pacco fermo da GLS, con il clic di una persona (Centro di controllo)
//
// Il cervello legge la risposta del cliente all'avviso di giacenza e propone le istruzioni nel task
// (analisi.svincolo). Una persona le controlla e preme il bottone: questa funzione le manda a GLS
// (labelservice ReleaseShipmentStock) e, se GLS risponde OK, manda al cliente la conferma e
// completa il task. Le spese di riconsegna non vanno mai a nessuno (SpeseAdMittente/Destinatario N).
//
// Conti GLS: le credenziali stanno nei secret <PREFISSO>_SEDE/_CLIENTE/_CONTRATTO/_PASSWORD.
// Si usa il conto che trova la spedizione (spedizioni_tracking.cliente_gls); se non si sa, si
// prova prima quello del negozio e poi l'altro ("Spedizione non trovata" non tocca nessun pacco).
//
// Lo svincolo si manda sempre subito. Se GLS risponde che il pacco non è ancora in giacenza (si apre anche
// il giorno lavorativo dopo «indirizzo errato» o la consegna fallita) va in coda (svincolo.stato "in_coda")
// e lo rimanda tracking-check appena la giacenza compare nel tracking. Se il pacco è già ripartito o consegnato non si manda.
// Mandato uno svincolo (o messo in coda), gli altri task di svincolo dello stesso pacco si chiudono.
//
// Fase di prova fino a venerdì 13/11/2026: parte con il clic di una persona, oppure come
// automazione di claude (x-sync-key, chiamata dal database) sui task che l'utente gli affida.
// Va pubblicata con --no-verify-jwt: il controllo di chi chiama lo fa lei.

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaRisposta } from '../_shared/mail.ts';
import { numeriNostri, primoCellulare } from '../_shared/telefoni.ts';

const CONTI: Record<string, string> = { '2067': 'GLS_TCFACTORY', '5456': 'GLS_BIENJUGADO' };
const CONTO_NEGOZIO: Record<string, string> = { bienjugado: '5456' };
const URL_GLS = 'https://labelservice.gls-italy.com/ilswebservice.asmx/ReleaseShipmentStock';

// Scelta del cliente → TipoSvincolo GLS
const TIPI: Record<string, { tipo: number; label: string }> = {
  riconsegna: { tipo: 1, label: 'Riconsegna allo stesso indirizzo' },
  riconsegna_preavviso: { tipo: 1, label: 'Riconsegna con telefonata del corriere' },
  altro_indirizzo: { tipo: 2, label: 'Consegna a un altro indirizzo' },
  reso_mittente: { tipo: 3, label: 'Reso al mittente' },
  ritiro_sede: { tipo: 7, label: 'Ritiro alla sede GLS' },
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

// Giacenza ripetuta: almeno due giorni con consegna fallita o giacenza, oppure già svincolata una volta.
// In quel caso il corriere telefona sempre prima di passare (regola dell'utente, 2026-11-10).
const FALLITA = ['1', '7', '66', '68'];
async function giacenzaRipetuta(db: SupabaseClient, tracking: string) {
  const [{ data: sp }, { count }] = await Promise.all([
    db.from('spedizioni_tracking').select('eventi').eq('numero', tracking).maybeSingle(),
    db.from('automazione_esecuzioni').select('id', { count: 'exact', head: true }).eq('nome', 'svincolo-gls').eq('stato', 'ok').eq('riepilogo->>tracking', tracking),
  ]);
  const giorni = new Set((sp?.eventi || []).filter((e: Row) => FALLITA.includes(String(e.codice))).map((e: Row) => String(e.at).slice(0, 10)));
  return giorni.size >= 2 || (count ?? 0) > 0;
}

// Cosa dice lo storico GLS: giacenza aperta, in attesa che GLS la apra, ripartita o consegnata
const IN_GIACENZA = /giacenza|attesa di istruzioni/i;
async function statoPacco(db: SupabaseClient, tracking: string): Promise<'giacenza' | 'attesa' | 'ripartita' | 'consegnata' | 'rientro' | 'sconosciuto'> {
  const { data: sp } = await db.from('spedizioni_tracking').select('eventi, stato').eq('numero', tracking).maybeSingle();
  const e = (sp?.eventi || [])[0];
  if (!e) return 'sconosciuto';
  const cod = String(e.codice || '');
  if (sp?.stato === 'consegnata' || cod === '906') return 'consegnata';
  if (cod === '29' || /restituito la spedizione al mittente|rientro al mittente|returned the shipment/i.test(e.stato || '')) return 'rientro';
  if (cod === '66' || IN_GIACENZA.test(e.stato || '')) return 'giacenza';
  if (['1', '7', '68'].includes(cod) || /indirizzo errato|consegna non|tentativo/i.test(e.stato || '')) return 'attesa';
  if (['902', '903', '904', '905'].includes(cod)) return 'ripartita';
  return 'sconosciuto';
}

// Gli altri task di svincolo aperti per lo stesso pacco (ogni mail del cliente ne crea uno): si chiudono
async function chiudiDoppioni(db: SupabaseClient, tracking: string, tenuto: string, perche: string) {
  const { data: altri } = await db.from('tasks').select('id').eq('analisi->svincolo->>tracking', tracking).neq('id', tenuto)
    .not('stato', 'in', '(completato,non_completato)').not('analisi->svincolo->>stato', 'in', '(inviato,in_coda,in_invio)');
  for (const a of altri || []) await db.from('tasks').update({ stato: 'completato', motivo: `Chiuso da solo: ${perche}` }).eq('id', a.id);
  return (altri || []).length;
}

// Il telefono del cliente, se lo abbiamo da qualche parte: ordine, altri suoi ordini, mail del task
async function trovaTelefono(db: SupabaseClient, sv: Row, mailId: string | null) {
  const cifre = (t: unknown) => String(t || '').replace(/[^\d+]/g, '');
  const { data: ordine } = await db.from('shopify_orders').select('telefono, email').eq('store_id', sv.negozio).eq('numero', sv.ordine).maybeSingle();
  if (cifre(ordine?.telefono).length >= 6) return cifre(ordine!.telefono);
  if (ordine?.email) {
    const { data: altri } = await db.from('shopify_orders').select('telefono').ilike('email', ordine.email).not('telefono', 'is', null).limit(1);
    if (cifre(altri?.[0]?.telefono).length >= 6) return cifre(altri![0].telefono);
  }
  const { data: mailTask } = mailId ? await db.from('mail_messaggi').select('da_email').eq('id', mailId).maybeSingle() : { data: null };
  const indirizzi = [...new Set([ordine?.email, mailTask?.da_email].filter(Boolean).map(e => String(e).toLowerCase()))];
  // Memoria del cliente: il telefono dato in una mail precedente
  const { data: ricordi } = indirizzi.length ? await db.from('clienti_memoria').select('telefono').in('email', indirizzi) : { data: [] };
  const ricordato = (ricordi || []).map(r => cifre(r.telefono)).find(t => t.length >= 6);
  if (ricordato) return ricordato;
  // Tutte le mail del cliente, dalla più recente: modulo contatti, firme, risposte
  for (const email of indirizzi) {
    const { data: mail } = await db.from('mail_messaggi').select('testo, testo_citato').eq('direzione', 'in').ilike('da_email', email)
      .order('ricevuto_at', { ascending: false }).limit(20);
    // Prima quello che ha scritto il cliente, poi le mail precedenti citate nelle sue risposte
    const testi = [...(mail || []).map(m => m.testo), ...(mail || []).map(m => m.testo_citato)];
    const trovato = primoCellulare(testi, await numeriNostri(db));
    if (trovato) return trovato;
  }
  return '';
}

const xml = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const taglia = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// Primo giorno lavorativo dopo oggi (ora di Roma), nel formato GG/MM/AA che vuole GLS
// Prossimi giorni lavorativi (gg/mm/aa) da domani: GLS a volte vuole una data più avanti
// (es. istruzioni date in un festivo), quindi se rifiuta la data si prova la successiva.
// dal (AAAA-MM-GG): il giorno chiesto dal cliente; se è festivo o già passato si parte dal primo utile dopo.
async function prossimiLavorativi(db: SupabaseClient, quanti = 6, dal = '') {
  const oggi = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
  const d = new Date(`${oggi}T12:00:00Z`);
  const giorni: string[] = [];
  for (let i = 0; i < 45 && giorni.length < quanti; i++) {
    d.setUTCDate(d.getUTCDate() + 1);
    const iso = d.toISOString().slice(0, 10);
    if (iso < dal) continue;
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    const { data: festivo } = await db.rpc('tc_festivo', { p: iso });
    if (!festivo) giorni.push(`${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`);
  }
  if (!giorni.length) throw new Error('Nessun giorno lavorativo trovato');
  return giorni;
}

// Dopo lo svincolo GLS mostra ancora "in giacenza" finché il deposito non rimette in consegna il
// pacco: la spedizione si segna svincolata e il task della giacenza si chiude. Se dopo lo svincolo
// GLS registra un nuovo problema, tracking-check lo riapre.
async function segnaSvincolata(db: SupabaseClient, tracking: string, tipo: string, at: string) {
  const { data: sp } = await db.from('spedizioni_tracking').update({ svincolata_at: at, svincolo_tipo: tipo })
    .eq('numero', tracking).select('ordine_id');
  for (const s of sp || []) {
    const giorno = new Date(at).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit' });
    await db.from('tasks').update({ stato: 'completato', motivo: `Chiuso da solo: svincolata il ${giorno} (${tipo.toLowerCase()}), si aspetta che GLS riparta` })
      .eq('fonte_rif->>evento_id', `consegna:${s.ordine_id}`).not('stato', 'in', '(completato,non_completato)');
  }
}

function credenziali(cli: string) {
  const p = CONTI[cli];
  const c = p && {
    sede: Deno.env.get(`${p}_SEDE`) || 'LU', cliente: Deno.env.get(`${p}_CLIENTE`) || cli,
    contratto: Deno.env.get(`${p}_CONTRATTO`) || cli, password: Deno.env.get(`${p}_PASSWORD`) || '',
  };
  return c && c.password ? c : null;
}

async function chiamaGls(cli: string, dati: Row) {
  const c = credenziali(cli);
  if (!c) return { esito: 'senza_credenziali', testo: `Mancano le credenziali GLS del codice cliente ${cli}` };
  const nuovo = dati.tipo === 2;
  const corpo = `<Info><SedeGls>${xml(c.sede)}</SedeGls><CodiceClienteGls>${xml(c.cliente)}</CodiceClienteGls><PasswordClienteGls>${xml(c.password)}</PasswordClienteGls>` +
    `<ReleaseShipmentStock><CodiceContrattoGls>${xml(c.contratto)}</CodiceContrattoGls><NumeroSpedizione>${xml(dati.tracking)}</NumeroSpedizione>` +
    `<TipoSvincolo>${dati.tipo}</TipoSvincolo><TelefonoCliente></TelefonoCliente>` +
    `<ConPreavvisoTelefonico>${dati.preavviso ? 'S' : ''}</ConPreavvisoTelefonico><TelefonoDestinatario>${xml(dati.preavviso ? dati.telefono : '')}</TelefonoDestinatario>` +
    `<AnnullandoCAssegno></AnnullandoCAssegno><VariandoCAssegno></VariandoCAssegno><NuovoImportoCAssegno></NuovoImportoCAssegno>` +
    `<VariandoInPortoFranco></VariandoInPortoFranco><VariandoInPortoAssegnato></VariandoInPortoAssegnato>` +
    `<SpeseAdMittente>N</SpeseAdMittente><SpeseAdDestinatario>N</SpeseAdDestinatario>` +
    `<DataRiconsegna>${xml(dati.data)}</DataRiconsegna><Note>${xml(dati.note)}</Note>` +
    `<CognomeNome>${xml(nuovo ? dati.nome : '')}</CognomeNome><NuovoIndirizzo>${xml(nuovo ? dati.via : '')}</NuovoIndirizzo>` +
    `<NuovaLocalita>${xml(nuovo ? dati.citta : '')}</NuovaLocalita><NuovoZipcode>${xml(nuovo ? dati.cap : '')}</NuovoZipcode>` +
    `<NuovaProvincia>${xml(nuovo ? dati.provincia : '')}</NuovaProvincia></ReleaseShipmentStock></Info>`;
  const res = await fetch(URL_GLS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ XMLInfoReleaseShipmentStock: corpo }),
    signal: AbortSignal.timeout(60_000),
  });
  const testo = (await res.text()).replaceAll(c.password, '***');
  const svincolo = testo.match(/<Svincolo>([\s\S]*?)<\/Svincolo>/)?.[1]?.trim();
  const errore = testo.match(/<DescrizioneErrore>([\s\S]*?)<\/DescrizioneErrore>/)?.[1]?.trim();
  if (svincolo && /^ok$/i.test(svincolo)) return { esito: 'ok', testo: svincolo };
  if (svincolo && /non trovata/i.test(svincolo)) return { esito: 'non_trovata', testo: svincolo };
  return { esito: 'errore', testo: svincolo || errore || `Risposta GLS non riconosciuta (HTTP ${res.status})` };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const auth = req.headers.get('Authorization') || '';
  const syncKey = Deno.env.get('SHOPIFY_SYNC_KEY');
  const automazione = !!syncKey && req.headers.get('x-sync-key') === syncKey;   // claude, dal database
  let me: Row | null = automazione ? { nickname: 'claude', is_admin: true } : null;
  if (!me) {
    const { data: caller } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
    if (!caller?.user) return fail('Accesso richiesto', 401);
    const { data: u } = await db.from('app_users').select('nickname, is_admin').eq('auth_id', caller.user.id).maybeSingle();
    if (!u) return fail('Accesso riservato allo staff', 403);
    me = u;
  }

  let body: Row;
  try { body = await req.json(); } catch { return fail('Richiesta non valida'); }
  const { data: task } = await db.from('tasks').select('id, assegnato_a, mail_id, macroarea, bozza_risposta, analisi, risposta_inviata_at').eq('id', body.task_id || '').maybeSingle();
  if (!task) return fail('Task non trovato', 404);
  if (!me!.is_admin && task.assegnato_a && task.assegnato_a !== me!.nickname) return fail(`Il task è assegnato a ${task.assegnato_a}`, 403);
  const sv = task.analisi?.svincolo;
  if (!sv?.tracking) return fail('Questo task non ha istruzioni per GLS');
  if (sv.stato === 'inviato') return fail('Le istruzioni sono già state mandate a GLS');
  // Dalla coda (tracking-check, giacenza aperta) si riprendono le scelte salvate quando è stato messo in coda
  if (body.dalla_coda) {
    if (sv.stato !== 'in_coda' || !sv.in_coda) return fail('Questo svincolo non è in coda');
    body = { ...sv.in_coda, task_id: task.id, dalla_coda: true };
  }

  const scelta = TIPI[body.scelta] ? body.scelta : '';
  if (!scelta) return fail('Scegli cosa fare del pacco');
  const { tipo, label } = TIPI[scelta];
  // Telefono sempre, se lo abbiamo; preavviso se richiesto o se la giacenza si è ripetuta
  const telefono = (String(body.telefono || '').replace(/[^\d+]/g, '') || await trovaTelefono(db, sv, task.mail_id)).slice(0, 15);
  const ripetuta = tipo <= 2 && await giacenzaRipetuta(db, sv.tracking);
  const haTelefono = telefono.replace(/\D/g, '').length >= 6;
  const preavviso = tipo <= 2 && (scelta === 'riconsegna_preavviso' || body.preavviso === true || ripetuta) && haTelefono;
  if ((scelta === 'riconsegna_preavviso' || body.preavviso === true) && !haTelefono) return fail('Per la telefonata del corriere serve il numero del cliente');
  const dati: Row = {
    // Senza telefonata del corriere il numero del cliente va comunque nelle note, in testa
    tracking: sv.tracking, tipo, preavviso, telefono, ripetuta,
    note: taglia(!preavviso && haTelefono && !String(body.note || '').includes(telefono) ? `Tel ${telefono}. ${body.note || ''}` : body.note, 65),
    nome: taglia(body.nome, 20), via: taglia(body.via, 30), citta: taglia(body.citta, 30),
    cap: taglia(body.cap, 10), provincia: taglia(body.provincia, 2).toUpperCase(),
    data: '',
  };
  if (tipo === 2 && !dati.provincia) dati.provincia = (await db.rpc('tc_provincia', { p_cap: dati.cap, p_citta: dati.citta })).data || '';
  if (tipo === 2 && !(dati.nome && dati.via && dati.citta && dati.cap && dati.provincia)) return fail('Per un altro indirizzo servono nome, via, CAP, città e provincia');
  // Svincolo nato da una mail: la risposta parte sempre. Senza testo si usa la bozza, e senza bozza una conferma semplice
  let testo = String(body.testo || '').trim();
  if (!testo && task.mail_id && !task.risposta_inviata_at) {
    testo = String(task.bozza_risposta || '').trim();
    if (!testo && (task.analisi?.lingua || 'it') === 'it') {
      const { data: negozio } = await db.from('shopify_stores').select('nome').eq('id', sv.negozio || task.macroarea || '').maybeSingle();
      const cosa: Record<string, string> = {
        riconsegna: 'di riconsegnare il pacco al tuo indirizzo', riconsegna_preavviso: 'di riconsegnare il pacco al tuo indirizzo, con una telefonata prima di passare',
        altro_indirizzo: `di consegnare il pacco a questo indirizzo: ${dati.via}, ${dati.cap} ${dati.citta} (${dati.provincia})`,
        ritiro_sede: 'di tenere il pacco in sede per il ritiro', reso_mittente: 'di rimandarci il pacco',
      };
      testo = `Ciao,\nabbiamo chiesto a GLS ${cosa[scelta]}${sv.ordine ? ` (ordine ${sv.ordine})` : ''}.\n\nA presto,\n${negozio?.nome || ''}`.trim();
    }
  }
  if (testo && /\[[^\]\n]{2,300}\]|\{\{[^}\n]*\}\}|<[A-Z_ ]{3,}>/.test(testo)) return fail('La conferma contiene ancora un segnaposto tra parentesi quadre');

  // Prenota: due clic o due persone non mandano due volte le istruzioni
  // Prenota: due clic o due persone non mandano due volte le istruzioni. Un invio interrotto a metà
  // (in_invio da più di 3 minuti) non blocca: si può riprovare.
  if (sv.stato === 'in_invio' && sv.in_invio_at && Date.now() - Date.parse(sv.in_invio_at) < 180_000) return fail('Le istruzioni sono già in invio');
  const { data: prenotato } = await db.from('tasks').update({ analisi: { ...task.analisi, svincolo: { ...sv, stato: 'in_invio', in_invio_at: new Date().toISOString() } } })
    .eq('id', task.id).neq('analisi->svincolo->>stato', 'inviato').select('id');
  if (!prenotato?.length) return fail('Le istruzioni sono già state mandate');

  // Si prova sempre subito: il tracking resta indietro rispetto a GLS, che spesso ha già aperto la giacenza.
  // In coda solo se GLS risponde che non è in giacenza; niente svincolo se il pacco è già ripartito o consegnato
  const metti = async (stato: string, extra: Row) => { await db.from('tasks').update({ analisi: { ...task.analisi, svincolo: { ...sv, stato, ...extra } } }).eq('id', task.id); };
  const inCoda = async (motivo: string) => {
    await metti('in_coda', { in_coda: { ...body, testo, dalla_coda: undefined }, in_coda_at: new Date().toISOString(), in_coda_da: me!.nickname, errore: null, motivo_coda: motivo });
    await chiudiDoppioni(db, sv.tracking, task.id, `svincolo di ${sv.tracking} già in coda in un altro task`).catch(() => 0);
    return reply({ success: true, in_coda: true, messaggio: `GLS non ha ancora aperto la giacenza: lo svincolo parte da solo appena la apre (di solito il giorno lavorativo dopo), con la risposta al cliente.` });
  };
  const pacco = await statoPacco(db, sv.tracking);
  const inutile: Record<string, string> = {
    consegnata: 'Il pacco risulta già consegnato: lo svincolo non serve.',
    ripartita: 'GLS ha già rimesso in consegna il pacco: lo svincolo non serve. Se il cliente aveva chiesto altro, scrivigli.',
    rientro: 'GLS ha già rimandato il pacco indietro (rientro al mittente): lo svincolo non è più possibile. Quando rientra, rispediscilo all\'indirizzo che ha dato il cliente.',
  };
  if (inutile[pacco]) {
    await metti('da_approvare', { errore: inutile[pacco] });
    return fail(inutile[pacco], 409);
  }

  // Fino a 6 giorni lavorativi; se GLS li rifiuta tutti, senza data (la sceglie GLS)
  const dal = /^\d{4}-\d{2}-\d{2}$/.test(String(body.data || '')) ? String(body.data) : '';
  const date = tipo <= 2 ? [...await prossimiLavorativi(db, 6, dal), ''] : [''];
  const conti = [...new Set([sv.cliente_gls, CONTO_NEGOZIO[sv.negozio] || '2067', ...Object.keys(CONTI)].filter(c => c && CONTI[c]))];
  let r: Row = { esito: 'errore', testo: 'Nessun conto GLS' }, conto = '';
  for (const cli of conti) {
    for (const data of date) {
      dati.data = data;
      try { r = await chiamaGls(cli, dati); } catch (e) { r = { esito: 'errore', testo: e instanceof Error ? e.message : String(e) }; }
      if (!(r.esito === 'errore' && /prima data utile/i.test(r.testo))) break;
    }
    conto = cli;
    if (r.esito !== 'non_trovata' && r.esito !== 'senza_credenziali') break;
  }
  const registro = (stato: string, output: string) => db.from('automazione_esecuzioni').insert({
    nome: 'svincolo-gls', stato, fine: new Date().toISOString(),
    riepilogo: { ordine: sv.ordine, tracking: sv.tracking, tipo: label, da: me!.nickname },
    output: `${sv.ordine} · ${sv.tracking} · ${label} · conto ${conto} · ${output}`.slice(0, 2000),
  });

  if (r.esito !== 'ok' && /non e'? in giacenza/i.test(r.testo) && !body.dalla_coda) {
    await registro('saltato', `in coda: ${r.testo}`);
    return await inCoda(r.testo);
  }
  if (r.esito !== 'ok') {
    await db.from('tasks').update({ analisi: { ...task.analisi, svincolo: { ...sv, stato: body.dalla_coda ? 'in_coda' : 'da_approvare', errore: r.testo } } }).eq('id', task.id);
    await registro('errore', r.testo);
    return fail(`GLS non ha accettato le istruzioni: ${r.testo}`, 502);
  }

  const inviato = {
    ...sv, ...dati, scelta, stato: 'inviato', cliente_gls: conto, tipo_label: label,
    inviato_at: new Date().toISOString(), inviato_da: me!.nickname, errore: null,
  };
  await db.from('tasks').update({ analisi: { ...task.analisi, svincolo: inviato } }).eq('id', task.id);
  await registro('ok', 'OK');
  await segnaSvincolata(db, sv.tracking, label, inviato.inviato_at).catch(e => console.error('Spedizione svincolata', sv.tracking, e));
  await chiudiDoppioni(db, sv.tracking, task.id, `svincolo di ${sv.tracking} già mandato a GLS (${label.toLowerCase()})`).catch(e => console.error('Doppioni', e));

  // Conferma al cliente nella stessa conversazione, poi il task è fatto
  let conferma = 'non richiesta';
  if (testo && task.mail_id && !task.risposta_inviata_at) {
    const { data: lock } = await db.from('tasks').update({ risposta_inviata_at: new Date().toISOString() }).eq('id', task.id).is('risposta_inviata_at', null).select('id');
    if (lock?.length) {
      try {
        const { data: mail } = await db.from('mail_messaggi').select('*').eq('id', task.mail_id).maybeSingle();
        const { data: casella } = mail ? await db.from('mail_caselle').select('*').eq('id', mail.casella_id).maybeSingle() : { data: null };
        if (!mail?.da_email || !casella) throw new Error('mail d\'origine non trovata');
        // Col clic firma chi l'ha mandata; quando partirà da solo, la firma del negozio
        await inviaRisposta(db, casella, mail, testo, automazione || !me?.nickname ? 'negozio' : { persona: me.nickname });
        await db.from('tasks').update({ bozza_risposta: testo }).eq('id', task.id);
        conferma = 'inviata';
      } catch (e) {
        await db.from('tasks').update({ risposta_inviata_at: null }).eq('id', task.id);
        conferma = `non inviata: ${e instanceof Error ? e.message : e}`;
      }
    }
  }
  if (conferma !== 'non richiesta' && conferma.startsWith('non inviata')) return reply({ success: true, conferma, completato: false });

  if (automazione) {
    await db.from('tasks').update({ stato: 'completato', assegnato_a: 'claude' }).eq('id', task.id);
  } else {
    const utente = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: auth } },
    });
    await utente.rpc('tc_task_stato', { p_id: task.id, p_stato: 'completato' });
  }
  return reply({ success: true, conferma, completato: true });
});
