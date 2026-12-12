-- ════════════════════════════════════════════════════════
-- T&C Factory — Brand → Report e ADV (2026-12-12)
--
-- Report giornaliero di ogni negozio Shopify: chi compra (profilo dei clienti), quali prodotti vanno e quali no,
-- con i consigli di Claude. Lo scrive l'edge function brand-report alle 00:05 (ora di Roma) sul giorno appena chiuso.
-- ADV: le campagne Meta (Facebook/Instagram) dei negozi, lette dall'edge function meta-ads ogni ora.
--
--   1. shopify_orders: sconti (codici usati) e provenienza (da dove arriva il cliente: Instagram, Google,
--      ADV Meta con l'ID della campagna…), letti dalla sincronizzazione Shopify a parte (provenienza_letta)
--   2. shopify_prodotti: il catalogo di ogni negozio (anche i prodotti mai venduti), letto una volta al giorno
--   3. brand_report: un report per negozio e giorno (numeri + consigli)
--   4. meta_ads_*: account pubblicitari (ognuno col suo negozio), campagne, numeri per inserzione e giorno,
--      pubblico (età/sesso, regione) per giorno
--   5. tc_brand_report(p_store, p_giorno) e tc_brand_adv(p_store, p_giorni): quello che legge la pagina
--   6. cron: report alle 00:05 di Roma, ADV ogni ora
--
-- Vede chi ha la gestione economica; l'account pubblicitario del negozio lo sceglie un admin. Si può rieseguire.
-- ════════════════════════════════════════════════════════

-- ─────────────────────────────────────────────
-- 1. Sconti e provenienza degli ordini
-- ─────────────────────────────────────────────

alter table shopify_orders add column if not exists sconti text[] not null default '{}';
-- { canale, canale_ultimo, app, giorni, visite, primo: { fonte, tipo, pagina, utm: {source, medium, campaign, content} }, ultimo: {…} }
alter table shopify_orders add column if not exists provenienza jsonb;
alter table shopify_orders add column if not exists provenienza_letta boolean not null default false;
create index if not exists shopify_orders_prov_da_leggere_idx on shopify_orders (store_id, creato_at desc) where not provenienza_letta;

-- ─────────────────────────────────────────────
-- 2. Catalogo dei negozi
-- ─────────────────────────────────────────────

create table if not exists shopify_prodotti (
  store_id      text not null references shopify_stores(id) on delete cascade,
  shopify_id    text not null,
  titolo        text not null,
  gruppo        text,
  tipo          text,
  handle        text,
  stato         text,                 -- ACTIVE, DRAFT, ARCHIVED, UNLISTED
  creato_at     timestamptz,
  pubblicato_at timestamptz,
  immagine      text,
  prezzo        numeric(10,2),
  scorte        int,
  aggiornato_at timestamptz not null default now(),
  primary key (store_id, shopify_id)
);
alter table shopify_prodotti enable row level security;
drop policy if exists "Economia legge prodotti negozi" on shopify_prodotti;
create policy "Economia legge prodotti negozi" on shopify_prodotti for select to authenticated using (app_can_view_economics());
revoke all on shopify_prodotti from anon, authenticated;
grant select on shopify_prodotti to authenticated;

alter table shopify_stores add column if not exists prodotti_letti_at timestamptz;

-- ─────────────────────────────────────────────
-- 3. Report giornaliero
-- ─────────────────────────────────────────────

create table if not exists brand_report (
  store_id   text not null references shopify_stores(id) on delete cascade,
  giorno     date not null,
  dati       jsonb not null,
  consigli   jsonb not null default '[]',
  sintesi    text,
  modello    text,
  errore     text,
  creato_at  timestamptz not null default now(),
  primary key (store_id, giorno)
);
alter table brand_report enable row level security;
drop policy if exists "Economia legge report" on brand_report;
create policy "Economia legge report" on brand_report for select to authenticated using (app_can_view_economics());
revoke all on brand_report from anon, authenticated;
grant select on brand_report to authenticated;

-- ─────────────────────────────────────────────
-- 4. ADV Meta
-- ─────────────────────────────────────────────

create table if not exists meta_ads_account (
  id             text primary key,        -- act_123…
  nome           text not null,
  negozio        text references shopify_stores(id) on delete set null,
  valuta         text,
  stato          int,                     -- account_status di Meta (1 = attivo)
  ultimo_sync_at timestamptz,
  ultimo_errore  text
);

create table if not exists meta_ads_campagne (
  id             text primary key,
  account_id     text not null references meta_ads_account(id) on delete cascade,
  nome           text not null,
  stato          text,                    -- effective_status: ACTIVE, PAUSED…
  obiettivo      text,
  budget_giorno  numeric(12,2),
  creata_at      timestamptz,
  aggiornato_at  timestamptz not null default now()
);

create table if not exists meta_ads_giorni (
  account_id     text not null references meta_ads_account(id) on delete cascade,
  giorno         date not null,
  ad_id          text not null,
  ad_nome        text,
  adset_id       text,
  adset_nome     text,
  campagna_id    text,
  campagna_nome  text,
  spesa          numeric(12,2) not null default 0,
  impressioni    int not null default 0,
  copertura      int not null default 0,
  clic           int not null default 0,      -- clic sul link
  carrello       int not null default 0,      -- aggiunte al carrello
  checkout       int not null default 0,
  acquisti       int not null default 0,
  valore         numeric(12,2) not null default 0,
  aggiornato_at  timestamptz not null default now(),
  primary key (account_id, giorno, ad_id)
);
create index if not exists meta_ads_giorni_giorno_idx on meta_ads_giorni (giorno desc);

create table if not exists meta_ads_pubblico (
  account_id     text not null references meta_ads_account(id) on delete cascade,
  giorno         date not null,
  tipo           text not null check (tipo in ('eta_sesso', 'regione', 'piattaforma')),
  chiave         text not null,               -- «25-34|female», «Lombardy», «instagram|feed»
  spesa          numeric(12,2) not null default 0,
  impressioni    int not null default 0,
  clic           int not null default 0,
  acquisti       int not null default 0,
  valore         numeric(12,2) not null default 0,
  primary key (account_id, giorno, tipo, chiave)
);

do $$
declare t text;
begin
  foreach t in array array['meta_ads_account', 'meta_ads_campagne', 'meta_ads_giorni', 'meta_ads_pubblico'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "Economia legge %s" on %I', t, t);
    execute format('create policy "Economia legge %s" on %I for select to authenticated using (app_can_view_economics())', t, t);
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
  end loop;
end $$;

-- L'account pubblicitario di un negozio (lo sceglie un admin nella scheda ADV)
create or replace function tc_meta_ads_negozio(p_account text, p_negozio text)
returns jsonb security definer set search_path = public language plpgsql as $$
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  update meta_ads_account set negozio = nullif(p_negozio, '') where id = p_account;
  if not found then return jsonb_build_object('success', false, 'error', 'Account non trovato'); end if;
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_meta_ads_negozio(text, text) from public, anon;
grant execute on function tc_meta_ads_negozio(text, text) to authenticated;

-- ─────────────────────────────────────────────
-- 5. Letture della pagina
-- ─────────────────────────────────────────────

-- Report di un giorno (senza giorno: l'ultimo) e l'elenco dei giorni con un report
create or replace function tc_brand_report(p_store text, p_giorno date default null)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare r brand_report;
begin
  if not app_can_view_economics() then return jsonb_build_object('success', false, 'error', 'Serve la gestione economica'); end if;
  select * into r from brand_report where store_id = p_store and (p_giorno is null or giorno = p_giorno)
   order by giorno desc limit 1;
  return jsonb_build_object('success', true,
    'report', case when r.store_id is null then null else jsonb_build_object(
      'giorno', r.giorno, 'dati', r.dati, 'consigli', r.consigli, 'sintesi', r.sintesi,
      'modello', r.modello, 'errore', r.errore, 'creato_at', r.creato_at) end,
    'giorni', coalesce((select jsonb_agg(giorno order by giorno desc) from (
      select giorno from brand_report where store_id = p_store order by giorno desc limit 60) g), '[]'::jsonb));
end;
$$;
revoke execute on function tc_brand_report(text, date) from public, anon;
grant execute on function tc_brand_report(text, date) to authenticated;

-- ADV del negozio negli ultimi p_giorni (fino a ieri compreso, ora di Roma) e nei p_giorni prima, per il confronto.
-- Ordini attribuiti: quelli con utm_campaign = ID della campagna (prima o ultima visita), come li conta Shopify.
create or replace function tc_brand_adv(p_store text, p_giorni int default 7)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare
  v_oggi date := (now() at time zone 'Europe/Rome')::date;
  v_da   date := v_oggi - p_giorni;
  v_da0  date := v_oggi - 2 * p_giorni;
  v_ris  jsonb;
begin
  if not app_can_view_economics() then return jsonb_build_object('success', false, 'error', 'Serve la gestione economica'); end if;

  with acc as (select id from meta_ads_account where negozio = p_store),
  g as (select * from meta_ads_giorni where account_id in (select id from acc) and giorno >= v_da0 and giorno < v_oggi),
  cur as (select * from g where giorno >= v_da),
  ord as (
    select o.creato_at, o.totale,
           coalesce(o.provenienza #>> '{ultimo,utm,campaign}', o.provenienza #>> '{primo,utm,campaign}') as campagna
      from shopify_orders o
     where o.store_id = p_store and o.annullato_at is null
       and (o.creato_at at time zone 'Europe/Rome')::date >= v_da and (o.creato_at at time zone 'Europe/Rome')::date < v_oggi
  )
  select jsonb_build_object(
    'success', true, 'da', v_da, 'a', v_oggi - 1, 'giorni', p_giorni,
    'account', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'nome', a.nome, 'valuta', a.valuta, 'ultimo_sync_at', a.ultimo_sync_at, 'ultimo_errore', a.ultimo_errore))
                          from meta_ads_account a where a.negozio = p_store), '[]'::jsonb),
    'liberi', case when app_is_admin() then coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'nome', a.nome) order by a.nome)
                          from meta_ads_account a where a.negozio is null), '[]'::jsonb) else '[]'::jsonb end,
    'collegato', exists (select 1 from meta_ads_account),
    'totale', (select jsonb_build_object('spesa', coalesce(sum(spesa), 0), 'impressioni', coalesce(sum(impressioni), 0),
                 'clic', coalesce(sum(clic), 0), 'carrello', coalesce(sum(carrello), 0), 'acquisti', coalesce(sum(acquisti), 0),
                 'valore', coalesce(sum(valore), 0)) from cur),
    'prima', (select jsonb_build_object('spesa', coalesce(sum(spesa), 0), 'clic', coalesce(sum(clic), 0),
                 'acquisti', coalesce(sum(acquisti), 0), 'valore', coalesce(sum(valore), 0)) from g where giorno < v_da),
    'per_giorno', coalesce((select jsonb_agg(jsonb_build_array(giorno, spesa, acquisti, valore) order by giorno) from (
                 select giorno, sum(spesa) spesa, sum(acquisti) acquisti, sum(valore) valore from cur group by 1) x), '[]'::jsonb),
    'campagne', coalesce((select jsonb_agg(x order by x.spesa desc) from (
                 select c.campagna_id as id, max(c.campagna_nome) as nome, mc.stato, mc.budget_giorno,
                        sum(c.spesa) spesa, sum(c.impressioni) impressioni, sum(c.clic) clic, sum(c.carrello) carrello,
                        sum(c.acquisti) acquisti, sum(c.valore) valore,
                        (select count(*) from ord where ord.campagna = c.campagna_id) as ordini_shopify,
                        (select coalesce(sum(totale), 0) from ord where ord.campagna = c.campagna_id) as incasso_shopify
                   from cur c left join meta_ads_campagne mc on mc.id = c.campagna_id
                  group by c.campagna_id, mc.stato, mc.budget_giorno) x), '[]'::jsonb),
    'inserzioni', coalesce((select jsonb_agg(x order by x.spesa desc) from (
                 select ad_id as id, max(ad_nome) as nome, max(campagna_nome) as campagna,
                        sum(spesa) spesa, sum(impressioni) impressioni, sum(clic) clic, sum(acquisti) acquisti, sum(valore) valore
                   from cur group by ad_id order by sum(spesa) desc limit 30) x), '[]'::jsonb),
    'pubblico', coalesce((select jsonb_agg(x) from (
                 select tipo, chiave, sum(spesa) spesa, sum(impressioni) impressioni, sum(clic) clic, sum(acquisti) acquisti, sum(valore) valore
                   from meta_ads_pubblico where account_id in (select id from acc) and giorno >= v_da and giorno < v_oggi
                  group by tipo, chiave) x), '[]'::jsonb),
    'ordini_meta', (select count(*) from ord where campagna ~ '^\d{6,}$'),
    'ordini_tot', (select count(*) from ord)
  ) into v_ris;
  return v_ris;
