-- Tag delle mail per tipologia (richiesta di Riccardo 2026-12-12)
--   Tipologie: Giacenza, Senza risposta, Aspetta il cliente, Contabile (fatture e pagamenti), Reclamo, Rimborso.
--   Argomenti dal cervello restano (Stato ordine, Modifica, Preventivo, Info prodotto, Reso o cambio);
--   «Problema» diventa Reclamo e «Pagamento» entra in Contabile.
--   Risolta: la conversazione ha avuto la risposta automatica e non serve altro (nessun task aperto, il cliente
--   non ha riscritto dopo): nella lista è la spunta verde, e toglie Senza risposta e Aspetta il cliente.

insert into mail_tag (id, nome, colore, ordine, tipo, attivo) values
  ('reclamo', 'Reclamo', '#ef4444', 6, 'auto', true),
  ('risolta', 'Risolta in automatico', '#16a34a', 0, 'auto', true)
on conflict (id) do update set nome = excluded.nome, tipo = 'auto', attivo = true;
update mail_tag set attivo = false where id in ('arg_problema_ordine', 'arg_pagamenti');
update mail_tag set nome = 'Contabile', ordine = 5 where id = 'contabile';

-- La nostra mail chiede qualcosa al cliente? Solo il nostro testo, senza la parte citata; il «?» dei link non conta
create or replace function _tc_mail_chiede(p_testo text)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(
    (regexp_split_to_array(coalesce(p_testo, ''), E'\n(>|Il giorno [^\n]*ha scritto|On [^\n]*wrote|-----)'))[1]
      ~* '(\?(\s|$)|mandarci|mandaci|inviarci|inviaci|ci serve|ci servono|attendiamo|confermarci|ci confermi|ci indichi|indicarci|comunicarci|ci comunichi|scegli|preferisci)',
    false);
$$;

create or replace function _tc_mail_tag_auto(p_casella text, p_filo text)
returns text[] language plpgsql stable security definer set search_path = public as $$
declare
  v_ultima record; v_email text; v_store text; v_out text[] := '{}';
  v_oggi date := (now() at time zone 'Europe/Rome')::date;
  v_risolta boolean := false; v_auto timestamptz;
