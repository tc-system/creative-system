-- ════════════════════════════════════════════════════════
-- T&C Factory — Pratiche post-vendita (Brand → Resi e reclami)
--
-- Una scheda di lavorazione per ogni ordine con un reso o cambio, un rimborso o un pacco che GLS
-- dà consegnato ma il cliente dice di non aver ricevuto.
-- Nascono da sole dai task del cervello (mail dei clienti): categoria reso_cambio, rimborso chiesto,
-- o analisi.pratica (il cervello segnala il "consegnato ma non ricevuto"). Una sola pratica aperta per
-- ordine: le mail successive dello stesso ordine si aggiungono al suo diario.
-- Comunicazioni col cliente e con GLS si leggono al volo dalle mail delle caselle (tc_pratica).
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists pratiche (
  id          uuid primary key default gen_random_uuid(),
  tipo        text not null check (tipo in ('reso', 'rimborso', 'non_ricevuto')),
  negozio     text not null,
  ordine_id   uuid references shopify_orders(id) on delete set null,
  numero      text,
  cliente     text,
  email       text,
  telefono    text,
  tracking    text,
  situazione  text,                                   -- cosa è successo e cosa chiede il cliente
  stato       text not null default 'aperta' check (stato in ('aperta', 'attesa_cliente', 'attesa_gls', 'chiusa')),
  esito       text,                                   -- come si è chiusa
  fonte       text not null default 'mail' check (fonte in ('mail', 'mano')),
  task_id     uuid references tasks(id) on delete set null,
  creata_da   text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  chiusa_at   timestamptz,
  chiusa_da   text
);
create index if not exists pratiche_negozio_idx on pratiche (negozio, stato);

-- ── Consegnato ma non ricevuto: disconoscimento della firma (2026-12-12) ──
-- fase: verifica (detto al cliente chi ha firmato e di controllare vicini, portineria, cassetta)
--       → modulo_inviato (link alla pagina del modulo GLS dato al cliente)
--       → modulo_firmato (caricato dal cliente; invio a GLS non riuscito) → inviato_gls (mandato a GLS: si rispedisce)
--       → rispedito (nuovo tracking in rispedito_tracking)
-- token: il link pubblico del modulo (disconoscimento.html?t=…), letto solo dalla funzione disconoscimento.
alter table pratiche add column if not exists fase text;
alter table pratiche add column if not exists token uuid not null default gen_random_uuid();
alter table pratiche add column if not exists modulo jsonb;                 -- { dati, file: [{percorso, nome, tipo, dimensione}], caricato_at }
alter table pratiche add column if not exists gls_inviata_at timestamptz;
alter table pratiche add column if not exists rispedito_tracking text;
alter table pratiche add column if not exists prova boolean not null default false;   -- prova: le mail a GLS e al cliente vanno a riccardo@tcfactory.it
alter table pratiche drop constraint if exists pratiche_fase_check;
alter table pratiche add constraint pratiche_fase_check
  check (fase is null or fase in ('verifica', 'modulo_inviato', 'modulo_firmato', 'inviato_gls', 'rispedito'));
create unique index if not exists pratiche_token_idx on pratiche (token);
update pratiche set fase = 'verifica' where tipo = 'non_ricevuto' and fase is null and stato <> 'chiusa';

-- File caricati dai clienti (modulo firmato, documento): privati, li legge lo staff di Brand con link firmati
insert into storage.buckets (id, name, public, file_size_limit)
values ('disconoscimenti', 'disconoscimenti', false, 15728640)
on conflict (id) do update set public = false, file_size_limit = 15728640;
drop policy if exists "Disconoscimenti si leggono" on storage.objects;
create policy "Disconoscimenti si leggono" on storage.objects for select to authenticated
  using (bucket_id = 'disconoscimenti' and app_vede_scheda('comunicazione'));
create unique index if not exists pratiche_ordine_aperta_idx on pratiche (ordine_id) where stato <> 'chiusa' and ordine_id is not null;

create table if not exists pratiche_note (
  id          uuid primary key default gen_random_uuid(),
  pratica_id  uuid not null references pratiche(id) on delete cascade,
  testo       text not null,
  autore      text,                                   -- null = scritta dal gestionale
  created_at  timestamptz not null default now()
);
create index if not exists pratiche_note_idx on pratiche_note (pratica_id, created_at);

