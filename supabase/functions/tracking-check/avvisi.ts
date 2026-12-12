// T&C Factory — Avvisi di spedizione ai clienti (sql/avvisi-spedizione.sql)
//
// Dal tracking GLS letto da tracking-check, una mail per spedizione e per tipo, dalla casella del negozio:
//   in-consegna    GLS 905 «consegna prevista oggi», la mattina (7-17)
//   mancata        GLS 1 (assente), 77 (non consegnato oggi), 8 (chiuso per turno)
//   gls-point      GLS 80 «disponibile al GLS Point», col punto scritto da GLS
//   fermo          nessuna scansione nuova da 3 giorni lavorativi, senza altri problemi
//   consegna-terzi consegnato e firmato da un altro nome: il giorno dopo, «se non lo trovi scrivici»
// Modo in automazioni_impostazioni: prova = non parte, il testo va nel registro delle automazioni;
// automatica = parte; spenta = niente. Le mail partono dalle 8 alle 20 (in-consegna dalle 7 alle 17).
// Mai il nome T&C Factory: firma col nome del negozio.

import { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaNuova } from '../_shared/mail.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
type Evento = { at: string; luogo: string; stato: string; nota: string; codice?: string };

export const TIPI_AVVISO = ['in-consegna', 'mancata', 'gls-point', 'fermo', 'consegna-terzi'] as const;
type Tipo = typeof TIPI_AVVISO[number];

