// T&C Factory — Disconoscimento firma: cosa succede quando la mail a GLS (preparata in Bozze) parte davvero.
//
// La pagina del cliente prepara la mail a GLS col modulo e il documento in Mail → Bozze (le mail a GLS non partono
// mai da sole, Riccardo 2026-12-18). Quando una persona la invia (mail-send), la pratica passa a «Inviato a GLS ·
// da rispedire» e il cliente riceve la conferma dalla casella del negozio (modello 'disconoscimento-conferma').
// Il cliente non vede mai il nome T&C Factory: solo il negozio.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaNuova } from './mail.ts';
import { mailOriginale, testiMail } from './testi-mail.ts';

const maiuscole = (s: string) => s.replace(/\b\p{L}/gu, c => c.toUpperCase());

export async function disconoscimentoInviatoGls(db: SupabaseClient, praticaId: string, a: string) {
  const ora = new Date().toISOString();
  // Solo la prima volta: un secondo invio a GLS non rimanda la conferma al cliente
  const { data: p } = await db.from('pratiche').update({ fase: 'inviato_gls', gls_inviata_at: ora, stato: 'aperta', updated_at: ora })
    .eq('id', praticaId).eq('fase', 'modulo_firmato').select('*').maybeSingle();
  if (!p) return;
  await db.from('pratiche_note').insert({ pratica_id: p.id, testo: p.prova ? 'PROVA: mail "per GLS" mandata a riccardo@tcfactory.it, conferma al cliente pure' : `Disconoscimento mandato a GLS (${a}) con il modulo e il documento: ora va rispedito l'ordine` });

  const [{ data: casella }, { data: o }, { data: s }] = await Promise.all([
    db.from('mail_caselle').select('*').eq('brand', p.negozio).order('id').limit(1).maybeSingle(),
    p.ordine_id ? db.from('shopify_orders').select('cliente, indirizzo').eq('id', p.ordine_id).maybeSingle() : { data: null },
    p.ordine_id ? db.from('spedizioni_tracking').select('numero').eq('ordine_id', p.ordine_id).maybeSingle() : { data: null },
  ]);
  if (!casella || (!p.email && !p.prova)) return;
  const cliente = String(p.modulo?.dati?.nome || maiuscole(String(p.cliente || o?.cliente || o?.indirizzo?.nome || '')));
  const negozio = casella.brand !== 'tcfactory' ? casella.nome : '';
  const m = mailOriginale(await testiMail(db), 'disconoscimento-conferma', {
    nome: maiuscole(cliente.split(' ')[0] || ''), tracking: p.tracking || s?.numero || '', ordine: p.numero || '', negozio: negozio || casella.nome,
  });
  try {
    const { data: noi } = p.prova ? await db.from('mail_caselle').select('indirizzo').eq('id', 'tcfactory').maybeSingle() : { data: null };
    await inviaNuova(db, casella, p.prova ? noi?.indirizzo : p.email, p.cliente || null, `${p.prova ? '[PROVA] ' : ''}${m.oggetto}`.trim(), m.testo);
  } catch (e) {
    console.error('Disconoscimento → conferma cliente', p.id, e instanceof Error ? e.message : e);
    await db.from('pratiche_note').insert({ pratica_id: p.id, testo: 'Conferma al cliente NON partita: scrivigli tu che il modulo è arrivato a GLS' });
  }
}
