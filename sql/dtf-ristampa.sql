-- ════════════════════════════════════════════════════════
-- T&C Factory — DTF → Stampati: ristampa di un file (2026-12-13)
-- • Il gestionale scrive app_settings 'dtf_ristampa_richieste' = {id: {dir, file, pz, at}}: file dentro 00-Stampato.
-- • Il Mac mini (dtf_cartella.py, ristampa_file) lo copia in 1. Stampare/Ristampare col nome
--   «<cartella> - <file>» e i pezzi chiesti (-<N>pz), lo misura e chiama tc_dtf_ristampa_fatta:
--   riga in dtf_stampe (tipo 'ristampa', una sola per richiesta) e richiesta segnata fatta (metri, nome).
-- • La cartella Ristampare ({ristampa: true} nello stato) non è una «cartella senza ordine»: niente task.
-- • Report: colonna Ristampe (metri contati alla copia), compresa nel totale.
-- Richiede sql/dtf-report.sql. Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table dtf_stampe add column if not exists rif text;
create unique index if not exists dtf_stampe_rif on dtf_stampe (rif) where rif is not null;
alter table dtf_stampe drop constraint if exists dtf_stampe_tipo_check;
alter table dtf_stampe add constraint dtf_stampe_tipo_check check (tipo in ('negozio', 'cartella', 'ristampa'));

