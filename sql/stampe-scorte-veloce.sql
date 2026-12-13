-- ════════════════════════════════════════════════════════
-- T&C Factory — Scorte → Calzini più veloce (2026-12-13)
-- Per calzini e polsini tc_stampe_lista non conta più i «venduti» (non si mostrano più nei box):
-- scorrere tutti gli ordini Shopify e del gestionale costava ~9 secondi. Le stampe (Bienjugado) restano uguali.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.tc_stampe_lista(p_store text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_art boolean := exists (select 1 from stampe_scorte where store_id = p_store and regola in ('calzini', 'polsini'));
begin
  if not app_vede_scheda('tasks') then return jsonb_build_object('success', false, 'error', 'Non autorizzato'); end if;
  -- Calzini e polsini (2026-12-13): i «venduti» non si mostrano più e contarli su tutti gli ordini costava ~9 secondi
  if v_art then
    return jsonb_build_object('success', true, 'dal', null, 'stampe', coalesce((
      select jsonb_agg(to_jsonb(s) || jsonb_build_object('venduti', 0)
                       order by s.famiglia, array_position(array['XS', 'S', 'M', 'L', 'XL'], s.colore), s.colore)
        from stampe_scorte s where s.store_id = p_store), '[]'::jsonb));
  end if;
  return jsonb_build_object('success', true,
    'dal', (select min(creato_at) from shopify_orders where store_id = p_store),
    'stampe', coalesce((
      with pagati as (
        select o.store_id, x from shopify_orders o, jsonb_array_elements(o.righe) x
         where o.annullato_at is null and o.stato_pagamento in ('PAID', 'PARTIALLY_REFUNDED')),
      venduti as (
        select _tc_stampa_di(store_id, trim(x->>'titolo'), x->>'variante') id, sum(coalesce((x->>'qnt')::int, 1)) n
          from pagati where store_id = p_store group by 1
        union all
        select s.id, sum(coalesce((p.x->>'qnt')::int, 1))
          from pagati p, jsonb_array_elements_text(case when jsonb_typeof(p.x->'bandiere') = 'array' then p.x->'bandiere' else '[]' end) b
          join stampe_scorte s on s.store_id = p_store and s.regola = 'bandiere' and s.colore = upper(trim(b))
         where p.store_id = p_store group by 1
        union all
        select _tc_articolo_shopify(trim(x->>'titolo'), x->>'variante'), sum(coalesce((x->>'qnt')::int, 1))
          from pagati where v_art group by 1
        union all
        select _tc_articolo_gestionale(x), sum(greatest(0, coalesce(nullif(x->>'qnt', '')::numeric, 0)))::int
          from orders o, jsonb_array_elements(case when jsonb_typeof(o.order_module->'rows') = 'array' then o.order_module->'rows' else '[]' end) x
         where o.deleted_at is null and v_art group by 1)
      select jsonb_agg(to_jsonb(s) || jsonb_build_object('venduti', coalesce(v.n, 0))
                       order by s.regola = 'bandiere', s.famiglia, array_position(array['XS', 'S', 'M', 'L', 'XL'], s.colore), s.colore)
        from stampe_scorte s left join (select id, sum(n) n from venduti where id is not null group by 1) v on v.id = s.id
       where s.store_id = p_store), '[]'::jsonb));
end;
$function$;