alter table pratiche enable row level security;
alter table pratiche_note enable row level security;
drop policy if exists "Brand legge pratiche" on pratiche;
create policy "Brand legge pratiche" on pratiche for select to authenticated using (app_vede_scheda('comunicazione'));
drop policy if exists "Brand legge note pratiche" on pratiche_note;
create policy "Brand legge note pratiche" on pratiche_note for select to authenticated using (app_vede_scheda('comunicazione'));
revoke all on pratiche, pratiche_note from anon, authenticated;
grant select on pratiche, pratiche_note to authenticated;

-- ── Nascita automatica dai task delle mail ──
-- "Consegnato ma non ricevuto": lo segnala il cervello (analisi.pratica) oppure il task parla di pacco
-- non ricevuto/arrivato e GLS dà la spedizione dell'ordine come consegnata.
create or replace function _tc_pratica_crea(p_t tasks)
returns uuid security definer set search_path = public language plpgsql as $$
declare
  v_tipo text;
  v_rif jsonb;
  v_ord shopify_orders%rowtype;
  v_mail mail_messaggi%rowtype;
  v_negozio text;
  v_id uuid;
  v_track text;
begin
  if p_t.fonte <> 'mail' or p_t.analisi is null then return null; end if;

  -- L'ordine: solo uno verificato (del mittente). I numeri citati e non verificati sbagliano spesso
  -- (es. "Fall Series 2026" → #2026): senza ordine la pratica resta legata alla mail del cliente.
  select r into v_rif from jsonb_array_elements(coalesce(p_t.analisi->'ordini', '[]')) r
   where (r->>'verificato')::boolean limit 1;
  if v_rif is not null then
    select * into v_ord from shopify_orders where store_id = v_rif->>'negozio' and numero = v_rif->>'numero' limit 1;
  end if;

  v_tipo := case
    when p_t.analisi->>'pratica' in ('reso', 'rimborso', 'non_ricevuto') then p_t.analisi->>'pratica'
    when p_t.analisi->>'pratica' = 'disconoscimento' then 'non_ricevuto'
    when p_t.analisi->>'categoria' = 'problema_ordine'
     and coalesce(p_t.titolo, '') || ' ' || coalesce(p_t.descrizione, '') ~* '(mai|non|ancora non) (ha )?(ancora )?(ricevut|arrivat|recapitat)'
     and exists (select 1 from spedizioni_tracking s where s.ordine_id = v_ord.id and s.stato = 'consegnata') then 'non_ricevuto'
    when p_t.analisi->>'categoria' = 'reso_cambio' then 'reso'
    when p_t.analisi->>'rimborso' = 'true' then 'rimborso'
  end;
  if v_tipo is null then return null; end if;
  select * into v_mail from mail_messaggi where id = p_t.mail_id;
  v_negozio := coalesce(v_ord.store_id, nullif(p_t.macroarea, ''), 'tcfactory');

  -- Già una pratica aperta per lo stesso ordine (o, senza ordine, per lo stesso cliente): si aggiunge al diario
  select id into v_id from pratiche
   where stato <> 'chiusa'
     and ((v_ord.id is not null and ordine_id = v_ord.id)
       or (v_ord.id is null and ordine_id is null and negozio = v_negozio and lower(email) = lower(v_mail.da_email)))
   limit 1;
  if v_id is not null then
    insert into pratiche_note (pratica_id, testo) values (v_id, 'Nuova mail del cliente: ' || coalesce(p_t.descrizione, p_t.titolo));
    update pratiche set updated_at = now(), stato = case when stato = 'attesa_cliente' then 'aperta' else stato end where id = v_id;
    return v_id;
  end if;

  select coalesce(t.numero, v_ord.tracking->0->>'numero') into v_track
    from (select 1) x left join spedizioni_tracking t on t.ordine_id = v_ord.id;

  insert into pratiche (tipo, negozio, ordine_id, numero, cliente, email, telefono, tracking, situazione, fonte, task_id, creata_da, created_at, fase)
  values (v_tipo, v_negozio, v_ord.id, v_ord.numero,
          coalesce(nullif(v_ord.cliente, ''), v_mail.da_nome), coalesce(nullif(v_ord.email, ''), v_mail.da_email),
          nullif(v_ord.telefono, ''), v_track, coalesce(p_t.descrizione, p_t.titolo), 'mail', p_t.id, 'cervello', p_t.created_at,
          case when v_tipo = 'non_ricevuto' then 'verifica' end)
  returning id into v_id;
  insert into pratiche_note (pratica_id, testo, created_at) values (v_id, 'Aperta dalla mail del cliente: ' || p_t.titolo, p_t.created_at);
  return v_id;
end;
$$;
revoke execute on function _tc_pratica_crea(tasks) from public, anon, authenticated;

create or replace function _tc_pratica_da_task()
returns trigger security definer set search_path = public language plpgsql as $$
begin
  perform _tc_pratica_crea(new);
  return new;
end;
$$;
revoke execute on function _tc_pratica_da_task() from public, anon, authenticated;

drop trigger if exists tasks_pratica on tasks;
create trigger tasks_pratica after insert on tasks for each row execute function _tc_pratica_da_task();

-- Prima volta: le pratiche dei task di mail ancora aperti, dal più vecchio
do $$
declare t tasks;
begin
  if exists (select 1 from pratiche) then return; end if;
  for t in select * from tasks where fonte = 'mail' and stato not in ('completato', 'non_completato') order by created_at loop
    perform _tc_pratica_crea(t);
  end loop;
end $$;

-- ── Elenco per negozio ──
create or replace function tc_pratiche(p_negozio text)
returns jsonb security definer set search_path = public language plpgsql stable as $$
begin
  if not app_vede_scheda('comunicazione') then return jsonb_build_object('success', false, 'error', 'Non hai accesso a Brand'); end if;
  return jsonb_build_object('success', true, 'pratiche', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id, 'tipo', p.tipo, 'numero', p.numero, 'cliente', p.cliente, 'email', p.email, 'tracking', p.tracking,
             'situazione', p.situazione, 'stato', p.stato, 'esito', p.esito, 'created_at', p.created_at, 'fase', p.fase,
             'updated_at', p.updated_at, 'chiusa_at', p.chiusa_at,
             'pagamento', o.stato_pagamento, 'spedizione', s.stato,
             'nuove_mail', (select count(*) from mail_messaggi m join mail_caselle c on c.id = m.casella_id
                             where c.brand = p.negozio and m.direzione = 'in' and m.letta_at is null
                               and p.email is not null and lower(m.da_email) = lower(p.email)))
           order by (p.stato = 'chiusa'), case when p.stato = 'chiusa' then p.chiusa_at end desc, p.created_at)
      from pratiche p
      left join shopify_orders o on o.id = p.ordine_id
      left join spedizioni_tracking s on s.ordine_id = p.ordine_id
     where p.negozio = p_negozio
       and (p.stato <> 'chiusa' or p.chiusa_at > now() - interval '60 days')
  ), '[]'::jsonb));
