// T&C Factory — Richiesta al cliente dei dati che mancano per spedire (indirizzo incompleto, telefono)
//
// Ogni 5 minuti, sugli ordini da evadere:
//   1. modalità automatica: una mail sola per ordine, dalla casella del negozio, dalle 8 alle 21,
//      solo ordini pagati degli ultimi 7 giorni. Senza indirizzo non scrive; col ritiro in sede o in gara
//      (metodo di spedizione) non c'è niente da chiedere.
//      In prova la manda una persona, col clic sull'etichetta rossa (mail-send la registra); se manca il numero
//      civico parte da sola anche in prova. Prima però guarda la fatturazione: se è la stessa via col civico,
//      il civico lo mette nella spedizione su Shopify e al cliente non si scrive.
//   2. telefono dato dal cliente in una mail (clienti_memoria): lo scrive nell'ordine su Shopify
//   3. dati arrivati nell'ordine, o ordine spedito o annullato: la richiesta si chiude, e il suo task
//   4. 24 ore dopo la mail senza risposta: seconda mail (dalle 8 alle 21); altre 24 ore senza risposta: task per contattarlo a mano
//   5. riscontro degli ordini nuovi sulle mappe (sql/verifica-ordini.sql): la via esiste in quel comune?
//      Se manca solo "Via"/"Piazza" la corregge su Shopify (in Automatica), gli altri dubbi li mostra la scheda Shop.
//      Spenta dal 2026-12-12 (Riccardo): gli indirizzi non si controllano più sulle mappe.
//   6. mail col dominio scritto male (iclou.com → icloud.com), anche su ordini già spediti: automazione a sé, 'correggi-mail'
//
// Con { azione: 'leggi-indirizzo', ordine_id } (un admin dalla sezione Mail): l'indirizzo di spedizione com'è ora su Shopify.
// Con { azione: 'cambia-indirizzo', ordine_id, via, presso?, cap?, citta?, provincia?, telefono?, fonte? } (un admin dalla sezione Mail o,
// con fonte 'verifica', dalla scheda Shop sulla via suggerita dalle mappe): tutto l'indirizzo in un colpo.
// Con { azione: 'cambia-via', ordine_id, nuova } (un admin dalla scheda Shop): mette su Shopify la via suggerita
// dalle mappe, rilegge l'ordine da Shopify e risponde con l'indirizzo com'è lì dopo il cambio.
// Con { azione: 'segna-pagato', ordine_id } (da Brand → Non pagati: un admin o chi ha il permesso «Ordini non pagati»): segna l'ordine pagato su Shopify, poi qui.
//   Con prova: true dice solo se Shopify lo lascerebbe segnare, senza toccare niente.
//
// Chi la può chiamare: il cron del database (x-sync-key) oppure un admin collegato.
// Va pubblicata con --no-verify-jwt: il controllo di chi chiama lo fa lei.

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaNuova } from '../_shared/mail.ts';
import { testiMail } from '../_shared/testi-mail.ts';
import { API_VERSION, getToken, type Store } from '../_shared/shopify.ts';
import { MANCA_INDIRIZZO, SHOP_DA_EVADERE, civicoDaFatturazione, haCivico, righeIndirizzo, separaExtra, conRitiro, mailCorretta, problemiOrdine, testoRichiesta } from '../_shared/ordini-dati.ts';
import { rigaConVia, verificaIndirizzo } from '../_shared/verifica-indirizzo.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const GIORNI_RECENTI = 7;
const ORE_INVIO = [8, 21];
const MAX_INVII = 20;              // per giro: un errore nelle regole non scrive a tutti in una volta
const VERIFICA_GIORNI = 14;        // ordini da riscontrare: quelli recenti
const VERIFICA_MAX = 10;           // per giro: le mappe vogliono una domanda al secondo
const VERIFICA_SECONDI = 60;
const ORE_ATTESA = 24;            // senza risposta: seconda mail, poi task
const MAIL_GIORNI = 45;           // mail sbagliate: anche ordini spediti, servono per tracking e resi

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

const COSA: Record<string, string> = { 'Manca il telefono': 'il telefono', 'Telefono incompleto': 'il telefono completo', 'Telefono non valido': 'un telefono valido', 'Manca il numero civico': 'il numero civico',
  'Manca il CAP': 'il CAP', 'CAP non valido': 'il CAP corretto', 'Manca la città': 'la città', 'Manca la provincia': 'la provincia' };
