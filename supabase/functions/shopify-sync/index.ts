// T&C Factory — Sincronizzazione ordini Shopify (Centro di controllo, fase 1)
//
// Per ogni negozio attivo in shopify_stores:
//   1. ottiene un token di accesso con il "client credentials grant" (dura 24 ore,
//      viene salvato in shopify_tokens e riusato finché non sta per scadere)
//   2. legge gli ordini aggiornati dopo l'ultimo cursore (sync_da), in ordine di aggiornamento
//   3. li salva in shopify_orders e mette i nuovi in `eventi` per il cervello
//   Con { store, vecchi: { aggiornati_da, creati_prima } }: rilettura una tantum degli ordini vecchi
//   aggiornati dopo una data (es. rimborsi su ordini di mesi fa), senza toccare il cursore. Serve read_all_orders.
//   4. per i corrispettivi legge i movimenti di vendita (agreements) degli ordini con vendite vuote:
//      quelli appena aggiornati e, a poco a poco, i vecchi (sql/corrispettivi.sql)
//
// Chi la può chiamare:
//   • il cron del database ogni 5 minuti, con l'intestazione x-sync-key
//   • un admin dal gestionale ("Sincronizza ora"), con il suo login
//
// Secret richiesti (supabase secrets set …):
//   SHOPIFY_SYNC_KEY                 chiave condivisa con il cron (sta anche nel Vault)
//   SHOPIFY_SECRET_<ID MAIUSCOLO>    Client secret dell'app di ogni negozio,
//                                    es. SHOPIFY_SECRET_CIUCCIAMILCALZINO
// Va pubblicata con --no-verify-jwt: il controllo di chi chiama lo fa lei.

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { API_VERSION, getToken, type Store } from '../_shared/shopify.ts';

const PAGE = 25;                    // ordini per richiesta (costo della query sotto il limite di Shopify)
const TIME_BUDGET_MS = 100_000;     // poi si ferma e riprende al giro successivo dal cursore
const FIRST_SYNC_DAYS = 60;         // al primo collegamento: ordini degli ultimi 60 giorni
const NEW_EVENT_HOURS = 24;         // solo gli ordini creati nelle ultime 24 ore diventano eventi

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

const ORDERS_QUERY = `
query Orders($first: Int!, $after: String, $query: String!) {
  orders(first: $first, after: $after, sortKey: UPDATED_AT, query: $query) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt updatedAt cancelledAt
      email phone note tags
      displayFinancialStatus displayFulfillmentStatus paymentGatewayNames
      totalPriceSet { shopMoney { amount currencyCode } }
      customer { displayName }
      shippingAddress { name address1 address2 city zip province countryCodeV2 phone }
      billingAddress { phone }
      shippingLine { title }
      fulfillmentOrders(first: 3) { nodes { deliveryMethod { methodType } } }
      lineItems(first: 15) { nodes { title variantTitle sku quantity customAttributes { key value } product { productType } discountedTotalSet { shopMoney { amount } } } }
      fulfillments(first: 5) {
        status createdAt displayStatus
        trackingInfo(first: 3) { company number url }
      }
    }
  }
}`;

// Bandierine scelte su una riga: "Scegli la bandiera" / "Scegli le bandiere:" (anche più nomi separati da virgola);
// "Quante bandiere vuoi stampare?" = 2 con un nome solo vuol dire due volte la stessa
// deno-lint-ignore no-explicit-any
function bandiereRiga(attr: any[] | null | undefined): string[] {
  const a = attr || [];
  const nomi = a.filter((x) => /^\s*scegli (la|le) bandier/i.test(x.key || ''))
    .flatMap((x) => String(x.value || '').split(/[,;\n]+/)).map((x) => x.trim()).filter(Boolean);
  const quante = parseInt(a.find((x) => /quante bandiere/i.test(x.key || ''))?.value || '', 10);
  return nomi.length === 1 && quante > 1 ? Array(quante).fill(nomi[0]) : nomi;
}

// ── GraphQL con ripetizione se Shopify rallenta (THROTTLED) ──

