// T&C Factory — Brand → Report: cosa fanno i concorrenti (richiesta utente 2026-12-12)
//
// Ogni lunedì alle 01:30 (cron di sql/brand-crescita.sql) e col tasto «Aggiorna» della pagina:
//   1. per ogni negozio, le inserzioni ATTIVE in Italia dei concorrenti della lista (brand_concorrenti: per Pagina
//      Facebook o per parole) dalla Libreria inserzioni di Meta (ads_archive)
//   2. Claude (Sonnet) le legge e scrive cosa stanno spingendo, con che frasi e formati, e gli spunti per noi
//   3. brand_concorrenti_report (una riga per negozio e settimana); consumo in claude_consumi («Concorrenti»)
// Senza concorrenti in lista si cerca per parole del settore del negozio (RICERCHE).
// Token: la Libreria vuole il token di una PERSONA con l'identità confermata su Meta (quello delle ADV, di un utente
// di sistema, viene rifiutato). Sta in meta_token ('libreria'), dura 60 giorni e qui si rinnova quando ne mancano
// meno di 20 (fb_exchange_token con l'app CS Chat Connect, secret META_FB_APP_SECRET).
// Chi la chiama: il cron (x-sync-key) o un admin.
//   body: { negozio? } (uno solo) · { prova: true } (solo il controllo dell'accesso alla Libreria)
//         { token } (solo dal cron/terminale: salva il token della Libreria, cambiato in uno da 60 giorni)
// Va pubblicata con --no-verify-jwt.

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import Anthropic from 'npm:@anthropic-ai/sdk';
import { consumoChiamata } from '../_shared/prezzi.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const GRAPH = 'https://graph.facebook.com/v24.0';
const APP_ID = '1778695599875719';   // CS Chat Connect
const MODELLO = 'claude-sonnet-5-5';
const PER_FONTE = 40;
const NEGOZI = ['ciucciamilcalzino', 'bienjugado', 'boxfactorylab', 'asteroidi'];
// Parole del settore se il negozio non ha ancora concorrenti in lista
const RICERCHE: Record<string, string[]> = {
  ciucciamilcalzino: ['calzini divertenti', 'calzini personalizzati'],
  bienjugado: ['abbigliamento padel', 'calzini padel'],
  boxfactorylab: ['calzini crossfit', 'abbigliamento crossfit'],
  asteroidi: ['t-shirt palestra', 'magliette gym'],
};
const CAMPI = 'id,page_id,page_name,ad_creative_bodies,ad_creative_link_titles,ad_creative_link_descriptions,ad_delivery_start_time,ad_snapshot_url,publisher_platforms,eu_total_reach,languages';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

