-- 2026-12-30: la sezione Task non esiste più. Spenti i giri che creavano o assegnavano task che nessuna schermata mostra.
-- NON toccati: task delle mail, consegne GLS, dati mancanti e ristampe (servono a Brand → Mail, svincoli, resi e giro delle 5).
do $$
declare j record;
begin
  -- task-piano: assegnazioni del mattino · ordini-fermi: ordine fermo, pagamento in sospeso, tracking mancante
  -- presenze-controllo: spostava i task di chi è assente
  for j in select jobid from cron.job where jobname in ('task-piano', 'ordini-fermi', 'presenze-controllo') loop
    perform cron.unschedule(j.jobid);
  end loop;
  -- linea-produttiva: niente più task delle fasi degli ordini; restano i lotti, usati anche dalle ristampe
  for j in select jobid from cron.job where jobname = 'linea-produttiva' loop
    perform cron.alter_job(j.jobid, command => 'select _tc_lotti();');
  end loop;
end $$;
