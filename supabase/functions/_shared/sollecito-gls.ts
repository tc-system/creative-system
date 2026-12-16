// T&C Factory — Sollecito a GLS insieme alla risposta al cliente (Riccardo 2026-12-16).
//
// Se la risposta dice che abbiamo sollecitato GLS, il sollecito deve partire davvero: mail-send lo manda
// alla sede di partenza (Lucca, da riccardo@tcfactory.it) subito prima della risposta. Se non riesce, non parte
// nemmeno la risposta. Vale il testo che si sta inviando: tolta la frase, niente sollecito.
// Uno per spedizione ogni 48 ore (spedizioni_tracking.sollecito_gls_at): nel frattempo la frase è già vera.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaNuova } from './mail.ts';
import { mailOriginale, testiMail } from './testi-mail.ts';
import { diceSollecito, scegliSpedizioni } from './sollecito-testo.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const GLS_LUCCA = 'lucca@gls-italy.com';
const CASELLA = 'tcfactory';   // a GLS si scrive sempre da riccardo@tcfactory.it
const PAUSA_MS = 48 * 3_600_000;

const giorno = (iso: unknown) => iso ? new Date(String(iso)).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long' }) : '';

// Manda i solleciti promessi nel testo. Ritorna i tracking per cui la frase è vera; errore se non si riesce a renderla vera.
// email: cliente a cui si risponde. mailIds: mail della conversazione (i loro task dicono di quale ordine si parla).
export async function sollecitaGls(db: SupabaseClient, testo: string, email: string, mailIds: string[]): Promise<string[]> {
  if (!diceSollecito(testo)) return [];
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
    ? await db.from('spedizioni_tracking').select('ordine_id, numero, spedito_at, stato, ultimo_evento, ultimo_at, consegnata_at, sollecito_gls_at').in('ordine_id', [...ordini.keys()])
    : { data: [] };
  const scelte = scegliSpedizioni(testo, (sped || []).filter((s: Row) => s.numero && !s.consegnata_at && s.stato !== 'consegnata')
    .map((s: Row) => ({ ...s, ordine: ordini.get(s.ordine_id)! })), citati);
  if (!scelte.length) throw new Error(`la risposta dice che abbiamo sollecitato GLS, ma non si capisce per quale spedizione. ${aiuto}`);

  const fatti: string[] = [];
  for (const s of scelte as Row[]) {
    const ora = new Date().toISOString(), limite = new Date(Date.now() - PAUSA_MS).toISOString();
    // Prenota: due invii insieme non sollecitano due volte
    const { data: preso, error } = await db.from('spedizioni_tracking').update({ sollecito_gls_at: ora })
      .eq('ordine_id', s.ordine_id).or(`sollecito_gls_at.is.null,sollecito_gls_at.lt.${limite}`).select('ordine_id');
    if (error) throw new Error(`sollecito a GLS non riuscito: ${error.message}`);
    if (!preso?.length) { fatti.push(s.numero); continue; }   // già sollecitata nelle ultime 48 ore
    try {
      const { data: casella } = await db.from('mail_caselle').select('*').eq('id', CASELLA).maybeSingle();
      if (!casella) throw new Error('casella riccardo@tcfactory.it non trovata');
      const i = s.ordine.indirizzo || {};
      // Testo in Centro di controllo → Mail (mail_testi 'gls-sollecito')
      const m = mailOriginale(await testiMail(db), 'gls-sollecito', {
        tracking: s.numero, ordine: s.ordine.numero, cliente: s.ordine.cliente || i.nome || '',
        spedita_il: giorno(s.spedito_at),
        ultimo_aggiornamento: s.ultimo_evento ? `${s.ultimo_evento}${s.ultimo_at ? ` (${giorno(s.ultimo_at)})` : ''}` : '',
        indirizzo: [i.via, `${i.cap || ''} ${i.citta || ''}`.trim(), i.provincia].filter(Boolean).join(', '),
        telefono: s.ordine.telefono || i.telefono || '',
      });
      await inviaNuova(db, casella, GLS_LUCCA, 'GLS', m.oggetto, m.testo);
      fatti.push(s.numero);
    } catch (e) {
      await db.from('spedizioni_tracking').update({ sollecito_gls_at: s.sollecito_gls_at || null }).eq('ordine_id', s.ordine_id);
      throw new Error(`il sollecito a GLS non è partito (${e instanceof Error ? e.message : e}), quindi non ho mandato nemmeno la risposta`);
    }
  }
  return fatti;
}