async function libreria(token: string, filtro: Row): Promise<Row[]> {
  const p = new URLSearchParams({
    access_token: token, fields: CAMPI, ad_type: 'ALL', ad_active_status: 'ACTIVE',
    ad_reached_countries: JSON.stringify(['IT']), limit: String(PER_FONTE),
    ...(filtro.pagina ? { search_page_ids: JSON.stringify([filtro.pagina]) } : { search_terms: filtro.ricerca, search_type: 'KEYWORD_UNORDERED' }),
  });
  const res = await fetch(`${GRAPH}/ads_archive?${p}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.error_user_msg || json.error.message || 'Errore della Libreria inserzioni');
  return json.data || [];
}

// Token da 60 giorni in cambio di uno corto o in scadenza
async function scambia(token: string) {
  const secret = Deno.env.get('META_FB_APP_SECRET');
  if (!secret) throw new Error('Manca META_FB_APP_SECRET');
  const p = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: APP_ID, client_secret: secret, fb_exchange_token: token });
  const json = await (await fetch(`${GRAPH}/oauth/access_token?${p}`)).json();
  if (json.error || !json.access_token) throw new Error(json.error?.message || 'Token non rinnovato');
  return { token: json.access_token as string, scade_at: new Date(Date.now() + (Number(json.expires_in) || 60 * 86400) * 1000).toISOString() };
}
async function tokenLibreria(db: SupabaseClient): Promise<string | null> {
  const { data } = await db.from('meta_token').select('*').eq('nome', 'libreria').maybeSingle();
  if (!data) return null;
  if (data.scade_at && new Date(data.scade_at).getTime() - Date.now() < 20 * 86400000) {
    try {
      const n = await scambia(data.token);
      await db.from('meta_token').update({ ...n, aggiornato_at: new Date().toISOString() }).eq('nome', 'libreria');
      return n.token;
    } catch { /* si prova col vecchio finché vale */ }
  }
  return data.token;
}

function lunedi(d = new Date()) {
  const g = new Date(d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }) + 'T12:00:00Z');
  g.setUTCDate(g.getUTCDate() - ((g.getUTCDay() + 6) % 7));
  return g.toISOString().slice(0, 10);
}

const SYSTEM = `Sei l'analista marketing di un negozio online italiano. Ti arrivano le inserzioni Meta (Facebook/Instagram) ATTIVE in Italia dei concorrenti, prese dalla Libreria inserzioni.
Scrivi in italiano semplice, per chi gestisce il negozio:
- sintesi: 3-5 frasi su cosa stanno spingendo i concorrenti questa settimana (prodotti, temi, offerte, stagionalità), quali frasi e formati usano, chi investe di più (più inserzioni attive, da più tempo, copertura più alta).
- spunti: da 3 a 6 idee concrete per il nostro negozio prese da quello che vedi (un tema da provare, un'offerta, un modo di scrivere l'inserzione, un prodotto che manca a noi). Ognuna con il concorrente da cui viene.
Solo quello che si vede nelle inserzioni: niente dati inventati, niente consigli generici. Non copiare le frasi dei concorrenti: ispirati. Non citare mai «T&C Factory».`;
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['sintesi', 'spunti'],
  properties: {
    sintesi: { type: 'string' },
    spunti: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['titolo', 'testo', 'concorrente'],
      properties: { titolo: { type: 'string' }, testo: { type: 'string' }, concorrente: { type: 'string' } } } },
  },
};

async function unNegozio(db: SupabaseClient, client: Anthropic | null, token: string, store: Row) {
  const { data: lista } = await db.from('brand_concorrenti').select('*').eq('store_id', store.id).eq('attivo', true);
  const fonti: Row[] = (lista || []).length
    ? lista!.map(c => ({ nome: c.nome, pagina: c.pagina_id, ricerca: c.ricerca || c.nome }))
    : (RICERCHE[store.id] || []).map(r => ({ nome: `Ricerca «${r}»`, ricerca: r }));
  const nostre = new Set<string>();
  const { data: conti } = await db.from('meta_ads_account').select('nome').eq('negozio', store.id);
  for (const c of conti || []) nostre.add(String(c.nome).toLowerCase());
  const dati: Row[] = [];
  const visti = new Set<string>();
  let errore: string | null = null;
  for (const f of fonti) {
    try {
      const ads = (await libreria(token, f)).filter(a => !visti.has(a.id) && !new RegExp(store.nome.split(' ')[0], 'i').test(a.page_name || ''));
      ads.forEach(a => visti.add(a.id));
      dati.push({ fonte: f.nome, inserzioni: ads.map(a => ({
        pagina: a.page_name, testo: (a.ad_creative_bodies || [])[0]?.slice(0, 600) || null, titolo: (a.ad_creative_link_titles || [])[0] || null,
        dal: a.ad_delivery_start_time || null, link: a.ad_snapshot_url ? a.ad_snapshot_url.replace(/access_token=[^&]+&?/, '') : null,
        piattaforme: a.publisher_platforms || [], copertura: a.eu_total_reach ?? null,
      })) });
    } catch (e) {
      errore = e instanceof Error ? e.message : String(e);
      dati.push({ fonte: f.nome, errore });
    }
  }
  const tutte = dati.flatMap(d => d.inserzioni || []);
  let sintesi: string | null = null, spunti: Row[] = [];
  if (tutte.length && client) {
    const testo = `Il nostro negozio: ${store.nome}\n\nInserzioni attive dei concorrenti (pagina, da quando, copertura UE, testo):\n`
      + dati.map(d => `\n## ${d.fonte}\n` + (d.inserzioni || []).map((a: Row) =>
        `- ${a.pagina} · dal ${String(a.dal || '').slice(0, 10)} · copertura ${a.copertura ?? 'n.d.'} · ${(a.piattaforme || []).join('/')}\n  ${a.titolo ? `[${a.titolo}] ` : ''}${(a.testo || '').replace(/\s+/g, ' ')}`).join('\n')).join('\n');
    const res = await client.beta.messages.create({
      model: MODELLO, max_tokens: 6000, thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      system: SYSTEM, messages: [{ role: 'user', content: testo.slice(0, 120000) }],
    } as Anthropic.Beta.MessageCreateParamsNonStreaming);
    const uso = consumoChiamata(res.model || MODELLO, res.usage, MODELLO);
    await db.from('claude_consumi').insert({ ...uso, categoria: 'Concorrenti', utente: 'automatico', dettaglio: store.nome });
    if (res.stop_reason !== 'refusal' && res.stop_reason !== 'max_tokens') {
      const out = JSON.parse(res.content.flatMap(b => b.type === 'text' ? [b.text] : []).join(''));
      const pulito = (s: string) => String(s || '').replace(/T&C Factory|TC Factory/gi, '').trim();
      sintesi = pulito(out.sintesi);
      spunti = (out.spunti || []).map((s: Row) => ({ titolo: pulito(s.titolo), testo: pulito(s.testo), concorrente: s.concorrente }));
    }
  }
  if (!tutte.length && !errore) errore = 'Nessuna inserzione attiva trovata per i concorrenti della lista';
  await db.from('brand_concorrenti_report').upsert({
    store_id: store.id, settimana: lunedi(), dati, sintesi, spunti, errore: tutte.length ? null : errore, creato_at: new Date().toISOString(),
  });
  return { negozio: store.nome, inserzioni: tutte.length, errore: tutte.length ? null : errore };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const syncKey = Deno.env.get('SHOPIFY_SYNC_KEY');
  const fromCron = !!syncKey && req.headers.get('x-sync-key') === syncKey;
  if (!fromCron) {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: caller } = jwt ? await db.auth.getUser(jwt) : { data: null };
    if (!caller?.user) return fail('Non autorizzato', 401);
    const { data: me } = await db.from('app_users').select('is_admin').eq('auth_id', caller.user.id).maybeSingle();
    if (!me?.is_admin) return fail('Solo gli admin', 403);
  }
  let body: Row = {};
  try { body = await req.json(); } catch { /* vuoto */ }
  if (body.token) {
    if (!fromCron) return fail('Il token si salva solo dal server', 403);
    try {
      const n = await scambia(String(body.token).trim());
      await db.from('meta_token').upsert({ nome: 'libreria', ...n, aggiornato_at: new Date().toISOString() });
      return reply({ success: true, scade_at: n.scade_at });
    } catch (e) { return fail(e instanceof Error ? e.message : String(e), 502); }
  }
  const token = await tokenLibreria(db);
  if (!token) return fail('Manca il collegamento alla Libreria inserzioni di Meta (serve il token di una persona con l\'identità confermata)');
  if (body.prova) {
    try { const ads = await libreria(token, { ricerca: body.ricerca || 'calzini' }); return reply({ success: true, inserzioni: ads.length, esempio: ads[0]?.page_name || null }); }
    catch (e) { return fail(e instanceof Error ? e.message : String(e), 502); }
  }
  const key = Deno.env.get('ANTHROPIC_API_KEY');
  const client = key ? new Anthropic({ apiKey: key }) : null;
  const negozi = body.negozio ? [String(body.negozio)].filter(n => NEGOZI.includes(n)) : NEGOZI;
  const { data: stores } = await db.from('shopify_stores').select('id, nome').in('id', negozi);
  const esiti: Row[] = [];
  for (const s of stores || []) {
    try { esiti.push(await unNegozio(db, client, token, s)); }
    catch (e) { esiti.push({ negozio: s.nome, errore: e instanceof Error ? e.message : String(e) }); }
  }
  return reply({ success: true, esiti });
});
