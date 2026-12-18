# Cartella DTF "1. Stampare" → gestionale

`dtf_cartella.py` gira ogni 10 minuti sul **Mac mini** (utente `csauto`), così funziona per
tutti i PC, anche Windows, senza collegare niente nel browser.

- Il gestionale pubblica la lista **DTF interno → Da stampare** già in ordine
  (`app_settings.dtf_lista`, `js/dtf-cartella.js`).
- Lo script abbina ogni sottocartella a un ordine per nome (`cf` = crossfit, spazi e numero
  davanti ignorati, descrizione per i nomi doppi), legge misura e pezzi dei file nuovi e
  scrive file e metri sull'ordine (stesse regole di `js/dtf-misure.js`). Non toglie mai file.
- **Niente numeri né riordino delle cartelle** (dal 2026-11-26): lo script non rinomina più le cartelle.
  Al primo giro dopo l'aggiornamento toglie una volta sola i numeri messi prima (`01 - cf pavia` → `cf pavia`,
  stato `numeri_tolti`); un numero messo a mano dopo resta e viene ignorato nell'abbinamento.
  Eccezioni volute (Riccardo, 2026-11-26): solo `1 - Ordini sito` e `1 - K1` (conto terzi) hanno l'1 davanti;
  lo script le crea così se mancano.
- **Abbinamento con la descrizione** (dal 2026-12-02): se nessun ordine ha il nome della cartella, si guarda la
  descrizione dell'ordine (ordine `CARMELO`, descrizione `DELFINO` → cartella `delfino`). La cartella viene poi
  rinominata col nome dell'ordine davanti (`delfino` → `CARMELO - delfino`), così dopo si abbina per nome; solo con
  file fermi da 2 minuti e se il nome nuovo è libero. Se la descrizione vale per più ordini → ambigua, niente rinomina.
- Esclude le cartelle "Stampato"; i file sciolti si abbinano ma non si rinominano.
- **COLLA NERA** (dal 2026-11-20): i file nelle cartelle degli ordini con `colla nera`, `leggings`, `short`,
  `soft shell`, `kway` (anche `k-way`), `windstopper` o `nylon` (dal 2026-11-20) nel nome (o in una sottocartella, es. `ducale/colla nera/`) vanno **sciolti** nella cartella
  `COLLA NERA` di 1. Stampare (creata se manca), col nome dell'ordine davanti se non c'è già
  (`cf pavia/Leggings_5pz.tif` → `COLLA NERA/cf pavia - Leggings_5pz.tif`). Solo file fermi da 2 minuti; se lì
  c'è già lo stesso file identico non si sposta (niente doppioni); le cartelle conto terzi (K1) restano come sono.
  COLLA NERA resta una riga sua nella coda (si stampa tutta insieme); i file spostati restano anche sui loro
  ordini (stessa misura e data), che quindi non finiscono in "controllare se stampato". Nel totale
  "Metri da stampare" contano una volta sola: la riga COLLA NERA porta `metriOrdini` (metri per ordine) e il
  gestionale li toglie dal totale se l'ordine è in coda; la riga mostra comunque tutti i metri della cartella.
- **File sciolti raggruppati** (dal 2026-11-20): i file sciolti in 1. Stampare con le stesse prime parole
  (`House dietro 100 pezzi.pdf`, `House lato cuore 100 pezzi.pdf`) vanno in una cartella col nome comune (`House`);
  se la cartella c'è già (anche con un numero davanti) vanno lì, e lì va anche un file da solo che inizia col suo nome. Parole
  generiche (fronte, retro, logo, numeri…) non bastano. Solo file fermi da 2 minuti.
- **PDF → TIF** (dal 2026-11-20): una cartella (o un file sciolto) con PDF senza il loro TIF accanto finisce
  nell'esito (`pdf`) e il database apre il task URGENTE **Creare il file TIF: <nome>** (coda DTF-FILE,
  `sql/dtf-tiff.sql`). Il tasto **Genera TIFF automatico** chiede la riduzione dello SPOT (0-3 px) e scrive
  `app_settings.dtf_tiff_richieste`; al giro dopo lo script chiama `dtf_tiff.py` (venv a parte in
  `~/Library/Application Support/TC DTF/venv` con pymupdf, numpy, pillow, tifffile; profilo `fogra39.icc` preso
  dalla libreria di Box Factory Lab): TIF CMYK FOGRA39 300 dpi, neri sempre C0 M0 Y0 K100 (bordi neutri col nero
  solo in K), canale SPOT1 = forma di tutto ridotta di N px. Il file è scritto con la stessa struttura di un TIF
  salvato da Photoshop 2026 (modello in `modello_photoshop.json`, da copiare accanto allo script): il RIP legge il
  bianco solo così (2026-11-23). Misura della pagina, più pagine → `<nome> - pag N.tif`. Il PDF va in
  `PDF originali` (cartella esclusa dalla lettura) e sull'ordine resta solo il TIF. Il task si chiude da solo.
