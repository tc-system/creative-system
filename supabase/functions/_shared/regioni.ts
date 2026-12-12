// Provincia italiana (come la scrive Shopify: «Milano», «Monza e Brianza», «Forlì-Cesena») → regione.
// Anche il nome inglese delle regioni che usa Meta nelle statistiche delle ADV («Lombardy» → «Lombardia»).

const REGIONI: Record<string, string[]> = {
  'Abruzzo': ['Chieti', "L'Aquila", 'Pescara', 'Teramo'],
  'Basilicata': ['Matera', 'Potenza'],
  'Calabria': ['Catanzaro', 'Cosenza', 'Crotone', 'Reggio Calabria', 'Vibo Valentia'],
  'Campania': ['Avellino', 'Benevento', 'Caserta', 'Napoli', 'Salerno'],
  'Emilia-Romagna': ['Bologna', 'Ferrara', 'Forlì-Cesena', 'Modena', 'Parma', 'Piacenza', 'Ravenna', 'Reggio Emilia', 'Rimini'],
  'Friuli-Venezia Giulia': ['Gorizia', 'Pordenone', 'Trieste', 'Udine'],
  'Lazio': ['Frosinone', 'Latina', 'Rieti', 'Roma', 'Viterbo'],
  'Liguria': ['Genova', 'Imperia', 'La Spezia', 'Savona'],
  'Lombardia': ['Bergamo', 'Brescia', 'Como', 'Cremona', 'Lecco', 'Lodi', 'Mantova', 'Milano', 'Monza e Brianza', 'Monza e della Brianza', 'Pavia', 'Sondrio', 'Varese'],
  'Marche': ['Ancona', 'Ascoli Piceno', 'Fermo', 'Macerata', 'Pesaro e Urbino'],
  'Molise': ['Campobasso', 'Isernia'],
  'Piemonte': ['Alessandria', 'Asti', 'Biella', 'Cuneo', 'Novara', 'Torino', 'Verbano-Cusio-Ossola', 'Vercelli'],
  'Puglia': ['Bari', 'Barletta-Andria-Trani', 'Brindisi', 'Foggia', 'Lecce', 'Taranto'],
  'Sardegna': ['Cagliari', 'Carbonia-Iglesias', 'Medio Campidano', 'Nuoro', 'Ogliastra', 'Olbia-Tempio', 'Oristano', 'Sassari', 'Sud Sardegna'],
  'Sicilia': ['Agrigento', 'Caltanissetta', 'Catania', 'Enna', 'Messina', 'Palermo', 'Ragusa', 'Siracusa', 'Trapani'],
  'Toscana': ['Arezzo', 'Firenze', 'Grosseto', 'Livorno', 'Lucca', 'Massa-Carrara', 'Massa e Carrara', 'Pisa', 'Pistoia', 'Prato', 'Siena'],
  'Trentino-Alto Adige': ['Bolzano', 'Bozen', 'Trento'],
  'Umbria': ['Perugia', 'Terni'],
  "Valle d'Aosta": ['Aosta'],
  'Veneto': ['Belluno', 'Padova', 'Rovigo', 'Treviso', 'Venezia', 'Verona', 'Vicenza'],
};

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

const PER_PROVINCIA = new Map<string, string>();
for (const [r, pp] of Object.entries(REGIONI)) for (const p of pp) PER_PROVINCIA.set(norm(p), r);

export function regioneDi(provincia: string | null | undefined): string | null {
  if (!provincia) return null;
  return PER_PROVINCIA.get(norm(provincia)) || null;
}

const META: Record<string, string> = {
  abruzzo: 'Abruzzo', basilicata: 'Basilicata', calabria: 'Calabria', campania: 'Campania', emiliaromagna: 'Emilia-Romagna',
  friuliveneziagiulia: 'Friuli-Venezia Giulia', lazio: 'Lazio', liguria: 'Liguria', lombardy: 'Lombardia', lombardia: 'Lombardia',
  marche: 'Marche', molise: 'Molise', piedmont: 'Piemonte', piemonte: 'Piemonte', apulia: 'Puglia', puglia: 'Puglia',
  sardinia: 'Sardegna', sardegna: 'Sardegna', sicily: 'Sicilia', sicilia: 'Sicilia', tuscany: 'Toscana', toscana: 'Toscana',
  trentinoaltoadige: 'Trentino-Alto Adige', trentinosouthtyrol: 'Trentino-Alto Adige', umbria: 'Umbria',
  aostavalley: "Valle d'Aosta", valledaosta: "Valle d'Aosta", veneto: 'Veneto',
};
export const regioneMeta = (r: string) => META[norm(r)] || r;
