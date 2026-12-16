// T&C Factory — Sollecito a GLS insieme alla risposta al cliente (Riccardo 2026-12-16).
//
// Se la risposta dice che abbiamo sollecitato GLS, il sollecito deve partire davvero: mail-send lo manda
// alla sede di partenza (Lucca, da riccardo@tcfactory.it) subito prima della risposta. Se non riesce, non parte
// nemmeno la risposta. Vale il testo che si sta inviando: tolta la frase, niente sollecito.
// Da solo parte solo il PRIMO sollecito, e solo se a GLS per quel tracking non è mai stata scritta nessuna mail.
// Il secondo è sempre manuale: la risposta dice che mandiamo un secondo sollecito e la mail a GLS si prepara in
// Bozze (mail_bozze), la apre il gestionale dopo la risposta e la invia una persona.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaNuova } from './mail.ts';
import { mailOriginale, testiMail } from './testi-mail.ts';
import { diceSecondo, diceSollecito, scegliSpedizioni } from './sollecito-testo.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const GLS_LUCCA = 'lucca@gls-italy.com';
const CASELLA = 'tcfactory';   // a GLS si scrive sempre da riccardo@tcfactory.it
const APPENA_MS = 48 * 3_600_000;   // sollecito automatico appena partito: la frase «abbiamo sollecitato» è ancora quella giusta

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

// Dati del modello; non_ritirata: nessuna scansione dopo la creazione dell'etichetta
function valori(s: Row, scritto: string | null) {
  const i = s.ordine.indirizzo || {};
  return {
    tracking: s.numero, ordine: s.ordine.numero, cliente: s.ordine.cliente || i.nome || '',
    spedita_il: giorno(s.spedito_at), scritto_il: giorno(scritto),
    ultimo_aggiornamento: s.ultimo_evento ? `${s.ultimo_evento}${s.ultimo_at ? ` (${giorno(s.ultimo_at)})` : ''}` : '',
    indirizzo: [i.via, `${i.cap || ''} ${i.citta || ''}`.trim(), i.provincia].filter(Boolean).join(', '),
    telefono: s.ordine.telefono || i.telefono || '',
    non_ritirata: !((s.eventi || []) as Row[]).some(e => String(e.codice) !== '909'),
  };
}

// Secondo sollecito pronto in Bozze per chi risponde al cliente; se c'è già una bozza per quel tracking si usa quella
async function preparaSecondo(db: SupabaseClient, s: Row, scritto: string | null, persona: string): Promise<string> {
  const { data: gia } = await db.from('mail_bozze').select('id').is('inviata_at', null).ilike('a', '%@gls-italy.com').ilike('oggetto', `%${s.numero}%`).limit(1);
  if (gia?.length) return gia[0].id;
  const m = mailOriginale(await testiMail(db), 'gls-sollecito-secondo', valori(s, scritto));
  const { data, error } = await db.from('mail_bozze').insert({
    per: persona, casella_id: CASELLA, a: GLS_LUCCA, a_nome: 'GLS', oggetto: m.oggetto, testo: m.testo,
    nota: `Secondo sollecito per ${s.ordine.numero}: si manda a mano`, creata_da: 'cervello',
  }).select('id').single();
  if (error) throw new Error(`secondo sollecito non preparato: ${error.message}`);
  return data.id;
}

export type EsitoSollecito = { inviati: string[]; secondi: { tracking: string; bozza: string }[] };

// Primo sollecito: lo manda. Secondo: prepara la bozza. Errore se la risposta direbbe una cosa non vera.
// email: cliente a cui si risponde. mailIds: mail della conversazione (i loro task dicono di quale ordine si parla).
export async function sollecitaGls(db: SupabaseClient, testo: string, email: string, mailIds: string[], persona: string): Promise<EsitoSollecito> {
  const esito: EsitoSollecito = { inviati: [], secondi: [] };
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
    ? await db.from('spedizioni_tracking').select('ordine_id, numero, spedito_at, stato, ultimo_evento, ultimo_at, eventi, consegnata_at, sollecito_gls_at').in('ordine_id', [...ordini.keys()])
    : { data: [] };
  const scelte = scegliSpedizioni(testo, (sped || []).filter((s: Row) => s.numero && !s.consegnata_at && s.stato !== 'consegnata')
    .map((s: Row) => ({ ...s, ordine: ordini.get(s.ordine_id)! })), citati);
  if (!scelte.length) throw new Error(`la risposta parla di un sollecito a GLS, ma non si capisce per quale spedizione. ${aiuto}`);

  // Prima si controllano tutte, poi si manda: così non ne parte una sola di due
  const contatti = new Map<string, string | null>();
  for (const s of scelte as Row[]) {
    const scritto = [(await contattiGls(db, s.numero)).scritto_at, s.sollecito_gls_at].filter(Boolean).sort().pop() || null;
    contatti.set(s.ordine_id, scritto);
    const appena = s.sollecito_gls_at && Date.now() - Date.parse(s.sollecito_gls_at) < APPENA_MS;
    if (!secondo && scritto && !appena) {
      throw new Error(`a GLS abbiamo già scritto per ${s.numero} il ${giorno(scritto)}: scrivi al cliente che mandiamo un secondo sollecito a GLS. La mail a GLS si apre dopo la risposta e la mandi tu`);
    }
  }

  for (const s of scelte as Row[]) {
    const scritto = contatti.get(s.ordine_id) || null;
    if (secondo) { esito.secondi.push({ tracking: s.numero, bozza: await preparaSecondo(db, s, scritto, persona) }); continue; }
    if (scritto) { esito.inviati.push(s.numero); continue; }   // partito poco fa (es. la risposta al cliente non era riuscita)
    // Prenota: due invii insieme non sollecitano due volte
    const { data: preso, error } = await db.from('spedizioni_tracking').update({ sollecito_gls_at: new Date().toISOString() })
      .eq('ordine_id', s.ordine_id).is('sollecito_gls_at', null).select('ordine_id');
    if (error) throw new Error(`sollecito a GLS non riuscito: ${error.message}`);
    if (!preso?.length) { esito.inviati.push(s.numero); continue; }
    try {
      const { data: casella } = await db.from('mail_caselle').select('*').eq('id', CASELLA).maybeSingle();
      if (!casella) throw new Error('casella riccardo@tcfactory.it non trovata');
      // Testo in Centro di controllo → Mail (mail_testi 'gls-sollecito')
      const m = mailOriginale(await testiMail(db), 'gls-sollecito', valori(s, null));
      await inviaNuova(db, casella, GLS_LUCCA, 'GLS', m.oggetto, m.testo);
      esito.inviati.push(s.numero);
    } catch (e) {
      await db.from('spedizioni_tracking').update({ sollecito_gls_at: null }).eq('ordine_id', s.ordine_id);
      throw new Error(`il sollecito a GLS non è partito (${e instanceof Error ? e.message : e}), quindi non ho mandato nemmeno la risposta`);
    }
  }
  return esito;
}