end;
$$;
revoke execute on function tc_pratiche(text) from public, anon;
grant execute on function tc_pratiche(text) to authenticated;

-- Numero di pratiche aperte per negozio (bollino del canale)
create or replace function tc_pratiche_aperte()
returns jsonb security definer set search_path = public language sql stable as $$
  select case when app_vede_scheda('comunicazione')
    then coalesce((select jsonb_object_agg(negozio, n) from (select negozio, count(*) n from pratiche where stato <> 'chiusa' group by 1) x), '{}'::jsonb)
    else '{}'::jsonb end;
$$;
revoke execute on function tc_pratiche_aperte() from public, anon;
grant execute on function tc_pratiche_aperte() to authenticated;

-- ── Scheda: ordine, spedizione, mail col cliente, mail con GLS, diario ──
create or replace function tc_pratica(p_id uuid)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare
  p pratiche%rowtype;
  v_track text;
begin
  if not app_vede_scheda('comunicazione') then return jsonb_build_object('success', false, 'error', 'Non hai accesso a Brand'); end if;
  select * into p from pratiche where id = p_id;
  if p.id is null then return jsonb_build_object('success', false, 'error', 'Pratica non trovata'); end if;
  v_track := nullif(upper(trim(p.tracking)), '');

  return jsonb_build_object('success', true,
    'pratica', to_jsonb(p),
    'ordine', (select jsonb_build_object('numero', o.numero, 'creato_at', o.creato_at, 'totale', o.totale, 'valuta', o.valuta,
                 'pagamento', o.stato_pagamento, 'evasione', o.stato_evasione, 'righe', o.righe, 'indirizzo', o.indirizzo,
                 'shopify_id', o.shopify_id, 'annullato_at', o.annullato_at)
                 from shopify_orders o where o.id = p.ordine_id),
    'spedizione', (select jsonb_build_object('numero', s.numero, 'stato', s.stato, 'problema', s.problema, 'ultimo_evento', s.ultimo_evento,
                     'spedito_at', s.spedito_at, 'consegnata_at', s.consegnata_at, 'eventi', s.eventi,
                     'svincolata_at', s.svincolata_at, 'svincolo_tipo', s.svincolo_tipo)
                     from spedizioni_tracking s where s.ordine_id = p.ordine_id),
    -- Col cliente: le mail del suo indirizzo, ricevute e inviate, dalle caselle del negozio
    'mail_cliente', coalesce((
      select jsonb_agg(x order by x->>'ricevuto_at') from (
        select jsonb_build_object('id', m.id, 'direzione', m.direzione, 'da_email', m.da_email, 'da_nome', m.da_nome, 'a', m.a,
                 'oggetto', m.oggetto, 'ricevuto_at', m.ricevuto_at, 'testo', m.testo, 'allegati', m.allegati,
                 'automatica', m.automatica, 'casella_id', m.casella_id, 'filo', m.filo) x
          from mail_messaggi m join mail_caselle c on c.id = m.casella_id
         where c.brand = p.negozio and p.email is not null
           and (lower(m.da_email) = lower(p.email) or (m.direzione = 'out' and m.a ilike '%' || p.email || '%'))
           and coalesce(m.cartella_voluta, m.cartella, '') <> 'cestino'
         order by m.ricevuto_at desc limit 40) y), '[]'::jsonb),
    -- Con GLS: le mail da e per gls-italy.com che citano il tracking, il numero d'ordine o il cliente
    'mail_gls', coalesce((
      select jsonb_agg(x order by x->>'ricevuto_at') from (
        select jsonb_build_object('id', m.id, 'direzione', m.direzione, 'da_email', m.da_email, 'da_nome', m.da_nome, 'a', m.a,
                 'oggetto', m.oggetto, 'ricevuto_at', m.ricevuto_at, 'testo', m.testo, 'allegati', m.allegati,
                 'automatica', m.automatica, 'casella_id', m.casella_id, 'filo', m.filo) x
          from mail_messaggi m
         where (m.da_email ilike '%gls-italy.com' or m.a ilike '%gls-italy.com%')
           and ((v_track is not null and (m.oggetto ilike '%' || v_track || '%' or m.testo ilike '%' || v_track || '%'
                                          or m.oggetto ilike '%' || substr(v_track, 3) || '%' or m.testo ilike '%' || substr(v_track, 3) || '%'))
             or (p.numero is not null and length(p.numero) > 3 and (m.oggetto ilike '%' || p.numero || '%' or m.testo ilike '%' || p.numero || '%')))
         order by m.ricevuto_at desc limit 40) y), '[]'::jsonb),
    'note', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'testo', n.testo, 'autore', n.autore, 'created_at', n.created_at) order by n.created_at)
                        from pratiche_note n where n.pratica_id = p.id), '[]'::jsonb),
    -- Task del cervello di questo ordine (le bozze di risposta stanno lì)
    'tasks', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'titolo', t.titolo, 'stato', t.stato, 'created_at', t.created_at) order by t.created_at)
                         from tasks t
                        where t.id = p.task_id
                           or (p.numero is not null and t.fonte = 'mail' and t.created_at >= p.created_at - interval '1 day'
                               and t.analisi->'ordini' @> jsonb_build_array(jsonb_build_object('negozio', p.negozio, 'numero', p.numero)))), '[]'::jsonb)
  );
