-- ════════════════════════════════════════════════════════
-- T&C Factory — Mail a GLS sempre in Bozze (Riccardo 2026-12-18: «le invio io manualmente»)
--
--   • mail_bozze.allegati: file nello storage da allegare aprendo la bozza ([{ bucket, percorso, nome, tipo }]),
--     es. modulo e documento del disconoscimento firma.
--   • mail_bozze.dopo_invio: cosa fa mail-send quando la bozza parte, es. { "disconoscimento": <id pratica> }
--     (pratica «Inviato a GLS» e conferma al cliente).
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table mail_bozze add column if not exists allegati jsonb not null default '[]'::jsonb;
alter table mail_bozze add column if not exists dopo_invio jsonb;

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
      'creata_da', b.creata_da, 'filo', b.filo, 'allegati', b.allegati, 'pratica', b.dopo_invio->>'disconoscimento')
      order by coalesce(b.aggiornata_at, b.created_at) desc)
    from mail_bozze b where (b.per = v_me or app_is_admin_bozze()) and b.inviata_at is null
  ), '[]'::jsonb));
end;
$$;
revoke execute on function tc_mail_bozze() from public, anon;
grant  execute on function tc_mail_bozze() to authenticated;

-- Centro di controllo → Mail: quando si preparano le mail a GLS (mai in automatico)
update mail_testi set quando = 'Quando un cliente corregge l''indirizzo di un ordine già spedito e in viaggio: il cervello la prepara in Mail → Bozze, una volta per tracking, se la mail arriva dall''email dell''ordine e l''indirizzo nuovo è completo. La invia una persona, prima della risposta al cliente.' where id = 'gls-correzione';
update mail_testi set quando = 'Quando si preme «Invia risposta» e la risposta al cliente dice che abbiamo sollecitato GLS: la mail a GLS si prepara in Bozze e si apre dopo la risposta. La invia una persona. Solo il primo sollecito, e solo se a GLS non è mai stata scritta nessuna mail per quel tracking.' where id = 'gls-sollecito';
update mail_testi set quando = 'Quando una spedizione con etichetta LU86 non ha nessuna scansione GLS da 2 a 10 giorni lavorativi dalla spedizione: si prepara in Mail → Bozze la richiesta a GLS (ritirata? nuovo numero?). Una volta per spedizione. La invia una persona.' where id = 'gls-rietichettata';
update mail_testi set quando = 'Quando il cliente carica il modulo di disconoscimento firmato e il documento d''identità: la mail a GLS si prepara in Mail → Bozze coi file allegati (anche dal tasto «Apri la mail a GLS» della pratica). Quando la invii, la pratica diventa «da rispedire».' where id = 'gls-disconoscimento';
update mail_testi set quando = 'Quando la mail a GLS col modulo di disconoscimento (preparata in Bozze) viene inviata. Sempre attiva.' where id = 'disconoscimento-conferma';
