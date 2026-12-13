-- ════════════════════════════════════════════════════════
-- T&C Factory — DTF-FILE → Report: metri stampati ogni mese e in totale (2026-12-13)
-- Da dove vengono i metri:
--   • Ordini:       dtf_items degli ordini, nel giorno in cui sono segnati stampati (giallo «Stampa», o verde DTF)
--   • Conto terzi:  dtf_entries (calendario del conto terzi)
--   • Negozi:       cartella fissa dei negozi in 1. Stampare (es. «1 - Ordini sito»): quando i metri calano,
--                   i file sono stati stampati e spostati → riga in dtf_stampe (trigger su dtf_cartella_stato).
--                   Si conta da oggi: prima non era registrato da nessuna parte.
--   • Cartelle senza ordine: tasto «Stampata» → riga in dtf_stampe (dal gestionale, js/dtf.js)
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists dtf_stampe (
  id uuid primary key default gen_random_uuid(),
  giorno date not null default tc_oggi(),
  tipo text not null check (tipo in ('negozio', 'cartella')),
  nome text,
  metri numeric not null default 0,
  files int,
  created_at timestamptz not null default now()
);
create index if not exists dtf_stampe_giorno on dtf_stampe (giorno);

alter table dtf_stampe enable row level security;
drop policy if exists "Staff legge dtf_stampe" on dtf_stampe;
drop policy if exists "Staff inserisce dtf_stampe" on dtf_stampe;
create policy "Staff legge dtf_stampe"     on dtf_stampe for select to authenticated using (app_is_staff());
create policy "Staff inserisce dtf_stampe" on dtf_stampe for insert to authenticated with check (app_is_staff());

-- Negozi: confronta la lettura nuova della cartella con quella di prima
create or replace function _tc_dtf_stampe_negozi() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    insert into dtf_stampe (tipo, nome, metri, files)
    select 'negozio', o->>'nome',
           round(coalesce((o->>'metri')::numeric, 0) - coalesce((n->>'metri')::numeric, 0), 2),
           greatest(coalesce((o->>'files')::int, 0) - coalesce((n->>'files')::int, 0), 0)
      from jsonb_array_elements(coalesce(old.value->'cartelle', '[]'::jsonb)) o
      left join lateral (select x from jsonb_array_elements(coalesce(new.value->'cartelle', '[]'::jsonb)) x
                          where x->>'nome' = o->>'nome' limit 1) nn(n) on true
     where o->>'negozio' is not null
       and coalesce((o->>'metri')::numeric, 0) - coalesce((n->>'metri')::numeric, 0) >= 0.01;
  exception when others then null;   -- il report non deve mai bloccare la lettura della cartella
  end;
  return new;
end;
$$;

drop trigger if exists dtf_stampe_negozi on app_settings;
create trigger dtf_stampe_negozi after update on app_settings
  for each row when (new.key = 'dtf_cartella_stato' and new.value is distinct from old.value)
  execute function _tc_dtf_stampe_negozi();

-- Metri per mese e per provenienza
create or replace function tc_dtf_report()
returns jsonb language sql stable security invoker set search_path = public as $$
  with ordini as (
    select left(coalesce(
             case when jsonb_typeof(o.stages->'mezzo:dtfPronti') = 'object' then o.stages->'mezzo:dtfPronti'->>'date' end,
             case when (o.stages->'dtfPronti'->>'done')::boolean then o.stages->'dtfPronti'->>'date' end), 7) mese,
           (select coalesce(sum(case when (x->>'metri') ~ '^[0-9.]+$' then (x->>'metri')::numeric end), 0)
              from jsonb_array_elements(case when jsonb_typeof(o.dtf_items) = 'array' then o.dtf_items else '[]'::jsonb end) x) metri
      from orders o
     where o.deleted_at is null
  ),
  tutto as (
    select mese, 'ordini' tipo, metri from ordini where mese ~ '^\d{4}-\d{2}$' and metri > 0
    union all select to_char(giorno, 'YYYY-MM'), 'terzi', coalesce(metri, 0) from dtf_entries where coalesce(metri, 0) > 0
    union all select to_char(giorno, 'YYYY-MM'), case when tipo = 'negozio' then 'negozi' else 'cartelle' end, metri from dtf_stampe
  )
  select coalesce(jsonb_agg(r order by r->>'mese' desc), '[]'::jsonb) from (
    select jsonb_build_object('mese', mese,
      'ordini',   round(sum(metri) filter (where tipo = 'ordini'), 2),
      'terzi',    round(sum(metri) filter (where tipo = 'terzi'), 2),
      'negozi',   round(sum(metri) filter (where tipo = 'negozi'), 2),
      'cartelle', round(sum(metri) filter (where tipo = 'cartelle'), 2),
      'totale',   round(sum(metri), 2)) r
    from tutto group by mese
  ) m;
$$;
grant execute on function tc_dtf_report() to authenticated;
