// T&C Factory — Brand → Report: clienti da far tornare (richiesta utente 2026-12-12)
//
// A chi ha comprato una volta sola 30-60 giorni fa: un codice sconto personale su Shopify (valido solo per
// lui, una volta, per X giorni) e una mail dalla casella del negozio. Si misura chi torna (ordini col codice,
// tc_clienti_ritorno_lista). Tabelle clienti_ritorno e clienti_ritorno_invii (sql/brand-crescita.sql).
//   { negozio, azione: 'crea', sconto, giorni, oggetto, testo, email: [..] }  → campagna con gli invii in coda
//   { negozio, azione: 'invia', campagna }                                     → manda i prossimi 20 (la pagina ripete)
// Si scrive solo a chi su Shopify ha accettato le mail promozionali (emailMarketingConsent SUBSCRIBED):
// gli altri restano fuori con il motivo. Nel testo {nome}, {codice}, {sconto} e {scadenza}.
// Permessi dell'app Shopify: read_customers e write_discounts. Solo admin. Va pubblicata con --no-verify-jwt.

import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { gqlNegozio, PermessoMancante } from '../_shared/shopify-gql.ts';
import { inviaNuova, senzaTcFactory } from '../_shared/mail.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const PER_GIRO = 20, MAX_CAMPAGNA = 300;
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

const CLIENTE = `query($q: String!) { customers(first: 1, query: $q) { nodes { id firstName emailMarketingConsent { marketingState } } } }`;
const CODICE = `mutation($d: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $d) {
  codeDiscountNode { id } userErrors { field message } } }`;

const PREFISSO: Record<string, string> = { ciucciamilcalzino: 'CIUCCIAMI', bienjugado: 'BIENJUGADO', boxfactorylab: 'BOX', asteroidi: 'ASTEROIDI' };
function codiceNuovo(negozio: string) {
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint8Array(6));
  return `${PREFISSO[negozio] || 'TORNA'}-${[...r].map(x => alfabeto[x % alfabeto.length]).join('')}`;
}
const dataIt = (d: Date) => d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', timeZone: 'Europe/Rome' });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);
  const url = Deno.env.get('SUPABASE_URL')!;
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: caller } = jwt ? await db.auth.getUser(jwt) : { data: null };
  if (!caller?.user) return fail('Non autorizzato', 401);
  const { data: me } = await db.from('app_users').select('nickname, is_admin').eq('auth_id', caller.user.id).maybeSingle();
  if (!me?.is_admin) return fail('Solo gli admin', 403);

  let body: Row;
  try { body = await req.json(); } catch { return fail('Richiesta non valida'); }
  const { data: store } = await db.from('shopify_stores').select('id, nome, dominio, client_id').eq('id', String(body.negozio || '')).maybeSingle();
  if (!store) return fail('Negozio non trovato');
  if (body.azione === 'crea') return crea(db, url, jwt, store, me.nickname, body);
  if (body.azione === 'invia') return invia(db, store, String(body.campagna || ''));
  return fail('Azione sconosciuta');
});

async function crea(db: SupabaseClient, url: string, jwt: string, store: Row, chi: string, b: Row) {
  const sconto = Math.round(+b.sconto), giorni = Math.round(+b.giorni || 14);
  if (!(sconto >= 5 && sconto <= 50)) return fail('Sconto tra 5 e 50%');
  if (!(giorni >= 3 && giorni <= 60)) return fail('Validità tra 3 e 60 giorni');
  const oggetto = senzaTcFactory(String(b.oggetto || '').trim(), store.nome).slice(0, 200);
  const testo = senzaTcFactory(String(b.testo || '').trim(), store.nome).slice(0, 4000);
  if (!oggetto || !testo) return fail('Scrivi oggetto e testo della mail');
  if (!testo.includes('{codice}')) return fail('Nel testo manca {codice}: è il posto dove va il codice sconto');
  // Solo clienti che la lista dei candidati dà davvero (come utente collegato: stessi controlli della pagina)
  const utente = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false } });
  const { data: cand } = await utente.rpc('tc_clienti_ritorno_candidati', { p_store: store.id, p_da: +b.da || 30, p_a: +b.a || 60 });
  if (!cand?.success) return fail(cand?.error || 'Elenco clienti non letto');
  const scelti = new Set((b.email || []).map((e: string) => String(e).toLowerCase().trim()));
  const clienti = (cand.clienti as Row[]).filter(c => scelti.has(c.email)).slice(0, MAX_CAMPAGNA);
  if (!clienti.length) return fail('Nessun cliente scelto');
  const { data: camp, error } = await db.from('clienti_ritorno').insert({ store_id: store.id, sconto, giorni, oggetto, testo, creata_da: chi }).select('id').single();
  if (error) return fail(error.message, 500);
  const { error: e2 } = await db.from('clienti_ritorno_invii').insert(clienti.map(c => ({
    campagna_id: camp.id, store_id: store.id, email: c.email, nome: c.nome, ultimo_ordine: c.numero,
  })));
  if (e2) return fail(e2.message, 500);
  return reply({ success: true, campagna: camp.id, clienti: clienti.length });
}