end;
$$;
revoke execute on function tc_pratica(uuid) from public, anon;
grant execute on function tc_pratica(uuid) to authenticated;

-- ── Modifiche dalla scheda ──
-- p_dati: { stato?, situazione?, tracking?, esito?, tipo? }; ogni cambio di stato resta nel diario
create or replace function tc_pratica_salva(p_id uuid, p_dati jsonb)
returns jsonb security definer set search_path = public language plpgsql as $$
declare
  p pratiche%rowtype;
  v_chi text := app_nickname();
  v_stato text := p_dati->>'stato';
  NOMI constant jsonb := '{"aperta":"Da lavorare","attesa_cliente":"In attesa del cliente","attesa_gls":"In attesa di GLS","chiusa":"Chiusa"}';
  TIPI constant jsonb := '{"reso":"Reso o cambio","rimborso":"Rimborso","non_ricevuto":"Consegnato ma non ricevuto"}';
begin
  if not app_vede_scheda('comunicazione') then return jsonb_build_object('success', false, 'error', 'Non hai accesso a Brand'); end if;
  select * into p from pratiche where id = p_id for update;
  if p.id is null then return jsonb_build_object('success', false, 'error', 'Pratica non trovata'); end if;
  if v_stato is not null and not (NOMI ? v_stato) then return jsonb_build_object('success', false, 'error', 'Stato non valido'); end if;
  if p_dati ? 'tipo' and not (TIPI ? (p_dati->>'tipo')) then return jsonb_build_object('success', false, 'error', 'Tipo non valido'); end if;
  if v_stato = 'chiusa' and coalesce(trim(coalesce(p_dati->>'esito', p.esito)), '') = '' then
    return jsonb_build_object('success', false, 'error', 'Scrivi come si è chiusa');
  end if;

  update pratiche set
    stato      = coalesce(v_stato, stato),
    situazione = case when p_dati ? 'situazione' then nullif(trim(p_dati->>'situazione'), '') else situazione end,
    tracking   = case when p_dati ? 'tracking' then nullif(upper(trim(p_dati->>'tracking')), '') else tracking end,
    esito      = case when p_dati ? 'esito' then nullif(trim(p_dati->>'esito'), '') else esito end,
    tipo       = coalesce(p_dati->>'tipo', tipo),
    chiusa_at  = case when v_stato = 'chiusa' then now() when v_stato is not null then null else chiusa_at end,
    chiusa_da  = case when v_stato = 'chiusa' then v_chi when v_stato is not null then null else chiusa_da end,
    updated_at = now()
  where id = p_id;

  if v_stato is not null and v_stato <> p.stato then
    insert into pratiche_note (pratica_id, testo, autore) values (p_id,
      NOMI->>v_stato || case when v_stato = 'chiusa' then ': ' || trim(coalesce(p_dati->>'esito', p.esito)) else '' end, v_chi);
  end if;
  if p_dati ? 'tipo' and p_dati->>'tipo' <> p.tipo then
    insert into pratiche_note (pratica_id, testo, autore) values (p_id, 'Diventa: ' || (TIPI->>(p_dati->>'tipo')), v_chi);
  end if;
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_pratica_salva(uuid, jsonb) from public, anon;
grant execute on function tc_pratica_salva(uuid, jsonb) to authenticated;

