// T&C Factory — Mail a GLS sempre in Bozze (Riccardo 2026-12-18: «le invio io manualmente»)
//
// Il gestionale non scrive mai da solo a GLS: prepara la mail in mail_bozze (Mail → Bozze, da riccardo@tcfactory.it
// a lucca@gls-italy.com; all'invio _shared/mail.ts aggiunge sempre gessica.bartoli@gls-italy.com) e la invia una persona. Se c'è già da inviare una bozza a GLS con lo stesso oggetto
// (che contiene il tracking e il tipo: sollecito, correzione…) si riusa quella, così due giri non ne preparano due.
// allegati: file nello storage ({ bucket, percorso, nome, tipo }), il gestionale li aggiunge aprendo la bozza.
// dopo_invio: cosa fare quando la bozza parte (mail-send, dopoInvioBozza), es. { disconoscimento: <id pratica> }.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const GLS_LUCCA = 'lucca@gls-italy.com';
export const CASELLA_GLS = 'tcfactory';   // a GLS si scrive sempre da riccardo@tcfactory.it
const PER = 'riccardo';                   // chi le controlla e le invia, se non si dice altro

export type BozzaGls = {
  oggetto: string; testo: string; nota: string;
  per?: string; a?: string; creata_da?: string;
  allegati?: { bucket: string; percorso: string; nome: string; tipo: string }[];
  dopo_invio?: Record<string, unknown>;
};

// Ritorna l'id della bozza (nuova o quella che c'era già)
export async function bozzaGls(db: SupabaseClient, b: BozzaGls): Promise<string> {
  const a = b.a || GLS_LUCCA;
  const { data: gia } = await db.from('mail_bozze').select('id').is('inviata_at', null).eq('a', a).eq('oggetto', b.oggetto).limit(1);
  if (gia?.length) return gia[0].id;
  const { data, error } = await db.from('mail_bozze').insert({
    per: b.per || PER, casella_id: CASELLA_GLS, a, a_nome: 'GLS', oggetto: b.oggetto, testo: b.testo,
    nota: b.nota, creata_da: b.creata_da || 'claude', allegati: b.allegati || [], dopo_invio: b.dopo_invio || null,
  }).select('id').single();
  if (error) throw new Error(`bozza per GLS non preparata: ${error.message}`);
  return data.id;
}
