-- ════════════════════════════════════════════════════════
-- T&C Factory — Brand → Analytics: margine e contatti dei clienti (2026-12-12)
--
--   1. Costo dei prodotti dei siti, a pezzo per GRUPPO (la parte del titolo prima di « - »:
--      «Calzini - Alzati e fattura» → «Calzini»). Stampa compresa. Si scrive in Analytics → Margine;
--      la sincronizzazione Shopify riempie i gruppi dal «Costo per articolo» dove c'è (mai sopra quelli scritti a mano).
--      Lo usa il margine degli ordini dei siti (_tc_margine_shopify in margini-ordini.sql): così anche Costi vivi.
--   2. Prezzo delle righe (riga.importo, IVA compresa, sconti tolti): letto dalla sincronizzazione;
--      prezzi_letti = righe già con il prezzo (i vecchi si rileggono a poco a poco)
--   3. tc_brand_margini(p_store, p_anno, p_mese): margine per mese (o per giorno del mese) e per gruppo
--   4. tc_brand_contatti(p_store, p_anno, p_mese): conversazioni dei clienti per argomento (dalle mail lette dal cervello)
--
-- Vede chi ha la gestione economica; i costi li cambia un admin. Si può rieseguire.
-- Poi rieseguire la parte 5 di margini-ordini.sql (_tc_margine_shopify).
-- ════════════════════════════════════════════════════════

-- ─────────────────────────────────────────────
-- 1. Costo dei prodotti per gruppo
-- ─────────────────────────────────────────────

create or replace function _tc_gruppo_titolo(t text) returns text immutable language sql as $$
  select nullif(trim(split_part(coalesce(t, ''), ' - ', 1)), '');
$$;

create table if not exists shopify_costi_gruppi (
  store_id      text not null references shopify_stores(id) on delete cascade,
  gruppo        text not null check (length(gruppo) between 1 and 200),
  costo         numeric(10,2) check (costo is null or costo between 0 and 100000),
  fonte         text not null default 'manuale' check (fonte in ('manuale', 'shopify')),
  aggiornato_at timestamptz not null default now(),
  aggiornato_da text,
  primary key (store_id, gruppo)
);
alter table shopify_costi_gruppi enable row level security;
drop policy if exists "Economia legge costi gruppi" on shopify_costi_gruppi;
create policy "Economia legge costi gruppi" on shopify_costi_gruppi for select to authenticated using (app_can_view_economics());
drop policy if exists "Admin gestisce costi gruppi" on shopify_costi_gruppi;
create policy "Admin gestisce costi gruppi" on shopify_costi_gruppi for all to authenticated using (app_is_admin()) with check (app_is_admin());
revoke all on shopify_costi_gruppi from anon;
-- (2026-12-30) prodotto dell'anagrafica corrispondente: il costo segue il suo (sql/margini-ordini.sql, parte 10)
alter table shopify_costi_gruppi add column if not exists prodotto_id uuid references products(id) on delete set null;

-- Scritto a mano dal gestionale: fonte manuale (la sincronizzazione non lo tocca più)
create or replace function tc_costo_gruppo(p_store text, p_gruppo text, p_costo numeric)
returns jsonb security definer set search_path = public language plpgsql as $$
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  if p_costo is not null and (p_costo < 0 or p_costo > 100000) then return jsonb_build_object('success', false, 'error', 'Costo non valido'); end if;
  insert into shopify_costi_gruppi (store_id, gruppo, costo, fonte, aggiornato_at, aggiornato_da)
  values (p_store, p_gruppo, round(p_costo, 2), 'manuale', now(), app_nickname())
  on conflict (store_id, gruppo) do update set costo = excluded.costo, prodotto_id = null, fonte = 'manuale', aggiornato_at = now(), aggiornato_da = excluded.aggiornato_da;
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_costo_gruppo(text, text, numeric) from public, anon;
grant execute on function tc_costo_gruppo(text, text, numeric) to authenticated;

-- ─────────────────────────────────────────────
-- 2. Prezzo delle righe
-- ─────────────────────────────────────────────

alter table shopify_orders add column if not exists prezzi_letti boolean not null default false;

-- ─────────────────────────────────────────────
-- 3. Margine del brand
-- ─────────────────────────────────────────────

