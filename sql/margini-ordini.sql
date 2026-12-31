-- ════════════════════════════════════════════════════════
-- T&C Factory — Margine degli ordini (2026-12-08)
--
-- Centro di controllo → Costi vivi. Per ogni ordine (gestionale e Shopify):
--   ricavo (IVA tolta) − costi = margine. I costi:
--   • Prodotti: costo del prodotto in anagrafica (le righe Shopify non sono collegate: da impostare)
--   • Operatore: pezzi × secondi a pezzo della tipologia × manodopera (€/h)
--   • Materiale DTF: metri misurati dei file × €/m
--   • Lavorazioni esterne: costo scritto sul modulo d'ordine (order_module.costoEsterne)
--   • (2026-12-29) Ordini del gestionale: imballaggio solo per gli ordini Salvatore imbustati (busta + secondi a capo),
--     spedizione a parte (costo GLS, non ancora collegato), errori (DTF ristampato e capi rovinati scritti sul modulo),
--     provvigione del rappresentante anche per tipologia dell'ordine (percentuali e costi SOLO nel database: si scrivono in Costi vivi)
--   • Imballaggio e spedizione: fascia per numero di pezzi (spedizione solo se parte col corriere)
--   • Commissioni: Shopify Payments e PayPal (% + fisso sul lordo), rappresentante del cliente (% sul netto)
--   • IVA: aliquota unica; gestionale = importo IVA esclusa, Shopify = totale IVA compresa
--
-- Tipologie = categorie dei prodotti (product_categories): SOLO i secondi di lavorazione a pezzo.
-- La tipologia di una riga Shopify si legge dal nome del prodotto (es. «Calzino - Faccia» → CALZINI),
-- anche nella stima dei lotti di lavorazione (prima c'era tempi_categorie).
--
-- Richiede costi-vivi.sql, tempi-lavorazione.sql e (per il costo dei prodotti dei siti) analytics-margini-contatti.sql, parte 1.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

-- ─────────────────────────────────────────────
-- 1. Tipologie: secondi di lavorazione a pezzo
-- ─────────────────────────────────────────────

alter table product_categories add column if not exists secondi_pezzo int check (secondi_pezzo is null or secondi_pezzo between 0 and 36000);
-- (2026-12-08) la tipologia ha solo il tempo: niente costo a pezzo, DTF a pezzo né parole del titolo
drop function if exists _tc_categoria_tempo(text);
alter table product_categories drop column if exists costo_pezzo;
alter table product_categories drop column if exists dtf_cm;
alter table product_categories drop column if exists inizia_con;
do $$ begin
  if exists (select 1 from pg_attribute a join pg_type t on t.typrelid = a.attrelid where t.typname = 'tc_tipologia' and a.attname = 'dtf_cm') then
    drop type tc_tipologia;
  end if;
  if not exists (select 1 from pg_type where typname = 'tc_tipologia') then
    create type tc_tipologia as (id uuid, nome text, secondi int, stampe int);
  end if;
end $$;

-- Radice di una parola: senza le vocali finali, così singolare e plurale coincidono (calzino/calze → calz…, felpa/felpe → felp)
-- …e senza la «h» dei plurali in -che/-ghe (giacca/giacche → giacc, targa/targhe → targ)
create or replace function _tc_radice(w text) returns text immutable language sql as $$
  select case when length(w) > 4 then regexp_replace(regexp_replace(w, '[aeiouàèéìòù]+$', ''), '([cg])h$', '\1') else w end;
$$;
-- Senza trattini dentro le parole: «t-shirt» e «tshirt» sono la stessa parola
create or replace function _tc_parole(t text) returns text[] immutable language sql as $$
  select coalesce(array_agg(_tc_radice(x)), '{}') from unnest(regexp_split_to_array(lower(replace(coalesce(t, ''), '-', '')), '[^a-z0-9àèéìòù]+')) x
   where x <> '';
$$;

-- Parole del nome della tipologia, calcolate una volta sola
alter table product_categories add column if not exists parole text[] generated always as (_tc_parole(nome)) stored;
-- Parole delle tipologie ricalcolate se la regola delle parole è cambiata
update product_categories set nome = nome where parole is distinct from _tc_parole(nome);

-- Altri nomi di una tipologia (es. CANOTTA e POLO → T-SHIRT): valgono come il nome della tipologia
create table if not exists tipologie_sinonimi (
  nome         text primary key,
  categoria_id uuid not null references product_categories(id) on delete cascade,
  parole       text[] generated always as (_tc_parole(nome)) stored
);
alter table tipologie_sinonimi enable row level security;
drop policy if exists "Admin gestisce sinonimi tipologie" on tipologie_sinonimi;
create policy "Admin gestisce sinonimi tipologie" on tipologie_sinonimi for all to authenticated using (app_is_admin()) with check (app_is_admin());
revoke all on tipologie_sinonimi from anon;
update tipologie_sinonimi set nome = nome where parole is distinct from _tc_parole(nome);

-- Tipologia di un titolo: la prima parola del titolo è la prima del nome della tipologia (o di un suo sinonimo);
-- vince quella con tutte le parole nel titolo e, a pari merito, quella più precisa
-- (es. «T-shirt Donna - …» → T-SHIRT DONNA, «T-shirt - …» → T-SHIRT)
create function _tc_categoria_tempo(p_titolo text)
returns tc_tipologia stable language plpgsql security definer set search_path = public as $$
declare
  -- «Flash Sale - Calzini Spritz» si riconosce da quello che viene dopo il prefisso
  tw text[] := _tc_parole(regexp_replace(p_titolo, '^\s*flash\s*sale\s*[-–—:]\s*', '', 'i')); c record; w text; x text; tr int; le int; pieno boolean; preso boolean;
  b_id uuid; b_nome text; b_sec int; b_pieno boolean := false; b_le int := -1; b_n int := 0;
begin
  if cardinality(tw) = 0 then return null; end if;
  for c in select id, nome, secondi_pezzo, parole from product_categories where cardinality(parole) > 0
           union all
           select pc.id, pc.nome, pc.secondi_pezzo, s.parole from tipologie_sinonimi s join product_categories pc on pc.id = s.categoria_id
            where cardinality(s.parole) > 0
           order by 2 loop
    continue when not (tw[1] = c.parole[1] or (length(c.parole[1]) >= 4 and left(tw[1], length(c.parole[1])) = c.parole[1]));
    tr := 0; le := 0;
    foreach w in array c.parole loop
      preso := false;
      foreach x in array tw loop
        if x = w or (length(w) >= 4 and left(x, length(w)) = w) then preso := true; exit; end if;
      end loop;
      if preso then tr := tr + 1; le := le + length(w); end if;
    end loop;
    pieno := tr = cardinality(c.parole);
    if b_id is null or (pieno and not b_pieno)
       or (pieno = b_pieno and (le > b_le or (le = b_le and cardinality(c.parole) < b_n))) then
      b_id := c.id; b_nome := c.nome; b_sec := c.secondi_pezzo; b_pieno := pieno; b_le := le; b_n := cardinality(c.parole);
    end if;
  end loop;
  if b_id is null then return null; end if;
  return row(b_id, b_nome, b_sec, 1)::tc_tipologia;
end;
$$;

-- ─────────────────────────────────────────────
-- 1b. Prodotti dei siti: tipologia scelta a mano, tipo di prodotto Shopify, nome
-- ─────────────────────────────────────────────

-- Tipo di prodotto di Shopify nelle righe (riga.tipo): letto dalla sincronizzazione; tipi_letti = righe già con il tipo
alter table shopify_orders add column if not exists tipi_letti boolean not null default false;

-- Tipologia scelta a mano per un prodotto dei siti (per titolo); categoria_id null = nessuna tipologia
create table if not exists tipologie_titoli (
  titolo       text primary key,
  categoria_id uuid references product_categories(id) on delete cascade,
  updated_at   timestamptz not null default now(),
  updated_by   text
);
alter table tipologie_titoli enable row level security;
drop policy if exists "Admin gestisce tipologie titoli" on tipologie_titoli;
create policy "Admin gestisce tipologie titoli" on tipologie_titoli for all to authenticated using (app_is_admin()) with check (app_is_admin());
revoke all on tipologie_titoli from anon;

-- Tipologia di una riga Shopify: scelta a mano, poi il tipo di prodotto Shopify, poi il nome del prodotto
create or replace function _tc_categoria_riga(r jsonb)
returns tc_tipologia stable language plpgsql security definer set search_path = public as $$
declare v_cat uuid; v_man boolean := false; t tc_tipologia;
begin
  select categoria_id, true into v_cat, v_man from tipologie_titoli where titolo = r->>'titolo';
  if v_man then
    if v_cat is null then return null; end if;
    select id, nome, secondi_pezzo, 1 into t from product_categories where id = v_cat;
    return t;
  end if;
  if coalesce(r->>'tipo', '') <> '' then
    t := _tc_categoria_tempo(r->>'tipo');
    if t.id is not null then return t; end if;
  end if;
  return _tc_categoria_tempo(r->>'titolo');
end;
$$;

-- Come è stata trovata: manuale, tipo (Shopify), nome
create or replace function _tc_categoria_come(r jsonb)
returns text stable language sql security definer set search_path = public as $$
  select case when exists (select 1 from tipologie_titoli where titolo = r->>'titolo') then 'manuale'
              when coalesce(r->>'tipo', '') <> '' and (_tc_categoria_tempo(r->>'tipo')).id is not null then 'tipo'
              when (_tc_categoria_tempo(r->>'titolo')).id is not null then 'nome' end;
$$;

-- Patch da personalizzare (taglio e stampa): tipologia a parte. Tutte le altre patch dei siti sono già pronte, nessuna lavorazione
insert into product_categories (nome) select 'PATCH PERSONALIZZATE'
 where not exists (select 1 from product_categories where nome = 'PATCH PERSONALIZZATE');
insert into tipologie_sinonimi (nome, categoria_id)
select v.nome, c.id from (values ('PATCH PICCOLA'), ('PATCH MEDIA'), ('PATCH GRANDE')) v(nome), product_categories c
 where c.nome = 'PATCH PERSONALIZZATE' on conflict (nome) do nothing;

-- Le stime dei lotti e la prova dei tempi usano la tipologia della riga (non solo il titolo)
do $$
declare f record;
begin
  for f in select p.oid from pg_proc p
            where p.proname in ('tc_tempi_test', '_tc_secondi_righe', '_tc_lotto_ricalcola')
              and p.prosrc like '%_tc_categoria_tempo(r->>''titolo'')%' loop
    execute replace(pg_get_functiondef(f.oid), '_tc_categoria_tempo(r->>''titolo'')', '_tc_categoria_riga(r)');
  end loop;
end $$;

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

-- Rappresentante di tutti gli ordini di una tipologia (tag), senza collegarlo a ogni cliente
alter table rappresentanti add column if not exists tag text;
create unique index if not exists rappresentanti_tag on rappresentanti (tag) where tag is not null;

alter table clients add column if not exists rappresentante_id uuid references rappresentanti(id) on delete set null;

-- Metodo di pagamento dell'ordine Shopify (paymentGatewayNames, es. "shopify_payments", "paypal")
alter table shopify_orders add column if not exists pagamento text;

insert into costi_vivi (voce, valore) values ('iva', 22) on conflict (voce) do nothing;
-- Imbustare un capo (ordini Salvatore): busta = voce 'imb:busta' di Costi vivi; tempo = secondi della tipologia IMBUSTAMENTO
-- (2026-12-08) le lavorazioni esterne non hanno più un costo a pezzo: si scrive sull'ordine
delete from costi_vivi where voce like 'lav:%';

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
      if f.imballaggio is null then v_manca := v_manca || case when f.fino_a_pezzi >= 100000 then 'Imballaggio dei siti: costo' else 'Imballaggio: fino a ' || f.fino_a_pezzi || ' pezzi' end; else v_imb := f.imballaggio; end if;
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
  v_rows jsonb; v_neutro boolean; v_interna boolean; v_solo_est boolean;
  v_manca text[] := '{}'; r record; l record;
  v_pezzi numeric := 0; v_prod numeric := 0; v_sec numeric := 0; v_metri numeric := 0;
  v_senza_misura int := 0; v_dtf numeric := 0; v_lav numeric := 0; v_comm numeric := 0; v_netto numeric; v_rapp record;
  v_stampa boolean; v_servizio boolean;
  v_pezzi_costo numeric := 0; v_imb numeric := 0; v_err_m numeric; v_err_capi numeric; v_err numeric := 0;
  v_spedito boolean; v_costo numeric;
  v_imb_sec numeric := (select secondi_pezzo from product_categories where upper(trim(nome)) = 'IMBUSTAMENTO' limit 1);
begin
  select * into o from orders where id = p_ordine;
  if not found then return null; end if;
  v_rows    := coalesce(nullif(o.order_module->'rows', 'null'::jsonb), '[]'::jsonb);
  v_neutro  := coalesce(o.order_module->>'neutro', '') not in ('', 'false');
  v_interna := coalesce(o.order_module->>'interna', '') = 'true';
  v_solo_est := o.lavorazione_esterna and not v_interna;

  for r in
    -- Riga senza prodotto collegato: vale il prodotto dell'anagrafica con lo stesso codice, se è uno solo
    select _tc_num(x->>'qnt') q, x, p.id pid, p.costo,
           coalesce(pc.id, m.id) tip, coalesce(pc.nome, m.nome) tip_nome,
           case when pc.id is not null then pc.secondi_pezzo else m.secondi end secondi
      from jsonb_array_elements(v_rows) x
      left join lateral (
        select y.* from products y where y.id::text = x->>'productId'
        union all
        select y.* from products y
         where trim(coalesce(x->>'codice', '')) <> '' and upper(trim(y.codice)) = upper(trim(x->>'codice'))
           and not exists (select 1 from products z where z.id::text = x->>'productId')
           and (select count(*) from products z where upper(trim(z.codice)) = upper(trim(x->>'codice'))) = 1
        limit 1) p on true
      left join product_categories pc on pc.id = p.categoria_id
      left join lateral _tc_categoria_tempo(coalesce(nullif(x->>'descrizione', ''), p.descrizione)) m on pc.id is null
     where coalesce(x->>'preventivo', '') not in ('true') and coalesce(_tc_num(x->>'qnt'), 0) > 0
  loop
    -- Righe di servizio (ricami, spedizione, impianti…): fanno ricavo ma non sono capi
    v_servizio := r.pid is null and trim(coalesce(r.x->>'codice', '')) = ''
                  and coalesce(r.x->>'descrizione', '') ~* '^\s*(ricam|spedizion|trasport|impiant|grafic|cliché|cliche|sconto)';
    continue when v_servizio;
    v_pezzi := v_pezzi + r.q;
    -- Prodotti
    if r.pid is not null and coalesce(r.costo, 0) > 0 then v_prod := v_prod + r.q * r.costo; v_pezzi_costo := v_pezzi_costo + r.q;
    elsif r.pid is not null then v_manca := v_manca || text 'Prodotti: costo in anagrafica';
    else v_manca := v_manca || text 'Prodotti: righe senza prodotto';
    end if;
    -- Stampa interna: tutto tranne il neutro e le righe che vanno solo fuori
    v_stampa := not v_neutro and coalesce(r.x->>'neutro', '') not in ('true')
                and not (coalesce(r.x->>'interna', '') = '' and (coalesce(r.x->>'esterna', '') <> '' or v_solo_est));
    -- Prodotto dell'anagrafica senza tipologia (es. le scarpe): neutro, nessuna lavorazione
    if v_stampa and not (r.pid is not null and r.tip is null) then
      if r.tip is null then v_manca := v_manca || text 'Tempo: righe senza tipologia';
      elsif r.secondi is null then v_manca := v_manca || ('Tempo a pezzo: ' || r.tip_nome);
      else v_sec := v_sec + r.q * r.secondi;
      end if;
    end if;
  end loop;

  -- DTF: i metri misurati dei file
  select coalesce(sum(_tc_num(x->>'metri')), 0), count(*) filter (where coalesce(_tc_num(x->>'metri'), 0) = 0)
    into v_metri, v_senza_misura
    from jsonb_array_elements(coalesce(nullif(o.dtf_items, 'null'::jsonb), '[]'::jsonb)) x;
  if v_senza_misura > 0 then v_manca := v_manca || text 'DTF: file senza misura'; end if;
  if v_metri > 0 then
    if coalesce(v_dtf_m, 0) = 0 then v_manca := v_manca || text 'DTF: costo al metro'; else v_dtf := v_metri * v_dtf_m; end if;
  end if;

  -- Lavorazioni esterne: costo scritto sul modulo d'ordine (order_module.costoEsterne), diverso ogni volta
  if not v_neutro and (o.lavorazione_esterna
      or exists (select 1 from jsonb_array_elements(v_rows) y where coalesce(y->>'esterna', '') <> '')) then
    if coalesce(o.order_module->>'costoEsterne', '') = '' then v_manca := v_manca || text 'Lavorazione esterna: costo sul modulo d''ordine';
    else v_lav := _tc_num(o.order_module->>'costoEsterne'); end if;
  end if;

  -- Ricavo: importo dell'ordine (IVA esclusa), altrimenti la somma delle righe
  v_netto := case when coalesce(o.importo, 0) > 0 then o.importo else
    (select coalesce(sum(_tc_num(x->>'qnt') * _tc_num(x->>'prezzo')), 0) from jsonb_array_elements(v_rows) x
      where coalesce(x->>'preventivo', '') not in ('true')) end;
  if coalesce(v_netto, 0) = 0 then v_manca := v_manca || text 'Ricavo: importo dell''ordine'; v_netto := 0; end if;

  -- Rappresentante del cliente, altrimenti quello della tipologia dell'ordine: % sul totale senza IVA
  select rp.nome, rp.percentuale into v_rapp from rappresentanti rp
    left join clients c on c.id = o.client_id and c.rappresentante_id = rp.id
   where c.id is not null or rp.tag = any(o.tags)
   order by (c.id is not null) desc limit 1;
  if v_rapp.nome is not null then v_comm := v_netto * v_rapp.percentuale / 100; end if;

  -- Imballaggio: solo gli ordini Salvatore, imbustati salvo spunta tolta sul modulo. Busta + tempo, a capo
  if 'Salvatore' = any(o.tags) and coalesce(o.order_module->>'imbustato', 'true') <> 'false' then
    if v_pezzi = 0 then v_manca := v_manca || text 'Imballaggio: capi dell''ordine';
    elsif _tc_cv('imb:busta') is null or v_imb_sec is null then v_manca := v_manca || text 'Imballaggio: prezzo della busta e tempo della tipologia IMBUSTAMENTO';
    else v_imb := v_pezzi * (_tc_cv('imb:busta') + v_imb_sec / 3600.0 * v_ora); end if;
  end if;

  -- Spedizione: solo se è partito col corriere. Il costo GLS non è ancora collegato
  v_spedito := coalesce(o.stages->'tracking'->>'numero', '') <> '';
  if v_spedito then v_manca := v_manca || text 'Spedizione: costo GLS'; end if;

  -- Errori scritti sul modulo: metri di DTF ristampati, capi rovinati (costo medio del capo + tempo per rifarlo)
  v_err_m    := _tc_num(o.order_module->'errori'->>'dtf_m');
  v_err_capi := _tc_num(o.order_module->'errori'->>'capi');
  if v_err_m > 0 then
    if coalesce(v_dtf_m, 0) = 0 then v_manca := v_manca || text 'DTF: costo al metro'; else v_err := v_err_m * v_dtf_m; end if;
  end if;
  if v_err_capi > 0 then
    if v_pezzi_costo = 0 then v_manca := v_manca || text 'Errori: costo dei capi rovinati';
    else v_err := v_err + v_err_capi * v_prod / v_pezzi_costo; end if;
    if v_pezzi > 0 then v_err := v_err + v_err_capi * v_sec / v_pezzi / 3600.0 * v_ora; end if;
  end if;

  -- Nessun capo sul modulo: il costo della merce non si può sapere
  if v_pezzi = 0 then v_manca := v_manca || text 'Prodotti: nessun capo sul modulo'; end if;

  v_costo := v_prod + v_sec / 3600.0 * v_ora + v_dtf + v_lav + v_imb + v_comm + v_err;
  return jsonb_build_object(
    'prodotti', round(v_prod, 2), 'minuti', round(v_sec / 60.0, 1), 'operatore', round(v_sec / 3600.0 * v_ora, 2),
    'metri_dtf', round(v_metri, 2), 'dtf', round(v_dtf, 2), 'lavorazioni', round(v_lav, 2),
    'imballaggio', round(v_imb, 2), 'spedizione', 0, 'spedito', v_spedito,
    'errori', round(v_err, 2), 'errori_dtf_m', v_err_m, 'errori_capi', v_err_capi,
    'commissioni', round(v_comm, 2),
    'commissione_di', case when v_rapp.nome is not null then v_rapp.nome || ' ' || replace(trim_scale(v_rapp.percentuale)::text, '.', ',') || '%' end,
    'pezzi', v_pezzi, 'costo', round(v_costo, 2),
    'ricavo_lordo', round(v_netto * (1 + v_iva / 100), 2), 'iva', round(v_netto * v_iva / 100, 2), 'ricavo', round(v_netto, 2),
    'margine', round(v_netto - v_costo, 2),
    'margine_pct', case when v_netto > 0 then round((v_netto - v_costo) / v_netto * 100, 1) end,
    'mancano', to_jsonb(array(select distinct x from unnest(v_manca) x order by 1)));
end;
$$;
revoke execute on function _tc_margine_ordine(text) from public, anon, authenticated;

-- ─────────────────────────────────────────────
-- 4b. Stampa DTF dei prodotti dei siti (2026-12-30)
--     file = grafica 28×28 cm (euro nella voce dtf:grafica) · marchio = solo il marchio (euro nella voce dtf:piccola, come il nome)
--     patch = patch da personalizzare (euro nella voce dtf:patch). Vale SOLO per i siti: gli ordini del gestionale restano a metri di DTF
--     I valori sono SOLO nel database (Costi vivi → DTF)
-- ─────────────────────────────────────────────

create table if not exists shopify_stampe_gruppi (
  store_id   text not null references shopify_stores(id) on delete cascade,
  gruppo     text not null check (length(gruppo) between 1 and 200),
  stampa     text not null,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (store_id, gruppo)
);
alter table shopify_stampe_gruppi drop constraint if exists shopify_stampe_gruppi_stampa_check;
alter table shopify_stampe_gruppi add constraint shopify_stampe_gruppi_stampa_check check (stampa in ('file', 'marchio', 'patch', 'nessuna'));
alter table shopify_stampe_gruppi enable row level security;
drop policy if exists "Admin gestisce stampe gruppi" on shopify_stampe_gruppi;
create policy "Admin gestisce stampe gruppi" on shopify_stampe_gruppi for all to authenticated using (app_is_admin()) with check (app_is_admin());
revoke all on shopify_stampe_gruppi from anon;

-- Scelta a mano, altrimenti: capi = grafica; Bienjugado = solo marchio, tranne Fun, personalizzate e quelle con la frase fra virgolette
create or replace function _tc_stampa_sito(p_store text, p_titolo text, p_tip text)
returns text stable language sql security definer set search_path = public as $$
  select coalesce(
    (select stampa from shopify_stampe_gruppi where store_id = p_store and gruppo = _tc_gruppo_titolo(p_titolo)),
    case when upper(p_tip) = 'PATCH PERSONALIZZATE' then 'patch'
         when upper(coalesce(p_tip, '')) not in ('T-SHIRT', 'FELPE', 'PANTALONI', 'GIACCHE', 'BAVAGLINI', 'CAPPELLINI', 'BORSE', 'ALTRI PRODOTTI') then 'nessuna'
         when p_store = 'bienjugado' and p_titolo !~* '(\mfun\M|personalizzat|["“”])' then 'marchio'
         else 'file' end);
$$;
revoke execute on function _tc_stampa_sito(text, text, text) from public, anon, authenticated;

-- ─────────────────────────────────────────────
-- 5. Ordine Shopify
-- ─────────────────────────────────────────────

-- Ciucciamilcalzino vende CALZINI: ogni titolo è un calzino (anche le frasi senza la parola «calzini»),
-- tranne quelli che dicono di essere un prodotto diverso o a cui è stata scelta a mano un'altra tipologia.
create or replace function _tc_categoria_sito(p_store text, r jsonb)
returns tc_tipologia stable security definer set search_path = public language plpgsql as $$
declare t tc_tipologia; v_titolo text := coalesce(r->>'titolo', '');
begin
  t := _tc_categoria_riga(r);
  if t.id is null and p_store = 'ciucciamilcalzino' and trim(v_titolo) <> ''
     and v_titolo !~* '^\s*(stampa|personalizzazione|cosa vuoi stampare|spedizione|shipped by|mancia|polsin|zaino|mascherin|ronin|targa|adesiv|sticker|poster)'
     and v_titolo !~* '(\mt[- ]?shirts?\M|\mgift card\M|\mportachiavi\M|\mfelp[ae]\M|\mhood(ie|y)\M|\mcanott[ae]\M)'
     and not exists (select 1 from tipologie_titoli x where x.titolo = v_titolo) then
    select id, nome, secondi_pezzo, 1 into t from product_categories where upper(nome) = 'CALZINI' limit 1;
  end if;
  return t;
end;
$$;
revoke execute on function _tc_categoria_sito(text, jsonb) from public, anon, authenticated;

-- Gruppo di un prodotto dei siti (costo a pezzo): su Ciucciamilcalzino tutti i calzini sono un gruppo solo, «Calzini»
create or replace function _tc_gruppo_sito(p_store text, p_titolo text, p_tip text)
returns text stable security definer set search_path = public language plpgsql as $$
begin
  if p_store = 'ciucciamilcalzino' and upper(coalesce(p_tip, '')) = 'CALZINI' and p_titolo !~* '^\s*polsin' then return 'Calzini'; end if;
  return _tc_gruppo_titolo(p_titolo);
end;
$$;
revoke execute on function _tc_gruppo_sito(text, text, text) from public, anon, authenticated;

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
  v_costo numeric; v_senza boolean := false; v_stampa text; v_piccole numeric := 0; v_patch numeric := 0; v_file numeric := 0;
  -- Calzino bianco dell'anagrafica: vale per tutti i calzini dei siti senza un costo proprio
  v_calzino numeric := (select nullif(costo, 0) from products where upper(trim(codice)) = 'CALZINO' limit 1);
begin
  select * into s from shopify_orders where id = p_id;
  if not found then return null; end if;

  for r in
    select greatest(1, coalesce(_tc_num(x->>'qnt'), 1)) q, x->>'titolo' titolo, _tc_gruppo_sito(s.store_id, x->>'titolo', m.nome) gruppo, m.*
      from jsonb_array_elements(coalesce(nullif(s.righe, 'null'::jsonb), '[]'::jsonb)) x
      left join lateral _tc_categoria_sito(s.store_id, x) m on true
  loop
    -- Supplementi di stampa (nome, bandiera, logo…): fanno ricavo ma non sono capi
    if r.titolo ~* '^\s*(stampa|personalizzazione|cosa vuoi stampare|gift card)' then
      -- Sui calzini il nome è nella stampa del calzino: niente DTF. Logo grande e stampa personalizzata = grafica, il resto = nome
      if s.store_id <> 'ciucciamilcalzino' and r.titolo !~* '(calzin|gift card)' then
        if r.titolo ~* '(logo (fronte|schiena)|stampa personalizzata)' then v_file := v_file + r.q; else v_piccole := v_piccole + r.q; end if;
      end if;
      continue;
    end if;
    v_pezzi := v_pezzi + r.q;
    -- Costo del prodotto: a pezzo per gruppo (Brand → Analytics → Margine; da Shopify se c'è il «Costo per articolo»)
    -- Costo zero = mai scritto. I polsini stanno nella tipologia CALZINI ma non sono calzini
    v_costo := (select nullif(c.costo, 0) from shopify_costi_gruppi c where c.store_id = s.store_id and c.gruppo = r.gruppo);
    if v_costo is null and upper(r.nome) = 'CALZINI' and r.titolo !~* '^\s*polsin' then v_costo := v_calzino; end if;
    if v_costo is null then v_senza := true; else v_prod := v_prod + r.q * v_costo; end if;
    v_stampa := _tc_stampa_sito(s.store_id, r.titolo, r.nome);
    if v_stampa = 'file' then v_file := v_file + r.q; elsif v_stampa = 'marchio' then v_piccole := v_piccole + r.q;
    elsif v_stampa = 'patch' then v_patch := v_patch + r.q; end if;
    if r.id is null then
      -- «Non si lavora» (scelto a mano, senza tipologia): nessun tempo e nessun avviso
      if not exists (select 1 from tipologie_titoli where titolo = r.titolo) then v_manca := v_manca || text 'Shopify: prodotti senza tipologia'; end if;
      continue;
    end if;
    if r.secondi is null then v_manca := v_manca || ('Tempo a pezzo: ' || r.nome); else v_sec := v_sec + r.q * r.secondi; end if;
  end loop;
  -- Stampa DTF: grafiche, nomi e marchi a prezzo fisso l'uno
  if v_file > 0 then
    if _tc_cv('dtf:grafica') is null then v_manca := v_manca || text 'DTF dei siti: costo di una grafica';
    else v_dtf := v_file * _tc_cv('dtf:grafica'); end if;
  end if;
  if v_piccole > 0 then
    if _tc_cv('dtf:piccola') is null then v_manca := v_manca || text 'DTF dei siti: costo di nome e marchio';
    else v_dtf := v_dtf + v_piccole * _tc_cv('dtf:piccola'); end if;
  end if;
  if v_patch > 0 then
    if _tc_cv('dtf:patch') is null then v_manca := v_manca || text 'Siti: costo di stampa delle patch';
    else v_dtf := v_dtf + v_patch * _tc_cv('dtf:patch'); end if;
  end if;
  -- Costo dei prodotti (stampa compresa) per gruppo: quelli senza costo restano a zero e si segnalano
  if v_senza then v_manca := v_manca || text 'Shopify: prodotti senza costo'; end if;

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
    greatest(v_pezzi, 1), not s.ritiro, v_lordo / (1 + v_iva / 100), v_lordo, v_manca);
end;
$$;
revoke execute on function _tc_margine_shopify(uuid) from public, anon, authenticated;

-- ─────────────────────────────────────────────
-- 6. Per la pagina: margine di un ordine e degli ordini di un periodo (solo Riccardo e T&C Factory).
--    Dei siti solo i totali per negozio; l'elenco degli ordini è quello del gestionale
-- ─────────────────────────────────────────────

-- La redditività degli ordini la vedono solo Riccardo e T&C Factory (2026-12-30)
create or replace function tc_vede_redditivita()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_users where auth_id = auth.uid() and lower(nickname) in ('riccardo', 'tcfactory'));
$$;
revoke execute on function tc_vede_redditivita() from public, anon;
grant execute on function tc_vede_redditivita() to authenticated;

