-- I task non esistono più: niente più messaggi «Buongiorno! Oggi hai N task» e «Il quadro di oggi».
do $$
begin
  if exists (select 1 from cron.job where jobname = 'briefing') then perform cron.unschedule('briefing'); end if;
end $$;

-- Quelli già arrivati non restano da leggere
update messages set letto_at = now()
 where letto_at is null and mittente = destinatario
   and (testo like 'Buongiorno! Oggi hai % task (circa%' or testo like 'Buongiorno! Il quadro di oggi.%');
