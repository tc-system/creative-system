// Testi delle mail automatiche, modificabili da Centro di controllo → Mail (tabella mail_testi, sql/mail-testi.sql).
//
// Regole dei modelli (uguali in js/mail-automatiche.js e in tc_mail_componi, sql/mail-testi.sql):
//   • {variabile} prende il valore; se il valore è vuoto la riga sparisce, tranne per le variabili «in linea»
//     (nome, cliente, ordine, dettagli, consegna) che spariscono da sole lasciando la riga ("Ciao {nome}," → "Ciao,")
//   • una riga che inizia con {se:condizione} resta solo se la condizione è vera
//   • più righe vuote di fila diventano una sola
// Se il testo nel database manca o è vuoto si usa quello scritto qui nel codice (riserva).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
export type Valori = Record<string, string | number | boolean | null | undefined>;

export const IN_LINEA = new Set(['nome', 'cliente', 'ordine', 'dettagli', 'consegna']);

export function componi(modello: string, v: Valori): string {
  const righe: string[] = [];
  for (const riga of String(modello || '').replace(/\r\n/g, '\n').split('\n')) {
    let r = riga;
    const se = r.match(/^\{se:(\w+)\}\s?/);
    if (se) {
      if (!v[se[1]]) continue;
      r = r.slice(se[0].length);
    }
    let salta = false;
    r = r.replace(/ ?\{(\w+)\}/g, (tutto, k) => {
      const x = v[k];
      if (x === null || x === undefined || x === '' || x === false) {
        if (!IN_LINEA.has(k)) salta = true;
        return '';
      }
      return (tutto.startsWith(' ') ? ' ' : '') + String(x);
    });
    if (!salta) righe.push(r.replace(/[ \t]+$/, ''));
  }
  return righe.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Oggetto: una riga sola, senza trattini rimasti in fondo («… - ordine 12 - » quando manca il cliente)
export const componiOggetto = (modello: string, v: Valori) => componi(modello, v).split('\n')[0].replace(/(\s+-)+\s*$/, '').trim();

// Tutti i testi in una lettura sola (tenuti un minuto: la funzione può restare accesa tra un giro e l'altro);
// se la tabella non risponde restano le riserve del codice
let cache: { at: number; testi: Map<string, Row> } | null = null;
export async function testiMail(db: SupabaseClient): Promise<Map<string, Row>> {
  if (cache && Date.now() - cache.at < 60_000) return cache.testi;
  const { data, error } = await db.from('mail_testi').select('id, oggetto, testo');
  const testi = new Map((data || []).map((r: Row) => [r.id, r]));
  if (!error) cache = { at: Date.now(), testi };
  return testi;
}

export function mailDaModello(testi: Map<string, Row>, id: string, riserva: { oggetto: string; testo: string }, v: Valori) {
  const t = testi.get(id);
  const oggetto = (t?.oggetto || '').trim() || riserva.oggetto;
  const testo = (t?.testo || '').trim() || riserva.testo;
  return { oggetto: componiOggetto(oggetto, v), testo: componi(testo, v) };
}

// ── Testi originali (riserva e «Ripristina» nella pagina): devono restare uguali a quelli in sql/mail-testi.sql ──
export const ORIGINALI: Record<string, { oggetto: string; testo: string }> = {
  'richiesta-dati': {
    oggetto: 'Ordine {ordine}: ci servono dei dati per spedirlo',
    testo: `Ciao {nome},

ti scriviamo per l'ordine {ordine} perché {motivo}

Indirizzo che ci hai lasciato: {indirizzo}

Ci scrivi {cosa_chiediamo}? Appena ci rispondi spediamo. Grazie!

Questa è una mail di sistema generata automaticamente, ma puoi rispondere direttamente qui: la leggiamo noi.

{negozio}`,
  },
  'richiesta-dati-promemoria': {
    oggetto: 'Promemoria · Ordine {ordine}: ci servono dei dati per spedirlo',
    testo: `Ciao {nome},

ti riscriviamo per l'ordine {ordine} perché {motivo}

Indirizzo che ci hai lasciato: {indirizzo}

Ci scrivi {cosa_chiediamo}? Appena ci rispondi spediamo. Grazie!

Questa è una mail di sistema generata automaticamente, ma puoi rispondere direttamente qui: la leggiamo noi.

{negozio}`,
  },
  'giacenza': {
    oggetto: 'Il tuo ordine {ordine} è fermo da GLS',
    testo: `Ciao {nome},
il corriere GLS non è riuscito a consegnare il tuo ordine {ordine} e ora il pacco è fermo nel loro deposito.

L'indirizzo di consegna che abbiamo è: {indirizzo}

Sull'etichetta del corriere però risulta: {indirizzo_etichetta}
{se:indirizzo_diverso}Controlla e confermaci l'indirizzo completo, con numero civico, frazione, interno e nome sul campanello.

Rispondi a questa mail scegliendo come vuoi riceverlo:
1. Nuova consegna allo stesso indirizzo, con una telefonata del corriere prima di passare.
2. Consegna a un altro indirizzo, oppure all'indirizzo corretto: scrivici l'indirizzo completo, con frazione, interno e nome sul campanello se servono.
3. Ritiro alla sede GLS della tua zona.

{se:senza_telefono}Scrivici anche un numero di telefono: serve al corriere per avvisarti.

GLS tiene il pacco solo per pochi giorni, poi torna da noi: rispondici appena puoi.

Grazie,
{negozio}`,
  },
  'giacenza-sollecito': {
    oggetto: 'Il tuo ordine {ordine} è fermo da GLS',
    testo: `Ciao {nome},
ti riscriviamo per il tuo ordine {ordine}: il pacco è ancora fermo nel deposito GLS e non abbiamo ricevuto la tua risposta.

{se:rientro_oggi}GLS può rimandarcelo indietro già da oggi: rispondici subito, così diamo le istruzioni al corriere.
{se:rientro_dopo}Da {rientro} GLS può rimandarcelo indietro: rispondici prima di quel giorno.

L'indirizzo di consegna che abbiamo è: {indirizzo}

Rispondi a questa mail scegliendo come vuoi riceverlo:
1. Nuova consegna allo stesso indirizzo, con una telefonata del corriere prima di passare.
2. Consegna a un altro indirizzo, oppure all'indirizzo corretto: scrivici l'indirizzo completo, con frazione, interno e nome sul campanello se servono.
3. Ritiro alla sede GLS della tua zona.

{se:senza_telefono}Scrivici anche un numero di telefono: serve al corriere per avvisarti.

Grazie,
{negozio}`,
  },
  'avviso-in-consegna': {
    oggetto: "Oggi ti arriva l'ordine {ordine}",
    testo: `Ciao {nome},
oggi il corriere GLS consegna il tuo ordine {ordine}.

Puoi seguire la consegna qua:
{tracking}
{link}

Grazie,
{negozio}`,
  },
  'avviso-mancata': {
    oggetto: "Il corriere non è riuscito a consegnare l'ordine {ordine}",
    testo: `Ciao {nome},
oggi il corriere GLS è passato per consegnare il tuo ordine {ordine}, ma non è riuscito a consegnarlo.

{se:da_prenotare}GLS ti ha mandato una mail o un SMS per prenotare la nuova consegna: prenotala entro 3 giorni lavorativi, così il pacco non va in giacenza.
{se:chiuso}Il corriere ha trovato chiuso: riproverà il giorno lavorativo successivo.
{se:altro_motivo}Il corriere riproverà il primo giorno lavorativo disponibile.

Se vuoi darci indicazioni per il corriere (citofono, interno, nome sul campanello, orari in cui sei a casa), rispondi a questa mail.

Puoi seguire la spedizione qua:
{tracking}
{link}

Grazie,
{negozio}`,
  },
  'avviso-gls-point': {
    oggetto: 'Il tuo ordine {ordine} ti aspetta al GLS Point',
    testo: `Ciao {nome},
il tuo ordine {ordine} è disponibile per il ritiro presso il GLS Point:
{punto}

Ritiralo appena puoi: dopo alcuni giorni il pacco non è più disponibile al punto e torna indietro.

Lo trovi anche qua:
{tracking}
{link}

Grazie,
{negozio}`,
  },
  'avviso-fermo': {
    oggetto: "Aggiornamento sulla spedizione dell'ordine {ordine}",
    testo: `Ciao {nome},
ti scriviamo perché il pacco del tuo ordine {ordine} risulta fermo sul tracking GLS da qualche giorno: l'ultimo aggiornamento è di {ultimo_aggiornamento}.

Lo stiamo seguendo e ti scriviamo appena si muove. Puoi controllare anche tu qua:
{tracking}
{link}

Grazie,
{negozio}`,
  },
  'avviso-consegna-terzi': {
    oggetto: 'Il tuo ordine {ordine} è stato consegnato',
    testo: `Ciao {nome},
{se:punto_ritiro}GLS ci segnala che {data_consegna} ha lasciato il tuo ordine {ordine} presso: {firma}.
{se:firmato_da_altri}GLS ci segnala che {data_consegna} ha consegnato il tuo ordine {ordine}, con la firma di: {firma}.

{se:punto_ritiro}Puoi ritirarlo lì.
{se:firmato_da_altri}Se non l'hai ancora ricevuto, controlla presso vicini, familiari o portineria.
Se non lo trovi, rispondi a questa mail e ti aiutiamo.

Grazie,
{negozio}`,
  },
  'ordine-partito': {
    oggetto: '',
    testo: `{saluto}
{se:tu}l'ordine è in viaggio, puoi seguire la spedizione qua: {tracking}
{se:lei}l'ordine è in viaggio, può seguire la spedizione qua: {tracking}
{link}`,
  },
  'ordine-non-trovato': {
    oggetto: '',
    testo: `{saluto}
{se:tu}non troviamo l'ordine di cui ci scrivi: forse l'hai fatto con un'altra email o a un altro nome.
{se:tu}Ci mandi il numero dell'ordine (lo trovi nella mail di conferma) e il nome e cognome con cui l'hai fatto? Appena ci rispondi lo controlliamo.
{se:lei}non troviamo l'ordine di cui ci scrive: forse l'ha fatto con un'altra email o a un altro nome.
{se:lei}Ci può mandare il numero dell'ordine (lo trova nella mail di conferma) e il nome e cognome con cui l'ha fatto? Appena ci risponde lo controlliamo.

A presto,
{negozio}`,
  },
  'ordine-non-trovato-staff': {
    oggetto: '',
    testo: `{saluto}
{se:tu}con le informazioni che hai fornito non riusciamo a collegare la tua richiesta a nessun ordine, quindi non siamo in grado di aiutarti.
{se:tu}La tua mail passa a una persona dello staff di {negozio}, che ti risponde appena possibile.
{se:lei}con le informazioni che ha fornito non riusciamo a collegare la sua richiesta a nessun ordine, quindi non siamo in grado di aiutarla.
{se:lei}La sua mail passa a una persona dello staff di {negozio}, che le risponde appena possibile.

A presto,
{negozio}`,
  },
  'dati-discordanti': {
    oggetto: '',
    testo: `{saluto}
{se:tu}non possiamo prendere in carico la tua richiesta perché i dati che ci hai dato (email e nome) non corrispondono a quelli dell'ordine.
{se:lei}non possiamo prendere in carico la sua richiesta perché i dati che ci ha dato (email e nome) non corrispondono a quelli dell'ordine.

A presto,
{negozio}`,
  },
  'conferma-ordine-cambio': {
    oggetto: '',
    testo: `{saluto}
{se:tu}prima di cambiare l'articolo ci confermi che l'ordine è il {ordine}, con questi prodotti?
{se:lei}prima di cambiare l'articolo ci conferma che l'ordine è il {ordine}, con questi prodotti?
{articoli}

{se:tu}Rispondi a questa mail con un «sì» e procediamo col cambio.
{se:lei}Risponda a questa mail con un «sì» e procediamo col cambio.

A presto,
{negozio}`,
  },
  'disconoscimento-conferma': {
    oggetto: 'Il tuo ordine {ordine}',
    testo: `Ciao {nome},
abbiamo ricevuto il modulo firmato per la spedizione {tracking} e l'abbiamo inviato a GLS per aprire la verifica sulla consegna.
Intanto prepariamo di nuovo il tuo ordine {ordine}: ti scriviamo il nuovo tracking appena parte.

A presto,
{negozio}`,
  },
  'gls-correzione': {
    oggetto: 'Correzione indirizzo - Spedizione {tracking} - ordine {ordine} - {cliente}',
    testo: `Buongiorno,
per la spedizione {tracking} (ordine {ordine}) destinata a {cliente} vi chiediamo di correggere l'indirizzo di consegna.

Indirizzo corretto:
{indirizzo_corretto}
Telefono: {telefono}

Indirizzo sull'etichetta: {indirizzo_etichetta}

Grazie per la collaborazione.`,
  },
  'gls-sollecito': {
    oggetto: '{tracking} - Sollecito consegna - ordine {ordine} - {cliente}',
    testo: `Buongiorno,
vi sollecitiamo la consegna della spedizione {tracking} (ordine {ordine}) destinata a {cliente}: il destinatario ci ha scritto perché non l'ha ancora ricevuta.

Spedita il: {spedita_il}
Ultimo aggiornamento sul tracking: {ultimo_aggiornamento}
Indirizzo di consegna: {indirizzo}
Telefono: {telefono}

{se:non_ritirata}Sul tracking non risulta nessuna scansione dopo la creazione dell'etichetta: se il pacco è stato rietichettato, ci indicate il nuovo numero di spedizione?
Potete verificare dove si trova il pacco e farlo consegnare il prima possibile? Fateci sapere la data di consegna prevista.

Grazie per la collaborazione.`,
  },
  'cliente-sollecito': {
    oggetto: 'Re: {ordine}',
    testo: `Ciao {nome},
ci dispiace per l'attesa: abbiamo controllato la spedizione del tuo ordine {ordine} e {situazione}.
{se:primo}Abbiamo appena sollecitato GLS perché te la consegni il prima possibile.
{se:secondo}Abbiamo appena mandato un secondo sollecito a GLS perché te la consegni il prima possibile.
Appena ci rispondono ti aggiorniamo.

Numero di spedizione GLS: {tracking}`,
  },
  'gls-sollecito-secondo': {
    oggetto: '{tracking} - Secondo sollecito consegna - ordine {ordine} - {cliente}',
    testo: `Buongiorno,
vi scriviamo di nuovo per la spedizione {tracking} (ordine {ordine}) destinata a {cliente}: il destinatario non l'ha ancora ricevuta e ci ha scritto di nuovo.
Vi avevamo già scritto il: {scritto_il}

Spedita il: {spedita_il}
Ultimo aggiornamento sul tracking: {ultimo_aggiornamento}
Indirizzo di consegna: {indirizzo}
Telefono: {telefono}

{se:non_ritirata}Sul tracking non risulta nessuna scansione dopo la creazione dell'etichetta: se il pacco è stato rietichettato, ci indicate il nuovo numero di spedizione?
Potete verificare dove si trova il pacco e farlo consegnare il prima possibile? Fateci sapere la data di consegna prevista.

Grazie per la collaborazione.`,
  },
  'gls-rietichettata': {
    oggetto: 'Verifica ritiro - Spedizione {tracking} - ordine {ordine} - {cliente}',
    testo: `Buongiorno,
siamo il mittente della spedizione {tracking}{dettagli}: sul tracking non risulta ancora nessuna scansione.

Potete verificare se il pacco è stato ritirato? Se è stato rietichettato con un altro numero, ci indicate il nuovo numero di spedizione?

Grazie per la collaborazione.`,
  },
  'gls-disconoscimento': {
    oggetto: 'Disconoscimento firma - Spedizione {tracking} - rif. {ordine} - {cliente}',
    testo: `Buongiorno,
il destinatario della spedizione {tracking}{dettagli}, risulta consegnata{consegna}, ma dichiara di non aver ricevuto la merce e disconosce la firma.

In allegato la dichiarazione autografa di disconoscimento firma e il documento d'identità del destinatario.
Vi chiediamo di aprire la pratica e di farci sapere l'esito.

Grazie,`,
  },
};

export const mailOriginale = (testi: Map<string, Row>, id: string, v: Valori) => mailDaModello(testi, id, ORIGINALI[id], v);
