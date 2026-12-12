-- ════════════════════════════════════════════════════════
-- T&C Factory — Province italiane con la posizione del capoluogo (per le province vicine)
--
--   Usata da tc_stima_consegna: se una provincia ha meno di 10 consegne misurate, la stima si fa con
--   le province più vicine sulla stessa terra (continente, Sicilia, Sardegna) finché le consegne sono almeno 10.
--   Nomi come li scrive Shopify (maiuscolo). Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists province_it (
  provincia text primary key,
  lat numeric not null,
  lon numeric not null,
  terra text not null default 'continente'   -- continente, sicilia, sardegna
);
alter table province_it enable row level security;

insert into province_it (provincia, lat, lon, terra) values
('AGRIGENTO',37.31,13.58,'sicilia'),('ALESSANDRIA',44.91,8.61,'continente'),('ANCONA',43.62,13.52,'continente'),
('AOSTA',45.74,7.32,'continente'),('AREZZO',43.46,11.88,'continente'),('ASCOLI PICENO',42.85,13.58,'continente'),
('ASTI',44.90,8.21,'continente'),('AVELLINO',40.91,14.79,'continente'),('BARI',41.12,16.87,'continente'),
('BARLETTA-ANDRIA-TRANI',41.23,16.29,'continente'),('BELLUNO',46.14,12.22,'continente'),('BENEVENTO',41.13,14.78,'continente'),
('BERGAMO',45.70,9.67,'continente'),('BIELLA',45.56,8.05,'continente'),('BOLOGNA',44.49,11.34,'continente'),
('BOLZANO',46.50,11.35,'continente'),('BRESCIA',45.54,10.22,'continente'),('BRINDISI',40.63,17.94,'continente'),
('CAGLIARI',39.22,9.12,'sardegna'),('CALTANISSETTA',37.49,14.06,'sicilia'),('CAMPOBASSO',41.56,14.66,'continente'),
('CARBONIA-IGLESIAS',39.17,8.52,'sardegna'),('SULCIS IGLESIENTE',39.17,8.52,'sardegna'),('SUD SARDEGNA',39.30,8.80,'sardegna'),
('CASERTA',41.07,14.33,'continente'),('CATANIA',37.50,15.09,'sicilia'),('CATANZARO',38.91,16.59,'continente'),
('CHIETI',42.35,14.17,'continente'),('COMO',45.81,9.09,'continente'),('COSENZA',39.30,16.25,'continente'),
('CREMONA',45.13,10.02,'continente'),('CROTONE',39.08,17.13,'continente'),('CUNEO',44.38,7.54,'continente'),
('ENNA',37.57,14.28,'sicilia'),('FERMO',43.16,13.72,'continente'),('FERRARA',44.84,11.62,'continente'),
('FIRENZE',43.77,11.25,'continente'),('FOGGIA',41.46,15.55,'continente'),('FORLÌ-CESENA',44.22,12.04,'continente'),
('FROSINONE',41.64,13.34,'continente'),('GENOVA',44.41,8.93,'continente'),('GORIZIA',45.94,13.62,'continente'),
('GROSSETO',42.76,11.11,'continente'),('IMPERIA',43.89,8.03,'continente'),('ISERNIA',41.59,14.23,'continente'),
('L''AQUILA',42.35,13.40,'continente'),('LA SPEZIA',44.10,9.82,'continente'),('LATINA',41.47,12.90,'continente'),
('LECCE',40.35,18.17,'continente'),('LECCO',45.86,9.40,'continente'),('LIVORNO',43.55,10.31,'continente'),
('LODI',45.31,9.50,'continente'),('LUCCA',43.84,10.50,'continente'),('MACERATA',43.30,13.45,'continente'),
('MANTOVA',45.16,10.79,'continente'),('MASSA-CARRARA',44.04,10.14,'continente'),('MATERA',40.67,16.60,'continente'),
('MEDIO CAMPIDANO',39.53,8.79,'sardegna'),('MESSINA',38.19,15.55,'sicilia'),('MILANO',45.46,9.19,'continente'),
('MODENA',44.65,10.93,'continente'),('MONZA E BRIANZA',45.58,9.27,'continente'),('NAPOLI',40.85,14.27,'continente'),
('NOVARA',45.45,8.62,'continente'),('NUORO',40.32,9.33,'sardegna'),('OGLIASTRA',39.93,9.66,'sardegna'),
('OLBIA-TEMPIO',40.92,9.50,'sardegna'),('GALLURA NORD-EST SARDEGNA',40.92,9.50,'sardegna'),('ORISTANO',39.90,8.59,'sardegna'),
('PADOVA',45.41,11.88,'continente'),('PALERMO',38.12,13.36,'sicilia'),('PARMA',44.80,10.33,'continente'),
('PAVIA',45.19,9.16,'continente'),('PERUGIA',43.11,12.39,'continente'),('PESARO E URBINO',43.91,12.91,'continente'),
('PESCARA',42.46,14.21,'continente'),('PIACENZA',45.05,9.69,'continente'),('PISA',43.72,10.40,'continente'),
('PISTOIA',43.93,10.91,'continente'),('PORDENONE',45.96,12.66,'continente'),('POTENZA',40.64,15.80,'continente'),
('PRATO',43.88,11.10,'continente'),('RAGUSA',36.93,14.73,'sicilia'),('RAVENNA',44.42,12.20,'continente'),
('REGGIO CALABRIA',38.11,15.65,'continente'),('REGGIO EMILIA',44.70,10.63,'continente'),('RIETI',42.40,12.86,'continente'),
('RIMINI',44.06,12.57,'continente'),('ROMA',41.90,12.50,'continente'),('ROVIGO',45.07,11.79,'continente'),
('SALERNO',40.68,14.77,'continente'),('SASSARI',40.73,8.56,'sardegna'),('SAVONA',44.31,8.48,'continente'),
('SIENA',43.32,11.33,'continente'),('SIRACUSA',37.08,15.29,'sicilia'),('SONDRIO',46.17,9.87,'continente'),
('TARANTO',40.47,17.24,'continente'),('TERAMO',42.66,13.70,'continente'),('TERNI',42.56,12.64,'continente'),
('TORINO',45.07,7.69,'continente'),('TRAPANI',38.02,12.51,'sicilia'),('TRENTO',46.07,11.12,'continente'),
('TREVISO',45.67,12.24,'continente'),('TRIESTE',45.65,13.78,'continente'),('UDINE',46.06,13.24,'continente'),
('VARESE',45.82,8.83,'continente'),('VENEZIA',45.44,12.33,'continente'),('VERBANO-CUSIO-OSSOLA',45.92,8.55,'continente'),
('VERCELLI',45.32,8.42,'continente'),('VERONA',45.44,10.99,'continente'),('VIBO VALENTIA',38.68,16.10,'continente'),
('VICENZA',45.55,11.55,'continente'),('VITERBO',42.42,12.11,'continente')
on conflict (provincia) do update set lat = excluded.lat, lon = excluded.lon, terra = excluded.terra;
