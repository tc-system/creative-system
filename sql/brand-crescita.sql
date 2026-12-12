-- ════════════════════════════════════════════════════════
-- T&C Factory — Brand: strumenti per crescere (2026-12-12)
--
--  1. Allarmi ADV: campagne Meta che spendono senza vendere (o che rendono molto) → task nel negozio
--     (Brand → Da fare, coda NEGOZI), tipo «Controllare ADV». Li crea l'edge function meta-ads.
--  2. Idee prodotto: dal consiglio del report, Claude disegna la grafica (SVG) e il gestionale la
--     mette sul mockup (calzini o t-shirt). Tabella brand_idee + bucket «idee-prodotto».
--  3. Pulizia catalogo: prodotti fermi messi in bozza su Shopify, con registro per rimetterli attivi.
--  4. Clienti da far tornare: un codice sconto personale e una mail a chi ha comprato una volta sola.
--  5. Previsione stampe: quanto serve di ogni stampa nei prossimi 7 giorni (tc_stampe_previsione).
--  6. Concorrenti: inserzioni attive dei concorrenti (Meta Ad Library), riassunto ogni settimana.
--
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

-- ── 1. Allarmi ADV ──
insert into task_tipi (nome, descrizione, autonomia, chiude_con_risposta, chiusura_automatica, competenza, minuti_standard, attivo)
select 'Controllare ADV', 'Una campagna Meta spende senza vendere, o rende tanto e merita più budget', 'solo_task', false, false, 'verifica', 10, true
 where not exists (select 1 from task_tipi where nome = 'Controllare ADV');

-- ── 2. Idee prodotto ──
create table if not exists brand_idee (
  id          uuid primary key default gen_random_uuid(),
  store_id    text not null references shopify_stores(id) on delete cascade,
  giorno      date,                         -- report da cui viene il consiglio
  consiglio   text,                         -- titolo del consiglio
  nome        text not null,                -- nome del prodotto proposto
  descrizione text,
  prodotto    text not null check (prodotto in ('calzini', 'tshirt')),
  colore      text,                         -- t-shirt: bianca | nera; calzini: colore di fondo della grafica
  svg         jsonb not null,               -- calzini: { sx, dx } · t-shirt: { fronte }
  mockup      text,                         -- percorso nel bucket idee-prodotto
  stato       text not null default 'bozza' check (stato in ('bozza', 'piace', 'scartata')),
  creato_da   text,
  creato_at   timestamptz not null default now()
);
create index if not exists brand_idee_store_idx on brand_idee (store_id, creato_at desc);
alter table brand_idee enable row level security;
drop policy if exists "Economia legge idee" on brand_idee;
create policy "Economia legge idee" on brand_idee for select to authenticated using (app_can_view_economics());
drop policy if exists "Economia cambia idee" on brand_idee;
create policy "Economia cambia idee" on brand_idee for update to authenticated using (app_can_view_economics()) with check (app_can_view_economics());
revoke all on brand_idee from anon, authenticated;
grant select, update (stato, mockup) on brand_idee to authenticated;

-- Basi dei mockup (calzini: mappa e livelli; t-shirt bianca e nera) e mockup salvati
insert into storage.buckets (id, name, public, file_size_limit)
values ('idee-prodotto', 'idee-prodotto', false, 15728640)
on conflict (id) do update set public = false, file_size_limit = 15728640;
drop policy if exists "Idee prodotto si leggono" on storage.objects;
create policy "Idee prodotto si leggono" on storage.objects for select to authenticated
  using (bucket_id = 'idee-prodotto' and app_can_view_economics());
drop policy if exists "Idee prodotto si salvano" on storage.objects;
create policy "Idee prodotto si salvano" on storage.objects for insert to authenticated
  with check (bucket_id = 'idee-prodotto' and app_can_view_economics() and (storage.foldername(name))[1] = 'mockup');
drop policy if exists "Idee prodotto si sovrascrivono" on storage.objects;
create policy "Idee prodotto si sovrascrivono" on storage.objects for update to authenticated
  using (bucket_id = 'idee-prodotto' and app_can_view_economics() and (storage.foldername(name))[1] = 'mockup');

