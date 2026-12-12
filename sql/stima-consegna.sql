-- ════════════════════════════════════════════════════════
-- T&C Factory — Stima dei tempi di consegna GLS per provincia (per il cervello)
--
--   tc_stima_consegna(p_province text[]) → { "<PROVINCIA>": { consegne, media_gg, meta_entro_gg, nove_su_dieci_entro_gg,
--                                                              fonte: 'provincia' | 'vicine', vicine: [...] } }
--   Dalle spedizioni GLS consegnate negli ultimi 90 giorni, tutti i negozi insieme: giorni lavorativi dalla
--   partenza alla consegna (tc_giorni_lavorativi: sabato, domenica e festivi esclusi).
--   Con almeno 10 consegne nella provincia si usa la provincia; con meno, la provincia insieme alle più vicine
--   sulla stessa terra (province_it: continente, Sicilia, Sardegna) finché le consegne sono almeno 10.
--   Esegui prima sql/province-vicine.sql. Solo per le funzioni del server (service role). Si può rieseguire.
-- ════════════════════════════════════════════════════════

create or replace function tc_stima_consegna(p_province text[])
returns jsonb security definer set search_path = public language plpgsql volatile as $$
declare
  v_ris jsonb := '{}'::jsonb;
  v_p text;
  v_gruppo text[];
  v_stat jsonb;
begin
  create temp table if not exists _tc_consegne (provincia text, gg int) on commit drop;
  truncate _tc_consegne;
  insert into _tc_consegne
    select upper(trim(o.indirizzo->>'provincia')),
           tc_giorni_lavorativi((s.spedito_at at time zone 'Europe/Rome')::date, (s.consegnata_at at time zone 'Europe/Rome')::date)
      from spedizioni_tracking s
      join shopify_orders o on o.id = s.ordine_id
     where s.consegnata_at is not null and s.spedito_at is not null
       and s.spedito_at > now() - interval '90 days'
       and coalesce(o.indirizzo->>'paese', 'IT') = 'IT';
  delete from _tc_consegne where gg is null or gg < 0;

  foreach v_p in array (select array_agg(distinct upper(trim(x))) from unnest(p_province) x where coalesce(trim(x), '') <> '') loop
    if (select count(*) from _tc_consegne where provincia = v_p) >= 10 then
      v_gruppo := array[v_p];
    else
      -- province della stessa terra in ordine di distanza dal capoluogo, fino ad avere almeno 10 consegne
      select array_agg(provincia order by dist) into v_gruppo from (
        select v.provincia, v.dist, sum(v.n) over (order by v.dist rows unbounded preceding) - v.n as prima
          from (
            select q.provincia, (select count(*) from _tc_consegne c where c.provincia = q.provincia) as n,
                   sqrt(power(q.lat - p.lat, 2) + power((q.lon - p.lon) * cos(radians(p.lat)), 2)) as dist
              from province_it p join province_it q on q.terra = p.terra
             where p.provincia = v_p
          ) v
      ) w where prima < 10;
    end if;
    if v_gruppo is null then continue; end if;
    select case when count(*) >= 10 then jsonb_build_object(
             'consegne', count(*), 'media_gg', round(avg(gg), 1),
             'meta_entro_gg', percentile_disc(0.5) within group (order by gg),
             'nove_su_dieci_entro_gg', percentile_disc(0.9) within group (order by gg),
             'fonte', case when array_length(v_gruppo, 1) = 1 then 'provincia' else 'vicine' end,
             'vicine', to_jsonb(v_gruppo[2:])) end
      into v_stat from _tc_consegne where provincia = any (v_gruppo);
    if v_stat is not null then v_ris := v_ris || jsonb_build_object(v_p, v_stat); end if;
  end loop;
  return v_ris;
end $$;

revoke execute on function tc_stima_consegna(text[]) from public, anon, authenticated;