create or replace function tc_margine_ordine(p_ordine text)
returns jsonb security definer set search_path = public language plpgsql stable as $$
begin
  if not tc_vede_redditivita() then return jsonb_build_object('success', false, 'error', 'La redditività la vedono solo Riccardo e T&C Factory'); end if;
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
  if not tc_vede_redditivita() then return jsonb_build_object('success', false, 'error', 'La redditività la vedono solo Riccardo e T&C Factory'); end if;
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
                 order by origine is null, origine <> 'Gestionale', ricavo desc) from somme), '[]'::jsonb),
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
    'valori', coalesce((select jsonb_object_agg(voce, valore) from costi_vivi), '{}'::jsonb),
    'tipologie', coalesce((
      with titoli as (
        select r->>'titolo' titolo, max(r->>'tipo') tipo from shopify_orders s, jsonb_array_elements(s.righe) r
         where s.creato_at > now() - interval '90 days' and s.annullato_at is null and coalesce(r->>'titolo', '') <> '' group by 1),
      siti as (
        select (_tc_categoria_riga(jsonb_build_object('titolo', titolo, 'tipo', tipo))).id cat, count(*) n from titoli group by 1)
      select jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.nome, 'secondi_pezzo', c.secondi_pezzo,
               'prodotti', (select count(*) from products p where p.categoria_id = c.id and coalesce(p.attivo, true)),
               'siti', coalesce((select n from siti where siti.cat = c.id), 0))
             order by c.nome) from product_categories c), '[]'::jsonb),
    'shopify_senza_tipologia', coalesce((
      select jsonb_agg(x order by x.pezzi desc) from (
        select r->>'titolo' titolo, sum(greatest(1, coalesce(_tc_num(r->>'qnt'), 1))) pezzi
          from shopify_orders s, jsonb_array_elements(s.righe) r
         where s.creato_at > now() - interval '90 days' and s.annullato_at is null and coalesce(r->>'titolo', '') <> ''
           and (_tc_categoria_sito(s.store_id, r)).id is null and not exists (select 1 from tipologie_titoli t where t.titolo = r->>'titolo')
         group by 1 order by 2 desc limit 200) x), '[]'::jsonb),
    'fasce', coalesce((select jsonb_agg(to_jsonb(f) order by f.fino_a_pezzi) from costi_spedizione f), '[]'::jsonb),
    -- Prodotti venduti dai siti (gruppo = titolo prima di « - »), senza i supplementi di stampa
    -- e senza i calzini col costo automatico del prodotto CALZINO
    'siti_prodotti', coalesce((
      with titoli as (
        select s.store_id, r->>'titolo' titolo, max(r->>'tipo') tipo, sum(greatest(1, coalesce(_tc_num(r->>'qnt'), 1))) pezzi
          from shopify_orders s, jsonb_array_elements(coalesce(nullif(s.righe, 'null'::jsonb), '[]'::jsonb)) r
         where s.creato_at > now() - interval '90 days' and s.annullato_at is null and _tc_gruppo_titolo(r->>'titolo') is not null
           and r->>'titolo' !~* '^\s*(stampa|personalizzazione|cosa vuoi stampare|gift card)' group by 1, 2),
      con_tip as (
        select t.*, (_tc_categoria_sito(store_id, jsonb_build_object('titolo', titolo, 'tipo', tipo))).nome tip from titoli t),
      gruppi as (
        select store_id, _tc_gruppo_sito(store_id, titolo, tip) gruppo, sum(pezzi) pezzi, count(*) titoli, min(titolo) esempio,
               _tc_stampa_sito(store_id, min(titolo), min(tip)) stampa,
               bool_and(titolo !~* '^\s*polsin' and upper(coalesce(tip, '')) = 'CALZINI') calzini
          from con_tip group by 1, 2)
      select jsonb_agg(jsonb_build_object('store', g.store_id, 'negozio', st.nome, 'gruppo', g.gruppo, 'pezzi', g.pezzi, 'titoli', g.titoli,
               'esempio', g.esempio, 'stampa', g.stampa, 'costo', nullif(c.costo, 0), 'fonte', c.fonte, 'prodotto_id', p.id, 'codice', p.codice,
               'prodotto', coalesce(nullif(p.descrizione, ''), p.codice)) order by g.pezzi desc, g.gruppo)
        from gruppi g join shopify_stores st on st.id = g.store_id
        left join shopify_costi_gruppi c on c.store_id = g.store_id and c.gruppo = g.gruppo
        left join products p on p.id = c.prodotto_id
       where not (g.calzini and nullif(c.costo, 0) is null and c.prodotto_id is null
                  and exists (select 1 from products z where upper(trim(z.codice)) = 'CALZINO' and z.costo > 0))), '[]'::jsonb),
    'rappresentanti', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'nome', r.nome, 'percentuale', r.percentuale, 'tag', r.tag,
               'clienti', (select count(*) from clients c where c.rappresentante_id = r.id)) order by r.nome)
        from rappresentanti r), '[]'::jsonb),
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