async function gql(store: Store, token: string, variables: Record<string, unknown>, query = ORDERS_QUERY) {
  for (let tentativo = 0; tentativo < 4; tentativo++) {
    const res = await fetch(`https://${store.dominio}/admin/api/${API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 429 || res.status >= 500) { await new Promise(r => setTimeout(r, 1500 * (tentativo + 1))); continue; }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Errore Shopify ${res.status}: ${JSON.stringify(json).slice(0, 200)}`);
    const throttled = json.errors?.some((e: { extensions?: { code?: string } }) => e.extensions?.code === 'THROTTLED');
    if (throttled) { await new Promise(r => setTimeout(r, 2000 * (tentativo + 1))); continue; }
    if (json.errors?.length) throw new Error(`Errore nella query Shopify: ${json.errors.map((e: { message: string }) => e.message).join('; ').slice(0, 300)}`);
    return json.data;
  }
  throw new Error('Shopify non risponde, riprovo al prossimo giro');
}

// ── Ordine Shopify → riga di shopify_orders ──

// deno-lint-ignore no-explicit-any
function toRow(storeId: string, o: any) {
  const addr = o.shippingAddress;
  return {
    store_id: storeId,
    shopify_id: o.id,
    numero: o.name,
    creato_at: o.createdAt,
    aggiornato_at: o.updatedAt,
    annullato_at: o.cancelledAt,
    cliente: o.customer?.displayName || addr?.name || null,
    email: o.email || null,
    telefono: o.phone || addr?.phone || o.billingAddress?.phone || null,
    totale: o.totalPriceSet?.shopMoney?.amount != null ? Number(o.totalPriceSet.shopMoney.amount) : null,
    valuta: o.totalPriceSet?.shopMoney?.currencyCode || null,
    stato_pagamento: o.displayFinancialStatus,
    // Metodo di pagamento (es. "shopify_payments", "paypal"): per le commissioni nel margine (sql/margini-ordini.sql)
    pagamento: (o.paymentGatewayNames || []).join(', '),
    stato_evasione: o.displayFulfillmentStatus,
    // deno-lint-ignore no-explicit-any
    tracking: (o.fulfillments || []).flatMap((f: any) => (f.trackingInfo?.length ? f.trackingInfo : [{}]).map((t: any) => ({
      corriere: t.company || null, numero: t.number || null, url: t.url || null,
      stato: f.displayStatus || f.status, at: f.createdAt,
    }))),
    // deno-lint-ignore no-explicit-any
    // bandiere: le bandierine scelte sulla riga (Globo Product Options), per le scorte (sql/stampe-scorte-bandiere.sql)
    // deno-lint-ignore no-explicit-any
    // tipo: il tipo di prodotto di Shopify, per la tipologia nel margine (sql/margini-ordini.sql)
    // importo: prezzo della riga IVA compresa, sconti tolti (margine per gruppo in Analytics, sql/analytics-margini-contatti.sql)
    righe: (o.lineItems?.nodes || []).map((l: any) => ({ titolo: l.title, variante: l.variantTitle, sku: l.sku, qnt: l.quantity,
      ...(l.product?.productType ? { tipo: l.product.productType } : {}),
      ...(l.discountedTotalSet?.shopMoney?.amount != null ? { importo: Number(l.discountedTotalSet.shopMoney.amount) } : {}),
      ...(bandiereRiga(l.customAttributes).length ? { bandiere: bandiereRiga(l.customAttributes) } : {}) })),
    indirizzo: addr ? { nome: addr.name, via: [addr.address1, addr.address2].filter(Boolean).join(', '), citta: addr.city,
                        cap: addr.zip, provincia: addr.province, paese: addr.countryCodeV2 } : null,
    spedizione: o.shippingLine?.title || null,
    // Ritiro di persona (in sede o allo stand in gara): su Shopify il metodo di consegna è PICK_UP
    // deno-lint-ignore no-explicit-any
    ritiro: (o.fulfillmentOrders?.nodes || []).some((f: any) => f.deliveryMethod?.methodType === 'PICK_UP')
      || /ritiro\s+in\s+(sede|gara)/i.test(o.shippingLine?.title || ''),
    note: o.note || null,
    tags: o.tags || [],
    tipi_letti: true,
    prezzi_letti: true,
    vendite: null,          // ordine cambiato: i movimenti di vendita si rileggono (venditeStore)
  };
}

