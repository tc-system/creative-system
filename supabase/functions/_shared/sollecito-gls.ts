// T&C Factory — Sollecito a GLS insieme alla risposta al cliente (Riccardo 2026-12-16).
//
// Se la risposta dice che abbiamo sollecitato GLS, la mail a GLS dev'esserci davvero: mail-send la prepara in Bozze
// (mail_bozze, da riccardo@tcfactory.it alla sede di Lucca) subito prima della risposta e il gestionale la apre
// dopo l'invio. Le mail a GLS non partono mai da sole: le invia una persona (Riccardo 2026-12-18).
// Se la bozza non si prepara, non parte nemmeno la risposta. Vale il testo che si sta inviando: tolta la frase,
// niente sollecito. Primo sollecito (modello 'gls-sollecito') solo se a GLS per quel tracking non è mai stata
// scritta nessuna mail; dopo, la risposta dice che mandiamo un secondo sollecito ('gls-sollecito-secondo').

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { bozzaGls } from './bozza-gls.ts';
import { mailOriginale, testiMail } from './testi-mail.ts';
import { diceSecondo, diceSollecito, scegliSpedizioni } from './sollecito-testo.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const APPENA_MS = 48 * 3_600_000;   // primo sollecito appena preparato: la frase «abbiamo sollecitato» è ancora quella giusta

const giorno = (iso: unknown) => iso ? new Date(String(iso)).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long' }) : '';

// Mail già mandate a GLS per un tracking (di qualsiasi tipo e da qualsiasi casella) e ultima risposta di GLS
export async function contattiGls(db: SupabaseClient, numero: string): Promise<{ scritto_at: string | null; risposta_at: string | null; risposta: string }> {
  const cifre = String(numero || '').replace(/\D/g, '');
  if (cifre.length < 7) return { scritto_at: null, risposta_at: null, risposta: '' };
  const { data, error } = await db.from('mail_messaggi').select('direzione, ricevuto_at, testo')
    .or('a.ilike.*gls-italy*,da_email.ilike.*gls-italy*').or(`oggetto.ilike.*${cifre}*,testo.ilike.*${cifre}*`)
    .order('ricevuto_at', { ascending: false }).limit(20);
  if (error) throw new Error(`mail a GLS non controllabili: ${error.message}`);
  const out = (data || []).find((m: Row) => m.direzione === 'out'), inn = (data || []).find((m: Row) => m.direzione === 'in');
  return { scritto_at: out?.ricevuto_at || null, risposta_at: inn?.ricevuto_at || null, risposta: String(inn?.testo || '').replace(/\s+/g, ' ').slice(0, 200) };
}

