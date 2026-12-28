-- ════════════════════════════════════════════════════════
-- T&C Factory — Avviso quando Claude è bloccato dal tetto di spesa (2026-12-23)
-- Dal 21/12 il cervello riceveva "You have reached your specified API usage limits" e per due
-- giorni nessuno se n'è accorto: le mail diventavano task vuoti, niente svincoli né bozze.
-- Ora: barra rossa in cima al gestionale per gli admin, problema nel Centro di controllo e
-- messaggio agli admin ogni 3 ore finché Claude non torna a rispondere.
-- (L'avviso "sta per finire" arriva per mail dalla Console Anthropic: soglie a 96 e 114 USD.)
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

-- Blocco di Claude: l'ultimo rifiuto per tetto o credito è più recente dell'ultima risposta riuscita
create or replace function _tc_claude_blocco()
returns table (dal timestamptz, mail bigint, motivo text) security definer set search_path = public language sql stable as $$
  with err as (
    select max(coalesce(elaborato_at, ricevuto_at)) at,
           bool_or(esito ilike '%credit balance%') credito
      from eventi
     where fonte = 'mail' and ricevuto_at > now() - interval '40 days'
       and (esito ilike '%usage limits%' or esito ilike '%credit balance%')
  ), ok as (select max(at) at from cervello_consumi where at > now() - interval '40 days')
  select (select min(coalesce(e.elaborato_at, e.ricevuto_at)) from eventi e
           where e.fonte = 'mail' and (e.esito ilike '%usage limits%' or e.esito ilike '%credit balance%')
             and coalesce(e.elaborato_at, e.ricevuto_at) > coalesce(ok.at, now() - interval '40 days')),
         (select count(*) from eventi e
           where e.fonte = 'mail' and (e.esito ilike '%usage limits%' or e.esito ilike '%credit balance%')
             and coalesce(e.elaborato_at, e.ricevuto_at) > coalesce(ok.at, now() - interval '40 days')),
         case when err.credito then 'credito API finito' else 'tetto di spesa mensile raggiunto' end
    from err, ok
   where err.at > now() - interval '48 hours' and (ok.at is null or ok.at < err.at);
$$;
revoke execute on function _tc_claude_blocco() from public, anon, authenticated;

-- Per la barra rossa del gestionale (solo admin)
create or replace function tc_claude_stato()
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare b record;
begin
  if not app_is_admin() then return jsonb_build_object('success', true, 'bloccato', false); end if;
  select * into b from _tc_claude_blocco();
  if not found then return jsonb_build_object('success', true, 'bloccato', false); end if;
  return jsonb_build_object('success', true, 'bloccato', true, 'dal', b.dal, 'mail', b.mail, 'motivo', b.motivo);
end;
$$;
revoke execute on function tc_claude_stato() from public, anon;
grant  execute on function tc_claude_stato() to authenticated;

-- Nel Centro di controllo (problemi dei collegamenti e scheda del servizio Claude)
do $$
declare v text;
begin
  select pg_get_functiondef('_tc_problemi'::regproc) into v;
  if v not like '%claude-limite%' then
    v := replace(v, E'  union all\n  select ''tracking'',',
      E'  union all\n  select ''claude-limite'', ''Claude BLOCCATO (''|| motivo || '') dalle '' || to_char(dal at time zone ''Europe/Rome'', ''HH24:MI "del" DD/MM'')\n'
      || E'       || '': '' || mail || '' mail non analizzate (niente bozze, svincoli, risposte automatiche). Alza il limite nella Console Anthropic → Limiti di spesa''\n'
      || E'    from _tc_claude_blocco()\n'
      || E'  union all\n  select ''tracking'',');
    execute v;
  end if;
end $$;

-- Messaggio agli admin (Messaggi del gestionale), ripetuto ogni 3 ore finché dura
create or replace function _tc_avviso_claude()
returns void security definer set search_path = public language plpgsql as $$
declare b record;
begin
  select * into b from _tc_claude_blocco();
  if not found then
    delete from avvisi_collegamenti where chiave = 'claude-limite';
    return;
  end if;
  if exists (select 1 from avvisi_collegamenti where chiave = 'claude-limite' and ultimo_at > now() - interval '3 hours') then return; end if;
  insert into avvisi_collegamenti (chiave) values ('claude-limite') on conflict (chiave) do update set ultimo_at = now();
  perform _tc_avvisa_admin('🛑 Claude è BLOCCATO: ' || b.motivo || ' (dalle '
    || to_char(b.dal at time zone 'Europe/Rome', 'HH24:MI "del" DD/MM') || '). '
    || b.mail || ' mail non analizzate: niente bozze, svincoli né risposte automatiche finché non riparte. '
    || 'Alza il limite su platform.claude.com → Spesa e utilizzo → Limiti di spesa, poi le mail vanno rimesse in coda.');
end;
$$;
revoke execute on function _tc_avviso_claude() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'avviso-claude') then perform cron.unschedule('avviso-claude'); end if;
  perform cron.schedule('avviso-claude', '*/10 * * * *', 'select _tc_avviso_claude()');
end $$;
