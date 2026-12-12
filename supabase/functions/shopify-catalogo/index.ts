// T&C Factory — Brand → Report: pulizia del catalogo (richiesta utente 2026-12-12)
//
// Dalla lista «Fermi» del report: i prodotti scelti vanno in bozza su Shopify (spariscono dal negozio,
// restano nel pannello con foto, varianti e storico). Ogni passaggio finisce in catalogo_azioni
// (sql/brand-crescita.sql) e si può annullare: «ripristina» li rimette attivi.
//   body: { negozio, azione: 'bozza', prodotti: [shopify_id] }  ·  { negozio, azione: 'ripristina', azioni: [id] }
// Serve il permesso write_products sull'app del negozio. Solo admin. Va pubblicata con --no-verify-jwt.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { gqlNegozio, PermessoMancante } from '../_shared/shopify-gql.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const MAX = 100;
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

const AGGIORNA = `mutation($p: ProductUpdateInput!) { productUpdate(product: $p) { product { id status } userErrors { field message } } }`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: caller } = jwt ? await db.auth.getUser(jwt) : { data: null };
  if (!caller?.user) return fail('Non autorizzato', 401);
  const { data: me } = await db.from('app_users').select('nickname, is_admin').eq('auth_id', caller.user.id).maybeSingle();
  if (!me?.is_admin) return fail('Solo gli admin', 403);

  let body: Row;
  try { body = await req.json(); } catch { return fail('Richiesta non valida'); }
  const { data: store } = await db.from('shopify_stores').select('id, nome, dominio, client_id').eq('id', String(body.negozio || '')).maybeSingle();
  if (!store) return fail('Negozio non trovato');

  // Elenco dei passaggi da fare: [shopify_id, stato nuovo, id azione da annullare]
  let passi: { id: string; titolo: string; da: string; a: string; annulla?: number }[] = [];
  if (body.azione === 'bozza') {
    const ids = [...new Set((body.prodotti || []).map(String))].slice(0, MAX);
    if (!ids.length) return fail('Nessun prodotto scelto');
    const { data: prod } = await db.from('shopify_prodotti').select('shopify_id, titolo, stato').eq('store_id', store.id).in('shopify_id', ids);
    passi = (prod || []).filter(p => p.stato === 'ACTIVE').map(p => ({ id: p.shopify_id, titolo: p.titolo, da: 'ACTIVE', a: 'DRAFT' }));
  } else if (body.azione === 'ripristina') {
    const ids = (body.azioni || []).map(Number).filter(Boolean).slice(0, MAX);
    const { data: az } = await db.from('catalogo_azioni').select('*').eq('store_id', store.id).in('id', ids).is('annullata_at', null);
    passi = (az || []).map(a => ({ id: a.shopify_id, titolo: a.titolo, da: a.a, a: a.da, annulla: a.id }));
  } else return fail('Azione sconosciuta');
  if (!passi.length) return fail('Niente da cambiare: i prodotti non sono più nello stato di prima');

  const fatti: string[] = [], errori: string[] = [];
  for (const p of passi) {
    try {
      const d = await gqlNegozio(db, store, AGGIORNA, { p: { id: p.id, status: p.a } }, 'di modificare i prodotti (write_products)');
      const ue = d.productUpdate?.userErrors || [];
      if (ue.length) throw new Error(ue.map((e: Row) => e.message).join('; '));
      await db.from('shopify_prodotti').update({ stato: p.a }).eq('store_id', store.id).eq('shopify_id', p.id);
      if (p.annulla) await db.from('catalogo_azioni').update({ annullata_at: new Date().toISOString() }).eq('id', p.annulla);
      else await db.from('catalogo_azioni').insert({ store_id: store.id, shopify_id: p.id, titolo: p.titolo, da: p.da, a: p.a, chi: me.nickname });
      fatti.push(p.titolo);
    } catch (e) {
      if (e instanceof PermessoMancante) return fail(e.message, 403);
      errori.push(`${p.titolo}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return reply({ success: true, fatti: fatti.length, errori });
});