const MITTENTI: Record<string, string> = { '2067': 'T&C Factory', '5456': 'Bien Jugado' };
const IN_CONSEGNA = /delivery scheduled during the day|nel corso della giornata odierna|in consegna/i;
const RIMANDATA = /network delay|ritardo nel network|first next business day|first available|giorno lavorativo successivo|primo giorno lavorativo|tentativo di consegna/i;
const ARRIVATA = /arrived at final depot|arrivata nella sede gls locale/i;
const roma = (iso: unknown, o: Intl.DateTimeFormatOptions) => new Date(String(iso)).toLocaleString('it-IT', { timeZone: 'Europe/Rome', ...o });
const giornoLungo = (iso: unknown) => iso ? roma(iso, { weekday: 'long', day: 'numeric', month: 'long' }) : '';
const NON_ARRIVATA = /did not arrive at the receiving|has not yet arrived at the receiving|non e'? arrivata presso la sede gls destinataria/i;
const HUB = /smistamento|hub/i;
const elenco = (xs: string[]) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`;
// «21 e 22 dicembre», «30 novembre e 1 dicembre»: il mese una volta sola per gruppo
function elencoGiorni(isos: string[]): string {
  const gruppi: { mese: string; giorni: string[] }[] = [];
  for (const iso of isos) {
    const mese = roma(iso, { month: 'long' }), g = roma(iso, { day: 'numeric' });
    const ultimo = gruppi[gruppi.length - 1];
    if (ultimo?.mese === mese) ultimo.giorni.push(g); else gruppi.push({ mese, giorni: [g] });
  }
  return elenco(gruppi.map(x => `${elenco(x.giorni)} ${x.mese}`));
}

// Storico delle scansioni dal più vecchio, una riga per scansione: «gio 18/12 11:12 · Termoli · Arrivata nella Sede GLS locale.»
function storico(eventi: Row[]): string {
  return [...eventi].reverse().map(e => {
    const quando = `${roma(e.at, { weekday: 'short' })} ${roma(e.at, { day: '2-digit', month: '2-digit' })} ${roma(e.at, { hour: '2-digit', minute: '2-digit' })}`;
    const stato = String(e.codice) === '909' ? 'Etichetta creata dal mittente.' : String(e.stato || '').trim();
    return [quando, e.luogo, stato + (e.nota ? ` (${e.nota})` : '')].filter(Boolean).join(' · ');
  }).join('\n');
}

// Cosa non va, detto in chiaro dalla storia delle scansioni (la prima cosa che legge chi apre la mail)
function problema(s: Row, nonRitirata: boolean, giorni?: number | null): string {
  const eventi = ((s.eventi || []) as Row[]).filter(e => e.at);
  const dopo = giorni ? ` Sono passati ${giorni} giorni lavorativi dalla spedizione.` : '';
  if (nonRitirata) return `Sul tracking non risulta nessuna scansione dopo la creazione dell'etichetta${s.spedito_at ? ` (${giorno(s.spedito_at)})` : ''}: il pacco è stato ritirato? Se è stato rietichettato, ci indicate il nuovo numero di spedizione?`;
  const giorniDi = (re: RegExp) => {
    const visti = new Set<string>();
    return eventi.filter(e => re.test(String(e.stato || ''))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      .filter(e => !visti.has(giorno(e.at)) && !!visti.add(giorno(e.at))).map(e => String(e.at));
  };
  const arrivo = eventi.filter(e => ARRIVATA.test(String(e.stato || ''))).pop();
  const luogo = arrivo?.luogo || s.deposito?.luogo_eventi || s.deposito?.sede || '';
  const sede = luogo ? `nella vostra sede di ${luogo}` : 'nella sede GLS di destinazione';
  const inConsegna = giorniDi(IN_CONSEGNA), rimandata = eventi.some(e => RIMANDATA.test(String(e.stato || '')));
  if (inConsegna.length) {
    const arrivato = arrivo ? `Il pacco è arrivato ${sede} il ${giorno(arrivo.at)} ed è` : 'Il pacco è';
    const esito = inConsegna.length > 1 ? (rimandata ? 'ma ogni volta è stato rimandato al giorno lavorativo successivo senza essere consegnato' : 'ma non è mai stato consegnato')
      : (rimandata ? 'ma è stato rimandato al giorno lavorativo successivo senza essere consegnato' : 'ma non è stato consegnato');
    return `${arrivato} stato messo in consegna il ${elencoGiorni(inConsegna)}, ${esito}.${dopo}`;
  }
  if (arrivo) return `Il pacco è fermo ${sede} dal ${giorno(arrivo.at)} e non è ancora stato messo in consegna.${dopo}`;
  const ultimo = eventi[0];
  if (ultimo && NON_ARRIVATA.test(String(ultimo.stato || ''))) return `Il ${giorno(ultimo.at)} il pacco risultava non ancora arrivato nella sede di destinazione${ultimo.luogo ? ` (${ultimo.luogo})` : ''} e da allora non risulta più movimentato.${dopo}`;
  if (ultimo) return `L'ultima scansione è del ${giorno(ultimo.at)}${HUB.test(String(ultimo.luogo || '')) ? ' al centro di smistamento' : ultimo.luogo ? ` a ${ultimo.luogo}` : ''} e da allora il pacco non risulta più movimentato.${dopo}`;
  return `Il destinatario non ha ancora ricevuto il pacco.${dopo}`;
}

// Dati del modello; non_ritirata: nessuna scansione dopo la creazione dell'etichetta. giorni: lavorativi dalla spedizione
export function valori(s: Row, scritto: string | null, giorni?: number | null) {
  const i = s.ordine.indirizzo || {};
  const eventi = (s.eventi || []) as Row[];
  const nonRitirata = !eventi.some(e => String(e.codice) !== '909');
  const d = s.deposito || {};
  const luogo = d.luogo_eventi && d.luogo_eventi !== d.sede && !HUB.test(d.luogo_eventi) ? ` (${d.luogo_eventi})` : '';
  const cod = s.cliente_gls ? String(s.cliente_gls) : '';
  return {
    tracking: s.numero, ordine: s.ordine.numero, cliente: s.ordine.cliente || i.nome || '',
    spedita_il: giornoLungo(s.spedito_at), scritto_il: giornoLungo(scritto),
    ultimo_aggiornamento: s.ultimo_evento ? `${s.ultimo_evento}${s.ultimo_at ? ` (${giorno(s.ultimo_at)})` : ''}` : '',
    indirizzo: [i.via, `${i.cap || ''} ${i.citta || ''}`.trim(), i.provincia].filter(Boolean).join(', '),
    telefono: s.ordine.telefono || i.telefono || '',
    codice_cliente: cod ? `${cod}${MITTENTI[cod] ? ` (${MITTENTI[cod]})` : ''}` : '',
    sede_destinazione: d.sede ? `${d.sede}${luogo}` : '',
    problema: problema(s, nonRitirata, giorni),
    storico: storico(eventi),
    non_ritirata: nonRitirata,
  };
}

