-- T&C Factory — Sezione Task tolta (deciso da Riccardo il 2026-12-06)
-- Gli ordini si gestiscono da Ordini, i file DTF da Ordini → DTF-FILE e da DTF interno, le scorte dalla sezione Scorte,
-- le cose dei negozi da Brand → Da fare. Qui si spengono (e si eliminano quelli aperti) i task che ricopiavano lo stato
-- degli ordini e delle cartelle. Le automazioni (Mac mini, mattino, sync, cervello) non si toccano.
-- Restano accesi: mail del cervello, ordini fermi, consegne GLS, tracking mancante, nota ordine, dati mancanti,
-- pagamento in sospeso (vanno in Brand → Da fare), le automazioni non riuscite e i registri di lavoro (Claude Code, file, commit).

-- 1. Fasi degli ordini del gestionale (Ordinare, DTF, Spedire, Fattura, Incasso…) e lotti Shopify (Stampa DDT, Preparare, Lavorazione)
do $$ begin
  if exists (select 1 from cron.job where jobname = 'linea-produttiva') then perform cron.unschedule('linea-produttiva'); end if;
end $$;

-- 2. Task automatici: niente lotto per gli ordini Shopify nuovi né «Ordine in scadenza»; resta la chiusura automatica
create or replace function public._tc_task_automatici()
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  -- Ordini Shopify nuovi: nessun task (i DDT li fa il giro del mattino)
  update eventi set elaborato_at = now(), esito = 'Nessun task (sezione Task tolta)'
   where fonte = 'shopify' and tipo = 'ordine_creato' and elaborato_at is null;

  -- Chiusura automatica
  update tasks t set stato = 'completato'
    from shopify_orders s
   where t.fonte = 'shopify' and t.fonte_rif->>'motivo' is null and t.stato not in ('completato', 'non_completato')
     and s.id = (t.fonte_rif->>'ordine')::uuid
     and (s.stato_evasione = 'FULFILLED' or s.annullato_at is not null);
end;
$function$;

-- 3. Bozze: basta l'icona rossa in Ordini. Il Mac mini continua a chiamare la funzione: non apre più niente
create or replace function public.tc_bozze_task(p_chiave text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare n_chiusi int := 0;
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  delete from tasks where fonte = 'automazione' and fonte_rif ? 'bozze' and stato not in ('completato', 'non_completato');
  get diagnostics n_chiusi = row_count;
  return jsonb_build_object('success', true, 'aperti', 0, 'chiusi', n_chiusi);
end;
$function$;

-- 4. Cartella DTF (senza ordine, controllare se stampato, TIF, rinominare) e DTF proposti: si leggono direttamente
--    in Ordini → DTF-FILE e in DTF interno. tc_dtf_cartella_salva la chiama ancora: non fa più niente
create or replace function public._tc_dtf_cartella_task(p_stato jsonb)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  return;
end;
$function$;
drop trigger if exists dtf_proposta_task on dtf_preparati;

-- 5. Task aperti di questi tipi: eliminati (Riccardo 2026-12-07: «i task vanno eliminati, non le automazioni»).
--    Nessun trigger su DELETE dei task: non parte nessuna automazione. Se ne vanno con loro storico, lotti e verifiche
--    (cascade); eventi.task_id torna vuoto. I task completati restano (consuntivo dei tempi in Team).
delete from tasks
 where stato not in ('completato', 'non_completato')
   and ((fonte = 'gestionale' and (fonte_rif->>'evento_id' like 'prod:%' or fonte_rif->>'evento_id' like 'ordine:%'))
     or (fonte = 'shopify' and fonte_rif ? 'fase')
     or (fonte = 'automazione' and (fonte_rif ? 'bozze' or fonte_rif ? 'dtf')));

-- 6. Scorte: le vede chi ha la scheda Scorte (prima la scheda Task)
drop policy if exists "Task legge scorte" on stampe_scorte;
drop policy if exists "Task legge movimenti" on stampe_movimenti;
drop policy if exists "Scorte legge scorte" on stampe_scorte;
drop policy if exists "Scorte legge movimenti" on stampe_movimenti;
create policy "Scorte legge scorte" on stampe_scorte for select to authenticated using (app_vede_scheda('scorte'));
create policy "Scorte legge movimenti" on stampe_movimenti for select to authenticated using (app_vede_scheda('scorte'));
do $$
declare f record;
begin
  for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('tc_stampe_lista', 'tc_stampe_conteggia', 'tc_stampe_salva') loop
    execute replace(pg_get_functiondef(f.oid), 'app_vede_scheda(''tasks'')', 'app_vede_scheda(''scorte'')');
  end loop;
end $$;
-- Chi aveva la scheda Task (con le schede scelte a mano) ora ha Scorte
update app_users set schede = (schede - 'tasks') || '["scorte"]'::jsonb where jsonb_typeof(schede) = 'array' and schede ? 'tasks';
update app_roles set schede = (schede - 'tasks') || '["scorte"]'::jsonb where jsonb_typeof(schede) = 'array' and schede ? 'tasks';
