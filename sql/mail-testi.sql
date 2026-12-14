-- Testi delle mail automatiche, modificabili da Centro di controllo → Mail (richiesta di Riccardo 2026-12-12)
--   modello:    il testo della mail. {variabile} prende il valore; se è vuoto la riga sparisce (tranne nome, cliente,
--               ordine, dettagli, consegna, che spariscono da sole); {se:condizione} a inizio riga = riga solo se vale.
--               Le funzioni leggono da qui (_shared/testi-mail.ts); se il testo è vuoto usano quello del codice.
--   istruzioni: le regole che guidano le risposte scritte da Claude (prompt del cervello, cervello/index.ts ISTRUZIONI).
--   *_originale: il testo di partenza, per «Ripristina». File generato: scratchpad gen/genera.mjs (non a mano).

create table if not exists mail_testi (
  id text primary key,
  gruppo text not null,             -- clienti, risposte, gls, istruzioni
  ordine int not null default 0,
  tipo text not null default 'modello' check (tipo in ('modello', 'istruzioni')),
  nome text not null,
  quando text not null default '',
  a_chi text not null default '',
  modo text,                        -- automazioni_impostazioni.nome che la accende/spegne (null = sempre attiva)
  oggetto text not null default '',
  testo text not null default '',
  oggetto_originale text not null default '',
  testo_originale text not null default '',
  variabili jsonb not null default '[]',
  aggiornato_at timestamptz,
  aggiornato_da text
);
alter table mail_testi enable row level security;
drop policy if exists "Staff legge testi mail" on mail_testi;
create policy "Staff legge testi mail" on mail_testi for select to authenticated using (app_is_staff());
drop policy if exists "Admin cambia testi mail" on mail_testi;
create policy "Admin cambia testi mail" on mail_testi for update to authenticated using (app_is_admin()) with check (app_is_admin());
revoke all on mail_testi from anon, authenticated;
grant select, update (oggetto, testo, aggiornato_at, aggiornato_da) on mail_testi to authenticated;