-- ─────────────────────────────────────────────
-- 9. Prodotti di una tipologia (Costi vivi → clic su una tipologia)
--    anagrafica: prodotti con quella categoria; siti: prodotti venduti negli ultimi 90 giorni
-- ─────────────────────────────────────────────

create or replace function tc_tipologia_prodotti(p_cat uuid)
returns jsonb security definer set search_path = public language plpgsql stable as $$
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  return (
    with titoli as (
      select r->>'titolo' titolo, max(r->>'tipo') tipo, sum(greatest(1, coalesce(_tc_num(r->>'qnt'), 1))) pezzi
        from shopify_orders s, jsonb_array_elements(s.righe) r
       where s.creato_at > now() - interval '90 days' and s.annullato_at is null and coalesce(r->>'titolo', '') <> ''
       group by 1
    ),
    t2 as (
      select t.*, (_tc_categoria_riga(jsonb_build_object('titolo', t.titolo, 'tipo', t.tipo))).id cat,
             _tc_categoria_come(jsonb_build_object('titolo', t.titolo, 'tipo', t.tipo)) come
        from titoli t
    )
    select jsonb_build_object('success', true,
      'anagrafica', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'codice', p.codice,
                       'nome', coalesce(nullif(p.descrizione, ''), p.codice), 'attivo', coalesce(p.attivo, true))
                     order by coalesce(nullif(p.descrizione, ''), p.codice))
                   from products p where p.categoria_id = p_cat), '[]'::jsonb),
      'siti', coalesce((select jsonb_agg(jsonb_build_object('titolo', titolo, 'tipo', tipo, 'pezzi', pezzi, 'come', come) order by pezzi desc, titolo)
                   from t2 where cat = p_cat), '[]'::jsonb),
      'altri_siti', coalesce((select jsonb_agg(jsonb_build_object('titolo', titolo, 'tipo', tipo, 'pezzi', pezzi, 'cat', cat) order by pezzi desc, titolo)
                   from t2 where cat is distinct from p_cat), '[]'::jsonb))
  );
