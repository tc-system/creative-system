// T&C Factory — Cambi su ordini già stampati (indirizzo, taglia o colore), scelta di Riccardo 2026-12-13:
//   1. il cambio si fa comunque su Shopify;
//   2. nasce un task urgente «RISTAMPARE DDT» per chi stampa, con cosa è cambiato (DDT nuovo, fogli e articolo da controllare);
//   3. indirizzo: la conferma al cliente parte subito (confermeIndirizzo, 2026-12-15); taglia o colore: parte da sola quando quel task è chiuso come fatto (inviaDopoRistampa, a ogni giro del cervello).
// Il task che aspetta ha analisi.attende_ristampa = id del task di ristampa.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaRisposta } from '../_shared/mail.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const oggi = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

export async function creaRistampa(db: SupabaseClient, r: { negozio: string; numero: string; cosa: string; di: string; confermata?: boolean }) {
  const [{ data: tipo }, { data: ordine }] = await Promise.all([
    db.from('task_tipi').select('id').eq('nome', 'Stampa DDT').maybeSingle(),
    db.from('shopify_orders').select('cliente').eq('store_id', r.negozio).eq('numero', r.numero).maybeSingle(),
  ]);
  const { data, error } = await db.from('tasks').insert({
    tipo_id: tipo?.id || null,
    titolo: `RISTAMPARE DDT · ${r.numero}${ordine?.cliente ? ` di ${ordine.cliente}` : ''}: ${r.cosa}`.slice(0, 200),
    descrizione: [
      `L'ordine ${r.numero} era già stampato e su Shopify è stato cambiato: ${r.cosa}.`,
      '',
      '1. Ristampa il DDT dell\'ordine (Centro di controllo → Shopify → DDT) e butta quello vecchio.',
      '2. Controlla i fogli di stampa e l\'articolo già preparato: se sono cambiati taglia o colore, sostituiscili.',
      r.confermata ? '3. Chiudi questo task come fatto: al cliente la conferma è già partita da sola.' : '3. Chiudi questo task come fatto: la conferma al cliente parte da sola.',
    ].join('\n'),
    priorita: 'urgente', macroarea: r.negozio, fonte: 'shopify', fonte_rif: { fase: 'ristampa', ristampa_di: r.di },
    giorno: oggi(), creato_da: 'cervello',
  }).select('id').single();
  if (error) throw new Error(`Task di ristampa non creato: ${error.message}`);
  return data.id as string;
}

// Conferme al cliente in attesa della ristampa: partono quando il task di ristampa è completato
export async function inviaDopoRistampa(db: SupabaseClient) {
  const { data: tasks } = await db.from('tasks').select('id, mail_id, bozza_risposta, analisi, stato, risposta_inviata_at')
    .not('analisi->>attende_ristampa', 'is', null).is('risposta_inviata_at', null)
    .not('stato', 'in', '(completato,non_completato)').limit(20);
  for (const t of (tasks || []) as Row[]) {
    const { data: r } = await db.from('tasks').select('stato').eq('id', t.analisi.attende_ristampa).maybeSingle();
    if (!r || r.stato === 'non_completato') {
      await db.from('tasks').update({ analisi: { ...t.analisi, attende_ristampa: null,
        dubbi: 'La ristampa del DDT non è stata fatta: controlla e conferma tu al cliente.' } }).eq('id', t.id);
      continue;
    }
    if (r.stato !== 'completato' || !(t.bozza_risposta || '').trim()) continue;
    const { data: mail } = await db.from('mail_messaggi').select('*').eq('id', t.mail_id).maybeSingle();
    const { data: casella } = mail ? await db.from('mail_caselle').select('*').eq('id', mail.casella_id).maybeSingle() : { data: null };
    if (!mail || !casella) continue;
    const { data: presa } = await db.from('tasks').update({ risposta_inviata_at: new Date().toISOString() })
      .eq('id', t.id).is('risposta_inviata_at', null).select('id');
    if (!presa?.length) continue;
    try {
      await inviaRisposta(db, casella, mail, t.bozza_risposta.trim());
      await db.from('tasks').update({ stato: 'completato', motivo: 'Conferma inviata in automatico dopo la ristampa del DDT',
        analisi: { ...t.analisi, automatica: true } }).eq('id', t.id);
    } catch (e) {
      const msg = `Conferma dopo la ristampa non inviata: ${e instanceof Error ? e.message : e}`;
      console.error('Ristampa', t.id, msg);
      await db.from('tasks').update({ risposta_inviata_at: null, analisi: { ...t.analisi, dubbi: msg.slice(0, 300) } }).eq('id', t.id);
    }
  }
}
