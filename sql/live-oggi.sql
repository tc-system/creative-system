-- ════════════════════════════════════════════════════════
-- T&C Factory — Analisi → Live: gli ordini di oggi di un negozio Shopify, per la mappa animata
--
--   tc_live_oggi(p_store) → jsonb
--     ordini   gli ordini di oggi (ora italiana, dalla mezzanotte), annullati esclusi, in ordine di arrivo:
--              numero, at, totale, pezzi, città, provincia, paese, nuovo (nessun ordine prima con la stessa
--              email o lo stesso telefono), prodotto (il primo della riga)
--     ieri     ordini e totale di ieri fino alla stessa ora, e ieri ora per ora (per il confronto)
--   Gli ordini arrivano da shopify-sync ogni 5 minuti.
-- Vede i numeri chi ha la gestione economica. Si può rieseguire.
-- ════════════════════════════════════════════════════════

create or replace function tc_live_oggi(p_store text)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare
  v_ora  timestamp := now() at time zone 'Europe/Rome';
  v_oggi timestamptz := date_trunc('day', v_ora) at time zone 'Europe/Rome';
  v_ieri timestamptz := (date_trunc('day', v_ora) - interval '1 day') at time zone 'Europe/Rome';
begin
  if not app_can_view_economics() then return jsonb_build_object('success', false, 'error', 'Serve la gestione economica'); end if;

  return jsonb_build_object('success', true, 'adesso', now(),
    'ordini', coalesce((
      select jsonb_agg(jsonb_build_object(
               'numero', o.numero, 'at', o.creato_at, 'totale', coalesce(o.totale, 0),
               'pezzi', (select coalesce(sum((r->>'qnt')::int), 0) from jsonb_array_elements(coalesce(o.righe, '[]')) r),
               'prodotto', o.righe->0->>'titolo',
               'citta', o.indirizzo->>'citta', 'provincia', o.indirizzo->>'provincia', 'paese', o.indirizzo->>'paese',
               'nuovo', not exists (   -- due ricerche separate: con un OR non usa gli indici ed è lentissima
                 select 1 from shopify_orders p
                  where lower(p.email) = lower(o.email) and p.store_id = o.store_id
                    and p.creato_at < o.creato_at and p.annullato_at is null)
               and not exists (
                 select 1 from shopify_orders p
                  where p.telefono_cifre = o.telefono_cifre and p.store_id = o.store_id
                    and p.creato_at < o.creato_at and p.annullato_at is null))
             order by o.creato_at)
        from shopify_orders o
       where o.store_id = p_store and o.creato_at >= v_oggi and o.annullato_at is null), '[]'::jsonb),
    'ieri', (
      select jsonb_build_object(
               'ordini_ora', count(*) filter (where o.creato_at <= now() - interval '1 day'),
               'totale_ora', coalesce(sum(o.totale) filter (where o.creato_at <= now() - interval '1 day'), 0),
               'ordini', count(*), 'totale', coalesce(sum(o.totale), 0),
               'ore', (select jsonb_agg(coalesce(x.n, 0) order by h)
                         from generate_series(0, 23) h
                         left join (select extract(hour from q.creato_at at time zone 'Europe/Rome')::int ora, count(*) n
                                      from shopify_orders q
                                     where q.store_id = p_store and q.creato_at >= v_ieri and q.creato_at < v_oggi
                                       and q.annullato_at is null group by 1) x on x.ora = h))
        from shopify_orders o
       where o.store_id = p_store and o.creato_at >= v_ieri and o.creato_at < v_oggi and o.annullato_at is null));
end $$;

revoke execute on function tc_live_oggi(text) from public, anon;
grant execute on function tc_live_oggi(text) to authenticated;
