// T&C Factory — Cambio dell'indirizzo di spedizione su Shopify.
//
// Due strade, entrambe eseguite da applicaIndirizzi a ogni giro del cervello:
//   • analisi.indirizzo_stato = 'da_applicare': l'ha deciso il cervello, solo se la mail passa
//     tutti i controlli di indirizzoDaMail; l'ordine già stampato resta a una persona
//   • analisi.indirizzo_stato = 'approvato': l'ha chiesto una persona, anche su ordine già stampato
// In entrambi i casi l'ordine dev'essere ancora da evadere nel momento della modifica.
// Dopo il cambio nasce il task "Conferma al cliente" (sql/conferma-indirizzo.sql) e la conferma parte da sola
// (confermeIndirizzo), anche se il cambio l'ha fatto una persona o se il DDT va ristampato.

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
    db.from('shopify_orders').select('id, shopify_id, indirizzo, telefono').eq('store_id', negozio).eq('numero', numero).maybeSingle(),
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
  // Ordine già stampato: si cambia lo stesso, poi task «RISTAMPARE DDT» (ristampa.ts)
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
            // Stesso CAP o stessa città: la provincia resta quella che c'è su Shopify (_shared/zona.ts)
            provinceCode: ((n.provincia_ordine || n.cap.trim() === String(ora.zip || '').trim()) && ora.provinceCode) || (n.provincia || '').trim().toUpperCase() || null, countryCode: n.paese.toUpperCase() }),
    },
  } });
  if (orderUpdate.userErrors?.length) throw new Error(`Shopify: ${orderUpdate.userErrors.map((e: Row) => e.message).join('; ').slice(0, 300)}`);
  // Copia nel gestionale, scritta da applicaIndirizzi: senza, la conferma trovava ancora il vecchio indirizzo e si fermava (CIC-8209, CIC-9002)
  const scritte = righeIndirizzo(riga1, riga2);
  const copia = { id: ordine.id, telefono: n.telefono || ordine.telefono, indirizzo: {
    ...(ordine.indirizzo || {}), via: [scritte.address1, scritte.address2].filter(Boolean).join(', '),
    ...(n.dal_ordine ? {} : { cap: n.cap.trim(), citta: n.citta.trim(), paese: n.paese.toUpperCase(),
      ...(n.cap.trim() !== String(ora.zip || '').trim() && n.provincia ? { provincia: n.provincia.trim().toUpperCase() } : {}) }),
  } };
  return { blocco: '', stampato, copia, nuovo: [riga1, n.dal_ordine ? `${ora.zip || ''} ${ora.city || ''}` : `${n.cap} ${n.citta}`].join(', ').replace(/\s+/g, ' ').trim() };
}

export async function applicaIndirizzi(db: SupabaseClient) {
  const { data: tasks } = await db.from('tasks').select('id, analisi')
    .in('analisi->>indirizzo_stato', ['da_applicare', 'approvato'])
    .not('stato', 'in', '(completato,non_completato)').limit(10);

  for (const t of (tasks || []) as Row[]) {
    const salva = (extra: Row, resto: Row = {}) => db.from('tasks').update({ analisi: { ...t.analisi, ...extra }, ...resto }).eq('id', t.id);
    try {
      const { blocco, stampato, nuovo, copia } = await applica(db, t);
      // Il cliente ha chiesto anche di anticipare (aperto finché l'ordine non parte) o altro (aperto finché non gli si risponde)
      const chiuso = (motivo: string) => t.analisi.anticipo || t.analisi.altre_richieste ? {} : { stato: 'completato', motivo };
      if (blocco) {
        await salva({ indirizzo_stato: 'fermato', risposta_completa: null, dubbi: `Indirizzo NON cambiato in automatico: ${blocco}.` });
      } else if (stampato) {
        const { negozio, numero } = t.analisi.indirizzo_ordine;
        const ristampa = await creaRistampa(db, { negozio, numero, cosa: `nuovo indirizzo ${nuovo}`, di: t.id, confermata: true });
        await salva({ indirizzo_stato: 'applicato', ristampa_task: ristampa }, chiuso('Indirizzo cambiato su Shopify da CS (ordine già stampato: DDT da ristampare)'));
      } else {
        await salva({ indirizzo_stato: 'applicato' }, chiuso('Indirizzo cambiato su Shopify da CS'));
      }
      // Dopo il task: il trigger su shopify_orders (_tc_indirizzo_cambiato) non deve chiuderlo una seconda volta
      if (copia) {
        const { error } = await db.from('shopify_orders').update({ indirizzo: copia.indirizzo, telefono: copia.telefono }).eq('id', copia.id);
        if (error) console.error('Copia indirizzo', t.id, error.message);   // la riallinea la sincronizzazione
      }
    } catch (e) {
      const motivo = `Cambio indirizzo non riuscito: ${e instanceof Error ? e.message : e}`;
      console.error('Indirizzo', t.id, motivo);
      await salva({ indirizzo_stato: 'errore', risposta_completa: null, dubbi: motivo.slice(0, 300) });
      await db.rpc('_tc_automazione_fallita', { p_id: t.id, p_motivo: motivo });
    }
  }
}

