-- ════════════════════════════════════════════════════════
-- T&C Factory — Sollecito a GLS insieme alla risposta al cliente (2026-12-16)
--
-- Se la risposta dice che abbiamo sollecitato GLS, mail-send manda prima il sollecito a GLS Lucca
-- (supabase/functions/_shared/sollecito-gls.ts). sollecito_gls_at: quando è partito.
-- Il secondo sollecito è sempre manuale: si prepara in Bozze e lo invia una persona.
-- Richiede mail-testi.sql e mail-bozze.sql. Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table public.spedizioni_tracking add column if not exists sollecito_gls_at timestamptz;

insert into mail_testi (id, gruppo, ordine, tipo, nome, quando, a_chi, modo, oggetto, testo, oggetto_originale, testo_originale, variabili) values
  ('gls-sollecito', 'gls', 15, 'modello', 'Sollecito consegna a GLS', 'Quando si preme «Invia risposta» e la risposta al cliente dice che abbiamo sollecitato GLS: parte subito prima della risposta. Se non parte, non parte nemmeno la risposta. Solo il primo sollecito, e solo se a GLS non è mai stata scritta nessuna mail per quel tracking. Sempre attiva.', 'A GLS Lucca (lucca@gls-italy.com), da riccardo@tcfactory.it', null,
   '{tracking} - Sollecito consegna - ordine {ordine} - {cliente}', 'Buongiorno,
vi sollecitiamo la consegna della spedizione {tracking} (ordine {ordine}) destinata a {cliente}: il destinatario ci ha scritto perché non l''ha ancora ricevuta.

Spedita il: {spedita_il}
Ultimo aggiornamento sul tracking: {ultimo_aggiornamento}
Indirizzo di consegna: {indirizzo}
Telefono: {telefono}

{se:non_ritirata}Sul tracking non risulta nessuna scansione dopo la creazione dell''etichetta: se il pacco è stato rietichettato, ci indicate il nuovo numero di spedizione?
Potete verificare dove si trova il pacco e farlo consegnare il prima possibile? Fateci sapere la data di consegna prevista.

Grazie per la collaborazione.', '{tracking} - Sollecito consegna - ordine {ordine} - {cliente}', 'Buongiorno,
vi sollecitiamo la consegna della spedizione {tracking} (ordine {ordine}) destinata a {cliente}: il destinatario ci ha scritto perché non l''ha ancora ricevuta.

Spedita il: {spedita_il}
Ultimo aggiornamento sul tracking: {ultimo_aggiornamento}
Indirizzo di consegna: {indirizzo}
Telefono: {telefono}

{se:non_ritirata}Sul tracking non risulta nessuna scansione dopo la creazione dell''etichetta: se il pacco è stato rietichettato, ci indicate il nuovo numero di spedizione?
Potete verificare dove si trova il pacco e farlo consegnare il prima possibile? Fateci sapere la data di consegna prevista.

Grazie per la collaborazione.',
   '[{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"cliente","descrizione":"destinatario"},{"nome":"spedita_il","descrizione":"giorno della spedizione"},{"nome":"ultimo_aggiornamento","descrizione":"ultimo stato GLS e giorno"},{"nome":"indirizzo","descrizione":"indirizzo di consegna dell''ordine"},{"nome":"telefono","descrizione":"telefono del cliente (riga tolta se manca)"},{"nome":"non_ritirata","descrizione":"condizione: nessuna scansione dopo la creazione dell''etichetta"}]'::jsonb),
  ('gls-sollecito-secondo', 'gls', 16, 'modello', 'Secondo sollecito a GLS (a mano)', 'Sempre a mano, mai in automatico: quando la risposta al cliente dice che mandiamo un secondo sollecito, la mail a GLS si prepara in Bozze e si apre dopo la risposta. La invia una persona.', 'A GLS Lucca (lucca@gls-italy.com), da riccardo@tcfactory.it', null,
   '{tracking} - Secondo sollecito consegna - ordine {ordine} - {cliente}', 'Buongiorno,
vi scriviamo di nuovo per la spedizione {tracking} (ordine {ordine}) destinata a {cliente}: il destinatario non l''ha ancora ricevuta e ci ha scritto di nuovo.
Vi avevamo già scritto il: {scritto_il}

Spedita il: {spedita_il}
Ultimo aggiornamento sul tracking: {ultimo_aggiornamento}
Indirizzo di consegna: {indirizzo}
Telefono: {telefono}

{se:non_ritirata}Sul tracking non risulta nessuna scansione dopo la creazione dell''etichetta: se il pacco è stato rietichettato, ci indicate il nuovo numero di spedizione?
Potete verificare dove si trova il pacco e farlo consegnare il prima possibile? Fateci sapere la data di consegna prevista.

Grazie per la collaborazione.', '{tracking} - Secondo sollecito consegna - ordine {ordine} - {cliente}', 'Buongiorno,
vi scriviamo di nuovo per la spedizione {tracking} (ordine {ordine}) destinata a {cliente}: il destinatario non l''ha ancora ricevuta e ci ha scritto di nuovo.
Vi avevamo già scritto il: {scritto_il}

Spedita il: {spedita_il}
Ultimo aggiornamento sul tracking: {ultimo_aggiornamento}
Indirizzo di consegna: {indirizzo}
Telefono: {telefono}

{se:non_ritirata}Sul tracking non risulta nessuna scansione dopo la creazione dell''etichetta: se il pacco è stato rietichettato, ci indicate il nuovo numero di spedizione?
Potete verificare dove si trova il pacco e farlo consegnare il prima possibile? Fateci sapere la data di consegna prevista.

Grazie per la collaborazione.',
   '[{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"cliente","descrizione":"destinatario"},{"nome":"spedita_il","descrizione":"giorno della spedizione"},{"nome":"ultimo_aggiornamento","descrizione":"ultimo stato GLS e giorno"},{"nome":"indirizzo","descrizione":"indirizzo di consegna dell''ordine"},{"nome":"telefono","descrizione":"telefono del cliente (riga tolta se manca)"},{"nome":"non_ritirata","descrizione":"condizione: nessuna scansione dopo la creazione dell''etichetta"},{"nome":"scritto_il","descrizione":"giorno dell''ultima mail già mandata a GLS"}]'::jsonb)
on conflict (id) do update set gruppo = excluded.gruppo, ordine = excluded.ordine, tipo = excluded.tipo, nome = excluded.nome,
  quando = excluded.quando, a_chi = excluded.a_chi, modo = excluded.modo, variabili = excluded.variabili,
  oggetto_originale = excluded.oggetto_originale, testo_originale = excluded.testo_originale,
  oggetto = case when mail_testi.aggiornato_at is null then excluded.oggetto else mail_testi.oggetto end,
  testo = case when mail_testi.aggiornato_at is null then excluded.testo else mail_testi.testo end;
