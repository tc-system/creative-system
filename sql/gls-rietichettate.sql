-- ════════════════════════════════════════════════════════
-- T&C Factory — Spedizioni GLS LU86 rietichettate (2026-12-12)
--   Le etichette LU86 (invece di LU66) spesso GLS le rietichetta con un numero nuovo: il tracking
--   vecchio resta senza scansioni. tracking-check e il cervello chiedono a GLS Lucca il numero
--   nuovo, una volta sola per spedizione: richiesta_gls_at è quando è partita la mail.
--   Si può rieseguire.
-- ════════════════════════════════════════════════════════
alter table public.spedizioni_tracking add column if not exists richiesta_gls_at timestamptz;

-- LU860014688 (CIC-7551): chiesto a mano il 2026-12-12
update public.spedizioni_tracking set richiesta_gls_at = '2026-12-12T09:30:00+01:00'
 where numero = 'LU860014688' and richiesta_gls_at is null;