const normVia = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Indirizzo cambiato (dal cervello, dal tasto in Mail o a mano su Shopify): la conferma al cliente parte sempre da sola,
// anche se il DDT va ristampato, che è un lavoro nostro (Riccardo 2026-12-15). Una sola per ordine. Resta a una persona
// solo se manca la bozza (lingua diversa dall'italiano) o se l'indirizzo scritto non è quello che c'è ora nell'ordine.
export async function confermeIndirizzo(db: SupabaseClient) {
  const { data: tasks } = await db.from('tasks').select('id, titolo, created_at, mail_id, bozza_risposta, analisi, fonte_rif')
    .not('fonte_rif->>conferma_di', 'is', null).is('risposta_inviata_at', null)
    .not('stato', 'in', '(completato,non_completato)').order('created_at', { ascending: false }).limit(100);
  const chiudi = (id: string, motivo: string) => db.from('tasks').update({ stato: 'completato', motivo }).eq('id', id).is('risposta_inviata_at', null);   // un altro giro può averla appena mandata
  const visti = new Set<string>();
  let inviate = 0;
  for (const t of (tasks || []) as Row[]) {
    const { data: origine } = await db.from('tasks').select('analisi').eq('id', t.fonte_rif.conferma_di).maybeSingle();
    const rif = origine?.analisi?.indirizzo_ordine;
    if (!rif) continue;
    const chiave = `${rif.negozio}|${rif.numero}`;
    const { data: o } = await db.from('shopify_orders').select('indirizzo, stato_evasione, annullato_at').eq('store_id', rif.negozio).eq('numero', rif.numero).maybeSingle();
    if (!o) continue;
    if (o.annullato_at || o.stato_evasione === 'FULFILLED') { await chiudi(t.id, 'Chiuso da solo: ordine già spedito o annullato, la conferma dell\'indirizzo non serve più'); continue; }
    const { data: gia } = await db.from('tasks').select('id').eq('titolo', t.titolo).neq('id', t.id).gte('risposta_inviata_at', t.created_at).limit(1);
    if (visti.has(chiave) || gia?.length) { await chiudi(t.id, 'Chiuso da solo: stessa conferma già mandata al cliente'); continue; }
    visti.add(chiave);
    if (!(t.bozza_risposta || '').trim() || t.analisi?.conferma_ferma || inviate >= 8) continue;
    // Il cliente ha chiesto un'altra città e un altro CAP ma nell'ordine è cambiata solo la via (CIC-8478): niente conferma
    const chiesto = origine?.analisi?.indirizzo_proposto || {};
    if (chiesto.cap && chiesto.citta && normVia(chiesto.cap) !== normVia(o.indirizzo?.cap) && normCitta(chiesto.citta) !== normCitta(o.indirizzo?.citta)) {
      await db.from('tasks').update({ analisi: { ...t.analisi, conferma_ferma: true, dubbi: `Conferma NON mandata: il cliente ha chiesto ${chiesto.cap} ${chiesto.citta}, nell'ordine c'è ${o.indirizzo?.cap || ''} ${o.indirizzo?.citta || ''}. Correggi l'ordine e rispondi tu.` } }).eq('id', t.id);
      continue;
    }
    const testo = normVia(t.bozza_risposta), via = normVia(String(o.indirizzo?.via || '').split(',')[0]);
    if (!via || !testo.includes(via) || !testo.includes(normVia(o.indirizzo?.cap))) {
      await db.from('tasks').update({ analisi: { ...t.analisi, conferma_ferma: true, dubbi: 'Conferma NON mandata: l\'indirizzo scritto nella bozza non è quello che c\'è ora nell\'ordine. Controlla e rispondi tu.' } }).eq('id', t.id);
      continue;
    }
    if (await mandaBozza(db, t, 'Conferma inviata in automatico dopo il cambio di indirizzo')) inviate++;
  }
}

