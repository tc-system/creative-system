// T&C Factory — Tasto «Sollecito» nella mail del cliente (Riccardo 2026-12-23)
//
// Il cliente chiede un sollecito: il gestionale controlla se la consegna è davvero in ritardo, prepara la mail
// a GLS Lucca e la risposta al cliente, e le mostra in un popup. Non parte niente da solo: quando la persona
// preme «Invia sollecito», parte prima la mail a GLS (da riccardo@tcfactory.it, Gessica sempre in copia via
// _shared/mail.ts) e subito dopo la risposta al cliente. Se GLS non parte, al cliente non si scrive niente.
// Primo sollecito o secondo (se a GLS si è già scritto per quel tracking): stessi modelli di sollecito-gls.ts.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { CASELLA_GLS, GLS_LUCCA } from './bozza-gls.ts';
import { contattiGls, valori } from './sollecito-gls.ts';
import { mailOriginale, testiMail } from './testi-mail.ts';
import { inviaNuova } from './mail.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const GIORNI_RITARDO = 3;   // come tracking-check: oltre 3 giorni lavorativi dalla spedizione è un ritardo
const IN_CONSEGNA = /delivery scheduled during the day|nel corso della giornata odierna|in consegna/i;
const RIMANDATA = /network delay|ritardo nel network|first next business day|first available|giorno lavorativo successivo|primo giorno lavorativo|tentativo di consegna/i;
const CONSEGNATA = /^delivered|^consegnata/i;

const romaGiorno = (iso: unknown) => new Date(String(iso)).toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
const giorno = (iso: unknown) => iso ? new Date(String(iso)).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long' }) : '';

export type Verifica = { ritardo: boolean; consegnata: boolean; motivi: string[]; riepilogo: string; situazione: string; giorni: number | null };

// La consegna è davvero in ritardo? Motivi leggibili per chi decide se mandare il sollecito
export async function verificaRitardo(db: SupabaseClient, s: Row): Promise<Verifica> {
  const eventi = (s.eventi || []) as Row[];   // dal più recente
  const consegnata = !!s.consegnata_at || s.stato === 'consegnata' || CONSEGNATA.test(String(eventi[0]?.stato || ''));
  let giorni: number | null = null;
  if (s.spedito_at) {
    const { data } = await db.rpc('tc_giorni_lavorativi', { p_da: romaGiorno(s.spedito_at), p_a: romaGiorno(new Date().toISOString()) });
    giorni = typeof data === 'number' ? data : null;
  }
  const spedita = s.spedito_at ? `spedita il ${giorno(s.spedito_at)}` : 'data di spedizione non nota';
  if (consegnata) {
    const quando = s.consegnata_at || eventi[0]?.at;
    return { ritardo: false, consegnata: true, motivi: [], giorni, riepilogo: `GLS la dà consegnata${quando ? ` il ${giorno(quando)}` : ''}: controlla con il cliente prima di sollecitare.`, situazione: 'risulta consegnata' };
  }

  const motivi: string[] = [];
  const giorniInConsegna = new Set(eventi.filter(e => IN_CONSEGNA.test(String(e.stato || ''))).map(e => romaGiorno(e.at))).size;
  const rimandata = eventi.some(e => RIMANDATA.test(String(e.stato || '')));
  if (giorniInConsegna >= 2) motivi.push(`In consegna in ${giorniInConsegna} giorni diversi senza essere consegnata${rimandata ? ' (rimandata al giorno dopo)' : ''}`);
  else if (giorniInConsegna && rimandata) motivi.push('Era in consegna ma è stata rimandata');
  if (['problema', 'ritardo'].includes(s.stato) && s.problema) motivi.push(String(s.problema));
  if (!eventi.length && (giorni ?? 0) >= 2) motivi.push('Nessuna scansione GLS dopo la creazione dell\'etichetta');
  // Il controllo del tracking scrive già «In ritardo: N giorni dalla spedizione»: al suo posto la riga con la data
  const i = motivi.findIndex(m => /^In ritardo:/i.test(m));
  if (i >= 0 && giorni !== null && giorni >= GIORNI_RITARDO) motivi.splice(i, 1);
  if (giorni !== null && giorni >= GIORNI_RITARDO) motivi.push(`${giorni} giorni lavorativi dalla spedizione (${spedita})`);
  const unici = [...new Set(motivi)];

  const ultimo = s.ultimo_evento ? `ultimo stato: ${s.ultimo_evento}${s.ultimo_at ? ` (${giorno(s.ultimo_at)})` : ''}` : 'nessun aggiornamento sul tracking';
  const ritardo = unici.length > 0;
  const situazione = giorniInConsegna >= 2 ? `risulta in consegna da ${giorniInConsegna} giorni ma non ti è ancora arrivata`
    : !eventi.length ? 'sul tracking di GLS non risultano ancora aggiornamenti'
    : giorni !== null && giorni >= GIORNI_RITARDO ? `è partita il ${giorno(s.spedito_at)} e non ti è ancora arrivata`
    : 'non ti è ancora arrivata';
  return {
    ritardo, consegnata: false, motivi: unici, giorni, situazione,
    riepilogo: ritardo ? `${spedita}, ${ultimo}` : `Nei tempi: ${spedita}${giorni !== null ? `, ${giorni === 1 ? '1 giorno lavorativo' : `${giorni} giorni lavorativi`} fa` : ''}; ${ultimo}.`,
  };
}

