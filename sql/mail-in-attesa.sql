-- Tasto «In attesa» nella conversazione (2026-12-23): quando chiediamo qualcosa al cliente e il giudizio non lo capisce,
-- la mail si mette a mano in attesa. Vale finché non arriva un messaggio nuovo (come le altre correzioni a mano).
create or replace function tc_mail_segna(p_casella text, p_filo text, p_stato text)
returns jsonb security definer set search_path = public language plpgsql as $$
declare v_id uuid; v_motivo text;
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  if p_stato not in ('rispondere', 'risolta', 'risolvere', 'attesa') then return jsonb_build_object('success', false, 'error', 'Stato non valido'); end if;
  select m.id into v_id from mail_messaggi m
   where m.casella_id = p_casella and m.filo = p_filo and (m.direzione = 'out' or not m.automatica)
   order by m.ricevuto_at desc limit 1;
  if v_id is null then return jsonb_build_object('success', false, 'error', 'Conversazione non trovata'); end if;
  if p_stato = 'risolvere' then
    select g.motivo into v_motivo from mail_giudizi g
     where g.casella_id = p_casella and g.filo = p_filo and g.messaggio_id = v_id and g.motivo not like 'Segnata da %';
  elsif p_stato = 'attesa' then
    v_motivo := 'Aspettiamo la risposta del cliente (segnata da ' || app_nickname() || ')';
  end if;
  insert into mail_giudizi (casella_id, filo, messaggio_id, stato, motivo, deciso_da, tentativi, at)
  values (p_casella, p_filo, v_id, p_stato, coalesce(v_motivo, 'Segnata da ' || app_nickname()), app_nickname(), 0, now())
  on conflict (casella_id, filo) do update set messaggio_id = excluded.messaggio_id, stato = excluded.stato,
    motivo = excluded.motivo, deciso_da = excluded.deciso_da, tentativi = 0, at = now();
  update mail_messaggi set nessuna_risposta_at = null, nessuna_risposta_da = null
   where casella_id = p_casella and filo = p_filo and nessuna_risposta_at is not null and p_stato in ('rispondere', 'risolvere', 'attesa');
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_mail_segna(text, text, text) from public, anon;
grant  execute on function tc_mail_segna(text, text, text) to authenticated;
