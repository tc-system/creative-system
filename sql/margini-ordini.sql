-- ════════════════════════════════════════════════════════
-- T&C Factory — Margine degli ordini (2026-12-08)
--
-- Centro di controllo → Costi vivi. Per ogni ordine (gestionale e Shopify):
--   ricavo (IVA tolta) − costi = margine. I costi:
--   • Prodotti: costo del prodotto in anagrafica; per le righe senza prodotto (Shopify)
--     il costo a pezzo della tipologia
--   • Operatore: pezzi × tempo a pezzo della tipologia × manodopera (€/h)
--   • Materiale DTF: metri misurati dei file × €/m; senza misure, i cm a pezzo della tipologia
--   • Lavorazioni esterne: € a pezzo (costi_vivi "lav:<id>")
--   • Imballaggio e spedizione: fascia per numero di pezzi (spedizione solo se parte col corriere)
--   • Commissioni: Shopify Payments e PayPal (% + fisso sul lordo), rappresentante del cliente (% sul netto)
--   • IVA: aliquota unica; gestionale = importo IVA esclusa, Shopify = totale IVA compresa
--
-- Tipologie = categorie dei prodotti (product_categories). Le parole "il titolo inizia con"
-- servono per le righe senza prodotto (Shopify) e sostituiscono tempi_categorie
-- anche nella stima dei lotti di lavorazione.
--
-- Richiede costi-vivi.sql e tempi-lavorazione.sql. Si può rieseguire.
-- ════════════════════════════════════════════════════════

-- ─────────────────────────────────────────────
-- 1. Tipologie: tempo a pezzo, costo a pezzo fuori anagrafica, DTF a pezzo, parole del titolo
-- ─────────────────────────────────────────────

alter table product_categories add column if not exists secondi_pezzo int check (secondi_pezzo is null or secondi_pezzo between 0 and 36000);
alter table product_categories add column if not exists costo_pezzo numeric(10,2) check (costo_pezzo is null or costo_pezzo >= 0);
alter table product_categories add column if not exists dtf_cm numeric(8,1) check (dtf_cm is null or dtf_cm >= 0);
alter table product_categories add column if not exists inizia_con text[] not null default '{}';

-- Una volta sola: i tempi dei titoli Shopify (tempi_categorie) passano alle tipologie
do $$
declare m record;
begin
  if exists (select 1 from product_categories where cardinality(inizia_con) > 0 or secondi_pezzo is not null) then return; end if;
  for m in select * from (values ('Calzini', 'CALZE'), ('T-shirt', 'T-SHIRT'), ('Felpa', 'FELPE CAPPUCCIO'), ('Pantalone', 'PANTALONI')) v(da, a) loop
    update product_categories pc set inizia_con = t.inizia_con, secondi_pezzo = t.secondi * t.stampe
      from tempi_categorie t where t.nome = m.da and upper(pc.nome) = m.a;
  end loop;
  update product_categories set costo_pezzo = 1.60 where upper(nome) = 'CALZE' and costo_pezzo is null;
end $$;

-- Tipologia di un titolo: quella con la parola più lunga che corrisponde all'inizio del titolo
do $$ begin
  if not exists (select 1 from pg_type where typname = 'tc_tipologia') then
    create type tc_tipologia as (id uuid, nome text, secondi int, stampe int, costo_pezzo numeric, dtf_cm numeric);
  end if;
end $$;

drop function if exists _tc_categoria_tempo(text);
create function _tc_categoria_tempo(p_titolo text)
returns tc_tipologia stable language sql security definer set search_path = public as $$
  select c.id, c.nome, c.secondi_pezzo, 1, c.costo_pezzo, c.dtf_cm
    from product_categories c,
         lateral (select max(length(trim(p))) l from unnest(c.inizia_con) p
                   where trim(p) <> '' and lower(trim(coalesce(p_titolo, ''))) like lower(trim(p)) || '%') w
   where w.l is not null
   order by w.l desc, c.nome limit 1;
$$;

-- Cambiate le tipologie: si ricalcolano i lotti di lavorazione aperti
drop trigger if exists product_categories_ricalcola on product_categories;
create trigger product_categories_ricalcola after insert or update or delete on product_categories
  for each statement execute function _tc_tempi_ricalcola();

