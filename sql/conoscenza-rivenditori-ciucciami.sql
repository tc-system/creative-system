-- Ciucciami, negozi che vogliono rivendere (2026-12-15): testo della pagina /pages/rivenditori, confermato da Riccardo.
-- (Era stato cambiato per qualche minuto lo stesso giorno: qui torna quello originale.)
with n as (
  select 'Proposta per negozi: primo ordine minimo 490 € con espositore personalizzato col logo del negozio incluso, riordini da 99 €; modelli della collezione o mini-collezione su misura. Si compila il modulo su ciucciamilcalzino.it/pages/rivenditori'::text as nuovo
)
update negozi_conoscenza k
   set testo = replace(k.testo, k.campi->>'prodotti.rivenditori', n.nuovo),
       campi = jsonb_set(k.campi, '{prodotti.rivenditori}', to_jsonb(n.nuovo)),
       aggiornato_at = now(), aggiornato_da = 'riccardo (via Claude)'
  from n
 where k.store_id = 'ciucciamilcalzino' and k.campi ? 'prodotti.rivenditori';