create or replace function tc_brand_margini(p_store text, p_anno int, p_mese int default null)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare
  v_da  timestamptz := (case when p_mese is null then make_date(p_anno, 1, 1) else make_date(p_anno, p_mese, 1) end)::timestamp at time zone 'Europe/Rome';
  v_a   timestamptz := (case when p_mese is null then make_date(p_anno + 1, 1, 1) else (make_date(p_anno, p_mese, 1) + interval '1 month')::date end)::timestamp at time zone 'Europe/Rome';
  v_iva numeric := coalesce(_tc_cv('iva'), 22);
  v_ora numeric := coalesce((select (value->>'valore')::numeric from app_settings where key = 'costo_ora'), 11.31);
begin
  if not app_can_view_economics() then return jsonb_build_object('success', false, 'error', 'Serve la gestione economica'); end if;
  return (
    with o as (
      select s.id, s.righe, (s.creato_at at time zone 'Europe/Rome') creato, _tc_margine_shopify(s.id) m
        from shopify_orders s
       where s.store_id = p_store and s.annullato_at is null and s.creato_at >= v_da and s.creato_at < v_a
    ),
    u as (
      select case when p_mese is null then extract(month from creato)::int else extract(day from creato)::int end as unita, m from o
    ),
    per_unita as (
      select unita, count(*) ordini,
             sum((m->>'ricavo')::numeric) ricavo, sum((m->>'iva')::numeric) iva,
             sum((m->>'prodotti')::numeric) prodotti, sum((m->>'operatore')::numeric) operatore, sum((m->>'dtf')::numeric) dtf,
             sum((m->>'imballaggio')::numeric) imballaggio, sum((m->>'spedizione')::numeric) spedizione,
             sum((m->>'commissioni')::numeric) commissioni, sum((m->>'costo')::numeric) costo,
             count(*) filter (where jsonb_array_length(m->'mancano') > 0) incompleti
        from u group by 1
    ),
    righe as (
      select _tc_gruppo_sito(p_store, x->>'titolo', k.nome) gruppo, greatest(1, coalesce(_tc_num(x->>'qnt'), 1)) q,
             case when x ? 'importo' then _tc_num(x->>'importo') end importo, k.secondi, o.id
        from o cross join lateral jsonb_array_elements(coalesce(nullif(o.righe, 'null'::jsonb), '[]'::jsonb)) x
             left join lateral _tc_categoria_sito(p_store, x) k on true
    ),
    gruppi as (
      select r.gruppo, sum(r.q) pezzi, count(distinct r.id) ordini,
             sum(r.q) filter (where r.importo is not null) pezzi_prezzo,
             sum(r.importo) / (1 + v_iva / 100) ricavo,
             avg(r.secondi) secondi
        from righe r where r.gruppo is not null group by 1
    )
    select jsonb_build_object(
      'success', true, 'iva', v_iva, 'costo_ora', v_ora,
      'fasce', (select count(*) from costi_spedizione),
      'unita', coalesce((select jsonb_agg(jsonb_build_object('unita', unita, 'ordini', ordini, 'incompleti', incompleti,
                  'ricavo', round(ricavo, 2), 'iva', round(iva, 2), 'prodotti', round(prodotti, 2), 'operatore', round(operatore, 2), 'dtf', round(dtf, 2),
                  'imballaggio', round(imballaggio, 2), 'spedizione', round(spedizione, 2), 'commissioni', round(commissioni, 2),
                  'costo', round(costo, 2), 'margine', round(ricavo - costo, 2)) order by unita) from per_unita), '[]'::jsonb),
      'mancano', coalesce((select jsonb_agg(jsonb_build_object('voce', voce, 'ordini', n) order by n desc)
                  from (select x voce, count(*) n from o, jsonb_array_elements_text(o.m->'mancano') x group by 1) q), '[]'::jsonb),
      'gruppi', coalesce((select jsonb_agg(jsonb_build_object('gruppo', g.gruppo, 'pezzi', g.pezzi, 'ordini', g.ordini,
                  'pezzi_prezzo', coalesce(g.pezzi_prezzo, 0), 'ricavo', round(g.ricavo, 2),
                  'operatore_pezzo', round(coalesce(g.secondi, 0) / 3600.0 * v_ora, 2),
                  'costo', c.costo, 'fonte', c.fonte, 'aggiornato_da', c.aggiornato_da) order by g.pezzi desc)
                  from (select * from gruppi order by pezzi desc limit 60) g
                  left join shopify_costi_gruppi c on c.store_id = p_store and c.gruppo = g.gruppo), '[]'::jsonb),
      'gruppi_tot', (select count(*) from gruppi)
    ));
