-- Pulsante Fatto nella coda DTF-STAMPA (Centro di controllo → Task) per cartelle senza ordine, negozi, conto terzi
-- e ordini: il gestionale scrive app_settings 'dtf_stampato_richieste' = {nome cartella: {at}} e il Mac mini
-- (automazioni/dtf-cartella/dtf_cartella.py, sposta_stampati) sposta i file in 1. Stampare/00-Stampato,
-- per il conto terzi in <cliente>/stampato (dove si contano nel calendario). Qui si aggiunge solo la chiave ai dati.

CREATE OR REPLACE FUNCTION public.tc_dtf_cartella_dati(p_chiave text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_lista jsonb := _tc_dtf_lista();
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  return jsonb_build_object('success', true,
    'lista', v_lista,
    'richiesta', (select value from app_settings where key = 'dtf_numera_richiesta'),
    'roll_cm', (select value from app_settings where key = 'dtf_roll_cm'),
    'margin_cm', (select value from app_settings where key = 'dtf_margin_cm'),
    'ct_clienti', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.nome))
       from dtf_clients c where coalesce(c.drive_url, '') <> ''), '[]'::jsonb),
    'prepara_modo', coalesce((select value #>> '{}' from app_settings where key = 'dtf_prepara_modo'), 'prova'),
    'da_preparare', _tc_dtf_da_preparare(),
    'preparati', coalesce((select jsonb_object_agg(regexp_replace(p.cartella, '^.*/', ''), p.order_id)
       from dtf_preparati p where p.esito = 'copiato' and p.cartella is not null), '{}'::jsonb),
    'approvati', coalesce((select jsonb_agg(jsonb_build_object('id', p.order_id, 'nome', o.nome, 'files', p.approvati))
       from dtf_preparati p join orders o on o.id = p.order_id where p.esito = 'approvato' and o.deleted_at is null), '[]'::jsonb),
    'items', coalesce((select jsonb_object_agg(o.id, coalesce(o.dtf_items, '[]'::jsonb))
       from orders o where o.deleted_at is null
        and o.id in (select x->>'id' from jsonb_array_elements(v_lista) x)), '{}'::jsonb),
    'tiff_richieste', coalesce((select value from app_settings where key = 'dtf_tiff_richieste'), '{}'::jsonb),
    -- Fatto dalla coda DTF-STAMPA: cartelle da spostare in 00-Stampato (o <cliente>/stampato per il conto terzi)
    'stampato_richieste', coalesce((select value from app_settings where key = 'dtf_stampato_richieste'), '{}'::jsonb),
    -- per il percorso dove salvare i file pronti: cliente dell'ordine e cartella da cui l'automazione ha preso i file
    'clienti', coalesce((select jsonb_object_agg(o.id, nullif(trim(concat_ws(' ', nullif(c.ragione_sociale, ''),
         case when coalesce(c.ragione_sociale, '') = '' then concat_ws(' ', c.nome, c.cognome) end)), ''))
       from orders o join clients c on c.id = o.client_id where o.deleted_at is null
        and o.id in (select x->>'id' from jsonb_array_elements(v_lista) x)), '{}'::jsonb),
    'sorgenti', coalesce((select jsonb_object_agg(p.order_id, p.sorgente) from dtf_preparati p
       where p.sorgente is not null and p.order_id in (select x->>'id' from jsonb_array_elements(v_lista) x)), '{}'::jsonb));
end;
$function$;