const pagato = (o: Row) => ['PAID', 'PARTIALLY_REFUNDED'].includes(o.stato_pagamento);
const fmtGiorno = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit' });
const oraRoma = () => Number(new Date().toLocaleString('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hour12: false }));

// ── Telefono dato dal cliente: nell'ordine su Shopify, così finisce sull'etichetta ──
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
const LEGGI = `query($id: ID!) { order(id: $id) { displayFulfillmentStatus cancelledAt
  shippingAddress { firstName lastName company address1 address2 city zip provinceCode countryCodeV2 phone }
  billingAddress { address1 address2 city zip countryCodeV2 } } }`;
const AGGIORNA = `mutation($input: OrderInput!) { orderUpdate(input: $input) { userErrors { field message } } }`;

// Negozio e token, una volta per giro
const negozi = new Map<string, Promise<{ store: Store; token: string }>>();
function negozio(db: SupabaseClient, id: string) {
  if (!negozi.has(id)) negozi.set(id, (async () => {
    const { data: store } = await db.from('shopify_stores').select('id, nome, dominio, client_id').eq('id', id).maybeSingle();
    if (!store) throw new Error(`Negozio ${id} non trovato`);
    return { store: store as Store, token: await getToken(db, store as Store) };
  })());
  const p = negozi.get(id)!;
  p.catch(() => negozi.delete(id));
  return p;
}

// Riscrive l'indirizzo di spedizione su Shopify con qualche campo cambiato (Shopify vuole l'indirizzo intero)
// Il civico finisce sempre nella riga 1, mai nella riga 2 (righeIndirizzo)
async function aggiornaSpedizione(store: Store, token: string, o: Row, a: Row, cambia: Row) {
  const indirizzo = {
    firstName: a.firstName, lastName: a.lastName, company: a.company, address1: a.address1, address2: a.address2,
    city: a.city, zip: a.zip, provinceCode: a.provinceCode, countryCode: a.countryCodeV2, phone: a.phone, ...cambia,
  };
  const righe = righeIndirizzo(indirizzo.address1, indirizzo.address2);
  const { orderUpdate } = await shopify(store, token, AGGIORNA, { input: {
    id: o.shopify_id,
    shippingAddress: { ...indirizzo, ...righe },
  } });
  if (orderUpdate.userErrors?.length) throw new Error(`Shopify: ${orderUpdate.userErrors.map((e: Row) => e.message).join('; ').slice(0, 300)}`);
  return righe.address1;
}

async function scriviTelefono(db: SupabaseClient, o: Row, telefono: string) {
  const { store, token } = await negozio(db, o.store_id);
  const { order } = await shopify(store, token, LEGGI, { id: o.shopify_id });
  const a = order?.shippingAddress;
  if (!order || order.cancelledAt || order.displayFulfillmentStatus !== 'UNFULFILLED' || !a) return false;
  await aggiornaSpedizione(store, token, o, a, { phone: telefono });
  await db.from('shopify_orders').update({ telefono }).eq('id', o.id);
  return true;
}

// Civico che manca nella spedizione ma c'è nella fatturazione (stessa via): scritto su Shopify.
// Restituisce l'ordine con la via com'è ora su Shopify (null se non è più da spedire).
const CIVICO = 'Manca il numero civico';
async function civicoDallaFatturazione(db: SupabaseClient, o: Row, registro: string[]) {
  const { store, token } = await negozio(db, o.store_id);
  const { order } = await shopify(store, token, LEGGI, { id: o.shopify_id });
  const a = order?.shippingAddress;
  if (!order || !a || order.cancelledAt || order.displayFulfillmentStatus !== 'UNFULFILLED') return null;
  const nuova = civicoDaFatturazione(a, order.billingAddress);
  // Niente da prendere: si usa comunque la via letta adesso da Shopify (un altro giro o una persona
  // può averla già sistemata, e il database non lo sa ancora: senza questo partiva la mail lo stesso)
  if (!nuova) return { ...o, indirizzo: { ...o.indirizzo, via: [a.address1, a.address2].filter(Boolean).join(', ') } };
  const scritta = await aggiornaSpedizione(store, token, o, a, { address1: nuova });
  const dopo = (await shopify(store, token, LEGGI, { id: o.shopify_id })).order?.shippingAddress;
  if (dopo?.address1 !== scritta) throw new Error(`Shopify non ha preso il civico: ora c'è "${dopo?.address1 || ''}"`);
  await shopify(store, token, TAG, { id: o.shopify_id, tags: ['civico-da-fatturazione'] }).catch(() => null);
  const indirizzo = { ...o.indirizzo, via: [dopo.address1, dopo.address2].filter(Boolean).join(', ') };
  await db.from('shopify_orders').update({ indirizzo }).eq('id', o.id);
  registro.push(`${o.numero} (${o.store_id}) · civico preso dalla fatturazione: "${a.address1}" → "${nuova}" (fatturazione: "${order.billingAddress.address1}")`);
  return { ...o, indirizzo };
}

// ── Mail scritta male: corretta nell'ordine su Shopify ──
async function correggiMail(db: SupabaseClient, registro: string[]) {
  const da = new Date(Date.now() - MAIL_GIORNI * 86_400_000).toISOString();
  const { data } = await db.from('shopify_orders').select('id, shopify_id, store_id, numero, email')
    .is('annullato_at', null).gte('creato_at', da).not('email', 'is', null).limit(5000);
  const daFare = (data || []).map((o: Row) => ({ o, dopo: mailCorretta(o.email) })).filter(x => x.dopo);
  let corrette = 0, errori = 0;
  for (const { o, dopo } of daFare.slice(0, 10)) {
    try {
      const { store, token } = await negozio(db, o.store_id);
      const { orderUpdate } = await shopify(store, token, AGGIORNA, { input: { id: o.shopify_id, email: dopo } });
      if (orderUpdate.userErrors?.length) throw new Error(orderUpdate.userErrors.map((e: Row) => e.message).join('; ').slice(0, 300));
      await shopify(store, token, TAG, { id: o.shopify_id, tags: ['mail-corretta'] }).catch(() => null);
      await db.from('shopify_orders').update({ email: dopo }).eq('id', o.id);
      await db.from('ordini_mail_corrette').upsert({ ordine_id: o.id, store_id: o.store_id, prima: o.email, dopo }, { onConflict: 'ordine_id' });
      corrette++;
      registro.push(`${o.numero} (${o.store_id}) · mail corretta su Shopify: ${o.email} → ${dopo}`);
    } catch (e) {
      errori++;
      registro.push(`${o.numero} (${o.store_id}) · mail non corretta su Shopify: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { corrette, errori };
}

// ── Riscontro dell'indirizzo sulle mappe ──
const impronta = (a: Row) => [a?.via, a?.cap, a?.citta].map(x => String(x || '').trim().toLowerCase()).join('|');
const TAG = `mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`;

async function verificaOrdini(db: SupabaseClient, ordini: Row[], correggi: boolean, registro: string[]) {
  const limite = Date.now() - VERIFICA_GIORNI * 86_400_000;
  const recenti = ordini.filter(o => o.indirizzo?.via && !conRitiro(o) && (!o.indirizzo.paese || o.indirizzo.paese === 'IT') && new Date(o.creato_at).getTime() >= limite);
  if (!recenti.length) return { verificati: 0, corretti: 0, errori: 0 };
  const fatte = new Map<string, string>();
  for (let i = 0; i < recenti.length; i += 200) {
    const { data } = await db.from('ordini_verifiche').select('ordine_id, impronta').in('ordine_id', recenti.slice(i, i + 200).map(o => o.id));
    (data || []).forEach((v: Row) => fatte.set(v.ordine_id, v.impronta));
  }
  // I più nuovi per primi; si riverifica se l'indirizzo è cambiato
  const daFare = recenti.filter(o => fatte.get(o.id) !== impronta(o.indirizzo))
    .sort((a, b) => String(b.creato_at).localeCompare(String(a.creato_at))).slice(0, VERIFICA_MAX);
  const fine = Date.now() + VERIFICA_SECONDI * 1000;
  let verificati = 0, corretti = 0, errori = 0;
  for (const o of daFare) {
    if (Date.now() > fine) break;
    try {
      const { store, token } = await negozio(db, o.store_id);
      const { order } = await shopify(store, token, LEGGI, { id: o.shopify_id });
      const a = order?.shippingAddress;
      if (!order || !a) continue;
      const r = await verificaIndirizzo({ address1: a.address1, address2: a.address2, citta: a.city, cap: a.zip, paese: a.countryCodeV2 });
      const riga: Row = { ordine_id: o.id, store_id: o.store_id, impronta: impronta(o.indirizzo), esito: r.esito, nota: r.nota,
        suggerimento: r.suggerimento || null, prima: null, dopo: null, corretta_at: null, verificata_at: new Date().toISOString() };
      // Manca solo "Via", oppure via simile con un errore di battitura sicuro: si scrive da sola
      if ((r.esito === 'corretta' || r.esito === 'simile') && r.nuova) {
        riga.prima = a.address1;
        riga.dopo = r.nuova;
        if (correggi && !order.cancelledAt && order.displayFulfillmentStatus === 'UNFULFILLED') {
          try {
            await aggiornaSpedizione(store, token, o, a, { address1: r.nuova });
            await shopify(store, token, TAG, { id: o.shopify_id, tags: ['indirizzo-corretto'] }).catch(() => null);
            if (r.esito === 'simile') {
              riga.esito = 'corretta';
              riga.nota = `Via scritta male, corretta da sola: "${a.address1}" → "${r.nuova}"`;
            }
            const indirizzo = { ...o.indirizzo, via: [r.nuova, a.address2].filter(Boolean).join(', ') };
            await db.from('shopify_orders').update({ indirizzo }).eq('id', o.id);
            o.indirizzo = indirizzo;
            riga.impronta = impronta(indirizzo);
            riga.corretta_at = new Date().toISOString();
            corretti++;
            registro.push(`${o.numero} (${o.store_id}) · indirizzo corretto su Shopify: "${a.address1}" → "${r.nuova}"`);
          } catch (e) {
            errori++;
            registro.push(`${o.numero} (${o.store_id}) · correzione non scritta su Shopify: ${e instanceof Error ? e.message : e}`);
          }
        } else {
          // Non scritta: la via simile resta da scegliere col clic
          if (r.esito === 'simile') { riga.prima = null; riga.dopo = null; }
          registro.push(`${o.numero} (${o.store_id}) · da correggere: "${a.address1}" → "${r.nuova}"${correggi ? ' (ordine non più da evadere)' : ' (in prova: non scritto)'}`);
        }
      } else if (['simile', 'ambigua', 'non_trovata'].includes(r.esito)) {
        registro.push(`${o.numero} (${o.store_id}) · ${r.nota}`);
      }
      await db.from('ordini_verifiche').upsert(riga, { onConflict: 'ordine_id' });
      verificati++;
    } catch (e) {
      errori++;
      registro.push(`${o.numero} (${o.store_id}) · riscontro indirizzo non riuscito: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { verificati, corretti, errori };
}

// ── Via suggerita dalle mappe, messa su Shopify col clic di una persona ──
async function cambiaVia(db: SupabaseClient, body: Row) {
  const { data: o } = await db.from('shopify_orders').select('id, shopify_id, store_id, numero, indirizzo').eq('id', body.ordine_id).maybeSingle();
  if (!o) throw new Error('Ordine non trovato');
  const { data: v } = await db.from('ordini_verifiche').select('*').eq('ordine_id', o.id).maybeSingle();
  const via = v?.esito === 'simile' ? v.suggerimento : null;
  if (!via) throw new Error('Per questo ordine non c\'è una via suggerita');
  const { store, token } = await negozio(db, o.store_id);
  const { order } = await shopify(store, token, LEGGI, { id: o.shopify_id });
  const a = order?.shippingAddress;
  if (!order || !a) throw new Error('Ordine senza indirizzo su Shopify');
  if (order.cancelledAt) throw new Error('Ordine annullato');
  if (order.displayFulfillmentStatus !== 'UNFULFILLED') throw new Error('Ordine già evaso: l\'indirizzo non si cambia più');
  const nuova = rigaConVia(a.address1, via);
  // Si scrive solo quello che la persona ha visto e confermato (lei vede anche la riga 2, attaccata dopo una virgola)
  if (!nuova || ![nuova, [nuova, a.address2].filter(Boolean).join(', ')].includes(body.nuova)) throw new Error(`Su Shopify l'indirizzo è cambiato ("${a.address1}"): ricarica la pagina`);
  const scritta = await aggiornaSpedizione(store, token, o, a, { address1: nuova });
  await shopify(store, token, TAG, { id: o.shopify_id, tags: ['indirizzo-corretto'] }).catch(() => null);
  // Riletto da Shopify: è quello che vede il corriere
  const dopo = (await shopify(store, token, LEGGI, { id: o.shopify_id })).order?.shippingAddress;
  if (dopo?.address1 !== scritta) throw new Error(`Shopify non ha preso il cambio: ora c'è "${dopo?.address1 || ''}"`);
  const indirizzo = { ...o.indirizzo, via: [dopo.address1, dopo.address2].filter(Boolean).join(', ') };
  await db.from('shopify_orders').update({ indirizzo }).eq('id', o.id);
  await db.from('ordini_verifiche').update({ esito: 'corretta', prima: a.address1, dopo: nuova, corretta_at: new Date().toISOString(),
    impronta: impronta(indirizzo), nota: `Via cambiata a mano: "${a.address1}" → "${nuova}"` }).eq('ordine_id', o.id);
  await db.from('automazione_esecuzioni').insert({ nome: 'verifica-indirizzi', stato: 'ok', fine: new Date().toISOString(),
    riepilogo: { cambiati_a_mano: 1 }, output: `${o.numero} (${o.store_id}) · via cambiata su Shopify col clic: "${a.address1}" → "${nuova}"` });
  return { prima: a.address1, dopo: nuova, indirizzo };
}

// Cambio dell'indirizzo chiesto dal cliente per mail (pulsante "Cambia indirizzo" nella sezione Mail).
// via obbligatoria; cap/citta/provincia solo se cambiano, altrimenti restano quelli dell'ordine.
// Il trigger su shopify_orders chiude il task del cambio indirizzo.
// Indirizzo di spedizione com'è adesso su Shopify, campo per campo (finestra "Cambia indirizzo" delle Mail)
async function leggiIndirizzo(db: SupabaseClient, body: Row) {
  const { data: o } = await db.from('shopify_orders').select('id, shopify_id, store_id, numero').eq('id', body.ordine_id).maybeSingle();
  if (!o) throw new Error('Ordine non trovato');
  const { store, token } = await negozio(db, o.store_id);
  const { order } = await shopify(store, token, LEGGI, { id: o.shopify_id });
  const a = order?.shippingAddress;
  if (!order || !a) throw new Error('Ordine senza indirizzo su Shopify');
  return {
    annullato: !!order.cancelledAt, evaso: order.displayFulfillmentStatus !== 'UNFULFILLED',
    attuale: { nome: [a.firstName, a.lastName].filter(Boolean).join(' '), via: a.address1 || '', presso: a.address2 || '',
      cap: a.zip || '', citta: a.city || '', provincia: a.provinceCode || '', paese: a.countryCodeV2 || '', telefono: a.phone || '' },
  };
}

// Tutti i campi della finestra in un colpo: via, presso (riga 2), CAP, città, provincia, telefono.
// Un campo non mandato resta com'è su Shopify (le chiamate vecchie mandano solo via ed eventualmente CAP e città).
async function cambiaIndirizzo(db: SupabaseClient, body: Row) {
  const via = String(body.via || '').trim();
  if (!haCivico(via) || !/[a-z]{2}/i.test(via)) throw new Error('Scrivi la via con il numero civico (o SNC se non c\'è)');
  const cap = String(body.cap || '').trim(), citta = String(body.citta || '').trim(), prov = String(body.provincia || '').trim().toUpperCase();
  if ((cap || citta) && !(cap && citta)) throw new Error('Servono sia il CAP sia la città');
  const { data: o } = await db.from('shopify_orders').select('id, shopify_id, store_id, numero, indirizzo, telefono').eq('id', body.ordine_id).maybeSingle();
  if (!o) throw new Error('Ordine non trovato');
  const { store, token } = await negozio(db, o.store_id);
  const { order } = await shopify(store, token, LEGGI, { id: o.shopify_id });
  const a = order?.shippingAddress;
  if (!order || !a) throw new Error('Ordine senza indirizzo su Shopify');
  if (order.cancelledAt) throw new Error('Ordine annullato');
  if (order.displayFulfillmentStatus !== 'UNFULFILLED') throw new Error('Ordine già evaso: l\'indirizzo non si cambia più');
  const telefono = body.telefono == null ? null : String(body.telefono).trim();
  const cambia: Row = { address1: via,
    ...(body.presso != null ? { address2: String(body.presso).trim() || null } : {}),
    ...(cap ? { zip: cap, city: citta, provinceCode: prov || null } : {}),
    ...(telefono ? { phone: telefono } : {}) };
  const scritta = await aggiornaSpedizione(store, token, o, a, cambia);
  const dopo = (await shopify(store, token, LEGGI, { id: o.shopify_id })).order?.shippingAddress;
  if (dopo?.address1 !== scritta) throw new Error(`Shopify non ha preso il cambio: ora c'è "${dopo?.address1 || ''}"`);
  const indirizzo = { ...o.indirizzo, via: [dopo.address1, dopo.address2].filter(Boolean).join(', '),
    ...(cap ? { cap: dopo.zip, citta: dopo.city, provincia: dopo.provinceCode || o.indirizzo?.provincia } : {}) };
  await db.from('shopify_orders').update({ indirizzo, ...(telefono ? { telefono: dopo.phone || telefono } : {}) }).eq('id', o.id);
  const riga = (x: Row) => `${[x.address1, x.address2].filter(Boolean).join(', ')}, ${x.zip} ${x.city}${x.phone ? ` · tel ${x.phone}` : ''}`;
  // Dalla scheda Shop (via suggerita dalle mappe): come cambia-via, tag sull'ordine e riscontro chiuso
  const daVerifica = body.fonte === 'verifica';
  if (daVerifica) {
    await shopify(store, token, TAG, { id: o.shopify_id, tags: ['indirizzo-corretto'] }).catch(() => null);
    await db.from('ordini_verifiche').update({ esito: 'corretta', prima: a.address1, dopo: dopo.address1, corretta_at: new Date().toISOString(),
      impronta: impronta(indirizzo), nota: `Indirizzo cambiato a mano: "${a.address1}" → "${dopo.address1}"` }).eq('ordine_id', o.id);
  }
  await db.from('automazione_esecuzioni').insert({ nome: 'verifica-indirizzi', stato: 'ok', fine: new Date().toISOString(),
    riepilogo: { cambiati_a_mano: 1 }, output: `${o.numero} (${o.store_id}) · indirizzo cambiato ${daVerifica ? 'dalla scheda Shop' : 'dalla mail'}: "${riga(a)}" → "${riga(dopo)}"` });
  return { prima: a.address1, dopo: dopo.address1, indirizzo };
}

// ── Pagamento riscontrato da una persona (bonifico arrivato): ordine pagato su Shopify ──
const LEGGI_PAGAMENTO = `query($id: ID!) { order(id: $id) { cancelledAt canMarkAsPaid displayFinancialStatus } }`;
const SEGNA_PAGATO = `mutation($input: OrderMarkAsPaidInput!) { orderMarkAsPaid(input: $input) {
  order { displayFinancialStatus } userErrors { field message } } }`;

async function segnaPagato(db: SupabaseClient, body: Row, chi: string) {
  const { data: o } = await db.from('shopify_orders').select('id, shopify_id, store_id, numero, totale').eq('id', body.ordine_id).maybeSingle();
  if (!o) throw new Error('Ordine non trovato');
  const { store, token } = await negozio(db, o.store_id);
  const { order } = await shopify(store, token, LEGGI_PAGAMENTO, { id: o.shopify_id });
  if (!order) throw new Error('Ordine non trovato su Shopify');
  if (body.prova) return { numero: o.numero, stato: order.displayFinancialStatus, si_puo: order.canMarkAsPaid };
  if (order.cancelledAt) throw new Error('Ordine annullato su Shopify');
  let stato = order.displayFinancialStatus;
  // Già pagato su Shopify (segnato lì a mano): si allinea solo il gestionale
  if (!pagato({ stato_pagamento: stato })) {
    if (!order.canMarkAsPaid) throw new Error('Shopify non permette di segnare pagato questo ordine');
    const { orderMarkAsPaid: r } = await shopify(store, token, SEGNA_PAGATO, { input: { id: o.shopify_id } });
    if (r.userErrors?.length) throw new Error(`Shopify: ${r.userErrors.map((e: Row) => e.message).join('; ').slice(0, 300)}`);
    stato = r.order?.displayFinancialStatus;
    if (!pagato({ stato_pagamento: stato })) throw new Error(`Shopify non ha preso il pagamento: l'ordine risulta ${stato}`);
  }
  const { error } = await db.from('shopify_orders').update({ stato_pagamento: stato }).eq('id', o.id);
  if (error) console.error(`${o.numero}: pagato su Shopify, gestionale da riallineare: ${error.message}`);   // lo fa la sincronizzazione
  await db.from('automazione_esecuzioni').insert({ nome: 'segna-pagato', stato: 'ok', fine: new Date().toISOString(),
    riepilogo: { segnati_a_mano: 1 }, output: `${o.numero} (${o.store_id}) · ${o.totale} € segnato pagato su Shopify da ${chi}` });
  return { numero: o.numero, stato };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const body = await req.json().catch(() => ({}));
  let chi = 'automatico';
  const syncKey = Deno.env.get('SHOPIFY_SYNC_KEY');
  if (!syncKey || req.headers.get('x-sync-key') !== syncKey) {
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: caller } = await db.auth.getUser(jwt);
    if (!caller?.user) return fail('Accesso richiesto', 401);
    const { data: me } = await db.from('app_users').select('is_admin').eq('auth_id', caller.user.id).maybeSingle();
    if (!me?.is_admin) {
      // Chi non è admin può solo segnare i pagamenti, col suo permesso (sql/permesso-pagamenti.sql)
      if (body?.azione !== 'segna-pagato') return fail('Solo gli admin', 403);
      const utente = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${jwt}` } },
      });
      const { data: puo } = await utente.rpc('tc_pagamenti_permesso');
      if (puo !== true) return fail('Serve il permesso Ordini non pagati', 403);
    }
    chi = (caller.user.email || caller.user.id).split('@')[0];
  }

  if (body?.azione === 'leggi-indirizzo') {
    try { return reply({ success: true, ...(await leggiIndirizzo(db, body)) }); }
    catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
  }
  if (body?.azione === 'cambia-indirizzo') {
    try { return reply({ success: true, ...(await cambiaIndirizzo(db, body)) }); }
    catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
  }
  if (body?.azione === 'cambia-via') {
    try { return reply({ success: true, ...(await cambiaVia(db, body)) }); }
    catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
  }

  if (body?.azione === 'segna-pagato') {
    try { return reply({ success: true, ...(await segnaPagato(db, body, chi)) }); }
    catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
  }

  const { data: imp } = await db.from('automazioni_impostazioni').select('nome, modo').in('nome', ['richiesta-dati', 'verifica-indirizzi', 'correggi-mail']);
  const modi = new Map((imp || []).map((r: Row) => [r.nome, r.modo]));
  const modo = modi.get('richiesta-dati') || 'prova';
  const modoVerifica = modi.get('verifica-indirizzi') || 'prova';
  // Mail col dominio scritto male: da sola, separata dalle mappe (Riccardo 2026-12-12: mappe spente, mail corrette sì)
  const modoMail = modi.get('correggi-mail') || 'automatica';
  if (modo === 'spenta' && modoVerifica === 'spenta' && modoMail === 'spenta') return reply({ success: true, modo });

  const [{ data: ordini, error }, { data: richieste }] = await Promise.all([
    db.from('shopify_orders').select('id, shopify_id, store_id, numero, creato_at, cliente, email, telefono, indirizzo, spedizione, ritiro, stato_pagamento')
      .is('annullato_at', null).in('stato_evasione', SHOP_DA_EVADERE).limit(2000),
    db.from('ordini_richieste_dati').select('*').is('risolta_at', null),
  ]);
  if (error) return fail(error.message, 500);
  const aperti = new Map((ordini || []).map((o: Row) => [o.id, o]));
  const registro: string[] = [];
  let inviate = 0, errori = 0, task = 0;

  // Prima il riscontro: un indirizzo corretto qui non va chiesto al cliente
  if (modoVerifica !== 'spenta') {
    const regVerifica: string[] = [];
    const v = await verificaOrdini(db, (ordini || []) as Row[], modoVerifica === 'automatica', regVerifica);
    if (regVerifica.length) {
      await db.from('automazione_esecuzioni').insert({
        nome: 'verifica-indirizzi', stato: v.errori ? 'errore' : modoVerifica === 'prova' ? 'prova' : 'ok', fine: new Date().toISOString(),
        riepilogo: { verificati: v.verificati, corretti: v.corretti, errori: v.errori }, output: regVerifica.join('\n'),
      });
    }
  }
  if (modoMail === 'automatica') {
    const regMail: string[] = [];
    const m = await correggiMail(db, regMail);
    if (regMail.length) {
      await db.from('automazione_esecuzioni').insert({ nome: 'correggi-mail', stato: m.errori ? 'errore' : 'ok', fine: new Date().toISOString(),
        riepilogo: { mail_corrette: m.corrette, errori: m.errori }, output: regMail.join('\n') });
    }
  }
  // Con le mappe spente un vecchio dubbio sulla via non entra più nelle mail al cliente
  const leggiVerifica = async (id: string) => modoVerifica === 'spenta' ? null
    : (await db.from('ordini_verifiche').select('esito, suggerimento').eq('ordine_id', id).maybeSingle()).data;
  // Scala, interno, piano… scritti nella riga 1 dopo il civico: passano nella riga 2 su Shopify (righeIndirizzo)
  const regRighe: string[] = [];
  let erroriRighe = 0;
  for (const o of ((ordini || []) as Row[]).filter(o => separaExtra(o.indirizzo?.via).extra).slice(0, 40)) {
    try {
      const { store, token } = await negozio(db, o.store_id);
      const { order } = await shopify(store, token, LEGGI, { id: o.shopify_id });
      const a = order?.shippingAddress;
      if (!order || !a || order.cancelledAt || order.displayFulfillmentStatus !== 'UNFULFILLED' || !separaExtra(a.address1).extra) continue;
      const scritta = await aggiornaSpedizione(store, token, o, a, {});
      const dopo = (await shopify(store, token, LEGGI, { id: o.shopify_id })).order?.shippingAddress;
      if (dopo?.address1 !== scritta) throw new Error(`Shopify non ha preso la riga 1: ora c'è "${dopo?.address1 || ''}"`);
      regRighe.push(`${o.numero} (${o.store_id}) · "${a.address1}" → riga 1 "${dopo.address1}", riga 2 "${dopo.address2 || ''}"`);
    } catch (e) {
      erroriRighe++;
      regRighe.push(`${o.numero} (${o.store_id}) · scala/interno non spostati: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (regRighe.length) {
    await db.from('automazione_esecuzioni').insert({ nome: 'verifica-indirizzi', stato: erroriRighe ? 'errore' : 'ok', fine: new Date().toISOString(),
      riepilogo: { scala_interno_spostati: regRighe.length - erroriRighe, errori: erroriRighe }, output: regRighe.join('\n') });
  }

  if (modo === 'spenta') return reply({ success: true, modo });

  const testi = await testiMail(db);   // testi delle mail (Centro di controllo → Mail)
  // Telefoni che il cliente ci ha già dato per mail
  const emails = [...new Set((ordini || []).map((o: Row) => String(o.email || '').toLowerCase()).filter(Boolean))];
  const memoria = new Map<string, string>();
  for (let i = 0; i < emails.length; i += 200) {
    const { data } = await db.from('clienti_memoria').select('email, telefono').in('email', emails.slice(i, i + 200)).not('telefono', 'is', null);
    (data || []).forEach((m: Row) => { if (String(m.telefono).replace(/\D/g, '').length >= 8) memoria.set(m.email, m.telefono); });
  }
  const telMemoria = (o: Row) => memoria.get(String(o.email || '').toLowerCase()) || null;

  // ── Richieste aperte: telefono arrivato, dati sistemati, ordine non più da spedire ──
  const { data: tipo } = await db.from('task_tipi').select('id').eq('nome', 'Dati mancanti per spedire').maybeSingle();
  for (const r of (richieste || []) as Row[]) {
    const o = aperti.get(r.ordine_id);
    let probs = o ? problemiOrdine(o) : [];
    const tel = o && telMemoria(o);
    if (o && tel && probs.some(p => p[0] === 'tel')) {
      try {
        if (await scriviTelefono(db, o, tel)) {
          registro.push(`${o.numero} (${o.store_id}) · telefono dato dal cliente scritto nell'ordine`);
          probs = problemiOrdine({ ...o, telefono: tel });
        }
      } catch (e) {
        errori++;
        registro.push(`${o.numero} (${o.store_id}) · telefono non scritto su Shopify: ${e instanceof Error ? e.message : e}`);
      }
    }
    if (o && probs.length) continue;
    const motivo = !o ? 'Chiuso da solo: l\'ordine non è più da spedire' : 'Chiuso da solo: nell\'ordine ora ci sono i dati per spedire';
    await db.from('ordini_richieste_dati').update({ risolta_at: new Date().toISOString() }).eq('ordine_id', r.ordine_id);
    if (r.task_id) await db.from('tasks').update({ stato: 'completato', motivo }).eq('id', r.task_id).not('stato', 'in', '(completato,non_completato)');
  }

  // ── Nuove richieste: in automatico tutte, in prova solo quelle col civico che manca ──
  // Una richiesta sola per ordine, anche se quella di prima è chiusa
  const giaChieste = new Set(((await db.from('ordini_richieste_dati').select('ordine_id')).data || []).map((r: Row) => r.ordine_id));
  const [daOra, aOra] = ORE_INVIO;
  const caselle = new Map(((await db.from('mail_caselle').select('*').eq('attivo', true)).data || []).map((c: Row) => [c.id, c]));
  if (oraRoma() >= daOra && oraRoma() < aOra) {
    const limite = Date.now() - GIORNI_RECENTI * 86_400_000;
    for (let o of (ordini || []) as Row[]) {
      if (inviate + errori >= MAX_INVII) break;
      if (giaChieste.has(o.id) || !o.email || !pagato(o) || new Date(o.creato_at).getTime() < limite) continue;
      let probs = problemiOrdine(o, !!telMemoria(o));
      if (!probs.length || probs.some(p => p[1] === MANCA_INDIRIZZO)) continue;
      if (probs.some(p => p[1] === CIVICO)) {
        try {
          const nuovo = await civicoDallaFatturazione(db, o, registro);
          if (nuovo) { o = nuovo; probs = problemiOrdine(o, !!telMemoria(o)); }
        } catch (e) {
          errori++;
          registro.push(`${o.numero} (${o.store_id}) · civico dalla fatturazione non scritto: ${e instanceof Error ? e.message : e}`);
          continue;
        }
        if (!probs.length) continue;
      }
      if (modo !== 'automatica' && !probs.some(p => p[1] === CIVICO)) continue;
      const casella = caselle.get(o.store_id);
      if (!casella) continue;
      // Prenota: due giri in parallelo non mandano la stessa mail due volte
      const { data: prenotata } = await db.from('ordini_richieste_dati').upsert({
        ordine_id: o.id, store_id: o.store_id, mancanti: probs.map(p => p[1]), inviata_at: new Date().toISOString(), inviata_da: 'automatica', esito: 'in invio',
      }, { onConflict: 'ordine_id', ignoreDuplicates: true }).select('ordine_id');
      if (!prenotata?.length) continue;
      const verifica = await leggiVerifica(o.id);
      const { oggetto, corpo } = testoRichiesta(o, probs, verifica, false, testi, casella.nome);
      try {
        await inviaNuova(db, casella, o.email, o.cliente || null, oggetto, corpo);
        await db.from('ordini_richieste_dati').update({ esito: 'inviata' }).eq('ordine_id', o.id);
        inviate++;
        registro.push(`${o.numero} (${o.store_id}) · ${probs.map(p => p[1]).join(', ')} · ${o.email} · inviata`);
      } catch (e) {
        errori++;
        const msg = e instanceof Error ? e.message : String(e);
        // Si riprova al giro dopo
        await db.from('ordini_richieste_dati').delete().eq('ordine_id', o.id);
        registro.push(`${o.numero} (${o.store_id}) · ${o.email} · errore: ${msg}`);
      }
    }
  }

  // ── Nessuna risposta: dopo 24 ore una seconda mail, dopo altre 24 ore il task per contattarlo a mano ──
  const oreDa = (iso: string) => (Date.now() - new Date(iso).getTime()) / 3_600_000;
  const { data: inAttesa } = await db.from('ordini_richieste_dati').select('*').is('risolta_at', null).is('task_id', null).eq('esito', 'inviata');
  for (const r of (inAttesa || []) as Row[]) {
    const o = aperti.get(r.ordine_id);
    if (!o?.email) continue;
    if (oreDa(r.sollecito_at || r.inviata_at) < ORE_ATTESA) continue;
    // Se il cliente ha risposto ci pensa il task della sua mail
    const { data: risposte } = await db.from('mail_messaggi').select('id').eq('direzione', 'in').ilike('da_email', o.email).gte('ricevuto_at', r.inviata_at).limit(1);
    if (risposte?.length) continue;
    const probs = problemiOrdine(o, !!telMemoria(o));
    if (!probs.length) continue;
    if (!r.sollecito_at) {
      const casella = caselle.get(o.store_id);
      if (!casella || inviate + errori >= MAX_INVII || oraRoma() < daOra || oraRoma() >= aOra) continue;
      // Prenota: due giri in parallelo non mandano due solleciti
      const ora = new Date().toISOString();
      const { data: prenotato } = await db.from('ordini_richieste_dati').update({ sollecito_at: ora })
        .eq('ordine_id', r.ordine_id).is('sollecito_at', null).select('ordine_id');
      if (!prenotato?.length) continue;
      const verifica = await leggiVerifica(o.id);
      const { oggetto, corpo } = testoRichiesta(o, probs, verifica, true, testi, casella.nome);
      try {
        await inviaNuova(db, casella, o.email, o.cliente || null, oggetto, corpo);
        inviate++;
        registro.push(`${o.numero} (${o.store_id}) · nessuna risposta in 24 ore: seconda mail inviata a ${o.email}`);
      } catch (e) {
        errori++;
        await db.from('ordini_richieste_dati').update({ sollecito_at: null }).eq('ordine_id', r.ordine_id);
        registro.push(`${o.numero} (${o.store_id}) · seconda mail non inviata: ${e instanceof Error ? e.message : e}`);
      }
      continue;
    }
    const tel = String(o.telefono || '').replace(/\D/g, '').length >= 8 ? o.telefono : null;
    const voci = probs.map(p => COSA[p[1]] || p[1].toLowerCase());
    const cosa = voci.length > 1 ? `${voci.slice(0, -1).join(', ')} e ${voci[voci.length - 1]}` : voci[0];
    const mail = `Il ${fmtGiorno(r.inviata_at)} abbiamo chiesto al cliente ${cosa}, il ${fmtGiorno(r.sollecito_at)} gli abbiamo riscritto e non ha risposto.`;
    const descrizione = tel
      ? `${mail} Chiamalo al ${tel}, poi correggi l'ordine su Shopify. Non spedire finché i dati non sono a posto.`
      : `${mail} Nell'ordine non c'è il telefono: contattalo in un altro modo (WhatsApp, social, mail personale). Non spedire finché i dati non sono a posto.`;
    const { data: nuovo, error: e } = await db.from('tasks').insert({
      tipo_id: tipo?.id || null, titolo: `${tel ? 'CHIAMARE · ' : ''}Dati mancanti · ordine ${o.numero}${o.cliente ? ` · ${o.cliente}` : ''}`.slice(0, 200),
      descrizione, priorita: 'alta', macroarea: o.store_id, fonte: 'shopify', creato_da: 'cervello',
      fonte_rif: { evento_id: `dati:${o.id}`, ordine: o.id, motivo: 'dati_mancanti' },
      analisi: {
        cliente: { nome: o.cliente, email: o.email, telefono: tel },
        ordini: [{ negozio: o.store_id, numero: o.numero }],
        richiesta: { inviata_at: r.inviata_at, sollecito_at: r.sollecito_at, da: r.inviata_da, mancanti: probs.map(p => p[1]) },
      },
    }).select('id').maybeSingle();
    if (e && e.code !== '23505') { errori++; registro.push(`${o.numero} · task non creato: ${e.message}`); continue; }
    if (nuovo) { task++; await db.from('ordini_richieste_dati').update({ task_id: nuovo.id }).eq('ordine_id', r.ordine_id); registro.push(`${o.numero} (${o.store_id}) · nessuna risposta: task creato`); }
  }

  // Registro delle automazioni: una riga solo per i giri che hanno fatto qualcosa
  if (registro.length) {
    await db.from('automazione_esecuzioni').insert({
      nome: 'richiesta-dati', stato: errori ? 'errore' : modo === 'prova' ? 'prova' : 'ok', fine: new Date().toISOString(),
      riepilogo: { mail: inviate, task, errori }, output: registro.join('\n'),
    });
  }
  return reply({ success: true, modo, inviate, task, errori });
});