const PUNTO_RITIRO = /click|point|shop|locker|parcel|punto|ritiro|tabacch|edicol|cartoler|inpost|fermopoint|kipoint|\bbar\b|\bstore\b/i;
const maiuscola = (s: string) => s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s;
const ora = () => Number(new Date().toLocaleString('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hour12: false }));
const giorno = (iso: string | Date) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
const fmtData = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', weekday: 'long', day: 'numeric', month: 'long' });
const senzaAccenti = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export type Avvisi = { modi: Map<string, string>; registro: Map<Tipo, string[]>; errori: number };

export async function preparaAvvisi(db: SupabaseClient): Promise<Avvisi> {
  const { data } = await db.from('automazioni_impostazioni').select('nome, modo').in('nome', TIPI_AVVISO.map(t => `avviso-${t}`));
  return { modi: new Map((data || []).map((r: Row) => [r.nome, r.modo])), registro: new Map(), errori: 0 };
}

const modo = (a: Avvisi, t: Tipo) => a.modi.get(`avviso-${t}`) || 'prova';
// Chiave in spedizioni_tracking.avvisi (con _ al posto di -, per i filtri sul JSON)
const chiave = (t: string) => t.replace(/-/g, '_');

// Il tipo di avviso che serve ora per questa spedizione (o null)
async function tipoDa(db: SupabaseClient, s: Row, esito: Row, eventi: Evento[] | null, gia: Row): Promise<{ tipo: Tipo; ev: Evento } | null> {
  const ev = eventi?.[0];
  if (!ev) return null;
  const c = String(ev.codice || '');
  const oggi = giorno(new Date());
  const h = ora();
  if (c === '905' && giorno(ev.at) === oggi && h >= 7 && h < 17 && !gia.in_consegna) return { tipo: 'in-consegna', ev };
  if (h < 8 || h >= 20) return null;
  if (['1', '77', '8'].includes(c) && Date.now() - new Date(ev.at).getTime() < 36 * 3600e3 && !gia.mancata) return { tipo: 'mancata', ev };
  if (c === '80' && ev.nota && Date.now() - new Date(ev.at).getTime() < 4 * 86400e3 && !gia.gls_point) return { tipo: 'gls-point', ev };
  if (['in_viaggio', 'ritardo'].includes(esito.stato) && !/LU86|non ancora ritirata/i.test(esito.problema || '') && !gia.fermo
      && !['909', '906', '80', '907'].includes(c) && Date.now() - new Date(ev.at).getTime() > 3 * 86400e3) {
    const { data: g } = await db.rpc('tc_giorni_lavorativi', { p_da: giorno(ev.at), p_a: oggi });
    if ((g ?? 0) >= 3) return { tipo: 'fermo', ev };
  }
  return null;
}

// Firmato da un'altra persona: nessuna parola del nome del cliente nella firma
function firmaDiAltri(firma: string, cliente: string) {
  const f = senzaAccenti(firma);
  if (!f.trim()) return false;
  const parole = senzaAccenti(cliente).split(/[^a-z]+/).filter(p => p.length >= 3);
  return !parole.some(p => f.includes(p));
}

// Punto GLS come lo scrive GLS («Nome - Via x, 12/0 - 20024 - Città - (Mi)») → nome e indirizzo leggibili
const maiuscole = (s: string) => s.toLowerCase().replace(/(^|[\s'(/-])([a-zà-ù])/g, (_, a, b) => a + b.toUpperCase())
  .replace(/(?<=\S\s)(Dell'|Dall'|Sull'|Nell'|D'|Del|Della|Delle|Dei|Degli|Di|De|Da|Dal|Dalla|In|San) ?(?=\S)/g, (m) => /^San/.test(m) ? m : m.toLowerCase());
function puntoGls(nota: string): string[] {
  const p = nota.split(/\s+-\s+/).map(x => x.trim()).filter(Boolean);
  if (p.length < 4) return [nota];
  const pr = (p.find(x => /^\(\w{2}\)$/.test(x)) || '').replace(/[()]/g, '').toUpperCase();
  const cap = p.find(x => /^\d{5}$/.test(x)) || '';
  const iCap = p.indexOf(cap);
  const via = maiuscole(p.slice(1, iCap > 1 ? iCap : 2).join(' ')).replace(/\/0\b/, '').replace(/,\s*/g, ' ');
  const citta = iCap >= 0 ? maiuscole(p[iCap + 1] || '') : '';
  return [p[0], `${via}, ${[cap, citta].filter(Boolean).join(' ')}${pr ? ` (${pr})` : ''}`];
}

function testo(tipo: Tipo, x: { nome: string; ordine: string; tracking: string; url: string | null; ev: Evento; firma: string; negozio: string }) {
  const saluto = x.nome ? `Ciao ${x.nome},` : 'Ciao,';
  const link = [x.tracking, ...(x.url ? [x.url] : [])];
  const chiusura = ['', 'Grazie,', x.negozio];
  switch (tipo) {
    case 'in-consegna': return {
      oggetto: `Oggi ti arriva l'ordine ${x.ordine}`,
      testo: [saluto, `oggi il corriere GLS consegna il tuo ordine ${x.ordine}.`, '', 'Puoi seguire la consegna qua:', ...link,
        '', 'Se oggi non sei a casa, rispondi a questa mail con le indicazioni per il corriere (citofono, interno, orari).', ...chiusura].join('\n'),
    };
    case 'mancata': {
      const come = x.ev.codice === '1'
        ? ['GLS ti ha mandato una mail o un SMS per prenotare la nuova consegna: prenotala entro 3 giorni lavorativi, così il pacco non va in giacenza.']
        : x.ev.codice === '8'
          ? ['Il corriere ha trovato chiuso: riproverà il giorno lavorativo successivo.']
          : ['Il corriere riproverà il primo giorno lavorativo disponibile.'];
      return {
        oggetto: `Il corriere non è riuscito a consegnare l'ordine ${x.ordine}`,
        testo: [saluto, `oggi il corriere GLS è passato per consegnare il tuo ordine ${x.ordine}, ma non è riuscito a consegnarlo.`, '', ...come, '',
          'Se vuoi darci indicazioni per il corriere (citofono, interno, nome sul campanello, orari in cui sei a casa), rispondi a questa mail.',
          '', 'Puoi seguire la spedizione qua:', ...link, ...chiusura].join('\n'),
      };
    }
    case 'gls-point': return {
      oggetto: `Il tuo ordine ${x.ordine} ti aspetta al GLS Point`,
      testo: [saluto, `il tuo ordine ${x.ordine} è disponibile per il ritiro presso il GLS Point:`, ...puntoGls(x.ev.nota), '',
        'Ritiralo appena puoi: dopo alcuni giorni il pacco non è più disponibile al punto e torna indietro.', '', 'Lo trovi anche qua:', ...link, ...chiusura].join('\n'),
    };
    case 'fermo': return {
      oggetto: `Aggiornamento sulla spedizione dell'ordine ${x.ordine}`,
      testo: [saluto, `ti scriviamo perché il pacco del tuo ordine ${x.ordine} risulta fermo sul tracking GLS da qualche giorno: l'ultimo aggiornamento è di ${fmtData(x.ev.at)}.`, '',
        'Lo stiamo seguendo e ti scriviamo appena si muove. Puoi controllare anche tu qua:', ...link, ...chiusura].join('\n'),
    };
    case 'consegna-terzi': {
      const punto = PUNTO_RITIRO.test(x.firma);
      return {
        oggetto: `Il tuo ordine ${x.ordine} è stato consegnato`,
        testo: [saluto, punto
          ? `GLS ci segnala che ${fmtData(x.ev.at)} ha lasciato il tuo ordine ${x.ordine} presso: ${x.firma}.`
          : `GLS ci segnala che ${fmtData(x.ev.at)} ha consegnato il tuo ordine ${x.ordine}, con la firma di: ${x.firma}.`, '',
          punto ? 'Puoi ritirarlo lì.' : 'Se non l\'hai ancora ricevuto, controlla presso vicini, familiari o portineria.',
          'Se non lo trovi, rispondi a questa mail e ti aiutiamo.', ...chiusura].join('\n'),
      };
    }
  }
}

async function manda(db: SupabaseClient, a: Avvisi, tipo: Tipo, s: Row, ev: Evento, firma = '') {
  const m = modo(a, tipo);
  if (m === 'spenta' || !s.email) return;
  // Prenota: in prova si segna «prova» così il registro non lo ripete a ogni giro
  const { data: ok } = await db.rpc('_tc_avviso_prenota', { p_ordine: s.ordine_id, p_tipo: chiave(tipo), p_valore: `${m === 'automatica' ? '' : 'prova '}${new Date().toISOString()}` });
  if (!ok) return;
  const righe = a.registro.get(tipo) || [];
  a.registro.set(tipo, righe);
  try {
    const [{ data: casella }, { data: ordine }] = await Promise.all([
      db.from('mail_caselle').select('*').eq('id', s.store_id).maybeSingle(),
      db.from('shopify_orders').select('cliente, tracking').eq('id', s.ordine_id).maybeSingle(),
    ]);
    if (!casella) throw new Error(`Nessuna casella per il negozio ${s.store_id}`);
    const t = (ordine?.tracking || []).find((x: Row) => x.numero === s.tracking) || { numero: s.tracking };
    const url = t.url || (/^[A-Z]{2}\d+$/.test(s.tracking)
      ? `https://www.gls-italy.com/?option=com_gls&view=track_e_trace&mode=search&diretto=yes&numsped=${s.tracking.slice(2)}&locpartenza=${s.tracking.slice(0, 2)}` : null);
    const nome = maiuscola(String(s.cliente || ordine?.cliente || '').trim().split(/\s+/)[0] || '');
    const m2 = testo(tipo, { nome, ordine: s.numero_ordine, tracking: s.tracking, url, ev, firma, negozio: casella.nome });
    if (m === 'automatica') {
      await inviaNuova(db, casella, s.email, s.cliente || null, m2.oggetto, m2.testo);
      righe.push(`${s.numero_ordine} (${s.store_id}) · ${s.email} · inviata`);
    } else {
      righe.push(`── ${s.numero_ordine} (${s.store_id}) · a ${s.email} · NON inviata (prova)\nOggetto: ${m2.oggetto}\n${m2.testo}\n`);
    }
  } catch (e) {
    a.errori++;
    righe.push(`${s.numero_ordine} (${s.store_id}) · errore: ${e instanceof Error ? e.message : String(e)}`);
    await db.rpc('_tc_avviso_libera', { p_ordine: s.ordine_id, p_tipo: chiave(tipo) });   // si riprova al giro dopo
  }
}

// Per ogni spedizione controllata nel giro
export async function avvisoSpedizione(db: SupabaseClient, a: Avvisi, s: Row, esito: Row, eventi: Evento[] | null, avvisoGiacenza: Row | null) {
  if (!s.email) return;
  const { data: r } = await db.from('spedizioni_tracking').select('avvisi').eq('ordine_id', s.ordine_id).maybeSingle();
  const gia = r?.avvisi || {};
  // Consegnata e firmata da un altro: si segna ora, la mail parte il giorno dopo (avvisiConsegnaTerzi)
  const ev = eventi?.[0];
  if (esito.stato === 'consegnata' && ev && !gia.consegna_terzi && !gia.terzi_da_mandare && firmaDiAltri(ev.nota || '', s.cliente || '')) {
    await db.rpc('_tc_avviso_prenota', { p_ordine: s.ordine_id, p_tipo: 'terzi_da_mandare', p_valore: giorno(ev.at) });
    return;
  }
  // Giacenza o indirizzo errato: c'è già la mail con le scelte (avvisaCliente)
  if (avvisoGiacenza?.avviso_cliente_at) return;
  const x = await tipoDa(db, s, esito, eventi, gia);
  if (x) await manda(db, a, x.tipo, s, x.ev);
}

// Consegne firmate da altri: il giorno dopo la consegna (le consegnate non tornano nel giro del tracking)
export async function avvisiConsegnaTerzi(db: SupabaseClient, a: Avvisi) {
  if (modo(a, 'consegna-terzi') === 'spenta' || ora() < 9 || ora() >= 20) return;
  const oggi = giorno(new Date());
  const { data } = await db.from('spedizioni_tracking').select('ordine_id, store_id, numero, eventi, avvisi')
    .not('avvisi->>terzi_da_mandare', 'is', null).is('avvisi->>consegna_terzi', null).limit(30);
  for (const t of (data || []) as Row[]) {
    if (String(t.avvisi.terzi_da_mandare) >= oggi) continue;
    const ev = (t.eventi || []).find((e: Row) => String(e.codice) === '906') || (t.eventi || [])[0];
    const { data: o } = await db.from('shopify_orders').select('numero, cliente, email').eq('id', t.ordine_id).maybeSingle();
    if (!o?.email || !ev) continue;
    await manda(db, a, 'consegna-terzi', { ordine_id: t.ordine_id, store_id: t.store_id, tracking: t.numero, numero_ordine: o.numero, cliente: o.cliente, email: o.email }, ev, String(ev.nota || '').trim());
  }
}

// Registro delle automazioni: una riga per tipo, solo se il giro ha fatto qualcosa
export async function registraAvvisi(db: SupabaseClient, a: Avvisi) {
  for (const [tipo, righe] of a.registro) {
    if (!righe.length) continue;
    const m = modo(a, tipo);
    const errori = righe.filter(r => / · errore: /.test(r)).length;
    await db.from('automazione_esecuzioni').insert({
      nome: `avviso-${tipo}`, stato: errori ? 'errore' : m === 'automatica' ? 'ok' : 'prova', fine: new Date().toISOString(),
      riepilogo: { mail: righe.length - errori, errori, prova: m !== 'automatica' }, output: righe.join('\n'),
    });
  }
}
