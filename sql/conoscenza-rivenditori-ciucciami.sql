-- Ciucciami, negozi che vogliono rivendere (2026-12-15): il testo era copiato dalla pagina del sito senza conferma.
-- Corretto secondo Riccardo: niente link, niente espositore col logo del negozio, niente mini-collezione su misura;
-- l'espositore accoglie 12 grafiche e non è obbligatorio.
with n as (
  select 'Primo ordine minimo 490 €, riordini da 99 €. Espositore: accoglie 12 grafiche e non è obbligatorio (spiegare sempre tutte e due le cose). NON scrivere mai: link a pagine o moduli, espositore personalizzato o col logo del negozio, mini-collezione personalizzata o su misura. Per qualsiasi altra condizione non scritta qui non promettere niente: è un dubbio'::text as nuovo
)
update negozi_conoscenza k
   set testo = replace(k.testo, k.campi->>'prodotti.rivenditori', n.nuovo),
       campi = jsonb_set(k.campi, '{prodotti.rivenditori}', to_jsonb(n.nuovo)),
       aggiornato_at = now(), aggiornato_da = 'riccardo (via Claude)'
  from n
 where k.store_id = 'ciucciamilcalzino' and k.campi ? 'prodotti.rivenditori';
