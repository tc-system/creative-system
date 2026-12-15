-- Esito del mattino: con molti ordini (582 il 2026-12-15) tc_mattino_esito supera i 3 secondi concessi ad anon
-- e il giro si fermava prima di caricare i file. PostgREST applica lo statement_timeout della funzione alla chiamata.
-- Da rieseguire se la funzione viene ricreata. Richiede automazione-mattino-esito.sql. Si può rieseguire.
alter function public.tc_mattino_esito(text, boolean, jsonb, text) set statement_timeout = '100s';
notify pgrst, 'reload schema';
