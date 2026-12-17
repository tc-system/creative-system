// T&C Factory — Flash Sale: i calzini già stampati del foglio «Tutti i calzini» in vendita su Shopify,
// con le scorte uguali nei due sensi (sql/flash-sale.sql, richiesta utente 2026-12-17).
//
// I prodotti si creano nuovi, MAI col «Duplica» di Shopify: così non portano con sé Customily.
// Titolo «Flash Sale - Calzini …»: non comincia con «Calzini», quindi non scala i calzini neutri
// (_tc_articolo_shopify) e non rientra nel foglio come calzino nuovo; mattino.py lo riconosce e non lo stampa.
// Gli sconti validi su tutto il negozio passano alla categoria «Tutto tranne Flash Sale» (Shopify non sa escludere
// un prodotto da uno sconto); si ricontrolla ogni 5 minuti, così vale anche per i codici nuovi.
//
// La chiama il cron ogni minuto con x-sync-key. Permessi dell'app: write_products, write_inventory, read_locations,
// write_publications, write_discounts. Va pubblicata con --no-verify-jwt.

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { gqlNegozio } from '../_shared/shopify-gql.ts';
import type { Store } from '../_shared/shopify.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const TEMPO_MS = 100_000;
const TIPO = 'Flash Sale';
const PREFISSO = 'Flash Sale - ';
const TAGLIE = ['XS', 'S', 'M', 'L', 'XL'];
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const messaggio = (e: unknown) => e instanceof Error ? e.message : String(e);

function controlla(p: Row | null | undefined, cosa: string) {
  if (!p) throw new Error(`${cosa}: nessuna risposta da Shopify`);
  if (p.userErrors?.length) throw new Error(`${cosa}: ${p.userErrors.map((e: Row) => e.message).join('; ')}`);
  return p;
}
// supabase-js non lancia errori: qui un salvataggio saltato farebbe contare due volte i pezzi
async function ok<T>(q: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data;
}

// ── Categorie ──

type Gql = (q: string, v?: Row) => Promise<Row>;

async function categoria(gql: Gql, handle: string, input: Row): Promise<string> {
  const c = (await gql('query($h: String!) { collectionByIdentifier(identifier: { handle: $h }) { id } }', { h: handle })).collectionByIdentifier;
  if (c) return c.id;
  const d = await gql('mutation($c: CollectionCreateInput!) { collectionCreate(collection: $c) { collection { id } userErrors { field message } } }',
    { c: { handle, ...input } });
  return controlla(d.collectionCreate, `Categoria ${handle}`).collection.id;
}

const regole = (title: string, conditions: Row[]) => [{ source: { title, inclusion: { matchType: 'ALL', conditions } } }];

// ── Sconti ──

async function sconti(db: SupabaseClient, store: Store, gql: Gql) {
  const tutto = await categoria(gql, 'tutto-tranne-flash-sale', {
    title: 'Tutto tranne Flash Sale (per gli sconti)',
    sources: regole('Tutto tranne Flash Sale', [
      { productType: { relation: 'NOT_EQUALS', values: [TIPO], matchType: 'ALL' } },
      { productTitle: { relation: 'DOES_NOT_CONTAIN', values: ['Gift Card', 'GiftCard'], matchType: 'ALL' } },
    ]),
  });
  const n = (await gql('query($id: ID!) { collection(id: $id) { productsCount { count } } }', { id: tutto })).collection.productsCount.count;
  if (n < 400) throw new Error(`La categoria per gli sconti ha solo ${n} prodotti: codici non toccati`);
  let after: string | null = null, cambiati = 0;
  do {
    const d: Row = await gql(`query($a: String) { discountNodes(first: 50, after: $a, query: "status:active OR status:scheduled") { pageInfo { hasNextPage endCursor }
      nodes { id discount { __typename ... on DiscountCodeBasic { title discountClasses combinesWith { orderDiscounts productDiscounts shippingDiscounts }
        customerGets { items { __typename } } } ... on DiscountAutomaticBasic { title discountClasses combinesWith { orderDiscounts productDiscounts shippingDiscounts }
        customerGets { items { __typename } } } } } } }`, { a: after });
    for (const x of d.discountNodes.nodes) {
      const s = x.discount;
      if (s.customerGets?.items?.__typename !== 'AllDiscountItems') continue;
      await ok(db.from('flash_sale_sconti').upsert({ discount_id: x.id, store_id: store.id, titolo: s.title, prima: s }, { onConflict: 'discount_id', ignoreDuplicates: true }));
      const auto = s.__typename === 'DiscountAutomaticBasic';
      const nome = auto ? 'discountAutomaticBasicUpdate' : 'discountCodeBasicUpdate', arg = auto ? 'automaticBasicDiscount' : 'basicCodeDiscount';
      const r = await gql(`mutation($id: ID!, $d: ${auto ? 'DiscountAutomaticBasicInput' : 'DiscountCodeBasicInput'}!) {
        ${nome}(id: $id, ${arg}: $d) { userErrors { field message } } }`, { id: x.id, d: { customerGets: { items: { collections: { add: [tutto] } } } } });
      controlla(r[nome], `Sconto ${s.title}`);
      cambiati++;
    }
    after = d.discountNodes.pageInfo.hasNextPage ? d.discountNodes.pageInfo.endCursor : null;
  } while (after);
  await ok(db.from('flash_sale_negozi').update({ sconti_at: new Date().toISOString() }).eq('store_id', store.id));
  return cambiati;
}

