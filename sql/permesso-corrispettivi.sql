-- ════════════════════════════════════════════════════════
-- T&C Factory — Permesso «Corrispettivi» separato dalla gestione economica
--
--   La scheda Corrispettivi la vede chi ha la gestione economica OPPURE il permesso
--   app_users.vede_corrispettivi (es. chi deve vedere gli incassi ma non Cassa e costi),
--   sempre se ha la scheda tra le sue.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table app_users add column if not exists vede_corrispettivi boolean not null default false;
-- Il gestionale legge le colonne di app_users col permesso per colonna (vedi account-senza-ruoli.sql)
grant select (vede_corrispettivi) on app_users to authenticated;

create or replace function _tc_corrispettivi_permesso() returns boolean
language sql stable security definer set search_path = public as $$
  select (app_can_view_economics() or exists (
            select 1 from app_users u where u.auth_id = auth.uid() and u.vede_corrispettivi))
     and app_vede_scheda('corrispettivi');
$$;
revoke execute on function _tc_corrispettivi_permesso() from public, anon, authenticated;

-- Permessi dell'account: schede, gestione economica e corrispettivi
drop function if exists tc_set_user_access(text, jsonb, boolean);
create or replace function tc_set_user_access(p_nickname text, p_schede jsonb, p_economia boolean, p_corrispettivi boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_me text := app_nickname();
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin possono cambiare i permessi'); end if;
  if lower(trim(p_nickname)) = v_me then return jsonb_build_object('success', false, 'error', 'Non puoi cambiare i tuoi permessi'); end if;
  if p_schede is not null and jsonb_typeof(p_schede) <> 'array' then
    return jsonb_build_object('success', false, 'error', 'Schede non valide');
  end if;

  update app_users
     set schede = p_schede,
         can_view_economics = coalesce(p_economia, false),
         vede_corrispettivi = coalesce(p_corrispettivi, false)
   where nickname = lower(trim(p_nickname));
  if not found then return jsonb_build_object('success', false, 'error', 'Utente non trovato'); end if;

  insert into activity_log (user_nickname, action, details)
  values (v_me, 'Permessi account modificati', jsonb_build_object('utente', lower(trim(p_nickname)), 'schede', p_schede,
          'economia', coalesce(p_economia, false), 'corrispettivi', coalesce(p_corrispettivi, false)));
  return jsonb_build_object('success', true);
end;
$$;

revoke execute on function tc_set_user_access(text, jsonb, boolean, boolean) from public, anon;
grant  execute on function tc_set_user_access(text, jsonb, boolean, boolean) to authenticated;

-- Lisa: solo i corrispettivi (2026-12-04)
update app_users set vede_corrispettivi = true where nickname = 'lisa';
