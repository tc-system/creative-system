-- ════════════════════════════════════════════════════════
-- T&C Factory — DDT (documenti di trasporto) dal modulo d'ordine
--
-- Numerazione progressiva per anno, assegnata qui dentro (lock per anno) così due persone che
-- creano un DDT nello stesso momento non prendono mai lo stesso numero.
-- dati = copia di tutto ciò che è stampato (mittente, destinatario, righe, causale, colli…):
-- la ristampa è identica anche se poi cambiano l'ordine o l'anagrafica.
-- Leggere e creare: staff. Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists public.ddt (
  id         uuid primary key default gen_random_uuid(),
  anno       int  not null,
  numero     int  not null,
  data       date not null,
  order_id   text,
  dati       jsonb not null default '{}'::jsonb,
  creato_da  text,
  created_at timestamptz not null default now(),
  unique (anno, numero)
);
create index if not exists ddt_order_idx on public.ddt (order_id);

alter table public.ddt enable row level security;
drop policy if exists ddt_legge on public.ddt;
create policy ddt_legge on public.ddt for select to authenticated using (app_is_staff());
revoke all on public.ddt from anon, authenticated;
grant select on public.ddt to authenticated;

-- Crea il DDT col numero successivo dell'anno della data
create or replace function tc_ddt_crea(p_order_id text, p_data date, p_dati jsonb, p_creato_da text default null)
returns public.ddt
security definer set search_path = public language plpgsql as $$
declare
  v_anno int := extract(year from coalesce(p_data, current_date))::int;
  v_num  int;
  v_riga public.ddt;
begin
  if not app_is_staff() then raise exception 'Non autorizzato'; end if;
  perform pg_advisory_xact_lock(hashtext('tc_ddt'), v_anno);
  select coalesce(max(numero), 0) + 1 into v_num from public.ddt where anno = v_anno;
  insert into public.ddt (anno, numero, data, order_id, dati, creato_da)
  values (v_anno, v_num, coalesce(p_data, current_date), nullif(p_order_id, ''), coalesce(p_dati, '{}'::jsonb), p_creato_da)
  returning * into v_riga;
  return v_riga;
end $$;
revoke execute on function tc_ddt_crea(text, date, jsonb, text) from public, anon;
grant  execute on function tc_ddt_crea(text, date, jsonb, text) to authenticated;
