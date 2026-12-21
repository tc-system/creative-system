// T&C Factory — Controllo delle spedizioni dallo storico del tracking GLS
//
// Per gli ordini spediti e non ancora consegnati legge lo storico GLS (dal numero di tracking,
// es. LU660842682), lo salva e riconosce i problemi dall'ultimo stato. Ogni spedizione con un
// problema ha un task, che si chiude da solo alla consegna.
//
// Prima chiede al webservice XML che GLS ci ha dato (risponde in italiano, con un codice per
// ogni stato), ma trova solo le spedizioni dei nostri codici cliente. Se non la trova legge la
// pagina pubblica di tracking (in inglese): lì c'è tutto, ma non è un'API e GLS può cambiarla.
// In quel caso i controlli risultano "senza dati" e l'avviso arriva da _tc_problemi.
//
// Chi la può chiamare: il cron del database (x-sync-key) oppure un admin collegato.
// Va pubblicata con --no-verify-jwt: il controllo di chi chiama lo fa lei.

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaNuova, inviaRisposta } from '../_shared/mail.ts';
import { mailOriginale, testiMail } from '../_shared/testi-mail.ts';
import { ripartitaDopo, storicoGiacenza, svincoliFatti } from '../_shared/svincolo.ts';
import { testoTelefonata } from '../_shared/telefonata.ts';
import { SNC } from '../_shared/ordini-dati.ts';
import { chiediNuovoNumero, daChiedere, forseRietichettata } from '../_shared/gls-rietichettate.ts';
import { leggiQapla, qaplaBreve, type Qapla } from '../_shared/qapla.ts';
import { avvisiConsegnaTerzi, avvisoSpedizione, preparaAvvisi, registraAvvisi } from './avvisi.ts';

const PER_GIRO = 120;
const PAUSA_MS = 300;              // una richiesta alla volta, per non pesare sul sito GLS
const GIORNI_RITARDO = 3;          // giorni lavorativi dalla spedizione oltre i quali è un ritardo (sabato, domenica e festivi esclusi: li conta il database)
const TIME_BUDGET_MS = 90_000;     // poi altri 30 secondi per le spedizioni senza ordine Shopify
// Codici cliente GLS del webservice XML (2067 T&C Factory, 5456 Bien Jugado). Le spedizioni fatte da altri conti GLS non le trova.
const CLIENTI_GLS = ['2067', '5456'];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

// Frasi GLS che indicano un problema, in ordine di gravità: in inglese (pagina pubblica, lang=en)
// e in italiano (webservice XML). Le frasi italiane sono quelle viste nel webservice.
const PROBLEMI: { re: RegExp; label: string; priorita: string; fare: string }[] = [
  { re: /incorrect address|indirizzo errato/i, label: 'Indirizzo errato', priorita: 'urgente', fare: 'Chiedi al cliente l\'indirizzo corretto e comunicalo a GLS per la riconsegna.' },
  { re: /returned the shipment to the sender|restituito la spedizione al mittente/i, label: 'Rientro al mittente', priorita: 'urgente', fare: 'Il pacco sta tornando da noi. Avvisa il cliente e concorda una nuova spedizione o il rimborso.' },
  { re: /closed for holiday|chiuso per ferie/i, label: 'Destinatario chiuso per ferie', priorita: 'alta', fare: 'GLS riconsegna da sola alla riapertura (la data è nel tracking). Se il cliente vuole il pacco prima, dai istruzioni a GLS.' },
  { re: /in storage at GLS Depot|awaiting instructions|in giacenza|attesa di istruzioni/i, label: 'Giacenza in deposito GLS', priorita: 'urgente', fare: 'Contatta il cliente, poi comunica a GLS come procedere con la riconsegna.' },
  { re: /unable to deliver.*second attempt|secondo tentativo di consegna/i, label: 'Seconda consegna non riuscita', priorita: 'urgente', fare: 'Contatta il cliente e concorda con GLS una nuova consegna.' },
  { re: /unable to deliver.*first attempt|primo tentativo di consegna/i, label: 'Prima consegna non riuscita', priorita: 'alta', fare: 'GLS riprova il giorno lavorativo dopo. Avvisa il cliente di farsi trovare.' },
  { re: /no longer available at the GLS POINT|pi[uù] disponibile .*GLS POINT/i, label: 'Scaduto al GLS Point', priorita: 'urgente', fare: 'Il pacco non è più ritirabile al GLS Point. Contatta il cliente e concorda con GLS una nuova consegna o il rientro.' },
  { re: /available for collection|disponibile per il ritiro/i, label: 'Da ritirare al GLS Point', priorita: 'alta', fare: 'Avvisa il cliente che il pacco è da ritirare al GLS Point.' },
  { re: /network delay|ritardo nel network/i, label: 'Ritardo della rete GLS', priorita: 'alta', fare: 'Controlla domani se il pacco si muove e avvisa il cliente del ritardo.' },
];
// Le frasi GLS in italiano, per lo storico nel task
const TRADUZIONI: [RegExp, string][] = [
  [/has been created by the sender|creata dal mittente/i, 'Spedizione creata, in attesa del ritiro da parte di GLS'],
  [/shipped from sending depot|partita dalla sede mittente/i, 'Partita dal deposito di Lucca'],
  [/shipment in transit|^in transito/i, 'In viaggio'],
  [/did not arrive at the receiving|has not yet arrived at the receiving|arrivata presso la sede GLS destinataria/i, 'Non ancora arrivata al deposito di destinazione'],
  [/arrived at final depot|arrivata nella sede GLS locale/i, 'Arrivata al deposito di destinazione'],
  [/delivery scheduled during the day|nel corso della giornata odierna/i, 'In consegna oggi'],
  [/network delay|ritardo nel network/i, 'Consegna rimandata per un ritardo della rete GLS'],
  [/delivery scheduled for first next business day|delivery is expected on the first available|giorno lavorativo successivo|prevista nel primo giorno lavorativo/i, 'Consegna prevista il primo giorno lavorativo'],
  [/area served in 48|servita in 48/i, 'Zona servita in 48 ore'],
  [/area served in 72|servita in 72/i, 'Zona servita in 72 ore'],
  [/^delivered|^consegnata/i, 'Consegnata'],
  [/incorrect address|indirizzo errato/i, 'Indirizzo errato: GLS aspetta istruzioni'],
  [/returned the shipment to the sender|restituito la spedizione al mittente/i, 'Pacco rimandato al mittente'],
  [/closed for holiday|chiuso per ferie/i, 'Destinatario chiuso per ferie: riconsegna alla riapertura'],
  [/in storage at GLS Depot|awaiting instructions|in giacenza|attesa di istruzioni/i, 'In giacenza nel deposito GLS, in attesa di istruzioni'],
  [/unable to deliver.*second attempt|secondo tentativo di consegna/i, 'Seconda consegna non riuscita'],
  [/unable to deliver.*first attempt|primo tentativo di consegna/i, 'Prima consegna non riuscita, nuovo tentativo il giorno lavorativo dopo'],
  [/no longer available at the GLS POINT|pi[uù] disponibile .*GLS POINT/i, 'Non più disponibile al GLS Point: GLS chiede di contattare il mittente'],
  [/available for collection|disponibile per il ritiro/i, 'Disponibile per il ritiro al GLS Point'],
];
const inItaliano = (s: string) => TRADUZIONI.find(([re]) => re.test(s))?.[1] || s;