-- ─────────────────────────────────────────────
-- 2. Imballaggio e spedizione, rappresentanti, commissioni, IVA
-- ─────────────────────────────────────────────

create table if not exists costi_spedizione (
  id           bigint generated always as identity primary key,
  fino_a_pezzi int not null unique check (fino_a_pezzi between 1 and 100000),
  imballaggio  numeric(10,2) check (imballaggio is null or imballaggio >= 0),
  spedizione   numeric(10,2) check (spedizione is null or spedizione >= 0)
);
alter table costi_spedizione enable row level security;
drop policy if exists "Admin gestisce costi spedizione" on costi_spedizione;
create policy "Admin gestisce costi spedizione" on costi_spedizione for all to authenticated using (app_is_admin()) with check (app_is_admin());
revoke all on costi_spedizione from anon;

create table if not exists rappresentanti (
  id          uuid primary key default gen_random_uuid(),
  nome        text not null check (length(trim(nome)) between 1 and 80),
  percentuale numeric(5,2) not null default 0 check (percentuale between 0 and 100),
  created_at  timestamptz not null default now()
);
alter table rappresentanti enable row level security;
drop policy if exists "Admin gestisce rappresentanti" on rappresentanti;
create policy "Admin gestisce rappresentanti" on rappresentanti for all to authenticated using (app_is_admin()) with check (app_is_admin());
revoke all on rappresentanti from anon;

alter table clients add column if not exists rappresentante_id uuid references rappresentanti(id) on delete set null;

-- Metodo di pagamento dell'ordine Shopify (paymentGatewayNames, es. "shopify_payments", "paypal")
alter table shopify_orders add column if not exists pagamento text;

insert into costi_vivi (voce, valore) values ('iva', 22) on conflict (voce) do nothing;

create or replace function _tc_cv(p_voce text)
returns numeric stable language sql security definer set search_path = public as $$
  select valore from costi_vivi where voce = p_voce;
$$;
revoke execute on function _tc_cv(text) from public, anon, authenticated;

-- ─────────────────────────────────────────────
-- 3. Conti dell'ordine (parte comune): imballaggio, spedizione, totali
--    "mancano" = voci senza valore, scritte uguali per tutti gli ordini così si contano
-- ─────────────────────────────────────────────

create or replace function _tc_margine_chiudi(p jsonb, p_pezzi numeric, p_spedito boolean, p_netto numeric, p_lordo numeric, p_manca text[])
returns jsonb stable language plpgsql security definer set search_path = public as $$
declare f costi_spedizione%rowtype; v_imb numeric := 0; v_sped numeric := 0; v_costo numeric; v_manca text[] := p_manca;
begin
  if p_pezzi > 0 then
    select * into f from costi_spedizione where fino_a_pezzi >= p_pezzi order by fino_a_pezzi limit 1;
    if not found then select * into f from costi_spedizione order by fino_a_pezzi desc limit 1; end if;
    if f.id is null then v_manca := v_manca || text 'Imballaggio e spedizione: fasce';
    else
      if f.imballaggio is null then v_manca := v_manca || ('Imballaggio: fino a ' || f.fino_a_pezzi || ' pezzi'); else v_imb := f.imballaggio; end if;
      if p_spedito then
        if f.spedizione is null then v_manca := v_manca || ('Spedizione: fino a ' || f.fino_a_pezzi || ' pezzi'); else v_sped := f.spedizione; end if;
      end if;
    end if;
  end if;
  v_costo := coalesce((p->>'prodotti')::numeric, 0) + coalesce((p->>'operatore')::numeric, 0) + coalesce((p->>'dtf')::numeric, 0)
           + coalesce((p->>'lavorazioni')::numeric, 0) + coalesce((p->>'commissioni')::numeric, 0) + v_imb + v_sped;
  return p || jsonb_build_object('pezzi', p_pezzi, 'spedito', p_spedito, 'imballaggio', round(v_imb, 2), 'spedizione', round(v_sped, 2),
    'costo', round(v_costo, 2), 'ricavo_lordo', round(p_lordo, 2), 'iva', round(p_lordo - p_netto, 2), 'ricavo', round(p_netto, 2),
    'margine', round(p_netto - v_costo, 2),
    'margine_pct', case when p_netto > 0 then round((p_netto - v_costo) / p_netto * 100, 1) end,
    'mancano', to_jsonb(array(select distinct x from unnest(v_manca) x order by 1)));
