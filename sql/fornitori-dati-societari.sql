-- ════════════════════════════════════════════════════════
-- T&C Factory — Fornitori: dati societari e categoria (2026-12-13)
-- Esegui dopo fornitori.sql. Si può rieseguire senza danni.
--
-- Sezione Fornitori nella navbar: anagrafica completa (ragione sociale, P.IVA,
-- codice fiscale, sede, PEC, SDI, IBAN), categoria (abbigliamento, materiali…)
-- e spese per mese e anno dai DDT caricati (dtf_acquisti, spedizioni comprese).
-- ════════════════════════════════════════════════════════

alter table suppliers add column if not exists ragione_sociale text not null default '';
alter table suppliers add column if not exists piva            text not null default '';
alter table suppliers add column if not exists codice_fiscale  text not null default '';
alter table suppliers add column if not exists indirizzo       text not null default '';
alter table suppliers add column if not exists cap             text not null default '';
alter table suppliers add column if not exists citta           text not null default '';
alter table suppliers add column if not exists provincia       text not null default '';
alter table suppliers add column if not exists nazione         text not null default '';
alter table suppliers add column if not exists pec             text not null default '';
alter table suppliers add column if not exists sdi             text not null default '';
alter table suppliers add column if not exists iban            text not null default '';
alter table suppliers add column if not exists categoria       text not null default '';

-- Fornitori dei prodotti in anagrafica: abbigliamento
update suppliers set categoria = 'abbigliamento'
 where categoria = '' and nome in ('BASIC','BUYLD YOUR BRAND','CAMAC','GET','INNOVA','JRC','MAKITO','PAYPER','ROLY',
   'ROSSINI','SILAN','SIPEC','SOLS','STAMINA','STANLEY STELLA','TESSI HOTEL','TOP TEX');