end;
$$;
revoke execute on function tc_brand_margini(text, int, int) from public, anon;
grant execute on function tc_brand_margini(text, int, int) to authenticated;

-- ─────────────────────────────────────────────
-- 4. Contatti dei clienti: conversazioni (fili di mail) per argomento, dal cervello
-- ─────────────────────────────────────────────

create or replace function tc_brand_contatti(p_store text, p_anno int, p_mese int default null)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare
  v_da  timestamptz := (case when p_mese is null then make_date(p_anno, 1, 1) else make_date(p_anno, p_mese, 1) end)::timestamp at time zone 'Europe/Rome';
  v_a   timestamptz := (case when p_mese is null then make_date(p_anno + 1, 1, 1) else (make_date(p_anno, p_mese, 1) + interval '1 month')::date end)::timestamp at time zone 'Europe/Rome';
begin
  if not app_can_view_economics() then return jsonb_build_object('success', false, 'error', 'Serve la gestione economica'); end if;
  return (
    with t as (
      select m.casella_id, coalesce(m.filo, m.id::text) filo, m.ricevuto_at, t.risposta_inviata_at,
             coalesce(nullif(t.analisi->>'categoria', ''), 'altro') categoria,
             coalesce((t.analisi->>'automatica')::boolean, false) automatica
        from tasks t
        join mail_messaggi m on m.id = t.mail_id
        join mail_caselle c on c.id = m.casella_id
       where c.store_id = p_store
    ),
    -- Una conversazione = un filo: argomento e data della prima mail del cliente
    fili as (
      select distinct on (casella_id, filo) casella_id, filo, categoria, ricevuto_at,
             (select bool_or(automatica) from t t2 where t2.casella_id = t.casella_id and t2.filo = t.filo) automatica,
             (select min(risposta_inviata_at) from t t2 where t2.casella_id = t.casella_id and t2.filo = t.filo and t2.risposta_inviata_at >= t.ricevuto_at) risposta_at
        from t order by casella_id, filo, ricevuto_at
    ),
    f as (
      select *, case when p_mese is null then extract(month from ricevuto_at at time zone 'Europe/Rome')::int
                     else extract(day from ricevuto_at at time zone 'Europe/Rome')::int end unita,
             extract(epoch from (risposta_at - ricevuto_at)) / 3600 ore_risposta
        from fili where ricevuto_at >= v_da and ricevuto_at < v_a
    )
    select jsonb_build_object('success', true,
      'dal', (select min(m.ricevuto_at at time zone 'Europe/Rome')::date from mail_messaggi m join mail_caselle c on c.id = m.casella_id where c.store_id = p_store),
      'totale', (select count(*) from f),
      'automatiche', (select count(*) from f where automatica),
      'risposte', (select count(*) from f where risposta_at is not null),
      'mediana_ore', (select round(percentile_cont(0.5) within group (order by ore_risposta)::numeric, 1) from f where ore_risposta is not null),
      'categorie', coalesce((select jsonb_agg(jsonb_build_object('categoria', categoria, 'n', n) order by n desc)
                     from (select categoria, count(*) n from f group by 1) x), '[]'::jsonb),
      'unita', coalesce((select jsonb_agg(jsonb_build_object('unita', unita, 'categoria', categoria, 'n', n) order by unita)
                     from (select unita, categoria, count(*) n from f group by 1, 2) x), '[]'::jsonb)
    ));
end;
$$;
revoke execute on function tc_brand_contatti(text, int, int) from public, anon;
grant execute on function tc_brand_contatti(text, int, int) to authenticated;

-- Quando la sincronizzazione ha letto per l'ultima volta i costi da Shopify (una volta al giorno)
alter table shopify_stores add column if not exists costi_letti_at timestamptz;