// ── Movimenti di vendita per i corrispettivi ──
// Sono quelli del report «Vendite totali» di Shopify: vendita, modifica, rimborso, annullo, ognuno
// con la sua data; le carte regalo non sono vendite. Ogni ordine: [{ at, importo }] (IVA compresa).

// Una pagina di movimenti di un ordine (un ordine alla volta: con 100 righe per movimento il costo resta basso)
const VENDITE_QUERY = `
query Vendite($id: ID!, $after: String) {
  order(id: $id) {
    agreements(first: 5, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { happenedAt sales(first: 100) { pageInfo { hasNextPage } nodes { lineType totalAmount { shopMoney { amount } } } } }
    }
  }
}`;

// Movimenti di un ordine: null se Shopify non lo dà (più vecchio di 60 giorni senza read_all_orders) o è troppo grande
// deno-lint-ignore no-explicit-any
async function venditeOrdine(store: Store, token: string, id: string): Promise<any[] | null> {
  // deno-lint-ignore no-explicit-any
  const vendite: any[] = [];
  let after: string | null = null;
  for (let pagina = 0; pagina < 20; pagina++) {
    const data = await gql(store, token, { id, after }, VENDITE_QUERY);
    if (!data.order) return null;
    const ag = data.order.agreements;
    for (const a of ag?.nodes || []) {
      if (a.sales?.pageInfo?.hasNextPage) return null;   // più di 100 righe in un movimento: resta il totale
      // deno-lint-ignore no-explicit-any
      const importo = Math.round((a.sales?.nodes || []).filter((x: any) => x.lineType !== 'GIFT_CARD')
        // deno-lint-ignore no-explicit-any
        .reduce((s: number, x: any) => s + Number(x.totalAmount?.shopMoney?.amount || 0), 0) * 100) / 100;
      if (importo !== 0) vendite.push({ at: a.happenedAt, importo });
    }
    if (!ag?.pageInfo?.hasNextPage) break;
    after = ag.pageInfo.endCursor;
  }
  return vendite;
}

async function venditeStore(db: SupabaseClient, store: Store, deadline: number) {
  const token = await getToken(db, store);
  let fatti = 0;
  while (Date.now() < deadline) {
    const { data: ordini, error } = await db.from('shopify_orders').select('id, shopify_id, creato_at, totale, annullato_at')
      .eq('store_id', store.id).is('vendite', null).order('creato_at', { ascending: false }).limit(30);
    if (error) throw new Error(`Ordini senza vendite: ${error.message}`);
    if (!ordini?.length) break;
    for (const o of ordini) {
      if (Date.now() >= deadline) break;
      const letti = await venditeOrdine(store, token, o.shopify_id);
      // Movimenti non leggibili: si tiene il totale nel giorno dell'ordine, segnato come stimato
      const vendite = letti ?? (o.annullato_at ? [] : [{ at: o.creato_at, importo: Number(o.totale || 0), stimato: true }]);
      const { error: e } = await db.from('shopify_orders').update({ vendite }).eq('id', o.id);
      if (e) throw new Error(`Salvataggio vendite: ${e.message}`);
      fatti++;
    }
  }
  return fatti;
}

// ── Metodo di pagamento degli ordini importati prima che si leggesse (ultimi 90 giorni) ──

const PAGAMENTI_QUERY = `
query Pagamenti($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Order { id paymentGatewayNames } }
}`;