- **Nomi dei file** (dal 2026-11-20): regola = parti separate da `-`, pezzi in fondo `-<numero>pz`
  (`cliente-cuore-nero-12pz.tif`; spazi dentro una parte vanno bene). Fuori regola (spazi al posto dei trattini o in
  fondo, trattini doppi, `_`, «pezzi»/«copie» invece di pz, pz mancanti o non in fondo) → esito `nomi` con il nome giusto
  proposto e task **Rinominare i file DTF: <cartella>** (coda DTF-FILE, `sql/dtf-nomi.sql`), chiuso da solo quando i
  nomi sono a posto. Conto terzi (K1) escluso. Un file rinominato nella sua cartella (stessa misura e data) resta lo
  stesso file sull'ordine e si rileggono i pezzi: niente metri doppi.
- **Salvare sul NAS** (dal 2026-11-20): per le cartelle con PDF o nomi da sistemare lo script calcola dove salvare i
  file pronti (`cartella_archivio`, `archivio` nell'esito): la cartella da cui l'automazione ha preso i file
  dell'ordine; altrimenti `<cliente>/<anno>/[<lavorazione>]/dtf/tiff` del cliente trovato (cliente dell'ordine o nome);
  se il cliente non c'è `Clienti/<iniziale>/<cliente>` o `CrossFit/<box>` (da creare). COLLA NERA e conto terzi no.
  Elenco cartelle clienti riletto ogni 30 minuti. I task TIF e Rinominare mostrano il percorso (Copia percorso: Finder
  su Mac, Esplora file su Windows) e a lavoro fatto **non si chiudono**: passano a "salvali sul NAS" e si chiudono
  col Fatto (`sql/dtf-archivio.sql`). In DTF-FILE tre categorie: 1 Caricare file, 2 Creare TIF, 3 Rinominare file.