-- ── 3. Pulizia catalogo ──
create table if not exists catalogo_azioni (
  id          bigint generated always as identity primary key,
  store_id    text not null references shopify_stores(id) on delete cascade,
  shopify_id  text not null,
  titolo      text,
  da          text,              -- stato prima (ACTIVE)
  a           text,              -- stato dopo (DRAFT)
  chi         text,
  at          timestamptz not null default now(),
  annullata_at timestamptz
);
create index if not exists catalogo_azioni_store_idx on catalogo_azioni (store_id, at desc);
alter table catalogo_azioni enable row level security;
drop policy if exists "Economia legge catalogo azioni" on catalogo_azioni;
create policy "Economia legge catalogo azioni" on catalogo_azioni for select to authenticated using (app_can_view_economics());
revoke all on catalogo_azioni from anon, authenticated;
grant select on catalogo_azioni to authenticated;

-- ── 4. Clienti da far tornare ──
create table if not exists clienti_ritorno (
  id          uuid primary key default gen_random_uuid(),
  store_id    text not null references shopify_stores(id) on delete cascade,
  sconto      int not null check (sconto between 5 and 50),   -- percentuale
  giorni      int not null default 14,                         -- validità del codice
  oggetto     text not null,
  testo       text not null,                                   -- {nome} e {codice} vengono sostituiti
  creata_da   text,
  creata_at   timestamptz not null default now()
);
create table if not exists clienti_ritorno_invii (
  id          bigint generated always as identity primary key,
  campagna_id uuid not null references clienti_ritorno(id) on delete cascade,
  store_id    text not null,
  email       text not null,
  nome        text,
  ultimo_ordine text,            -- numero dell'ordine unico
  codice      text,
  discount_id text,              -- id Shopify del codice
  scade_at    timestamptz,
  inviato_at  timestamptz,
  errore      text,
  unique (campagna_id, email)
);
create index if not exists clienti_ritorno_invii_email_idx on clienti_ritorno_invii (store_id, lower(email));
alter table clienti_ritorno enable row level security;
alter table clienti_ritorno_invii enable row level security;
drop policy if exists "Economia legge campagne ritorno" on clienti_ritorno;
create policy "Economia legge campagne ritorno" on clienti_ritorno for select to authenticated using (app_can_view_economics());
drop policy if exists "Economia legge invii ritorno" on clienti_ritorno_invii;
create policy "Economia legge invii ritorno" on clienti_ritorno_invii for select to authenticated using (app_can_view_economics());
revoke all on clienti_ritorno, clienti_ritorno_invii from anon, authenticated;
grant select on clienti_ritorno, clienti_ritorno_invii to authenticated;

-- Clienti con un solo ordine pagato, fatto tra p_da e p_a giorni fa, e nessuna mail di ritorno negli ultimi 90 giorni
create or replace function tc_clienti_ritorno_candidati(p_store text, p_da int default 30, p_a int default 60)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not app_can_view_economics() then return jsonb_build_object('success', false, 'error', 'Serve la gestione economica'); end if;
  return jsonb_build_object('success', true, 'clienti', coalesce((
    with ordini as (
      select lower(trim(email)) email, count(*) n, max(creato_at) ultimo,
             (array_agg(cliente order by creato_at desc))[1] cliente,
             (array_agg(numero order by creato_at desc))[1] numero,
             (array_agg(totale order by creato_at desc))[1] totale
        from shopify_orders
       where store_id = p_store and annullato_at is null and coalesce(email, '') like '%@%'
         and stato_pagamento in ('PAID', 'PARTIALLY_REFUNDED')
       group by 1)
    select jsonb_agg(jsonb_build_object('email', o.email, 'nome', o.cliente, 'numero', o.numero, 'totale', o.totale,
                                        'giorno', (o.ultimo at time zone 'Europe/Rome')::date) order by o.ultimo desc)
      from ordini o
     where o.n = 1
       and o.ultimo < now() - make_interval(days => p_da) and o.ultimo >= now() - make_interval(days => p_a)
       and not exists (select 1 from clienti_ritorno_invii i where i.store_id = p_store and lower(i.email) = o.email
                         and i.inviato_at > now() - interval '90 days')), '[]'::jsonb));
end;
$$;