async function pagamentiStore(db: SupabaseClient, store: Store, deadline: number) {
  const token = await getToken(db, store);
  const dal = new Date(Date.now() - 90 * 86_400_000).toISOString();
  let fatti = 0;
  while (Date.now() < deadline) {
    const { data: ordini, error } = await db.from('shopify_orders').select('id, shopify_id')
      .eq('store_id', store.id).is('pagamento', null).gte('creato_at', dal).order('creato_at', { ascending: false }).limit(50);
    if (error) throw new Error(`Ordini senza pagamento: ${error.message}`);
    if (!ordini?.length) break;
    const data = await gql(store, token, { ids: ordini.map(o => o.shopify_id) }, PAGAMENTI_QUERY);
    // deno-lint-ignore no-explicit-any
    const per = new Map((data.nodes || []).filter(Boolean).map((n: any) => [n.id, (n.paymentGatewayNames || []).join(', ')]));
    for (const o of ordini) {
      const { error: e } = await db.from('shopify_orders').update({ pagamento: per.get(o.shopify_id) ?? '' }).eq('id', o.id);
      if (e) throw new Error(`Salvataggio pagamento: ${e.message}`);
      fatti++;
    }
  }
  return fatti;
}

// ── Tipo di prodotto nelle righe degli ordini importati prima che si leggesse (ultimi 90 giorni) ──

const TIPI_QUERY = `
query Tipi($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Order { id lineItems(first: 15) { nodes { product { productType } } } } }
}`;

async function tipiStore(db: SupabaseClient, store: Store, deadline: number) {
  const token = await getToken(db, store);
  const dal = new Date(Date.now() - 90 * 86_400_000).toISOString();
  let fatti = 0;
  while (Date.now() < deadline) {
    const { data: ordini, error } = await db.from('shopify_orders').select('id, shopify_id, righe')
      .eq('store_id', store.id).eq('tipi_letti', false).gte('creato_at', dal).order('creato_at', { ascending: false }).limit(25);
    if (error) throw new Error(`Ordini senza tipo: ${error.message}`);
    if (!ordini?.length) break;
    const data = await gql(store, token, { ids: ordini.map(o => o.shopify_id) }, TIPI_QUERY);
    // deno-lint-ignore no-explicit-any
    const per = new Map((data.nodes || []).filter(Boolean).map((n: any) => [n.id, (n.lineItems?.nodes || []).map((l: any) => l.product?.productType || null)]));
    for (const o of ordini) {
      const tipi = per.get(o.shopify_id) as (string | null)[] | undefined;
      // deno-lint-ignore no-explicit-any
      const righe = (o.righe || []).map((r: any, i: number) => (tipi?.[i] ? { ...r, tipo: tipi[i] } : r));
      const { error: e } = await db.from('shopify_orders').update({ righe, tipi_letti: true }).eq('id', o.id);
      if (e) throw new Error(`Salvataggio tipo: ${e.message}`);
      fatti++;
    }
  }
  return fatti;
}

// ── Prezzo delle righe negli ordini importati prima che si leggesse (ultimi 400 giorni, a poco a poco) ──

const PREZZI_QUERY = `
query Prezzi($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Order { id lineItems(first: 15) { nodes { discountedTotalSet { shopMoney { amount } } } } } }
}`;

async function prezziStore(db: SupabaseClient, store: Store, deadline: number) {
  const token = await getToken(db, store);
  const dal = new Date(Date.now() - 400 * 86_400_000).toISOString();
  let fatti = 0;
  while (Date.now() < deadline) {
    const { data: ordini, error } = await db.from('shopify_orders').select('id, shopify_id, righe')
      .eq('store_id', store.id).eq('prezzi_letti', false).gte('creato_at', dal).order('creato_at', { ascending: false }).limit(50);
    if (error) throw new Error(`Ordini senza prezzi: ${error.message}`);
    if (!ordini?.length) break;
    const data = await gql(store, token, { ids: ordini.map(o => o.shopify_id) }, PREZZI_QUERY);
    // deno-lint-ignore no-explicit-any
    const per = new Map((data.nodes || []).filter(Boolean).map((n: any) => [n.id, (n.lineItems?.nodes || []).map((l: any) => l.discountedTotalSet?.shopMoney?.amount ?? null)]));
    for (const o of ordini) {
      const prezzi = per.get(o.shopify_id) as (string | null)[] | undefined;
      // deno-lint-ignore no-explicit-any
      const righe = (o.righe || []).map((r: any, i: number) => (prezzi?.[i] != null ? { ...r, importo: Number(prezzi[i]) } : r));
      const { error: e } = await db.from('shopify_orders').update({ righe, prezzi_letti: true }).eq('id', o.id);
      if (e) throw new Error(`Salvataggio prezzi: ${e.message}`);
      fatti++;
    }
  }
  return fatti;
}

