// T&C Factory — Spedizioni GLS LU86 forse rietichettate
//
// Le etichette che iniziano per LU86 (invece del solito LU66) spesso GLS le rietichetta con un numero
// nuovo: il tracking vecchio resta senza nessuna scansione anche se il pacco viaggia. Dopo un giorno
// lavorativo senza scansioni si chiede a GLS Lucca, una volta sola per spedizione, se il pacco è stato
// ritirato e qual è il numero nuovo. La risposta di GLS arriva nella casella riccardo@tcfactory.it.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaNuova } from './mail.ts';
import { contattiGls } from './sollecito-gls.ts';
import { mailOriginale, testiMail } from './testi-mail.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export const GLS_LUCCA = 'lucca@gls-italy.com';
const CASELLA = 'tcfactory';   // a GLS si scrive sempre da riccardo@tcfactory.it

// Etichetta LU86 senza nessuna scansione GLS: probabilmente rietichettata
export const forseRietichettata = (numero: unknown, eventi: unknown[] | null | undefined) =>
  /^LU86\d+$/.test(String(numero || '').trim()) && !(eventi || []).length;

// Quando chiedere: da 2 a 10 giorni lavorativi dalla spedizione (prima può essere normale, dopo è tardi)
export const daChiedere = (giorniLavorativi: number) => giorniLavorativi >= 2 && giorniLavorativi <= 10;

// Manda la richiesta a GLS se non è già partita. Ritorna quando è partita (anche prima), null se non è partita.
export async function chiediNuovoNumero(db: SupabaseClient, s: { ordine_id: string; numero: string; numero_ordine?: string | null; cliente?: string | null; spedito_at?: string | null }): Promise<string | null> {
  const ora = new Date().toISOString();
  // A GLS si è già scritto per questo pacco: ogni contatto dopo il primo è manuale (Riccardo 2026-12-16)
  const { data: gia } = await db.from('spedizioni_tracking').select('richiesta_gls_at').eq('ordine_id', s.ordine_id).maybeSingle();
  if (gia?.richiesta_gls_at) return gia.richiesta_gls_at;
  const scritto = await contattiGls(db, s.numero).then(c => !!c.scritto_at, () => true);
  if (scritto) return null;
  // Prenota: due giri in parallelo non mandano la stessa mail due volte
  const { data: prenotato } = await db.from('spedizioni_tracking').update({ richiesta_gls_at: ora })
    .eq('ordine_id', s.ordine_id).is('richiesta_gls_at', null).is('sollecito_gls_at', null).select('ordine_id');   // già sollecitata: il secondo contatto è sempre manuale
  if (!prenotato?.length) {
    const { data: g } = await db.from('spedizioni_tracking').select('richiesta_gls_at').eq('ordine_id', s.ordine_id).maybeSingle();
    return g?.richiesta_gls_at || null;
  }
  try {
    const { data: casella } = await db.from('mail_caselle').select('*').eq('id', CASELLA).maybeSingle();
    if (!casella) throw new Error('casella riccardo@tcfactory.it non trovata');
    const quando = s.spedito_at ? new Date(s.spedito_at).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long' }) : '';
    const rif = [s.numero_ordine ? `ordine ${s.numero_ordine}` : '', s.cliente ? `destinatario ${s.cliente}` : ''].filter(Boolean).join(', ');
    // Testo in Centro di controllo → Mail (mail_testi 'gls-rietichettata')
    const { oggetto, testo } = mailOriginale(await testiMail(db), 'gls-rietichettata', {
      tracking: s.numero, ordine: s.numero_ordine || '', cliente: s.cliente || '',
      dettagli: `${rif ? ` (${rif})` : ''}${quando ? `, con etichetta creata il ${quando}` : ''}`,
    });
    await inviaNuova(db, casella, GLS_LUCCA, 'GLS', oggetto, testo);
    return ora;
  } catch (e) {
    console.error('Richiesta GLS rietichettata', s.numero, e);
    await db.from('spedizioni_tracking').update({ richiesta_gls_at: null }).eq('ordine_id', s.ordine_id);
    return null;
  }
}
