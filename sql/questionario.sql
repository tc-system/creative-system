-- ════════════════════════════════════════════════════════
-- T&C Factory — Questionario anonimo (2026-12-22)
-- Ogni account può compilarlo dal gestionale (menu del profilo o link #/questionario)
-- per dire cosa conviene sviluppare. Anonimo davvero:
--   • nessuna colonna con chi l'ha mandato, nessun orario: solo il mese;
--   • si scrive solo dalla funzione tc_questionario_invia, che non salva l'utente;
--   • le risposte le legge solo l'admin.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists questionario_risposte (
  id       uuid primary key default gen_random_uuid(),
  mese     date not null default date_trunc('month', (now() at time zone 'Europe/Rome'))::date,
  risposte jsonb not null
);

alter table questionario_risposte enable row level security;

drop policy if exists questionario_admin_legge on questionario_risposte;
create policy questionario_admin_legge on questionario_risposte for select to authenticated using (app_is_admin());

drop policy if exists questionario_admin_elimina on questionario_risposte;
create policy questionario_admin_elimina on questionario_risposte for delete to authenticated using (app_is_admin());

revoke all on questionario_risposte from anon;
revoke insert, update on questionario_risposte from authenticated;

-- Invio: serve essere collegati, ma l'utente non viene salvato da nessuna parte
create or replace function tc_questionario_invia(p_risposte jsonb)
returns jsonb security definer set search_path = public language plpgsql as $$
declare v_pulite jsonb := '{}'::jsonb; k text; v jsonb;
begin
  if auth.uid() is null then return jsonb_build_object('success', false, 'error', 'Sessione non valida'); end if;
  if jsonb_typeof(p_risposte) <> 'object' then return jsonb_build_object('success', false, 'error', 'Risposte non valide'); end if;
  for k, v in select * from jsonb_each(p_risposte) loop
    if k !~ '^[a-z_]{1,30}$' then continue; end if;
    if jsonb_typeof(v) = 'string' and length(trim(v #>> '{}')) > 0 then
      v_pulite := v_pulite || jsonb_build_object(k, left(trim(v #>> '{}'), 4000));
    elsif jsonb_typeof(v) = 'number' then
      v_pulite := v_pulite || jsonb_build_object(k, v);
    end if;
  end loop;
  if v_pulite = '{}'::jsonb then return jsonb_build_object('success', false, 'error', 'Rispondi almeno a una domanda'); end if;
  insert into questionario_risposte (risposte) values (v_pulite);
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_questionario_invia(jsonb) from public, anon;
grant execute on function tc_questionario_invia(jsonb) to authenticated;
