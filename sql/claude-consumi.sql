-- ════════════════════════════════════════════════════════
-- T&C Factory — Consumi di Claude per categoria (2026-11-30)
--
--   • claude_consumi: una riga per ogni chiamata a Claude delle funzioni che non hanno
--     una tabella loro (per ora «Compila da file»). La scrivono solo le funzioni.
--   • claude_consumi_categorie: tutte le chiamate (cervello, filtro Haiku, solleciti, prove,
--     assistente, claude_consumi) con la categoria, per la pagina Costi.
--   • cervello_costo_giorni ora somma anche claude_consumi: la pagina Costi lo conta in "API Claude".
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists claude_consumi (
  id            bigint generated always as identity primary key,
  at            timestamptz not null default now(),
  categoria     text not null,
  utente        text,
  dettaglio     text not null default '',
  modello       text not null,
  input         int not null default 0,
  output        int not null default 0,
  cache_letti   int not null default 0,
  cache_scritti int not null default 0,
  costo_usd     numeric(10,5) not null default 0
);
create index if not exists claude_consumi_at_idx on claude_consumi (at desc);
alter table claude_consumi enable row level security;
drop policy if exists "Admin legge consumi Claude" on claude_consumi;
create policy "Admin legge consumi Claude" on claude_consumi for select to authenticated using (app_is_admin());
revoke all on claude_consumi from anon, authenticated;
grant select on claude_consumi to authenticated;

-- cervello_consumi: la categoria la scrivono verifica task e solleciti (le altre si ricavano).
-- Le righe vecchie della verifica task si riconoscono da task_verifiche (stesso costo, stesso momento).
alter table cervello_consumi add column if not exists categoria text;
update cervello_consumi c set categoria = 'verifica_task'
  where c.categoria is null and c.evento_id is null and not c.prova
    and exists (select 1 from task_verifiche v where v.costo_usd = c.costo_usd and v.modello = c.modello and abs(extract(epoch from v.at - c.at)) < 5);
update cervello_consumi set categoria = 'solleciti' where categoria is null and evento_id is null and not prova;

-- Ogni chiamata con la sua categoria
create or replace view claude_consumi_categorie with (security_invoker = true) as
  select at, case
      when prova then 'Prove dei modelli'
      when categoria = 'verifica_task' then 'Verifica chiusura task'
      when categoria = 'solleciti' or evento_id is null then 'Solleciti'
      when modello = 'claude-haiku-5-5' then 'Filtro mail (Haiku)'
      else 'Mail (cervello)' end as categoria,
    modello, costo_usd from cervello_consumi
  union all
  select at, 'Assistente', modello, costo_usd from assistente_consumi
  union all
  select at, case categoria when 'compila_da_file' then 'Compila da file' else categoria end, modello, costo_usd from claude_consumi;
grant select on claude_consumi_categorie to authenticated;

-- Spesa di Claude per giorno (ora di Roma): tutto tranne le prove dei modelli
create or replace view cervello_costo_giorni with (security_invoker = true) as
  select giorno, sum(usd) as usd, sum(chiamate)::bigint as chiamate from (
    select (at at time zone 'Europe/Rome')::date as giorno, costo_usd as usd, 1 as chiamate from cervello_consumi where not prova
    union all
    select (at at time zone 'Europe/Rome')::date, costo_usd, 1 from assistente_consumi
    union all
    select (at at time zone 'Europe/Rome')::date, costo_usd, 1 from claude_consumi
  ) t group by giorno;

-- Somme per mese (ora di Roma) e categoria: la pagina Costi legge queste, non le singole chiamate
-- (le API restituiscono al massimo 1000 righe per richiesta)
create or replace view claude_consumi_mesi with (security_invoker = true) as
  select to_char(at at time zone 'Europe/Rome', 'YYYY-MM') as mese, categoria,
         count(*)::bigint as chiamate, sum(costo_usd) as usd
    from claude_consumi_categorie group by 1, 2;
grant select on claude_consumi_mesi to authenticated;