-- Testi di partenza: i testi già cambiati dal team restano, si aggiornano descrizioni e originali
insert into mail_testi (id, gruppo, ordine, tipo, nome, quando, a_chi, modo, oggetto, testo, oggetto_originale, testo_originale, variabili) values
  ('richiesta-dati', 'clienti', 10, 'modello', 'Dati mancanti per spedire', 'Ogni 5 minuti, dalle 8 alle 21, per gli ordini pagati degli ultimi 7 giorni ancora da spedire a cui manca qualcosa: numero civico, CAP, città, provincia, telefono mancante o non valido. Una sola mail per ordine, massimo 20 per giro. Se manca tutto l''indirizzo non parte. Se manca il civico e c''è nell''indirizzo di fatturazione (stessa via e stesso CAP o città), lo scrive su Shopify e la mail non parte.', 'Al cliente, dalla casella del negozio', 'richiesta-dati', 'Ordine {ordine}: ci servono dei dati per spedirlo', 'Ciao {nome},

ti scriviamo per l''ordine {ordine} perché {motivo}

Indirizzo che ci hai lasciato: {indirizzo}

Ci scrivi {cosa_chiediamo}? Appena ci rispondi spediamo. Grazie!

Questa è una mail di sistema generata automaticamente, ma puoi rispondere direttamente qui: la leggiamo noi.

{negozio}', 'Ordine {ordine}: ci servono dei dati per spedirlo', 'Ciao {nome},

ti scriviamo per l''ordine {ordine} perché {motivo}

Indirizzo che ci hai lasciato: {indirizzo}

Ci scrivi {cosa_chiediamo}? Appena ci rispondi spediamo. Grazie!

Questa è una mail di sistema generata automaticamente, ma puoi rispondere direttamente qui: la leggiamo noi.

{negozio}', '[{"nome":"nome","descrizione":"nome del cliente (se manca sparisce: «Ciao {nome},» diventa «Ciao,»)"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"motivo","descrizione":"cosa manca, scritto dal gestionale (una frase, o un elenco se sono più cose)"},{"nome":"indirizzo","descrizione":"indirizzo che ha lasciato (riga tolta se manca tutto l''indirizzo)"},{"nome":"cosa_chiediamo","descrizione":"cosa gli chiediamo, es. «l''indirizzo completo e un numero di telefono»"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('richiesta-dati-promemoria', 'clienti', 11, 'modello', 'Promemoria dati mancanti', '24 ore dopo la richiesta dei dati (anche quella mandata col clic dalla scheda Shop) se il cliente non ha risposto e i dati mancano ancora, dalle 8 alle 21. Se passano altre 24 ore senza risposta nasce il task «Dati mancanti per spedire» per contattarlo a mano.', 'Al cliente, dalla casella del negozio', 'richiesta-dati', 'Promemoria · Ordine {ordine}: ci servono dei dati per spedirlo', 'Ciao {nome},

ti riscriviamo per l''ordine {ordine} perché {motivo}

Indirizzo che ci hai lasciato: {indirizzo}

Ci scrivi {cosa_chiediamo}? Appena ci rispondi spediamo. Grazie!

Questa è una mail di sistema generata automaticamente, ma puoi rispondere direttamente qui: la leggiamo noi.

{negozio}', 'Promemoria · Ordine {ordine}: ci servono dei dati per spedirlo', 'Ciao {nome},

ti riscriviamo per l''ordine {ordine} perché {motivo}

Indirizzo che ci hai lasciato: {indirizzo}

Ci scrivi {cosa_chiediamo}? Appena ci rispondi spediamo. Grazie!

Questa è una mail di sistema generata automaticamente, ma puoi rispondere direttamente qui: la leggiamo noi.

{negozio}', '[{"nome":"nome","descrizione":"nome del cliente (se manca sparisce: «Ciao {nome},» diventa «Ciao,»)"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"motivo","descrizione":"cosa manca"},{"nome":"indirizzo","descrizione":"indirizzo che ha lasciato"},{"nome":"cosa_chiediamo","descrizione":"cosa gli chiediamo"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('giacenza', 'clienti', 20, 'modello', 'Pacco fermo in giacenza GLS', 'Ogni ora, anche nel weekend: quando GLS segna la spedizione «Giacenza in deposito» o «Indirizzo errato». Una volta per spedizione. Sempre attiva.', 'Al cliente, dalla casella del negozio', null, 'Il tuo ordine {ordine} è fermo da GLS', 'Ciao {nome},
il corriere GLS non è riuscito a consegnare il tuo ordine {ordine} e ora il pacco è fermo nel loro deposito.

L''indirizzo di consegna che abbiamo è: {indirizzo}

Sull''etichetta del corriere però risulta: {indirizzo_etichetta}
{se:indirizzo_diverso}Controlla e confermaci l''indirizzo completo, con numero civico, frazione, interno e nome sul campanello.

Rispondi a questa mail scegliendo come vuoi riceverlo:
1. Nuova consegna allo stesso indirizzo, con una telefonata del corriere prima di passare.
2. Consegna a un altro indirizzo, oppure all''indirizzo corretto: scrivici l''indirizzo completo, con frazione, interno e nome sul campanello se servono.
3. Ritiro alla sede GLS della tua zona.

{se:senza_telefono}Scrivici anche un numero di telefono: serve al corriere per avvisarti.

GLS tiene il pacco solo per pochi giorni, poi torna da noi: rispondici appena puoi.

Grazie,
{negozio}', 'Il tuo ordine {ordine} è fermo da GLS', 'Ciao {nome},
il corriere GLS non è riuscito a consegnare il tuo ordine {ordine} e ora il pacco è fermo nel loro deposito.

L''indirizzo di consegna che abbiamo è: {indirizzo}

Sull''etichetta del corriere però risulta: {indirizzo_etichetta}
{se:indirizzo_diverso}Controlla e confermaci l''indirizzo completo, con numero civico, frazione, interno e nome sul campanello.

Rispondi a questa mail scegliendo come vuoi riceverlo:
1. Nuova consegna allo stesso indirizzo, con una telefonata del corriere prima di passare.
2. Consegna a un altro indirizzo, oppure all''indirizzo corretto: scrivici l''indirizzo completo, con frazione, interno e nome sul campanello se servono.
3. Ritiro alla sede GLS della tua zona.

{se:senza_telefono}Scrivici anche un numero di telefono: serve al corriere per avvisarti.

GLS tiene il pacco solo per pochi giorni, poi torna da noi: rispondici appena puoi.

Grazie,
{negozio}', '[{"nome":"nome","descrizione":"nome del cliente (se manca sparisce: «Ciao {nome},» diventa «Ciao,»)"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"indirizzo","descrizione":"indirizzo di consegna dell''ordine"},{"nome":"indirizzo_etichetta","descrizione":"indirizzo sull''etichetta GLS, solo se è diverso da quello dell''ordine"},{"nome":"se:indirizzo_diverso","descrizione":"riga solo se l''indirizzo dell''etichetta è diverso"},{"nome":"se:senza_telefono","descrizione":"riga solo se nell''ordine non c''è il telefono"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('avviso-in-consegna', 'clienti', 30, 'modello', 'Oggi ti arriva il pacco', 'Ogni 15 minuti, dalle 7 alle 17: quando GLS segna il pacco «in consegna oggi» (evento 905). Una volta per spedizione.', 'Al cliente, dalla casella del negozio', 'avviso-in-consegna', 'Oggi ti arriva l''ordine {ordine}', 'Ciao {nome},
oggi il corriere GLS consegna il tuo ordine {ordine}.

Puoi seguire la consegna qua:
{tracking}
{link}

Grazie,
{negozio}', 'Oggi ti arriva l''ordine {ordine}', 'Ciao {nome},
oggi il corriere GLS consegna il tuo ordine {ordine}.

Puoi seguire la consegna qua:
{tracking}
{link}

Grazie,
{negozio}', '[{"nome":"nome","descrizione":"nome del cliente (se manca sparisce: «Ciao {nome},» diventa «Ciao,»)"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"link","descrizione":"link del tracking (riga tolta se non c''è)"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('avviso-mancata', 'clienti', 31, 'modello', 'Il corriere non ti ha trovato', 'Ogni 15 minuti, dalle 8 alle 20: quando GLS segna una consegna non riuscita nelle ultime 36 ore: destinatario assente (evento 1), non consegnato oggi (77), chiuso per turno (8). Una volta per spedizione.', 'Al cliente, dalla casella del negozio', 'avviso-mancata', 'Il corriere non è riuscito a consegnare l''ordine {ordine}', 'Ciao {nome},
oggi il corriere GLS è passato per consegnare il tuo ordine {ordine}, ma non è riuscito a consegnarlo.

{se:da_prenotare}GLS ti ha mandato una mail o un SMS per prenotare la nuova consegna: prenotala entro 3 giorni lavorativi, così il pacco non va in giacenza.
{se:chiuso}Il corriere ha trovato chiuso: riproverà il giorno lavorativo successivo.
{se:altro_motivo}Il corriere riproverà il primo giorno lavorativo disponibile.

Se vuoi darci indicazioni per il corriere (citofono, interno, nome sul campanello, orari in cui sei a casa), rispondi a questa mail.

Puoi seguire la spedizione qua:
{tracking}
{link}

Grazie,
{negozio}', 'Il corriere non è riuscito a consegnare l''ordine {ordine}', 'Ciao {nome},
oggi il corriere GLS è passato per consegnare il tuo ordine {ordine}, ma non è riuscito a consegnarlo.

{se:da_prenotare}GLS ti ha mandato una mail o un SMS per prenotare la nuova consegna: prenotala entro 3 giorni lavorativi, così il pacco non va in giacenza.
{se:chiuso}Il corriere ha trovato chiuso: riproverà il giorno lavorativo successivo.
{se:altro_motivo}Il corriere riproverà il primo giorno lavorativo disponibile.

Se vuoi darci indicazioni per il corriere (citofono, interno, nome sul campanello, orari in cui sei a casa), rispondi a questa mail.

Puoi seguire la spedizione qua:
{tracking}
{link}

Grazie,
{negozio}', '[{"nome":"nome","descrizione":"nome del cliente (se manca sparisce: «Ciao {nome},» diventa «Ciao,»)"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"se:da_prenotare","descrizione":"riga solo per «destinatario assente» (GLS gli manda la mail per prenotare)"},{"nome":"se:chiuso","descrizione":"riga solo per «chiuso per turno»"},{"nome":"se:altro_motivo","descrizione":"riga per gli altri casi"},{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"link","descrizione":"link del tracking (riga tolta se non c''è)"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('avviso-gls-point', 'clienti', 32, 'modello', 'Il pacco ti aspetta al GLS Point', 'Ogni 15 minuti, dalle 8 alle 20: quando GLS lascia il pacco a un GLS Point (evento 80), entro 4 giorni dall''evento. Una volta per spedizione.', 'Al cliente, dalla casella del negozio', 'avviso-gls-point', 'Il tuo ordine {ordine} ti aspetta al GLS Point', 'Ciao {nome},
il tuo ordine {ordine} è disponibile per il ritiro presso il GLS Point:
{punto}

Ritiralo appena puoi: dopo alcuni giorni il pacco non è più disponibile al punto e torna indietro.

Lo trovi anche qua:
{tracking}
{link}

Grazie,
{negozio}', 'Il tuo ordine {ordine} ti aspetta al GLS Point', 'Ciao {nome},
il tuo ordine {ordine} è disponibile per il ritiro presso il GLS Point:
{punto}

Ritiralo appena puoi: dopo alcuni giorni il pacco non è più disponibile al punto e torna indietro.

Lo trovi anche qua:
{tracking}
{link}

Grazie,
{negozio}', '[{"nome":"nome","descrizione":"nome del cliente (se manca sparisce: «Ciao {nome},» diventa «Ciao,»)"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"punto","descrizione":"nome e indirizzo del GLS Point, su due righe"},{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"link","descrizione":"link del tracking (riga tolta se non c''è)"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('avviso-fermo', 'clienti', 33, 'modello', 'Il pacco è fermo', 'Ogni 15 minuti, dalle 8 alle 20: quando una spedizione in viaggio non ha nessuna scansione GLS nuova da 3 giorni lavorativi (escluse le etichette LU86 mai ritirate). Una volta per spedizione.', 'Al cliente, dalla casella del negozio', 'avviso-fermo', 'Aggiornamento sulla spedizione dell''ordine {ordine}', 'Ciao {nome},
ti scriviamo perché il pacco del tuo ordine {ordine} risulta fermo sul tracking GLS da qualche giorno: l''ultimo aggiornamento è di {ultimo_aggiornamento}.

Lo stiamo seguendo e ti scriviamo appena si muove. Puoi controllare anche tu qua:
{tracking}
{link}

Grazie,
{negozio}', 'Aggiornamento sulla spedizione dell''ordine {ordine}', 'Ciao {nome},
ti scriviamo perché il pacco del tuo ordine {ordine} risulta fermo sul tracking GLS da qualche giorno: l''ultimo aggiornamento è di {ultimo_aggiornamento}.

Lo stiamo seguendo e ti scriviamo appena si muove. Puoi controllare anche tu qua:
{tracking}
{link}

Grazie,
{negozio}', '[{"nome":"nome","descrizione":"nome del cliente (se manca sparisce: «Ciao {nome},» diventa «Ciao,»)"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"ultimo_aggiornamento","descrizione":"giorno dell''ultima scansione, es. «giovedì 10 dicembre»"},{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"link","descrizione":"link del tracking (riga tolta se non c''è)"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('avviso-consegna-terzi', 'clienti', 34, 'modello', 'Consegnato a un''altra persona', 'Il giorno dopo la consegna, dalle 9 alle 20: solo se GLS l''ha consegnato con la firma di un altro nome, o l''ha lasciato a un punto di ritiro. Una volta per spedizione.', 'Al cliente, dalla casella del negozio', 'avviso-consegna-terzi', 'Il tuo ordine {ordine} è stato consegnato', 'Ciao {nome},
{se:punto_ritiro}GLS ci segnala che {data_consegna} ha lasciato il tuo ordine {ordine} presso: {firma}.
{se:firmato_da_altri}GLS ci segnala che {data_consegna} ha consegnato il tuo ordine {ordine}, con la firma di: {firma}.

{se:punto_ritiro}Puoi ritirarlo lì.
{se:firmato_da_altri}Se non l''hai ancora ricevuto, controlla presso vicini, familiari o portineria.
Se non lo trovi, rispondi a questa mail e ti aiutiamo.

Grazie,
{negozio}', 'Il tuo ordine {ordine} è stato consegnato', 'Ciao {nome},
{se:punto_ritiro}GLS ci segnala che {data_consegna} ha lasciato il tuo ordine {ordine} presso: {firma}.
{se:firmato_da_altri}GLS ci segnala che {data_consegna} ha consegnato il tuo ordine {ordine}, con la firma di: {firma}.

{se:punto_ritiro}Puoi ritirarlo lì.
{se:firmato_da_altri}Se non l''hai ancora ricevuto, controlla presso vicini, familiari o portineria.
Se non lo trovi, rispondi a questa mail e ti aiutiamo.

Grazie,
{negozio}', '[{"nome":"nome","descrizione":"nome del cliente (se manca sparisce: «Ciao {nome},» diventa «Ciao,»)"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"data_consegna","descrizione":"giorno della consegna"},{"nome":"firma","descrizione":"chi ha firmato, o il punto di ritiro, come lo scrive GLS"},{"nome":"se:punto_ritiro","descrizione":"riga solo se è a un punto di ritiro"},{"nome":"se:firmato_da_altri","descrizione":"riga solo se ha firmato un''altra persona"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('ordine-partito', 'risposte', 10, 'modello', 'Ordine partito (dopo «dov''è il mio ordine?»)', 'Quando un cliente ha chiesto dov''è l''ordine mentre era ancora da spedire e nessuno gli ha ancora risposto: appena l''ordine parte gli risponde nella stessa conversazione col tracking. Solo per le mail «Stato ordine» con un solo ordine suo, spedito dopo la sua mail, entro 14 giorni. Sempre attiva.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', '{saluto}
{se:tu}l''ordine è in viaggio, puoi seguire la spedizione qua: {tracking}
{se:lei}l''ordine è in viaggio, può seguire la spedizione qua: {tracking}
{link}', '', '{saluto}
{se:tu}l''ordine è in viaggio, puoi seguire la spedizione qua: {tracking}
{se:lei}l''ordine è in viaggio, può seguire la spedizione qua: {tracking}
{link}', '[{"nome":"saluto","descrizione":"«Ciao Nome,» se il cliente dà del tu, altrimenti «Buongiorno,»"},{"nome":"se:tu","descrizione":"riga col tu"},{"nome":"se:lei","descrizione":"riga col lei"},{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"link","descrizione":"link del tracking (riga tolta se non c''è)"}]'::jsonb),
  ('conferma-indirizzo', 'risposte', 20, 'modello', 'Indirizzo cambiato', 'Quando il cliente chiede solo di cambiare l''indirizzo e il cervello lo cambia da solo su Shopify (mail dall''email dell''ordine, un solo ordine non spedito; senza la verifica del server di posta solo nella stessa città e CAP): la conferma parte subito nella stessa conversazione. Se l''ordine era già stampato nasce il task urgente «RISTAMPARE DDT» e la conferma parte quando quel task è chiuso. Se il cambio lo fa una persona resta come bozza nel task «Conferma al cliente». Solo per i clienti che scrivono in italiano.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Buongiorno {cliente},

le confermiamo che abbiamo aggiornato l''indirizzo di spedizione del suo ordine {ordine}:

{indirizzo}

Grazie e buona giornata,
{negozio}', '', 'Buongiorno {cliente},

le confermiamo che abbiamo aggiornato l''indirizzo di spedizione del suo ordine {ordine}:

{indirizzo}

Grazie e buona giornata,
{negozio}', '[{"nome":"cliente","descrizione":"nome e cognome del cliente"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"indirizzo","descrizione":"il nuovo indirizzo, come è ora su Shopify"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('ordine-non-trovato', 'risposte', 25, 'modello', 'Non troviamo il tuo ordine', 'Quando un cliente scrive di un suo ordine (stato, problema, modifica, reso) e il cervello non lo trova né con l''email né con nome, telefono, città o CAP: chiede numero d''ordine, nome e cognome nella stessa conversazione. Solo in italiano. Quando il cliente risponde coi dati, la sua mail torna al cervello che trova l''ordine e risponde; se riscrive senza dati parte «Non troviamo il tuo ordine: passa allo staff».', 'Al cliente, in risposta alla sua mail, firma del negozio', 'ordine-non-trovato', '', '{saluto}
{se:tu}non troviamo l''ordine di cui ci scrivi: forse l''hai fatto con un''altra email o a un altro nome.
{se:tu}Ci mandi il numero dell''ordine (lo trovi nella mail di conferma) e il nome e cognome con cui l''hai fatto? Appena ci rispondi lo controlliamo.
{se:lei}non troviamo l''ordine di cui ci scrive: forse l''ha fatto con un''altra email o a un altro nome.
{se:lei}Ci può mandare il numero dell''ordine (lo trova nella mail di conferma) e il nome e cognome con cui l''ha fatto? Appena ci risponde lo controlliamo.

A presto,
{negozio}', '', '{saluto}
{se:tu}non troviamo l''ordine di cui ci scrivi: forse l''hai fatto con un''altra email o a un altro nome.
{se:tu}Ci mandi il numero dell''ordine (lo trovi nella mail di conferma) e il nome e cognome con cui l''hai fatto? Appena ci rispondi lo controlliamo.
{se:lei}non troviamo l''ordine di cui ci scrive: forse l''ha fatto con un''altra email o a un altro nome.
{se:lei}Ci può mandare il numero dell''ordine (lo trova nella mail di conferma) e il nome e cognome con cui l''ha fatto? Appena ci risponde lo controlliamo.

A presto,
{negozio}', '[{"nome":"saluto","descrizione":"«Ciao Nome,» se il cliente dà del tu, altrimenti «Buongiorno,»"},{"nome":"se:tu","descrizione":"riga col tu"},{"nome":"se:lei","descrizione":"riga col lei"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('ordine-non-trovato-staff', 'risposte', 26, 'modello', 'Non troviamo il tuo ordine: passa allo staff', 'Quando il cliente, dopo la mail «Non troviamo il tuo ordine», riscrive entro 7 giorni senza dare numero d''ordine o nome e cognome (l''ordine ancora non si trova): gli diciamo che senza quei dati non possiamo aiutarlo e che la mail passa a una persona dello staff. Il task resta aperto per lo staff; dopo questa non partono altre mail automatiche su quell''ordine.', 'Al cliente, in risposta alla sua mail, firma del negozio', 'ordine-non-trovato', '', '{saluto}
{se:tu}con le informazioni che hai fornito non riusciamo a collegare la tua richiesta a nessun ordine, quindi non siamo in grado di aiutarti.
{se:tu}La tua mail passa a una persona dello staff di {negozio}, che ti risponde appena possibile.
{se:lei}con le informazioni che ha fornito non riusciamo a collegare la sua richiesta a nessun ordine, quindi non siamo in grado di aiutarla.
{se:lei}La sua mail passa a una persona dello staff di {negozio}, che le risponde appena possibile.

A presto,
{negozio}', '', '{saluto}
{se:tu}con le informazioni che hai fornito non riusciamo a collegare la tua richiesta a nessun ordine, quindi non siamo in grado di aiutarti.
{se:tu}La tua mail passa a una persona dello staff di {negozio}, che ti risponde appena possibile.
{se:lei}con le informazioni che ha fornito non riusciamo a collegare la sua richiesta a nessun ordine, quindi non siamo in grado di aiutarla.
{se:lei}La sua mail passa a una persona dello staff di {negozio}, che le risponde appena possibile.

A presto,
{negozio}', '[{"nome":"saluto","descrizione":"«Ciao Nome,» se il cliente dà del tu, altrimenti «Buongiorno,»"},{"nome":"se:tu","descrizione":"riga col tu"},{"nome":"se:lei","descrizione":"riga col lei"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('dati-discordanti', 'risposte', 27, 'modello', 'Cambio taglia o colore: dati discordanti', 'Quando un cliente chiede di cambiare taglia o colore di un ordine ma né la sua email né il suo nome e cognome coincidono con quelli dell''ordine: la richiesta non si prende in carico. Solo in italiano. Quando il cliente risponde, la sua mail torna al cervello.', 'Al cliente, in risposta alla sua mail, firma del negozio', 'cambio-articolo', '', '{saluto}
{se:tu}non possiamo prendere in carico la tua richiesta perché i dati che ci hai dato (email e nome) non corrispondono a quelli dell''ordine.
{se:lei}non possiamo prendere in carico la sua richiesta perché i dati che ci ha dato (email e nome) non corrispondono a quelli dell''ordine.

A presto,
{negozio}', '', '{saluto}
{se:tu}non possiamo prendere in carico la tua richiesta perché i dati che ci hai dato (email e nome) non corrispondono a quelli dell''ordine.
{se:lei}non possiamo prendere in carico la sua richiesta perché i dati che ci ha dato (email e nome) non corrispondono a quelli dell''ordine.

A presto,
{negozio}', '[{"nome":"saluto","descrizione":"«Ciao Nome,» se il cliente dà del tu, altrimenti «Buongiorno,»"},{"nome":"se:tu","descrizione":"riga col tu"},{"nome":"se:lei","descrizione":"riga col lei"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('conferma-ordine-cambio', 'risposte', 28, 'modello', 'Cambio taglia o colore: conferma dell''ordine', 'Quando un cliente chiede di cambiare taglia o colore e coincide solo il cognome dell''ordine (email e nome diversi): prima del cambio gli chiediamo di confermare che l''ordine è quello, con i prodotti. Solo in italiano, una volta per ordine: quando risponde «sì» il cambio va avanti e quell''ordine resta confermato per lui.', 'Al cliente, in risposta alla sua mail, firma del negozio', 'cambio-articolo', '', '{saluto}
{se:tu}prima di cambiare l''articolo ci confermi che l''ordine è il {ordine}, con questi prodotti?
{se:lei}prima di cambiare l''articolo ci conferma che l''ordine è il {ordine}, con questi prodotti?
{articoli}

{se:tu}Rispondi a questa mail con un «sì» e procediamo col cambio.
{se:lei}Risponda a questa mail con un «sì» e procediamo col cambio.

A presto,
{negozio}', '', '{saluto}
{se:tu}prima di cambiare l''articolo ci confermi che l''ordine è il {ordine}, con questi prodotti?
{se:lei}prima di cambiare l''articolo ci conferma che l''ordine è il {ordine}, con questi prodotti?
{articoli}

{se:tu}Rispondi a questa mail con un «sì» e procediamo col cambio.
{se:lei}Risponda a questa mail con un «sì» e procediamo col cambio.

A presto,
{negozio}', '[{"nome":"saluto","descrizione":"«Ciao Nome,» se il cliente dà del tu, altrimenti «Buongiorno,»"},{"nome":"se:tu","descrizione":"riga col tu"},{"nome":"se:lei","descrizione":"riga col lei"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"articoli","descrizione":"prodotti dell''ordine, uno per riga"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('disconoscimento-conferma', 'risposte', 30, 'modello', 'Modulo di disconoscimento ricevuto', 'Quando il cliente carica il modulo di disconoscimento firmato (dal link della sua pratica in Resi e reclami), subito dopo l''invio del modulo a GLS. Sempre attiva.', 'Al cliente, dalla casella del negozio', null, 'Il tuo ordine {ordine}', 'Ciao {nome},
abbiamo ricevuto il modulo firmato per la spedizione {tracking} e l''abbiamo inviato a GLS per aprire la verifica sulla consegna.
Intanto prepariamo di nuovo il tuo ordine {ordine}: ti scriviamo il nuovo tracking appena parte.

A presto,
{negozio}', 'Il tuo ordine {ordine}', 'Ciao {nome},
abbiamo ricevuto il modulo firmato per la spedizione {tracking} e l''abbiamo inviato a GLS per aprire la verifica sulla consegna.
Intanto prepariamo di nuovo il tuo ordine {ordine}: ti scriviamo il nuovo tracking appena parte.

A presto,
{negozio}', '[{"nome":"nome","descrizione":"nome del cliente (se manca sparisce: «Ciao {nome},» diventa «Ciao,»)"},{"nome":"tracking","descrizione":"spedizione contestata"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"negozio","descrizione":"nome del negozio (firma)"}]'::jsonb),
  ('gls-correzione', 'gls', 10, 'modello', 'Correzione indirizzo a GLS', 'Quando un cliente corregge l''indirizzo di un ordine già spedito e in viaggio: il cervello la manda subito, una volta per tracking, se la mail arriva dall''email dell''ordine e l''indirizzo nuovo è completo. Sempre attiva.', 'A GLS Lucca (lucca@gls-italy.com), da riccardo@tcfactory.it', null, 'Correzione indirizzo - Spedizione {tracking} - ordine {ordine} - {cliente}', 'Buongiorno,
per la spedizione {tracking} (ordine {ordine}) destinata a {cliente} vi chiediamo di correggere l''indirizzo di consegna.

Indirizzo corretto:
{indirizzo_corretto}
Telefono: {telefono}

Indirizzo sull''etichetta: {indirizzo_etichetta}

Grazie per la collaborazione.', 'Correzione indirizzo - Spedizione {tracking} - ordine {ordine} - {cliente}', 'Buongiorno,
per la spedizione {tracking} (ordine {ordine}) destinata a {cliente} vi chiediamo di correggere l''indirizzo di consegna.

Indirizzo corretto:
{indirizzo_corretto}
Telefono: {telefono}

Indirizzo sull''etichetta: {indirizzo_etichetta}

Grazie per la collaborazione.', '[{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"cliente","descrizione":"destinatario"},{"nome":"indirizzo_corretto","descrizione":"nome e indirizzo nuovo, su più righe"},{"nome":"telefono","descrizione":"telefono del cliente (riga tolta se manca)"},{"nome":"indirizzo_etichetta","descrizione":"indirizzo sull''etichetta"}]'::jsonb),
  ('gls-rietichettata', 'gls', 20, 'modello', 'Pacco LU86 senza scansioni', 'Quando una spedizione con etichetta LU86 non ha nessuna scansione GLS da 2 a 10 giorni lavorativi dalla spedizione: chiede a GLS se è stata ritirata e il nuovo numero, se l''hanno rietichettata. Una volta per spedizione. Sempre attiva.', 'A GLS Lucca (lucca@gls-italy.com), da riccardo@tcfactory.it', null, 'Verifica ritiro - Spedizione {tracking} - ordine {ordine} - {cliente}', 'Buongiorno,
siamo il mittente della spedizione {tracking}{dettagli}: sul tracking non risulta ancora nessuna scansione.

Potete verificare se il pacco è stato ritirato? Se è stato rietichettato con un altro numero, ci indicate il nuovo numero di spedizione?

Grazie per la collaborazione.', 'Verifica ritiro - Spedizione {tracking} - ordine {ordine} - {cliente}', 'Buongiorno,
siamo il mittente della spedizione {tracking}{dettagli}: sul tracking non risulta ancora nessuna scansione.

Potete verificare se il pacco è stato ritirato? Se è stato rietichettato con un altro numero, ci indicate il nuovo numero di spedizione?

Grazie per la collaborazione.', '[{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"cliente","descrizione":"destinatario"},{"nome":"dettagli","descrizione":"ordine, destinatario e giorno dell''etichetta, tra parentesi (sparisce se mancano)"}]'::jsonb),
  ('gls-disconoscimento', 'gls', 30, 'modello', 'Disconoscimento firma a GLS', 'Quando il cliente carica il modulo di disconoscimento firmato e il documento d''identità: partono a GLS in allegato e la pratica diventa «da rispedire». Sempre attiva.', 'A GLS Lucca (lucca@gls-italy.com), da riccardo@tcfactory.it, con modulo e documento in allegato', null, 'Disconoscimento firma - Spedizione {tracking} - rif. {ordine} - {cliente}', 'Buongiorno,
il destinatario della spedizione {tracking}{dettagli}, risulta consegnata{consegna}, ma dichiara di non aver ricevuto la merce e disconosce la firma.

In allegato la dichiarazione autografa di disconoscimento firma e il documento d''identità del destinatario.
Vi chiediamo di aprire la pratica e di farci sapere l''esito.

Grazie,', 'Disconoscimento firma - Spedizione {tracking} - rif. {ordine} - {cliente}', 'Buongiorno,
il destinatario della spedizione {tracking}{dettagli}, risulta consegnata{consegna}, ma dichiara di non aver ricevuto la merce e disconosce la firma.

In allegato la dichiarazione autografa di disconoscimento firma e il documento d''identità del destinatario.
Vi chiediamo di aprire la pratica e di farci sapere l''esito.

Grazie,', '[{"nome":"tracking","descrizione":"numero di spedizione GLS"},{"nome":"ordine","descrizione":"numero dell''ordine"},{"nome":"cliente","descrizione":"destinatario"},{"nome":"dettagli","descrizione":"riferimento, destinatario e indirizzo"},{"nome":"consegna","descrizione":"quando GLS l''ha consegnato e con quale firma"}]'::jsonb),
  ('tono', 'istruzioni', 5, 'istruzioni', 'Tono di tutte le risposte', 'Vale per ogni bozza e risposta scritta da Claude.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', '- Scrivi come una persona del negozio che risponde a un cliente: frasi normali, dirette, come in una mail tra persone. Rispondi subito alla domanda, nella prima frase dopo il saluto.
- In italiano dai del tu, come nelle nostre altre mail ("Ciao Marco,"). Se il cliente dà del lei, usa il lei ("Buongiorno Marco,"). Nelle altre lingue usa il registro del cliente.
- Breve: di solito 2-4 frasi. Niente riassunti della domanda del cliente, niente elenchi se non servono.
- Mai frasi da modulo o da call center: "Riguardo alla sua domanda", "In merito alla sua richiesta", "Grazie per averci scritto!", "Gentile cliente", "Restiamo a disposizione per qualsiasi altra informazione", "Non esiti a contattarci", "Speriamo di esserle stati utili", "Cordiali saluti". Chiudi con una frase semplice se serve ("Se hai altre domande scrivici pure.") oppure direttamente con la firma, preceduta da "Grazie," o "A presto,".
- Esempio sbagliato: "Salve Marco, grazie per averci scritto! Riguardo alla sua domanda: spediamo in Germania. Restiamo a disposizione per qualsiasi altra informazione. Un saluto, Asteroidi Store"
  Esempio giusto: "Ciao Marco, sì, spediamo anche in Germania: le spese le vedi al checkout inserendo l''indirizzo. A presto, Asteroidi Store"
  (L''esempio mostra solo il tono: i dati veri, come paesi e costi di spedizione, prendili sempre dalla conoscenza del negozio.)', '', '- Scrivi come una persona del negozio che risponde a un cliente: frasi normali, dirette, come in una mail tra persone. Rispondi subito alla domanda, nella prima frase dopo il saluto.
- In italiano dai del tu, come nelle nostre altre mail ("Ciao Marco,"). Se il cliente dà del lei, usa il lei ("Buongiorno Marco,"). Nelle altre lingue usa il registro del cliente.
- Breve: di solito 2-4 frasi. Niente riassunti della domanda del cliente, niente elenchi se non servono.
- Mai frasi da modulo o da call center: "Riguardo alla sua domanda", "In merito alla sua richiesta", "Grazie per averci scritto!", "Gentile cliente", "Restiamo a disposizione per qualsiasi altra informazione", "Non esiti a contattarci", "Speriamo di esserle stati utili", "Cordiali saluti". Chiudi con una frase semplice se serve ("Se hai altre domande scrivici pure.") oppure direttamente con la firma, preceduta da "Grazie," o "A presto,".
- Esempio sbagliato: "Salve Marco, grazie per averci scritto! Riguardo alla sua domanda: spediamo in Germania. Restiamo a disposizione per qualsiasi altra informazione. Un saluto, Asteroidi Store"
  Esempio giusto: "Ciao Marco, sì, spediamo anche in Germania: le spese le vedi al checkout inserendo l''indirizzo. A presto, Asteroidi Store"
  (L''esempio mostra solo il tono: i dati veri, come paesi e costi di spedizione, prendili sempre dalla conoscenza del negozio.)', '[]'::jsonb),
  ('risposta-in-viaggio', 'istruzioni', 10, 'istruzioni', '«Dov''è il mio ordine?» con l''ordine in viaggio', 'Mail «Stato ordine» con l''ordine spedito e in viaggio, senza problemi. Parte da sola se: nessun dubbio di Claude, nessun rimborso chiesto, ordini del mittente (o un solo ordine trovato col suo nome o telefono, e la risposta non ne rivela i dati), nessuna risposta automatica allo stesso cliente nelle 24 ore prima, spedizione senza problemi, al massimo 40 al giorno. Altrimenti resta bozza nel task.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Se il cliente chiede dov''è l''ordine (o quando arriva) e l''ordine del mittente è spedito e in viaggio, senza problemi di consegna, rispondi solo così, senza altre frasi e senza farne un dubbio: "Buongiorno,
l''ordine è in viaggio, può seguire la spedizione qua: NUMERO
URL" e poi la firma (col "tu": "Ciao Nome,
l''ordine è in viaggio, puoi seguire la spedizione qua: NUMERO
URL"). NUMERO e URL sono il numero e l''"url" del tracking. Se l''ordine ha "consegna_tipica", dopo l''URL aggiungi su una riga a sé la stima di consegna nella sua provincia e la frase sulle festività (vedi sotto): sono le uniche frasi in più ammesse.', '', 'Se il cliente chiede dov''è l''ordine (o quando arriva) e l''ordine del mittente è spedito e in viaggio, senza problemi di consegna, rispondi solo così, senza altre frasi e senza farne un dubbio: "Buongiorno,
l''ordine è in viaggio, può seguire la spedizione qua: NUMERO
URL" e poi la firma (col "tu": "Ciao Nome,
l''ordine è in viaggio, puoi seguire la spedizione qua: NUMERO
URL"). NUMERO e URL sono il numero e l''"url" del tracking. Se l''ordine ha "consegna_tipica", dopo l''URL aggiungi su una riga a sé la stima di consegna nella sua provincia e la frase sulle festività (vedi sotto): sono le uniche frasi in più ammesse.', '[]'::jsonb),
  ('risposta-in-preparazione', 'istruzioni', 20, 'istruzioni', 'Ordine in preparazione, entro i tempi', 'Mail «Stato ordine» con l''ordine pagato, non spedito, entro i giorni di preparazione del negozio. Parte da sola se: nessun dubbio di Claude, nessun rimborso chiesto, ordini del mittente (o un solo ordine trovato col suo nome o telefono, e la risposta non ne rivela i dati), nessuna risposta automatica allo stesso cliente nelle 24 ore prima, spedizione senza problemi, al massimo 40 al giorno. Altrimenti resta bozza nel task.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Per un ordine pagato, non spedito ed entro i tempi, dì al cliente che è in preparazione e quando parte secondo i tempi del negozio, contati in giorni lavorativi dalla data dell''ordine; poi i tempi di consegna.', '', 'Per un ordine pagato, non spedito ed entro i tempi, dì al cliente che è in preparazione e quando parte secondo i tempi del negozio, contati in giorni lavorativi dalla data dell''ordine; poi i tempi di consegna.', '[]'::jsonb),
  ('risposta-ritardo', 'istruzioni', 30, 'istruzioni', 'Ordine in ritardo', 'Mail «Stato ordine» o «Problema con un ordine» con l''ordine oltre i giorni di preparazione. Claude chiede scusa, spiega il periodo e dà la stima dalla coda di evasione (ordini del suo giorno partiti, ordini davanti, ritmo degli ultimi 5 giorni lavorativi, taglio delle 14:30). Se l''ordine è stato saltato (il suo giorno è partito e si va avanti con quelli dopo) va sempre a una persona. Parte da sola se: nessun dubbio di Claude, nessun rimborso chiesto, ordini del mittente (o un solo ordine trovato col suo nome o telefono, e la risposta non ne rivela i dati), nessuna risposta automatica allo stesso cliente nelle 24 ore prima, spedizione senza problemi, al massimo 40 al giorno. Altrimenti resta bozza nel task.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Ordine in ritardo (pagato, non spedito, "oltre_i_tempi": true, con "coda_evasione" e posizione diversa da "saltato"): inizia chiedendo scusa per l''attesa, in modo semplice. Spiega il motivo vero dai dati, in una frase: se "coda_evasione.periodo" non è vuoto è un periodo con tanti ordini (nominalo: per esempio le settimane prima di Natale o dopo il Black Friday); se "ordini_ultimi_7_giorni" è molto sopra "media_7_giorni_mese_prima" stiamo ricevendo molti più ordini del solito. Poi dai la stima in base alla posizione: "indietro" (gli ordini del suo giorno non sono ancora partiti) → scrivi "siamo un po'' indietro rispetto ai tempi di evasione standard di 1/2 giorni", partirà indicativamente entro "partenza_stimata"; "in_corso" (stiamo spedendo proprio gli ordini del suo giorno) → partirà a breve, nei prossimi giorni lavorativi, indicativamente entro "partenza_stimata"; "quasi" (quasi tutti gli ordini del suo giorno sono partiti) → partirà a brevissimo, indicativamente entro "partenza_stimata". Le spedizioni partono verso le 14:30: se "oggi_dopo_le_13_30" è true non dire che parte oggi. Scrivi la data come giorno della settimana e data ("lunedì 14 dicembre"), sempre come stima ("indicativamente", "contiamo di"), mai come promessa. Non citare mai i numeri della coda (ordini davanti, ritmo, percentuali). Non è un dubbio.', '', 'Ordine in ritardo (pagato, non spedito, "oltre_i_tempi": true, con "coda_evasione" e posizione diversa da "saltato"): inizia chiedendo scusa per l''attesa, in modo semplice. Spiega il motivo vero dai dati, in una frase: se "coda_evasione.periodo" non è vuoto è un periodo con tanti ordini (nominalo: per esempio le settimane prima di Natale o dopo il Black Friday); se "ordini_ultimi_7_giorni" è molto sopra "media_7_giorni_mese_prima" stiamo ricevendo molti più ordini del solito. Poi dai la stima in base alla posizione: "indietro" (gli ordini del suo giorno non sono ancora partiti) → scrivi "siamo un po'' indietro rispetto ai tempi di evasione standard di 1/2 giorni", partirà indicativamente entro "partenza_stimata"; "in_corso" (stiamo spedendo proprio gli ordini del suo giorno) → partirà a breve, nei prossimi giorni lavorativi, indicativamente entro "partenza_stimata"; "quasi" (quasi tutti gli ordini del suo giorno sono partiti) → partirà a brevissimo, indicativamente entro "partenza_stimata". Le spedizioni partono verso le 14:30: se "oggi_dopo_le_13_30" è true non dire che parte oggi. Scrivi la data come giorno della settimana e data ("lunedì 14 dicembre"), sempre come stima ("indicativamente", "contiamo di"), mai come promessa. Non citare mai i numeri della coda (ordini davanti, ritmo, percentuali). Non è un dubbio.', '[]'::jsonb),
  ('risposta-tempi-consegna', 'istruzioni', 40, 'istruzioni', 'Tempi di consegna per provincia', 'Si aggiunge alle risposte quando l''ordine non è ancora consegnato: stima misurata sulle nostre spedizioni GLS degli ultimi 90 giorni.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Tempi di consegna per provincia: se l''ordine ha "consegna_tipica" (misurata sulle nostre spedizioni GLS degli ultimi 90 giorni verso quella provincia; se le consegne lì sono poche anche verso le province vicine, in "misurata_anche_su": al cliente scrivi comunque la sua provincia) e non è ancora consegnato, quando parli di quando arriva usala al posto dei tempi generici: "di solito a PROVINCIA arriva in DA-A giorni lavorativi dalla partenza" (se DA e A sono uguali: "in DA giorni lavorativi"; 1 giorno: "il giorno lavorativo dopo la partenza"). È una stima, mai una data precisa e mai una promessa. Nella risposta breve per un ordine in viaggio aggiungi questa frase su una riga a sé, dopo il link del tracking. Senza "consegna_tipica" usa i tempi del negozio come sempre. Se la spedizione ha un problema (giacenza, indirizzo errato, consegna non riuscita, LU86 senza scansioni) non dare la stima.', '', 'Tempi di consegna per provincia: se l''ordine ha "consegna_tipica" (misurata sulle nostre spedizioni GLS degli ultimi 90 giorni verso quella provincia; se le consegne lì sono poche anche verso le province vicine, in "misurata_anche_su": al cliente scrivi comunque la sua provincia) e non è ancora consegnato, quando parli di quando arriva usala al posto dei tempi generici: "di solito a PROVINCIA arriva in DA-A giorni lavorativi dalla partenza" (se DA e A sono uguali: "in DA giorni lavorativi"; 1 giorno: "il giorno lavorativo dopo la partenza"). È una stima, mai una data precisa e mai una promessa. Nella risposta breve per un ordine in viaggio aggiungi questa frase su una riga a sé, dopo il link del tracking. Senza "consegna_tipica" usa i tempi del negozio come sempre. Se la spedizione ha un problema (giacenza, indirizzo errato, consegna non riuscita, LU86 senza scansioni) non dare la stima.', '[]'::jsonb),
  ('frase-festivita', 'istruzioni', 50, 'istruzioni', 'Frase sulle festività', 'Si aggiunge ogni volta che Claude dà i tempi di preparazione o di consegna.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Ogni volta che dai i tempi di preparazione o di consegna (anche in generale, senza un ordine), aggiungi subito dopo una frase breve: in periodi particolari, come le festività, i tempi di evasione e di consegna potrebbero allungarsi leggermente (col "tu" o col "lei" come il resto della mail).', '', 'Ogni volta che dai i tempi di preparazione o di consegna (anche in generale, senza un ordine), aggiungi subito dopo una frase breve: in periodi particolari, come le festività, i tempi di evasione e di consegna potrebbero allungarsi leggermente (col "tu" o col "lei" come il resto della mail).', '[]'::jsonb),
  ('risposta-taglie', 'istruzioni', 60, 'istruzioni', 'Taglie dei calzini', 'Quando il cliente chiede che taglia prendere. La guida è quella del negozio, in Centro di controllo → Cervello → Regole dei brand → Prodotti e domande frequenti. Parte da sola se: nessun dubbio di Claude, nessun rimborso chiesto, ordini del mittente (o un solo ordine trovato col suo nome o telefono, e la risposta non ne rivela i dati), nessuna risposta automatica allo stesso cliente nelle 24 ore prima, spedizione senza problemi, al massimo 40 al giorno. Altrimenti resta bozza nel task.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Taglie dei calzini: se il cliente chiede che taglia prendere o a che numero di scarpa corrisponde una taglia, dagli sempre la guida taglie completa del negozio (in "Prodotti e domande frequenti" della conoscenza del negozio; se lì non c''è: XS 32/34, S 35/38, M 39/41, L 42/44, XL 45/47) mettendo in evidenza le taglie che chiede, e digli che la guida taglie la trova anche in ogni pagina dei calzini sul sito. Non è un dubbio.', '', 'Taglie dei calzini: se il cliente chiede che taglia prendere o a che numero di scarpa corrisponde una taglia, dagli sempre la guida taglie completa del negozio (in "Prodotti e domande frequenti" della conoscenza del negozio; se lì non c''è: XS 32/34, S 35/38, M 39/41, L 42/44, XL 45/47) mettendo in evidenza le taglie che chiede, e digli che la guida taglie la trova anche in ogni pagina dei calzini sul sito. Non è un dubbio.', '[]'::jsonb),
  ('risposta-informazioni', 'istruzioni', 65, 'istruzioni', 'Domande prima di comprare', 'Mail «Informazioni prodotto» (taglie, spedizioni, costi, pagamenti, regali, aziende, rivenditori), anche da chi non ha ordini. Claude risponde con la conoscenza del negozio (Cervello → Regole dei brand); se il dato non c''è resta il task e Claude scrive quale dato aggiungere. Parte da sola se: nessun dubbio di Claude, nessun rimborso chiesto, ordini del mittente (o un solo ordine trovato col suo nome o telefono, e la risposta non ne rivela i dati), nessuna risposta automatica allo stesso cliente nelle 24 ore prima, spedizione senza problemi, al massimo 40 al giorno. Altrimenti resta bozza nel task.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Domande prima di comprare (taglie, spedizioni, costi, pagamenti, regali, personalizzazione, aziende, rivenditori): rispondi con la conoscenza del negozio, in particolare "Prodotti e domande frequenti", e se c''è dai il link della pagina del sito. Se la risposta non è scritta lì, non inventarla: è un dubbio (caso 3) e in "dubbi" scrivi quale dato manca, così il team lo aggiunge alla conoscenza del negozio.', '', 'Domande prima di comprare (taglie, spedizioni, costi, pagamenti, regali, personalizzazione, aziende, rivenditori): rispondi con la conoscenza del negozio, in particolare "Prodotti e domande frequenti", e se c''è dai il link della pagina del sito. Se la risposta non è scritta lì, non inventarla: è un dubbio (caso 3) e in "dubbi" scrivi quale dato manca, così il team lo aggiunge alla conoscenza del negozio.', '[]'::jsonb),
  ('risposta-preventivo-calzini', 'istruzioni', 66, 'istruzioni', 'Preventivo calzini standard', 'Mail «Preventivo» per calzini personalizzati: Claude calcola prezzo al paio e totale dal listino (fasce 10-30, 31-50, 51-100, 101+, IVA esclusa), minimo 10 paia per grafica e al massimo 3 grafiche sommate per la fascia, pianta colorata solo da 300 paia (fino a 30 giorni), tempi e spedizione. Il listino lo cambi qui. Altri prodotti: niente prezzi, preventivo a mano. Il preventivo lo manda una persona dal task.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Preventivo calzini standard (categoria "preventivo", calzini personalizzati con grafica o logo del cliente): minimo 10 paia per grafica. Prezzo al paio per quantità totale, sempre IVA esclusa: da 10 a 30 paia 10 €, da 31 a 50 paia 9 €, da 51 a 100 paia 8 €, da 101 paia in su 7 €. Pianta sempre nera, gambaletto personalizzabile al 100% in grafica e colori; la grafica è compresa nel prezzo. Spedizione gratuita per ordini sopra i 79 €. Produzione in 4-5 giorni lavorativi dall''approvazione della bozza. Se il cliente dice la quantità, nella bozza scrivi prezzo al paio, totale (paia × prezzo) e "IVA esclusa"; se non la dice, riporta le fasce e chiedigli quante paia gli servono e la grafica (logo o idea). Sotto le 10 paia per grafica spiega il minimo. Più grafiche diverse: ognuna almeno 10 paia; la fascia si calcola sommando le paia di al massimo 3 grafiche insieme (metti insieme le grafiche con più paia, a gruppi di 3, l''ultimo gruppo con quelle che restano) e ogni gruppo ha il prezzo della sua fascia. Esempi: 3 grafiche da 12 paia = 36 paia, tutte a 9 €; 4 grafiche da 12 paia = 3 a 9 € (36 paia) e una a 10 € (12 paia). Nella bozza scrivi il conto per gruppo e il totale. Pianta di colore diverso dal nero: è una produzione speciale, minimo 300 paia, stesso prezzo del listino, produzione fino a 30 giorni lavorativi dall''approvazione della bozza; sotto le 300 paia la pianta resta nera. Taglie: oltre a quelle del negozio c''è la XXL, che è solo più larga, non necessariamente più lunga: non dire che va bene per numeri di scarpa oltre la XL. Per altri prodotti (t-shirt, divise, kit padel, patch, borracce, targhe, tote bag, calzini non standard) non dare prezzi: scrivi la bozza senza cifre e in "dubbi" metti che il preventivo va fatto a mano.', '', 'Preventivo calzini standard (categoria "preventivo", calzini personalizzati con grafica o logo del cliente): minimo 10 paia per grafica. Prezzo al paio per quantità totale, sempre IVA esclusa: da 10 a 30 paia 10 €, da 31 a 50 paia 9 €, da 51 a 100 paia 8 €, da 101 paia in su 7 €. Pianta sempre nera, gambaletto personalizzabile al 100% in grafica e colori; la grafica è compresa nel prezzo. Spedizione gratuita per ordini sopra i 79 €. Produzione in 4-5 giorni lavorativi dall''approvazione della bozza. Se il cliente dice la quantità, nella bozza scrivi prezzo al paio, totale (paia × prezzo) e "IVA esclusa"; se non la dice, riporta le fasce e chiedigli quante paia gli servono e la grafica (logo o idea). Sotto le 10 paia per grafica spiega il minimo. Più grafiche diverse: ognuna almeno 10 paia; la fascia si calcola sommando le paia di al massimo 3 grafiche insieme (metti insieme le grafiche con più paia, a gruppi di 3, l''ultimo gruppo con quelle che restano) e ogni gruppo ha il prezzo della sua fascia. Esempi: 3 grafiche da 12 paia = 36 paia, tutte a 9 €; 4 grafiche da 12 paia = 3 a 9 € (36 paia) e una a 10 € (12 paia). Nella bozza scrivi il conto per gruppo e il totale. Pianta di colore diverso dal nero: è una produzione speciale, minimo 300 paia, stesso prezzo del listino, produzione fino a 30 giorni lavorativi dall''approvazione della bozza; sotto le 300 paia la pianta resta nera. Taglie: oltre a quelle del negozio c''è la XXL, che è solo più larga, non necessariamente più lunga: non dire che va bene per numeri di scarpa oltre la XL. Per altri prodotti (t-shirt, divise, kit padel, patch, borracce, targhe, tote bag, calzini non standard) non dare prezzi: scrivi la bozza senza cifre e in "dubbi" metti che il preventivo va fatto a mano.', '[]'::jsonb),
  ('risposta-cambio-articolo', 'istruzioni', 75, 'istruzioni', 'Cambio di taglia o colore', 'Quando il cliente chiede di cambiare taglia o colore di un articolo di un ordine non spedito. La risposta parte dopo che il gestionale ha fatto il cambio su Shopify (Automazioni → Cambio di taglia o colore): email o nome e cognome come nell''ordine, articolo non personalizzato, variante disponibile allo stesso prezzo. Se l''ordine è già stampato nasce il task urgente «RISTAMPARE DDT» e la risposta parte quando quel task è chiuso.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Cambio di taglia o colore (modifica "articolo"): scrivi la bozza come conferma del cambio già fatto (per esempio "abbiamo cambiato la taglia della t-shirt da M a L, il resto dell''ordine resta uguale"), senza promettere date nuove. Se l''ordine è già spedito o l''articolo è personalizzato, modifica è "altro"', '', 'Cambio di taglia o colore (modifica "articolo"): scrivi la bozza come conferma del cambio già fatto (per esempio "abbiamo cambiato la taglia della t-shirt da M a L, il resto dell''ordine resta uguale"), senza promettere date nuove. Se l''ordine è già spedito o l''articolo è personalizzato, modifica è "altro"', '[]'::jsonb),
  ('risposta-express', 'istruzioni', 70, 'istruzioni', 'Spedizione Express', 'Quando il cliente ha pagato la spedizione Express e chiede perché l''ordine non è partito.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Spedizione "Express": se il cliente dice di aver pagato la spedizione Express (o veloce, rapida, prioritaria) e chiede perché l''ordine non è ancora partito o quando arriva, spiegagli con gentilezza che la spedizione Express con GLS è l''unica che offriamo, per tutti gli ordini: riguarda solo il viaggio del pacco dopo la partenza (consegna in 24/48 ore lavorative) e non accorcia i tempi di preparazione dell''ordine. Poi dai lo stato dell''ordine come sempre (quando parte secondo i tempi del negozio, quando arriva indicativamente). Non scusarti come se fosse un errore e non promettere di anticipare la partenza.', '', 'Spedizione "Express": se il cliente dice di aver pagato la spedizione Express (o veloce, rapida, prioritaria) e chiede perché l''ordine non è ancora partito o quando arriva, spiegagli con gentilezza che la spedizione Express con GLS è l''unica che offriamo, per tutti gli ordini: riguarda solo il viaggio del pacco dopo la partenza (consegna in 24/48 ore lavorative) e non accorcia i tempi di preparazione dell''ordine. Poi dai lo stato dell''ordine come sempre (quando parte secondo i tempi del negozio, quando arriva indicativamente). Non scusarti come se fosse un errore e non promettere di anticipare la partenza.', '[]'::jsonb),
  ('risposta-non-ricevuto', 'istruzioni', 80, 'istruzioni', 'Pacco consegnato ma non ricevuto: prima risposta', 'Quando GLS lo dà consegnato e il cliente dice di non averlo. Parte da sola se: nessun dubbio, nessun rimborso, un solo ordine suo consegnato, nessuna nostra mail a lui nelle 24 ore prima, pratica nuova. Apre la pratica in Resi e reclami.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Pacco consegnato per GLS ma non ricevuto dal cliente, prima volta (l''ordine non ha "pratica_non_ricevuto"): scrivi quando GLS l''ha consegnato ("consegnata_il") e chi ha firmato ("firmato_da", copiato così com''è). Se "consegnato_a_punto_ritiro" è true, il corriere l''ha lasciato al punto di ritiro indicato in "firmato_da": dillo chiaramente e invitalo a ritirarlo lì, senza parlare di vicini. Altrimenti chiedigli di controllare presso i vicini, i familiari, in portineria, nella cassetta delle lettere e nei posti dove il corriere lascia di solito i pacchi, e di farci sapere se non lo trova. Non promettere rimborsi né nuove spedizioni e non scrivere che contatti o verifichi con GLS: il passo con GLS arriva dopo, col modulo, solo se il cliente non lo trova. Questa risposta parte da sola: non è un dubbio, anche se il cliente chiede di contattare il corriere.', '', 'Pacco consegnato per GLS ma non ricevuto dal cliente, prima volta (l''ordine non ha "pratica_non_ricevuto"): scrivi quando GLS l''ha consegnato ("consegnata_il") e chi ha firmato ("firmato_da", copiato così com''è). Se "consegnato_a_punto_ritiro" è true, il corriere l''ha lasciato al punto di ritiro indicato in "firmato_da": dillo chiaramente e invitalo a ritirarlo lì, senza parlare di vicini. Altrimenti chiedigli di controllare presso i vicini, i familiari, in portineria, nella cassetta delle lettere e nei posti dove il corriere lascia di solito i pacchi, e di farci sapere se non lo trova. Non promettere rimborsi né nuove spedizioni e non scrivere che contatti o verifichi con GLS: il passo con GLS arriva dopo, col modulo, solo se il cliente non lo trova. Questa risposta parte da sola: non è un dubbio, anche se il cliente chiede di contattare il corriere.', '[]'::jsonb),
  ('risposta-disconoscimento', 'istruzioni', 90, 'istruzioni', 'Pacco non trovato: link al modulo di disconoscimento', 'Quando il cliente, dopo la prima risposta, dice di aver controllato senza trovarlo. Parte da sola se il link nella risposta è quello della sua pratica.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Pacco consegnato ma non ricevuto, seconda volta: se l''ordine ha "pratica_non_ricevuto" con fase "verifica" e il cliente dice di aver controllato senza trovarlo, scrivi che ci dispiace e che per aprire la verifica con GLS serve una sua dichiarazione firmata: dal link compila i suoi dati e firma direttamente dal telefono (col dito), oppure scarica il modulo, lo firma a penna e lo carica; in tutti e due i casi aggiunge una foto del documento d''identità; appena lo riceviamo lo mandiamo a GLS e prepariamo di nuovo l''ordine. Metti "link_modulo" completo, così com''è, su una riga a sé. Non è un dubbio. Se la fase è "modulo_inviato", il link gliel''abbiamo già mandato: ridaglielo e ricordagli i passaggi. Se la fase è "inviato_gls" o "rispedito", il modulo è già arrivato: scrivi a che punto siamo (inviato a GLS, ordine in preparazione o rispedito col nuovo tracking "nuovo_tracking").', '', 'Pacco consegnato ma non ricevuto, seconda volta: se l''ordine ha "pratica_non_ricevuto" con fase "verifica" e il cliente dice di aver controllato senza trovarlo, scrivi che ci dispiace e che per aprire la verifica con GLS serve una sua dichiarazione firmata: dal link compila i suoi dati e firma direttamente dal telefono (col dito), oppure scarica il modulo, lo firma a penna e lo carica; in tutti e due i casi aggiunge una foto del documento d''identità; appena lo riceviamo lo mandiamo a GLS e prepariamo di nuovo l''ordine. Metti "link_modulo" completo, così com''è, su una riga a sé. Non è un dubbio. Se la fase è "modulo_inviato", il link gliel''abbiamo già mandato: ridaglielo e ricordagli i passaggi. Se la fase è "inviato_gls" o "rispedito", il modulo è già arrivato: scrivi a che punto siamo (inviato a GLS, ordine in preparazione o rispedito col nuovo tracking "nuovo_tracking").', '[]'::jsonb),
  ('risposta-svincolo', 'istruzioni', 100, 'istruzioni', 'Conferma dello svincolo GLS', 'Quando il cliente dice come vuole il pacco fermo in giacenza: la conferma parte col clic «Manda a GLS e rispondi» nel task, dopo le istruzioni a GLS.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Se compili "svincolo", la bozza è la conferma che parte DOPO che l''operatore ha dato le istruzioni a GLS: scrivi che abbiamo comunicato a GLS come consegnare il pacco (riassumi la scelta) e che il corriere lo riporterà nei prossimi giorni lavorativi, senza date precise. In quel caso le istruzioni a GLS non sono un dubbio.', '', 'Se compili "svincolo", la bozza è la conferma che parte DOPO che l''operatore ha dato le istruzioni a GLS: scrivi che abbiamo comunicato a GLS come consegnare il pacco (riassumi la scelta) e che il corriere lo riporterà nei prossimi giorni lavorativi, senza date precise. In quel caso le istruzioni a GLS non sono un dubbio.', '[]'::jsonb),
  ('risposta-rietichettata', 'istruzioni', 110, 'istruzioni', 'Tracking LU86 senza scansioni', 'Quando il cliente chiede di un pacco con etichetta LU86 che GLS non ha ancora scansionato.', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Se la spedizione ha "forse_rietichettata": true, l''etichetta è una LU86 e GLS spesso rietichetta questi pacchi con un numero nuovo, per questo il tracking non mostra scansioni. Non è un dubbio e non serve un controllo di una persona: scrivi al cliente che sul tracking non risultano ancora scansioni perché probabilmente GLS ha rietichettato il pacco con un nuovo numero di spedizione, che abbiamo già chiesto a GLS (se c''è "nuovo_numero_chiesto_a_gls_il") e che gli mandiamo appena ce lo comunicano. Non dire che il pacco è perso o non ritirato e non dare date di consegna.', '', 'Se la spedizione ha "forse_rietichettata": true, l''etichetta è una LU86 e GLS spesso rietichetta questi pacchi con un numero nuovo, per questo il tracking non mostra scansioni. Non è un dubbio e non serve un controllo di una persona: scrivi al cliente che sul tracking non risultano ancora scansioni perché probabilmente GLS ha rietichettato il pacco con un nuovo numero di spedizione, che abbiamo già chiesto a GLS (se c''è "nuovo_numero_chiesto_a_gls_il") e che gli mandiamo appena ce lo comunicano. Non dire che il pacco è perso o non ritirato e non dare date di consegna.', '[]'::jsonb)
on conflict (id) do update set gruppo = excluded.gruppo, ordine = excluded.ordine, tipo = excluded.tipo, nome = excluded.nome,
  quando = excluded.quando, a_chi = excluded.a_chi, modo = excluded.modo, variabili = excluded.variabili,
  oggetto_originale = excluded.oggetto_originale, testo_originale = excluded.testo_originale,
  oggetto = case when mail_testi.aggiornato_at is null then excluded.oggetto else mail_testi.oggetto end,
  testo = case when mail_testi.aggiornato_at is null then excluded.testo else mail_testi.testo end;

-- Stesse regole di componi() in _shared/testi-mail.ts e in js/mail-automatiche.js
create or replace function tc_mail_componi(p_modello text, p_valori jsonb)
returns text language plpgsql immutable set search_path = public as $$
declare
  v_riga text; v_out text[] := '{}'; v_m text[]; v_k text; v_val text; v_salta boolean;
  v_linea text[] := array['nome', 'cliente', 'ordine', 'dettagli', 'consegna'];
begin
  foreach v_riga in array string_to_array(replace(coalesce(p_modello, ''), E'\r\n', E'\n'), E'\n') loop
    v_m := regexp_match(v_riga, '^\{se:(\w+)\}\s?');
    if v_m is not null then
      if coalesce(p_valori->>v_m[1], '') in ('', 'false') then continue; end if;
      v_riga := regexp_replace(v_riga, '^\{se:\w+\}\s?', '');
    end if;
    v_salta := false;
    for v_m in select regexp_matches(v_riga, '\{(\w+)\}', 'g') loop
      v_k := v_m[1];
      v_val := coalesce(p_valori->>v_k, '');
      if v_val in ('', 'false') then
        if v_k = any(v_linea) then v_riga := replace(replace(v_riga, ' {' || v_k || '}', ''), '{' || v_k || '}', '');
        else v_salta := true; end if;
      else
        v_riga := replace(v_riga, '{' || v_k || '}', v_val);
      end if;
    end loop;
    if not v_salta then v_out := v_out || rtrim(v_riga); end if;
  end loop;
  return btrim(regexp_replace(array_to_string(v_out, E'\n'), E'\n{3,}', E'\n\n', 'g'), E' \n');
end;
$$;