// Storico per il task: in italiano, con gli stati ripetuti uniti in una riga sola
function storicoLeggibile(eventi: Evento[]) {
  const out: { dal: string; al: string; luogo: string; stato: string; volte: number }[] = [];
  for (const e of eventi) {   // dal più recente
    const stato = inItaliano(e.stato), ultimo = out[out.length - 1];
    if (ultimo && ultimo.stato === stato && ultimo.luogo === e.luogo) { ultimo.dal = e.at; ultimo.volte++; }
    else out.push({ dal: e.at, al: e.at, luogo: e.luogo, stato, volte: 1 });
  }
  return out;
}

// Frasi normali di una spedizione che viaggia
const NORMALI = new RegExp([
  'has been created by the sender|shipped from sending depot|in transit|arrived at final depot|delivery scheduled|delivery is expected|area served in|did not arrive at the receiving|has not yet arrived at the receiving',
  "creata dal mittente|partita dalla sede mittente|in transito|arrivata nella sede GLS locale|consegna prevista|consegna e' prevista|servita in \\d+ ore|arrivata presso la sede GLS destinataria",
].join('|'), 'i');
const AFFIDATA_NO = /has been created by the sender|creata dal mittente/i;
const CONSEGNATA = /^delivered|^consegnata/i;

// codice: il codice GLS dello stato, c'è solo per gli eventi letti dal webservice XML
type Evento = { at: string; luogo: string; stato: string; nota: string; codice?: string };
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const entita = (s: string) => s.replace(/&amp;/g, '&').replace(/&ndash;/g, '–').replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ');
const DATA = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/;

// Deposito GLS per il ritiro in sede: la sede di destinazione dell'XML e il luogo dell'ultimo evento.
// Se non coincidono (es. sede Catania, eventi a Siracusa) il pacco può stare in un punto GLS più
// vicino che dipende da quella sede: l'indirizzo preciso va confermato con una telefonata.
function deposito(dest: Row, eventi: Evento[] | null): Row {
  const luogo = eventi?.[0]?.luogo || '';
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z]/g, '');
  return {
    sede: dest.sede, indirizzo: dest.sede_indirizzo, cap: dest.sede_cap, provincia: dest.sede_provincia, telefono: dest.sede_telefono,
    luogo_eventi: luogo, coincide: !luogo || norm(luogo) === norm(dest.sede),
  };
}

// Webservice XML: null se la spedizione non è di nessuno dei nostri codici cliente.
// Il codice cliente che la trova serve allo svincolo (gls-svincolo usa le credenziali di quel conto).
async function leggiXml(numero: string): Promise<{ eventi: Evento[]; cli: string; dest: Row } | null> {
  const sede = numero.slice(0, 2), sped = numero.slice(2);
  for (const cli of CLIENTI_GLS) {
    const url = `https://infoweb.gls-italy.com/XML/get_xml_track.php?locpartenza=${sede}&NumSped=${sped}&Cli=${cli}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const xml = new TextDecoder('iso-8859-1').decode(await res.arrayBuffer());
    const tracking = xml.match(/<TRACKING>([\s\S]*?)<\/TRACKING>/)?.[1];
    if (!xml.includes('<SPEDIZIONE>')) continue;
    // Indirizzo stampato sull'etichetta e sede GLS che ha il pacco
    const campo = (t: string) => (xml.split('<TRACKING>')[0].match(new RegExp(`<${t}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${t}>`))?.[1] || '').replace(/\s+/g, ' ').trim();
    const dest = {
      nome: campo('Destinatario'), via: campo('IndirizzoDestinazione'), cap: campo('CapDestinatario'), citta: campo('CittaDestinazione'),
      sede: campo('LocalitaSedeDestinazione'), sede_indirizzo: campo('IndirizzoSedeDestinazione'), sede_telefono: campo('TelefonoSedeDestinazione'),
      sede_cap: campo('CapSedeDestinazione'), sede_provincia: campo('ProvinciaSedeDestinazione'),
    };
    // Dentro TRACKING i campi di ogni evento si ripetono in fila: Data, Ora, Luogo, Stato, Note, Codice
    const eventi: Row[] = [];
    for (const [, tag, val] of (tracking || '').matchAll(/<(\w+)><!\[CDATA\[([\s\S]*?)\]\]><\/\1>/g)) {
      if (tag === 'Data') eventi.push({});
      if (eventi.length) eventi[eventi.length - 1][tag] = val.replace(/\s+/g, ' ').trim();
    }
    return { cli, dest, eventi: eventi.flatMap(e => {
      const d = `${e.Data || ''} ${e.Ora || ''}`.match(/^(\d{2})\/(\d{2})\/(\d{2,4}) (\d{2}):(\d{2})$/);
      if (!d) return [];
      const anno = d[3].length === 2 ? `20${d[3]}` : d[3];
      return [{ at: `${anno}-${d[2]}-${d[1]}T${d[4]}:${d[5]}:00+01:00`, luogo: e.Luogo || '', stato: e.Stato || '', nota: e.Note || '', codice: e.Codice }];
    }) };
  }
  return null;
}

async function leggiStorico(numero: string): Promise<{ eventi: Evento[] | null; cli: string | null; dest: Row | null }> {
  const xml = await leggiXml(numero).catch(e => { console.error('Tracking XML', numero, e); return null; });
  if (xml?.eventi.length) return xml;
  return { eventi: await leggiPagina(numero), cli: xml?.cli || null, dest: xml?.dest || null };
}

// ── Anomalie: indirizzo sull'etichetta GLS diverso da quello dell'ordine Shopify ──
const norm = (x: unknown) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const civici = (via: unknown) => (String(via || '').match(/\d+\s*[a-z]?(?![a-z])/gi) || []).map(c => c.replace(/\s+/g, '').toLowerCase());

function anomalieIndirizzo(dest: Row | null, ind: Row | null): string[] {
  if (!dest?.via || !ind?.via) return [];
  const out: string[] = [];
  const cO = civici(ind.via), cG = civici(dest.via);
  // Indirizzo SNC (senza numero civico): è giusto così, il civico non si confronta
  const snc = SNC.test(String(ind.via));
  if (snc) { /* nessun controllo sul civico */ } else if (!cO.length && !cG.length) out.push(`manca il numero civico, anche nell'ordine ("${ind.via}")`);
  else if (cO.length && !cG.length) out.push(`sull'etichetta manca il numero civico (ordine: "${ind.via}", GLS: "${dest.via}")`);
  else if (cO.length && cG.length && !cO.some(c => cG.includes(c))) out.push(`numero civico diverso (ordine: "${ind.via}", GLS: "${dest.via}")`);
  if (ind.cap && dest.cap && norm(ind.cap) !== norm(dest.cap)) out.push(`CAP diverso (ordine: ${ind.cap}, GLS: ${dest.cap})`);
  const cittaO = norm(ind.citta), cittaG = norm(dest.citta);
  if (cittaO && cittaG && !cittaO.includes(cittaG) && !cittaG.includes(cittaO)) out.push(`località diversa (ordine: ${ind.citta}, GLS: ${dest.citta})`);
  return out;
}

// Quante volte la pagina pubblica ha risposto in questo giro: l'esito va in gls_pagina_stato e
// l'avviso, se non risponde da più di un'ora, arriva da _tc_problemi.
let pagina = { ok: 0, ko: 0, errore: '' };

async function salvaStatoPagina(db: SupabaseClient, p: typeof pagina) {
  if (!p.ok && !p.ko) return;
  const ora = new Date().toISOString();
  const { error } = await db.from('gls_pagina_stato').update(p.ok
    ? { ultimo_at: ora, ultimo_ok_at: ora, errore_da: null, errore: null }
    : { ultimo_at: ora, errore: p.errore }).eq('id', 1);
  if (error) throw new Error(error.message);
  // L'inizio del guasto si segna una volta sola
  if (!p.ok) await db.from('gls_pagina_stato').update({ errore_da: ora }).eq('id', 1).is('errore_da', null);
}

// Pagina pubblica di tracking, in inglese
async function leggiPagina(numero: string): Promise<Evento[] | null> {
  const sede = numero.slice(0, 2), sped = numero.slice(2);
  const url = `https://www.gls-italy.com/?option=com_gls&view=track_e_trace&mode=search&diretto=yes&numsped=${sped}&locpartenza=${sede}&lang=en`;
  let res: Response, html: string;
  try {
    res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15_000) });
    html = await res.text();
  } catch (e) {
    pagina.ko++;
    pagina.errore = e instanceof Error && e.name === 'TimeoutError' ? 'nessuna risposta in 15 secondi' : 'connessione non riuscita';
    throw e;
  }
  if (res.ok) pagina.ok++;
  else { pagina.ko++; pagina.errore = `errore ${res.status}`; }
  const righe = entita(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '\n'))
    .split('\n').map(r => r.trim()).filter(Boolean);
  const inizio = righe.indexOf('RESULTS OF SHIPMENT');
  if (inizio < 0) return null;
  const eventi: Evento[] = [];
  let k = inizio + 5;   // salta le intestazioni: data, luogo, stato, note
  while (k + 2 < righe.length && DATA.test(righe[k])) {
    const [, g, m, a, h, min] = righe[k].match(DATA)!;
    let nota = '', n = k + 3;
    if (n < righe.length && !DATA.test(righe[n]) && !righe[n].startsWith('Search your')) nota = righe[n++];
    eventi.push({ at: `${a}-${m}-${g}T${h}:${min}:00+01:00`, luogo: righe[k + 1], stato: righe[k + 2], nota });
    k = n;
  }
  return eventi;
}

