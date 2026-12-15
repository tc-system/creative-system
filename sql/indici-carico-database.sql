-- Indici per le funzioni che rileggevano intere tabelle a ogni giro (blocco del database del 2026-12-15).
-- Solo indici: nessun dato e nessuna funzione cambiano.
set lock_timeout = '5s';

-- _tc_linea_produttiva, ogni 5 minuti: cerca i task per evento_id, anche con LIKE 'prod:<id>:%'
create index if not exists tasks_evento_testo_idx on public.tasks ((fonte_rif->>'evento_id') text_pattern_ops);

-- _tc_ordini_fermi, ogni ora: un task per ogni ordine Shopify degli ultimi 60 giorni
create index if not exists tasks_ordine_rif_idx on public.tasks ((fonte_rif->>'ordine'));

-- _tc_numeri_noti: numero di tracking dentro gli ordini Shopify
create index if not exists shopify_orders_tracking_idx on public.shopify_orders using gin (tracking jsonb_path_ops);

analyze public.tasks;
analyze public.shopify_orders;