- **Scorte stampe dei negozi** (dal 2026-11-24, `sql/stampe-scorte.sql`, Task → coda SCORTE → Bienjugado): a ogni giro
  controlla che i file delle stampe contate ci siano sul NAS (percorso dentro `DATI`, esito `file_ok`) e copia quelli scesi
  alla soglia in `1 - Ordini sito` come `scorta <stampa> - <file>`, una volta sola (`ristampa_at`, azzerato dal gestionale
  quando i pezzi tornano sopra la soglia). La stessa cartellina riceve dal mattino i fogli DTF di Box Factory Lab.
  Le **bandierine** di Bienjugado (regola `bandiere`) sono su richiesta: per ogni pezzo ordinato che manca
  (pezzi sotto zero) copia il file una volta ("… (2).tif" se ce n'è già uno) e il gestionale le rimette a zero.
  Se il file non è sul NAS lo prende dalla copia sul Mac mini (`/Users/Shared/Creative System/Bienjugado DTF`,
  copia di `DTF/1. Stampa/2. Bienjugado`; vedi `COPIE_LOCALI`).
- Esito in `app_settings.dtf_cartella_stato` (riga in DTF interno), salvato quando cambia o
  ogni 10 minuti; nel registro del Centro di controllo solo quando aggiunge o rinomina.
- Database: `sql/dtf-cartella-server.sql` (`tc_dtf_cartella_dati`, `tc_dtf_cartella_salva`,
  chiave delle automazioni).

Prova senza scrivere né rinominare: `python3 dtf_cartella.py --prova`

## Installazione sul Mac mini (utente csauto, 2026-11-19)

- Credenziali NAS in `~/Library/Application Support/TC DTF/nas` (utente e password, 600): le ha salvate
  Riccardo dal Terminale, non passano dalla chat. Lo script collega `//192.168.1.200/DATI` in `~/NAS/DATI`
  (`/Volumes/DATI` è di tcfactory) e lo ricollega se cade.
- `config.json` (600): `env` = `~/shopify-mattino/.env` (stessa chiave dello script del mattino, non copiata),
  `cartella`, `nas`, `conto_terzi` (false = spento).
- Chiave Google in `google.json` (600), copiata dal MacBook.
- Avvio: crontab di csauto ogni 10 minuti, sfalsato dalle bozze (dal 2026-12-18, Mac di Gianluca lento):
  `0-59/10 * * * * cd "$HOME/Library/Application Support/TC DTF" && /usr/bin/python3 -I dtf_cartella.py >> dtf-cartella.log 2>&1`
  `5-59/10 * * * * cd "$HOME/Library/Application Support/TC DTF" && /usr/bin/python3 -I bozze_nas.py >> bozze.log 2>&1`
  Mai insieme: i due giri si passano il turno con `giri.lock` (chi arriva aspetta fino a 4 minuti, poi salta). **Serve l'Accesso completo al disco per
  `/usr/sbin/cron`** (Impostazioni di Sistema → Privacy e sicurezza, da un amministratore): senza, macOS
  blocca la lettura dei volumi di rete ("Operation not permitted").
- Primo giro: registra le cartelle com'erano, senza rinominare niente; un giro alla volta (`giri.lock`, condiviso con le bozze).

## Conto terzi da Google Drive

Iter (deciso 2026-11-19):
1. Il cliente (es. K1) carica i DTF nella sua cartella Google Drive.
2. **Ogni 10 minuti (dal 2026-12-18), tutti i giorni dalle 6:00 alle 17:00** (dal 2026-12-15, anche weekend e festivi) lo script
   copia i file nuovi in `DTF/1. Stampa/1. Stampare/1 - <cliente>` (es. `1 - K1`), qualunque sia il giorno di
   stampa. La cartella sta in cima alla coda DTF interno; niente task "senza ordine".
3. Subito dopo li registra (`tc_dtf_ct_copiati`, `copiato_at`) **senza contarli**: si contano nel calendario
   **DTF Conto terzi** solo da stampati (`sql/dtf-ct-stampato.sql`, dal 2026-11-26). **Su Drive restano dove sono**.
   - Dentro `1 - K1` c'è la sottocartella `stampato` (la crea lo script). Quando in sede si sposta un file lì,
     al giro dopo (ogni minuto) lo script lo conta nel calendario di quel giorno (`tc_dtf_ct_stampati`, una volta sola)
     e sposta anche il file di Drive nella **STAMPATO** del suo mese
     (legame copia ↔ Drive in `ct_copie.json` sul Mac mini; i file copiati prima del 26/11 erano già in STAMPATO).
   - **Ogni venerdì dalle 23:30** si cancellano i file in `1 - K1/stampato` (non quelli non ancora spostati su
     Drive per un errore: restano finché lo spostamento riesce). La cartella `stampato` non conta nei metri.
4. Quello che arriva dopo le 17 si copia alle 6 del mattino dopo. Le cartelle `URGENZE` (nel mese o nella
   radice) seguono lo stesso giro, ma i loro file vanno in `1 - K1/URGENZE`.
5. Un file **eliminato, rinominato, sostituito o spostato dentro/fuori da URGENZE su Drive** cambia allo stesso modo
   in `1 - K1` (dal 2026-12-16, stesso orario). Non si toccano i file già in `stampato`, né quelli che su Drive
   sono solo stati spostati in STAMPATO o in un altro mese. Nomi unici in tutta `1 - K1`: un doppione prende (2).

- Cartelle Drive divise per anni/mesi (`2026/11 - Novembre`): si leggono solo mese corrente e precedente,
  esclusa STAMPATO.
- Account robot `dtf-lettore@tc-dtf.iam.gserviceaccount.com` (progetto Google Cloud `tc-dtf`, solo Drive
  API), **Editor** della cartella del cliente (serve per spostare in STAMPATO). Chiave JSON in
  `~/Library/Application Support/TC DTF/google.json` (600), mai nel repository.
- Prova senza copiare/contare/spostare: `python3 dtf_cartella.py --prova --conto-terzi-ora`.
  `--conto-terzi-ora` da solo fa il giro subito anche fuori orario.
- Database: `sql/dtf-ct-drive.sql`, `sql/dtf-ct-copia.sql`.

## Ordini nuovi: file DTF preparati da soli

Schema delle cartelle cliente (deciso da Riccardo il 2026-11-19), in `DATI/Clienti/<iniziale>/` o `DATI/CrossFit/`:

```
<cliente>/<anno>/dtf/tiff/                     ordine senza descrizione
<cliente>/<anno>/<lavorazione>/dtf/tiff/       ordine con descrizione = <lavorazione> (es. "Torino Challenge")
```

- `<cliente>` = nome del cliente nel gestionale; anno corrente.
- In `tiff` solo file pronti da stampare (niente bozze, PDF, vecchie versioni), nomi chiari **senza quantità**:
  i pezzi proposti sono il totale capi dell'ordine, da correggere al riscontro se un file va su meno capi.
- Si prendono solo i file direttamente in `tiff`. Descrizione senza sottocartella corrispondente → `<anno>/dtf/tiff`.
- Copia in `1. Stampare/<NOME ORDINE>` con `-<pezzi>pz` nel nome; una volta per ordine (`dtf_preparati`).
- Cliente cercato per nome (uguale, o una sola cartella molto simile: il più corto copre almeno 2/3 del più lungo).

### Modalità prova (dal 2026-11-19)

`app_settings.dtf_prepara_modo` = `prova` (default) o `automatica`. **Si cambia solo a mano, quando lo
dice Riccardo** (niente passaggio automatico, neanche con precisione al 100%).
In prova lo script non copia: salva una **proposta** (cartella cliente, file, pezzi) in `dtf_preparati`.
In DTF interno l'ordine mostra "DTF proposto": la si approva (togliendo file o correggendo i pezzi) o la si
rifiuta (`dtf_prepara_riscontro`); lo script copia solo le approvate. Riscontro: giusto / corretto / sbagliato;
la pagina mostra la precisione sugli ultimi 10. Pezzi proposti: quelli scritti nel nome del file, altrimenti il
totale capi. Una sottocartella col numero d'ordine (es. `2026/dtf/00404 felpe`) ha la precedenza sul resto.
`sql/dtf-prepara-prova.sql`.

## Bozze degli ordini → pagina dell'ordine (QR del modulo) e coda BOZZE

Regola (Riccardo, 2026-11-23): niente cartella "bozze" e niente numero d'ordine. Per ogni ordine **un PDF con dentro
le bozze**, nella cartella del cliente, anno corrente (va bene anche in una sottocartella, es. la lavorazione), con
"bozza" e il nome dell'ordine nel nome, e semmai la lavorazione (descrizione dell'ordine):
`Clienti/B/Black Birds/2026/BLACK BIRDS COMPETITION bozza.pdf`, `CrossFit/Crossfit Monza/2026/CROSSFIT MONZA - FELPE bozza.pdf`.
Tra gli ordini aperti dello stesso cliente la bozza va a quello di cui nomina più parole della lavorazione (nel nome
o nella sottocartella); quella che non ne nomina nessuna va agli ordini rimasti senza bozza. Le cartelle
dtf/tif/stampato non si guardano.