// Indirizzo cambiato e altra richiesta nella stessa mail: il task resta aperto finché una persona risponde o segna
// Risolto in Mail. Si chiude qui e non all'invio, che se fallisce annulla risposta_inviata_at.
export async function chiudiAltreRichieste(db: SupabaseClient) {
  const { data: tasks } = await db.from('tasks').select('id, mail_id, analisi, risposta_inviata_at')
    .not('analisi->>altre_richieste', 'is', null).eq('analisi->>indirizzo_stato', 'applicato')
    .is('analisi->>altre_fatte', null).not('stato', 'in', '(completato,non_completato)').limit(50);
  for (const t of (tasks || []) as Row[]) {
    const { data: mail } = await db.from('mail_messaggi').select('casella_id, filo').eq('id', t.mail_id).maybeSingle();
    if (!mail) continue;
    const { data: g } = await db.from('mail_giudizi').select('stato, deciso_da').eq('casella_id', mail.casella_id).eq('filo', mail.filo).maybeSingle();
    const risposto = !!t.risposta_inviata_at && Date.now() - Date.parse(t.risposta_inviata_at) > 120_000;
    const risolta = g?.stato === 'risolta' && !!g.deciso_da && g.deciso_da !== 'automatico';
    if (!risposto && !risolta) continue;
    await db.from('mail_giudizi').delete().eq('casella_id', mail.casella_id).eq('filo', mail.filo).eq('deciso_da', 'altra-richiesta');
    await db.from('tasks').update({ analisi: { ...t.analisi, altre_fatte: true },
      ...(t.analisi.anticipo ? {} : { stato: 'completato', motivo: risposto ? 'Indirizzo cambiato e risposta data alle altre richieste' : 'Indirizzo cambiato, mail segnata risolta' }) }).eq('id', t.id);
  }
}

// Bozza che chiede solo un dato al cliente (segnata dal cervello con chiede_dati): parte da sola, se nella conversazione
// non è arrivato o partito altro nel frattempo
export async function richiesteDati(db: SupabaseClient) {
  const { data: tasks } = await db.from('tasks').select('id, mail_id, bozza_risposta, analisi')
    .eq('analisi->>chiede_dati', 'true').is('risposta_inviata_at', null).not('stato', 'in', '(completato,non_completato)')
    .gte('created_at', new Date(Date.now() - 2 * 86_400_000).toISOString()).limit(8);
  for (const t of (tasks || []) as Row[]) {
    if (!(t.bozza_risposta || '').trim() || (t.analisi?.dubbi || '').trim()) continue;
    const { data: mail } = await db.from('mail_messaggi').select('casella_id, filo, ricevuto_at').eq('id', t.mail_id).maybeSingle();
    if (!mail) continue;
    const { data: dopo } = await db.from('mail_messaggi').select('id').eq('casella_id', mail.casella_id).eq('filo', mail.filo).gt('ricevuto_at', mail.ricevuto_at).limit(1);
    if (!dopo?.length) await mandaBozza(db, t, 'Chiesti al cliente i dati mancanti in automatico');
  }
}

// Manda la bozza del task nella conversazione della sua mail e lo chiude
async function mandaBozza(db: SupabaseClient, t: Row, motivo: string) {
  const { data: mail } = await db.from('mail_messaggi').select('*').eq('id', t.mail_id).maybeSingle();
  const { data: casella } = mail ? await db.from('mail_caselle').select('*').eq('id', mail.casella_id).maybeSingle() : { data: null };
  if (!mail?.da_email || !casella) return false;
  // Prenotazione atomica: se due giri arrivano insieme, solo chi segna l'invio per primo manda la mail
  const { data: presa } = await db.from('tasks').update({ risposta_inviata_at: new Date().toISOString() })
    .eq('id', t.id).is('risposta_inviata_at', null).select('id');
  if (!presa?.length) return false;
  try {
    await inviaRisposta(db, casella, mail, t.bozza_risposta.trim());
  } catch (e) {
    const msg = `Risposta automatica non inviata: ${e instanceof Error ? e.message : e}`;
    console.error('Invio', t.id, msg);
    await db.from('tasks').update({ risposta_inviata_at: null, analisi: { ...t.analisi, conferma_ferma: true, dubbi: msg.slice(0, 300) } }).eq('id', t.id);
    return false;
  }
  await db.from('tasks').update({ stato: 'completato', motivo, analisi: { ...t.analisi, attende_ristampa: null, automatica: true } }).eq('id', t.id);
  return true;
}
