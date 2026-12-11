-- ════════════════════════════════════════════════════════
-- T&C Factory — Mail: bozze salvate e vista "Senza risposta" (2026-12-11)
--
--   • mail_bozze.filo: bozza di una risposta (casella + filo); senza filo è una mail nuova.
--     Una sola bozza di risposta per persona e conversazione.
--   • tc_mail_bozza_salva: salva o aggiorna la bozza della persona collegata.
--     La risposta suggerita dal cervello non si salva (lo controlla la pagina: si salva solo il testo scritto).
--   • tc_mail_lista, vista 'senza_risposta': in arrivo, con l'ultimo messaggio (escluse le automatiche) del cliente.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table mail_bozze add column if not exists filo text;
alter table mail_bozze add column if not exists aggiornata_at timestamptz;
create unique index if not exists mail_bozze_filo_uq on mail_bozze (per, casella_id, filo) where inviata_at is null and filo is not null;

create or replace function tc_mail_bozze()
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare v_me text;
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  select nickname into v_me from app_users where auth_id = auth.uid();
  return jsonb_build_object('success', true, 'bozze', coalesce((
    select jsonb_agg(jsonb_build_object('id', b.id, 'casella_id', b.casella_id, 'a', b.a, 'a_nome', b.a_nome,
      'oggetto', b.oggetto, 'testo', b.testo, 'nota', b.nota, 'created_at', b.created_at,
      'aggiornata_at', coalesce(b.aggiornata_at, b.created_at), 'per', b.per, 'mia', b.per = v_me,
      'creata_da', b.creata_da, 'filo', b.filo) order by coalesce(b.aggiornata_at, b.created_at) desc)
    from mail_bozze b where (b.per = v_me or app_is_admin_bozze()) and b.inviata_at is null
  ), '[]'::jsonb));
end;
$$;
revoke execute on function tc_mail_bozze() from public, anon;
grant  execute on function tc_mail_bozze() to authenticated;

create or replace function tc_mail_bozza_salva(p_id uuid, p_casella text, p_a text, p_a_nome text, p_oggetto text, p_testo text, p_filo text default null)
returns jsonb security definer set search_path = public language plpgsql as $$
declare v_me text; v_id uuid;
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  select nickname into v_me from app_users where auth_id = auth.uid();
  if v_me is null then return jsonb_build_object('success', false, 'error', 'Utente non trovato'); end if;
  if nullif(trim(coalesce(p_testo, '')), '') is null then return jsonb_build_object('success', false, 'error', 'La bozza è vuota'); end if;
  if not exists (select 1 from mail_caselle where id = p_casella and attivo) then return jsonb_build_object('success', false, 'error', 'Casella non attiva'); end if;
  if p_id is not null then
    update mail_bozze set casella_id = p_casella, a = coalesce(trim(p_a), ''), a_nome = nullif(trim(coalesce(p_a_nome, '')), ''),
      oggetto = coalesce(trim(p_oggetto), ''), testo = p_testo, aggiornata_at = now()
    where id = p_id and (per = v_me or app_is_admin_bozze()) and inviata_at is null
    returning id into v_id;
    if v_id is null then return jsonb_build_object('success', false, 'error', 'Bozza non trovata'); end if;
  elsif p_filo is not null then
    insert into mail_bozze (per, casella_id, a, a_nome, oggetto, testo, creata_da, filo, aggiornata_at)
    values (v_me, p_casella, coalesce(trim(p_a), ''), nullif(trim(coalesce(p_a_nome, '')), ''), coalesce(trim(p_oggetto), ''), p_testo, v_me, p_filo, now())
    on conflict (per, casella_id, filo) where inviata_at is null and filo is not null
    do update set a = excluded.a, a_nome = excluded.a_nome, oggetto = excluded.oggetto, testo = excluded.testo, aggiornata_at = now()
    returning id into v_id;
  else
    insert into mail_bozze (per, casella_id, a, a_nome, oggetto, testo, creata_da, aggiornata_at)
    values (v_me, p_casella, coalesce(trim(p_a), ''), nullif(trim(coalesce(p_a_nome, '')), ''), coalesce(trim(p_oggetto), ''), p_testo, v_me, now())
    returning id into v_id;
  end if;
  return jsonb_build_object('success', true, 'id', v_id);