// ── Costo dei prodotti da Shopify («Costo per articolo»), una volta al giorno ──
// Media delle varianti per gruppo (il titolo prima di « - »); i costi scritti a mano nel gestionale restano

const COSTI_QUERY = `
query Costi($after: String) {
  productVariants(first: 250, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { product { title } inventoryItem { unitCost { amount } } }
  }
}`;

async function costiStore(db: SupabaseClient, store: Store, deadline: number) {
  const { data: ultimo } = await db.from('shopify_costi_gruppi').select('aggiornato_at').eq('store_id', store.id).eq('fonte', 'shopify')
    .order('aggiornato_at', { ascending: false }).limit(1).maybeSingle();
  const { data: giro } = await db.from('shopify_stores').select('costi_letti_at').eq('id', store.id).maybeSingle();
  const letto = giro?.costi_letti_at || ultimo?.aggiornato_at;
  if (letto && Date.now() - new Date(letto).getTime() < 24 * 3_600_000) return 0;
  const token = await getToken(db, store);
  const somme = new Map<string, { s: number; n: number }>();
  let after: string | null = null;
  do {
    if (Date.now() > deadline) return 0;     // niente a metà: si riprova al giro dopo
    const data = await gql(store, token, { after }, COSTI_QUERY);
    for (const v of data.productVariants.nodes) {
      const c = v.inventoryItem?.unitCost?.amount;
      const g = String(v.product?.title || '').split(' - ')[0].trim();
      if (c == null || !g) continue;
      const x = somme.get(g) || { s: 0, n: 0 }; x.s += Number(c); x.n++; somme.set(g, x);
    }
    after = data.productVariants.pageInfo.hasNextPage ? data.productVariants.pageInfo.endCursor : null;
  } while (after);
  const { data: manuali } = await db.from('shopify_costi_gruppi').select('gruppo').eq('store_id', store.id).eq('fonte', 'manuale');
  const fissi = new Set((manuali || []).map((m: { gruppo: string }) => m.gruppo));
  const righe = [...somme].filter(([g]) => !fissi.has(g)).map(([gruppo, x]) => ({
    store_id: store.id, gruppo, costo: Math.round((x.s / x.n) * 100) / 100, fonte: 'shopify', aggiornato_at: new Date().toISOString(), aggiornato_da: 'Shopify',
  }));
  if (righe.length) {
    const { error } = await db.from('shopify_costi_gruppi').upsert(righe, { onConflict: 'store_id,gruppo' });
    if (error) throw new Error(`Costi: ${error.message}`);
  }
  await db.from('shopify_stores').update({ costi_letti_at: new Date().toISOString() }).eq('id', store.id);
  return righe.length;
}

// ── Provenienza e sconti degli ordini (Brand → Report, sql/brand-report.sql) ──
// Shopify calcola da dove arriva il cliente qualche ora dopo l'ordine (ready): fino ad allora si riprova;
// dopo 3 giorni l'ordine si segna letto anche senza. Gli ordini degli ultimi 400 giorni, prima i più recenti.

const PROVENIENZA_QUERY = `
query Provenienza($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Order { id createdAt discountCodes app { name }
    customerJourneySummary { ready daysToConversion momentsCount { count }
      firstVisit { source sourceType landingPage utmParameters { source medium campaign content } }
      lastVisit { source sourceType landingPage utmParameters { source medium campaign content } } } } }
}`;

