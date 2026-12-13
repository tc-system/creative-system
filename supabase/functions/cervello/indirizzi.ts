// T&C Factory — Cambio dell'indirizzo di spedizione su Shopify.
//
// Due strade, entrambe eseguite da applicaIndirizzi a ogni giro del cervello:
//   • analisi.indirizzo_stato = 'da_applicare': l'ha deciso il cervello, solo se la mail passa
//     tutti i controlli di indirizzoDaMail; l'ordine già stampato resta a una persona
//   • analisi.indirizzo_stato = 'approvato': l'ha chiesto una persona, anche su ordine già stampato
// In entrambi i casi l'ordine dev'essere ancora da evadere nel momento della modifica.
// Dopo il cambio nasce il task "Conferma al cliente" (sql/conferma-indirizzo.sql). Se il cambio l'ha
// deciso il cervello, la conferma parte subito da sola; resta a una persona se non c'è la bozza
// (lingua diversa dall'italiano) o se l'ordine era già stampato (DDT e fogli da sostituire).

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { API_VERSION, getToken, type Store } from '../_shared/shopify.ts';
import { haCivico, righeIndirizzo, soloCivico } from '../_shared/ordini-dati.ts';
import { inviaRisposta } from '../_shared/mail.ts';
import { creaRistampa } from './ristampa.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const senzaCancelletto = (n: unknown) => String(n ?? '').replace(/^#/, '').trim();
const dominio = (email: string) => email.split('@')[1] || '';

// Dal modulo contatti del sito chiunque può scrivere l'email di un altro cliente
const daModuloContatti = (mail: Row) => /@shopify\.com>?$/i.test(mail.message_id || '');

// Il mittente è autentico solo se il server Aruba l'ha verificato (DMARC, o DKIM del suo stesso dominio)
export function mittenteVerificato(autenticazione: string | null | undefined, mittente: string) {
  const r = (autenticazione || '').toLowerCase();
  if (!/^[^;]*aruba/.test(r)) return false;
  if (/\bdmarc=pass\b/.test(r)) return true;
  const d = dominio(mittente).replace(/[.]/g, '\\.');
  return !!d && new RegExp(`\\bdkim=pass\\b[^;]*header\\.(d=|i=@)${d}\\b`).test(r);
}

// Campi obbligatori presenti e sensati, stesso paese dell'ordine (un altro paese cambia la spedizione)
export function indirizzoCompleto(n: Row, paeseOrdine: string) {
  const paese = (n.paese || '').toUpperCase();
  if (!haCivico(n.via) || !(n.citta || '').trim() || !(n.cap || '').trim()) return false;
  if (!paese || paese !== (paeseOrdine || '').toUpperCase()) return false;
  return paese !== 'IT' || (/^\d{5}$/.test(n.cap.trim()) && (/^[A-Za-z]{2}$/.test((n.provincia || '').trim()) || !!n.provincia_ordine));
}

