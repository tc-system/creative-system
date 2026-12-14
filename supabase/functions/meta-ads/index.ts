// T&C Factory — Brand → ADV: numeri delle pubblicità Meta (Facebook/Instagram) dei negozi (richiesta utente 2026-12-12)
//
// Ogni ora (cron di sql/brand-report.sql) e col tasto «Aggiorna» della scheda ADV:
//   1. account pubblicitari visibili al token (me/adaccounts) → meta_ads_account; il negozio si indovina dal
//      nome e lo può cambiare un admin (tc_meta_ads_negozio)
//   2. per ogni account con un negozio: campagne (stato, budget) → meta_ads_campagne
//   3. numeri per inserzione e giorno degli ultimi 3 giorni (Meta assesta gli acquisti nei giorni dopo;
//      la prima volta gli ultimi 35) → meta_ads_giorni
//   4. pubblico per giorno: età e sesso, regione, piattaforma e posizionamento → meta_ads_pubblico
//   5. allarmi (sql/brand-crescita.sql): campagna attiva che negli ultimi 3 giorni interi ha speso almeno 15 €
//      con ROAS sotto 1, o che rende 4 volte la spesa con almeno 3 acquisti → task «Controllare ADV» del negozio
//      (uno per campagna a settimana; si aggiorna coi numeri nuovi, si chiude da solo se la campagna si spegne)
// Acquisti e valore: quelli che Meta attribuisce alle inserzioni (omni_purchase, come Gestione inserzioni).
//
// Secret: META_ADS_TOKEN, token di un utente di sistema del Business Manager col permesso ads_read
// e gli account pubblicitari assegnati.
// Chi la può chiamare: il cron del database (x-sync-key) oppure un admin collegato.
//
// ROAS di oggi in tempo reale (richiesta utente 2026-12-14): body { oggi: '<negozio>' } legge al momento da Meta
// spesa, acquisti e valore di oggi per campagna e ora per ora, senza salvare niente, e li mette accanto agli
// ordini Shopify di oggi (sincronizzati ogni 5 minuti). La può chiamare chi ha la gestione economica.
// Va pubblicata con --no-verify-jwt: il controllo di chi chiama lo fa lei.

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const GRAPH = 'https://graph.facebook.com/v24.0';
const TZ = 'Europe/Rome';
const GIORNI = 3, PRIMA_VOLTA = 35;