// ── Scorte nei due sensi ──

const SCORTE = `query($ids: [ID!]!, $l: ID!) { nodes(ids: $ids) { ... on InventoryItem { id
  inventoryLevel(locationId: $l) { quantities(names: ["available"]) { quantity } } } } }`;
const METTI = `mutation($i: InventorySetQuantitiesInput!, $k: String!) { inventorySetQuantities(input: $i) @idempotent(key: $k) {
  userErrors { code message } } }`;

async function scorte(db: SupabaseClient, store: Store, gql: Gql, sede: string, scadenza: number, errori: string[]) {
  const varianti = await ok(db.from('flash_sale_varianti').select('*').eq('store_id', store.id).order('handle').range(0, 999)) as Row[];
  const altre = await ok(db.from('flash_sale_varianti').select('*').eq('store_id', store.id).order('handle').range(1000, 3999)) as Row[];
  const tutte = [...varianti, ...altre];
  const dove = (v: Row) => db.from('flash_sale_varianti').update(v);
  let venduti = 0, portati = 0;
  const foglio = await ok(db.from('fogli_quantita').select('quantita').eq('negozio', store.id).eq('attivo', true).order('creato_at').limit(1).maybeSingle()) as Row | null;
  if (!foglio) throw new Error('Foglio dei calzini non trovato o spento');

  // Scrive su Shopify solo se là c'è ancora la quantità letta; la stessa chiave non vale mai due volte
  const scrivi = async (v: Row, invio: Row) => {
    const p = (await gql(METTI, { k: invio.chiave, i: { name: 'available', reason: 'correction', quantities: [
      { inventoryItemId: v.inventory_item_id, locationId: sede, quantity: invio.a, changeFromQuantity: invio.da }] } })).inventorySetQuantities;
    const e = p?.userErrors?.[0];
    if (e && !['CHANGE_FROM_QUANTITY_STALE', 'COMPARE_QUANTITY_STALE', 'IDEMPOTENCY_PREVIOUS_ATTEMPT_FAILED'].includes(e.code)) throw new Error(`${v.handle} ${v.taglia}: ${e.message}`);
    await ok(dove(e ? { invio: null } : { invio: null, base: invio.a }).eq('inventory_item_id', v.inventory_item_id));
    if (!e) { v.base = invio.a; portati++; }
  };

  for (const v of tutte) if (v.invio) await scrivi(v, v.invio);
  for (let i = 0; i < tutte.length; i += 100) {
    const gruppo = tutte.slice(i, i + 100);
    const d = await gql(SCORTE, { ids: gruppo.map(v => v.inventory_item_id), l: sede });
    const per = new Map((d.nodes || []).filter(Boolean).map((x: Row) => [x.id, x.inventoryLevel?.quantities?.[0]?.quantity]));
    for (const v of gruppo) {
      const letto = per.get(v.inventory_item_id) as number | undefined;
      if (letto == null) { errori.push(`${v.handle} ${v.taglia}: non è più su Shopify`); continue; }
      if (letto === v.base && letto === (Number(foglio.quantita?.[v.handle]?.[v.taglia]) || 0)) continue;   // niente di nuovo
      const q = await ok(db.rpc('_tc_flash_letto', { p_store: store.id, p_handle: v.handle, p_taglia: v.taglia, p_letto: letto })) as number | null;
      if (letto !== v.base) venduti += v.base - letto;
      if (q == null || q === letto) continue;
      if (Date.now() > scadenza) return { venduti, portati };
      const invio = { chiave: crypto.randomUUID(), da: letto, a: q };
      await ok(dove({ invio }).eq('inventory_item_id', v.inventory_item_id));
      try { await scrivi(v, invio); } catch (e) { errori.push(messaggio(e)); }
    }
  }
  return { venduti, portati };
}

