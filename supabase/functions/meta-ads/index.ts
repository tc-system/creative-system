// T&C Factory — Brand → ADV: numeri delle pubblicità Meta (Facebook/Instagram) dei negozi (richiesta utente 2026-12-12)
//
// Ogni ora (cron di sql/brand-report.sql) e col tasto «Aggiorna» della scheda ADV:
//   1. account pubblicitari visibili al token (me/adaccounts) → meta_ads_account; il negozio si indovina dal
//      nome e lo può cambiare un admin (tc_meta_ads_negozio)
//   2. per ogni account con un negozio: campagne (stato, budget) → meta_ads_campagne
//   3. numeri per inserzione e giorno degli ultimi 3 giorni (Meta assesta gli acquisti nei giorni dopo;
//      la prima volta gli ultimi 35) → meta_ads_giorni
//   4. pubblico per giorno: età e sesso, regione, piattaforma e posizionamento → meta_ads_pubblico
// Acquisti e valore: quelli che Meta attribuisce alle inserzioni (omni_purchase, come Gestione inserzioni).
//
// Secret: META_ADS_TOKEN, token di un utente di sistema del Business Manager col permesso ads_read
// e gli account pubblicitari assegnati.
// Chi la può chiamare: il cron del database (x-sync-key) oppure un admin collegato.
// Va pubblicata con --no-verify-jwt: il controllo di chi chiama lo fa lei.

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const GRAPH = 'https://graph.facebook.com/v24.0';
const TZ = 'Europe/Rome';
const GIORNI = 3, PRIMA_VOLTA = 35;

const NEGOZI: [RegExp, string][] = [
  [/ciucciami/i, 'ciucciamilcalzino'],
  [/box.?factory|bfl/i, 'boxfactorylab'],
  [/bien.?jugado/i, 'bienjugado'],
  [/asteroidi/i, 'asteroidi'],
];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