// Spedizione dell'ordine scelto, o dell'ultimo ordine del cliente con tracking
async function spedizione(db: SupabaseClient, email: string, ordineId?: string): Promise<Row> {
  const campi = 'id, store_id, numero, cliente, telefono, indirizzo, email';
  let ordini: Row[] = [];
  if (ordineId) {
    const { data } = await db.from('shopify_orders').select(campi).eq('id', ordineId).maybeSingle();
    if (data) ordini = [data];
  } else {
    const { data } = await db.from('shopify_orders').select(campi).ilike('email', email.replace(/([%_\\])/g, '\\$1')).is('annullato_at', null)
      .order('creato_at', { ascending: false }).limit(20);
    ordini = data || [];
  }
  if (!ordini.length) throw new Error('Non trovo l\'ordine del cliente: scegli l\'ordine sotto i modelli');
  const { data: sped } = await db.from('spedizioni_tracking')
    .select('ordine_id, numero, spedito_at, stato, problema, ultimo_evento, ultimo_at, eventi, consegnata_at, sollecito_gls_at, cliente_gls, deposito')
    .in('ordine_id', ordini.map(o => o.id));
  const perOrdine = new Map((sped || []).map((s: Row) => [s.ordine_id, s]));
  const o = ordini.find(x => perOrdine.has(x.id));
  if (!o) throw new Error(`L'ordine ${ordini[0].numero} non ha ancora un tracking GLS controllato dal gestionale`);
  return { ...perOrdine.get(o.id)!, ordine: o };
}

// Mail a GLS e risposta al cliente pronte per il popup (non si salva e non parte niente)
export async function preparaSollecito(db: SupabaseClient, mail: Row, ordineId?: string) {
  const s = await spedizione(db, mail.da_email, ordineId);
  const verifica = await verificaRitardo(db, s);
  const contatti = await contattiGls(db, s.numero);
  const scritto = [contatti.scritto_at, s.sollecito_gls_at].filter(Boolean).sort().pop() || null;
  const secondo = !!scritto;
  const testi = await testiMail(db);
  const gls = mailOriginale(testi, secondo ? 'gls-sollecito-secondo' : 'gls-sollecito', valori(s, scritto, verifica.giorni));
  const nome = String(mail.da_nome || s.ordine.cliente || '').trim().split(/\s+/)[0] || '';
  const cliente = mailOriginale(testi, 'cliente-sollecito', {
    nome, ordine: s.ordine.numero, tracking: s.numero, situazione: verifica.situazione, primo: !secondo, secondo,
  });
  return {
    ordine: { id: s.ordine.id, numero: s.ordine.numero }, tracking: s.numero, verifica, secondo,
    scritto_il: scritto ? giorno(scritto) : null, risposta_gls: contatti.risposta_at ? { il: giorno(contatti.risposta_at), testo: contatti.risposta } : null,
    gls: { a: GLS_LUCCA, casella: CASELLA_GLS, oggetto: gls.oggetto, testo: gls.testo },
    cliente: { testo: cliente.testo },
  };
}

// Manda il sollecito a GLS (premuto «Invia sollecito»). Ritorna il tracking; errore se non parte.
export async function inviaSollecitoGls(db: SupabaseClient, ordineId: string, oggetto: string, testo: string, persona: string) {
  const { data: s } = await db.from('spedizioni_tracking').select('ordine_id, numero, sollecito_gls_at').eq('ordine_id', ordineId).maybeSingle();
  if (!s?.numero) throw new Error('Spedizione non trovata');
  if (!oggetto.trim() || !testo.trim()) throw new Error('Scrivi oggetto e testo della mail a GLS');
  if (/\{[a-z_]+\}|\[[^\]\n]{2,300}\]/.test(oggetto + testo)) throw new Error('La mail a GLS contiene ancora un segnaposto');
  const { data: casella } = await db.from('mail_caselle').select('*').eq('id', CASELLA_GLS).maybeSingle();
  if (!casella) throw new Error('Casella riccardo@tcfactory.it non trovata');
  const segnato = !s.sollecito_gls_at;
  // Si segna prima: così il giro LU86 non scrive a GLS per lo stesso pacco nel frattempo
  if (segnato) await db.from('spedizioni_tracking').update({ sollecito_gls_at: new Date().toISOString() }).eq('ordine_id', ordineId).is('sollecito_gls_at', null);
  try {
    await inviaNuova(db, casella, GLS_LUCCA, 'GLS', oggetto.trim(), testo.trim(), { persona });
  } catch (e) {
    if (segnato) await db.from('spedizioni_tracking').update({ sollecito_gls_at: null }).eq('ordine_id', ordineId);
    throw e;
  }
  // Bozze di sollecito per lo stesso pacco ancora da mandare: superate da questa
  await db.from('mail_bozze').update({ inviata_at: new Date().toISOString(), inviata_da: persona })
    .is('inviata_at', null).eq('a', GLS_LUCCA).ilike('oggetto', `%${s.numero}%sollecito%`);
  return s.numero as string;
}
