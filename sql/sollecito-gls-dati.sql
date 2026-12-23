-- T&C Factory — Sollecito a GLS breve: spedizione, problema, richiesta (2026-12-23). Se il testo era stato cambiato a mano resta quello. Si può rieseguire.

update mail_testi set oggetto_originale = '{tracking} - Sollecito consegna - ordine {ordine} - {cliente}', testo_originale = 'Buongiorno,
sollecitiamo la consegna di questa spedizione.

Tracking: {tracking}
Mittente: {mittente}
Destinatario: {destinatario}

Problema: {problema}

Vi chiediamo di consegnarla il prima possibile e di comunicarci la data di consegna.

Grazie.', variabili = '[{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"cliente","descrizione":"destinatario (nome)"},{"nome":"mittente","descrizione":"negozio mittente e codice cliente GLS"},{"nome":"destinatario","descrizione":"nome, indirizzo e telefono del destinatario"},{"nome":"problema","descrizione":"cosa non va, in una riga, dalle scansioni GLS"},{"nome":"spedita_il","descrizione":"giorno della spedizione"},{"nome":"indirizzo","descrizione":"indirizzo di consegna"},{"nome":"telefono","descrizione":"telefono del cliente"},{"nome":"non_ritirata","descrizione":"condizione: nessuna scansione dopo la creazione dell''etichetta"}]'::jsonb,
  oggetto = case when aggiornato_at is null then '{tracking} - Sollecito consegna - ordine {ordine} - {cliente}' else oggetto end,
  testo = case when aggiornato_at is null then 'Buongiorno,
sollecitiamo la consegna di questa spedizione.

Tracking: {tracking}
Mittente: {mittente}
Destinatario: {destinatario}

Problema: {problema}

Vi chiediamo di consegnarla il prima possibile e di comunicarci la data di consegna.

Grazie.' else testo end
where id = 'gls-sollecito';

update mail_testi set oggetto_originale = '{tracking} - Secondo sollecito consegna - ordine {ordine} - {cliente}', testo_originale = 'Buongiorno,
secondo sollecito per questa spedizione: vi avevamo già scritto il {scritto_il}.

Tracking: {tracking}
Mittente: {mittente}
Destinatario: {destinatario}

Problema: {problema}

Vi chiediamo di consegnarla il prima possibile e di comunicarci la data di consegna.

Grazie.', variabili = '[{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"cliente","descrizione":"destinatario (nome)"},{"nome":"mittente","descrizione":"negozio mittente e codice cliente GLS"},{"nome":"destinatario","descrizione":"nome, indirizzo e telefono del destinatario"},{"nome":"problema","descrizione":"cosa non va, in una riga, dalle scansioni GLS"},{"nome":"spedita_il","descrizione":"giorno della spedizione"},{"nome":"indirizzo","descrizione":"indirizzo di consegna"},{"nome":"telefono","descrizione":"telefono del cliente"},{"nome":"non_ritirata","descrizione":"condizione: nessuna scansione dopo la creazione dell''etichetta"},{"nome":"scritto_il","descrizione":"giorno dell''ultima mail già mandata a GLS"}]'::jsonb,
  oggetto = case when aggiornato_at is null then '{tracking} - Secondo sollecito consegna - ordine {ordine} - {cliente}' else oggetto end,
  testo = case when aggiornato_at is null then 'Buongiorno,
secondo sollecito per questa spedizione: vi avevamo già scritto il {scritto_il}.

Tracking: {tracking}
Mittente: {mittente}
Destinatario: {destinatario}

Problema: {problema}

Vi chiediamo di consegnarla il prima possibile e di comunicarci la data di consegna.

Grazie.' else testo end
where id = 'gls-sollecito-secondo';

