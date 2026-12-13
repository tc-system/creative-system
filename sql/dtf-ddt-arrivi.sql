-- ════════════════════════════════════════════════════════
-- T&C Factory — Scorte: arrivi dai DDT (2026-12-13)
-- • dtf_acquisti.stato: 'da_confermare' (letto da Claude, da controllare) o 'confermato' (scorte caricate).
--   allegati: tutti i file del DDT (più pagine); supplier_id: fornitore in anagrafica (suppliers).
--   Ogni riga ha il suo reparto (dtf, sub, gf): gli arrivi si smistano da soli nelle sezioni delle Scorte.
-- • dtf_ddt_token: QR della finestra «Carica DDT». Il telefono apre cs.pngs.it/ddt.html?t=<token>,
--   fotografa il DDT e lo manda alla funzione dtf-ddt (che controlla il token: 30 minuti).
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table dtf_acquisti add column if not exists stato text not null default 'confermato';
alter table dtf_acquisti add column if not exists allegati jsonb not null default '[]'::jsonb;
alter table dtf_acquisti add column if not exists supplier_id uuid;
alter table dtf_acquisti add column if not exists fornitore_info jsonb not null default '{}'::jsonb;

create table if not exists dtf_ddt_token (
  token text primary key,
  creato timestamptz not null default now(),
  scade timestamptz not null default now() + interval '30 minutes',
  creato_da text,
  ultimo_acquisto uuid
);
alter table dtf_ddt_token enable row level security;
drop policy if exists dtf_ddt_token_legge on dtf_ddt_token;
drop policy if exists dtf_ddt_token_crea on dtf_ddt_token;
create policy dtf_ddt_token_legge on dtf_ddt_token for select to authenticated using (app_is_staff());
create policy dtf_ddt_token_crea  on dtf_ddt_token for insert to authenticated with check (app_is_staff() and ultimo_acquisto is null);

-- Riscontro della lettura (2026-12-13): quanto la lettura di Claude coincide con quello confermato (0–100)
-- e cosa è stato corretto. Quando resta al 100% per qualche DDT si può passare al caricamento automatico.
alter table dtf_acquisti add column if not exists riscontro numeric;
alter table dtf_acquisti add column if not exists differenze jsonb not null default '[]'::jsonb;