const NEGOZI: [RegExp, string][] = [
  [/ciucciami/i, 'ciucciamilcalzino'],
  [/box.?factory|bfl|^box\d*$/i, 'boxfactorylab'],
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
    let r = await fetch(url);
    let j = await r.json().catch(() => ({}));
    // Meta a volte risponde «Service temporarily unavailable» (errore passeggero): un secondo tentativo
    if ((j.error?.is_transient || j.error?.code === 2 || r.status >= 500) && !(j.data)) {
      await new Promise(res => setTimeout(res, 1500));
      r = await fetch(url); j = await r.json().catch(() => ({}));
    }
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

// Oggi, al momento: Meta (campagne e ore) + ordini Shopify del giorno
async function oggi(db: SupabaseClient, negozio: string, token: string) {
  const g = giornoRoma(new Date());
  const { data: conti } = await db.from('meta_ads_account').select('id, nome').eq('negozio', negozio);
  const campagne = new Map<string, Row>();
  const ore = new Map<number, Row>();
  const errori: string[] = [];
  for (const a of conti || []) {
    try {
      const rr = await graph(`${a.id}/insights`, {
        // per inserzione (a livello di campagna Meta a volte risponde «Service temporarily unavailable»)
        level: 'ad', time_range: JSON.stringify({ since: g, until: g }), limit: '500',
        fields: 'campaign_id,campaign_name,spend,impressions,inline_link_clicks,actions,action_values',
      }, token);
      for (const r of rr) {
        const c = campagne.get(r.campaign_id) || { id: r.campaign_id, nome: r.campaign_name, spesa: 0, impressioni: 0, clic: 0, acquisti: 0, valore: 0 };
        c.spesa += Number(r.spend) || 0; c.impressioni += Number(r.impressions) || 0; c.clic += Number(r.inline_link_clicks) || 0;
        c.acquisti += azione(r.actions, ACQUISTI); c.valore += azione(r.action_values, ACQUISTI);
        campagne.set(r.campaign_id, c);
      }
    } catch (e) { errori.push(`${a.nome}: ${e instanceof Error ? e.message : String(e)}`); continue; }
    try {
      const hh = await graph(`${a.id}/insights`, {
        level: 'account', time_range: JSON.stringify({ since: g, until: g }), breakdowns: 'hourly_stats_aggregated_by_advertiser_time_zone', limit: '50',
        fields: 'spend,actions,action_values',
      }, token);
      for (const r of hh) {
        const ora = parseInt(String(r.hourly_stats_aggregated_by_advertiser_time_zone || '').slice(0, 2), 10);
        if (Number.isNaN(ora)) continue;
        const o = ore.get(ora) || { ora, spesa: 0, acquisti: 0, valore: 0 };
        o.spesa += Number(r.spend) || 0; o.acquisti += azione(r.actions, ACQUISTI); o.valore += azione(r.action_values, ACQUISTI);
        ore.set(ora, o);
      }
    } catch { /* le ore sono un di più */ }
  }
  const lista = [...campagne.values()].filter(c => c.spesa > 0 || c.acquisti > 0).sort((a, b) => b.spesa - a.spesa);
  const tot = lista.reduce((t, c) => ({ spesa: t.spesa + c.spesa, impressioni: t.impressioni + c.impressioni, clic: t.clic + c.clic, acquisti: t.acquisti + c.acquisti, valore: t.valore + c.valore }),
    { spesa: 0, impressioni: 0, clic: 0, acquisti: 0, valore: 0 });

  // Ordini Shopify di oggi (giorno di Roma); quelli col link di una campagna Meta (utm_campaign = ID) a parte
  const { data: ordini } = await db.from('shopify_orders').select('creato_at, totale, provenienza')
    .eq('store_id', negozio).is('annullato_at', null).gte('creato_at', new Date(Date.now() - 30 * 3_600_000).toISOString());
  const shop = { ordini: 0, incasso: 0, ordini_adv: 0, incasso_adv: 0, ore: Array(24).fill(0) as number[] };
  for (const o of ordini || []) {
    const d = new Date(o.creato_at);
    if (giornoRoma(d) !== g) continue;
    const tot = Number(o.totale) || 0;
    shop.ordini++; shop.incasso += tot;
    const ora = Number(d.toLocaleString('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }));
    if (ora >= 0 && ora < 24) shop.ore[ora] += tot;
    const camp = o.provenienza?.ultimo?.utm?.campaign || o.provenienza?.primo?.utm?.campaign;
    if (camp && /^\d{6,}$/.test(String(camp))) {
      shop.ordini_adv++; shop.incasso_adv += tot;
      const c = campagne.get(String(camp));
      if (c) { c.ordini_shopify = (c.ordini_shopify || 0) + 1; c.incasso_shopify = (c.incasso_shopify || 0) + tot; }
    }
  }
  const { data: stati } = lista.length
    ? await db.from('meta_ads_campagne').select('id, stato, budget_giorno').in('id', lista.map(c => c.id)) : { data: [] };
  const statoDi = new Map((stati || []).map(s => [s.id, s]));
  for (const c of lista) { c.stato = statoDi.get(c.id)?.stato || null; c.budget_giorno = statoDi.get(c.id)?.budget_giorno ?? null; }

  return {
    success: true, giorno: g, letto_at: new Date().toISOString(), account: (conti || []).length, errori,
    totale: tot, campagne: lista, ore: [...ore.values()].sort((a, b) => a.ora - b.ora), shopify: shop,
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });

  const body: Row = await req.json().catch(() => ({}));
  const negozioOggi = typeof body.oggi === 'string' && body.oggi ? body.oggi : null;
  const syncKey = Deno.env.get('SHOPIFY_SYNC_KEY');
  const fromCron = !!syncKey && req.headers.get('x-sync-key') === syncKey;
  if (!fromCron) {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!jwt) return fail('Non autorizzato', 401);
    const { data: caller } = await db.auth.getUser(jwt);
    if (!caller?.user) return fail('Non autorizzato', 401);
    if (negozioOggi) {
      // Basta la gestione economica (la stessa della scheda ADV)
      const utente = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: ok } = await utente.rpc('app_can_view_economics');
      if (!ok) return fail('Serve la gestione economica', 403);
    } else {
      const { data: me } = await db.from('app_users').select('is_admin').eq('auth_id', caller.user.id).maybeSingle();
      if (!me?.is_admin) return fail('Solo gli admin', 403);
    }
  }

  const token = Deno.env.get('META_ADS_TOKEN');
  if (!token) return fail('Manca il token META_ADS_TOKEN (utente di sistema Meta con ads_read)');
  if (negozioOggi) {
    try { return reply(await oggi(db, negozioOggi, token)); }
    catch (e) { return fail(`Meta: ${e instanceof Error ? e.message : String(e)}`, 502); }
  }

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
  let allarmi: Row = {};
  try { allarmi = await controllaAllarmi(db); } catch (e) { allarmi = { errore: e instanceof Error ? e.message : String(e) }; }
  return reply({ success: true, account: lista.length, esiti, allarmi });
});