CREATE OR REPLACE FUNCTION public._tc_dtf_lista()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with s as (select coalesce((select value from app_settings where key = 'dtf_interno'), '{}'::jsonb) v),
  rk as (select x.id, x.n from s, jsonb_array_elements_text(coalesce(s.v->'order', '[]'::jsonb)) with ordinality x(id, n)),
  tolti as (select coalesce(r->>'id', r #>> '{}') id from s, jsonb_array_elements(coalesce(s.v->'removed', '[]'::jsonb)) r),
  giorni as (select coalesce((select (value #>> '{}')::int from app_settings where key = 'auto_deadline_days'), 14) n),
  stato as (select coalesce((select value from app_settings where key = 'dtf_cartella_stato'), '{}'::jsonb) v),
  ordini as (
    select o.id, jsonb_build_object('id', o.id, 'nome', o.nome, 'descr', coalesce(o.order_module->>'descrizione', '')) riga,
           (select n from rk where rk.id = o.id) r, false cartella, false ct,
           coalesce(o.deadline, o.data_ordine + (select n from giorni)) scad, o.data_ordine
      from orders o
     where o.deleted_at is null and not coalesce(o.archived, false)
       and not coalesce((o.order_module->>'neutro')::boolean, false)
       and case when jsonb_typeof(o.order_module->'interna') = 'boolean' then (o.order_module->>'interna')::boolean
                else not coalesce(o.lavorazione_esterna, false) end
       and (coalesce(o.order_module->'lavInterne', '[]'::jsonb) ? 'li-dtf'
            or exists (select 1 from jsonb_array_elements(coalesce(o.order_module->'rows', '[]'::jsonb)) w
                        where w->>'interna' = 'li-dtf' and not coalesce((w->>'preventivo')::boolean, false)))
       and not coalesce((o.stages->'dtfPronti'->>'done')::boolean, false)
       and coalesce(o.stages->'mezzo:dtfPronti', 'null'::jsonb) in ('null'::jsonb, 'false'::jsonb)
       and o.id not in (select id from tolti where id is not null)
  ),
  cartelle as (
    select 'cartella:' || (c->>'nome') id,
           jsonb_build_object('id', 'cartella:' || (c->>'nome'), 'nome', c->>'nome', 'cartella', true) riga,
           (select n from rk where rk.id = 'cartella:' || (c->>'nome')) r, true cartella, false ct, null::date scad, null::date data_ordine
      from stato, jsonb_array_elements(coalesce(stato.v->'cartelle', '[]'::jsonb)) c
     where c->>'ordine' is null and c->>'ct' is null and c->>'negozio' is null and c->>'ristampa' is null and coalesce((c->>'files')::int, 0) > 0
       and 'cartella:' || (c->>'nome') not in (select id from tolti where id is not null)
  ),
  ct as (
    select 'ct:' || (c->>'ct') id,
           jsonb_build_object('id', 'ct:' || (c->>'ct'), 'nome', c->>'nome', 'cartella', true, 'ct', true) riga,
           null::bigint r, true cartella, true ct, null::date scad, null::date data_ordine
      from stato, jsonb_array_elements(coalesce(stato.v->'cartelle', '[]'::jsonb)) c
     where c->>'ct' is not null and coalesce((c->>'files')::int, 0) > 0
  ),
  -- Lavorazioni per i negozi (file/cartelle "ordine-bienjugado", "ordini-sito"…): prima di tutto
  negozi as (
    select 'negozio:' || (c->>'nome') id,
           jsonb_build_object('id', 'negozio:' || (c->>'nome'), 'nome', c->>'nome', 'cartella', true, 'negozio', c->>'negozio') riga,
           null::bigint r, true cartella, false ct, null::date scad, null::date data_ordine
      from stato, jsonb_array_elements(coalesce(stato.v->'cartelle', '[]'::jsonb)) c
     where c->>'negozio' is not null and coalesce((c->>'files')::int, 0) > 0
  ),
  tutte as (select *, false neg from ordini union all select *, false from cartelle union all select *, false from ct
            union all select *, true from negozi)
  select coalesce(jsonb_agg(riga order by
           case when neg then -3 when ct then -2 when r is not null then r when cartella then -1 else 9223372036854775000 end,
           ct desc, cartella desc, scad nulls last, data_ordine nulls last, id), '[]'::jsonb)
    from tutte;
$function$;

CREATE OR REPLACE FUNCTION public.tc_dtf_cartella_dati(p_chiave text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_lista jsonb := _tc_dtf_lista();
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  return jsonb_build_object('success', true,
    'lista', v_lista,
    'richiesta', (select value from app_settings where key = 'dtf_numera_richiesta'),
    'roll_cm', (select value from app_settings where key = 'dtf_roll_cm'),
    'margin_cm', (select value from app_settings where key = 'dtf_margin_cm'),
    'ct_clienti', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.nome))
       from dtf_clients c where coalesce(c.drive_url, '') <> ''), '[]'::jsonb),
    'prepara_modo', coalesce((select value #>> '{}' from app_settings where key = 'dtf_prepara_modo'), 'prova'),
    'da_preparare', _tc_dtf_da_preparare(),
    'preparati', coalesce((select jsonb_object_agg(regexp_replace(p.cartella, '^.*/', ''), p.order_id)
       from dtf_preparati p where p.esito = 'copiato' and p.cartella is not null), '{}'::jsonb)
      || _tc_dtf_caricati_mappa(),
    'approvati', coalesce((select jsonb_agg(jsonb_build_object('id', p.order_id, 'nome', o.nome, 'files', p.approvati))
       from dtf_preparati p join orders o on o.id = p.order_id where p.esito = 'approvato' and o.deleted_at is null), '[]'::jsonb),
    'items', coalesce((select jsonb_object_agg(o.id, coalesce(o.dtf_items, '[]'::jsonb))
       from orders o where o.deleted_at is null
        and o.id in (select x->>'id' from jsonb_array_elements(v_lista) x)), '{}'::jsonb),
    'tiff_richieste', coalesce((select value from app_settings where key = 'dtf_tiff_richieste'), '{}'::jsonb),
    -- Fatto dalla coda DTF-STAMPA: cartelle da spostare in 00-Stampato (o <cliente>/stampato per il conto terzi)
    'stampato_richieste', coalesce((select value from app_settings where key = 'dtf_stampato_richieste'), '{}'::jsonb),
    -- Ristampa di un file da 00-Stampato (DTF → Stampati): copia in 1. Stampare/Ristampare con i pezzi nel nome
    'ristampa_richieste', coalesce((select value from app_settings where key = 'dtf_ristampa_richieste'), '{}'::jsonb),
    -- per il percorso dove salvare i file pronti: cliente dell'ordine e cartella da cui l'automazione ha preso i file
    'clienti', coalesce((select jsonb_object_agg(o.id, nullif(trim(concat_ws(' ', nullif(c.ragione_sociale, ''),
         case when coalesce(c.ragione_sociale, '') = '' then concat_ws(' ', c.nome, c.cognome) end)), ''))
       from orders o join clients c on c.id = o.client_id where o.deleted_at is null
        and o.id in (select x->>'id' from jsonb_array_elements(v_lista) x)), '{}'::jsonb),
    'sorgenti', coalesce((select jsonb_object_agg(p.order_id, p.sorgente) from dtf_preparati p
       where p.sorgente is not null and p.order_id in (select x->>'id' from jsonb_array_elements(v_lista) x)), '{}'::jsonb));
end;
$function$;

create or replace function tc_dtf_ristampa_fatta(p_chiave text, p_id text, p_nome text, p_metri numeric, p_errore text default null)
returns jsonb security definer set search_path = public language plpgsql as $$
declare r jsonb;
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  select value->p_id into r from app_settings where key = 'dtf_ristampa_richieste';
  if r is null then return jsonb_build_object('success', false, 'error', 'Richiesta non trovata'); end if;
  if p_errore is null then
    insert into dtf_stampe (tipo, nome, metri, files, rif) values ('ristampa', p_nome, coalesce(p_metri, 0), 1, 'ristampa:' || p_id)
    on conflict (rif) where rif is not null do nothing;
  end if;
  update app_settings set value = jsonb_set(value, array[p_id], r || jsonb_strip_nulls(jsonb_build_object(
      'fatto', now(), 'nome', p_nome, 'metri', p_metri, 'errore', p_errore))), updated_at = now()
   where key = 'dtf_ristampa_richieste';
  return jsonb_build_object('success', true);
end;
$$;

create or replace function tc_dtf_report()
returns jsonb language sql stable security invoker set search_path = public as $$
  with ordini as (
    select left(coalesce(
             case when jsonb_typeof(o.stages->'mezzo:dtfPronti') = 'object' then o.stages->'mezzo:dtfPronti'->>'date' end,
             case when (o.stages->'dtfPronti'->>'done')::boolean then o.stages->'dtfPronti'->>'date' end), 7) mese,
           (select coalesce(sum(case when (x->>'metri') ~ '^[0-9.]+$' then (x->>'metri')::numeric end), 0)
              from jsonb_array_elements(case when jsonb_typeof(o.dtf_items) = 'array' then o.dtf_items else '[]'::jsonb end) x) metri
      from orders o
     where o.deleted_at is null
  ),
  tutto as (
    select mese, 'ordini' tipo, metri from ordini where mese ~ '^\d{4}-\d{2}$' and metri > 0
    union all select to_char(giorno, 'YYYY-MM'), 'terzi', coalesce(metri, 0) from dtf_entries where coalesce(metri, 0) > 0
    union all select to_char(giorno, 'YYYY-MM'), case tipo when 'negozio' then 'negozi' when 'ristampa' then 'ristampe' else 'cartelle' end, metri from dtf_stampe
  )
  select coalesce(jsonb_agg(r order by r->>'mese' desc), '[]'::jsonb) from (
    select jsonb_build_object('mese', mese,
      'ordini',   round(sum(metri) filter (where tipo = 'ordini'), 2),
      'terzi',    round(sum(metri) filter (where tipo = 'terzi'), 2),
      'negozi',   round(sum(metri) filter (where tipo = 'negozi'), 2),
      'cartelle', round(sum(metri) filter (where tipo = 'cartelle'), 2),
      'ristampe', round(sum(metri) filter (where tipo = 'ristampe'), 2),
      'totale',   round(sum(metri), 2)) r
    from tutto group by mese
  ) m;
$$;
grant execute on function tc_dtf_report() to authenticated;
