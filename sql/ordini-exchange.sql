-- ════════════════════════════════════════════════════════
-- T&C Factory — Cambi con servizio exchange: sul DDT del nuovo ordine va scritto EXCHANGE (richiesta utente 2026-12-16)
--
-- Nel cambio il cliente rifà l'ordine con la taglia giusta e il corriere, quando lo consegna, ritira il vecchio.
-- L'ordine nuovo si riconosce in due modi:
--   1. all'arrivo: negli ultimi 14 giorni abbiamo scritto a quel cliente di fare un nuovo ordine da spedire in exchange,
--      oppure il cliente ci ha già scritto di averlo rifatto (analisi.ordine_exchange del cervello);
--   2. dalla mail: il cliente scrive di aver rifatto l'ordine per il cambio (il cervello chiama tc_exchange_da_mail).
-- Un exchange vale per un ordine solo: gli acquisti dopo sono normali. Se l'exchange lo spediamo noi senza
-- un nuovo ordine (errore nostro) non si segna niente.
-- Lo leggono tc_mattino_dati (DDT del mattino) e la funzione shopify-ddt (tasto DDT).
-- Richiede mattino-solo-dati.sql. Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists ordini_exchange (
  ordine_id  uuid primary key references shopify_orders(id) on delete cascade,
  mail_id    uuid references mail_messaggi(id) on delete set null,   -- la mail da cui si è capito
  fonte      text not null check (fonte in ('ordine', 'mail')),
  created_at timestamptz not null default now()
);
alter table ordini_exchange enable row level security;
revoke all on ordini_exchange from anon, authenticated;

-- L'ordine appena arrivato è il cambio che aspettavamo? Torna la mail che lo dice
create or replace function _tc_exchange_atteso(p_o shopify_orders)
returns uuid security definer set search_path = public language sql stable as $$
  with indirizzi as (   -- l'email dell'ordine e quelle degli altri ordini con lo stesso telefono
    select lower(p_o.email) as email where coalesce(p_o.email, '') <> ''
    union
    select lower(o.email) from shopify_orders o
     where o.store_id = p_o.store_id and length(p_o.telefono_cifre) >= 9 and o.telefono_cifre = p_o.telefono_cifre and coalesce(o.email, '') <> ''
  ), segnali as (
    select m.id, m.ricevuto_at, i.email
      from mail_messaggi m join mail_caselle c on c.id = m.casella_id
      join indirizzi i on position(i.email in lower(m.a)) > 0
     where m.direzione = 'out' and coalesce(c.brand, c.store_id) = p_o.store_id
       and m.ricevuto_at between p_o.creato_at - interval '14 days' and p_o.creato_at
       and m.testo ~* 'exchange'
       and m.testo ~* '(nuovo ordine|nuovo acquisto|rif(ai|are|accia|acendo) l.ordine|new order|nuevo pedido|nouvelle commande)'
    union all
    select m.id, m.ricevuto_at, i.email
      from tasks t join mail_messaggi m on m.id = t.mail_id join mail_caselle c on c.id = m.casella_id
      join indirizzi i on i.email = lower(m.da_email)
     where coalesce(t.analisi->>'ordine_exchange', '') <> '' and coalesce(c.brand, c.store_id) = p_o.store_id
       and m.ricevuto_at between p_o.creato_at - interval '14 days' and p_o.creato_at + interval '1 day'
  )
  select s.id from segnali s
   where not exists (   -- exchange già usato da un altro ordine dello stesso cliente
     select 1 from ordini_exchange x join shopify_orders o on o.id = x.ordine_id
      where o.store_id = p_o.store_id and o.id <> p_o.id
        and (lower(o.email) = s.email or o.telefono_cifre = nullif(p_o.telefono_cifre, ''))
        and o.creato_at >= p_o.creato_at - interval '14 days')
   order by s.ricevuto_at desc limit 1;
$$;
revoke execute on function _tc_exchange_atteso(shopify_orders) from public, anon, authenticated;

create or replace function _tc_exchange_ordine()
returns trigger security definer set search_path = public language plpgsql as $$
declare v_mail uuid;
begin
  v_mail := _tc_exchange_atteso(new);
  if v_mail is not null then
    insert into ordini_exchange (ordine_id, mail_id, fonte) values (new.id, v_mail, 'ordine') on conflict do nothing;
  end if;
  return new;
exception when others then   -- mai fermare l'arrivo degli ordini
  raise warning 'Exchange non controllato per %: %', new.numero, sqlerrm;
  return new;
end;
$$;
revoke execute on function _tc_exchange_ordine() from public, anon, authenticated;
drop trigger if exists shopify_orders_exchange on shopify_orders;
create trigger shopify_orders_exchange after insert on shopify_orders for each row
  when (new.creato_at > now() - interval '3 days' and new.annullato_at is null) execute function _tc_exchange_ordine();