-- Campagne del negozio con invii e ritorni (ordini col codice dopo l'invio)
create or replace function tc_clienti_ritorno_lista(p_store text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not app_can_view_economics() then return jsonb_build_object('success', false, 'error', 'Serve la gestione economica'); end if;
  return jsonb_build_object('success', true, 'campagne', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'sconto', c.sconto, 'giorni', c.giorni, 'oggetto', c.oggetto, 'creata_at', c.creata_at, 'creata_da', c.creata_da,
      'inviati', (select count(*) from clienti_ritorno_invii i where i.campagna_id = c.id and i.inviato_at is not null),
      'errori', (select count(*) from clienti_ritorno_invii i where i.campagna_id = c.id and i.errore is not null and i.inviato_at is null),
      'in_coda', (select count(*) from clienti_ritorno_invii i where i.campagna_id = c.id and i.inviato_at is null and i.errore is null),
      'tornati', (select count(distinct o.id) from clienti_ritorno_invii i join shopify_orders o
                    on o.store_id = c.store_id and upper(i.codice) = any (select upper(x) from unnest(o.sconti) x)
                   where i.campagna_id = c.id and o.annullato_at is null),
      'incasso', (select coalesce(sum(o.totale), 0) from shopify_orders o
                   where o.store_id = c.store_id and o.annullato_at is null and exists (
                     select 1 from clienti_ritorno_invii i where i.campagna_id = c.id and upper(i.codice) = any (select upper(x) from unnest(o.sconti) x))))
      order by c.creata_at desc)
      from clienti_ritorno c where c.store_id = p_store), '[]'::jsonb));
end;
$$;