create or replace function tc_pratica_nota(p_id uuid, p_testo text)
returns jsonb security definer set search_path = public language plpgsql as $$
begin
  if not app_vede_scheda('comunicazione') then return jsonb_build_object('success', false, 'error', 'Non hai accesso a Brand'); end if;
  if coalesce(trim(p_testo), '') = '' then return jsonb_build_object('success', false, 'error', 'Nota vuota'); end if;
  if not exists (select 1 from pratiche where id = p_id) then return jsonb_build_object('success', false, 'error', 'Pratica non trovata'); end if;
  insert into pratiche_note (pratica_id, testo, autore) values (p_id, left(trim(p_testo), 4000), app_nickname());
  update pratiche set updated_at = now() where id = p_id;
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_pratica_nota(uuid, text) from public, anon;
grant execute on function tc_pratica_nota(uuid, text) to authenticated;

-- ── Pratica aperta a mano (telefonate, messaggi): dal numero d'ordine del negozio ──
create or replace function tc_pratica_nuova(p_negozio text, p_numero text, p_tipo text, p_situazione text)
returns jsonb security definer set search_path = public language plpgsql as $$
declare
  v_ord shopify_orders%rowtype;
  v_num text := nullif(trim(p_numero), '');
  v_id uuid;
begin
  if not app_vede_scheda('comunicazione') then return jsonb_build_object('success', false, 'error', 'Non hai accesso a Brand'); end if;
  if p_tipo not in ('reso', 'rimborso', 'non_ricevuto') then return jsonb_build_object('success', false, 'error', 'Tipo non valido'); end if;
  if v_num is null then return jsonb_build_object('success', false, 'error', 'Scrivi il numero d''ordine'); end if;
  if v_num !~ '^#' and v_num ~ '^\d+$' then v_num := '#' || v_num; end if;
  select * into v_ord from shopify_orders where store_id = p_negozio and upper(numero) = upper(v_num) limit 1;
  if v_ord.id is null then return jsonb_build_object('success', false, 'error', 'Ordine ' || v_num || ' non trovato in questo negozio'); end if;
  select id into v_id from pratiche where ordine_id = v_ord.id and stato <> 'chiusa';
  if v_id is not null then return jsonb_build_object('success', true, 'id', v_id, 'esisteva', true); end if;

  insert into pratiche (tipo, negozio, ordine_id, numero, cliente, email, telefono, tracking, situazione, fonte, creata_da, fase)
  values (p_tipo, p_negozio, v_ord.id, v_ord.numero, v_ord.cliente, nullif(v_ord.email, ''), nullif(v_ord.telefono, ''),
          coalesce((select numero from spedizioni_tracking where ordine_id = v_ord.id), v_ord.tracking->0->>'numero'),
          nullif(trim(p_situazione), ''), 'mano', app_nickname(), case when p_tipo = 'non_ricevuto' then 'verifica' end)
  returning id into v_id;
  insert into pratiche_note (pratica_id, testo, autore) values (v_id, 'Aperta a mano', app_nickname());
  return jsonb_build_object('success', true, 'id', v_id);
