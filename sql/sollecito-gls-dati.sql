-- ════════════════════════════════════════════════════════
-- T&C Factory — Sollecito a GLS con i dati che servono alla sede (2026-12-23)
--
-- Il testo ha in cima il problema in chiaro, poi codice cliente GLS, sede di destinazione, destinatario
-- e lo storico completo delle scansioni. Se il testo era già stato cambiato a mano resta quello.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

update mail_testi set oggetto_originale = '{tracking} - Sollecito consegna - ordine {ordine} - {cliente}', testo_originale = 'Buongiorno,
vi sollecitiamo la consegna della spedizione {tracking}: il destinatario non l''ha ancora ricevuta.

{problema}

SPEDIZIONE
Numero: {tracking}
Codice cliente GLS: {codice_cliente}
Nostro riferimento: ordine {ordine}
Spedita il: {spedita_il}
Sede di destinazione: {sede_destinazione}

DESTINATARIO
{cliente}
{indirizzo}
Telefono: {telefono}

STORICO DEL TRACKING
{storico}

Vi chiediamo di:
- verificare dove si trova il pacco e perché non è stato consegnato;
- farlo consegnare il prima possibile, chiamando il destinatario se serve;
- risponderci con la data di consegna prevista.

Grazie per la collaborazione.', variabili = '[{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"cliente","descrizione":"destinatario"},{"nome":"spedita_il","descrizione":"giorno della spedizione"},{"nome":"codice_cliente","descrizione":"codice cliente GLS del mittente (2067 T&C Factory, 5456 Bien Jugado)"},{"nome":"sede_destinazione","descrizione":"sede GLS di destinazione"},{"nome":"problema","descrizione":"cosa non va, scritto dalla storia delle scansioni"},{"nome":"storico","descrizione":"tutte le scansioni GLS, una per riga, dalla più vecchia"},{"nome":"indirizzo","descrizione":"indirizzo di consegna dell''ordine"},{"nome":"telefono","descrizione":"telefono del cliente (riga tolta se manca)"},{"nome":"ultimo_aggiornamento","descrizione":"ultimo stato GLS e giorno"},{"nome":"non_ritirata","descrizione":"condizione: nessuna scansione dopo la creazione dell''etichetta"}]'::jsonb,
  oggetto = case when aggiornato_at is null then '{tracking} - Sollecito consegna - ordine {ordine} - {cliente}' else oggetto end,
  testo = case when aggiornato_at is null then 'Buongiorno,
vi sollecitiamo la consegna della spedizione {tracking}: il destinatario non l''ha ancora ricevuta.

{problema}

SPEDIZIONE
Numero: {tracking}
Codice cliente GLS: {codice_cliente}
Nostro riferimento: ordine {ordine}
Spedita il: {spedita_il}
Sede di destinazione: {sede_destinazione}

DESTINATARIO
{cliente}
{indirizzo}
Telefono: {telefono}

STORICO DEL TRACKING
{storico}

Vi chiediamo di:
- verificare dove si trova il pacco e perché non è stato consegnato;
- farlo consegnare il prima possibile, chiamando il destinatario se serve;
- risponderci con la data di consegna prevista.

Grazie per la collaborazione.' else testo end
where id = 'gls-sollecito';

update mail_testi set oggetto_originale = '{tracking} - Secondo sollecito consegna - ordine {ordine} - {cliente}', testo_originale = 'Buongiorno,
vi scriviamo di nuovo per la spedizione {tracking}: vi avevamo già sollecitato il {scritto_il} e il destinatario non l''ha ancora ricevuta.

{problema}

SPEDIZIONE
Numero: {tracking}
Codice cliente GLS: {codice_cliente}
Nostro riferimento: ordine {ordine}
Spedita il: {spedita_il}
Sede di destinazione: {sede_destinazione}

DESTINATARIO
{cliente}
{indirizzo}
Telefono: {telefono}

STORICO DEL TRACKING
{storico}

Vi chiediamo di:
- verificare dove si trova il pacco e perché non è stato consegnato;
- farlo consegnare il prima possibile, chiamando il destinatario se serve;
- risponderci con la data di consegna prevista.

Grazie per la collaborazione.', variabili = '[{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"cliente","descrizione":"destinatario"},{"nome":"spedita_il","descrizione":"giorno della spedizione"},{"nome":"codice_cliente","descrizione":"codice cliente GLS del mittente (2067 T&C Factory, 5456 Bien Jugado)"},{"nome":"sede_destinazione","descrizione":"sede GLS di destinazione"},{"nome":"problema","descrizione":"cosa non va, scritto dalla storia delle scansioni"},{"nome":"storico","descrizione":"tutte le scansioni GLS, una per riga, dalla più vecchia"},{"nome":"indirizzo","descrizione":"indirizzo di consegna dell''ordine"},{"nome":"telefono","descrizione":"telefono del cliente (riga tolta se manca)"},{"nome":"ultimo_aggiornamento","descrizione":"ultimo stato GLS e giorno"},{"nome":"non_ritirata","descrizione":"condizione: nessuna scansione dopo la creazione dell''etichetta"},{"nome":"scritto_il","descrizione":"giorno dell''ultima mail già mandata a GLS"}]'::jsonb,
  oggetto = case when aggiornato_at is null then '{tracking} - Secondo sollecito consegna - ordine {ordine} - {cliente}' else oggetto end,
  testo = case when aggiornato_at is null then 'Buongiorno,
vi scriviamo di nuovo per la spedizione {tracking}: vi avevamo già sollecitato il {scritto_il} e il destinatario non l''ha ancora ricevuta.

{problema}

SPEDIZIONE
Numero: {tracking}
Codice cliente GLS: {codice_cliente}
Nostro riferimento: ordine {ordine}
Spedita il: {spedita_il}
Sede di destinazione: {sede_destinazione}

DESTINATARIO
{cliente}
{indirizzo}
Telefono: {telefono}

STORICO DEL TRACKING
{storico}

Vi chiediamo di:
- verificare dove si trova il pacco e perché non è stato consegnato;
- farlo consegnare il prima possibile, chiamando il destinatario se serve;
- risponderci con la data di consegna prevista.

Grazie per la collaborazione.' else testo end
where id = 'gls-sollecito-secondo';