const giornoRoma = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: TZ });
const piuGiorni = (g: string, n: number) => new Date(Date.parse(`${g}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Tutte le pagine di una richiesta Graph
async function graph(path: string, params: Record<string, string>, token: string): Promise<Row[]> {
  const out: Row[] = [];
  let url: string | null = `${GRAPH}/${path}?${new URLSearchParams({ ...params, access_token: token })}`;
  for (let i = 0; url && i < 50; i++) {
    const r = await fetch(url);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error?.message || `Meta ${r.status}`);
    out.push(...(j.data || []));
    url = j.paging?.next || null;
  }
  return out;
}

// Un'azione dall'elenco di Meta: la prima che c'è tra i tipi dati (omni_* = tutte le superfici, come Gestione inserzioni)
const azione = (lista: Row[] | undefined, tipi: string[]) => {
  for (const t of tipi) { const a = (lista || []).find(x => x.action_type === t); if (a) return Number(a.value) || 0; }
  return 0;
};
const ACQUISTI = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];
const CARRELLO = ['omni_add_to_cart', 'add_to_cart', 'offsite_conversion.fb_pixel_add_to_cart'];
const CHECKOUT = ['omni_initiated_checkout', 'initiated_checkout', 'offsite_conversion.fb_pixel_initiated_checkout'];

async function account(db: SupabaseClient, a: Row, token: string) {
  const oggi = giornoRoma(new Date());
  const { count } = await db.from('meta_ads_giorni').select('ad_id', { count: 'exact', head: true }).eq('account_id', a.id);
  const da = piuGiorni(oggi, -((count || 0) ? GIORNI - 1 : PRIMA_VOLTA - 1));
  const range = JSON.stringify({ since: da, until: oggi });

  // Campagne
  const camp = await graph(`${a.id}/campaigns`, { fields: 'id,name,effective_status,objective,daily_budget,created_time', limit: '200' }, token);
  if (camp.length) {
    const { error } = await db.from('meta_ads_campagne').upsert(camp.map(c => ({
      id: c.id, account_id: a.id, nome: c.name, stato: c.effective_status, obiettivo: c.objective,
      budget_giorno: c.daily_budget != null ? Number(c.daily_budget) / 100 : null, creata_at: c.created_time, aggiornato_at: new Date().toISOString(),
    })), { onConflict: 'id' });
    if (error) throw new Error(`Campagne: ${error.message}`);
  }

  // Numeri per inserzione e giorno
  const ins = await graph(`${a.id}/insights`, {
    level: 'ad', time_increment: '1', time_range: range, limit: '500',
    fields: 'ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,spend,impressions,reach,inline_link_clicks,actions,action_values',
  }, token);
  const righe = ins.map(r => ({
    account_id: a.id, giorno: r.date_start, ad_id: r.ad_id, ad_nome: r.ad_name, adset_id: r.adset_id, adset_nome: r.adset_name,
    campagna_id: r.campaign_id, campagna_nome: r.campaign_name, spesa: Number(r.spend) || 0, impressioni: Number(r.impressions) || 0,
    copertura: Number(r.reach) || 0, clic: Number(r.inline_link_clicks) || 0,
    carrello: azione(r.actions, CARRELLO), checkout: azione(r.actions, CHECKOUT), acquisti: azione(r.actions, ACQUISTI),
    valore: azione(r.action_values, ACQUISTI), aggiornato_at: new Date().toISOString(),
  }));
  // I giorni riletti si rifanno da capo (un'inserzione senza numeri non torna da Meta)
  await db.from('meta_ads_giorni').delete().eq('account_id', a.id).gte('giorno', da);
  for (let i = 0; i < righe.length; i += 500) {
    const { error } = await db.from('meta_ads_giorni').insert(righe.slice(i, i + 500));
    if (error) throw new Error(`Inserzioni: ${error.message}`);
  }

  // Pubblico
  const pubblico: Row[] = [];
  const spezza: [string, string, (r: Row) => string][] = [
    ['eta_sesso', 'age,gender', r => `${r.age}|${r.gender}`],
    ['regione', 'region', r => r.region],
    ['piattaforma', 'publisher_platform,platform_position', r => `${r.publisher_platform}|${r.platform_position}`],
  ];
  for (const [tipo, breakdowns, chiave] of spezza) {
    const rr = await graph(`${a.id}/insights`, {
      level: 'account', time_increment: '1', time_range: range, breakdowns, limit: '500',
      fields: 'spend,impressions,inline_link_clicks,actions,action_values',
    }, token);
    for (const r of rr) pubblico.push({
      account_id: a.id, giorno: r.date_start, tipo, chiave: chiave(r) || '?', spesa: Number(r.spend) || 0,
      impressioni: Number(r.impressions) || 0, clic: Number(r.inline_link_clicks) || 0,
      acquisti: azione(r.actions, ACQUISTI), valore: azione(r.action_values, ACQUISTI),
    });
  }
  await db.from('meta_ads_pubblico').delete().eq('account_id', a.id).gte('giorno', da);
  for (let i = 0; i < pubblico.length; i += 500) {
    const { error } = await db.from('meta_ads_pubblico').insert(pubblico.slice(i, i + 500));
    if (error) throw new Error(`Pubblico: ${error.message}`);
  }
  return { account: a.nome, da, campagne: camp.length, righe: righe.length, pubblico: pubblico.length };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });

  const syncKey = Deno.env.get('SHOPIFY_SYNC_KEY');
  const fromCron = !!syncKey && req.headers.get('x-sync-key') === syncKey;
  if (!fromCron) {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!jwt) return fail('Non autorizzato', 401);
    const { data: caller } = await db.auth.getUser(jwt);
    if (!caller?.user) return fail('Non autorizzato', 401);
    const { data: me } = await db.from('app_users').select('is_admin').eq('auth_id', caller.user.id).maybeSingle();
    if (!me?.is_admin) return fail('Solo gli admin', 403);
  }

  const token = Deno.env.get('META_ADS_TOKEN');
  if (!token) return fail('Manca il token META_ADS_TOKEN (utente di sistema Meta con ads_read)');

  // Account visibili al token
  let lista: Row[];
  try { lista = await graph('me/adaccounts', { fields: 'id,name,currency,account_status', limit: '100' }, token); }
  catch (e) { return fail(`Meta: ${e instanceof Error ? e.message : String(e)}`, 502); }
  const { data: gia } = await db.from('meta_ads_account').select('id, negozio');
  const noti = new Map((gia || []).map(a => [a.id, a]));
  if (lista.length) {
    const { error } = await db.from('meta_ads_account').upsert(lista.map(a => ({
      id: a.id, nome: a.name, valuta: a.currency, stato: a.account_status,
      negozio: noti.has(a.id) ? noti.get(a.id)!.negozio : (NEGOZI.find(([re]) => re.test(a.name))?.[1] || null),
    })), { onConflict: 'id' });
    if (error) return fail(error.message, 500);
  }

  const { data: conti } = await db.from('meta_ads_account').select('id, nome, negozio').not('negozio', 'is', null);
  const esiti: Row[] = [];
  for (const a of conti || []) {
    try {
      esiti.push(await account(db, a, token));
      await db.from('meta_ads_account').update({ ultimo_sync_at: new Date().toISOString(), ultimo_errore: null }).eq('id', a.id);
    } catch (e) {
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      esiti.push({ account: a.nome, errore: msg });
      await db.from('meta_ads_account').update({ ultimo_errore: msg }).eq('id', a.id);
    }
  }
  return reply({ success: true, account: lista.length, esiti });
});
