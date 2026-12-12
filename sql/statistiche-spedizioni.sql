-- ════════════════════════════════════════════════════════
-- T&C Factory — Statistiche delle spedizioni GLS (2026-12-12)
--   Per il Centro di controllo → Spedizioni: per negozio e per provincia, sulle spedizioni partite
--   nel periodo. Giorni di consegna in giorni lavorativi (tc_giorni_lavorativi: sabato, domenica e
--   festivi esclusi) dal giorno di spedizione al giorno di consegna. Dallo storico GLS: giacenze
--   (codice 66), consegne fallite (1, 7, 68), rientri al mittente (29). Solo admin. Si può rieseguire.
-- ════════════════════════════════════════════════════════
create or replace function tc_statistiche_spedizioni(p_dal date, p_al date)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare v_da timestamptz := p_dal::timestamp at time zone 'Europe/Rome';
        v_a  timestamptz := (p_al + 1)::timestamp at time zone 'Europe/Rome';
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  if p_al - p_dal > 92 then return jsonb_build_object('success', false, 'error', 'Al massimo tre mesi'); end if;
  return (
    with base as (
      select s.store_id, s.numero, s.stato,
             upper(nullif(trim(o.indirizzo->>'provincia'), '')) provincia,
             case when s.consegnata_at is not null then tc_giorni_lavorativi(
               (s.spedito_at at time zone 'Europe/Rome')::date, (s.consegnata_at at time zone 'Europe/Rome')::date) end gg,
             exists (select 1 from jsonb_array_elements(coalesce(s.eventi, '[]')) e where e->>'codice' = '66'
                      or e->>'stato' ~* 'giacenza|attesa di istruzioni') giacenza,
             exists (select 1 from jsonb_array_elements(coalesce(s.eventi, '[]')) e where e->>'codice' in ('1', '7', '68')
                      or e->>'stato' ~* 'indirizzo errato|consegna non riuscita|tentativo di consegna') fallita,
             exists (select 1 from jsonb_array_elements(coalesce(s.eventi, '[]')) e where e->>'codice' = '29'
                      or e->>'stato' ~* 'restituito la spedizione al mittente') rientro,
             s.numero like 'LU86%' and s.consegnata_at is null and jsonb_array_length(coalesce(s.eventi, '[]')) = 0 lu86_ferma
        from spedizioni_tracking s
        left join shopify_orders o on o.id = s.ordine_id
       where s.spedito_at >= v_da and s.spedito_at < v_a
    ),
    riga as (
      select count(*) spedite, count(gg) consegnate,
             count(*) filter (where gg is null and stato not in ('consegnata')) aperte,
             round(avg(gg)::numeric, 1) media_gg,
             percentile_disc(0.5) within group (order by gg) mediana_gg,
             count(*) filter (where gg <= 1) entro1, count(*) filter (where gg = 2) in2,
             count(*) filter (where gg = 3) in3, count(*) filter (where gg > 3) oltre3,
             count(*) filter (where giacenza) giacenze, count(*) filter (where fallita) fallite,
             count(*) filter (where rientro) rientri, count(*) filter (where lu86_ferma) lu86_ferme
        from base
    )
    select jsonb_build_object(
      'success', true, 'dal', p_dal, 'al', p_al,
      'totale', (select to_jsonb(r) from riga r),
      'negozi', coalesce((select jsonb_agg(x order by x.spedite desc) from (
          select b.store_id, coalesce(st.nome, b.store_id) nome, count(*) spedite, count(gg) consegnate,
                 round(avg(gg)::numeric, 1) media_gg, percentile_disc(0.5) within group (order by gg) mediana_gg,
                 count(*) filter (where gg <= 1) entro1, count(*) filter (where gg = 2) in2,
                 count(*) filter (where gg = 3) in3, count(*) filter (where gg > 3) oltre3,
                 count(*) filter (where giacenza) giacenze, count(*) filter (where fallita) fallite,
                 count(*) filter (where rientro) rientri, count(*) filter (where lu86_ferma) lu86_ferme
            from base b left join shopify_stores st on st.id = b.store_id
           group by b.store_id, st.nome) x), '[]'),
      'province', coalesce((select jsonb_agg(x order by x.spedite desc, x.provincia) from (
          select coalesce(provincia, '?') provincia, count(*) spedite, count(gg) consegnate,
                 round(avg(gg)::numeric, 1) media_gg, percentile_disc(0.5) within group (order by gg) mediana_gg,
                 percentile_disc(0.9) within group (order by gg) p90_gg,
                 count(*) filter (where giacenza) giacenze, count(*) filter (where fallita) fallite
            from base group by coalesce(provincia, '?')) x), '[]')
    )
  );
end $$;
revoke execute on function tc_statistiche_spedizioni(date, date) from public, anon;
grant execute on function tc_statistiche_spedizioni(date, date) to authenticated;