end;
$$;
revoke execute on function _tc_margine_chiudi(jsonb, numeric, boolean, numeric, numeric, text[]) from public, anon, authenticated;

-- ─────────────────────────────────────────────
-- 4. Ordine del gestionale
-- ─────────────────────────────────────────────

create or replace function _tc_margine_ordine(p_ordine text)
returns jsonb stable security definer set search_path = public language plpgsql as $$
declare
  o orders%rowtype;
  v_ora numeric := coalesce((select (value->>'valore')::numeric from app_settings where key = 'costo_ora'), 11.31);
  v_iva numeric := coalesce(_tc_cv('iva'), 22);
  v_dtf_m numeric := _tc_dtf_costo_m();
  v_rows jsonb; v_neutro boolean; v_interna boolean; v_solo_est boolean; v_usa_dtf boolean;
  v_manca text[] := '{}'; r record; l record;
  v_pezzi numeric := 0; v_prod numeric := 0; v_sec numeric := 0; v_metri numeric := 0; v_metri_stima numeric := 0;
  v_senza_misura int := 0; v_dtf numeric := 0; v_lav numeric := 0; v_comm numeric := 0; v_netto numeric; v_rapp record;
  v_stampa boolean;
begin
  select * into o from orders where id = p_ordine;
  if not found then return null; end if;
  v_rows    := coalesce(nullif(o.order_module->'rows', 'null'::jsonb), '[]'::jsonb);
  v_neutro  := coalesce(o.order_module->>'neutro', '') not in ('', 'false');
  v_interna := coalesce(o.order_module->>'interna', '') = 'true';
  v_solo_est := o.lavorazione_esterna and not v_interna;
  v_usa_dtf := coalesce(o.order_module->'lavInterne', '[]'::jsonb) ? 'li-dtf'
            or exists (select 1 from jsonb_array_elements(v_rows) x where x->>'interna' = 'li-dtf');

  for r in
    select _tc_num(x->>'qnt') q, x, p.id pid, p.costo,
           coalesce(pc.id, m.id) tip, coalesce(pc.nome, m.nome) tip_nome,
           case when pc.id is not null then pc.secondi_pezzo else m.secondi end secondi,
           case when pc.id is not null then pc.dtf_cm else m.dtf_cm end dtf_cm,
           case when pc.id is not null then pc.costo_pezzo else m.costo_pezzo end costo_pezzo
      from jsonb_array_elements(v_rows) x
      left join products p on p.id::text = x->>'productId'
      left join product_categories pc on pc.id = p.categoria_id
      left join lateral _tc_categoria_tempo(coalesce(nullif(x->>'descrizione', ''), p.descrizione)) m on pc.id is null
     where coalesce(x->>'preventivo', '') not in ('true') and coalesce(_tc_num(x->>'qnt'), 0) > 0
  loop
    v_pezzi := v_pezzi + r.q;
    -- Prodotti
    if r.pid is not null and coalesce(r.costo, 0) > 0 then v_prod := v_prod + r.q * r.costo;
    elsif r.pid is not null then v_manca := v_manca || text 'Prodotti: costo in anagrafica';
    elsif r.costo_pezzo is not null then v_prod := v_prod + r.q * r.costo_pezzo;
    elsif r.tip is not null then v_manca := v_manca || ('Costo a pezzo: ' || r.tip_nome);
    else v_manca := v_manca || text 'Prodotti: righe senza prodotto';
    end if;
    -- Stampa interna: tutto tranne il neutro e le righe che vanno solo fuori
    v_stampa := not v_neutro and coalesce(r.x->>'neutro', '') not in ('true')
                and not (coalesce(r.x->>'interna', '') = '' and (coalesce(r.x->>'esterna', '') <> '' or v_solo_est));
    if v_stampa then
      if r.tip is null then v_manca := v_manca || text 'Tempo: righe senza tipologia';
      elsif r.secondi is null then v_manca := v_manca || ('Tempo a pezzo: ' || r.tip_nome);
      else v_sec := v_sec + r.q * r.secondi;
      end if;
      if v_usa_dtf and coalesce(r.x->>'interna', '') in ('', 'li-dtf') and r.tip is not null then
        if r.dtf_cm is not null then v_metri_stima := v_metri_stima + r.q * r.dtf_cm / 100;
        else v_manca := v_manca || ('DTF a pezzo: ' || r.tip_nome); end if;
      end if;
    end if;
  end loop;

  -- DTF: i metri misurati dei file; senza misure, la stima dai cm a pezzo
  select coalesce(sum(_tc_num(x->>'metri')), 0), count(*) filter (where coalesce(_tc_num(x->>'metri'), 0) = 0)
    into v_metri, v_senza_misura
    from jsonb_array_elements(coalesce(nullif(o.dtf_items, 'null'::jsonb), '[]'::jsonb)) x;
  if v_metri > 0 then
    v_manca := array(select x from unnest(v_manca) x where x not like 'DTF a pezzo:%');
    if v_senza_misura > 0 then v_manca := v_manca || text 'DTF: file senza misura'; end if;
  else
    v_metri := case when v_usa_dtf then v_metri_stima else 0 end;
    if not v_usa_dtf then v_manca := array(select x from unnest(v_manca) x where x not like 'DTF a pezzo:%'); end if;
  end if;
  if v_metri > 0 then
    if coalesce(v_dtf_m, 0) = 0 then v_manca := v_manca || text 'DTF: costo al metro'; else v_dtf := v_metri * v_dtf_m; end if;
  end if;

  -- Lavorazioni esterne: pezzi delle righe con quella lavorazione, o tutti se è dell'intero ordine
  for l in
    select x->>'id' id, x->>'nome' nome,
           greatest(
             (select coalesce(sum(_tc_num(y->>'qnt')), 0) from jsonb_array_elements(v_rows) y where y->>'esterna' = x->>'id'),
             case when o.lavorazione_esterna and coalesce(o.order_module->'lavEsterne', '[]'::jsonb) ? (x->>'id') then v_pezzi else 0 end) pezzi,
           (select c.valore from costi_vivi c where c.voce = 'lav:' || (x->>'id')) valore
      from jsonb_array_elements(coalesce((select value from app_settings where key = 'lavorazioni_esterne'), '[]'::jsonb)) x
  loop
    continue when l.pezzi <= 0;
    if l.valore is null then v_manca := v_manca || ('Lavorazione ' || l.nome || ': costo a pezzo');
    else v_lav := v_lav + l.pezzi * l.valore; end if;
  end loop;

  -- Ricavo: importo dell'ordine (IVA esclusa), altrimenti la somma delle righe
  v_netto := case when coalesce(o.importo, 0) > 0 then o.importo else
    (select coalesce(sum(_tc_num(x->>'qnt') * _tc_num(x->>'prezzo')), 0) from jsonb_array_elements(v_rows) x
      where coalesce(x->>'preventivo', '') not in ('true')) end;
  if coalesce(v_netto, 0) = 0 then v_manca := v_manca || text 'Ricavo: importo dell''ordine'; v_netto := 0; end if;

  -- Rappresentante del cliente: % sul netto
  select rp.nome, rp.percentuale into v_rapp from clients c join rappresentanti rp on rp.id = c.rappresentante_id where c.id = o.client_id;
  if v_rapp.nome is not null then v_comm := v_netto * v_rapp.percentuale / 100; end if;

  return _tc_margine_chiudi(jsonb_build_object(
      'prodotti', round(v_prod, 2), 'minuti', round(v_sec / 60.0, 1), 'operatore', round(v_sec / 3600.0 * v_ora, 2),
      'metri_dtf', round(v_metri, 2), 'dtf', round(v_dtf, 2), 'lavorazioni', round(v_lav, 2),
      'commissioni', round(v_comm, 2), 'commissione_di', case when v_rapp.nome is not null then v_rapp.nome || ' ' || v_rapp.percentuale || '%' end),
    v_pezzi, coalesce(o.stages->'tracking'->>'numero', '') <> '', v_netto, v_netto * (1 + v_iva / 100), v_manca);
