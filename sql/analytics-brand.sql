-- ════════════════════════════════════════════════════════
-- T&C Factory — Brand → Analytics: vendite ed evasione di un negozio Shopify, mese per mese
--
--   tc_brand_analytics(p_store, p_anno) → jsonb con l'anno scelto e quello prima (per i confronti):
--     mesi      12 mesi × 2 anni: ordini, annullati, vendite nette/lorde/rimborsi (come «Vendite totali»
--               di Shopify: i movimenti di shopify_orders.vendite, ognuno nel suo giorno, come i Corrispettivi),
--               articoli, clienti, nuovi clienti, evasione (ore lavorative dall'ordine alla spedizione,
--               dalla data del primo tracking dell'ordine), consegna GLS, giacenze
--     giorni    vendite giorno per giorno dei due anni (per l'andamento cumulato)
--     ore       ordini per giorno della settimana × ora (ora italiana) dell'anno
--     prodotti, province, paesi, spedizione, pagamento: classifiche dell'anno
--   p_mese (1-12): classifiche, ore e clienti di quel mese, più «giorni_dett»: gli stessi numeri dei mesi
--               giorno per giorno (per data dell'ordine; vendite per giorno del movimento)
--   Giorni lavorativi con tc_giorni_lavorativi (sabato, domenica e festivi esclusi).
-- Vede i numeri chi ha la gestione economica. Si può rieseguire.
-- ════════════════════════════════════════════════════════

-- Prima versione senza il mese
drop function if exists tc_brand_analytics(text, int);

create or replace function tc_brand_analytics(p_store text, p_anno int, p_mese int default null)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare
  v_da  date := make_date(p_anno - 1, 1, 1);
  v_a   date := make_date(p_anno + 1, 1, 1);
  v_ris jsonb;
begin
  if not app_can_view_economics() then return jsonb_build_object('success', false, 'error', 'Serve la gestione economica'); end if;

  with o as (
    select o.id, o.numero, o.annullato_at is not null as annullato, o.totale, o.vendite, o.righe, o.indirizzo,
           o.spedizione, o.pagamento, o.stato_evasione, o.stato_pagamento,
           (o.creato_at at time zone 'Europe/Rome') as creato,
           coalesce(nullif(lower(trim(o.email)), ''), nullif(o.telefono_cifre, ''), o.id::text) as cliente,
           (select min((t->>'at')::timestamptz) from jsonb_array_elements(coalesce(o.tracking, '[]'::jsonb)) t where t->>'at' is not null) as spedito_at
      from shopify_orders o
     where o.store_id = p_store
  ),
  -- primo ordine di ogni cliente nel negozio (per «nuovi» e «di ritorno»)
  primo as (select cliente, min(creato) as primo from o where not annullato group by 1),
  oa as (
    select o.*, extract(year from o.creato)::int as anno, extract(month from o.creato)::int as mese,
           date_trunc('month', p.primo) = date_trunc('month', o.creato) as nuovo,
           case when o.spedito_at is not null then tc_giorni_lavorativi(o.creato::date, (o.spedito_at at time zone 'Europe/Rome')::date) end as gg_evasione,
           extract(epoch from (o.spedito_at - (o.creato at time zone 'Europe/Rome'))) / 3600 as ore_evasione,
           s.consegnata_at, s.stato as stato_gls, s.eventi,
           case when s.consegnata_at is not null and s.spedito_at is not null
                then tc_giorni_lavorativi((s.spedito_at at time zone 'Europe/Rome')::date, (s.consegnata_at at time zone 'Europe/Rome')::date) end as gg_consegna,
           coalesce((select sum(coalesce((r->>'qnt')::int, 1)) from jsonb_array_elements(coalesce(o.righe, '[]'::jsonb)) r), 0) as articoli
      from o
      left join primo p using (cliente)
      left join lateral (select st.* from spedizioni_tracking st where st.ordine_id = o.id order by st.spedito_at limit 1) s on true
     where o.creato >= v_da and o.creato < v_a
  ),
  -- movimenti di vendita (vendita, modifiche, rimborsi, annulli) nel loro giorno; ordini non ancora letti: il totale
  mov as (
    select ((v->>'at')::timestamptz at time zone 'Europe/Rome')::date as giorno, (v->>'importo')::numeric as importo
      from o, jsonb_array_elements(o.vendite) v
     where o.vendite is not null
    union all
    select o.creato::date, o.totale from o where o.vendite is null and not o.annullato
  ),
  movf as (select * from mov where giorno >= v_da and giorno < v_a),
  vend_mese as (
    select extract(year from giorno)::int as anno, extract(month from giorno)::int as mese,
           sum(importo) as netto, sum(importo) filter (where importo > 0) as lordo, -sum(importo) filter (where importo < 0) as rimborsi
      from movf group by 1, 2
  ),
  ord_mese as (
    select anno, mese,
           count(*) as ordini,
           count(*) filter (where annullato) as annullati,
           sum(articoli) filter (where not annullato) as articoli,
           count(distinct cliente) filter (where not annullato) as clienti,
           count(distinct cliente) filter (where not annullato and nuovo) as nuovi,
           count(*) filter (where not annullato and stato_pagamento in ('REFUNDED', 'PARTIALLY_REFUNDED')) as rimborsati,
           -- evasione
           count(*) filter (where not annullato and stato_evasione <> 'FULFILLMENT_NOT_REQUIRED') as da_evadere,
           count(*) filter (where not annullato and spedito_at is not null) as spediti,
           count(*) filter (where not annullato and gg_evasione = 0) as ev0,
           count(*) filter (where not annullato and gg_evasione = 1) as ev1,
           count(*) filter (where not annullato and gg_evasione = 2) as ev2,
           count(*) filter (where not annullato and gg_evasione >= 3) as ev3,
           count(*) filter (where not annullato and spedito_at is null and stato_evasione in ('UNFULFILLED', 'PARTIALLY_FULFILLED')) as non_spediti,
           round(avg(gg_evasione) filter (where not annullato), 2) as media_evasione,
           round((percentile_cont(0.5) within group (order by ore_evasione) filter (where not annullato and ore_evasione >= 0))::numeric, 1) as mediana_ore,
           -- consegna GLS
           count(*) filter (where consegnata_at is not null) as consegnati,
           round(avg(gg_consegna), 2) as media_consegna,
           count(*) filter (where exists (select 1 from jsonb_array_elements(coalesce(eventi, '[]')) e
                     where e->>'codice' = '66' or e->>'stato' ~* 'giacenza|attesa di istruzioni')) as giacenze
      from oa group by 1, 2
  ),
  ord_giorno as (
    select creato::date as g,
           count(*) as ordini,
           count(*) filter (where annullato) as annullati,
           sum(articoli) filter (where not annullato) as articoli,
           count(distinct cliente) filter (where not annullato) as clienti,
           count(distinct cliente) filter (where not annullato and nuovo) as nuovi,
           count(*) filter (where not annullato and stato_pagamento in ('REFUNDED', 'PARTIALLY_REFUNDED')) as rimborsati,
           -- evasione
           count(*) filter (where not annullato and stato_evasione <> 'FULFILLMENT_NOT_REQUIRED') as da_evadere,
           count(*) filter (where not annullato and spedito_at is not null) as spediti,
           count(*) filter (where not annullato and gg_evasione = 0) as ev0,
           count(*) filter (where not annullato and gg_evasione = 1) as ev1,
           count(*) filter (where not annullato and gg_evasione = 2) as ev2,
           count(*) filter (where not annullato and gg_evasione >= 3) as ev3,
           count(*) filter (where not annullato and spedito_at is null and stato_evasione in ('UNFULFILLED', 'PARTIALLY_FULFILLED')) as non_spediti,
           round(avg(gg_evasione) filter (where not annullato), 2) as media_evasione,
           round((percentile_cont(0.5) within group (order by ore_evasione) filter (where not annullato and ore_evasione >= 0))::numeric, 1) as mediana_ore,
           -- consegna GLS
           count(*) filter (where consegnata_at is not null) as consegnati,
           round(avg(gg_consegna), 2) as media_consegna,
           count(*) filter (where exists (select 1 from jsonb_array_elements(coalesce(eventi, '[]')) e
                     where e->>'codice' = '66' or e->>'stato' ~* 'giacenza|attesa di istruzioni')) as giacenze
      from oa where anno = p_anno and mese = p_mese group by 1
  ),
  vend_giorno as (
    select giorno as g, sum(importo) as netto, sum(importo) filter (where importo > 0) as lordo, -sum(importo) filter (where importo < 0) as rimborsi
      from movf where extract(year from giorno) = p_anno and extract(month from giorno) = p_mese group by 1
  ),
  mesi as (
    select a.anno, m.mese, coalesce(om.ordini, 0) as ordini, coalesce(om.annullati, 0) as annullati,
           round(coalesce(vm.netto, 0), 2) as netto, round(coalesce(vm.lordo, 0), 2) as lordo, round(coalesce(vm.rimborsi, 0), 2) as rimborsi,
           coalesce(om.articoli, 0) as articoli, coalesce(om.clienti, 0) as clienti, coalesce(om.nuovi, 0) as nuovi,
           coalesce(om.rimborsati, 0) as rimborsati, coalesce(om.da_evadere, 0) as da_evadere, coalesce(om.spediti, 0) as spediti,
           coalesce(om.ev0, 0) as ev0, coalesce(om.ev1, 0) as ev1, coalesce(om.ev2, 0) as ev2, coalesce(om.ev3, 0) as ev3,
           coalesce(om.non_spediti, 0) as non_spediti, om.media_evasione, om.mediana_ore,
           coalesce(om.consegnati, 0) as consegnati, om.media_consegna, coalesce(om.giacenze, 0) as giacenze
      from (values (p_anno - 1), (p_anno)) a(anno)
      cross join generate_series(1, 12) m(mese)
      left join ord_mese om on om.anno = a.anno and om.mese = m.mese
      left join vend_mese vm on vm.anno = a.anno and vm.mese = m.mese
  ),
  cur as (select * from oa where anno = p_anno and (p_mese is null or mese = p_mese) and not annullato)
  select jsonb_build_object(
    'success', true,
    'anno', p_anno,
    'mese', p_mese,
    'giorni_dett', case when p_mese is null then null else (
      select coalesce(jsonb_agg(jsonb_build_object(
        'giorno', extract(day from x.g)::int, 'ordini', coalesce(og.ordini, 0), 'annullati', coalesce(og.annullati, 0),
        'netto', round(coalesce(vg.netto, 0), 2), 'lordo', round(coalesce(vg.lordo, 0), 2), 'rimborsi', round(coalesce(vg.rimborsi, 0), 2),
        'articoli', coalesce(og.articoli, 0), 'clienti', coalesce(og.clienti, 0), 'nuovi', coalesce(og.nuovi, 0),
        'spediti', coalesce(og.spediti, 0), 'ev0', coalesce(og.ev0, 0), 'ev1', coalesce(og.ev1, 0), 'ev2', coalesce(og.ev2, 0), 'ev3', coalesce(og.ev3, 0),
        'non_spediti', coalesce(og.non_spediti, 0), 'media_evasione', og.media_evasione, 'mediana_ore', og.mediana_ore,
        'consegnati', coalesce(og.consegnati, 0), 'media_consegna', og.media_consegna, 'giacenze', coalesce(og.giacenze, 0)) order by x.g), '[]'::jsonb)
        from generate_series(make_date(p_anno, p_mese, 1), (make_date(p_anno, p_mese, 1) + interval '1 month - 1 day')::date, interval '1 day') x(g)
        left join ord_giorno og on og.g = x.g::date
        left join vend_giorno vg on vg.g = x.g::date) end,
    'oggi', (now() at time zone 'Europe/Rome')::date,
    'dal', (select min(creato)::date from o),
    'anni', (select coalesce(jsonb_agg(distinct extract(year from creato)::int order by extract(year from creato)::int), '[]'::jsonb) from o),
    'mesi', (select jsonb_agg(to_jsonb(m) order by m.anno, m.mese) from mesi m),
    'giorni', (select coalesce(jsonb_agg(jsonb_build_array(giorno, round(s, 2)) order by giorno), '[]'::jsonb)
                 from (select giorno, sum(importo) s from movf group by 1) g),
    'giorni_ordini', (select coalesce(jsonb_agg(jsonb_build_array(g, n) order by g), '[]'::jsonb)
                 from (select creato::date g, count(*) n from oa where not annullato group by 1) x),
    'ore', (select coalesce(jsonb_agg(jsonb_build_array(d, h, n)), '[]'::jsonb)
              from (select extract(isodow from creato)::int d, extract(hour from creato)::int h, count(*) n from cur group by 1, 2) x),
    'prodotti', (select coalesce(jsonb_agg(jsonb_build_object('titolo', titolo, 'qnt', qnt, 'ordini', ordini) order by qnt desc), '[]'::jsonb) from (
                   select coalesce(nullif(r->>'titolo', ''), '(senza nome)') titolo, sum(coalesce((r->>'qnt')::int, 1)) qnt, count(distinct c.id) ordini
                     from cur c, jsonb_array_elements(coalesce(c.righe, '[]'::jsonb)) r group by 1 order by 2 desc limit 15) x),
    'varianti', (select coalesce(jsonb_agg(jsonb_build_object('variante', variante, 'qnt', qnt) order by qnt desc), '[]'::jsonb) from (
                   select r->>'variante' variante, sum(coalesce((r->>'qnt')::int, 1)) qnt
                     from cur c, jsonb_array_elements(coalesce(c.righe, '[]'::jsonb)) r
                    where coalesce(r->>'variante', '') not in ('', 'Default Title') group by 1 order by 2 desc limit 10) x),
    'province', (select coalesce(jsonb_agg(jsonb_build_object('nome', nome, 'ordini', n, 'vendite', v) order by n desc), '[]'::jsonb) from (
                   select coalesce(nullif(upper(trim(indirizzo->>'provincia')), ''), '?') nome, count(*) n, round(sum(totale), 2) v
                     from cur where coalesce(indirizzo->>'paese', 'IT') = 'IT' group by 1 order by 2 desc limit 12) x),
    'regioni_tot', (select count(distinct upper(trim(indirizzo->>'provincia'))) from cur where coalesce(indirizzo->>'paese', 'IT') = 'IT'),
    'paesi', (select coalesce(jsonb_agg(jsonb_build_object('nome', nome, 'ordini', n) order by n desc), '[]'::jsonb) from (
                select coalesce(nullif(indirizzo->>'paese', ''), '?') nome, count(*) n from cur group by 1 order by 2 desc limit 8) x),
    'spedizione', (select coalesce(jsonb_agg(jsonb_build_object('nome', nome, 'ordini', n) order by n desc), '[]'::jsonb) from (
                     -- Ciucciami: «Spedizione Express» e «Spedizione» sono i vecchi nomi di «Consegna a domicilio GLS» (rinominata il 22/12/2026)
                     select case when p_store = 'ciucciamilcalzino' and lower(trim(spedizione)) in ('spedizione express', 'spedizione')
                                 then '🚚 Consegna a domicilio GLS'
                                 when p_store = 'ciucciamilcalzino' and spedizione ilike 'shipped by seller%' then 'Altro'
                                 else coalesce(nullif(spedizione, ''), 'Altro') end nome, count(*) n from cur group by 1 order by 2 desc limit 6) x),
    'pagamento', (select coalesce(jsonb_agg(jsonb_build_object('nome', nome, 'ordini', n) order by n desc), '[]'::jsonb) from (
                    select coalesce(nullif(pagamento, ''), 'Altro') nome, count(*) n from cur group by 1 order by 2 desc limit 6) x),
    'clienti', (select jsonb_build_object(
                  'totali', count(distinct cliente),
                  'ritorno', count(distinct cliente) filter (where not nuovo),
                  'piu_ordini', (select count(*) from (select cliente from cur group by 1 having count(*) > 1) y),
                  'top_spesa', (select coalesce(max(s), 0) from (select sum(totale) s from cur group by cliente) y))
                from cur)
  ) into v_ris;
  return v_ris;
end $$;

revoke execute on function tc_brand_analytics(text, int, int) from public, anon;
grant execute on function tc_brand_analytics(text, int, int) to authenticated;