function classifica(eventi: Evento[] | null, giorni: number, testoGiorni: string, numero = '') {
  if (!eventi?.length) {
    // LU86: GLS spesso rietichetta il pacco con un numero nuovo; il numero l'abbiamo già chiesto a GLS Lucca
    if (giorni >= GIORNI_RITARDO && forseRietichettata(numero, eventi)) {
      return { stato: 'ritardo', problema: 'Tracking non attivo (LU86, forse rietichettata)', priorita: 'alta', fare: 'GLS rietichetta spesso le LU86: abbiamo chiesto a GLS Lucca se il pacco è stato ritirato e il nuovo numero. Quando risponde aggiorna il tracking e avvisa il cliente.' };
    }
    return giorni >= GIORNI_RITARDO
      ? { stato: 'ritardo', problema: 'Tracking non attivo', priorita: 'alta', fare: 'Il pacco non risulta preso in carico da GLS: controlla che sia partito davvero.' }
      : { stato: 'senza_dati', problema: null, priorita: null, fare: '' };
  }
  const ultimo = eventi[0].stato;
  if (CONSEGNATA.test(ultimo)) return { stato: 'consegnata', problema: null, priorita: null, fare: '' };
  const p = PROBLEMI.find(x => x.re.test(ultimo));
  if (p) return { stato: 'problema', problema: p.label, priorita: p.priorita, fare: p.fare };
  if (!NORMALI.test(ultimo)) return { stato: 'problema', problema: `Stato da controllare: ${ultimo.slice(0, 80)}`, priorita: 'alta', fare: 'Stato GLS mai visto prima: controlla lo storico.' };
  if (AFFIDATA_NO.test(ultimo) && giorni >= 2) return { stato: 'ritardo', problema: 'Non ancora ritirata da GLS', priorita: 'alta', fare: 'GLS non ha ancora preso il pacco: controlla il ritiro.' };
  if (giorni >= GIORNI_RITARDO) return { stato: 'ritardo', problema: `In ritardo: ${testoGiorni} dalla spedizione`, priorita: 'alta', fare: 'Controlla lo storico e avvisa il cliente del ritardo.' };
  return { stato: 'in_viaggio', problema: null, priorita: null, fare: '' };
}

// ── Avviso al cliente per giacenza o indirizzo errato ──
// Una sola mail per spedizione, dalla casella del negozio, anche nel weekend. La risposta del
// cliente arriva nella casella e diventa un task come le altre mail.
const DA_AVVISARE = new Set(['Giacenza in deposito GLS', 'Indirizzo errato']);

const maiuscola = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;

