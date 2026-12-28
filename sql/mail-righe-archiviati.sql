-- ════════════════════════════════════════════════════════
-- T&C Factory — Mail a righe e Archiviati (richiesta di Riccardo 2026-12-19)
--   • Elenco: ogni conversazione porta telefono, ordine collegato (link Shopify) e un contesto corto
--     («Cambio indirizzo», «Svincolo giacenza»…). Il contesto lo scrive mail-giudizio (Haiku); per le conversazioni
--     giudicate prima si ricava da task e tag.
--   • «Risolte» nel gestionale si chiama Archiviati. Una conversazione segnata risolta da una persona o da un'azione
--     resta lì anche se partono altre nostre mail: torna fuori solo quando il cliente riscrive (e Haiku rigiudica:
--     un «grazie» la lascia archiviata, una richiesta la rimette in Da rispondere).
--   • Archiviazione automatica quando si fa l'azione chiesta dalla mail (trigger sui task):
--       svincolo mandato a GLS, indirizzo cambiato su Shopify (dal cervello o a mano dalla mail),
--       ultimo task aperto della conversazione completato.
--   • Azione della riga (2026-12-19): il task aperto più utile della conversazione (cambio d'indirizzo da scrivere,
--     svincolo/giacenza, risposta pronta del cervello, altro task), per il tasto accanto a Leggi; tracking dell'ordine.
--   • Schede ridotte (2026-12-19): Tutte = vista 'attive' (in arrivo, non risolte), Archivio = vista 'archiviati'
--     (risolte + mail automatiche archiviate su Aruba), poi Bozze e Inviate.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table mail_giudizi add column if not exists contesto text;

-- Il giudizio di una persona o di un'azione («risolta», deciso_da non nullo) vale finché il cliente non riscrive
create or replace function _tc_mail_risolta_ferma(p_casella text, p_filo text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from mail_giudizi g join mail_messaggi gm on gm.id = g.messaggio_id
     where g.casella_id = p_casella and g.filo = p_filo and g.stato = 'risolta' and g.deciso_da is not null
       and not exists (select 1 from mail_messaggi x where x.casella_id = p_casella and x.filo = p_filo
                         and x.direzione = 'in' and not x.automatica and x.ricevuto_at > gm.ricevuto_at));
$$;
revoke execute on function _tc_mail_risolta_ferma(text, text) from public, anon, authenticated;