// ── Prodotto nuovo ──

const ORIGINALE = `query($h: String!) { productByIdentifier(identifier: { handle: $h }) { id title descriptionHtml vendor status
  category { id } options { name values } media(first: 20) { nodes { id mediaContentType } }
  sizechart: metafield(namespace: "boutiq", key: "sizechart") { type value }
  resourcePublicationsV2(first: 30) { nodes { isPublished publication { id } } } } }`;

async function crea(db: SupabaseClient, store: Store, gql: Gql, sede: string, prezzo: number, vetrina: string, h: string, q: Row) {
  const o = (await gql(ORIGINALE, { h })).productByIdentifier;
  if (!o) throw new Error(`${h}: il calzino originale non è più su Shopify`);
  if (o.options.length !== 1) throw new Error(`${h}: ha più opzioni oltre alla taglia, va fatto a mano`);
  const nome = o.title.replace(/^\s*calzin[io]\s*-\s*/i, '').trim(), opzione = o.options[0].name;
  const quantita = Object.fromEntries(TAGLIE.map(t => [t, Number(q[t]) || 0]));
  // Per handle: se un giro si è interrotto a metà si riprende lo stesso prodotto, senza doppioni. In bozza finché non è completo
  const d = await gql(`mutation($i: ProductSetInput!, $w: ProductSetIdentifiers) { productSet(identifier: $w, synchronous: true, input: $i) {
    product { id variants(first: 10) { nodes { title inventoryPolicy price inventoryItem { id tracked } } } } userErrors { field message } } }`, {
    w: { handle: `flash-sale-${h}` },
    i: {
      handle: `flash-sale-${h}`, title: `${PREFISSO}Calzini ${nome}`, descriptionHtml: o.descriptionHtml, vendor: o.vendor, productType: TIPO,
      status: 'DRAFT', tags: ['flash-sale'], ...(o.category ? { category: o.category.id } : {}),
      ...(o.sizechart ? { metafields: [{ namespace: 'boutiq', key: 'sizechart', type: o.sizechart.type, value: o.sizechart.value }] } : {}),
      files: o.media.nodes.filter((m: Row) => m.mediaContentType === 'IMAGE').map((m: Row) => ({ id: m.id })),
      productOptions: [{ name: opzione, values: TAGLIE.map(name => ({ name })) }],
      variants: TAGLIE.map(t => ({
        optionValues: [{ optionName: opzione, name: t }], price: prezzo.toFixed(2), compareAtPrice: null, inventoryPolicy: 'DENY',
        inventoryItem: { tracked: true, requiresShipping: true }, inventoryQuantities: [{ locationId: sede, name: 'available', quantity: quantita[t] }],
      })),
    },
  });
  const p = controlla(d.productSet, h).product;
  if (p.variants.nodes.length !== TAGLIE.length || p.variants.nodes.some((v: Row) => v.inventoryPolicy !== 'DENY' || !v.inventoryItem.tracked || Number(v.price) !== prezzo))
    throw new Error(`${h}: varianti non come previsto, resta in bozza`);
  await ok(db.from('flash_sale_prodotti').upsert({ store_id: store.id, handle: h, product_id: p.id, pronto: false }, { onConflict: 'store_id,handle' }));
  await ok(db.from('flash_sale_varianti').upsert(p.variants.nodes.map((v: Row) => ({
    store_id: store.id, handle: h, taglia: v.title, inventory_item_id: v.inventoryItem.id, base: quantita[v.title], invio: null,
  })), { onConflict: 'store_id,handle,taglia' }));
  // Sugli stessi canali dell'originale, insieme alla categoria
  const canali = o.resourcePublicationsV2.nodes.filter((x: Row) => x.isPublished).map((x: Row) => ({ publicationId: x.publication.id }));
  if (!canali.length) throw new Error(`${h}: l'originale non è pubblicato su nessun canale`);
  for (const id of [p.id, vetrina]) controlla((await gql(`mutation($id: ID!, $c: [PublicationInput!]!) { publishablePublish(id: $id, input: $c) { userErrors { field message } } }`,
    { id, c: canali })).publishablePublish, `${h}: pubblicazione`);
  await stato(gql, p.id, 'ACTIVE');
  await ok(db.from('flash_sale_prodotti').update({ pronto: true, nascosto: false }).eq('store_id', store.id).eq('handle', h));
}

async function stato(gql: Gql, id: string, status: string) {
  controlla((await gql('mutation($p: ProductUpdateInput!) { productUpdate(product: $p) { userErrors { field message } } }', { p: { id, status } })).productUpdate, 'Stato del prodotto');
}

