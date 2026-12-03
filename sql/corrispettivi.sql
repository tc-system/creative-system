-- ════════════════════════════════════════════════════════
-- T&C Factory — Corrispettivi giornalieri per brand
--
--   • negozi Shopify (Ciucciami, Bienjugado, Box Factory Lab, Asteroidi):
--     somma degli ordini incassati del giorno (ora italiana), presi da shopify_orders.
--     Contano PAID e PARTIALLY_REFUNDED; restano fuori annullati, rimborsati, annullati
--     prima dell'incasso (VOIDED) e non ancora pagati (PENDING).
--   • Live Printing non è un negozio Shopify: l'importo del giorno si scrive a mano
--     (tabella corrispettivi_manuali).
-- Vede la scheda chi ha "corrispettivi" tra le schede e la gestione economica.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists corrispettivi_manuali (
  brand          text not null check (brand in ('liveprinting')),
  giorno         date not null,
  importo        numeric(12, 2) not null check (importo >= 0),
  aggiornato_da  text,
  aggiornato_at  timestamptz not null default now(),
  primary key (brand, giorno)
);
alter table corrispettivi_manuali enable row level security;
revoke all on corrispettivi_manuali from anon, authenticated;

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
        union all
        select m.brand, m.giorno, m.importo, null
          from corrispettivi_manuali m
         where m.giorno >= v_da and m.giorno < v_a
      ) t
  ), '[]'::jsonb));
end;
$$;
revoke execute on function tc_corrispettivi(date) from public, anon;
grant  execute on function tc_corrispettivi(date) to authenticated;

-- Importo scritto a mano (Live Printing); null = cancella il giorno
create or replace function tc_corrispettivo_salva(p_brand text, p_giorno date, p_importo numeric)
returns jsonb security definer set search_path = public language plpgsql as $$
begin
  if not _tc_corrispettivi_permesso() then return jsonb_build_object('success', false, 'error', 'Non autorizzato'); end if;
  if p_brand <> 'liveprinting' then return jsonb_build_object('success', false, 'error', 'Brand non modificabile'); end if;
  if p_importo is null then
    delete from corrispettivi_manuali where brand = p_brand and giorno = p_giorno;
  elsif p_importo < 0 then
    return jsonb_build_object('success', false, 'error', 'Importo non valido');
  else
    insert into corrispettivi_manuali (brand, giorno, importo, aggiornato_da)
    values (p_brand, p_giorno, round(p_importo, 2), app_nickname())
    on conflict (brand, giorno) do update
      set importo = excluded.importo, aggiornato_da = excluded.aggiornato_da, aggiornato_at = now();
  end if;
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_corrispettivo_salva(text, date, numeric) from public, anon;
grant  execute on function tc_corrispettivo_salva(text, date, numeric) to authenticated;