-- Stati: come prima (sql/mail-da-rispondere.sql), più la risolta «ferma» che non si perde con le nostre risposte
create or replace function _tc_mail_stati()
returns table (casella_id text, filo text, ultimo_id uuid, ultimo_dir text, ultimo_at timestamptz, email text, stato text, motivo text)
language sql stable security definer set search_path = public as $$
  with fili as (
    select m.casella_id, m.filo,
           (array_agg(m.id order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] as ultimo_id,
           (array_agg(m.direzione order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] as ultimo_dir,
           (array_agg(m.importato_at order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] as ultimo_at,
           (array_agg(m.nessuna_risposta_at is not null order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] as niente,
           (array_agg(lower(m.da_email) order by m.ricevuto_at desc) filter (where m.direzione = 'in' and not m.automatica))[1] as email
      from mail_messaggi m
     group by m.casella_id, m.filo
    having bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
  ), nostre as materialized (
    select m.casella_id, lower(m.a) as a, max(m.importato_at) as at from mail_messaggi m
     where m.direzione = 'out' and m.a is not null group by 1, 2
  ), stati (casella_id, filo, ultimo_id, ultimo_dir, ultimo_at, email, stato, motivo, deciso_da) as (
  select f.casella_id, f.filo, f.ultimo_id, f.ultimo_dir, f.ultimo_at, f.email,
         case when g.stato = 'rispondere' and g.deciso_da is null and o.at > g.at and o.at > f.ultimo_at then 'risolta'
              when g.stato is not null then g.stato
              when f.niente then 'risolta'
              when f.ultimo_dir = 'out' then case when _tc_mail_chiede(u.testo) then 'attesa' else 'risolta' end
              when f.ultimo_at >= now() - interval '20 minutes' then null
              when k.gestita then 'risolta'
              else 'rispondere' end,
         case when g.stato = 'rispondere' and g.deciso_da is null and o.at > g.at and o.at > f.ultimo_at then 'Risposto in un''altra conversazione'
              when g.stato is not null then g.motivo
              when f.niente then 'Segnata a mano: non serve risposta' end, g.deciso_da
    from fili f
    left join mail_giudizi g on g.casella_id = f.casella_id and g.filo = f.filo
          and (g.messaggio_id = f.ultimo_id or g.stato = 'risolvere'
               or (g.stato = 'risolta' and g.deciso_da is not null and _tc_mail_risolta_ferma(f.casella_id, f.filo)))
    left join mail_messaggi u on u.id = f.ultimo_id
    left join nostre o on o.casella_id = f.casella_id and o.a = f.email
    left join lateral (
      select exists (select 1 from tasks t where t.mail_id = f.ultimo_id and t.stato in ('completato', 'non_completato'))
          or exists (select 1 from eventi e where e.fonte = 'mail' and e.payload->>'mail_id' = f.ultimo_id::text
                       and (e.esito like 'Scartata%' or e.esito like 'Segnata come spam%')) as gestita
       where g.stato is null and f.ultimo_dir = 'in') k on true
  ), contati as (
    select s.*, row_number() over (partition by s.casella_id, coalesce(s.email, s.filo), s.stato order by s.ultimo_at desc) as n
      from stati s
  )
  select c.casella_id, c.filo, c.ultimo_id, c.ultimo_dir, c.ultimo_at, c.email,
         case when c.stato = 'rispondere' and c.n > 1 and c.deciso_da is null then 'risolta' else c.stato end,
         case when c.stato = 'rispondere' and c.n > 1 and c.deciso_da is null then 'Ha scritto anche dopo: si risponde nella conversazione più recente' else c.motivo end
    from contati c;
$$;
revoke execute on function _tc_mail_stati() from public, anon, authenticated;

-- Da giudicare: come prima, ma la risolta «ferma» non la rigiudica Haiku (lo farebbe a ogni nostra mail)
create or replace function _tc_mail_da_giudicare(p_n integer)
returns table (casella_id text, filo text, messaggio_id uuid)
language sql stable security definer set search_path = public as $$
  select s.casella_id, s.filo, s.ultimo_id
    from _tc_mail_stati() s
    left join mail_giudizi g on g.casella_id = s.casella_id and g.filo = s.filo and g.messaggio_id = s.ultimo_id
    left join mail_caselle c on c.id = s.casella_id
    left join mail_messaggi u on u.id = s.ultimo_id
   where u.nessuna_risposta_at is null
     and s.stato is distinct from 'risolvere'
     and not _tc_mail_risolta_ferma(s.casella_id, s.filo)
     and case
       when g.messaggio_id is null then s.ultimo_dir = 'out' or s.ultimo_at < now() - interval '8 minutes'
       when g.deciso_da is not null then false
       when g.stato is null then g.tentativi < 5 and g.at < now() - interval '10 minutes'
       when g.stato = 'rispondere' then
            exists (select 1 from mail_messaggi x where x.casella_id = s.casella_id and x.filo <> s.filo
                       and x.direzione = 'out' and x.importato_at > g.at and s.email <> '' and position(s.email in lower(coalesce(x.a, ''))) > 0)
         or exists (select 1 from mail_messaggi x where x.casella_id = s.casella_id and x.filo <> s.filo
                       and x.direzione = 'in' and not x.automatica and lower(x.da_email) = s.email and x.importato_at > g.at)
         or exists (select 1 from tasks t join mail_messaggi mm on mm.id = t.mail_id
                     where mm.casella_id = s.casella_id and mm.filo = s.filo and t.completato_at > g.at)
         or exists (select 1 from shopify_orders o join spedizioni_tracking st on st.ordine_id = o.id
                     where lower(o.email) = s.email and o.store_id = c.store_id and st.consegnata_at > g.at)
       else false end
   order by s.ultimo_at desc
   limit p_n;
$$;
revoke execute on function _tc_mail_da_giudicare(integer) from public, anon, authenticated;
grant execute on function _tc_mail_da_giudicare(integer) to service_role;

-- Segna risolta (archiviata) la conversazione di una mail, per un'azione fatta. Non tocca le «Da risolvere» messe
-- da una persona né le conversazioni con un altro task ancora aperto (c'è altro da fare).
create or replace function _tc_mail_risolvi_azione(p_mail uuid, p_motivo text, p_task uuid default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_casella text; v_filo text; v_id uuid;
begin
  select casella_id, filo into v_casella, v_filo from mail_messaggi where id = p_mail;
  if v_filo is null then return false; end if;
  if exists (select 1 from mail_giudizi where casella_id = v_casella and filo = v_filo and stato = 'risolvere') then return false; end if;
  if exists (select 1 from tasks t join mail_messaggi m on m.id = t.mail_id
              where m.casella_id = v_casella and m.filo = v_filo and t.id is distinct from p_task
                and t.stato not in ('completato', 'non_completato')) then return false; end if;
  -- Il cliente ha scritto altro dopo e nessuno l'ha ancora gestito: decide il giudizio normale
  if exists (select 1 from mail_messaggi x, mail_messaggi p
              where p.id = p_mail and x.casella_id = v_casella and x.filo = v_filo and x.direzione = 'in' and not x.automatica
                and x.ricevuto_at > p.ricevuto_at and not exists (select 1 from tasks t where t.mail_id = x.id)) then return false; end if;
  select m.id into v_id from mail_messaggi m
   where m.casella_id = v_casella and m.filo = v_filo and (m.direzione = 'out' or not m.automatica)
   order by m.ricevuto_at desc limit 1;
  if v_id is null then return false; end if;
  insert into mail_giudizi (casella_id, filo, messaggio_id, stato, motivo, deciso_da, tentativi, at)
  values (v_casella, v_filo, v_id, 'risolta', left(p_motivo, 200), 'automatico', 0, now())
  on conflict (casella_id, filo) do update set messaggio_id = excluded.messaggio_id, stato = 'risolta',
    motivo = excluded.motivo, deciso_da = 'automatico', tentativi = 0, at = now();
  return true;
end;
$$;
revoke execute on function _tc_mail_risolvi_azione(uuid, text, uuid) from public, anon, authenticated;

create or replace function _tc_task_archivia_mail()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_m mail_messaggi%rowtype;
begin
  if new.mail_id is null then return new; end if;
  -- Indirizzo fatto ma il cliente chiede anche altro: la mail resta in Tutte con scritto cosa (2026-12-20)
  if coalesce(new.analisi->>'altre_richieste', '') <> '' then
    select * into v_m from mail_messaggi where id = new.mail_id;
    if new.analisi->>'indirizzo_stato' = 'applicato' and (old.analisi->>'indirizzo_stato') is distinct from 'applicato'
       and new.risposta_inviata_at is null and new.stato not in ('completato', 'non_completato') then
      insert into mail_giudizi (casella_id, filo, messaggio_id, stato, motivo, contesto, deciso_da, tentativi, at)
      values (v_m.casella_id, v_m.filo, v_m.id, 'risolvere', left('Indirizzo fatto. Chiede anche: ' || (new.analisi->>'altre_richieste'), 200), 'Altra richiesta', 'altra-richiesta', 0, now())
      on conflict (casella_id, filo) do update set messaggio_id = excluded.messaggio_id, stato = excluded.stato, motivo = excluded.motivo,
        contesto = excluded.contesto, deciso_da = excluded.deciso_da, tentativi = 0, at = now();
      return new;
    elsif new.stato in ('completato', 'non_completato') and old.stato is distinct from new.stato then
      delete from mail_giudizi where casella_id = v_m.casella_id and filo = v_m.filo and deciso_da = 'altra-richiesta';
    end if;
  end if;
  if new.analisi->'svincolo'->>'stato' = 'inviato' and (old.analisi->'svincolo'->>'stato') is distinct from 'inviato' then
    perform _tc_mail_risolvi_azione(new.mail_id, 'Svincolo mandato a GLS', new.id);
  elsif new.analisi->>'indirizzo_stato' = 'applicato' and (old.analisi->>'indirizzo_stato') is distinct from 'applicato' then
    perform _tc_mail_risolvi_azione(new.mail_id, 'Indirizzo cambiato su Shopify', new.id);
  elsif new.stato = 'completato' and old.stato is distinct from 'completato' then
    perform _tc_mail_risolvi_azione(new.mail_id, left('Fatto: ' || coalesce(nullif(new.motivo, ''), new.titolo, 'task completato'), 200), new.id);
  end if;
  return new;
end;
$$;
drop trigger if exists tasks_archivia_mail on tasks;
create trigger tasks_archivia_mail after update of stato, analisi on tasks
  for each row execute function _tc_task_archivia_mail();

-- Cambio d'indirizzo fatto a mano dalla mail (js/mail.js, dopo la conferma di Shopify): il task lo sa e la mail si archivia
create or replace function tc_mail_indirizzo_applicato(p_task uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  update tasks set analisi = coalesce(analisi, '{}'::jsonb) || jsonb_build_object('indirizzo_stato', 'applicato')
   where id = p_task and coalesce(analisi->>'indirizzo_stato', '') <> 'applicato';
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_mail_indirizzo_applicato(uuid) from public, anon;
grant  execute on function tc_mail_indirizzo_applicato(uuid) to authenticated;

-- Contesto corto ricavato dai task e dai tag, per le conversazioni giudicate prima del contesto di Haiku
create or replace function _tc_mail_contesto_task(p_casella text, p_filo text, p_tag text[])
returns text language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
             when t.analisi ? 'svincolo' then 'Svincolo giacenza'
             when t.analisi->>'modifica' = 'indirizzo' then 'Cambio indirizzo'
             when (t.analisi->>'chiede_dati')::boolean is true then 'Dati mancanti'
             when (t.analisi->>'rimborso')::boolean is true then 'Rimborso'
             when t.analisi->>'categoria' = 'stato_ordine' then 'Stato ordine'
             when t.analisi->>'categoria' = 'modifica_ordine' then 'Modifica ordine'
             when t.analisi->>'categoria' = 'problema_ordine' then 'Problema ordine'
             when t.analisi->>'categoria' = 'reso_cambio' then 'Reso o cambio'
             when t.analisi->>'categoria' = 'preventivo' then 'Preventivo'
             when t.analisi->>'categoria' = 'info_prodotto' then 'Info prodotto'
             when t.analisi->>'categoria' in ('pagamenti', 'bonifico') then 'Pagamento'
             when t.analisi->>'argomento' in ('collaborazione', 'rivenditore', 'fornitore', 'candidatura') then initcap(t.analisi->>'argomento')
           end
      from tasks t join mail_messaggi m on m.id = t.mail_id
     where m.casella_id = p_casella and m.filo = p_filo
     order by (t.analisi ? 'svincolo' or t.analisi->>'modifica' = 'indirizzo') desc, t.created_at desc
     limit 1),
    case when 'giacenza' = any(p_tag) then 'Svincolo giacenza' when 'rimborso' = any(p_tag) then 'Rimborso'
         when 'reclamo' = any(p_tag) then 'Reclamo' end);
$$;
revoke execute on function _tc_mail_contesto_task(text, text, text[]) from public, anon, authenticated;

-- Telefono e ordine della conversazione, per la riga dell'elenco.
--   Telefono: prima quello scritto dal cliente nelle sue mail (cellulare, o fisso col prefisso), poi quello dell'ordine.
--   Ordine: prima il numero citato (oggetto, poi testi dal più recente), poi quello dei task, poi l'ultimo del cliente.
create or replace function _tc_mail_riga(p_casella text, p_filo text, p_email text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_store text; v_dominio text; v_tel text; v_num text; v_o record; v_testi text; v_azione jsonb;
begin
  -- Caselle senza Shopify (T&C Factory, Live Printing): l'ordine resta vuoto, altrimenti leggere v_o in fondo dà errore
  select o.id, o.numero, o.shopify_id, o.tracking, o.telefono as tel into v_o from shopify_orders o where false;   -- stessi tipi della ricerca sotto
  select c.store_id, s.dominio into v_store, v_dominio from mail_caselle c left join shopify_stores s on s.id = c.store_id where c.id = p_casella;

  select string_agg(coalesce(m.oggetto, '') || E'\n' || coalesce(m.testo, ''), E'\n' order by m.ricevuto_at desc) into v_testi
    from mail_messaggi m where m.casella_id = p_casella and m.filo = p_filo and m.direzione = 'in' and not m.automatica;
  v_tel := (regexp_match(coalesce(v_testi, ''), '(?:\+|00)39[\s.\-]?(?:3\d{2}|0\d{1,3})[\s.\-]?\d{3}[\s.\-]?\d{3,4}|(?<![\d+])3[1-9]\d[\s.\-]?\d{3}[\s.\-]?\d{3,4}(?!\d)|(?<![\d+])0\d{1,3}[\s.\-/]\d{5,8}(?!\d)'))[1];

  if v_store is not null then
    -- Numero citato: oggetto e testi di tutta la conversazione (anche le nostre mail)
    select coalesce(x[1], x[2], x[3]) into v_num
      from (select m.oggetto as t, 0 as k, m.ricevuto_at from mail_messaggi m where m.casella_id = p_casella and m.filo = p_filo
            union all
            select m.testo, 1, m.ricevuto_at from mail_messaggi m where m.casella_id = p_casella and m.filo = p_filo and not m.automatica) q,
           lateral regexp_matches(coalesce(q.t, ''), '(?:\mordin[ei]|\morder|\mord\.)\s*(?:n\.?|nr\.?|numero|n°)?\s*#?\s*(\d{3,7})\M|#(\d{3,7})\M|\m[A-Za-z]{2,4}-(\d{3,7})\M', 'gi') x
     where exists (select 1 from shopify_orders o where o.store_id = v_store
                     and regexp_replace(lower(o.numero), '^(#|[a-z]+-)', '') = coalesce(x[1], x[2], x[3]))
     order by q.k, q.ricevuto_at desc limit 1;
    if v_num is null then
      select regexp_replace(lower(t.analisi->'ordini'->0->>'numero'), '^(#|[a-z]+-)', '') into v_num
        from tasks t join mail_messaggi m on m.id = t.mail_id
       where m.casella_id = p_casella and m.filo = p_filo and t.analisi->'ordini'->0->>'numero' is not null
       order by t.created_at desc limit 1;
    end if;
    select o.id, o.numero, o.shopify_id, o.tracking, coalesce(nullif(o.telefono, ''), nullif(o.indirizzo->>'telefono', '')) as tel into v_o
      from shopify_orders o
     where o.store_id = v_store
       and (case when v_num is not null then regexp_replace(lower(o.numero), '^(#|[a-z]+-)', '') = v_num
                 else p_email is not null and lower(o.email) = lower(p_email) end)
     order by o.creato_at desc limit 1;
    if v_tel is null and p_email is not null then
      v_tel := coalesce(v_o.tel, (select coalesce(nullif(o.telefono, ''), nullif(o.indirizzo->>'telefono', ''))
                                    from shopify_orders o where lower(o.email) = lower(p_email)
                                     and coalesce(nullif(o.telefono, ''), nullif(o.indirizzo->>'telefono', '')) is not null
                                   order by o.creato_at desc limit 1));
    end if;
  end if;

  -- Azione: il task aperto più utile (stesse regole di tc_mail_filo per il cambio d'indirizzo ancora da scrivere)
  select jsonb_build_object('task_id', t.id,
           'tipo', case when ind.x is not null then 'indirizzo'
                        when t.analisi ? 'svincolo' or t.analisi ? 'chiamare_cliente' then 'svincolo'
                        when t.bozza_risposta is not null and t.risposta_inviata_at is null then 'risposta'
                        else 'task' end,
           'nome', coalesce(tt.nome, t.titolo), 'indirizzo', ind.x, 'svincolo', t.analisi->'svincolo'->>'stato') into v_azione
    from tasks t join mail_messaggi m on m.id = t.mail_id
    left join task_tipi tt on tt.id = t.tipo_id
    left join lateral (
      select jsonb_build_object('ordine_id', o.id, 'numero', o.numero, 'attuale', o.indirizzo,
               'proposto', coalesce(t.analisi->'indirizzo_proposto', t.analisi->'indirizzo_nuovo', t.analisi->'memoria'->'indirizzo'),
               'telefono', nullif(t.analisi->'memoria'->>'telefono', '')) as x
        from shopify_orders o
       where t.analisi->>'modifica' = 'indirizzo'
         and coalesce(t.analisi->>'indirizzo_stato', '') <> 'applicato'
         and o.annullato_at is null and o.stato_evasione = 'UNFULFILLED'
         and o.store_id = coalesce(t.analisi->'indirizzo_ordine'->>'negozio', t.analisi->'ordini'->0->>'negozio')
         and o.numero = coalesce(t.analisi->'indirizzo_ordine'->>'numero', t.analisi->'ordini'->0->>'numero')
       limit 1) ind on true
   where m.casella_id = p_casella and m.filo = p_filo and t.stato not in ('completato', 'non_completato')
   order by (ind.x is not null) desc, (t.analisi ? 'svincolo' or t.analisi ? 'chiamare_cliente') desc,
            (t.bozza_risposta is not null and t.risposta_inviata_at is null) desc, t.created_at desc
   limit 1;
  -- Nessun task aperto ma svincolo già mandato a GLS: il tasto resta, più tenue (2026-12-20).
  -- Se dopo lo svincolo il cliente ha riscritto, l'azione è rispondergli.
  if v_azione is null then
    select jsonb_build_object('task_id', t.id, 'nome', t.titolo, 'svincolo', 'inviato',
             'tipo', case when exists (select 1 from mail_messaggi n where n.casella_id = p_casella and n.filo = p_filo and n.direzione = 'in'
                                          and not n.automatica and n.ricevuto_at > (t.analisi->'svincolo'->>'inviato_at')::timestamptz)
                          then 'rispondi' else 'svincolo' end) into v_azione
      from tasks t join mail_messaggi m on m.id = t.mail_id
     where m.casella_id = p_casella and m.filo = p_filo and t.analisi->'svincolo'->>'stato' = 'inviato'
     order by t.analisi->'svincolo'->>'inviato_at' desc limit 1;
  end if;

  return jsonb_build_object('telefono', nullif(trim(v_tel), ''), 'azione', v_azione,
    'ordine', case when v_o.id is not null then jsonb_build_object('id', v_o.id, 'numero', v_o.numero, 'tracking', coalesce(v_o.tracking, '[]'::jsonb),
      'shopify_url', case when v_dominio is not null then 'https://admin.shopify.com/store/' || split_part(v_dominio, '.', 1)
                          || '/orders/' || regexp_replace(v_o.shopify_id, '^.*/', '') end) end);
end;
$$;
revoke execute on function _tc_mail_riga(text, text, text) from public, anon, authenticated;

-- Elenco: come sql/mail-da-rispondere.sql, più contesto, telefono e ordine di ogni riga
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
    select jsonb_agg(z.f || _tc_mail_riga(z.f->>'casella_id', z.f->>'filo', z.f->>'email')
                         || jsonb_build_object('contesto', coalesce(
                              (select g.contesto from mail_giudizi g where g.casella_id = z.f->>'casella_id' and g.filo = z.f->>'filo'),
                              _tc_mail_contesto_task(z.f->>'casella_id', z.f->>'filo', z.tag)))
                     order by z.ultima desc) from (
    select y.f || jsonb_build_object('tag', to_jsonb(y.tag), 'stato', y.stato, 'motivo', y.motivo) as f, y.ultima, y.tag from (
      select w.f, w.ultima, w.stato, w.motivo, _tc_mail_tag(w.casella_id, w.filo) as tag
      from (select x.casella_id, x.filo, x.f, x.ultima, s.stato, s.motivo from (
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
            when 'rispondere' then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'risolvere'  then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'attesa'     then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'risolte'    then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'arrivo'     then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'attive'     then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'archiviati' then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
                                   or bool_or(m.direzione = 'in' and coalesce(m.cartella_voluta, m.cartella) = 'archivio')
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
      left join _tc_mail_stati() s on s.casella_id = x.casella_id and s.filo = x.filo
      where case p_vista when 'rispondere' then s.stato = 'rispondere' when 'risolvere' then s.stato = 'risolvere' when 'attesa' then s.stato = 'attesa'
                         when 'risolte' then s.stato = 'risolta'
                         when 'attive' then s.stato is distinct from 'risolta'
                         when 'archiviati' then s.casella_id is null or s.stato = 'risolta' else true end
      order by x.ultima desc
      limit case when p_tag is null then least(greatest(coalesce(p_limite, 50), 1), 200) end) w
    ) y
    where p_tag is null or p_tag = any(y.tag)
    order by y.ultima desc
    limit least(greatest(coalesce(p_limite, 50), 1), 200)
    ) z
  ), '[]'::jsonb));
end;
$function$;