end;
$$;
revoke execute on function _tc_margine_ordine(text) from public, anon, authenticated;

-- ─────────────────────────────────────────────
-- 5. Ordine Shopify
-- ─────────────────────────────────────────────

create or replace function _tc_margine_shopify(p_id uuid)
returns jsonb stable security definer set search_path = public language plpgsql as $$
declare
  s shopify_orders%rowtype;
  v_ora numeric := coalesce((select (value->>'valore')::numeric from app_settings where key = 'costo_ora'), 11.31);
  v_iva numeric := coalesce(_tc_cv('iva'), 22);
  v_dtf_m numeric := _tc_dtf_costo_m();
  v_manca text[] := '{}'; r record;
  v_pezzi numeric := 0; v_prod numeric := 0; v_sec numeric := 0; v_metri numeric := 0; v_dtf numeric := 0;
  v_lordo numeric; v_comm numeric := 0; v_pag text; v_metodo text; v_pct numeric; v_fisso numeric;
begin
  select * into s from shopify_orders where id = p_id;
  if not found then return null; end if;

  for r in
    select greatest(1, coalesce(_tc_num(x->>'qnt'), 1)) q, m.*
      from jsonb_array_elements(coalesce(nullif(s.righe, 'null'::jsonb), '[]'::jsonb)) x
      left join lateral _tc_categoria_tempo(x->>'titolo') m on true
  loop
    v_pezzi := v_pezzi + r.q;
    if r.id is null then v_manca := v_manca || text 'Shopify: prodotti senza tipologia'; continue; end if;
    if r.costo_pezzo is null then v_manca := v_manca || ('Costo a pezzo: ' || r.nome); else v_prod := v_prod + r.q * r.costo_pezzo; end if;
    if r.secondi is null then v_manca := v_manca || ('Tempo a pezzo: ' || r.nome); else v_sec := v_sec + r.q * r.secondi; end if;
    if r.dtf_cm is not null then v_metri := v_metri + r.q * r.dtf_cm / 100; end if;
  end loop;
  if v_metri > 0 then
    if coalesce(v_dtf_m, 0) = 0 then v_manca := v_manca || text 'DTF: costo al metro'; else v_dtf := v_metri * v_dtf_m; end if;
  end if;

  -- Ricavo: movimenti di vendita (rimborsi compresi), altrimenti il totale. IVA compresa
  v_lordo := case when s.annullato_at is not null then 0
                  when jsonb_typeof(s.vendite) = 'array' then (select coalesce(sum(_tc_num(v->>'importo')), 0) from jsonb_array_elements(s.vendite) v)
                  else coalesce(s.totale, 0) end;

  -- Commissioni del metodo di pagamento: % + fisso sul lordo
  v_pag := lower(coalesce(s.pagamento, ''));
  v_metodo := case when s.pagamento is null then null when v_pag like '%paypal%' then 'paypal'
                   when v_pag like '%shopify%payments%' or v_pag like '%shopify_payments%' then 'shopify' end;
  if s.pagamento is null and v_lordo > 0 then v_manca := v_manca || text 'Commissioni: metodo di pagamento non ancora letto';
  elsif v_metodo is not null and v_lordo > 0 then
    v_pct := _tc_cv('comm:' || v_metodo || '_pct'); v_fisso := _tc_cv('comm:' || v_metodo || '_eur');
    if v_pct is null and v_fisso is null then v_manca := v_manca || ('Commissioni: ' || case v_metodo when 'paypal' then 'PayPal' else 'Shopify Payments' end);
    else v_comm := v_lordo * coalesce(v_pct, 0) / 100 + coalesce(v_fisso, 0); end if;
  end if;

  return _tc_margine_chiudi(jsonb_build_object(
      'prodotti', round(v_prod, 2), 'minuti', round(v_sec / 60.0, 1), 'operatore', round(v_sec / 3600.0 * v_ora, 2),
      'metri_dtf', round(v_metri, 2), 'dtf', round(v_dtf, 2), 'lavorazioni', 0,
      'commissioni', round(v_comm, 2), 'commissione_di', case v_metodo when 'paypal' then 'PayPal' when 'shopify' then 'Shopify Payments' end,
      'pagamento', s.pagamento),
    v_pezzi, not s.ritiro, v_lordo / (1 + v_iva / 100), v_lordo, v_manca);