end;
$$;
revoke execute on function tc_pratica_nuova(text, text, text, text) from public, anon;
grant execute on function tc_pratica_nuova(text, text, text, text) to authenticated;

-- ── Rimborso fatto su Shopify: la pratica di rimborso si chiude da sola (2026-12-09) ──
-- Solo quando lo stato del pagamento CAMBIA in rimborsato (un rimborso parziale fatto prima resta com'è).
create or replace function _tc_pratica_rimborsata()
returns trigger security definer set search_path = public language plpgsql as $$
declare
  v_esito text := case new.stato_pagamento when 'REFUNDED' then 'Rimborsato su Shopify' else 'Rimborsato in parte su Shopify' end;
  r record;
begin
  if new.stato_pagamento not in ('REFUNDED', 'PARTIALLY_REFUNDED') or new.stato_pagamento is not distinct from old.stato_pagamento then return new; end if;
  for r in update pratiche set stato = 'chiusa', esito = coalesce(nullif(esito, ''), v_esito), chiusa_at = now(), chiusa_da = 'shopify', updated_at = now()
            where ordine_id = new.id and tipo = 'rimborso' and stato <> 'chiusa' returning id loop
    insert into pratiche_note (pratica_id, testo) values (r.id, 'Chiusa da sola: ' || v_esito);
  end loop;
  return new;
end;
$$;
revoke execute on function _tc_pratica_rimborsata() from public, anon, authenticated;

drop trigger if exists shopify_orders_pratica_rimborsata on shopify_orders;
create trigger shopify_orders_pratica_rimborsata after update of stato_pagamento on shopify_orders
  for each row execute function _tc_pratica_rimborsata();

-- ── Passaggi del disconoscimento segnati a mano dalla scheda ──
-- modulo_inviato: link mandato al cliente da qui; rispedito: nuovo pacco partito (p_tracking)
create or replace function tc_pratica_fase(p_id uuid, p_fase text, p_tracking text default null)
returns jsonb security definer set search_path = public language plpgsql as $$
declare
  p pratiche%rowtype;
  v_track text := nullif(upper(trim(coalesce(p_tracking, ''))), '');
begin
  if not app_vede_scheda('comunicazione') then return jsonb_build_object('success', false, 'error', 'Non hai accesso a Brand'); end if;
  select * into p from pratiche where id = p_id for update;
  if p.id is null then return jsonb_build_object('success', false, 'error', 'Pratica non trovata'); end if;
  if p.tipo <> 'non_ricevuto' then return jsonb_build_object('success', false, 'error', 'Solo per i pacchi non ricevuti'); end if;
  if p_fase not in ('verifica', 'modulo_inviato', 'rispedito') then return jsonb_build_object('success', false, 'error', 'Passaggio non valido'); end if;
  if p_fase = 'rispedito' and v_track is null then return jsonb_build_object('success', false, 'error', 'Scrivi il tracking del nuovo pacco'); end if;
  if p_fase = 'modulo_inviato' and p.fase in ('modulo_inviato', 'modulo_firmato', 'inviato_gls', 'rispedito') then
    return jsonb_build_object('success', true);
  end if;

  update pratiche set fase = p_fase,
    rispedito_tracking = case when p_fase = 'rispedito' then v_track else rispedito_tracking end,
    stato = case when p_fase = 'modulo_inviato' then 'attesa_cliente' when p_fase = 'rispedito' then 'attesa_gls' else stato end,
    updated_at = now()
  where id = p_id;
  insert into pratiche_note (pratica_id, testo, autore) values (p_id, case p_fase
    when 'modulo_inviato' then 'Mandato al cliente il link del modulo di disconoscimento firma'
    when 'rispedito' then 'Rispedito con ' || v_track
    else 'Si torna alla verifica con vicini e portineria' end, app_nickname());
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_pratica_fase(uuid, text, text) from public, anon;
grant execute on function tc_pratica_fase(uuid, text, text) to authenticated;