// Testo in Centro di controllo → Mail (mail_testi 'giacenza')
function testoAvviso(testi: Map<string, Row>, s: Row, ordine: Row, firma: string, anomalie: string[] = [], dest: Row | null = null) {
  const nome = maiuscola(String(s.cliente || ordine.cliente || '').trim().split(/\s+/)[0] || '');
  const ind = ordine.indirizzo || {};
  const citta = [ind.cap, ind.citta].filter(Boolean).join(' ') + (ind.provincia ? ` (${ind.provincia})` : '');
  const indirizzo = [ind.via, citta.trim()].filter(Boolean).join(', ');
  const telefono = String(ordine.telefono || s.telefono || '').replace(/\D/g, '').length >= 6;
  const diverso = anomalie.length && dest?.via;
  return mailOriginale(testi, 'giacenza', {
    nome, ordine: s.numero_ordine, indirizzo, negozio: firma,
    indirizzo_etichetta: diverso ? [dest.via, [dest.cap, dest.citta].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '',
    indirizzo_diverso: !!diverso, senza_telefono: !telefono,
  });
}

// Ritorna una riga per il registro, o null se non c'era niente da mandare
async function avvisaCliente(db: SupabaseClient, s: Row, esito: Row, dest: Row | null): Promise<Row | null> {
  if (!DA_AVVISARE.has(esito.problema) || !s.email) return null;
  // Prenota l'avviso: due giri in parallelo non mandano la stessa mail due volte
  const { data: prenotato } = await db.from('spedizioni_tracking').update({ avviso_cliente_at: new Date().toISOString(), avviso_cliente_esito: 'in invio' })
    .eq('ordine_id', s.ordine_id).is('avviso_cliente_at', null).select('ordine_id');
  if (!prenotato?.length) return null;

  const riga = { ordine: s.numero_ordine, negozio: s.store_id, a: s.email, problema: esito.problema };
  try {
    const { data: casella } = await db.from('mail_caselle').select('*').eq('id', s.store_id).maybeSingle();
    if (!casella) throw new Error(`Nessuna casella per il negozio ${s.store_id}`);
    const { data: ordine } = await db.from('shopify_orders').select('cliente, telefono, indirizzo').eq('id', s.ordine_id).maybeSingle();
    const anomalie = anomalieIndirizzo(dest, ordine?.indirizzo);
    const m = testoAvviso(await testiMail(db), s, ordine || {}, casella.nome, anomalie, dest);
    await inviaNuova(db, casella, s.email, s.cliente || null, m.oggetto, m.testo);
    await db.from('spedizioni_tracking').update({ avviso_cliente_esito: 'inviata' }).eq('ordine_id', s.ordine_id);
    return { ...riga, esito: 'inviata' };
  } catch (e) {
    const errore = e instanceof Error ? e.message : String(e);
    console.error('Avviso cliente', s.numero_ordine, e);
    // Si riprova al giro dopo
    await db.from('spedizioni_tracking').update({ avviso_cliente_at: null, avviso_cliente_esito: `errore: ${errore}`.slice(0, 300) }).eq('ordine_id', s.ordine_id);
    return { ...riga, esito: 'errore', errore };
  }
}

// ── Sollecito al cliente che non ha risposto all'avviso (richiesta di Riccardo 2026-12-18) ──
// Un giorno lavorativo dopo l'avviso senza risposta: una seconda mail, nella stessa conversazione,
// con il giorno da cui GLS può rimandare indietro il pacco. Una volta per spedizione; mai se il pacco
// è già stato svincolato o è di nuovo fermo dopo uno svincolo (lì si chiama).
const GIORNI_SETTIMANA = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
async function sollecitaCliente(db: SupabaseClient, s: Row, esito: Row, eventi: Evento[] | null, avviso: Row | null): Promise<Row | null> {
  if (!DA_AVVISARE.has(esito.problema) || !s.email || avviso?.avviso_cliente_esito !== 'inviata' || avviso?.svincolata_at || avviso?.sollecito_cliente_at) return null;
  const contatto = await statoContatto(db, s);
  if (contatto.stato !== 'chiamare') return null;
  const { data: prenotato } = await db.from('spedizioni_tracking').update({ sollecito_cliente_at: new Date().toISOString(), sollecito_cliente_esito: 'in invio' })
    .eq('ordine_id', s.ordine_id).is('sollecito_cliente_at', null).select('ordine_id');
  if (!prenotato?.length) return null;

  const riga = { ordine: s.numero_ordine, negozio: s.store_id, a: s.email, problema: `Sollecito · ${esito.problema}` };
  try {
    const [{ data: casella }, { data: ordine }, { data: rientro }, { data: prima }] = await Promise.all([
      db.from('mail_caselle').select('*').eq('id', s.store_id).maybeSingle(),
      db.from('shopify_orders').select('cliente, telefono, indirizzo').eq('id', s.ordine_id).maybeSingle(),
      db.rpc('tc_rientro_giacenza', { p_eventi: eventi || [] }),
      // La prima mail, per rispondere nella stessa conversazione
      db.from('mail_messaggi').select('message_id, riferimenti, oggetto').eq('direzione', 'out').ilike('a', s.email)
        .gte('ricevuto_at', new Date(new Date(avviso.avviso_cliente_at).getTime() - 60_000).toISOString())
        .ilike('oggetto', `%${s.numero_ordine}%`).order('ricevuto_at').limit(1).maybeSingle(),
    ]);
    if (!casella) throw new Error(`Nessuna casella per il negozio ${s.store_id}`);
    const o = ordine || {};
    const ind = o.indirizzo || {};
    const citta = [ind.cap, ind.citta].filter(Boolean).join(' ') + (ind.provincia ? ` (${ind.provincia})` : '');
    const oggi = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
    let giorno = '';
    if (rientro && rientro > oggi) {
      const [y, m, d] = String(rientro).split('-').map(Number);
      giorno = `${GIORNI_SETTIMANA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
    }
    const m = mailOriginale(await testiMail(db), 'giacenza-sollecito', {
      nome: maiuscola(String(s.cliente || o.cliente || '').trim().split(/\s+/)[0] || ''),
      ordine: s.numero_ordine, indirizzo: [ind.via, citta.trim()].filter(Boolean).join(', '), negozio: casella.nome,
      rientro: giorno, rientro_oggi: !!rientro && rientro <= oggi, rientro_dopo: !!giorno,
      senza_telefono: String(o.telefono || s.telefono || '').replace(/\D/g, '').length < 6,
    });
    if (prima?.message_id) {
      await inviaRisposta(db, casella, { da_email: s.email, da_nome: s.cliente || null, oggetto: prima.oggetto, message_id: prima.message_id, riferimenti: prima.riferimenti }, m.testo);
    } else {
      await inviaNuova(db, casella, s.email, s.cliente || null, m.oggetto, m.testo);
    }
    await db.from('spedizioni_tracking').update({ sollecito_cliente_esito: 'inviata' }).eq('ordine_id', s.ordine_id);
    return { ...riga, esito: 'inviata' };
  } catch (e) {
    const errore = e instanceof Error ? e.message : String(e);
    console.error('Sollecito cliente', s.numero_ordine, e);
    await db.from('spedizioni_tracking').update({ sollecito_cliente_at: null, sollecito_cliente_esito: `errore: ${errore}`.slice(0, 300) }).eq('ordine_id', s.ordine_id);
    return { ...riga, esito: 'errore', errore };
  }
}

// ── Contatto col cliente per una spedizione ferma: mail mandate, risposte, quando chiamare ──
// Dopo un giorno lavorativo dall'ultima mail senza risposta il task passa a "chiamare".
async function statoContatto(db: SupabaseClient, s: Row) {
  const email = String(s.email || '').toLowerCase();
  if (!email) return { stato: 'senza_email', telefono: s.telefono || null };
  // Telefono: ordine, altrimenti quello dato dal cliente in una mail (memoria del cliente)
  const { data: ricordo } = await db.from('clienti_memoria').select('telefono').eq('email', email).maybeSingle();
  s = { ...s, telefono: s.telefono || ricordo?.telefono || null };
  const dal = s.spedito_at || new Date(Date.now() - 30 * 86_400_000).toISOString();
  const [{ data: inviate }, { data: ricevute }] = await Promise.all([
    db.from('mail_messaggi').select('ricevuto_at').eq('direzione', 'out').ilike('a', email).gte('ricevuto_at', dal).order('ricevuto_at', { ascending: false }),
    db.from('mail_messaggi').select('ricevuto_at').eq('direzione', 'in').ilike('da_email', email).gte('ricevuto_at', dal).order('ricevuto_at', { ascending: false }).limit(1),
  ]);
  const ultimaMail = inviate?.[0]?.ricevuto_at || null, risposta = ricevute?.[0]?.ricevuto_at || null;
  const base = { telefono: s.telefono || null, mail_n: inviate?.length || 0, ultima_mail_at: ultimaMail, risposta_at: risposta };
  // Il cliente ha scritto dopo la nostra ultima mail (o ci ha scritto lui per primo)
  if (risposta && (!ultimaMail || risposta > ultimaMail)) return { ...base, stato: 'risposto' };
  if (!ultimaMail) return { ...base, stato: 'da_contattare' };
  const giorno = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
  const { data: giorni } = await db.rpc('tc_giorni_lavorativi', { p_da: giorno(ultimaMail), p_a: giorno(new Date().toISOString()) });
  return { ...base, giorni_senza_risposta: giorni ?? 0, stato: (giorni ?? 0) >= 1 ? 'chiamare' : 'in_attesa' };
}

const fmtGiorno = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit' });

// Cosa dire al cliente quando va chiamato (testo costruito dai dati veri, vedi _shared/telefonata.ts)
async function telefonata(db: SupabaseClient, s: Row, eventi: Evento[] | null, dest: Row | null, contatto: Row, svincoli?: { at: string; tipo: string }[]) {
  const [{ data: casella }, { data: ordine }] = await Promise.all([
    db.from('mail_caselle').select('nome').eq('id', s.store_id).maybeSingle(),
    db.from('shopify_orders').select('cliente, telefono, indirizzo').eq('id', s.ordine_id).maybeSingle(),
  ]);
  return testoTelefonata({
    negozio: casella?.nome || 'il negozio', ordine: s.numero_ordine, cliente: s.cliente || ordine?.cliente,
    telefono: contatto.telefono || ordine?.telefono || s.telefono, indirizzo: ordine?.indirizzo, eventi,
    svincoli: svincoli || await svincoliFatti(db, s.tracking), deposito: dest?.sede ? deposito(dest, eventi) : null,
    motivo: contatto.stato === 'dopo_svincolo' ? 'dopo_svincolo' : contatto.stato === 'chiamare' ? 'senza_risposta' : 'senza_email',
    ultima_mail_at: contatto.ultima_mail_at,
  });
}

async function aggiornaTask(db: SupabaseClient, s: Row, esito: Row, eventi: Evento[] | null, tipoId: string | null, avviso: Row | null, dest: Row | null) {
  const chiave = `consegna:${s.ordine_id}`;
  const { data: aperto } = await db.from('tasks').select('id, priorita').eq('fonte_rif->>evento_id', chiave).not('stato', 'in', '(completato,non_completato)').maybeSingle();

  if (esito.stato === 'consegnata') {
    if (aperto) await db.from('tasks').update({ stato: 'completato' }).eq('id', aperto.id);
    return;
  }
  if (!esito.problema) return;

  // Svincolata: GLS mostra ancora la giacenza finché il deposito non rimette in consegna il pacco.
  // Finché non c'è un evento nuovo dopo lo svincolo non c'è niente da fare; se c'è ed è ancora
  // fermo, il task (chiuso dallo svincolo) si riapre.
  const svAt = avviso?.svincolata_at ? new Date(avviso.svincolata_at) : null;
  const ripartita = !!svAt && ripartitaDopo(eventi, svAt);
  if (svAt && esito.stato === 'problema' && !ripartita) {
    if (aperto) await db.from('tasks').update({ stato: 'completato', motivo: `Chiuso da solo: svincolata il ${fmtGiorno(avviso.svincolata_at)}, si aspetta che GLS riparta` }).eq('id', aperto.id);
    return;
  }
  const diNuovo = ripartita;

  const fermo = DA_AVVISARE.has(esito.problema);
  let contatto: Row | null = fermo ? await statoContatto(db, s) : null;
  // Di nuovo ferma dopo uno svincolo: niente altro svincolo alla cieca, si chiama il cliente con lo storico in mano
  const storico = diNuovo ? await storicoGiacenza(db, { numero: s.tracking, eventi, email: s.email }) : null;
  if (diNuovo) contatto = { ...(contatto || { telefono: s.telefono || null }), stato: 'dopo_svincolo', svincoli: storico!.svincoli.length };
  let anomalie: string[] = [];
  if (fermo && dest) {
    const { data: ordine } = await db.from('shopify_orders').select('indirizzo').eq('id', s.ordine_id).maybeSingle();
    anomalie = anomalieIndirizzo(dest, ordine?.indirizzo);
  }
  // Quando GLS può rendere il pacco: in testa alla descrizione, perché i rientri arrivano dal ritardo
  let rientro: string | null = null;
  if (fermo) {
    const { data } = await db.rpc('tc_rientro_giacenza', { p_eventi: eventi || [] });
    rientro = data || null;
  }
  const oggi = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
  // Sollecito appena mandato ma GLS può già rimandarlo indietro: non si aspetta la risposta, si chiama
  if (contatto?.stato === 'in_attesa' && rientro && rientro <= oggi) contatto = { ...contatto, stato: 'chiamare' };
  const nSv = storico?.svincoli.length || 1;
  const prefisso = diNuovo ? `CHIAMARE · ferma di nuovo dopo ${nSv === 1 ? 'lo svincolo' : `${nSv} svincoli`} · ` : contatto?.stato === 'chiamare' ? 'CHIAMARE · ' : contatto?.stato === 'risposto' ? 'RISPOSTA ARRIVATA · ' : '';
  const titolo = `${prefisso}${esito.problema} · ordine ${s.numero_ordine}${s.cliente ? ` · ${s.cliente}` : ''}`.slice(0, 200);
  const sede = s.tracking.slice(0, 2), sped = s.tracking.slice(2);
  const analisi = {
    spedizione: {
      tracking: s.tracking,
      ...(s.tracking_nuovo ? { nuovo_tracking: s.tracking_nuovo } : {}),
      url: `https://www.gls-italy.com/?option=com_gls&view=track_e_trace&mode=search&diretto=yes&numsped=${sped}&locpartenza=${sede}`,
      storico: storicoLeggibile(eventi || []),
      ...(dest ? { destinazione: dest } : {}),
      ...(anomalie.length ? { anomalie } : {}),
    },
    ...(contatto ? { contatto } : {}),
    ...(storico ? { storico_giacenza: storico.righe } : {}),
    ...(contatto && ['chiamare', 'senza_email', 'dopo_svincolo'].includes(contatto.stato) ? { telefonata: await telefonata(db, s, eventi, dest, contatto, storico?.svincoli) } : {}),
    cliente: { nome: s.cliente, email: s.email, telefono: s.telefono, citta: s.citta },
    ...(avviso?.avviso_cliente_esito === 'inviata' ? { avviso_cliente: { inviata_at: avviso.avviso_cliente_at, a: s.email } } : {}),
  };
  const tel = contatto?.telefono ? ` al ${contatto.telefono}` : ' (nell\'ordine non c\'è il telefono: cercalo o scrivi di nuovo)';
  let descrizione = diNuovo ? `Svincolata ${nSv === 1 ? 'una volta' : `${nSv} volte`} (${storico!.svincoli.map(v => `${fmtGiorno(v.at)} ${v.tipo.toLowerCase()}`).join('; ') || fmtGiorno(avviso.svincolata_at)}), ma il ${fmtGiorno(eventi![0].at)} GLS l'ha di nuovo fermata${eventi![0].nota ? ` (${eventi![0].nota})` : ''}. Non mandare un altro svincolo alla cieca: chiama il cliente${tel} con lo storico sotto, capisci cosa non va (nome sul campanello, indirizzo, orari, presenza) e solo dopo dai le istruzioni a GLS.`
    : !contatto ? (avviso?.avviso_cliente_esito === 'inviata' ? `${esito.fare} Mail al cliente già inviata in automatico: aspetta la sua risposta.` : esito.fare)
    : contatto.stato === 'chiamare' ? `Chiama il cliente${tel}: gli abbiamo scritto il ${fmtGiorno(contatto.ultima_mail_at!)} (${contatto.mail_n} mail) e non ha risposto. Chiedi come vuole ricevere il pacco${anomalie.length ? ' e conferma l\'indirizzo' : ''}, poi dai le istruzioni a GLS.`
    : contatto.stato === 'risposto' ? `Il cliente ha risposto il ${fmtGiorno(contatto.risposta_at!)}: trovi la sua mail nel task della mail, con le istruzioni per GLS.`
    : contatto.stato === 'in_attesa' ? `Mail inviata il ${fmtGiorno(contatto.ultima_mail_at!)}: aspetta la risposta. Se domani non ha risposto, il task passa a "chiamare".`
    : contatto.stato === 'senza_email' ? `Nell'ordine non c'è l'email: chiama il cliente${tel}.`
    : `Cliente non ancora contattato: scrivigli${anomalie.length ? ' e chiedi conferma dell\'indirizzo' : ''}.`;
  if (rientro) {
    const [y, m, d] = rientro.split('-');
    const avviso = rientro <= oggi ? `URGENTE: GLS può rimandarlo indietro già da oggi (limite ${d}/${m}). ` : `GLS può rimandarlo indietro dal ${d}/${m}: istruzioni a GLS prima di quel giorno. `;
    descrizione = avviso + descrizione;
    (analisi as Row).rientro_dal = `${y}-${m}-${d}`;
  }
  const priorita = diNuovo || fermo || contatto?.stato === 'chiamare' ? 'urgente' : esito.priorita;
  if (aperto) {
    await db.from('tasks').update({ titolo, descrizione, priorita, analisi }).eq('id', aperto.id);
    return;
  }
  if (diNuovo) {
    // Riapre il task chiuso dallo svincolo (la chiave è unica: un secondo task non si può creare)
    const { data: riaperto } = await db.from('tasks').update({ stato: 'da_fare', motivo: null, titolo, descrizione, priorita, analisi })
      .eq('fonte_rif->>evento_id', chiave).eq('stato', 'completato').like('motivo', 'Chiuso da solo: svincolata%').select('id');
    if (riaperto?.length) return;
  }
  const { error } = await db.from('tasks').insert({
    tipo_id: tipoId, titolo, descrizione, analisi, priorita, macroarea: s.store_id, fonte: 'shopify',
    fonte_rif: { evento_id: chiave, ordine: s.ordine_id, motivo: 'consegna' }, creato_da: 'cervello',
  });
  if (error && error.code !== '23505') throw new Error(error.message);
}

// ── Svincoli in coda: partono appena GLS apre la giacenza ──
// GLS accetta lo svincolo solo con la giacenza aperta (gls-svincolo lo mette in coda prima). Consegnato
// nel frattempo: il task si chiude, lo svincolo non serve più.
async function svincoliInCoda(db: SupabaseClient, s: Row, esito: Row, eventi: Evento[] | null) {
  const { data: coda } = await db.from('tasks').select('id').eq('analisi->svincolo->>tracking', s.tracking)
    .eq('analisi->svincolo->>stato', 'in_coda').not('stato', 'in', '(completato,non_completato)');
  if (!coda?.length) return 0;
  if (esito.stato === 'consegnata') {
    for (const t of coda) await db.from('tasks').update({ stato: 'completato', motivo: `Chiuso da solo: GLS ha consegnato ${s.tracking}, lo svincolo in coda non serve più` }).eq('id', t.id);
    return 0;
  }
  const e = eventi?.[0];
  if (!e || !(String(e.codice) === '66' || /giacenza|attesa di istruzioni/i.test(e.stato))) return 0;
  let mandati = 0;
  for (const t of coda) {
    const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/gls-svincolo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-sync-key': Deno.env.get('SHOPIFY_SYNC_KEY') || '' },
      body: JSON.stringify({ task_id: t.id, dalla_coda: true }), signal: AbortSignal.timeout(90_000),
    });
    const j = await r.json().catch(() => ({}));
    if (j?.success) mandati++; else console.error('Svincolo dalla coda', s.tracking, j?.error || r.status);
  }
  return mandati;
}

