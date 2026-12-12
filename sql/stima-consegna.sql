-- ════════════════════════════════════════════════════════
-- T&C Factory — Stima dei tempi di consegna GLS per provincia (per il cervello)
--
--   tc_stima_consegna(p_province text[]) → { "<PROVINCIA>": { consegne, media_gg, meta_entro_gg, nove_su_dieci_entro_gg } }
--   Dalle spedizioni GLS consegnate negli ultimi 90 giorni, tutti i negozi insieme: giorni lavorativi dalla
--   partenza alla consegna (tc_giorni_lavorativi: sabato, domenica e festivi esclusi). Province con meno di
--   10 consegne restano fuori: la stima non sarebbe affidabile.
--   Solo per le funzioni del server (service role). Si può rieseguire.
-- ════════════════════════════════════════════════════════

create or replace function tc_stima_consegna(p_province text[])
returns jsonb security definer set search_path = public language sql stable as $$
  with c as (
    select upper(trim(o.indirizzo->>'provincia')) as provincia,
           tc_giorni_lavorativi((s.spedito_at at time zone 'Europe/Rome')::date, (s.consegnata_at at time zone 'Europe/Rome')::date) as gg
      from spedizioni_tracking s
      join shopify_orders o on o.id = s.ordine_id
     where s.consegnata_at is not null and s.spedito_at is not null
       and s.spedito_at > now() - interval '90 days'
       and upper(trim(o.indirizzo->>'provincia')) = any (select upper(trim(x)) from unnest(p_province) x)
  )
  select coalesce(jsonb_object_agg(provincia, jsonb_build_object(
           'consegne', n, 'media_gg', media, 'meta_entro_gg', meta, 'nove_su_dieci_entro_gg', p90)), '{}'::jsonb)
    from (
      select provincia, count(*) n, round(avg(gg), 1) media,
             percentile_disc(0.5) within group (order by gg) meta,
             percentile_disc(0.9) within group (order by gg) p90
        from c where gg >= 0 group by 1 having count(*) >= 10
    ) t;
$$;

revoke execute on function tc_stima_consegna(text[]) from public, anon, authenticated;