-- Il cliente scrive di aver rifatto l'ordine per il cambio. p_numero = numero scritto da lui, o null.
-- Solo ordini suoi, non spediti, degli ultimi 14 giorni; senza numero solo se ce n'è uno. Torna null se non si trova.
create or replace function tc_exchange_da_mail(p_mail uuid, p_numero text default null)
returns jsonb security definer set search_path = public language plpgsql as $$
declare
  v_num text := nullif(regexp_replace(coalesce(p_numero, ''), '\D', '', 'g'), '');
  v_ids uuid[];
  o shopify_orders%rowtype;
begin
  select array_agg(s.id) into v_ids
    from mail_messaggi m join mail_caselle c on c.id = m.casella_id
    join shopify_orders s on s.store_id = coalesce(c.brand, c.store_id) and lower(s.email) = lower(m.da_email)
   where m.id = p_mail and s.annullato_at is null and s.stato_evasione = 'UNFULFILLED'
     and s.creato_at > m.ricevuto_at - interval '14 days'
     and (v_num is null or regexp_replace(s.numero, '\D', '', 'g') = v_num);
  if coalesce(array_length(v_ids, 1), 0) <> 1 then return null; end if;
  select * into o from shopify_orders where id = v_ids[1];
  insert into ordini_exchange (ordine_id, mail_id, fonte) values (o.id, p_mail, 'mail') on conflict do nothing;
  return jsonb_build_object('numero', o.numero, 'nuovo', found,
    'stampato', exists (select 1 from unnest(o.tags) t where lower(t) in ('stampato', 'auto-stampato')));
end;
$$;
revoke execute on function tc_exchange_da_mail(uuid, text) from public, anon, authenticated;
grant execute on function tc_exchange_da_mail(uuid, text) to service_role;

-- Giro del mattino: in più gli ordini da segnare EXCHANGE
CREATE OR REPLACE FUNCTION public.tc_mattino_dati(p_chiave text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_oggi date := tc_oggi();
begin
  if not _tc_chiave_automazione_ok(p_chiave) then
    return jsonb_build_object('success', false, 'error', 'Chiave non valida');
  end if;
  return jsonb_build_object(
    'success', true,
    'lavorativo', tc_mattino_attivo(v_oggi),
    'motivo', case when tc_festivo(v_oggi) then 'Festivo'
                   when tc_chiuso(v_oggi) then 'Chiusura: ' || (select string_agg(title, ', ') from calendar_events where event_type = 'chiusura' and v_oggi between date_from and date_to) end,
    'negozi', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'nome', s.nome, 'dominio', s.dominio, 'token', t.access_token, 'token_scade', t.scade_at))
      from shopify_stores s left join shopify_tokens t on t.store_id = s.id where s.attivo), '[]'::jsonb),
    'modifiche', coalesce((select jsonb_agg(jsonb_build_object(
        'negozio', k.macroarea, 'titolo', k.titolo, 'descrizione', k.descrizione, 'creato', k.created_at,
        'ordini', x.aperti,
        'solo_dati', _tc_modifica_solo_dati(k.titolo, k.descrizione, k.analisi->>'modifica')))
      from tasks k
      join task_tipi p on p.id = k.tipo_id
      cross join lateral (
        select count(*) as tutti,
               coalesce(jsonb_agg(o->>'numero') filter (where not exists (
                 select 1 from shopify_orders so
                  where so.store_id = coalesce(o->>'negozio', k.macroarea)
                    and so.numero = o->>'numero'
                    and (so.stato_evasione = 'FULFILLED' or so.annullato_at is not null))), '[]'::jsonb) as aperti
          from jsonb_array_elements(case when jsonb_typeof(k.analisi->'ordini') = 'array' then k.analisi->'ordini' else '[]'::jsonb end) o
      ) x
      where p.nome = 'Modifica ordine' and k.stato not in ('completato', 'non_completato')
        and (x.tutti = 0 or jsonb_array_length(x.aperti) > 0)), '[]'::jsonb),
    'caselle', coalesce((select jsonb_agg(jsonb_build_object(
        'indirizzo', c.indirizzo, 'ultimo_sync_at', c.ultimo_sync_at, 'ultimo_errore', c.ultimo_errore))
      from mail_caselle c where not c.interna), '[]'::jsonb),
    'exchange', coalesce((select jsonb_agg(jsonb_build_object('negozio', so.store_id, 'numero', so.numero))
      from ordini_exchange x join shopify_orders so on so.id = x.ordine_id), '[]'::jsonb));
end;
$function$;

