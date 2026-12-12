-- ════════════════════════════════════════════════════════
-- T&C Factory — Avvisi di spedizione ai clienti (tracking-check, supabase/functions/tracking-check/avvisi.ts)
--
--   Cinque avvisi, ognuno una volta sola per spedizione, dalla casella del negozio:
--     avviso-in-consegna   «oggi ti arriva il pacco» (GLS 905, la mattina)
--     avviso-mancata       «il corriere non ti ha trovato» (GLS 1, 77, 8)
--     avviso-gls-point     «il pacco ti aspetta al GLS Point» (GLS 80, col punto)
--     avviso-fermo         «il pacco è fermo» (nessuna scansione nuova da 3 giorni lavorativi)
--     avviso-consegna-terzi «è arrivato?» il giorno dopo, se ha firmato qualcun altro
--   Modo in automazioni_impostazioni (scheda Automazioni): prova = la mail non parte e si vede nel registro
--   col testo; automatica = parte; spenta = niente. spedizioni_tracking.avvisi = { tipo: quando } per non ripetere.
--   Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table spedizioni_tracking add column if not exists avvisi jsonb not null default '{}'::jsonb;

insert into automazioni_impostazioni (nome, modo) values
  ('avviso-in-consegna', 'prova'), ('avviso-mancata', 'prova'), ('avviso-gls-point', 'prova'),
  ('avviso-fermo', 'prova'), ('avviso-consegna-terzi', 'prova')
on conflict (nome) do nothing;

-- Prenota un avviso: true solo la prima volta (due giri in parallelo non mandano la stessa mail)
create or replace function _tc_avviso_prenota(p_ordine uuid, p_tipo text, p_valore text)
returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update spedizioni_tracking set avvisi = avvisi || jsonb_build_object(p_tipo, p_valore)
   where ordine_id = p_ordine and not (avvisi ? p_tipo);
  get diagnostics n = row_count;
  return n > 0;
end $$;

create or replace function _tc_avviso_libera(p_ordine uuid, p_tipo text)
returns void language sql security definer set search_path = public as $$
  update spedizioni_tracking set avvisi = avvisi - p_tipo where ordine_id = p_ordine;
$$;

revoke execute on function _tc_avviso_prenota(uuid, text, text) from public, anon, authenticated;
revoke execute on function _tc_avviso_libera(uuid, text) from public, anon, authenticated;