// Canale leggibile da una visita: «ADV Meta» (utm a pagamento da Facebook/Instagram), «Instagram», «Google»…
// deno-lint-ignore no-explicit-any
function canaleVisita(v: any): string | null {
  if (!v) return null;
  const s = String(v.source || '').toLowerCase(), t = String(v.sourceType || '').toLowerCase();
  const us = String(v.utmParameters?.source || '').toLowerCase(), um = String(v.utmParameters?.medium || '').toLowerCase();
  const pagato = /paid|cpc|ppc|cpm|ads?$/.test(um) || t === 'sem';
  if (/facebook|^fb$|instagram|^ig$|meta/.test(us) && pagato) return 'ADV Meta';
  if (/google|gclid/.test(us) && pagato) return 'ADV Google';
  if (/tiktok/.test(us + s) && pagato) return 'ADV TikTok';
  if (/klaviyo|mail|newsletter/.test(us + um + s)) return 'Email';
  if (/whatsapp/.test(us + s)) return 'WhatsApp';
  if (/instagram|^ig$/.test(s) || /instagram|^ig$/.test(us)) return 'Instagram';
  if (/facebook|^fb$/.test(s) || /facebook|^fb$/.test(us)) return 'Facebook';
  if (/tiktok/.test(s + us)) return 'TikTok';
  if (/google/.test(s) || t === 'seo') return 'Google';
  if (/bing|yahoo|duckduckgo|ecosia/.test(s)) return 'Altri motori di ricerca';
  if (s === 'direct' || s === 'diretto') return 'Diretto';
  return s ? 'Altri siti' : null;
}
// deno-lint-ignore no-explicit-any
const visita = (v: any) => v ? {
  fonte: v.source || null, tipo: v.sourceType || null,
  pagina: v.landingPage ? String(v.landingPage).replace(/^https?:\/\/[^/]+/, '').split('?')[0].slice(0, 200) : null,
  utm: v.utmParameters ? { source: v.utmParameters.source, medium: v.utmParameters.medium, campaign: v.utmParameters.campaign, content: v.utmParameters.content } : null,
} : null;

async function provenienzaStore(db: SupabaseClient, store: Store, deadline: number) {
  const token = await getToken(db, store);
  const dal = new Date(Date.now() - 400 * 86_400_000).toISOString();
  const fino = new Date(Date.now() - 2 * 3_600_000).toISOString();     // ordini di almeno 2 ore
  let fatti = 0, giri = 0;
  while (Date.now() < deadline && giri++ < 20) {
    const { data: ordini, error } = await db.from('shopify_orders').select('id, shopify_id, creato_at')
      .eq('store_id', store.id).eq('provenienza_letta', false).gte('creato_at', dal).lte('creato_at', fino)
      .order('creato_at', { ascending: false }).limit(50);
    if (error) throw new Error(`Ordini senza provenienza: ${error.message}`);
    if (!ordini?.length) break;
    const data = await gql(store, token, { ids: ordini.map(o => o.shopify_id) }, PROVENIENZA_QUERY);
    // deno-lint-ignore no-explicit-any
    const per = new Map((data.nodes || []).filter(Boolean).map((n: any) => [n.id, n]));
    let rimandati = 0;
    for (const o of ordini) {
      // deno-lint-ignore no-explicit-any
      const n: any = per.get(o.shopify_id);
      const j = n?.customerJourneySummary;
      const vecchio = Date.now() - new Date(o.creato_at).getTime() > 3 * 86_400_000;
      if (n && !j?.ready && !vecchio) { rimandati++; continue; }
      const provenienza = n ? {
        canale: canaleVisita(j?.firstVisit) || (n.app?.name && n.app.name !== 'Online Store' ? n.app.name : null),
        canale_ultimo: canaleVisita(j?.lastVisit) || canaleVisita(j?.firstVisit) || null,
        app: n.app?.name || null,
        giorni: j?.daysToConversion ?? null,
        visite: j?.momentsCount?.count ?? null,
        primo: visita(j?.firstVisit), ultimo: visita(j?.lastVisit),
      } : null;
      const { error: e } = await db.from('shopify_orders')
        .update({ provenienza, sconti: n?.discountCodes || [], provenienza_letta: true }).eq('id', o.id);
      if (e) throw new Error(`Salvataggio provenienza: ${e.message}`);
      fatti++;
    }
    // Tutti ancora da calcolare (ordini recenti): niente altri giri, si riprova più tardi
    if (rimandati === ordini.length) break;
  }
  return fatti;
}

// ── Catalogo del negozio (anche i prodotti mai venduti), una volta al giorno ──