begin
  select m.id, m.direzione, m.ricevuto_at, m.automatica, coalesce(m.cartella_voluta, m.cartella) as cartella into v_ultima
    from mail_messaggi m where m.casella_id = p_casella and m.filo = p_filo order by m.ricevuto_at desc limit 1;
  if not found then return '{}'; end if;

  -- Argomento: dai task che il cervello ha fatto nascere dalle mail della conversazione
  v_out := v_out || array(
    select distinct 'arg_' || (t.analisi->>'categoria')
      from tasks t join mail_messaggi mm on mm.id = t.mail_id
     where mm.casella_id = p_casella and mm.filo = p_filo
       and coalesce(t.analisi->>'categoria', 'altro') not in ('altro', 'spam_phishing', 'nessuna_azione', 'bonifico', 'pagamenti'));

  -- Cliente della conversazione (ultima mail arrivata, o destinatario della nostra)
  select lower(m.da_email) into v_email from mail_messaggi m
   where m.casella_id = p_casella and m.filo = p_filo and m.direzione = 'in' and m.da_email is not null
   order by m.ricevuto_at desc limit 1;
  if v_email is null then
    select lower(trim(split_part(m.a, ',', 1))) into v_email from mail_messaggi m
     where m.casella_id = p_casella and m.filo = p_filo and m.direzione = 'out' order by m.ricevuto_at desc limit 1;
  end if;
  select store_id into v_store from mail_caselle where id = p_casella;

  -- Rimborso: chiesto nella mail o pratica di rimborso del cliente
  if exists (select 1 from tasks t join mail_messaggi mm on mm.id = t.mail_id
              where mm.casella_id = p_casella and mm.filo = p_filo and (t.analisi->>'rimborso')::boolean is true)
     or (v_email is not null and exists (select 1 from pratiche p where p.tipo = 'rimborso' and lower(p.email) = v_email
                                            and p.negozio = v_store and coalesce(p.prova, false) = false)) then
    v_out := v_out || 'rimborso'::text;
  end if;

  -- Reclamo: problema con l'ordine secondo il cervello, o pratica aperta in Resi e reclami
  if exists (select 1 from tasks t join mail_messaggi mm on mm.id = t.mail_id
              where mm.casella_id = p_casella and mm.filo = p_filo
                and (t.analisi->>'categoria' = 'problema_ordine' or coalesce(t.analisi->>'pratica', '') not in ('', 'nessuna')))
     or (v_email is not null and exists (select 1 from pratiche p where lower(p.email) = v_email and p.negozio = v_store
                                            and p.stato <> 'chiusa' and coalesce(p.prova, false) = false)) then
    v_out := v_out || 'reclamo'::text;
  end if;

  -- Contabile: fatture e pagamenti (categoria o tipo del task, oppure l'oggetto della mail)
  if exists (select 1 from tasks t join mail_messaggi mm on mm.id = t.mail_id left join task_tipi tt on tt.id = t.tipo_id
              where mm.casella_id = p_casella and mm.filo = p_filo
                and (t.analisi->>'categoria' in ('bonifico', 'pagamenti')
                     or tt.nome in ('Riscontro pagamento con bonifico', 'Pagamenti e fatture', 'Emettere fattura', 'Incassare')))
     or exists (select 1 from mail_messaggi mm where mm.casella_id = p_casella and mm.filo = p_filo and mm.direzione = 'in'
                  and mm.oggetto ~* '(fattur|nota di credito|bonific|pagament|estratto conto|insolut|scadut|contabile|ricevuta)'
                  and mm.oggetto !~* '^notifica di pagamento ricevuto') then   -- PayPal: un avviso per ogni ordine pagato
    v_out := v_out || 'contabile'::text;
  end if;

  -- Giacenza: un pacco del cliente fermo da GLS, non ancora consegnato
  if v_email is not null and exists (
    select 1 from spedizioni_tracking st join shopify_orders o on o.id = st.ordine_id
     where o.store_id = v_store and lower(o.email) = v_email and st.consegnata_at is null
       and st.problema in ('Giacenza in deposito GLS', 'Indirizzo errato', 'Prima consegna non riuscita',
                           'Seconda consegna non riuscita', 'Da ritirare al GLS Point')) then
    v_out := v_out || 'giacenza'::text;
  end if;

  -- Risolta in automatico: c'è stata la risposta automatica, nessun task aperto, il cliente non ha riscritto dopo
  select max(t.risposta_inviata_at) into v_auto from tasks t join mail_messaggi mm on mm.id = t.mail_id
   where mm.casella_id = p_casella and mm.filo = p_filo and t.analisi->>'automatica' = 'true' and t.risposta_inviata_at is not null;
  if v_auto is not null
     and not exists (select 1 from tasks t join mail_messaggi mm on mm.id = t.mail_id
                      where mm.casella_id = p_casella and mm.filo = p_filo and t.stato not in ('completato', 'non_completato'))
     and not exists (select 1 from mail_messaggi m where m.casella_id = p_casella and m.filo = p_filo
                      and m.direzione = 'in' and not m.automatica and m.ricevuto_at > v_auto) then
    v_risolta := true;
    v_out := v_out || 'risolta'::text;
  end if;

  -- Tempi, in giorni lavorativi (senza sabato, domenica, festivi e chiusure del Planner)
  -- Non conta se l'ultima mail è già gestita: task chiuso, o scartata dal cervello (un "grazie", spam)
  if not v_risolta and v_ultima.direzione = 'in' and not v_ultima.automatica and v_ultima.cartella = 'inbox'
     and not exists (select 1 from tasks t where t.mail_id = v_ultima.id and t.stato in ('completato', 'non_completato'))
     and not exists (select 1 from eventi e where e.fonte = 'mail' and e.payload->>'mail_id' = v_ultima.id::text
                       and (e.esito like 'Scartata%' or e.esito like 'Segnata come spam%'))
     and tc_giorni_lavorativi((v_ultima.ricevuto_at at time zone 'Europe/Rome')::date, v_oggi) >= 1 then
    v_out := v_out || 'senza_risposta'::text;
  end if;
  -- Aspetta il cliente solo se nella nostra ultima mail gli chiediamo qualcosa (domanda o richiesta di dati,
  -- foto, conferme): le risposte che non chiedono niente non aspettano nessuno (Riccardo 2026-12-12: erano 111, 12 vere)
  if not v_risolta and v_ultima.direzione = 'out'
     and _tc_mail_chiede((select m.testo from mail_messaggi m where m.id = v_ultima.id))
     and not exists (select 1 from mail_messaggi m where m.casella_id = p_casella and m.filo = p_filo and m.direzione = 'in'
                       and coalesce(m.cartella_voluta, m.cartella) = 'cestino')
     and tc_giorni_lavorativi((v_ultima.ricevuto_at at time zone 'Europe/Rome')::date, v_oggi) >= 3 then
    v_out := v_out || 'aspetta_cliente'::text;
  end if;

  return array(select x from unnest(v_out) x join mail_tag t on t.id = x and t.attivo);
end;
$$;
revoke execute on function _tc_mail_tag_auto(text, text) from public, anon, authenticated;
