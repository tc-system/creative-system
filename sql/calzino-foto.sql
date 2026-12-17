-- ════════════════════════════════════════════════════════
-- «Che calzino è?» (Scorte → Tutti i calzini): fogli di miniature usati per riconoscere un calzino da una foto.
-- Bucket privato: ci scrive e legge solo la funzione calzino-foto. Si può rieseguire.
-- ════════════════════════════════════════════════════════
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('calzini-provini', 'calzini-provini', false, 5242880, array['image/jpeg'])
on conflict (id) do nothing;

-- La funzione (ruolo di servizio) trova il foglio dal codice; per tutti gli altri la tabella resta chiusa
grant select on fogli_quantita to service_role;
