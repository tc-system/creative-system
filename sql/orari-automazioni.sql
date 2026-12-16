-- Orari dei lavori automatici distribuiti: mai più di 3 insieme (al minuto 7 ne partivano 7).
-- Stessa frequenza di prima. Restano in fila quelli che dipendono uno dall'altro:
-- mail-sync (0) → cervello (1) → mail-giudizio (2) → mail-riordina (3) → mail-risposte (4).
-- social-sync deve restare nei minuti 0-4: alle 7 riprova i permessi Meta solo nei primi 5 minuti.
do $$
declare r record;
begin
  for r in select * from (values
    ('task-automatici',   '4-59/5 * * * *'),        -- era 2-59/5
    ('ordini-fermi',      '10 * * * *'),            -- era 7
    ('solleciti',         '15,45 7-17 * * 1-5'),    -- era 7,37
    ('shopify-modifiche', '6-59/15 * * * *')        -- era 7-59/15
  ) v(nome, orario) loop
    perform cron.alter_job((select jobid from cron.job where jobname = r.nome), schedule := r.orario);
  end loop;
end $$;