end;
$$;
revoke execute on function _tc_margine_shopify(uuid) from public, anon, authenticated;

-- ─────────────────────────────────────────────
-- 6. Per la pagina: margine di un ordine e degli ordini di un periodo (solo admin).
--    Dei siti solo i totali per negozio; l'elenco degli ordini è quello del gestionale
-- ─────────────────────────────────────────────

create or replace function tc_margine_ordine(p_ordine text)
returns jsonb security definer set search_path = public language plpgsql stable as $$
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  return jsonb_build_object('success', true, 'margine', _tc_margine_ordine(p_ordine));
end;
$$;
revoke execute on function tc_margine_ordine(text) from public, anon;
grant execute on function tc_margine_ordine(text) to authenticated;

create or replace function tc_margini(p_dal date, p_al date)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare v_da timestamptz := p_dal::timestamp at time zone 'Europe/Rome';
        v_a  timestamptz := (p_al + 1)::timestamp at time zone 'Europe/Rome';
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  if p_al - p_dal > 92 then return jsonb_build_object('success', false, 'error', 'Al massimo tre mesi'); end if;
  return (
    with tutti as (
      select o.id, coalesce(nullif(o.nome, ''), o.id) nome, 'Gestionale' origine, o.data_ordine giorno, _tc_margine_ordine(o.id) m
        from orders o
       where o.deleted_at is null and coalesce(o.order_module->>'bozza', '') in ('', 'false')
         and o.data_ordine between p_dal and p_al
      union all
      select s.id::text, '#' || s.numero || coalesce(' · ' || s.cliente, ''), coalesce(st.nome, 'Shopify'),
             (s.creato_at at time zone 'Europe/Rome')::date, _tc_margine_shopify(s.id)
        from shopify_orders s left join shopify_stores st on st.id = s.store_id
       where s.annullato_at is null and s.creato_at >= v_da and s.creato_at < v_a
    ),
    somme as (
      select origine, count(*) ordini, sum((m->>'ricavo')::numeric) ricavo, sum((m->>'costo')::numeric) costo,
             count(*) filter (where jsonb_array_length(m->'mancano') > 0) incompleti
        from tutti group by rollup (origine)
    )
    select jsonb_build_object('success', true,
      'origini', coalesce((select jsonb_agg(jsonb_build_object('origine', coalesce(origine, 'Totale'), 'ordini', ordini, 'incompleti', incompleti,
                   'ricavo', round(ricavo, 2), 'costo', round(costo, 2), 'margine', round(ricavo - costo, 2),
                   'margine_pct', case when ricavo > 0 then round((ricavo - costo) / ricavo * 100, 1) end)
                 order by origine is null, ricavo desc) from somme), '[]'::jsonb),
      'mancano', coalesce((select jsonb_agg(jsonb_build_object('voce', voce, 'ordini', n) order by n desc)
                 from (select x voce, count(*) n from tutti, jsonb_array_elements_text(m->'mancano') x group by 1) q), '[]'::jsonb),
      'ordini', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nome', nome, 'origine', origine, 'giorno', giorno) || m order by giorno desc, nome)
                 from (select * from tutti where origine = 'Gestionale' order by giorno desc, nome limit 400) x), '[]'::jsonb),
      'totale_ordini', (select count(*) from tutti))
  );
