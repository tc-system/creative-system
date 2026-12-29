# Automazione del mattino

Ogni mattina crea la cartella del giorno, i PDF dei DDT e un PDF dei file di stampa per ogni negozio con Customily (Ciucciami, Box Factory Lab, Bienjugado; file 23x43), chiamato "Negozio - primo-ultimo ordine.pdf" (es. "Ciucciami - 6373-6425.pdf"), poi mette il tag sugli ordini salvati.

Una cartella per giorno di ordini, da mezzanotte a mezzanotte (dal 2026-12-21): la cartella `2026-12-21` ha gli ordini di domenica 20 e nel gestionale si chiama "Ordini di Domenica 20 Dicembre". Gli ordini già arrivati tra mezzanotte e le 5 escono con lo stesso giro ma nella cartella di domani, che il giro dopo completa senza sovrascrivere (se il nome c'è già, `-2`). Un ordine più vecchio, es. pagato solo ora, esce con quelli del giorno. I fogli DTF restano unici per giro.

Divisione dei file (dal 2026-12-28, `a_gruppi`): ordini normali, Flash Sale e con scorte stanno insieme in ordine di arrivo, anche quelli senza niente da stampare. Un file solo fino a 20 ordini e 30 fogli di stampa (`ORDINI_PER_FILE`, `FOGLI_PER_FILE`); oltre si divide in 2 parti eque, poi 3 e così via. Un ordine non si spezza mai. Il DDT accanto ha gli stessi ordini del PDF di stampa; Box Factory Lab e Bienjugado hanno sempre un DDT unico al giorno. Gli ordini arrivati tra mezzanotte e le 5 escono in file loro, nella cartella del giorno dopo.

DDT divisi (dal 2026-12-11): accanto a ogni PDF di stampa c'è il suo DDT con gli stessi ordini nello stesso ordine ("Ciucciami - 6373-6390 DDT.pdf"). Gli ordini con un problema (non pagati, file mancanti, da modificare) stanno al loro posto tra gli altri, col problema scritto in cima al DDT (dal 2026-12-21; prima erano in "DDT ordini con problemi.pdf"). Un ordine non passa MAI al giorno dopo: il giro aspetta i file di Customily in ritardo, riprova, usa la libreria dei calzini; quello che manca ancora si riprova da solo ogni 5 minuti la mattina stessa (registro `mattino-recupero`) ed esce in "<negozio> - Calzini recuperati 6373-6390.pdf". Il DDT di un non pagato esce una volta sola; quando viene pagato l'ordine esce come gli altri. I negozi senza file di stampa (Asteroidi) hanno "<negozio> - DDT altri ordini 6373-6390.pdf".

```
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env
.venv/bin/python mattino.py --cartella "/Users/Shared/Creative System"            # prova: nessun tag
.venv/bin/python mattino.py --cartella "/Users/Shared/Creative System" --applica  # mette i tag
```

Per Box Factory Lab crea i fogli TIF (CMYK + SPOT, al massimo 57x100 cm) con le grafiche delle t-shirt, i nomi e le bandiere. Sul Mac in sede (dal 2026-11-24) vanno **direttamente sul NAS**, nella cartellina `1 - Ordini sito` di `DTF/1. Stampa/1. Stampare` (variabile `CS_CARTELLA_STAMPARE` nel `.env`; la cartella si crea se manca e va bene con qualsiasi numero davanti), senza anteprime JPG (lì conterebbero come file da stampare) e non nei file del mattino. La coda DTF la riconosce come lavorazione per i negozi: in cima, niente task. Se il NAS non risponde, o sul server (variabile assente), finiscono come prima nella cartellina `Box Factory Lab - DTF` del giorno con un'anteprima JPG per foglio, e il riepilogo lo segnala. Le regole e la libreria sono descritte in `dtf.py` e in `../box-factory-dtf/README.md`.

Regole:
- Entrano gli ordini non evasi, non annullati e senza i tag `stampato` e `auto-stampato`.
- Gli ordini non pagati hanno solo il DDT, con la fascia rossa "ORDINE NON PAGATO": niente file di stampa, fogli DTF né tag. Il DDT esce una volta sola, al primo giro dopo l'ordine; quando vengono pagati escono come gli altri, coi file.
- Il tag `auto-stampato` si mette solo dopo aver riaperto e controllato i PDF.
- Sul DDT si nascondono solo i campi di servizio (`CAMPI_NASCOSTI`); nome, posizione e loghi restano visibili.
- Gli ordini da modificare hanno il DDT con la fascia rossa e restano fuori dal PDF di stampa.
- Il giro non cancella e non sovrascrive nulla.
- Il giro gira tutti i giorni, sabato e domenica compresi; festivi e chiusure del Planner (`tc_mattino_attivo`, `sql/mattino-weekend.sql`) lo fermano subito e al rientro fa tutto in un'unica sessione.
- Ogni esecuzione, con il suo output, si legge in Centro di controllo → Automazioni.
- A fine giro (dopo tag ed esito) la cartella del giorno, con la sottocartella DTF, viene copiata nella scheda **Stampe del giorno** del gestionale (bucket privato `file-mattino`, `sql/file-mattino.sql`), da cui si aprono e si scaricano i file. I file di stampa sono in ordine di arrivo degli ordini, una pagina per ogni pezzo (5 calzini uguali = 5 pagine, si stampa tutto in 1 copia); i calzini "Alzati e fattura" (`DUE_PER_PAGINA`: grafica solo nella metà alta) vanno a due per pagina nello stesso PDF, il secondo capovolto nella metà bassa, e uno rimasto da solo resta sulla sua pagina, divisi come scritto sopra (al massimo 20 ordini e 30 fogli per file): un ordine non si spezza mai, il nome dice il primo e l'ultimo ordine ("Ciucciami - 6373-6390.pdf"). La stessa grafica è incorporata una volta sola per PDF. Le grafiche sono convertite nel profilo `Epson_SC-F500_GeneralPurpose(Textile).icc` (colorimetrico relativo con compensazione del punto nero, come Illustrator) e il profilo è incorporato nel PDF (immagini ICCBased + OutputIntent): si stampa da Anteprima o Safari con il driver su "Off (Nessuna regolazione colore)". Il profilo si cerca in `CS_PROFILO_STAMPA`, nella libreria (`profili/`, sul server dal bucket `dtf-libreria`) e nelle cartelle del driver Epson; se manca, il PDF esce senza profilo e la checklist lo segnala. I link di caricamento li dà la funzione `file-mattino` con la stessa chiave dello script. Se il caricamento non riesce, i file restano nella cartella condivisa e il registro lo segnala. La pulizia della domenica applica la stessa regola anche lì.
- **Calzini senza il file di Customily** (succede con Instagram, Shop e altri canali): al suo posto nel PDF va, in quest'ordine, il file messo a mano in `libreria-calzini/<negozio>/a-mano/<chiave>.png`, quello che Customily ha già prodotto per lo stesso calzino e colore in un altro ordine (`libreria-calzini/<negozio>/<chiave>.png`, `libreria_calzini.py`), per Bienjugado Fun senza nome quello sul NAS. Chiave = handle del prodotto, più il colore se il prodotto ha varianti di colore (la taglia non conta). La libreria si aggiorna da sola ogni mattina coi file scaricati per il PDF (solo righe non personalizzate, formato 23x43); la prima volta si costruisce dagli ordini passati con `.venv/bin/python libreria_calzini.py --giorni 400`. Un calzino senza nessun file finisce in rosso nella checklist con il nome del file da mettere in `a-mano`. Cartella cambiabile con `CS_LIBRERIA_CALZINI`; sul server non c'è e lì vale solo Customily.
- **Calzini Bienjugado col nome, non su Customily** (Grid, Bolt, Madrid e gli altri "Calzini Padel - ..."): `nomi_bienjugado.py` scrive "Testo da stampare" sulla base in `libreria-calzini/bienjugado/senza-logo/<handle>.png`, col font in `libreria-calzini/bienjugado/font/` (non sono nel repository). Colore, misura e posizione vengono da `3-all-custom.ai`. Un nome che non si può fare (lettera che il font non ha, base mancante) finisce nel riepilogo con "nome non composto". Nei "Chiquita" si toglie anche la riga bianca che il file di Customily ha a metà.
- `--rigenera AAAA-MM-GG --dal ISO --al ISO` rifà DDT e file di stampa di un giorno già fatto (es. cartella cancellata): prende gli ordini con `auto-stampato` creati in quella fascia, anche se evasi, e non mette tag né manda l'esito.
- La pulizia della domenica alle 23:59 (`--pulisci`) cancella le cartelle con il nome a data delle settimane precedenti e tiene quella in corso (domenica 6/12 cancella fino al 29/11 compreso, tiene dal 30/11 al 6/12).
- Calzini Ciucciami "Personalizzato Bello ... ma la figa?!" e "... ma il c***o?!": il file di Customily ha solo lo sfondo (la scritta è solo nell'anteprima), quindi `bello.py` aggiunge in alto, nelle due metà, "BELLO <testo del cliente> MA LA / FIGA!?" (o "MA IL / CA**O!?") con lo stile dei calzini "Bello il <sport>" (font `fonts/GROBOLD.ttf`). Caratteri che il font non ha e testo vuoto finiscono negli avvisi della checklist. Per un singolo ordine: `python bello.py <file.png> "<testo>" figa|cazzo <uscita.png>`.
- Il font Noto Sans è distribuito con licenza SIL Open Font License.

La chiave serve solo per la funzione `tc_mattino_dati` (`sql/automazione-mattino.sql`). Per revocarla basta cambiare il segreto nel Vault.

## Sul Mac mini

- Gira come servizio di sistema (`it.tcfactory.mattino.plist`) con l'utente `csauto`, anche se nessuno è collegato. Registro: `~/shopify-mattino/mattino.log`.
- Con `CS_PROVA=1` nel file `.env` il giro non mette tag e non chiude lotti.
- A fine giro chiama `tc_mattino_esito`. Se alle 5:30 non è arrivato nulla, il controllo in `sql/automazione-mattino-esito.sql` passa i lotti al secondario e apre un task di verifica.

## Sul server (Railway)

Lo stesso script gira in un container sul progetto Railway `creative-system` dell'account T&C (servizio `mattino`, disco `mattino-dati` su /data, Amsterdam; configurazione in `.railway/railway.ts`, si applica con `npm install`, `railway config plan` e `railway config apply`; si pubblica con `railway up --service mattino`): programmazione `0 3,4 * * *` in UTC e `--solo-ora 5`, così parte alle 5 di Roma sia con l'ora solare sia con quella legale (l'altra esecuzione esce subito senza scrivere nulla).

- `--libreria-remota`: la libreria DTF (grafiche, bandiere, `mappa-prodotti.csv`, font Impact) arriva dal bucket privato `dtf-libreria` (`sql/dtf-libreria.sql`) tramite la funzione `file-mattino`, azione `libreria`; si scaricano solo i file nuovi o cambiati in `/data` (volume). Una grafica nuova va caricata anche lì.
- Variabili: `CS_SUPABASE_URL`, `CS_ANON_KEY`, `CS_AUTOMAZIONE_KEY`, `CS_CANCELLA_DOPO_CARICAMENTO=1` (la cartella del giorno si cancella solo se è tutta nel gestionale).
- Mattine di prova, affiancate al Mac in sede: `CS_PROVA=1` (niente tag né esito), `CS_PREFISSO_GESTIONALE=prova-server` (i file vanno in `prova-server/AAAA-MM-GG`, che la scheda non mostra), `CS_NOME_REGISTRO=mattino-server` (registro a parte). Per passare al server vero si tolgono queste tre e si fermano i servizi sul Mac.
- La pulizia della domenica del bucket la fa il Mac in sede (`--pulisci`, anche `prova-server/`); col server vero servirà un secondo servizio Railway con `--pulisci`.
