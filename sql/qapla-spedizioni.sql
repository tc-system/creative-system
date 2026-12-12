-- ════════════════════════════════════════════════════════
-- T&C Factory — Confronto delle spedizioni con Qapla' (2026-12-12)
--   tracking-check legge Qapla' per le spedizioni senza scansioni, in ritardo o con un problema:
--   stato, eventuale nuovo numero dopo una rietichettatura GLS. Si può rieseguire.
-- ════════════════════════════════════════════════════════
alter table public.spedizioni_tracking add column if not exists qapla jsonb;