end;
$$;
revoke execute on function tc_margini(date, date) from public, anon;
grant execute on function tc_margini(date, date) to authenticated;

-- ─────────────────────────────────────────────
-- 7. Pannello Costi vivi: tutte le voci
-- ─────────────────────────────────────────────

create or replace function tc_costi_vivi()
returns jsonb security definer set search_path = public language plpgsql stable as $$
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  return jsonb_build_object('success', true,
    'costo_ora', (select value from app_settings where key = 'costo_ora'),
    'dtf_costo_m', round(_tc_dtf_costo_m(), 4),
    'valori', coalesce((select jsonb_object_agg(voce, valore) from costi_vivi where voce not like 'lav:%'), '{}'::jsonb),
    'tipologie', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.nome, 'inizia_con', c.inizia_con, 'secondi_pezzo', c.secondi_pezzo,
               'costo_pezzo', c.costo_pezzo, 'dtf_cm', c.dtf_cm,
               'prodotti', (select count(*) from products p where p.categoria_id = c.id and coalesce(p.attivo, true)))
             order by c.nome) from product_categories c), '[]'::jsonb),
    'shopify_senza_tipologia', coalesce((
      select jsonb_agg(x order by x.pezzi desc) from (
        select r->>'titolo' titolo, sum(greatest(1, coalesce(_tc_num(r->>'qnt'), 1))) pezzi
          from shopify_orders s, jsonb_array_elements(s.righe) r
         where s.creato_at > now() - interval '60 days' and s.annullato_at is null
           and _tc_categoria_tempo(r->>'titolo') is null
         group by 1 order by 2 desc limit 40) x), '[]'::jsonb),
    'fasce', coalesce((select jsonb_agg(to_jsonb(f) order by f.fino_a_pezzi) from costi_spedizione f), '[]'::jsonb),
    'rappresentanti', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'nome', r.nome, 'percentuale', r.percentuale,
               'clienti', (select count(*) from clients c where c.rappresentante_id = r.id)) order by r.nome)
        from rappresentanti r), '[]'::jsonb),
    'lavorazioni', coalesce((
      select jsonb_agg(jsonb_build_object('voce', 'lav:' || (x->>'id'), 'id', x->>'id', 'nome', x->>'nome',
               'valore', (select c.valore from costi_vivi c where c.voce = 'lav:' || (x->>'id')),
               'ordini', (select count(*) from orders o where o.deleted_at is null and o.created_at > now() - interval '90 days'
                            and (exists (select 1 from jsonb_array_elements(coalesce(o.order_module->'rows', '[]')) r where r->>'esterna' = x->>'id')
                              or coalesce(o.order_module->'lavEsterne', '[]') ? (x->>'id'))))
               order by x->>'nome')
        from jsonb_array_elements(coalesce((select value from app_settings where key = 'lavorazioni_esterne'), '[]'::jsonb)) x), '[]'::jsonb),
    'prodotti_senza_costo', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'nome', coalesce(nullif(p.descrizione, ''), p.codice), 'codice', p.codice)
                       order by coalesce(nullif(p.descrizione, ''), p.codice))
        from products p where coalesce(p.attivo, true) and coalesce(p.costo, 0) = 0), '[]'::jsonb));
