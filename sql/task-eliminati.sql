-- 2026-12-30 (deciso da Riccardo): via i task della vecchia sezione Task e lo storico delle ore.
-- RESTANO nella tabella tasks le richieste usate da Brand: mail, svincoli e consegne GLS, dati mancanti, ristampe, avvisi ADV.
-- Copia di quello che si cancella: schema archivio (non esposto alle API).

-- 1. Giri che servivano solo ai task e alle ore
do $$
declare j record;
begin
  for j in select jobid from cron.job where jobname in ('linea-produttiva', 'github-sync', 'shopify-modifiche', 'briefing', 'task-piano', 'ordini-fermi', 'presenze-controllo') loop
    perform cron.unschedule(j.jobid);
  end loop;
end $$;

-- 2. Trigger che creavano o chiudevano quei task
drop trigger if exists dtf_proposta_task on dtf_preparati;
drop trigger if exists orders_chiudi_task_eliminato on orders;
drop trigger if exists product_categories_ricalcola on product_categories;
drop trigger if exists tempi_categorie_ricalcola on tempi_categorie;
drop trigger if exists shopify_orders_nota on shopify_orders;
drop trigger if exists tasks_automazione_ripristino on tasks;

-- 3. Funzioni che restano, senza la parte dei task
-- Gli eventi degli ordini Shopify si segnano solo come letti
create or replace function _tc_task_automatici()
returns void language sql security definer set search_path to 'public' as $$
  update eventi set elaborato_at = now(), esito = 'Ordine ricevuto'
   where fonte = 'shopify' and tipo = 'ordine_creato' and elaborato_at is null;
$$;

create or replace function _tc_mattino_controllo(p_oggi date default tc_oggi())
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not tc_mattino_attivo(p_oggi) then return; end if;
  if exists (select 1 from automazione_esecuzioni where nome = 'mattino' and giorno = p_oggi
              and (stato in ('ok', 'errore') or (stato = 'in_corso' and at > now() - interval '45 minutes'))) then
    return;
  end if;
  insert into automazione_esecuzioni (nome, giorno, stato, fine, output)
  values ('mattino', p_oggi, 'errore', now(), 'Lo script del mattino non è partito o non ha risposto. Controllo automatico delle 5:30.');
end $$;

-- mattino.py legge ordini_avanzati: la risposta resta uguale
create or replace function tc_mattino_esito(p_chiave text, p_ok boolean, p_negozi jsonb, p_messaggio text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  return jsonb_build_object('success', true, 'ordini_avanzati', 0);
end $$;

create or replace function tc_dtf_cartella_salva(p_chiave text, p_ordini jsonb, p_stato jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_lista jsonb := _tc_dtf_lista(); x jsonb; n int := 0;
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  for x in select * from jsonb_array_elements(coalesce(p_ordini, '[]'::jsonb)) loop
    if jsonb_typeof(x->'items') = 'array' and exists (select 1 from jsonb_array_elements(v_lista) l where l->>'id' = x->>'id') then
      update orders set dtf_items = x->'items', updated_at = now() where id = x->>'id' and deleted_at is null;
      n := n + 1;
    end if;
  end loop;
  insert into app_settings (key, value, updated_at) values ('dtf_cartella_stato', coalesce(p_stato, '{}'::jsonb), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  return jsonb_build_object('success', true, 'ordini', n);
end $$;

-- Programmi sui Mac ancora installati: rispondono come prima ma non registrano più niente
create or replace function tc_bozze_task(p_chiave text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  return jsonb_build_object('success', true, 'aperti', 0, 'chiusi', 0);
end $$;

create or replace function tc_registra_commit(p jsonb)
returns boolean language sql security definer set search_path to 'public' as $$ select false $$;
create or replace function tc_registra_sessione(p jsonb)
returns boolean language sql security definer set search_path to 'public' as $$ select false $$;

create or replace function tc_registra_lavoro_file(p_chiave text, p jsonb)
returns integer language plpgsql security definer set search_path to 'public' as $$
begin
  update lavoro_dispositivi set ultimo_contatto = now() where chiave = p_chiave and attivo;
  if not found then raise exception 'Mac non collegato'; end if;
  return 0;
end $$;

create or replace function tc_salva_modifiche_siti(p jsonb)
returns integer language sql security definer set search_path to 'public' as $$ select 0 $$;

-- Tempi di lavorazione: resta l'elenco dei prodotti senza categoria, via i tempi misurati sui task
create or replace function tc_tempi_test()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  return jsonb_build_object('success', true, 'dal', tc_oggi(), 'lotti', '[]'::jsonb, 'fasi', '[]'::jsonb,
    'senza_categoria', coalesce((
      select jsonb_agg(x order by x.capi desc) from (
        select r->>'titolo' titolo, sum(greatest(1, coalesce((r->>'qnt')::int, 1))) capi
          from shopify_orders s, jsonb_array_elements(s.righe) r
         where s.creato_at > now() - interval '60 days' and s.annullato_at is null
           and _tc_categoria_riga(r) is null
         group by 1 order by 2 desc limit 60) x), '[]'::jsonb));
end $$;

-- 4. Funzioni che facevano solo quello
do $$
declare f record;
begin
  for f in select p.oid::regprocedure firma from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (
    '_tc_briefing', '_tc_task_piano', '_tc_task_piano_del', 'tc_task_distribuisci', '_tc_presenze_controllo', '_tc_ordini_fermi',
    '_tc_linea_produttiva', '_tc_prod_apri', '_tc_prod_chiudi', '_tc_prod_pulsanti', '_tc_ordine_clic',
    '_tc_lotti', '_tc_lotti_ddt_aperti', '_tc_lotto_aggiungi', '_tc_lotto_ricalcola', '_tc_lotto_tipo',
    '_tc_nota_ordine', '_tc_nota_ordine_task', '_tc_dtf_cartella_task', '_tc_dtf_proposta_task',
    '_tc_automazione_fallita', '_tc_automazione_ripristina', '_tc_tempi_ricalcola', 'orders_chiudi_task_eliminato',
    'tc_consuntivo', 'tc_registra_modifiche_siti') loop
    execute 'drop function ' || f.firma;
  end loop;
end $$;

-- 5. Copia e cancellazione
create schema if not exists archivio;
revoke all on schema archivio from public, anon, authenticated;
create table if not exists archivio.tasks_20261230 as
  select t.* from tasks t
   where t.fonte not in ('mail', 'adv') and t.mail_id is null and not coalesce(t.analisi ? 'svincolo', false)
     and coalesce(t.fonte_rif->>'motivo', '') not in ('consegna', 'dati_mancanti')
     and coalesce(t.fonte_rif->>'fase', '') <> 'ristampa' and not coalesce(t.fonte_rif ? 'conferma_di', false)
     and not exists (select 1 from pratiche p where p.task_id = t.id)
     and not exists (select 1 from tasks x where x.analisi->>'attende_ristampa' = t.id::text);
create table if not exists archivio.task_storico_20261230 as
  select s.* from task_storico s where s.task_id in (select id from archivio.tasks_20261230);
create table if not exists archivio.task_lotti_ordini_20261230 as select * from task_lotti_ordini;

delete from tasks where id in (select id from archivio.tasks_20261230);
drop table if exists task_lotti_ordini;
