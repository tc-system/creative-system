-- ════════════════════════════════════════════════════════
-- T&C Factory — DTF → Report dal 9 ottobre 2026 (2026-12-13)
-- Prima di quel giorno il gestionale non registrava i file DTF degli ordini stampati: c'era solo il calendario
-- del conto terzi (K1, Giampiero… dal 2023) e il report mostrava quelli come se fossero tutto lo stampato.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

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
  -- Dal 9 ottobre 2026: da quel giorno il gestionale registra i file DTF degli ordini stampati.
  -- Prima c'è solo il calendario del conto terzi (dal 2023), che da solo darebbe un totale falso: resta in Conto terzi.
  tutto0 as (
    select mese, 'ordini' tipo, metri from ordini where mese ~ '^\d{4}-\d{2}$' and metri > 0
    union all select to_char(giorno, 'YYYY-MM'), 'terzi', coalesce(metri, 0) from dtf_entries where coalesce(metri, 0) > 0 and giorno >= date '2026-10-09'
    union all select to_char(giorno, 'YYYY-MM'), case tipo when 'negozio' then 'negozi' when 'ristampa' then 'ristampe' else 'cartelle' end, metri from dtf_stampe
  ),
  tutto as (select * from tutto0 where mese >= '2026-10')
  select coalesce(jsonb_agg(r order by r->>'mese' desc), '[]'::jsonb) from (
    select jsonb_build_object('mese', mese,
      'ordini',   round(sum(metri) filter (where tipo = 'ordini'), 2),
      'terzi',    round(sum(metri) filter (where tipo = 'terzi'), 2),
      'negozi',   round(sum(metri) filter (where tipo = 'negozi'), 2),
      'cartelle', round(sum(metri) filter (where tipo = 'cartelle'), 2),
      'ristampe', round(sum(metri) filter (where tipo = 'ristampe'), 2),
      'totale',   round(sum(metri), 2)) r
    from tutto group by mese
  ) m;
$$;
grant execute on function tc_dtf_report() to authenticated;