end;
$$;
revoke execute on function tc_tipologia_prodotti(uuid) from public, anon;
grant execute on function tc_tipologia_prodotti(uuid) to authenticated;

-- ─────────────────────────────────────────────
-- 10. Prodotti dei siti → prodotto dell'anagrafica (Costi vivi → Prodotti dei siti)
--     Il costo del gruppo è quello del prodotto collegato e lo segue quando cambia
-- ─────────────────────────────────────────────

create or replace function tc_prodotto_gruppo(p_store text, p_gruppo text, p_prodotto uuid)
returns jsonb security definer set search_path = public language plpgsql as $$
begin
  if not app_is_admin() then return jsonb_build_object('success', false, 'error', 'Solo gli admin'); end if;
  if p_prodotto is null then
    -- Scollegato: torna fra quelli da abbinare (o al costo di Shopify, alla prossima lettura)
    delete from shopify_costi_gruppi where store_id = p_store and gruppo = p_gruppo;
    return jsonb_build_object('success', true);
  end if;
  if not exists (select 1 from products where id = p_prodotto) then return jsonb_build_object('success', false, 'error', 'Prodotto non trovato'); end if;
  insert into shopify_costi_gruppi (store_id, gruppo, costo, prodotto_id, fonte, aggiornato_at, aggiornato_da)
  select p_store, p_gruppo, nullif(p.costo, 0), p.id, 'manuale', now(), app_nickname() from products p where p.id = p_prodotto
  on conflict (store_id, gruppo) do update set costo = excluded.costo, prodotto_id = excluded.prodotto_id, fonte = 'manuale',
    aggiornato_at = now(), aggiornato_da = excluded.aggiornato_da;
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_prodotto_gruppo(text, text, uuid) from public, anon;
grant execute on function tc_prodotto_gruppo(text, text, uuid) to authenticated;

create or replace function _tc_costo_gruppi_segue()
returns trigger security definer set search_path = public language plpgsql as $$
begin
  update shopify_costi_gruppi set costo = nullif(new.costo, 0), aggiornato_at = now() where prodotto_id = new.id;
  return null;
end;
$$;
revoke execute on function _tc_costo_gruppi_segue() from public, anon, authenticated;
drop trigger if exists products_costo_gruppi on products;
create trigger products_costo_gruppi after update of costo on products
  for each row when (old.costo is distinct from new.costo) execute function _tc_costo_gruppi_segue();