end;
$$;
revoke execute on function tc_costi_vivi() from public, anon;
grant execute on function tc_costi_vivi() to authenticated;

-- ─────────────────────────────────────────────
-- 8. Consuntivo: solo le persone (il costo degli ordini ora è il margine, in Costi vivi)
-- ─────────────────────────────────────────────

create or replace function tc_consuntivo(p_dal date, p_al date)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare v_def numeric := coalesce((select (value->>'valore')::numeric from app_settings where key = 'costo_ora'), 11.31);
        v_da timestamptz := p_dal::timestamp at time zone 'Europe/Rome';
        v_a  timestamptz := (p_al + 1)::timestamp at time zone 'Europe/Rome';
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  return (
    with fatti as (
      select k.id, k.assegnato_a chi, coalesce(k.minuti_stimati, 0) minuti, v_def costo_ora
        from tasks k
       where k.stato = 'completato' and k.assegnato_a is not null and k.assegnato_a <> 'claude'
         and k.fonte not in ('claude_code', 'github')
         and k.completato_at >= v_da and k.completato_at < v_a
    ),
    persone as (
      select chi, count(*) task, round(sum(minuti)) minuti, round(sum(minuti / 60.0 * costo_ora), 2) costo
        from fatti group by chi
    )
    select jsonb_build_object('success', true, 'costo_ora', v_def,
      'persone', coalesce((select jsonb_agg(to_jsonb(p) order by p.costo desc) from persone p), '[]'::jsonb),
      'ordini', '[]'::jsonb,
      'sviluppo', (select jsonb_build_object('task', count(*)) from tasks
                    where stato = 'completato' and fonte in ('claude_code', 'github') and completato_at >= v_da and completato_at < v_a),
      'totale',  (select jsonb_build_object('task', count(*), 'minuti', round(coalesce(sum(minuti), 0)), 'costo', round(coalesce(sum(minuti / 60.0 * costo_ora), 0), 2)) from fatti))
  );
end;
$$;
revoke execute on function tc_consuntivo(date, date) from public, anon;
grant execute on function tc_consuntivo(date, date) to authenticated;

-- Le vecchie funzioni del costo degli ordini non servono più
drop function if exists _tc_ordine_costo(text);
drop function if exists _tc_shopify_costo(uuid);
