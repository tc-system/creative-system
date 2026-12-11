-- ════════════════════════════════════════════════════════
-- Fatturazione, fase 1: infrastruttura (senza collegamenti ai programmi)
--
--   • fatt_societa: le società che fatturano (ragione sociale, programma, dati fiscali, brand)
--   • sull'ordine: società che fattura, numero/data/totale della fattura, incassi ricevuti
--
-- Fase 2 (da valutare): collegamento a Fatture in Cloud (Bienjugado, RP Enterprises) e Mexal (T&C):
-- le credenziali NON vanno in questa tabella (la legge tutto lo staff) ma nei secret delle funzioni.
-- ════════════════════════════════════════════════════════

create table if not exists fatt_societa (
  id                 uuid primary key default gen_random_uuid(),
  nome               text not null,                       -- ragione sociale
  programma          text not null default 'altro' check (programma in ('mexal', 'fattureincloud', 'altro')),
  partita_iva        text not null default '',
  codice_fiscale     text not null default '',
  indirizzo          text not null default '',
  iban               text not null default '',
  brand              text[] not null default '{}',        -- brand per cui può fatturare (id dei negozi)
  predefinita        boolean not null default false,      -- proposta sugli ordini nuovi del gestionale
  attiva             boolean not null default true,
  ordine             int not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

drop trigger if exists fatt_societa_set_updated_at on fatt_societa;
create trigger fatt_societa_set_updated_at before update on fatt_societa
  for each row execute function set_updated_at();

-- Una sola società proposta
create unique index if not exists fatt_societa_una_predefinita on fatt_societa (predefinita) where predefinita;

alter table fatt_societa enable row level security;
drop policy if exists "Staff legge fatt_societa" on fatt_societa;
drop policy if exists "Economia modifica fatt_societa" on fatt_societa;
create policy "Staff legge fatt_societa" on fatt_societa for select to authenticated using (app_is_staff());
-- Le società le cambia solo chi ha la gestione economica (o l'admin)
create policy "Economia modifica fatt_societa" on fatt_societa for all to authenticated
  using (app_can_view_economics()) with check (app_can_view_economics());
revoke all on fatt_societa from anon;
grant select, insert, update, delete on fatt_societa to authenticated;

-- Le tre società di partenza (Crazy Shop no: non interessa). Dati di RP: arriveranno da Fatture in Cloud
insert into fatt_societa (nome, programma, partita_iva, indirizzo, brand, ordine)
select * from (values
  ('T&C Factory S.r.l.', 'mexal', '02066670460', 'Via di Montramito 1130, 55054 Massarosa (LU)',
     array['ciucciamilcalzino', 'asteroidi', 'liveprinting', 'boxfactorylab'], 1),
  ('Bienjugado S.r.l.', 'fattureincloud', '02600370460', 'Via Aurelia Nord 27, 55045 Pietrasanta (LU)',
     array['bienjugado'], 2),
  ('RP Enterprises di Panegos Riccardo', 'fattureincloud', '', '',
     array['boxfactorylab'], 3)
) as v(nome, programma, partita_iva, indirizzo, brand, ordine)
where not exists (select 1 from fatt_societa);

-- ── Sull'ordine ─────────────────────────────
alter table orders add column if not exists fatt_societa_id uuid references fatt_societa(id) on delete set null;
alter table orders add column if not exists fatt_numero     text not null default '';
alter table orders add column if not exists fatt_data       date;
alter table orders add column if not exists fatt_totale     numeric;          -- vuoto = vale l'importo dell'ordine
-- Incassi ricevuti: [{ data: 'AAAA-MM-GG', importo: 123.45, metodo: 'bonifico', nota: '' }]
alter table orders add column if not exists incassi         jsonb not null default '[]';