end;
$$;
revoke execute on function tc_brand_adv(text, int) from public, anon;
grant execute on function tc_brand_adv(text, int) to authenticated;

-- ─────────────────────────────────────────────
-- 6. Cron
-- ─────────────────────────────────────────────
-- pg_cron va in UTC: parte alle 22:05 e alle 23:05 UTC e chiama solo quando a Roma è mezzanotte
-- (00:05 d'inverno e d'estate). L'ADV gira ogni ora e rilegge gli ultimi 3 giorni (Meta assesta i numeri).

create or replace function _tc_brand_report_call(p_forza boolean default false)
returns void security definer set search_path = public language plpgsql as $$
declare v_key text;
begin
  if not p_forza and extract(hour from now() at time zone 'Europe/Rome') <> 0 then return; end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'shopify_sync_key';
  if v_key is null then return; end if;
  perform net.http_post(
    url     := 'https://gdtlpyowpbwetnovxget.supabase.co/functions/v1/brand-report',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-key', v_key),
    body    := '{}'::jsonb,
    timeout_milliseconds := 150000
  );
end;
$$;
revoke execute on function _tc_brand_report_call(boolean) from public, anon, authenticated;

create or replace function _tc_meta_ads_call()
returns void security definer set search_path = public language plpgsql as $$
declare v_key text;
begin
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'shopify_sync_key';
  if v_key is null then return; end if;
  perform net.http_post(
    url     := 'https://gdtlpyowpbwetnovxget.supabase.co/functions/v1/meta-ads',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-key', v_key),
    body    := '{}'::jsonb,
    timeout_milliseconds := 150000
  );
end;
$$;
revoke execute on function _tc_meta_ads_call() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'brand-report') then perform cron.unschedule('brand-report'); end if;
  perform cron.schedule('brand-report', '5 22,23 * * *', 'select _tc_brand_report_call()');
  if exists (select 1 from cron.job where jobname = 'meta-ads') then perform cron.unschedule('meta-ads'); end if;
  -- ogni ora alle :50: l'ultimo giro del giorno (23:50 a Roma) arriva prima del report
  perform cron.schedule('meta-ads', '50 * * * *', 'select _tc_meta_ads_call()');
end $$;

-- ════════════════════════════════════════════════════════
-- FINE SCRIPT
-- ════════════════════════════════════════════════════════
