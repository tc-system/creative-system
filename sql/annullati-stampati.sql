-- ════════════════════════════════════════════════════════
-- T&C Factory — Ordini annullati o rimborsati sui fogli delle Stampe del giorno (richiesta utente 2026-12-17)
--
-- I PDF nascono alle 5: un ordine annullato o rimborsato dopo c'è ancora dentro.
--   • foglio non ancora stampato: il gestionale chiede gli annullati (tc_ordini_annullati) e li segna sul DDT
--     mentre lo stampa (js/file-mattino.js);
--   • foglio già stampato: quando l'annullo arriva da Shopify (ogni 5 minuti) l'ordine va in annullati_stampati,
--     in cima alle Stampe del giorno, e parte un messaggio agli admin e a chi lo ha stampato.
-- Vale anche il rimborso totale senza «Annulla»; non contano gli ordini già spediti e i rimborsi in parte.
-- Richiede file-mattino.sql, file-mattino-primo.sql, messaggi.sql e shopify.sql. Si può rieseguire.
-- ════════════════════════════════════════════════════════

-- Ordini usciti su ogni foglio stampato. Resta anche quando la pulizia della domenica cancella i file
create table if not exists ordini_stampati (
  ordine_id   uuid not null references shopify_orders(id) on delete cascade,
  percorso    text not null,                    -- come in file_mattino_stampe
  stampato_at timestamptz not null default now(),
  stampato_da text,
  segnato     boolean not null default false,   -- uscito già col segno ANNULLATO (o con l'avviso, per i calzini)
  primary key (ordine_id, percorso)
);
alter table ordini_stampati enable row level security;
revoke all on ordini_stampati from anon, authenticated;

-- Annullati dopo la stampa: restano in cima alle Stampe del giorno finché qualcuno non preme «Tolto»
create table if not exists annullati_stampati (
  ordine_id    uuid primary key references shopify_orders(id) on delete cascade,
  numero       text not null,
  store_id     text not null,
  tipo         text not null check (tipo in ('annullato', 'rimborsato')),
  fogli        jsonb not null default '[]'::jsonb,   -- [{ percorso, at, da }]
  created_at   timestamptz not null default now(),
  tolto_at     timestamptz,
  tolto_da     text
);
alter table annullati_stampati enable row level security;
drop policy if exists annullati_stampati_legge on annullati_stampati;
create policy annullati_stampati_legge on annullati_stampati for select to authenticated using (app_vede_scheda('file'));
revoke all on annullati_stampati from anon, authenticated;
grant select on annullati_stampati to authenticated;

-- 'annullato', 'rimborsato' o null (ordine buono, o già spedito)
create or replace function _tc_tipo_annullo(p_annullato timestamptz, p_pagamento text, p_evasione text)
returns text language sql immutable as $$
  select case when p_evasione = 'FULFILLED' then null
              when p_annullato is not null then 'annullato'
              when p_pagamento = 'REFUNDED' then 'rimborsato'
              when p_pagamento = 'VOIDED' then 'annullato' end;
$$;
revoke execute on function _tc_tipo_annullo(timestamptz, text, text) from public, anon, authenticated;

-- Gli annullati degli ultimi 90 giorni, per segnarli mentre si stampa. Nessun dato del cliente
create or replace function tc_ordini_annullati()
returns table (numero text, store_id text, tipo text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not app_vede_scheda('file') then raise exception 'Non autorizzato'; end if;
  return query
    select o.numero, o.store_id, _tc_tipo_annullo(o.annullato_at, o.stato_pagamento, o.stato_evasione)
      from shopify_orders o
     where o.creato_at > now() - interval '90 days'
       and (o.annullato_at is not null or o.stato_pagamento in ('REFUNDED', 'VOIDED'))
       and _tc_tipo_annullo(o.annullato_at, o.stato_pagamento, o.stato_evasione) is not null;
end;
$$;
revoke execute on function tc_ordini_annullati() from public, anon;
grant  execute on function tc_ordini_annullati() to authenticated;

-- L'ordine è annullato ed è su un foglio già stampato senza segno? Lo mette in elenco e, la prima volta, avvisa
create or replace function _tc_annullato_stampato(p_ordine uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o shopify_orders%rowtype; v_tipo text; v_fogli jsonb; v_chi text[]; v_nuovo boolean; v_testo text;
begin
  select * into o from shopify_orders where id = p_ordine;
  v_tipo := _tc_tipo_annullo(o.annullato_at, o.stato_pagamento, o.stato_evasione);
  if v_tipo is null then return; end if;
  select jsonb_agg(jsonb_build_object('percorso', s.percorso, 'at', s.stampato_at, 'da', s.stampato_da) order by s.percorso),
         array_agg(distinct s.stampato_da) filter (where s.stampato_da is not null)
    into v_fogli, v_chi
    from ordini_stampati s where s.ordine_id = p_ordine and not s.segnato;
  if v_fogli is null then return; end if;

  insert into annullati_stampati as a (ordine_id, numero, store_id, tipo, fogli) values (o.id, o.numero, o.store_id, v_tipo, v_fogli)
  on conflict (ordine_id) do update set fogli = excluded.fogli, tipo = excluded.tipo
  returning (xmax = 0) into v_nuovo;
  if not v_nuovo then return; end if;

  v_testo := format('Ordine %s %s, ma è già stampato: va tolto dalla lavorazione.', o.numero, v_tipo) || E'\n'
    || (select string_agg(format('%s (%s%s)', regexp_replace(f->>'percorso', '^.*/|\.pdf$', '', 'g'),
                                 to_char((f->>'at')::timestamptz at time zone 'Europe/Rome', 'DD/MM HH24:MI'),
                                 coalesce(', ' || (f->>'da'), '')), E'\n') from jsonb_array_elements(v_fogli) f);
  insert into messages (mittente, destinatario, testo, riferimento)
  select 'claude', u.nickname, v_testo,
         jsonb_build_object('tipo', 'pagina', 'id', 'file', 'label', 'Stampe del giorno', 'hash', '#/file')
    from app_users u
   where (u.is_admin or u.nickname = any(v_chi)) and u.nickname <> 'claude'
     and exists (select 1 from app_users c where c.nickname = 'claude');
end;
$$;
revoke execute on function _tc_annullato_stampato(uuid) from public, anon, authenticated;

-- L'annullo o il rimborso arriva da Shopify
create or replace function _tc_ordine_annullato()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if _tc_tipo_annullo(old.annullato_at, old.stato_pagamento, old.stato_evasione) is null then
    perform _tc_annullato_stampato(new.id);
  end if;
  return null;
exception when others then   -- mai fermare l'arrivo degli ordini
  raise warning 'Annullo non controllato per %: %', new.numero, sqlerrm;
  return null;
end;
$$;
revoke execute on function _tc_ordine_annullato() from public, anon, authenticated;
drop trigger if exists shopify_orders_annullato_stampato on shopify_orders;
create trigger shopify_orders_annullato_stampato after update of annullato_at, stato_pagamento on shopify_orders for each row
  when (new.annullato_at is not null or new.stato_pagamento in ('REFUNDED', 'VOIDED')) execute function _tc_ordine_annullato();

-- Segna la stampa di un foglio; p_ordini = numeri letti nel PDF, p_segnati = quelli usciti col segno ANNULLATO
drop function if exists tc_file_mattino_stampato(text);
create or replace function tc_file_mattino_stampato(p_percorso text, p_ordini text[] default null, p_segnati text[] default null)
returns public.file_mattino_stampe
language plpgsql security definer set search_path = public as $$
declare r public.file_mattino_stampe; v_nome text := regexp_replace(p_percorso, '^.*/', ''); v_store text; x uuid;
begin
  if not app_vede_scheda('file') then raise exception 'Non autorizzato'; end if;
  insert into file_mattino_stampe (percorso, stampato_at, stampato_da, primo_at, primo_da)
  values (p_percorso, now(), app_nickname(), now(), app_nickname())
  on conflict (percorso) do update set stampato_at = excluded.stampato_at, stampato_da = excluded.stampato_da
  returning * into r;

  if p_ordini is not null then
    -- Il negozio dal nome del file; null per «DDT ordini con problemi», che li ha tutti
    v_store := case when v_nome like 'Ciucciami%' then 'ciucciamilcalzino' when v_nome like 'Bienjugado%' then 'bienjugado'
                    when v_nome like 'Box Factory Lab%' then 'boxfactorylab' when v_nome like 'Asteroidi%' then 'asteroidi' end;
    insert into ordini_stampati as s (ordine_id, percorso, stampato_da, segnato)
    select distinct on (o.numero) o.id, p_percorso, r.stampato_da, o.numero = any(coalesce(p_segnati, '{}'))
      from shopify_orders o
     where o.numero = any(p_ordini) and (v_store is null or o.store_id = v_store)
     order by o.numero, o.creato_at desc
    on conflict (ordine_id, percorso) do update
      set stampato_at = now(), stampato_da = excluded.stampato_da, segnato = s.segnato or excluded.segnato;
    -- Annullato proprio mentre si stampava: non ha il segno, si avvisa subito
    for x in select s.ordine_id from ordini_stampati s join shopify_orders o on o.id = s.ordine_id
              where s.percorso = p_percorso and not s.segnato
                and _tc_tipo_annullo(o.annullato_at, o.stato_pagamento, o.stato_evasione) is not null loop
      perform _tc_annullato_stampato(x);
    end loop;
    delete from ordini_stampati where stampato_at < now() - interval '90 days';
  end if;
  return r;
end;
$$;
revoke execute on function tc_file_mattino_stampato(text, text[], text[]) from public, anon;
grant  execute on function tc_file_mattino_stampato(text, text[], text[]) to authenticated;

-- «Tolto»: i fogli e i pezzi di quell'ordine sono fuori dalla lavorazione
create or replace function tc_annullato_tolto(p_ordine uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not app_vede_scheda('file') then raise exception 'Non autorizzato'; end if;
  update annullati_stampati set tolto_at = now(), tolto_da = app_nickname() where ordine_id = p_ordine and tolto_at is null;
end;
$$;
revoke execute on function tc_annullato_tolto(uuid) from public, anon;
grant  execute on function tc_annullato_tolto(uuid) to authenticated;