async function invia(db: SupabaseClient, store: Row, campagnaId: string) {
  const { data: c } = await db.from('clienti_ritorno').select('*').eq('id', campagnaId).eq('store_id', store.id).maybeSingle();
  if (!c) return fail('Campagna non trovata');
  const { data: casella } = await db.from('mail_caselle').select('*').eq('brand', store.id).eq('attivo', true).limit(1).maybeSingle();
  if (!casella) return fail(`Nessuna casella mail attiva per ${store.nome}`);
  const { data: coda } = await db.from('clienti_ritorno_invii').select('*').eq('campagna_id', c.id)
    .is('inviato_at', null).is('errore', null).order('id').limit(PER_GIRO);
  let inviati = 0, saltati = 0;
  const errori: string[] = [];
  for (const r of coda || []) {
    try {
      // Consenso alle mail promozionali sul cliente Shopify
      const d = await gqlNegozio(db, store, CLIENTE, { q: `email:"${r.email.replace(/"/g, '')}"` }, 'di leggere i clienti (read_customers)');
      const cli = d.customers?.nodes?.[0];
      if (!cli) { await db.from('clienti_ritorno_invii').update({ errore: 'Cliente non trovato su Shopify' }).eq('id', r.id); saltati++; continue; }
      if (cli.emailMarketingConsent?.marketingState !== 'SUBSCRIBED') {
        await db.from('clienti_ritorno_invii').update({ errore: 'Non ha accettato le mail promozionali' }).eq('id', r.id); saltati++; continue;
      }
      // Codice personale (una volta, solo per lui) se non c'è già da un giro interrotto
      let codice = r.codice, scade = r.scade_at ? new Date(r.scade_at) : null;
      if (!codice) {
        codice = codiceNuovo(store.id);
        scade = new Date(Date.now() + c.giorni * 86400000);
        const dc = await gqlNegozio(db, store, CODICE, { d: {
          title: `Torna da noi ${c.sconto}% · ${r.email}`, code: codice,
          startsAt: new Date().toISOString(), endsAt: scade.toISOString(),
          customerSelection: { customers: { add: [cli.id] } },
          customerGets: { value: { percentage: c.sconto / 100 }, items: { all: true } },
          appliesOncePerCustomer: true, usageLimit: 1,
          combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: true },
        } }, 'di creare codici sconto (write_discounts)');
        const ue = dc.discountCodeBasicCreate?.userErrors || [];
        if (ue.length) throw new Error(ue.map((e: Row) => e.message).join('; '));
        await db.from('clienti_ritorno_invii').update({ codice, discount_id: dc.discountCodeBasicCreate.codeDiscountNode.id, scade_at: scade.toISOString() }).eq('id', r.id);
      }
      const nome = (cli.firstName || String(r.nome || '').split(' ')[0] || '').trim();
      const sost = (s: string) => s.replaceAll('{nome}', nome).replaceAll('{codice}', codice).replaceAll('{sconto}', `${c.sconto}%`)
        .replaceAll('{scadenza}', dataIt(scade!)).replace(/^Ciao\s*,/m, 'Ciao,').replace(/ {2,}/g, ' ');
      await inviaNuova(db, casella, r.email, r.nome || null, sost(c.oggetto), sost(c.testo));
      await db.from('clienti_ritorno_invii').update({ inviato_at: new Date().toISOString() }).eq('id', r.id);
      inviati++;
    } catch (e) {
      if (e instanceof PermessoMancante) return fail(e.message, 403);
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      await db.from('clienti_ritorno_invii').update({ errore: msg }).eq('id', r.id);
      errori.push(`${r.email}: ${msg}`);
    }
  }
  const { count } = await db.from('clienti_ritorno_invii').select('id', { count: 'exact', head: true })
    .eq('campagna_id', c.id).is('inviato_at', null).is('errore', null);
  return reply({ success: true, inviati, saltati, errori, restanti: count || 0 });
}
