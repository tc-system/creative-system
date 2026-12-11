-- ════════════════════════════════════════════════════════
-- T&C Factory — Mail: "Non necessita risposta" (2026-12-11)
--   • mail_messaggi.nessuna_risposta_at/_da: la mail ricevuta non ha bisogno di risposta.
--   • tc_mail_nessuna_risposta: segna (o toglie) le mail ricevute della conversazione;
--     esce da "Senza risposta" finché il cliente non scrive di nuovo.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table mail_messaggi add column if not exists nessuna_risposta_at timestamptz;
alter table mail_messaggi add column if not exists nessuna_risposta_da text;

create or replace function tc_mail_nessuna_risposta(p_casella text, p_filo text, p_si boolean default true)
returns jsonb security definer set search_path = public language plpgsql as $$
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  if p_si then
    update mail_messaggi set nessuna_risposta_at = now(), nessuna_risposta_da = app_nickname()
     where casella_id = p_casella and filo = p_filo and direzione = 'in' and nessuna_risposta_at is null;
  else
    update mail_messaggi set nessuna_risposta_at = null, nessuna_risposta_da = null
     where casella_id = p_casella and filo = p_filo and direzione = 'in';
  end if;
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_mail_nessuna_risposta(text, text, boolean) from public, anon;
grant  execute on function tc_mail_nessuna_risposta(text, text, boolean) to authenticated;

CREATE OR REPLACE FUNCTION public.tc_mail_filo(p_casella text, p_filo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_messaggi jsonb;
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;

  select jsonb_agg(jsonb_build_object(
           'id', m.id, 'direzione', m.direzione, 'da_email', m.da_email, 'da_nome', m.da_nome, 'a', m.a,
           'oggetto', m.oggetto, 'ricevuto_at', m.ricevuto_at, 'testo', m.testo, 'testo_citato', m.testo_citato,
           'allegati', m.allegati, 'automatica', m.automatica, 'message_id', m.message_id,
           'letta_at', m.letta_at, 'letta_da', m.letta_da, 'nessuna_risposta_at', m.nessuna_risposta_at,
           'cartella', coalesce(m.cartella_voluta, m.cartella), 'in_spostamento', m.cartella_voluta is not null,
           'sposta_errore', m.sposta_errore) order by m.ricevuto_at)
    into v_messaggi
    from mail_messaggi m where m.casella_id = p_casella and m.filo = p_filo;
  if v_messaggi is null then return jsonb_build_object('success', false, 'error', 'Conversazione non trovata'); end if;

  update mail_messaggi set letta_at = now(), letta_da = app_nickname()
   where casella_id = p_casella and filo = p_filo and letta_at is null;

  return jsonb_build_object('success', true, 'messaggi', v_messaggi, 'tasks', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', t.id, 'titolo', t.titolo, 'stato', t.stato, 'assegnato_a', t.assegnato_a, 'mail_id', t.mail_id,
             'bozza_risposta', t.bozza_risposta, 'risposta_inviata_at', t.risposta_inviata_at,
             'tracking', nullif(coalesce(t.analisi->'svincolo'->>'tracking', t.analisi->'spedizione'->>'tracking', t.analisi->'chiamare_cliente'->0->>'tracking'), ''),
             'chiamare', t.analisi ? 'chiamare_cliente',
             'svincolo', nullif(nullif(t.analisi->'svincolo'->>'scelta', ''), 'nessuna'),
             'indirizzo', (
               select jsonb_build_object('ordine_id', o.id, 'numero', o.numero, 'attuale', o.indirizzo,
                        'proposto', coalesce(t.analisi->'indirizzo_proposto', t.analisi->'indirizzo_nuovo', t.analisi->'memoria'->'indirizzo'),
                        'telefono', nullif(t.analisi->'memoria'->>'telefono', ''))
                 from shopify_orders o
                where t.analisi->>'modifica' = 'indirizzo'
                  and coalesce(t.analisi->>'indirizzo_stato', '') <> 'applicato'
                  and o.annullato_at is null and o.stato_evasione = 'UNFULFILLED'
                  and o.store_id = coalesce(t.analisi->'indirizzo_ordine'->>'negozio', t.analisi->'ordini'->0->>'negozio')
                  and o.numero = coalesce(t.analisi->'indirizzo_ordine'->>'numero', t.analisi->'ordini'->0->>'numero')
                limit 1)) order by t.created_at)
      from tasks t join mail_messaggi m on m.id = t.mail_id
     where m.casella_id = p_casella and m.filo = p_filo
  ), '[]'::jsonb));
end;
$function$;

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
                                   and (array_agg(m.nessuna_risposta_at is null order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1]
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
