-- Ordine in ritardo: i tempi standard sono quelli del negozio (Riccardo 2026-12-15)
--   Ciucciami 1/2 giorni lavorativi; Bienjugado, Box Factory Lab e Asteroidi 4/5. Prima la regola diceva 1/2 per tutti.
--   Il dato «tempi_standard» lo mette il cervello su ogni ordine. Si può rieseguire.
update mail_testi set
  testo = replace(testo, 'scrivi "siamo un po'' indietro rispetto ai tempi di evasione standard di 1/2 giorni"', 'scrivi "siamo un po'' indietro rispetto ai tempi di evasione standard di TEMPI", dove TEMPI è il "tempi_standard" dell''ordine (cambia da negozio a negozio)'),
  testo_originale = replace(testo_originale, 'scrivi "siamo un po'' indietro rispetto ai tempi di evasione standard di 1/2 giorni"', 'scrivi "siamo un po'' indietro rispetto ai tempi di evasione standard di TEMPI", dove TEMPI è il "tempi_standard" dell''ordine (cambia da negozio a negozio)'),
  quando = replace(replace(quando, 'oltre i tempi standard di 1/2 giorni lavorativi', 'oltre i tempi standard del suo negozio (Ciucciami 1/2 giorni lavorativi, gli altri 4/5)'), 'tempi di evasione standard di 1/2 giorni»', 'tempi di evasione standard» del suo negozio')
 where id = 'risposta-ritardo';