// ── Task delle mail risolti su GLS ──
// Il lavoro può essere fatto anche fuori da qui (sito GLS, telefono): i task delle mail sull'ordine
// si chiudono quando GLS lo mostra. Consegnata: stato ordine e problemi. Pacco che riparte dopo una
// giacenza o una consegna fallita (in viaggio, in sede, in consegna) dopo la mail: problemi.
const RIPARTITA = ['902', '903', '904', '905'];
const FALLITA = ['1', '7', '66', '68'];
async function chiudiTaskMail(db: SupabaseClient, s: Row, esito: Row, eventi: Evento[] | null) {
  const { data: aperti } = await db.from('tasks').select('id, created_at, analisi').eq('fonte', 'mail')
    .not('stato', 'in', '(completato,non_completato)')
    .contains('analisi', { ordini: [{ negozio: s.store_id, numero: s.numero_ordine }] });
  if (!aperti?.length) return 0;
  const ultimo = eventi?.[0];
  const ripartita = !!ultimo && RIPARTITA.includes(String(ultimo.codice)) && (eventi || []).some(e => FALLITA.includes(String(e.codice)));
  let chiusi = 0;
  for (const t of aperti) {
    const cat = t.analisi?.categoria;
    let motivo = '';
    if (esito.stato === 'consegnata' && ['stato_ordine', 'problema_ordine'].includes(cat)) motivo = `Chiuso da solo: GLS ha consegnato l'ordine ${s.numero_ordine}`;
    else if (cat === 'problema_ordine' && ripartita && new Date(ultimo!.at) > new Date(t.created_at)) motivo = `Chiuso da solo: GLS ha ripreso la consegna (${inItaliano(ultimo!.stato)})`;
    if (!motivo) continue;
    const { error } = await db.from('tasks').update({ stato: 'completato', motivo }).eq('id', t.id);
    if (!error) chiusi++;
  }
  return chiusi;
}

