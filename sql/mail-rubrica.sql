-- ════════════════════════════════════════════════════════
-- MAIL: SUGGERIMENTI DEI DESTINATARI
-- Scrivendo nel campo «A» della mail nuova escono gli indirizzi già usati: chi ci ha scritto (da_email) e a chi
-- abbiamo scritto noi (campo a delle inviate), i più usati per primi. Gessica di GLS c'è sempre.
-- Escluse le nostre caselle e gli indirizzi che non rispondono (noreply, mailer-daemon…).
-- ════════════════════════════════════════════════════════

create or replace function tc_mail_rubrica(p_cerca text)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare v_q text := lower(trim(coalesce(p_cerca, '')));
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  if length(v_q) < 2 then return jsonb_build_object('success', true, 'indirizzi', '[]'::jsonb); end if;
  return jsonb_build_object('success', true, 'indirizzi', coalesce((
    select jsonb_agg(jsonb_build_object('email', r.email, 'nome', r.nome, 'n', r.n) order by r.n desc, r.ultima desc)
      from (
        select t.email, (array_agg(t.nome order by t.at desc) filter (where coalesce(t.nome, '') <> ''))[1] as nome,
               count(*) as n, max(t.at) as ultima
          from (
            select lower(trim(m.da_email)) as email, nullif(trim(m.da_nome), '') as nome, m.ricevuto_at as at
              from mail_messaggi m where m.direzione = 'in' and m.da_email is not null
            union all
            select lower(x[1]), null, m.ricevuto_at
              from mail_messaggi m, regexp_matches(coalesce(m.a, ''), '([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})', 'g') x
             where m.direzione = 'out'
            union all
            select 'gessica.bartoli@gls-italy.com', 'Gessica Bartoli · GLS', now()
          ) t
         where t.email like '%@%'
           and t.email !~ '(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce)'
           and t.email not in (select lower(indirizzo) from mail_caselle)
           and (t.email like '%' || v_q || '%' or lower(coalesce(t.nome, '')) like '%' || v_q || '%')
         group by t.email
         order by count(*) desc, max(t.at) desc
         limit 8
      ) r
  ), '[]'::jsonb));
end;
$$;
revoke execute on function tc_mail_rubrica(text) from public, anon;
grant  execute on function tc_mail_rubrica(text) to authenticated;