const PRODOTTI_QUERY = `
query Prodotti($after: String) {
  products(first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id title handle productType status createdAt publishedAt totalInventory
      featuredMedia { preview { image { url } } } priceRangeV2 { minVariantPrice { amount } } }
  }
}`;

async function prodottiStore(db: SupabaseClient, store: Store, deadline: number) {
  const { data: giro } = await db.from('shopify_stores').select('prodotti_letti_at').eq('id', store.id).maybeSingle();
  if (giro?.prodotti_letti_at && Date.now() - new Date(giro.prodotti_letti_at).getTime() < 24 * 3_600_000) return 0;
  const token = await getToken(db, store);
  const inizio = new Date().toISOString();
  // deno-lint-ignore no-explicit-any
  const righe: any[] = [];
  let after: string | null = null;
  do {
    if (Date.now() > deadline) return 0;     // niente a metà: si riprova al giro dopo
    const data = await gql(store, token, { after }, PRODOTTI_QUERY);
    for (const p of data.products.nodes) {
      righe.push({
        store_id: store.id, shopify_id: p.id, titolo: p.title, gruppo: String(p.title || '').split(' - ')[0].trim() || null,
        tipo: p.productType || null, handle: p.handle, stato: p.status, creato_at: p.createdAt, pubblicato_at: p.publishedAt,
        immagine: p.featuredMedia?.preview?.image?.url || null,
        prezzo: p.priceRangeV2?.minVariantPrice?.amount != null ? Number(p.priceRangeV2.minVariantPrice.amount) : null,
        scorte: p.totalInventory ?? null, aggiornato_at: inizio,
      });
    }
    after = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null;
  } while (after);
  for (let i = 0; i < righe.length; i += 500) {
    const { error } = await db.from('shopify_prodotti').upsert(righe.slice(i, i + 500), { onConflict: 'store_id,shopify_id' });
    if (error) throw new Error(`Prodotti: ${error.message}`);
  }
  // Tolti da Shopify: via anche da qui
  await db.from('shopify_prodotti').delete().eq('store_id', store.id).lt('aggiornato_at', inizio);
  await db.from('shopify_stores').update({ prodotti_letti_at: inizio }).eq('id', store.id);
  return righe.length;
}

// ── Un negozio ──

type Vecchi = { aggiornati_da: string; creati_prima: string };