// Sollecito pronto in Bozze per chi risponde al cliente; se c'è già una bozza a GLS per quel tracking si usa quella
async function preparaBozza(db: SupabaseClient, s: Row, scritto: string | null, persona: string, secondo: boolean): Promise<string> {
  const m = mailOriginale(await testiMail(db), secondo ? 'gls-sollecito-secondo' : 'gls-sollecito', valori(s, scritto));
  return await bozzaGls(db, {
    oggetto: m.oggetto, testo: m.testo, per: persona,
    nota: `${secondo ? 'Secondo sollecito' : 'Sollecito'} per ${s.ordine.numero}: si manda a mano`,
  });
}

export type EsitoSollecito = { bozze: { tracking: string; bozza: string; secondo: boolean }[] };

// Prepara in Bozze il sollecito (primo o secondo). Errore se la risposta direbbe una cosa non vera.
// email: cliente a cui si risponde. mailIds: mail della conversazione (i loro task dicono di quale ordine si parla).
export async function sollecitaGls(db: SupabaseClient, testo: string, email: string, mailIds: string[], persona: string): Promise<EsitoSollecito> {
  const esito: EsitoSollecito = { bozze: [] };
  const secondo = diceSecondo(testo);
  if (!secondo && !diceSollecito(testo)) return esito;
  const aiuto = 'Togli la frase sul sollecito dalla risposta, oppure scrivi tu a GLS e riformulala.';

  const { data: tasks } = await db.from('tasks').select('analisi').in('mail_id', mailIds);
  const citati = (tasks || []).flatMap((t: Row) => (t.analisi?.ordini || []) as Row[]).filter(o => o.verificato);
  const campi = 'id, store_id, numero, cliente, telefono, indirizzo';
  const { data: suoi } = await db.from('shopify_orders').select(campi).ilike('email', email.replace(/([%_\\])/g, '\\$1')).is('annullato_at', null)
    .order('creato_at', { ascending: false }).limit(20);
  const ordini = new Map<string, Row>((suoi || []).map((o: Row) => [o.id, o]));
  for (const c of citati) {
    const { data: o } = await db.from('shopify_orders').select(campi).eq('store_id', c.negozio).eq('numero', c.numero).maybeSingle();
    if (o) ordini.set(o.id, o);
  }
  const { data: sped } = ordini.size
    ? await db.from('spedizioni_tracking').select('ordine_id, numero, spedito_at, stato, ultimo_evento, ultimo_at, eventi, consegnata_at, sollecito_gls_at, cliente_gls, deposito').in('ordine_id', [...ordini.keys()])
    : { data: [] };
  const scelte = scegliSpedizioni(testo, (sped || []).filter((s: Row) => s.numero && !s.consegnata_at && s.stato !== 'consegnata')
    .map((s: Row) => ({ ...s, ordine: ordini.get(s.ordine_id)! })), citati);
  if (!scelte.length) throw new Error(`la risposta parla di un sollecito a GLS, ma non si capisce per quale spedizione. ${aiuto}`);

  // Prima si controllano tutte, poi si manda: così non ne parte una sola di due
  const contatti = new Map<string, string | null>(), inviate = new Set<string>();
  for (const s of scelte as Row[]) {
    const mandata = (await contattiGls(db, s.numero)).scritto_at;
    const scritto = [mandata, s.sollecito_gls_at].filter(Boolean).sort().pop() || null;
    contatti.set(s.ordine_id, scritto);
    if (mandata) inviate.add(s.ordine_id);
    const appena = s.sollecito_gls_at && Date.now() - Date.parse(s.sollecito_gls_at) < APPENA_MS;
    if (!secondo && scritto && !appena) {
      throw new Error(`a GLS abbiamo già scritto per ${s.numero} il ${giorno(scritto)}: scrivi al cliente che mandiamo un secondo sollecito a GLS. La mail a GLS si apre dopo la risposta e la mandi tu`);
    }
  }

  for (const s of scelte as Row[]) {
    const scritto = contatti.get(s.ordine_id) || null;
    if (!secondo && inviate.has(s.ordine_id)) continue;   // il primo, preparato poco fa, è già stato mandato a GLS
    // Primo sollecito: si segna subito, così il giro LU86 non scrive a GLS per lo stesso pacco
    const segnato = !secondo && !s.sollecito_gls_at;
    if (segnato) await db.from('spedizioni_tracking').update({ sollecito_gls_at: new Date().toISOString() }).eq('ordine_id', s.ordine_id).is('sollecito_gls_at', null);
    try {
      esito.bozze.push({ tracking: s.numero, secondo, bozza: await preparaBozza(db, s, scritto, persona, secondo) });
    } catch (e) {
      if (segnato) await db.from('spedizioni_tracking').update({ sollecito_gls_at: null }).eq('ordine_id', s.ordine_id);
      throw new Error(`il sollecito a GLS non si è preparato (${e instanceof Error ? e.message : e}), quindi non ho mandato nemmeno la risposta`);
    }
  }
  return esito;
}