-- ── 5. Previsione stampe ──
-- Per ogni stampa contata: pezzi usati negli ultimi 7 e 28 giorni (movimenti «ordine»), ritmo al giorno
-- (60% ultima settimana, 40% ultime 4), previsione dei prossimi 7 giorni (+10%), giorni di copertura e
-- pezzi da stampare per arrivare a fine settimana sopra la soglia.
create or replace function tc_stampe_previsione(p_store text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not app_vede_scheda('tasks') then return jsonb_build_object('success', false, 'error', 'Non autorizzato'); end if;
  return jsonb_build_object('success', true, 'previsione', coalesce((
    with uso as (
      select m.stampa_id,
             -sum(m.delta) filter (where m.at >= now() - interval '7 days') v7,
             -sum(m.delta) filter (where m.at >= now() - interval '28 days') v28
        from stampe_movimenti m join stampe_scorte s on s.id = m.stampa_id
       where s.store_id = p_store and m.motivo in ('ordine', 'annullato') and m.at >= now() - interval '28 days'
       group by 1),
    calc as (
      select s.id, s.quantita, s.soglia, s.pezzi_file, coalesce(u.v7, 0) v7, coalesce(u.v28, 0) v28,
             greatest(0, 0.6 * coalesce(u.v7, 0) / 7.0 + 0.4 * coalesce(u.v28, 0) / 28.0) ritmo
        from stampe_scorte s left join uso u on u.stampa_id = s.id
       where s.store_id = p_store and s.conteggia)
    select jsonb_object_agg(id, jsonb_build_object(
             'v7', v7, 'v28', v28, 'ritmo', round(ritmo::numeric, 2),
             'prossimi7', ceil(ritmo * 7 * 1.1)::int,
             'giorni', case when ritmo > 0 then greatest(0, floor(quantita / ritmo))::int end,
             'da_stampare', greatest(0, ceil(ritmo * 7 * 1.1)::int + coalesce(soglia, 0) - quantita),
             'file', case when coalesce(pezzi_file, 0) > 0
                          then ceil(greatest(0, ceil(ritmo * 7 * 1.1)::int + coalesce(soglia, 0) - quantita)::numeric / pezzi_file)::int end))
      from calc), '{}'::jsonb));
end;
$$;

-- ── 6. Concorrenti ──
create table if not exists brand_concorrenti (
  id          uuid primary key default gen_random_uuid(),
  store_id    text not null references shopify_stores(id) on delete cascade,
  nome        text not null,                 -- come lo chiamiamo noi
  pagina_id   text,                          -- ID della Pagina Facebook (più preciso)
  ricerca     text,                          -- parole da cercare nella libreria inserzioni, se manca la pagina
  attivo      boolean not null default true,
  creato_at   timestamptz not null default now()
);
create table if not exists brand_concorrenti_report (
  store_id    text not null references shopify_stores(id) on delete cascade,
  settimana   date not null,                 -- lunedì della settimana
  dati        jsonb not null,                -- inserzioni lette per concorrente
  sintesi     text,
  spunti      jsonb,                         -- [{ titolo, testo, concorrente }]
  errore      text,
  creato_at   timestamptz not null default now(),
  primary key (store_id, settimana)
);
alter table brand_concorrenti enable row level security;
alter table brand_concorrenti_report enable row level security;
drop policy if exists "Economia legge concorrenti" on brand_concorrenti;
create policy "Economia legge concorrenti" on brand_concorrenti for select to authenticated using (app_can_view_economics());
drop policy if exists "Economia legge report concorrenti" on brand_concorrenti_report;
create policy "Economia legge report concorrenti" on brand_concorrenti_report for select to authenticated using (app_can_view_economics());
revoke all on brand_concorrenti, brand_concorrenti_report from anon, authenticated;
grant select on brand_concorrenti, brand_concorrenti_report to authenticated;

-- Aggiunge, cambia o toglie un concorrente (admin)
create or replace function tc_concorrente_salva(p_store text, p_id uuid, p_campi jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid := p_id;
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  if p_campi ? 'togli' then delete from brand_concorrenti where id = p_id and store_id = p_store; return jsonb_build_object('success', true); end if;
  if coalesce(trim(p_campi->>'nome'), '') = '' then return jsonb_build_object('success', false, 'error', 'Scrivi il nome'); end if;
  if coalesce(trim(p_campi->>'pagina_id'), '') = '' and coalesce(trim(p_campi->>'ricerca'), '') = '' then
    return jsonb_build_object('success', false, 'error', 'Serve l''ID della Pagina Facebook o le parole da cercare');
  end if;
  if v_id is null then
    insert into brand_concorrenti (store_id, nome, pagina_id, ricerca)
    values (p_store, trim(p_campi->>'nome'), nullif(regexp_replace(coalesce(p_campi->>'pagina_id', ''), '\D', '', 'g'), ''), nullif(trim(p_campi->>'ricerca'), ''))
    returning id into v_id;
  else
    update brand_concorrenti set nome = trim(p_campi->>'nome'),
      pagina_id = nullif(regexp_replace(coalesce(p_campi->>'pagina_id', ''), '\D', '', 'g'), ''), ricerca = nullif(trim(p_campi->>'ricerca'), '')
     where id = v_id and store_id = p_store;
  end if;
  return jsonb_build_object('success', true, 'id', v_id);
end;
$$;

-- Ogni lunedì alle 01:30 (Roma): report concorrenti di tutti i negozi
create or replace function _tc_concorrenti_call() returns void language plpgsql security definer set search_path = public as $$
declare v_key text;
begin
  if extract(hour from now() at time zone 'Europe/Rome') <> 1 or extract(isodow from now() at time zone 'Europe/Rome') <> 1 then return; end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'shopify_sync_key';
  perform net.http_post(
    url := 'https://gdtlpyowpbwetnovxget.supabase.co/functions/v1/concorrenti',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-key', v_key),
    body := '{}'::jsonb, timeout_milliseconds := 300000);
end;
$$;
select cron.unschedule('concorrenti') where exists (select 1 from cron.job where jobname = 'concorrenti');
select cron.schedule('concorrenti', '30 23,0 * * 0,1', 'select _tc_concorrenti_call()');

revoke execute on function tc_clienti_ritorno_candidati(text, int, int), tc_clienti_ritorno_lista(text), tc_stampe_previsione(text),
  tc_concorrente_salva(text, uuid, jsonb), _tc_concorrenti_call() from public, anon;
grant execute on function tc_clienti_ritorno_candidati(text, int, int), tc_clienti_ritorno_lista(text), tc_stampe_previsione(text),
  tc_concorrente_salva(text, uuid, jsonb) to authenticated;

-- Chiave della Libreria inserzioni di Meta: token di una persona con l'identità confermata (quella delle ADV,
-- di un utente di sistema, non è accettata). Dura 60 giorni: l'edge function concorrenti la rinnova da sola.
-- Nessuno la legge dalla pagina: niente policy.
create table if not exists meta_token (
  nome      text primary key,
  token     text not null,
  scade_at  timestamptz,
  aggiornato_at timestamptz not null default now()
);
alter table meta_token enable row level security;
revoke all on meta_token from anon, authenticated;