// ── Ordine partito dopo la domanda «dov'è l'ordine?» ──
// Il cliente ha chiesto dell'ordine quando non era ancora spedito (il cervello l'ha lasciato a una persona).
// Se intanto l'ordine è partito ed è in viaggio, la risposta col tracking parte da sola: stesso testo del cervello,
// codice cliccabile (il link va sulla riga sotto, mail.ts lo mette sul codice). Solo se nessuno ha ancora risposto.
const MAX_AUTOMATICHE_GIORNO = 40;   // lo stesso freno del cervello
const GIORNI_DOMANDA = 14;           // domande più vecchie: meglio una persona
function linkTracking(t: Row): string | null {
  if (t.url) return t.url;
  const n = String(t.numero || '').trim();
  if (!/^[A-Z]{2}\d+$/.test(n) || (t.corriere && !/gls/i.test(t.corriere))) return null;
  return `https://www.gls-italy.com/?option=com_gls&view=track_e_trace&mode=search&diretto=yes&numsped=${n.slice(2)}&locpartenza=${n.slice(0, 2)}`;
}
async function rispondiPartito(db: SupabaseClient, s: Row) {
  const { data: aperti } = await db.from('tasks').select('id, tipo_id, created_at, analisi, mail_id, bozza_risposta, lavorato_sec')
    .eq('fonte', 'mail').not('stato', 'in', '(completato,non_completato)').is('risposta_inviata_at', null)
    .eq('analisi->>categoria', 'stato_ordine').gte('created_at', new Date(Date.now() - GIORNI_DOMANDA * 86_400_000).toISOString())
    .contains('analisi', { ordini: [{ negozio: s.store_id, numero: s.numero_ordine, verificato: true }] });
  if (!aperti?.length) return 0;
  const { data: ordine } = await db.from('shopify_orders').select('tracking').eq('id', s.ordine_id).maybeSingle();
  const tr = (ordine?.tracking || []).find((t: Row) => t.numero === s.tracking) || { numero: s.tracking };
  const url = linkTracking(tr);
  let inviate = 0;
  for (const t of aperti) {
    const a = t.analisi || {};
    // Una sola domanda semplice: un solo ordine del mittente, in italiano, niente modifiche, rimborsi o pratiche, nessuno ci ha lavorato
    if ((a.ordini || []).filter((o: Row) => o.verificato).length !== 1 || (a.lingua && a.lingua !== 'it')) continue;
    if ((a.modifica && a.modifica !== 'nessuna') || a.rimborso || a.pratica || a.automatica || (t.lavorato_sec || 0) > 0 || !t.mail_id) continue;
    const { data: tipo } = await db.from('task_tipi').select('autonomia, chiude_con_risposta').eq('id', t.tipo_id).maybeSingle();
    if (tipo?.autonomia !== 'automatico') continue;
    const { data: mail } = await db.from('mail_messaggi').select('id, casella_id, da_email, da_nome, oggetto, message_id, riferimenti, ricevuto_at').eq('id', t.mail_id).maybeSingle();
    if (!mail?.da_email) continue;
    // Spedito dopo la domanda: era quello il motivo per cui il cervello non aveva risposto
    if (tr.at && mail.ricevuto_at && new Date(tr.at) < new Date(mail.ricevuto_at)) continue;
    const ieri = new Date(Date.now() - 86_400_000).toISOString();
    const [risposte, oggi, { data: casella }] = await Promise.all([
      db.from('mail_messaggi').select('id', { count: 'exact', head: true }).eq('direzione', 'out').ilike('a', `%${mail.da_email.replace(/[%_]/g, '\\$&')}%`).gte('ricevuto_at', mail.ricevuto_at),
      db.from('tasks').select('id', { count: 'exact', head: true }).eq('analisi->>automatica', 'true').gte('created_at', ieri),
      db.from('mail_caselle').select('*').eq('id', mail.casella_id).maybeSingle(),
    ]);
    if ((risposte.count ?? 1) > 0 || (oggi.count ?? MAX_AUTOMATICHE_GIORNO) >= MAX_AUTOMATICHE_GIORNO || !casella) continue;

    // Il registro del cervello: «Ciao Nome,» col tu, altrimenti «Buongiorno,» col lei
    const prima = String(t.bozza_risposta || '').trim().split('\n')[0].trim();
    const tu = /^ciao\b/i.test(prima);
    const saluto = tu ? (prima.length <= 40 && prima.endsWith(',') ? prima : 'Ciao,') : 'Buongiorno,';
    // Testo in Centro di controllo → Mail (mail_testi 'ordine-partito')
    const testo = mailOriginale(await testiMail(db), 'ordine-partito', { saluto, tu, lei: !tu, tracking: s.tracking, link: url || '' }).testo;

    // Prima si prenota il task (un altro giro non lo manda di nuovo), poi la mail
    const adesso = new Date().toISOString();
    const { data: preso } = await db.from('tasks').update({ risposta_inviata_at: adesso }).eq('id', t.id).is('risposta_inviata_at', null).select('id').maybeSingle();
    if (!preso) continue;
    try {
      await inviaRisposta(db, casella, mail, testo);
      await db.from('tasks').update({
        stato: tipo.chiude_con_risposta === false ? undefined : 'completato', bozza_risposta: testo,
        motivo: `Risposta automatica: l'ordine ${s.numero_ordine} è partito (${s.tracking})`,
        analisi: { ...a, dubbi: '', automatica: true, risposta_partenza: adesso },
      }).eq('id', t.id);
      inviate++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await db.from('tasks').update({ risposta_inviata_at: null, analisi: { ...a, dubbi: `${a.dubbi || ''} Invio automatico col tracking non riuscito: ${msg}`.trim().slice(0, 400) } }).eq('id', t.id);
    }
  }
  return inviate;
}

