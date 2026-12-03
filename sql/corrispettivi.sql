-- ════════════════════════════════════════════════════════
-- T&C Factory — Corrispettivi giornalieri per brand
--
--   • negozi Shopify (Ciucciami, Bienjugado, Box Factory Lab, Asteroidi):
--     somma degli ordini incassati del giorno (ora italiana), presi da shopify_orders.
--     Contano PAID e PARTIALLY_REFUNDED; restano fuori annullati, rimborsati, annullati
--     prima dell'incasso (VOIDED) e non ancora pagati (PENDING).
--   • Live Printing non è un negozio Shopify: i suoi incassi arrivano da Stripe
--     (edge function corrispettivi-stripe, che usa tc_corrispettivi per il permesso).
-- Vede la scheda chi ha "corrispettivi" tra le schede e la gestione economica.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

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
        select o.store_id as brand, (o.creato_at at time zone 'Europe/Rome')::date as giorno,
               sum(o.totale) as importo, count(*) as ordini
          from shopify_orders o
         where o.annullato_at is null
           and o.stato_pagamento in ('PAID', 'PARTIALLY_REFUNDED')
           and o.creato_at >= (v_da::timestamp at time zone 'Europe/Rome')
           and o.creato_at <  (v_a::timestamp  at time zone 'Europe/Rome')
         group by 1, 2
      ) t
  ), '[]'::jsonb));
end;
$$;
revoke execute on function tc_corrispettivi(date) from public, anon;
grant  execute on function tc_corrispettivi(date) to authenticated;