// ── Un giro ──

async function giro(db: SupabaseClient, store: Store, n: Row, max: number) {
  const gql: Gql = async (q, v = {}) => {
    for (let t = 0; ; t++) {
      try { return await gqlNegozio(db, store, q, v, 'su giacenze, sedi e pubblicazione'); }
      catch (e) { if (t >= 3 || !/throttled/i.test(messaggio(e))) throw e; await new Promise(r => setTimeout(r, 2000 * (t + 1))); }
    }
  };
  const scadenza = Date.now() + TEMPO_MS, errori: string[] = [];
  const sedi = (await gql('{ locations(first: 10) { nodes { id isActive fulfillsOnlineOrders } } }')).locations.nodes.filter((s: Row) => s.isActive && s.fulfillsOnlineOrders);
  if (sedi.length !== 1) throw new Error(`Sedi che spediscono gli ordini online: ${sedi.length}, ne serve una sola`);
  const sede = sedi[0].id;

  const s = await scorte(db, store, gql, sede, scadenza, errori);
  let codici = 0;
  if (!n.sconti_at || Date.now() - new Date(n.sconti_at).getTime() > 5 * 60_000) codici = await sconti(db, store, gql);

  // Dopo le scorte: il foglio ha già i venduti
  const foglio = await ok(db.from('fogli_quantita').select('quantita').eq('negozio', store.id).eq('attivo', true).order('creato_at').limit(1).maybeSingle()) as Row | null;
  const prodotti = await ok(db.from('flash_sale_prodotti').select('*').eq('store_id', store.id)) as Row[];
  const per = new Map(prodotti.map(p => [p.handle, p]));
  const pezzi = (h: string) => TAGLIE.reduce((a, t) => a + (Number(foglio?.quantita?.[h]?.[t]) || 0), 0);

  for (const p of prodotti.filter(p => p.pronto && (pezzi(p.handle) === 0) !== p.nascosto)) {
    const nascosto = !p.nascosto;      // finito: in bozza; tornato: di nuovo in vendita
    try {
      await stato(gql, p.product_id, nascosto ? 'DRAFT' : 'ACTIVE');
      await ok(db.from('flash_sale_prodotti').update({ nascosto }).eq('store_id', store.id).eq('handle', p.handle));
    } catch (e) { errori.push(`${p.handle}: ${messaggio(e)}`); }
  }

  const nuovi = Object.keys(foglio?.quantita || {}).filter(h => pezzi(h) > 0 && !per.get(h)?.pronto);
  let creati = 0;
  if (nuovi.length) {
    const vetrina = await categoria(gql, 'flash-sale', { title: 'Flash Sale', sortOrder: 'BEST_SELLING',
      sources: regole('Flash Sale', [{ productType: { relation: 'EQUALS', values: [TIPO], matchType: 'ANY' } }]) });
    for (const h of nuovi) {
      if (Date.now() > scadenza || creati >= max) break;
      try { await crea(db, store, gql, sede, Number(n.prezzo), vetrina, h, foglio!.quantita[h]); creati++; }
      catch (e) { errori.push(messaggio(e)); }
    }
  }
  return { ...s, codici, creati, da_creare: nuovi.length - creati, errori };
}

Deno.serve(async (req) => {
  const chiave = Deno.env.get('SHOPIFY_SYNC_KEY');
  if (!chiave || req.headers.get('x-sync-key') !== chiave) return reply({ success: false, error: 'Non autorizzato' }, 401);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const body: Row = await req.json().catch(() => ({}));
  const max = Number(body.max) || 1000;      // per le prove: quanti prodotti creare al massimo
  const { data: negozi } = await db.from('flash_sale_negozi').select('*').eq('attivo', true);
  const esiti: Row[] = [];
  for (const n of negozi || []) {
    const { data: turno } = await db.rpc('_tc_flash_turno', { p_store: n.store_id });
    if (!turno) { esiti.push({ negozio: n.store_id, saltato: true }); continue; }
    let errore: string | null = null;
    try {
      const { data: store } = await db.from('shopify_stores').select('id, nome, dominio, client_id').eq('id', n.store_id).single();
      const r = await giro(db, store as Store, n, max);
      errore = r.errori.join(' | ') || null;
      esiti.push({ negozio: n.store_id, ...r });
    } catch (e) { errore = messaggio(e); esiti.push({ negozio: n.store_id, errore }); }
    await db.rpc('_tc_flash_fine', { p_store: n.store_id, p_errore: errore });
  }
  return reply({ success: true, esiti });
});
