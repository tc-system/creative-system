-- Controllo «ordini fermi» (ogni ora): stessi risultati, molto meno lavoro per il database.
CREATE OR REPLACE FUNCTION public._tc_ordini_fermi()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare o record; v_aperto uuid;
begin
  for o in
    -- I giorni lavorativi si contano una volta per data, non per ogni ordine (da 22 secondi a 1,6)
    with giorni as materialized (
      select g.d, tc_giorni_lavorativi(g.d, tc_oggi()) eta, tc_testo_giorni(g.d, tc_oggi()) testo
        from (select distinct (x.creato_at at time zone 'Europe/Rome')::date d from shopify_orders x
               where x.annullato_at is null and x.creato_at > now() - interval '60 days') g
    )
    select s.*, st.giorni_evasione lim, g.eta, g.testo
      from shopify_orders s join shopify_stores st on st.id = s.store_id
      join giorni g on g.d = (s.creato_at at time zone 'Europe/Rome')::date
     where s.annullato_at is null and s.creato_at > now() - interval '60 days'
  loop
    -- Pagato, non evaso
    if o.eta >= o.lim and o.stato_pagamento in ('PAID', 'PARTIALLY_PAID', 'PARTIALLY_REFUNDED')
       and o.stato_evasione in ('UNFULFILLED', 'PARTIALLY_FULFILLED', 'ON_HOLD', 'IN_PROGRESS', 'SCHEDULED') then
      select id into v_aperto from tasks
       where fonte = 'shopify' and fonte_rif->>'ordine' = o.id::text and fonte_rif->>'motivo' is null
         and stato not in ('completato', 'non_completato');
      if v_aperto is not null then
        update tasks set priorita = 'alta',
               titolo = left('FERMO da ' || o.testo || ' · ' || regexp_replace(titolo, '^FERMO da [^·]+· ', ''), 200)
         where id = v_aperto and priorita not in ('urgente');
      else
        insert into tasks (tipo_id, titolo, descrizione, priorita, macroarea, fonte, fonte_rif, creato_da)
        values ((select id from task_tipi where nome = 'Ordine fermo'),
                left('FERMO da ' || o.testo || ' · ordine ' || o.numero || coalesce(' · ' || o.cliente, ''), 200),
                coalesce((select string_agg((r->>'qnt') || '× ' || (r->>'titolo') || coalesce(' (' || (r->>'variante') || ')', ''), E'\n') from jsonb_array_elements(o.righe) r), ''),
                'alta', o.store_id, 'shopify', jsonb_build_object('evento_id', 'fermo:' || o.id, 'ordine', o.id), 'cervello')
        on conflict (((fonte_rif->>'evento_id'))) where fonte_rif ? 'evento_id' do update set titolo = excluded.titolo;
      end if;
    end if;

    -- Pagamento in sospeso
    if o.eta >= o.lim and o.stato_pagamento in ('PENDING', 'AUTHORIZED') then
      insert into tasks (tipo_id, titolo, descrizione, macroarea, fonte, fonte_rif, creato_da)
      values ((select id from task_tipi where nome = 'Pagamento in sospeso'),
              left('Pagamento in sospeso da ' || o.testo || ' · ordine ' || o.numero || coalesce(' · ' || o.cliente, ''), 200),
              'Sollecitare il cliente o annullare l''ordine.',
              o.store_id, 'shopify', jsonb_build_object('evento_id', 'pagamento:' || o.id, 'ordine', o.id, 'motivo', 'pagamento'), 'cervello')
      on conflict (((fonte_rif->>'evento_id'))) where fonte_rif ? 'evento_id' do update set titolo = excluded.titolo;
    end if;

    -- Evaso senza tracking (solo ordini recenti)
    if o.stato_evasione = 'FULFILLED' and o.eta >= 1 and o.creato_at > now() - interval '14 days'
       and not exists (select 1 from jsonb_array_elements(o.tracking) t where coalesce(t->>'numero', t->>'url') is not null) then
      insert into tasks (tipo_id, titolo, descrizione, macroarea, fonte, fonte_rif, creato_da)
      values ((select id from task_tipi where nome = 'Tracking mancante'),
              left('Tracking mancante · ordine ' || o.numero || coalesce(' · ' || o.cliente, ''), 200),
              'L''ordine risulta evaso ma su Shopify non c''è un numero di tracking.',
              o.store_id, 'shopify', jsonb_build_object('evento_id', 'tracking:' || o.id, 'ordine', o.id, 'motivo', 'tracking'), 'cervello')
      on conflict do nothing;
    end if;
  end loop;

  -- Chiusura automatica
  update tasks t set stato = 'completato' from shopify_orders s
   where t.fonte = 'shopify' and t.fonte_rif->>'motivo' = 'pagamento' and t.stato not in ('completato', 'non_completato')
     and s.id = (t.fonte_rif->>'ordine')::uuid
     and (s.annullato_at is not null or s.stato_pagamento not in ('PENDING', 'AUTHORIZED'));
  update tasks t set stato = 'completato' from shopify_orders s
   where t.fonte = 'shopify' and t.fonte_rif->>'motivo' = 'tracking' and t.stato not in ('completato', 'non_completato')
     and s.id = (t.fonte_rif->>'ordine')::uuid
     and exists (select 1 from jsonb_array_elements(s.tracking) x where coalesce(x->>'numero', x->>'url') is not null);
end;
$function$;
