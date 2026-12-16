-- Codice sconto nelle risposte ai clienti (Riccardo 2026-12-16): a chi chiede uno sconto si dà WELCOME.
-- Percentuali provate nel carrello dei negozi il 2026-12-16: Ciucciami 15%, Bienjugado 10%.
-- Box Factory Lab e Asteroidi: WELCOME non si applica, il campo resta vuoto (la richiesta va a una persona).
-- Il testo si ricostruisce come brainRulesText in js/controllo.js: la riga va dopo «Metodi di pagamento».
with n(store_id, nuovo) as (values
  ('ciucciamilcalzino', 'WELCOME: 15% di sconto. Link che lo applica da solo: https://ciucciamilcalzino.it/discount/WELCOME'),
  ('bienjugado', 'WELCOME: 10% di sconto. Link che lo applica da solo: https://www.bienjugado.it/discount/WELCOME')
)
update negozi_conoscenza k
   set campi = jsonb_set(k.campi, '{prodotti.sconto}', to_jsonb(n.nuovo)),
       testo = case
         when k.campi ? 'prodotti.pagamenti' then replace(k.testo, '- Metodi di pagamento: ' || (k.campi->>'prodotti.pagamenti'),
           '- Metodi di pagamento: ' || (k.campi->>'prodotti.pagamenti') || E'\n- Codice sconto: ' || n.nuovo)
         else replace(k.testo, E'\n\nASSISTENZA\n', E'\n\nPRODOTTI E DOMANDE FREQUENTI\n- Codice sconto: ' || n.nuovo || E'\n\nASSISTENZA\n') end,
       aggiornato_at = now(), aggiornato_da = 'riccardo (via Claude)'
  from n
 where k.store_id = n.store_id and not k.campi ? 'prodotti.sconto';

insert into mail_testi (id, gruppo, ordine, tipo, nome, quando, a_chi, modo, oggetto, testo, oggetto_originale, testo_originale, variabili) values
  ('risposta-codice-sconto', 'istruzioni', 67, 'istruzioni', 'Codice sconto', 'Quando il cliente chiede uno sconto. Il codice è quello del negozio, in Centro di controllo → Cervello → Regole dei brand → Prodotti e domande frequenti → Codice sconto; se il campo è vuoto resta una bozza per una persona. Parte da sola alle stesse condizioni di «Domande prima di comprare».', 'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Codice sconto: se il cliente chiede uno sconto, un codice sconto o una promozione, dagli il codice scritto in "Codice sconto" nella conoscenza del negozio che ha ricevuto la mail: scrivi il codice, la percentuale e, su una riga a sé, il link completo così com''è, spiegando che aprendolo lo sconto si applica da solo al checkout. Non è un dubbio e non serve che abbia già un ordine. Vale per un nuovo ordine: se chiede lo sconto su un ordine già fatto, digli che a quello non si può applicare e che può usare il codice per il prossimo. Non aggiungere condizioni o scadenze che non sono scritte lì, non dare mai il codice di un altro negozio e non offrirlo a chi non lo chiede. Se nella conoscenza del negozio non c''è "Codice sconto", non inventarlo e non dire che non ne esistono: è un dubbio. Sono dubbi anche uno sconto più alto, uno sconto per quantità, aziende o rivenditori fuori dal listino e uno sconto chiesto come risarcimento per un problema.', '', 'Codice sconto: se il cliente chiede uno sconto, un codice sconto o una promozione, dagli il codice scritto in "Codice sconto" nella conoscenza del negozio che ha ricevuto la mail: scrivi il codice, la percentuale e, su una riga a sé, il link completo così com''è, spiegando che aprendolo lo sconto si applica da solo al checkout. Non è un dubbio e non serve che abbia già un ordine. Vale per un nuovo ordine: se chiede lo sconto su un ordine già fatto, digli che a quello non si può applicare e che può usare il codice per il prossimo. Non aggiungere condizioni o scadenze che non sono scritte lì, non dare mai il codice di un altro negozio e non offrirlo a chi non lo chiede. Se nella conoscenza del negozio non c''è "Codice sconto", non inventarlo e non dire che non ne esistono: è un dubbio. Sono dubbi anche uno sconto più alto, uno sconto per quantità, aziende o rivenditori fuori dal listino e uno sconto chiesto come risarcimento per un problema.', '[]'::jsonb)
on conflict (id) do nothing;