end;
$$;
revoke execute on function tc_mail_bozza_salva(uuid, text, text, text, text, text, text) from public, anon;
grant  execute on function tc_mail_bozza_salva(uuid, text, text, text, text, text, text) to authenticated;

CREATE OR REPLACE FUNCTION public.tc_mail_lista(p_casella text, p_vista text, p_cerca text, p_prima timestamp with time zone, p_limite integer DEFAULT 50, p_tag text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_cerca text := nullif(trim(coalesce(p_cerca, '')), '');
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  return jsonb_build_object('success', true, 'fili', coalesce((
    select jsonb_agg(z.f order by z.ultima desc) from (
    select y.f || jsonb_build_object('tag', to_jsonb(y.tag)) as f, y.ultima from (
      select x.f, x.ultima, _tc_mail_tag(x.casella_id, x.filo) as tag
      from (
        select m.casella_id, m.filo, jsonb_build_object(
          'casella_id', m.casella_id,
          'filo', m.filo,
          'ultima_at', max(m.ricevuto_at),
          'oggetto', (array_agg(m.oggetto order by m.ricevuto_at))[1],
          'persona', coalesce((array_agg(coalesce(nullif(m.da_nome, ''), m.da_email) order by m.ricevuto_at desc) filter (where m.direzione = 'in'))[1],
                              (array_agg(m.a order by m.ricevuto_at desc) filter (where m.direzione = 'out'))[1]),
          'email', coalesce((array_agg(m.da_email order by m.ricevuto_at desc) filter (where m.direzione = 'in'))[1],
                            (array_agg(m.a order by m.ricevuto_at desc) filter (where m.direzione = 'out'))[1]),
          'anteprima', left(regexp_replace(coalesce((array_agg(m.testo order by m.ricevuto_at desc) filter (where m.testo is not null))[1], ''), '\s+', ' ', 'g'), 220),
          'messaggi', count(*),
          'non_lette', count(*) filter (where m.direzione = 'in' and m.letta_at is null),
          'allegati', coalesce(sum(jsonb_array_length(m.allegati)), 0),
          'ultima_out', (array_agg(m.direzione order by m.ricevuto_at desc))[1] = 'out',
          'automatica', bool_and(m.automatica or m.direzione = 'out')
        ) as f, max(m.ricevuto_at) as ultima
        from mail_messaggi m
        where (p_casella is null or m.casella_id = any(string_to_array(p_casella, ',')))
        group by m.casella_id, m.filo
        having
          case coalesce(p_vista, 'arrivo')
            when 'arrivo'     then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'senza_risposta' then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
                                   and (array_agg(m.direzione order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] = 'in'
            when 'da_leggere' then bool_or(m.direzione = 'in' and not m.automatica and m.letta_at is null and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'inviate'    then bool_or(m.direzione = 'out')
                                   and (not bool_or(m.direzione = 'in') or bool_or(m.direzione = 'in' and coalesce(m.cartella_voluta, m.cartella) <> 'cestino'))
            when 'archivio'   then bool_or(m.direzione = 'in' and coalesce(m.cartella_voluta, m.cartella) = 'archivio')
                                   and not bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'cestino'    then bool_or(m.direzione = 'in' and coalesce(m.cartella_voluta, m.cartella) = 'cestino')
                                   and not bool_or(m.direzione = 'in' and coalesce(m.cartella_voluta, m.cartella) <> 'cestino')
            else true end
          and (p_prima is null or max(m.ricevuto_at) < p_prima)
          and (v_cerca is null or bool_or(
                m.oggetto ilike '%' || v_cerca || '%' or m.da_email ilike '%' || v_cerca || '%'
                or m.da_nome ilike '%' || v_cerca || '%' or m.a ilike '%' || v_cerca || '%'
                or m.testo ilike '%' || v_cerca || '%'))
      ) x
    ) y
    where p_tag is null or p_tag = any(y.tag)
    order by y.ultima desc
    limit least(greatest(coalesce(p_limite, 50), 1), 200)
    ) z
  ), '[]'::jsonb));
end;
$function$;