// ── Tutte le spedizioni del conto GLS (labelservice ListSpedPeriod), anche senza ordine Shopify ──
const CONTI_GLS: Record<string, string> = { '2067': 'GLS_TCFACTORY', '5456': 'GLS_BIENJUGADO' };
const ESTERNE_GIORNI = 30;
const dataGls = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }).replaceAll('-', '');

async function elencoGls(db: SupabaseClient) {
  const dal = dataGls(new Date(Date.now() - ESTERNE_GIORNI * 86_400_000)), al = dataGls(new Date(Date.now() + 86_400_000));
  const trovate: Row[] = [];
  for (const [cli, p] of Object.entries(CONTI_GLS)) {
    const pass = Deno.env.get(`${p}_PASSWORD`);
    if (!pass) continue;
    const sede = Deno.env.get(`${p}_SEDE`) || 'LU';
    const res = await fetch('https://labelservice.gls-italy.com/ilswebservice.asmx/ListSpedPeriod', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ SedeGls: sede, CodiceClienteGls: Deno.env.get(`${p}_CLIENTE`) || cli, PasswordClienteGls: pass, DataInizio: dal, DataFine: al }),
      signal: AbortSignal.timeout(30_000),
    });
    const xml = await res.text();
    for (const [, blocco] of xml.matchAll(/<Parcel>([\s\S]*?)<\/Parcel>/g)) {
      const c = (t: string) => (blocco.match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1] || '').replace(/&amp;/g, '&').trim();
      if (/attesa di chiusura/i.test(c('StatoSpedizione'))) continue;   // non ancora partita
      const d = c('Data').match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})/);
      trovate.push({
        numero: `${sede}${c('NumSpedizione')}`, cliente_gls: cli, riferimento: c('RiferimentiCliente') || null, ddt: c('Ddt') || null,
        spedita_at: d ? `${d[3]}-${d[2]}-${d[1]}T${d[4]}:${d[5]}:00+01:00` : null,
        destinatario: c('DenominazioneDestinatario') || null, indirizzo: c('IndirizzoDestinatario') || null,
        citta: c('CittaDestinatario') || null, provincia: c('ProvinciaDestinatario') || null,
      });
    }
  }
  if (!trovate.length) return 0;
  const { data: noti } = await db.rpc('_tc_numeri_noti', { p_numeri: trovate.map(t => t.numero) });
  const conOrdine = new Set((noti || []).map((n: Row) => typeof n === 'string' ? n : Object.values(n)[0]));
  const nuove = trovate.filter(t => !conOrdine.has(t.numero) && t.spedita_at);
  for (let i = 0; i < nuove.length; i += 200) {
    const { error } = await db.from('spedizioni_esterne').upsert(nuove.slice(i, i + 200).map(t => ({ ...t, visto_at: new Date().toISOString() })), { onConflict: 'numero' });
    if (error) throw new Error(`Spedizioni esterne: ${error.message}`);
  }
  // Se nel frattempo l'ordine Shopify ha preso il tracking, la spedizione la segue l'ordine
  if (conOrdine.size) await db.from('spedizioni_esterne').delete().in('numero', [...conOrdine]);
  return nuove.length;
}

