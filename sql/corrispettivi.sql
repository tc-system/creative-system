-- ════════════════════════════════════════════════════════
-- T&C Factory — Corrispettivi giornalieri per brand
--
--   • negozi Shopify (Ciucciami, Bienjugado, Box Factory Lab, Asteroidi): come «Vendite totali»
--     di Shopify, ora italiana. shopify-sync salva in shopify_orders.vendite i movimenti di vendita
--     di ogni ordine ([{ at, importo }]: vendita, modifica, rimborso, annullo; carte regalo escluse)
--     e ogni movimento conta nel suo giorno. Ordine non ancora letto (vendite null): il totale
--     nel giorno dell'ordine, se non annullato.
--   • Live Printing non è un negozio Shopify: i suoi incassi arrivano da Stripe
--     (edge function corrispettivi-stripe, che usa tc_corrispettivi per il permesso).
-- Vede la scheda chi ha "corrispettivi" tra le schede e la gestione economica.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

-- Prove precedenti (rimborsi e carte regalo a parte): sostituite dai movimenti di vendita
drop function if exists _tc_ordini_da_rileggere(text);
alter table shopify_orders drop column if exists rimborsi;
alter table shopify_orders drop column if exists carte_regalo;
alter table shopify_orders add column if not exists vendite jsonb;

-- Prima versione: importi di Live Printing scritti a mano, ora presi da Stripe
drop function if exists tc_corrispettivo_salva(text, date, numeric);
drop table if exists corrispettivi_manuali;

create or replace function _tc_corrispettivi_permesso() returns boolean
language sql stable security definer set search_path = public as $$
  select app_can_view_economics() and app_vede_scheda('corrispettivi');
$$;
revoke execute on function _tc_corrispettivi_permesso() from public, anon, authenticated;

-- Corrispettivi di un mese: { giorni: { brand: { 'AAAA-MM-GG': { importo, ordini } } } }
create or replace function tc_corrispettivi(p_mese date)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare
  v_da date := date_trunc('month', p_mese)::date;
  v_a  date := (date_trunc('month', p_mese) + interval '1 month')::date;
begin
  if not _tc_corrispettivi_permesso() then return jsonb_build_object('success', false, 'error', 'Non autorizzato'); end if;
  return jsonb_build_object('success', true, 'righe', coalesce((
    select jsonb_agg(jsonb_build_object('brand', brand, 'giorno', giorno, 'importo', importo, 'ordini', ordini))
      from (
        select brand, giorno, sum(importo) as importo, sum(ordini) as ordini from (
          -- movimenti di vendita, ognuno nel suo giorno
          select o.store_id as brand, ((v->>'at')::timestamptz at time zone 'Europe/Rome')::date as giorno,
                 (v->>'importo')::numeric as importo, 0 as ordini
            from shopify_orders o, jsonb_array_elements(o.vendite) v
          union all
          -- numero di ordini: nel giorno in cui arrivano, come su Shopify
          select o.store_id, (o.creato_at at time zone 'Europe/Rome')::date, 0, 1
            from shopify_orders o
           where o.vendite is not null
          union all
          -- ordini non ancora letti
          select o.store_id, (o.creato_at at time zone 'Europe/Rome')::date, o.totale, 1
            from shopify_orders o
           where o.vendite is null and o.annullato_at is null
        ) m
         where giorno >= v_da and giorno < v_a
         group by 1, 2
      ) t
  ), '[]'::jsonb));
end;
$$;
revoke execute on function tc_corrispettivi(date) from public, anon;
grant  execute on function tc_corrispettivi(date) to authenticated;
