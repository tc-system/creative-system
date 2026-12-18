-- ════════════════════════════════════════════════════════
-- T&C Factory — Sollecito automatico al cliente per le giacenze (2026-12-18)
--
-- Dopo l'avviso di giacenza o indirizzo errato, se il cliente non risponde entro un giorno lavorativo
-- tracking-check gli riscrive una volta, nella stessa conversazione, con la data in cui GLS può
-- rimandare indietro il pacco. sollecito_cliente_at: quando è partito (una volta per spedizione).
-- Richiede avviso-giacenza.sql e mail-testi.sql. Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table public.spedizioni_tracking add column if not exists sollecito_cliente_at timestamptz;
alter table public.spedizioni_tracking add column if not exists sollecito_cliente_esito text;

insert into mail_testi (id, gruppo, ordine, tipo, nome, quando, a_chi, modo, oggetto, testo, oggetto_originale, testo_originale, variabili) values
  ('giacenza-sollecito', 'clienti', 21, 'modello', 'Sollecito per il pacco fermo in giacenza GLS', 'Ogni ora, anche nel weekend: se il cliente non ha risposto all''avviso di giacenza o indirizzo errato entro un giorno lavorativo. Una volta per spedizione, in risposta alla prima mail. Non parte se il pacco è già stato svincolato o è ripartito. Sempre attiva.', 'Al cliente, dalla casella del negozio', null,
   'Il tuo ordine {ordine} è fermo da GLS', 'Ciao {nome},
ti riscriviamo per il tuo ordine {ordine}: il pacco è ancora fermo nel deposito GLS e non abbiamo ricevuto la tua risposta.

{se:rientro_oggi}GLS può rimandarcelo indietro già da oggi: rispondici subito, così diamo le istruzioni al corriere.
{se:rientro_dopo}Da {rientro} GLS può rimandarcelo indietro: rispondici prima di quel giorno.

L''indirizzo di consegna che abbiamo è: {indirizzo}

Rispondi a questa mail scegliendo come vuoi riceverlo:
1. Nuova consegna allo stesso indirizzo, con una telefonata del corriere prima di passare.
2. Consegna a un altro indirizzo, oppure all''indirizzo corretto: scrivici l''indirizzo completo, con frazione, interno e nome sul campanello se servono.
3. Ritiro alla sede GLS della tua zona.

{se:senza_telefono}Scrivici anche un numero di telefono: serve al corriere per avvisarti.

Grazie,
{negozio}', 'Il tuo ordine {ordine} è fermo da GLS', 'Ciao {nome},
ti riscriviamo per il tuo ordine {ordine}: il pacco è ancora fermo nel deposito GLS e non abbiamo ricevuto la tua risposta.

{se:rientro_oggi}GLS può rimandarcelo indietro già da oggi: rispondici subito, così diamo le istruzioni al corriere.
{se:rientro_dopo}Da {rientro} GLS può rimandarcelo indietro: rispondici prima di quel giorno.

L''indirizzo di consegna che abbiamo è: {indirizzo}

Rispondi a questa mail scegliendo come vuoi riceverlo:
1. Nuova consegna allo stesso indirizzo, con una telefonata del corriere prima di passare.
2. Consegna a un altro indirizzo, oppure all''indirizzo corretto: scrivici l''indirizzo completo, con frazione, interno e nome sul campanello se servono.
3. Ritiro alla sede GLS della tua zona.

{se:senza_telefono}Scrivici anche un numero di telefono: serve al corriere per avvisarti.

Grazie,
{negozio}',
   '[{"nome":"nome","descrizione":"nome del cliente"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"indirizzo","descrizione":"indirizzo dell''ordine"},{"nome":"rientro","descrizione":"giorno da cui GLS può rimandare indietro il pacco (es. lunedì 21/12)"},{"nome":"rientro_oggi","descrizione":"condizione: GLS può rimandarlo indietro già da oggi"},{"nome":"rientro_dopo","descrizione":"condizione: il giorno del rientro è nei prossimi giorni"},{"nome":"senza_telefono","descrizione":"condizione: nell''ordine non c''è il telefono"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb)
on conflict (id) do update set gruppo = excluded.gruppo, ordine = excluded.ordine, tipo = excluded.tipo, nome = excluded.nome,
  quando = excluded.quando, a_chi = excluded.a_chi, modo = excluded.modo, variabili = excluded.variabili,
  oggetto_originale = excluded.oggetto_originale, testo_originale = excluded.testo_originale,
  oggetto = case when mail_testi.aggiornato_at is null then excluded.oggetto else mail_testi.oggetto end,
  testo = case when mail_testi.aggiornato_at is null then excluded.testo else mail_testi.testo end;

-- Anche la descrizione del primo avviso dice che c'è il sollecito
update mail_testi set quando = 'Ogni ora, anche nel weekend: quando GLS segna la spedizione «Giacenza in deposito» o «Indirizzo errato». Una volta per spedizione; senza risposta entro un giorno lavorativo parte il sollecito. Sempre attiva.'
 where id = 'giacenza';