const normCitta = (c: unknown) => String(c ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
// Stesso paese: CAP e città uguali a quelli dell'ordine (si completa o corregge la via, la destinazione non cambia)
const stessaZona = (n: Row, o: Row) => !!n.dal_ordine
  || (String(n.cap || '').trim() === String(o.cap || '').trim() && normCitta(n.citta) === normCitta(o.citta) && !!normCitta(o.citta));

// Campi da aggiungere all'analisi se il cambio può partire da solo; null se resta a una persona
export function indirizzoDaMail(a: Row, mail: Row, mittente: string, ordini: Row[]): Row | null {
  if (a.categoria !== 'modifica_ordine' || a.modifica !== 'indirizzo' || (a.dubbi || '').trim()) return null;
  if (daModuloContatti(mail)) return null;
  const cercato = senzaCancelletto(a.ordine_modifica);
  const trovati = ordini.filter(o => senzaCancelletto(o.numero) === cercato);
  if (!cercato || trovati.length !== 1 || (trovati[0].email || '').toLowerCase() !== mittente) return null;
  const n = completaDaOrdine(a.nuovo_indirizzo || {}, trovati[0].indirizzo || {});
  if (!n) return null;
  // Senza la verifica del server (Aruba a volte non la scrive) si accetta solo il cambio nello stesso paese:
  // mandare il pacco altrove resta a una persona
  if (!mittenteVerificato(mail.autenticazione, mittente) && !stessaZona(n, trovati[0].indirizzo || {})) return null;
  const tel = String(a.memoria?.telefono || '').replace(/[^\d+]/g, '');
  return {
    indirizzo_stato: 'da_applicare',
    indirizzo_nuovo: { ...n, ...(tel.replace(/\D/g, '').length >= 8 ? { telefono: tel } : {}) },
    indirizzo_ordine: { negozio: trovati[0].store_id, numero: trovati[0].numero },
  };
}

// Il cliente scrive solo via e civico (di solito quando gli abbiamo chiesto il civico mancante):
// CAP, città, provincia e paese restano quelli dell'ordine, presi da Shopify al momento del cambio.
// Con CAP o città scritti, l'indirizzo dev'essere completo come sempre.
export function completaDaOrdine(dato: Row, ordine: Row): Row | null {
  // Città dell'ordine senza CAP: il CAP è quello dell'ordine. Paese e provincia mancanti, con lo stesso CAP: quelli dell'ordine
  const stessaCitta = !!normCitta(dato.citta) && normCitta(dato.citta) === normCitta(ordine.citta);
  dato = { ...dato };
  if (!(dato.cap || '').trim() && stessaCitta && (ordine.cap || '').trim()) dato.cap = ordine.cap;
  const stessoCap = !!(dato.cap || '').trim() && String(dato.cap).trim() === String(ordine.cap || '').trim();
  if (!(dato.paese || '').trim() && (stessoCap || stessaCitta)) dato.paese = ordine.paese;
  if (!(dato.provincia || '').trim() && stessoCap) dato.provincia_ordine = true;
  const soloVia = haCivico(dato.via) && !(dato.cap || '').trim() && !(dato.citta || '').trim();
  if (!soloVia) return indirizzoCompleto(dato, ordine.paese) ? dato : null;
  if (!(ordine.cap || '').trim() || !(ordine.citta || '').trim() || !ordine.paese) return null;
  return { presso: dato.presso || '', via: dato.via, cap: ordine.cap, citta: ordine.citta, provincia: '', paese: ordine.paese, dal_ordine: true };
}

async function shopify(store: Store, token: string, query: string, variables: Row) {
  const res = await fetch(`https://${store.dominio}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Shopify ${res.status}: ${JSON.stringify(json).slice(0, 200)}`);
  if (json.errors?.length) throw new Error(`Shopify: ${JSON.stringify(json.errors).slice(0, 300)}`);
  return json.data;
}

const LEGGI = `query($id: ID!) { order(id: $id) { displayFulfillmentStatus cancelledAt tags
  shippingAddress { firstName lastName company phone address1 address2 city zip provinceCode countryCodeV2 } } }`;
const AGGIORNA = `mutation($input: OrderInput!) { orderUpdate(input: $input) { userErrors { field message } } }`;

async function applica(db: SupabaseClient, t: Row) {
  const a = t.analisi;
  const { negozio, numero } = a.indirizzo_ordine;
  const [{ data: store }, { data: ordine }] = await Promise.all([
    db.from('shopify_stores').select('id, nome, dominio, client_id').eq('id', negozio).maybeSingle(),
    db.from('shopify_orders').select('shopify_id').eq('store_id', negozio).eq('numero', numero).maybeSingle(),
  ]);
  if (!store || !ordine) throw new Error(`Ordine ${numero} non trovato`);

  const token = await getToken(db, store as Store);
  const { order } = await shopify(store as Store, token, LEGGI, { id: ordine.shopify_id });
  if (!order) throw new Error(`Ordine ${numero} non trovato su Shopify`);

  // Lo stato si rilegge ora: non è un guasto, il task resta a una persona
  const stampato = (order.tags || []).some((x: string) => ['stampato', 'auto-stampato'].includes(x.toLowerCase()));
  const blocco = order.cancelledAt ? 'ordine annullato'
    : order.displayFulfillmentStatus !== 'UNFULFILLED' ? `ordine non più da evadere (${order.displayFulfillmentStatus})`
    : '';
  // Ordine già stampato: si cambia lo stesso, poi task «RISTAMPARE DDT» e la conferma aspetta la ristampa (ristampa.ts)
  if (blocco) return { blocco };

  const n = a.indirizzo_nuovo, ora = order.shippingAddress || {};
  // Il civico va sempre nella riga 1. Il cliente che manda solo il civico ("15") lo aggiunge alla via dell'ordine;
  // un vecchio civico nella riga 2 è sostituito da quello nuovo, non tenuto.
  let riga1 = String(n.via || '').trim();
  if (n.dal_ordine && soloCivico(riga1)) {
    const via = String(ora.address1 || '').trim().replace(/[\s,]+$/, '');
    if (!/[a-z]{2}/i.test(via)) return { blocco: `il cliente ha scritto solo il civico (${riga1}) e nell'ordine manca la via` };
    if (haCivico(via)) return { blocco: `il cliente ha scritto solo il civico (${riga1}) ma la via dell'ordine ha già un numero ("${via}")` };
    riga1 = `${via} ${riga1}`;
  }
  const riga2 = (n.presso || '').trim() || (n.dal_ordine && !soloCivico(ora.address2) ? ora.address2 : '');
  const { orderUpdate } = await shopify(store as Store, token, AGGIORNA, { input: {
    id: ordine.shopify_id,
    shippingAddress: {
      firstName: ora.firstName, lastName: ora.lastName, company: ora.company, phone: n.telefono || ora.phone,
      ...righeIndirizzo(riga1, riga2),
      ...(n.dal_ordine
        ? { city: ora.city, zip: ora.zip, provinceCode: ora.provinceCode, countryCode: ora.countryCodeV2 }
        : { city: n.citta.trim(), zip: n.cap.trim(),
            provinceCode: (n.provincia || '').trim().toUpperCase() || (n.provincia_ordine ? ora.provinceCode : null), countryCode: n.paese.toUpperCase() }),
    },
  } });
  if (orderUpdate.userErrors?.length) throw new Error(`Shopify: ${orderUpdate.userErrors.map((e: Row) => e.message).join('; ').slice(0, 300)}`);
  return { blocco: '', stampato, nuovo: [riga1, n.dal_ordine ? `${ora.zip || ''} ${ora.city || ''}` : `${n.cap} ${n.citta}`].join(', ').replace(/\s+/g, ' ').trim() };
}

export async function applicaIndirizzi(db: SupabaseClient) {
  const { data: tasks } = await db.from('tasks').select('id, analisi')
    .in('analisi->>indirizzo_stato', ['da_applicare', 'approvato'])
    .not('stato', 'in', '(completato,non_completato)').limit(10);

  for (const t of (tasks || []) as Row[]) {
    const salva = (extra: Row, resto: Row = {}) => db.from('tasks').update({ analisi: { ...t.analisi, ...extra }, ...resto }).eq('id', t.id);
    try {
      const { blocco, stampato, nuovo } = await applica(db, t);
      if (blocco) {
        await salva({ indirizzo_stato: 'fermato', dubbi: `Indirizzo NON cambiato in automatico: ${blocco}.` });
      } else if (stampato) {
        const { negozio, numero } = t.analisi.indirizzo_ordine;
        const ristampa = await creaRistampa(db, { negozio, numero, cosa: `nuovo indirizzo ${nuovo}`, di: t.id });
        await salva({ indirizzo_stato: 'applicato', ristampa_task: ristampa }, { stato: 'completato', motivo: 'Indirizzo cambiato su Shopify da CS (ordine già stampato: DDT da ristampare)' });
        // La conferma (nata dal trigger) parte da sola solo dopo la ristampa, e solo se il cambio l'ha deciso il cervello
        if (t.analisi.indirizzo_stato === 'da_applicare') {
          const { data: c } = await db.from('tasks').select('id, analisi').eq('fonte_rif->>conferma_di', t.id).maybeSingle();
          if (c) await db.from('tasks').update({ analisi: { ...c.analisi, attende_ristampa: ristampa } }).eq('id', c.id);
        }
      } else {
        await salva({ indirizzo_stato: 'applicato' }, { stato: 'completato', motivo: 'Indirizzo cambiato su Shopify da CS' });
        if (t.analisi.indirizzo_stato === 'da_applicare') await confermaDaSola(db, t.id);
      }
    } catch (e) {
      const motivo = `Cambio indirizzo non riuscito: ${e instanceof Error ? e.message : e}`;
      console.error('Indirizzo', t.id, motivo);
      await salva({ indirizzo_stato: 'errore', dubbi: motivo.slice(0, 300) });
      await db.rpc('_tc_automazione_fallita', { p_id: t.id, p_motivo: motivo });
    }
  }
}

// Conferma al cliente inviata subito, nella stessa conversazione della sua mail
async function confermaDaSola(db: SupabaseClient, taskId: string) {
  const { data: c } = await db.from('tasks').select('id, mail_id, bozza_risposta, descrizione, analisi, stato, risposta_inviata_at')
    .eq('fonte_rif->>conferma_di', taskId).maybeSingle();
  if (!c || !(c.bozza_risposta || '').trim() || c.risposta_inviata_at || ['completato', 'non_completato'].includes(c.stato)) return;
  if (/già stampato/i.test(c.descrizione || '')) return;
  const { data: mail } = await db.from('mail_messaggi').select('*').eq('id', c.mail_id).maybeSingle();
  const { data: casella } = mail ? await db.from('mail_caselle').select('*').eq('id', mail.casella_id).maybeSingle() : { data: null };
  if (!mail || !casella) return;
  // Prenotazione atomica: se due giri arrivano insieme, solo chi segna l'invio per primo manda la mail
  const { data: presa } = await db.from('tasks').update({ risposta_inviata_at: new Date().toISOString() })
    .eq('id', c.id).is('risposta_inviata_at', null).select('id');
  if (!presa?.length) return;
  try {
    await inviaRisposta(db, casella, mail, c.bozza_risposta.trim());
    await db.from('tasks').update({
      stato: 'completato', motivo: 'Conferma inviata in automatico dopo il cambio su Shopify',
      risposta_inviata_at: new Date().toISOString(), analisi: { ...c.analisi, automatica: true },
    }).eq('id', c.id);
  } catch (e) {
    const msg = `Conferma automatica non inviata: ${e instanceof Error ? e.message : e}`;
    console.error('Conferma indirizzo', c.id, msg);
    await db.from('tasks').update({ risposta_inviata_at: null, analisi: { ...c.analisi, dubbi: msg.slice(0, 300) } }).eq('id', c.id);
  }
}
