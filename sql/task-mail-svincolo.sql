-- ════════════════════════════════════════════════════════
-- tc_task_mail per i task di svincolo (2026-12-20): oltre alla mail del cliente
-- restituisce la nostra mail a cui risponde (avviso di giacenza), il problema GLS
-- e l'indirizzo dell'ordine, per la finestra a tre sezioni. Si può rieseguire.
-- ════════════════════════════════════════════════════════
create or replace function tc_task_mail(p_task uuid)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare t tasks%rowtype; m mail_messaggi%rowtype; n mail_messaggi%rowtype; v_sv jsonb; v_extra jsonb := '{}';
begin
  select * into t from tasks where id = p_task;
  if not found or not (app_is_admin() or t.assegnato_a = app_nickname() or (t.assegnato_a is null and app_is_staff())) then
    return jsonb_build_object('success', false, 'error', 'Task non trovato');
  end if;
  select * into m from mail_messaggi where id = t.mail_id;
  if not found then return jsonb_build_object('success', false, 'error', 'Mail non trovata'); end if;
  v_sv := t.analisi->'svincolo';
  if v_sv ? 'tracking' then
    -- La nostra mail a cui il cliente risponde: per message-id, altrimenti l'ultima nostra a lui da quella casella
    select * into n from mail_messaggi where direzione = 'out' and casella_id = m.casella_id
      and (message_id = m.in_reply_to or (lower(a) like '%' || lower(m.da_email) || '%' and ricevuto_at < m.ricevuto_at))
      order by (message_id = m.in_reply_to) desc nulls last, ricevuto_at desc limit 1;
    v_extra := jsonb_build_object(
      'nostra', case when n.id is null then null else jsonb_build_object('oggetto', n.oggetto, 'ricevuto_at', n.ricevuto_at, 'testo', n.testo) end,
      'spedizione', (select jsonb_build_object('problema', s.problema, 'ultimo_evento', s.ultimo_evento, 'ultimo_at', s.ultimo_at)
                       from spedizioni_tracking s where s.numero = v_sv->>'tracking' limit 1),
      'ordine', (select jsonb_build_object('cliente', o.cliente, 'indirizzo', o.indirizzo)
                   from shopify_orders o where o.numero = v_sv->>'ordine' and o.store_id = coalesce(v_sv->>'negozio', o.store_id) limit 1));
  end if;
  return jsonb_build_object('success', true, 'mail', jsonb_build_object(
    'da_email', m.da_email, 'da_nome', m.da_nome, 'oggetto', m.oggetto,
    'ricevuto_at', m.ricevuto_at, 'testo', m.testo, 'allegati', m.allegati)) || v_extra;
end;
$$;
revoke execute on function tc_task_mail(uuid) from public, anon;
grant execute on function tc_task_mail(uuid) to authenticated;