async function controllaEsterne(db: SupabaseClient, fine: number) {
  const { data: lista } = await db.rpc('_tc_esterne_da_controllare', { p_n: 200 });
  let n = 0;
  for (const s of (lista || []) as Row[]) {
    if (Date.now() > fine) break;
    let eventi: Evento[] | null = null, dest: Row | null = null;
    try { ({ eventi, dest } = await leggiStorico(s.numero)); }
    catch (e) { console.error('Tracking esterna', s.numero, e); continue; }
    const esito = classifica(eventi, s.giorni_lav || 0, s.giorni_testo || '');
    const ultimo = eventi?.[0];
    await db.from('spedizioni_esterne').update({
      stato: esito.stato, problema: esito.problema, ultimo_evento: ultimo ? inItaliano(ultimo.stato) : null, ultimo_at: ultimo?.at || null,
      eventi: eventi || [], consegnata_at: esito.stato === 'consegnata' ? ultimo?.at : null, controllata_at: new Date().toISOString(),
      ...(dest?.sede ? { deposito: deposito(dest, eventi) } : {}),
    }).eq('numero', s.numero);
    n++;
    await new Promise(r => setTimeout(r, PAUSA_MS));
  }
  return n;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const syncKey = Deno.env.get('SHOPIFY_SYNC_KEY');
  if (!syncKey || req.headers.get('x-sync-key') !== syncKey) {
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: caller } = await db.auth.getUser(jwt);
    if (!caller?.user) return fail('Accesso richiesto', 401);
    const { data: me } = await db.from('app_users').select('is_admin').eq('auth_id', caller.user.id).maybeSingle();
    if (!me?.is_admin) return fail('Solo gli admin', 403);
  }

  const { data: lista, error } = await db.rpc('_tc_spedizioni_da_controllare', { p_n: PER_GIRO });
  if (error) return fail(error.message, 500);
  const { data: tipo } = await db.from('task_tipi').select('id').eq('nome', 'Problema di consegna').maybeSingle();

  const fine = Date.now() + TIME_BUDGET_MS;
  pagina = { ok: 0, ko: 0, errore: '' };
  const conteggio: Record<string, number> = {};
  const avvisi: Row[] = [];
  const avvisiSped = await preparaAvvisi(db);
  let partiti = 0;
  for (const s of (lista || []) as Row[]) {
    if (Date.now() > fine) break;
    let eventi: Evento[] | null = null, cli: string | null = null, dest: Row | null = null;
    try { ({ eventi, cli, dest } = await leggiStorico(s.tracking)); }
    catch (e) { console.error('Tracking', s.tracking, e); continue; }

    let esito = classifica(eventi, s.giorni_lav || 0, s.giorni_testo || '', s.tracking);

    // Confronto con Qapla' per le spedizioni che non vanno lisce: nuovo numero dopo una rietichettatura,
    // eventi che GLS non ci dà, stati diversi. Una richiesta per spedizione, solo per queste.
    let qapla: Qapla | null = null;
    if (['senza_dati', 'ritardo', 'problema'].includes(esito.stato)) {
      qapla = await leggiQapla(s.store_id, s.tracking).catch(e => { console.error('Qapla', s.tracking, e); return null; });
      let daQapla = '';
      if (qapla?.nuovo_tracking) {
        // Rietichettata: lo storico vero è quello del numero nuovo (da GLS, altrimenti da Qapla')
        const n = await leggiStorico(qapla.nuovo_tracking).catch(() => null);
        if (n?.eventi?.length) { eventi = n.eventi; dest = n.dest || dest; }
        else {
          const q2 = await leggiQapla(s.store_id, qapla.nuovo_tracking).catch(() => null);
          if (q2?.eventi.length) eventi = q2.eventi;
        }
        daQapla = `GLS ha rietichettato il pacco: nuovo numero ${qapla.nuovo_tracking} (da Qapla'). `;
      } else if (!eventi?.length && qapla?.eventi.length) {
        eventi = qapla.eventi;
        daQapla = 'Storico letto da Qapla\' (GLS non lo dava). ';
      }
      if (daQapla) esito = classifica(eventi, s.giorni_lav || 0, s.giorni_testo || '', s.tracking);
      if (qapla?.consegnata && esito.stato !== 'consegnata') daQapla += `Per Qapla' è consegnata (${qapla.stato || 'consegnata'}): controlla. `;
      if (daQapla && esito.problema) esito = { ...esito, fare: `${daQapla}${esito.fare}` };
      if (qapla?.nuovo_tracking) s.tracking_nuovo = qapla.nuovo_tracking;
    }
    const ultimo = eventi?.[0];
    await db.from('spedizioni_tracking').upsert({
      ordine_id: s.ordine_id, store_id: s.store_id, numero: s.tracking, spedito_at: s.spedito_at,
      stato: esito.stato, problema: esito.problema, ultimo_evento: ultimo ? inItaliano(ultimo.stato) : null, ultimo_at: ultimo?.at || null,
      eventi: eventi || [], consegnata_at: esito.stato === 'consegnata' ? ultimo?.at : null,
      controllata_at: new Date().toISOString(), ...(cli ? { cliente_gls: cli } : {}),
      ...(dest?.sede ? { deposito: deposito(dest, eventi) } : {}),
      ...(qapla ? { qapla: qaplaBreve(qapla) } : {}),
    });
    // LU86 senza scansioni da 2 giorni lavorativi: si chiede a GLS Lucca il nuovo numero (una volta sola)
    if (daChiedere(s.giorni_lav || 0) && forseRietichettata(s.tracking, eventi)) {
      await chiediNuovoNumero(db, { ordine_id: s.ordine_id, numero: s.tracking, numero_ordine: s.numero_ordine, cliente: s.cliente, spedito_at: s.spedito_at });
    }
    const avvisata = await avvisaCliente(db, s, esito, dest);
    if (avvisata) avvisi.push(avvisata);
    const { data: avviso } = await db.from('spedizioni_tracking').select('avviso_cliente_at, avviso_cliente_esito, svincolata_at, svincolo_tipo, sollecito_cliente_at').eq('ordine_id', s.ordine_id).maybeSingle();
    const sollecito = await sollecitaCliente(db, s, esito, eventi, avviso).catch(e => { console.error('Sollecito cliente', s.numero_ordine, e); return null; });
    if (sollecito) avvisi.push(sollecito);
    await avvisoSpedizione(db, avvisiSped, s, esito, eventi, avviso).catch(e => console.error('Avviso spedizione', s.numero_ordine, e));
    await aggiornaTask(db, s, esito, eventi, tipo?.id || null, avviso, dest);
    await chiudiTaskMail(db, s, esito, eventi).catch(e => console.error('Chiusura task mail', s.numero_ordine, e));
    await svincoliInCoda(db, s, esito, eventi).catch(e => console.error('Svincoli in coda', s.numero_ordine, e));
    if (esito.stato === 'in_viaggio') partiti += await rispondiPartito(db, s).catch(e => { console.error('Risposta ordine partito', s.numero_ordine, e); return 0; });
    conteggio[esito.stato] = (conteggio[esito.stato] || 0) + 1;
    await new Promise(r => setTimeout(r, PAUSA_MS));
  }

  // Consegne firmate da altri: «è arrivato?» il giorno dopo; poi il registro degli avvisi
  await avvisiConsegnaTerzi(db, avvisiSped).catch(e => console.error('Avvisi consegna a terzi', e));
  await registraAvvisi(db, avvisiSped).catch(e => console.error('Registro avvisi', e));

  // Spedizioni del conto GLS senza ordine Shopify: elenco aggiornato, poi tracking col tempo che resta
  let esterne = 0, esterneControllate = 0;
  try { esterne = await elencoGls(db); } catch (e) { console.error('Elenco GLS', e); }
  try { esterneControllate = await controllaEsterne(db, fine + 30_000); } catch (e) { console.error('Esterne', e); }
  await salvaStatoPagina(db, pagina).catch(e => console.error('Stato pagina GLS', e));

  // Registro delle automazioni: una riga solo per i giri che hanno scritto a qualcuno
  if (avvisi.length) {
    const errori = avvisi.filter(a => a.esito === 'errore');
    await db.from('automazione_esecuzioni').insert({
      nome: 'avviso-giacenza', stato: errori.length ? 'errore' : 'ok', fine: new Date().toISOString(),
      riepilogo: { mail: avvisi.length - errori.length, errori: errori.length },
      output: avvisi.map(a => `${a.ordine} (${a.negozio}) · ${a.problema} · ${a.a} · ${a.esito}${a.errore ? `: ${a.errore}` : ''}`).join('\n'),
    });
  }
  return reply({ success: true, conteggio, avvisi: avvisi.length, risposte_partiti: partiti, esterne, esterne_controllate: esterneControllate, pagina_gls: pagina });
});
