-- ════════════════════════════════════════════════════════
-- Fogli quantità: elenco di grafiche con le quantità per taglia (XS, S, M, L, XL),
-- da compilare anche da chi non ha un account, con un link personale:
--   https://cs.pngs.it/quantita#<codice>
--
-- • Tabella non leggibile da nessuno: si passa solo dalle due funzioni qui sotto,
--   che rispondono solo a chi ha il codice giusto.
-- • Chi ha il link può leggere e cambiare SOLO le quantità di quel foglio.
-- • attivo = false spegne il link.
-- Elenco delle grafiche e codice stanno solo nel database (il repository è pubblico).
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists fogli_quantita (
  id            uuid primary key default gen_random_uuid(),
  codice        text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
  nome          text not null,
  grafiche      jsonb not null default '[]',   -- [{h: codice prodotto, n: nome, i: immagine}] in ordine
  quantita      jsonb not null default '{}',   -- {h: {S: 1, XL: 3}}
  attivo        boolean not null default true,
  creato_at     timestamptz not null default now(),
  aggiornato_at timestamptz not null default now()
);

alter table fogli_quantita enable row level security;   -- nessuna policy: accesso diretto negato
revoke all on fogli_quantita from anon, authenticated;

create or replace function tc_quantita_leggi(p_codice text, p_solo_quantita boolean default false)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare f fogli_quantita;
begin
  select * into f from fogli_quantita where codice = p_codice and attivo;
  if not found then return jsonb_build_object('ok', false); end if;
  if p_solo_quantita then return jsonb_build_object('ok', true, 'quantita', f.quantita); end if;
  return jsonb_build_object('ok', true, 'nome', f.nome, 'grafiche', f.grafiche, 'quantita', f.quantita);
end; $$;

-- p_modifiche: solo le caselle cambiate, {h: {S: 5, M: 0}}; così due persone insieme non si cancellano i numeri
create or replace function tc_quantita_salva(p_codice text, p_modifiche jsonb)
returns jsonb security definer set search_path = public language plpgsql as $$
declare
  f fogli_quantita;
  q jsonb;
  r record;
begin
  select * into f from fogli_quantita where codice = p_codice and attivo for update;
  if not found then return jsonb_build_object('ok', false); end if;
  if jsonb_typeof(p_modifiche) is distinct from 'object' or length(p_modifiche::text) > 60000 then
    raise exception 'Modifiche non valide';
  end if;
  q := f.quantita;
  for r in
    select m.key as h, t.key as taglia, t.value as v
      from jsonb_each(p_modifiche) m
      cross join lateral jsonb_each(case when jsonb_typeof(m.value) = 'object' then m.value else '{}'::jsonb end) t
     where t.key in ('XS', 'S', 'M', 'L', 'XL')
       and t.value::text ~ '^[0-9]{1,5}$'
       and exists (select 1 from jsonb_array_elements(f.grafiche) g where g->>'h' = m.key)
  loop
    q := jsonb_set(q, array[r.h], coalesce(q->r.h, '{}'::jsonb) || jsonb_build_object(r.taglia, r.v));
  end loop;
  update fogli_quantita set quantita = q, aggiornato_at = now() where id = f.id;
  return jsonb_build_object('ok', true, 'quantita', q);
end; $$;

revoke all on function tc_quantita_leggi(text, boolean), tc_quantita_salva(text, jsonb) from public;
grant execute on function tc_quantita_leggi(text, boolean), tc_quantita_salva(text, jsonb) to anon, authenticated;

-- Gestionale (Scorte → Tutti i calzini): il codice del foglio, solo a chi ha un account
create or replace function tc_quantita_codice()
returns text security definer set search_path = public language sql stable as $$
  select codice from fogli_quantita where attivo and app_is_staff() order by creato_at limit 1;
$$;
revoke all on function tc_quantita_codice() from public, anon;
grant execute on function tc_quantita_codice() to authenticated;

-- ── Calzini nuovi del sito (2026-12-17) ──────────────────
-- Un foglio con «negozio» riceve da solo i calzini nuovi: dopo ogni lettura del catalogo Shopify
-- (shopify-sync, una volta al giorno) quelli attivi e pubblicati che mancano vanno in fondo.
-- Non si toglie mai niente: un calzino levato dal sito resta nel foglio con le sue quantità.
alter table fogli_quantita add column if not exists negozio text references shopify_stores(id);

create or replace function _tc_quantita_nuovi(p_store text) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  with nuovi as (
    select f.id, count(*) n,
           jsonb_agg(jsonb_build_object(
             'h', p.handle,
             'n', trim(regexp_replace(p.titolo, '^\s*calzin[io]\s*-\s*', '', 'i')),
             'i', p.immagine || case when p.immagine like '%?%' then '&' else '?' end || 'width=240')
             order by p.pubblicato_at, p.handle) g
      from fogli_quantita f join shopify_prodotti p on p.store_id = f.negozio
     where f.negozio = p_store and f.attivo
       and p.stato = 'ACTIVE' and p.pubblicato_at <= now() and p.titolo ~* '^\s*calzin[io]\M'
       and p.handle is not null and p.immagine is not null
       and not exists (select 1 from jsonb_array_elements(f.grafiche) x where x->>'h' = p.handle)
     group by f.id),
  fatti as (update fogli_quantita f set grafiche = f.grafiche || n.g from nuovi n where n.id = f.id returning n.n)
  select coalesce(sum(n), 0) into v_n from fatti;
  return v_n;
end; $$;

create or replace function _tc_quantita_catalogo_letto() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform _tc_quantita_nuovi(new.id);
  return null;
exception when others then
  raise warning 'Fogli quantità, calzini nuovi: %', sqlerrm;   -- mai fermare la lettura degli ordini
  return null;
end; $$;
drop trigger if exists shopify_stores_quantita on shopify_stores;
create trigger shopify_stores_quantita after update of prodotti_letti_at on shopify_stores
  for each row when (new.prodotti_letti_at is distinct from old.prodotti_letti_at) execute function _tc_quantita_catalogo_letto();

revoke all on function _tc_quantita_nuovi(text), _tc_quantita_catalogo_letto() from public, anon, authenticated;

-- ── Storico (2026-12-17) ─────────────────────────────────
-- Com'erano le quantità prima di ogni modifica, per 30 giorni: il 17/12 un azzeramento del foglio ha perso dei numeri.
-- prima = quantità prima, dopo = quantità dopo. Solo dal database.
create table if not exists fogli_quantita_storico (
  id        bigint generated always as identity primary key,
  foglio_id uuid not null references fogli_quantita(id) on delete cascade,
  at        timestamptz not null default now(),
  prima     jsonb not null,
  dopo      jsonb not null
);
create index if not exists fogli_quantita_storico_at on fogli_quantita_storico (foglio_id, at);
alter table fogli_quantita_storico enable row level security;
revoke all on fogli_quantita_storico from anon, authenticated;

create or replace function _tc_quantita_storico() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into fogli_quantita_storico (foglio_id, prima, dopo) values (new.id, old.quantita, new.quantita);
  delete from fogli_quantita_storico where at < now() - interval '30 days';
  return null;
end; $$;
revoke all on function _tc_quantita_storico() from public, anon, authenticated;
drop trigger if exists fogli_quantita_storico on fogli_quantita;
create trigger fogli_quantita_storico after update of quantita on fogli_quantita
  for each row when (new.quantita is distinct from old.quantita) execute function _tc_quantita_storico();