`bozze_nas.py` gira ogni **5 minuti** sul Mac mini (crontab di csauto, `bozze.log`), con la stessa configurazione
e lo stesso NAS di `dtf_cartella.py`. Per ogni ordine aperto (non evaso, non archiviato, non eliminato) trova il
PDF, ne fa le anteprime JPG delle pagine e un PDF leggero da quelle (`bozze_anteprime.py` nel venv con pymupdf,
max 20 pagine: gli originali di Illustrator pesano decine di MB) e li carica nel bucket privato `bozze` (link dalla
funzione `file-mattino`, azioni `bozze-carica`/`bozze-togli`), elencati in `ordini_bozze`. Se manca, salva dove
andrebbe (`ordini_bozze_stato.suggerito`). A fine giro `tc_bozze_task` apre i task **Fare la bozza: <ordine>**
(Lavorazione grafica, assegnati a riccardo, scadenza dell'ordine; coda BOZZE del Centro di controllo) per gli ordini
non neutri e non ancora Pronto senza bozza, e li chiude quando la bozza c'è o non serve più.
Sul NAS solo lettura; NAS non collegato → non fa niente. Prova: `python3 -I bozze_nas.py --prova [--ordine 00411]`.
Database: `sql/bozze-ordini.sql`, `sql/bozze-pdf-task.sql`.
Crontab: `*/5 * * * * cd "$HOME/Library/Application Support/TC DTF" && /usr/bin/python3 -I bozze_nas.py >> bozze.log 2>&1`
