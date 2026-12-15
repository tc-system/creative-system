-- ════════════════════════════════════════════════════════
-- T&C Factory — Permesso «Ordini non pagati» (Brand → Non pagati)
--
--   La pagina la vedono gli admin e chi ha app_users.vede_pagamenti, sempre se ha la scheda Brand.
--   Chi non è admin non legge shopify_orders: riceve solo gli ordini da pagare, da tc_ordini_non_pagati.
--   La spunta «pagato» passa dalla funzione ordini-dati, che controlla lo stesso permesso.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table app_users add column if not exists vede_pagamenti boolean not null default false;
-- Il gestionale legge le colonne di app_users col permesso per colonna (vedi account-senza-ruoli.sql)
grant select (vede_pagamenti) on app_users to authenticated;

create or replace function tc_pagamenti_permesso() returns boolean
language sql stable security definer set search_path = public as $$
  select app_is_admin() or (app_vede_scheda('comunicazione') and exists (
           select 1 from app_users u where u.auth_id = auth.uid() and u.vede_pagamenti));
$$;
revoke execute on function tc_pagamenti_permesso() from public, anon;
grant  execute on function tc_pagamenti_permesso() to authenticated;

create or replace function tc_ordini_non_pagati() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not coalesce(tc_pagamenti_permesso(), false) then
    return jsonb_build_object('success', false, 'error', 'Serve il permesso Ordini non pagati');
  end if;
  return jsonb_build_object('success', true, 'ordini', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.creato_at desc) from (
      select id, store_id, numero, creato_at, annullato_at, cliente, email, telefono, totale, valuta, stato_pagamento,
             stato_evasione, tracking, righe, indirizzo, spedizione, ritiro, pagamento
        from shopify_orders
       where annullato_at is null
         and stato_pagamento not in ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'VOIDED')
    ) x), '[]'::jsonb));
end;
$$;
revoke execute on function tc_ordini_non_pagati() from public, anon;
grant  execute on function tc_ordini_non_pagati() to authenticated;

-- Permessi dell'account: schede, gestione economica, corrispettivi e ordini non pagati
-- (p_pagamenti null = resta com'è: pagine del gestionale ancora aperte con la versione di prima)
drop function if exists tc_set_user_access(text, jsonb, boolean, boolean);
create or replace function tc_set_user_access(p_nickname text, p_schede jsonb, p_economia boolean, p_corrispettivi boolean default false, p_pagamenti boolean default null)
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
         vede_corrispettivi = coalesce(p_corrispettivi, false),
         vede_pagamenti = coalesce(p_pagamenti, vede_pagamenti)
   where nickname = lower(trim(p_nickname));
  if not found then return jsonb_build_object('success', false, 'error', 'Utente non trovato'); end if;

  insert into activity_log (user_nickname, action, details)
  values (v_me, 'Permessi account modificati', jsonb_build_object('utente', lower(trim(p_nickname)), 'schede', p_schede,
          'economia', coalesce(p_economia, false), 'corrispettivi', coalesce(p_corrispettivi, false), 'pagamenti', p_pagamenti));
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_set_user_access(text, jsonb, boolean, boolean, boolean) from public, anon;
grant  execute on function tc_set_user_access(text, jsonb, boolean, boolean, boolean) to authenticated;

-- Lisa: riscontro dei bonifici (2026-12-15)
update app_users set vede_pagamenti = true where nickname = 'lisa';
