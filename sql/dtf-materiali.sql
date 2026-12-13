-- ════════════════════════════════════════════════════════
-- T&C Factory — DTF → Scorte: storico delle quantità e metri stampati per giorno (2026-12-13)
-- • dtf_materiali_log: ogni cambio di quantità (rotoli, inchiostri, liquido) con la differenza.
--   I cali sono i consumi; gli aumenti sono i riordini.
-- • tc_dtf_metri_giorni(p_dal): metri stampati giorno per giorno (stesse fonti del Report).
-- Il gestionale (js/dtf-file.js) impara da qui quanto si consuma ogni metro e prevede quando riordinare.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists dtf_materiali_log (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  materiale text not null,
  quantita numeric not null,
  delta numeric not null,
  utente text
);
create index if not exists dtf_materiali_log_at on dtf_materiali_log (materiale, at);
alter table dtf_materiali_log enable row level security;
drop policy if exists "Staff legge dtf_materiali_log" on dtf_materiali_log;
drop policy if exists "Staff inserisce dtf_materiali_log" on dtf_materiali_log;
create policy "Staff legge dtf_materiali_log"     on dtf_materiali_log for select to authenticated using (app_is_staff());
create policy "Staff inserisce dtf_materiali_log" on dtf_materiali_log for insert to authenticated with check (app_is_staff());

create or replace function tc_dtf_metri_giorni(p_dal date)
returns jsonb language sql stable security invoker set search_path = public as $$
  with ordini as (
    select nullif(left(coalesce(
             case when jsonb_typeof(o.stages->'mezzo:dtfPronti') = 'object' then o.stages->'mezzo:dtfPronti'->>'date' end,
             case when (o.stages->'dtfPronti'->>'done')::boolean then o.stages->'dtfPronti'->>'date' end), 10), '') giorno,
           (select coalesce(sum(case when (x->>'metri') ~ '^[0-9.]+$' then (x->>'metri')::numeric end), 0)
              from jsonb_array_elements(case when jsonb_typeof(o.dtf_items) = 'array' then o.dtf_items else '[]'::jsonb end) x) metri
      from orders o where o.deleted_at is null
  ),
  tutto as (
    select giorno::date giorno, metri from ordini where giorno ~ '^\d{4}-\d{2}-\d{2}$' and metri > 0
    union all select giorno, coalesce(metri, 0) from dtf_entries where coalesce(metri, 0) > 0
    union all select giorno, metri from dtf_stampe
  )
  select coalesce(jsonb_agg(jsonb_build_object('giorno', giorno, 'metri', m) order by giorno), '[]'::jsonb)
    from (select giorno, round(sum(metri), 2) m from tutto where giorno >= p_dal group by giorno) g;
$$;
grant execute on function tc_dtf_metri_giorni(date) to authenticated;