// ── Allarmi ADV ──
const SPRECO_SPESA = 15, VINCE_SPESA = 10, VINCE_ROAS = 4, VINCE_ACQUISTI = 3;
const euro = (n: number) => `${n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
function settimanaIso(g: string) {
  const d = new Date(`${g}T12:00:00Z`);
  const gs = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - gs + 3);
  const primo = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const n = 1 + Math.round(((d.getTime() - primo.getTime()) / 86400000 - 3 + ((primo.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(n).padStart(2, '0')}`;
}

async function controllaAllarmi(db: SupabaseClient) {
  const oggi = giornoRoma(new Date());
  const dal = giornoRoma(new Date(Date.now() - 3 * 86400000)), al = giornoRoma(new Date(Date.now() - 86400000));
  const { data: tipo } = await db.from('task_tipi').select('id').eq('nome', 'Controllare ADV').maybeSingle();
  if (!tipo) return { errore: 'Manca il tipo «Controllare ADV»: esegui sql/brand-crescita.sql' };
  const { data: conti } = await db.from('meta_ads_account').select('id, negozio').not('negozio', 'is', null);
  const negozioDi = new Map((conti || []).map(a => [a.id, a.negozio]));
  const { data: campagne } = await db.from('meta_ads_campagne').select('id, account_id, nome, stato, budget_giorno').in('account_id', [...negozioDi.keys()]);
  const { data: righe } = await db.from('meta_ads_giorni').select('campagna_id, ad_nome, spesa, acquisti, valore')
    .in('account_id', [...negozioDi.keys()]).gte('giorno', dal).lte('giorno', al).limit(20000);
  const tot = new Map<string, Row>();
  for (const r of righe || []) {
    const t = tot.get(r.campagna_id) || { spesa: 0, acquisti: 0, valore: 0, ads: new Map<string, Row>() };
    t.spesa += +r.spesa || 0; t.acquisti += +r.acquisti || 0; t.valore += +r.valore || 0;
    const a = t.ads.get(r.ad_nome) || { spesa: 0, acquisti: 0, valore: 0 };
    a.spesa += +r.spesa || 0; a.acquisti += +r.acquisti || 0; a.valore += +r.valore || 0;
    t.ads.set(r.ad_nome, a);
    tot.set(r.campagna_id, t);
  }
  const settimana = settimanaIso(oggi);
  const fatti: string[] = [];
  for (const c of campagne || []) {
    const t = tot.get(c.id);
    const negozio = negozioDi.get(c.account_id);
    if (!t || !negozio || c.stato !== 'ACTIVE') continue;
    const roas = t.spesa ? t.valore / t.spesa : 0;
    let tipoAllarme: 'spreco' | 'vince' | null = null;
    if (t.spesa >= SPRECO_SPESA && roas < 1) tipoAllarme = 'spreco';
    else if (t.spesa >= VINCE_SPESA && t.acquisti >= VINCE_ACQUISTI && roas >= VINCE_ROAS) tipoAllarme = 'vince';
    if (!tipoAllarme) continue;
    const ads = [...t.ads.entries()].map(([nome, a]) => ({ nome, ...a, roas: a.spesa ? a.valore / a.spesa : 0 })).filter(a => a.spesa >= 1);
    const numeri = `Ultimi 3 giorni (${dal} → ${al}): ${euro(t.spesa)} spesi, ${t.acquisti} acquisti, ${euro(t.valore)} di vendite, ROAS ${roas.toFixed(2)}`
      + (c.budget_giorno ? ` · budget ${euro(+c.budget_giorno)} al giorno` : '');
    let titolo: string, descrizione: string;
    if (tipoAllarme === 'spreco') {
      const peggiori = ads.sort((a, b) => (a.roas - b.roas) || (b.spesa - a.spesa)).slice(0, 3);
      titolo = `ADV: «${c.nome}» spende senza vendere`;
      descrizione = `${numeri}.\nSotto 1 di ROAS ogni euro speso ne riporta meno di uno.\n`
        + (peggiori.length ? `Inserzioni che rendono meno:\n${peggiori.map(a => `· ${a.nome}: ${euro(a.spesa)} spesi, ${a.acquisti} acquisti, ROAS ${a.roas.toFixed(2)}`).join('\n')}\n` : '')
        + 'Cosa fare: spegni le inserzioni peggiori o abbassa il budget; se la campagna è nuova (meno di una settimana) aspetta ancora un paio di giorni.';
    } else {
      const migliori = ads.sort((a, b) => (b.roas - a.roas) || (b.acquisti - a.acquisti)).slice(0, 3);
      titolo = `ADV: «${c.nome}» rende ${roas.toFixed(1)} volte la spesa, alza il budget`;
      descrizione = `${numeri}.\n`
        + (migliori.length ? `Inserzioni migliori:\n${migliori.map(a => `· ${a.nome}: ${euro(a.spesa)} spesi, ${a.acquisti} acquisti, ROAS ${a.roas.toFixed(2)}`).join('\n')}\n` : '')
        + 'Cosa fare: alza il budget del 20-30% (non di più in una volta, Meta riparte con l\'apprendimento) e ricontrolla tra 3 giorni.';
    }
    const chiave = `adv:${tipoAllarme}:${c.id}:${settimana}`;
    const analisi = { adv: { campagna: c.id, tipo: tipoAllarme, spesa: t.spesa, acquisti: t.acquisti, valore: t.valore, roas, dal, al } };
    const { data: aperto } = await db.from('tasks').select('id, stato').eq('fonte_rif->>evento_id', chiave).maybeSingle();
    if (aperto) {
      if (!['completato', 'non_completato'].includes(aperto.stato)) await db.from('tasks').update({ titolo, descrizione, analisi }).eq('id', aperto.id);
      continue;
    }
    const { error } = await db.from('tasks').insert({
      tipo_id: tipo.id, titolo, descrizione, analisi, macroarea: negozio, fonte: 'adv',
      fonte_rif: { evento_id: chiave, campagna: c.id, account: c.account_id }, creato_da: 'cervello',
    });
    if (error && error.code !== '23505') throw new Error(error.message);
    if (!error) fatti.push(titolo);
  }
  // Campagne spente o tornate nella norma: i task «spende senza vendere» ancora aperti si chiudono da soli
  const { data: aperti } = await db.from('tasks').select('id, fonte_rif, analisi').eq('fonte', 'adv').not('stato', 'in', '(completato,non_completato)');
  let chiusi = 0;
  for (const t of aperti || []) {
    const c = (campagne || []).find(x => x.id === t.fonte_rif?.campagna);
    if (!c) continue;
    const tt = tot.get(c.id);
    const roas = tt?.spesa ? tt.valore / tt.spesa : 0;
    let motivo: string | null = null;
    if (c.stato !== 'ACTIVE') motivo = 'Chiuso da solo: la campagna non è più attiva';
    else if (t.analisi?.adv?.tipo === 'spreco' && tt && tt.spesa >= SPRECO_SPESA && roas >= 1.5) motivo = `Chiuso da solo: negli ultimi 3 giorni ROAS ${roas.toFixed(2)}`;
    if (!motivo) continue;
    await db.from('tasks').update({ stato: 'completato', motivo }).eq('id', t.id);
    chiusi++;
  }
  return { nuovi: fatti, chiusi };
}
