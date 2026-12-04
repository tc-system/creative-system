-- Stampe del giorno anche il sabato e la domenica (2026-12-04)
-- Il giro del mattino (tc_mattino_dati → 'lavorativo') e il controllo delle 5:30 non si fermano più nel weekend:
-- restano fermi solo i festivi e le chiusure del Planner. tc_giorno_lavorativo non cambia (lo usano task e presenze).

create or replace function tc_mattino_attivo(p_giorno date)
returns boolean language sql stable security definer set search_path = public as $$
  select not tc_festivo(p_giorno) and not tc_chiuso(p_giorno);
$$;
revoke execute on function tc_mattino_attivo(date) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tc_mattino_dati(p_chiave text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_oggi date := tc_oggi();
begin
  if not _tc_chiave_automazione_ok(p_chiave) then
    return jsonb_build_object('success', false, 'error', 'Chiave non valida');
  end if;
  return jsonb_build_object(
    'success', true,
    'lavorativo', tc_mattino_attivo(v_oggi),
    'motivo', case when tc_festivo(v_oggi) then 'Festivo'
                   when tc_chiuso(v_oggi) then 'Chiusura: ' || (select string_agg(title, ', ') from calendar_events where event_type = 'chiusura' and v_oggi between date_from and date_to) end,
    'negozi', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'nome', s.nome, 'dominio', s.dominio, 'token', t.access_token, 'token_scade', t.scade_at))
      from shopify_stores s left join shopify_tokens t on t.store_id = s.id where s.attivo), '[]'::jsonb),
    'modifiche', coalesce((select jsonb_agg(jsonb_build_object(
        'negozio', k.macroarea, 'titolo', k.titolo, 'descrizione', k.descrizione, 'creato', k.created_at,
        'ordini', x.aperti))
      from tasks k
      join task_tipi p on p.id = k.tipo_id
      cross join lateral (
        select count(*) as tutti,
               coalesce(jsonb_agg(o->>'numero') filter (where not exists (
                 select 1 from shopify_orders so
                  where so.store_id = coalesce(o->>'negozio', k.macroarea)
                    and so.numero = o->>'numero'
                    and (so.stato_evasione = 'FULFILLED' or so.annullato_at is not null))), '[]'::jsonb) as aperti
          from jsonb_array_elements(case when jsonb_typeof(k.analisi->'ordini') = 'array' then k.analisi->'ordini' else '[]'::jsonb end) o
      ) x
      where p.nome = 'Modifica ordine' and k.stato not in ('completato', 'non_completato')
        and (x.tutti = 0 or jsonb_array_length(x.aperti) > 0)), '[]'::jsonb),
    'caselle', coalesce((select jsonb_agg(jsonb_build_object(
        'indirizzo', c.indirizzo, 'ultimo_sync_at', c.ultimo_sync_at, 'ultimo_errore', c.ultimo_errore))
      from mail_caselle c where not c.interna), '[]'::jsonb));
end;
$function$;

CREATE OR REPLACE FUNCTION public._tc_mattino_controllo(p_oggi date DEFAULT tc_oggi())
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare t record; v_id uuid; v_motivo text := 'Lo script del mattino non è partito o non ha risposto';
begin
  if not tc_mattino_attivo(p_oggi) then return; end if;
  if exists (select 1 from automazione_esecuzioni where nome = 'mattino' and giorno = p_oggi
              and (stato in ('ok', 'errore') or (stato = 'in_corso' and at > now() - interval '45 minutes'))) then
    return;
  end if;

  insert into automazione_esecuzioni (nome, giorno, stato, fine, output)
  values ('mattino', p_oggi, 'errore', now(), v_motivo || '. Controllo automatico delle 5:30.');

  for t in select k.id from shopify_stores s cross join lateral _tc_lotti_ddt_aperti(s.id) k
            where s.attivo and (k.assegnato_a is null or k.assegnato_a = 'claude') loop
    perform _tc_automazione_fallita(t.id, v_motivo, p_oggi);
  end loop;

  if not exists (select 1 from tasks where fonte = 'automazione' and fonte_rif->>'voce' = 'automazioni:mattino'
                  and stato not in ('completato', 'non_completato')) then
    insert into tasks (tipo_id, titolo, descrizione, priorita, giorno, fonte, fonte_rif, creato_da)
    values ((select id from task_tipi where nome = 'Verificare automazione'),
            'Verificare automazione: script del mattino non partito',
            'Controllare che il Mac mini di Gianluca sia acceso e sbloccato: dopo un riavvio FileVault chiede la password. Registro: /Users/csauto/shopify-mattino/mattino.log',
            'urgente', p_oggi, 'automazione', jsonb_build_object('voce', 'automazioni:mattino'), 'cervello')
    returning id into v_id;
    perform _tc_task_assegna(v_id, p_oggi);
  end if;
end;
$function$;