async function syncStore(db: SupabaseClient, store: Store, deadline: number, vecchi?: Vecchi) {
  const primoSync = !store.sync_da;
  const da = vecchi?.aggiornati_da || store.sync_da || new Date(Date.now() - FIRST_SYNC_DAYS * 86_400_000).toISOString();
  const filtro = vecchi ? `updated_at:>='${da}' created_at:<'${vecchi.creati_prima}'` : `updated_at:>='${da}'`;
  const token = await getToken(db, store);

  let after: string | null = null, cursore = da, letti = 0, nuovi = 0, finito = false;
  while (Date.now() < deadline) {
    const data = await gql(store, token, { first: PAGE, after, query: filtro });
    const page = data.orders;
    const rows = page.nodes.map((o: unknown) => toRow(store.id, o));

    if (rows.length) {
      // Quali sono nuovi (per gli eventi del cervello)
      const ids = rows.map((r: { shopify_id: string }) => r.shopify_id);
      const { data: esistenti } = await db.from('shopify_orders').select('shopify_id').eq('store_id', store.id).in('shopify_id', ids);
      const gia = new Set((esistenti || []).map((e: { shopify_id: string }) => e.shopify_id));

      const { error } = await db.from('shopify_orders').upsert(rows, { onConflict: 'store_id,shopify_id' });
      if (error) throw new Error(`Salvataggio ordini: ${error.message}`);

      const recenti = Date.now() - NEW_EVENT_HOURS * 3_600_000;
      const eventi = primoSync ? [] : rows
        .filter((r: { shopify_id: string; creato_at: string }) => !gia.has(r.shopify_id) && new Date(r.creato_at).getTime() > recenti)
        .map((r: { shopify_id: string; numero: string; cliente: string; totale: number; valuta: string }) => ({
          fonte: 'shopify', account: store.id, tipo: 'ordine_creato', id_esterno: r.shopify_id,
          payload: { negozio: store.nome, numero: r.numero, cliente: r.cliente, totale: r.totale, valuta: r.valuta },
        }));
      if (eventi.length) await db.from('eventi').upsert(eventi, { onConflict: 'fonte,account,id_esterno', ignoreDuplicates: true });

      letti += rows.length;
      nuovi += rows.filter((r: { shopify_id: string }) => !gia.has(r.shopify_id)).length;
      cursore = rows[rows.length - 1].aggiornato_at;
    }

    if (!page.pageInfo.hasNextPage) { finito = true; break; }
    after = page.pageInfo.endCursor;
  }

  // Il cursore avanza solo fin dove si è letto: se il tempo è finito, si riprende da lì
  if (!vecchi) await db.from('shopify_stores').update({
    sync_da: finito && !letti ? store.sync_da || da : cursore,
    ultimo_sync_at: new Date().toISOString(),
    ultimo_errore: null,
  }).eq('id', store.id);

  // Movimenti di vendita: col tempo che resta, prima gli ordini appena aggiornati
  let vendite: number | string = 0;
  try { vendite = await venditeStore(db, store, deadline); }
  catch (e) { vendite = `errore: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300); }

  let pagamenti: number | string = 0;
  try { pagamenti = await pagamentiStore(db, store, deadline); }
  catch (e) { pagamenti = `errore: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300); }

  let tipi: number | string = 0;
  try { tipi = await tipiStore(db, store, deadline); }
  catch (e) { tipi = `errore: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300); }

  let prezzi: number | string = 0;
  try { prezzi = await prezziStore(db, store, deadline); }
  catch (e) { prezzi = `errore: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300); }

  let costi: number | string = 0;
  try { costi = await costiStore(db, store, deadline); }
  catch (e) { costi = `errore: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300); }

  // Prima il catalogo (una volta al giorno, veloce), poi la provenienza che può prendersi il resto del tempo
  let prodotti: number | string = 0;
  try { prodotti = await prodottiStore(db, store, deadline); }
  catch (e) { prodotti = `errore: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300); }

  let provenienza: number | string = 0;
  try { provenienza = await provenienzaStore(db, store, deadline); }
  catch (e) { provenienza = `errore: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300); }

  return { negozio: store.nome, letti, nuovi, vendite, pagamenti, tipi, prezzi, costi, provenienza, prodotti, completo: finito };
}

// ── Ingresso ──

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Cron (chiave condivisa) oppure admin collegato
  const syncKey = Deno.env.get('SHOPIFY_SYNC_KEY');
  const fromCron = !!syncKey && req.headers.get('x-sync-key') === syncKey;
  if (!fromCron) {
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: caller } = await db.auth.getUser(jwt);
    if (!caller?.user) return fail('Accesso richiesto', 401);
    const { data: me } = await db.from('app_users').select('is_admin').eq('auth_id', caller.user.id).maybeSingle();
    if (!me?.is_admin) return fail('Solo gli admin possono sincronizzare', 403);
  }

  let body: { store?: string; vecchi?: Vecchi } = {};
  try { body = await req.json(); } catch { /* corpo vuoto */ }

  let q = db.from('shopify_stores').select('id, nome, dominio, client_id, sync_da').eq('attivo', true).order('nome');
  if (body.store) q = q.eq('id', body.store);
  const { data: stores, error } = await q;
  if (error) return fail(`Negozi non leggibili: ${error.message}`, 500);

  const deadline = Date.now() + TIME_BUDGET_MS;
  const risultati = [];
  for (const store of stores as Store[]) {
    // Il tempo rimasto si divide tra i negozi ancora da fare
    const quota = Date.now() + Math.max(5_000, (deadline - Date.now()) / Math.max(1, (stores as Store[]).length - risultati.length));
    try {
      risultati.push(await syncStore(db, store, quota, body.store && body.vecchi ? body.vecchi : undefined));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await db.from('shopify_stores').update({ ultimo_errore: msg.slice(0, 500), ultimo_sync_at: new Date().toISOString() }).eq('id', store.id);
      risultati.push({ negozio: store.nome, errore: msg });
    }
  }
  return reply({ success: true, risultati });
});
