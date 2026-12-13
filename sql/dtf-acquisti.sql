-- ════════════════════════════════════════════════════════
-- T&C Factory — DTF → Scorte: acquisti dei materiali dai DDT (2026-12-13)
-- • dtf_acquisti: un DDT caricato (letto da Claude con la funzione dtf-ddt e controllato a mano),
--   con le righe [{materiale, descrizione, quantita, prezzo, totale}], spedizione, totale e aumenti di prezzo.
-- • bucket privato ddt-materiali: il file del DDT.
-- Le quantità arrivano in dtf_materiali (app_settings) e in dtf_materiali_log come aumenti;
-- l'ultimo prezzo di ogni materiale sta in dtf_materiali.prezzi. Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists dtf_acquisti (
  id uuid primary key default gen_random_uuid(),
  creato timestamptz not null default now(),
  data date,
  fornitore text,
  numero text,
  file_path text,
  file_nome text,
  righe jsonb not null default '[]'::jsonb,
  spedizione numeric,
  totale numeric,
  aumenti jsonb not null default '[]'::jsonb,
  utente text
);
create index if not exists dtf_acquisti_data on dtf_acquisti (data desc);
alter table dtf_acquisti enable row level security;
drop policy if exists dtf_acquisti_legge on dtf_acquisti;
drop policy if exists dtf_acquisti_scrive on dtf_acquisti;
drop policy if exists dtf_acquisti_cambia on dtf_acquisti;
drop policy if exists dtf_acquisti_toglie on dtf_acquisti;
create policy dtf_acquisti_legge  on dtf_acquisti for select to authenticated using (app_is_staff());
create policy dtf_acquisti_scrive on dtf_acquisti for insert to authenticated with check (app_is_staff());
create policy dtf_acquisti_cambia on dtf_acquisti for update to authenticated using (app_is_staff()) with check (app_is_staff());
create policy dtf_acquisti_toglie on dtf_acquisti for delete to authenticated using (app_is_staff());

alter table dtf_materiali_log add column if not exists nota text;
-- Reparto delle Scorte: dtf, sub (Sublimazione), gf (Grande formato) — 2026-12-13
alter table dtf_acquisti add column if not exists reparto text not null default 'dtf';

insert into storage.buckets (id, name, public, file_size_limit)
values ('ddt-materiali', 'ddt-materiali', false, 20971520)
on conflict (id) do nothing;
drop policy if exists "DDT materiali: lo staff carica" on storage.objects;
create policy "DDT materiali: lo staff carica" on storage.objects for insert to authenticated
  with check (bucket_id = 'ddt-materiali' and app_is_staff());
drop policy if exists "DDT materiali: lo staff legge" on storage.objects;
create policy "DDT materiali: lo staff legge" on storage.objects for select to authenticated
  using (bucket_id = 'ddt-materiali' and app_is_staff());
drop policy if exists "DDT materiali: lo staff toglie" on storage.objects;
create policy "DDT materiali: lo staff toglie" on storage.objects for delete to authenticated
  using (bucket_id = 'ddt-materiali' and app_is_staff());
