// T&C Factory — Errori d'invio delle mail spiegati in italiano semplice
//
// Aruba (o il server del destinatario) risponde con codici tecnici tipo
// "556 5.1.10 ... gls-italy.it dominio non valido / invalid destination domain".
// Qui diventano una frase che dice cosa è successo e cosa fare; in fondo resta il codice
// tra parentesi, utile se serve chiedere ad Aruba.

// Domini scritti male che capitano davvero, con quello giusto
const DOMINI_GIUSTI: Record<string, string> = {
  'gls-italy.it': 'gls-italy.com',
  'gls.it': 'gls-italy.com',
  'gmail.it': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gmail.con': 'gmail.com',
  'hotmail.con': 'hotmail.com',
  'libero.com': 'libero.it',
  'virgilio.com': 'virgilio.it',
};

const codiceDi = (msg: string) => msg.match(/\b([245]\d\d)[\s-]+([245]\.\d{1,3}\.\d{1,3})\b/)?.slice(1).join(' ')
  || msg.match(/\b([245]\.\d{1,3}\.\d{1,3})\b/)?.[1]
  || msg.match(/\b(5\d\d|4\d\d)\b/)?.[1] || '';

// Indirizzo o dominio citato nel messaggio, altrimenti il primo destinatario
function chiDi(msg: string, destinatari: string[]): { indirizzo: string; dominio: string } {
  const mail = msg.match(/[^\s<>"',;:]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i)?.[0];
  const dom = msg.match(/([a-z0-9-]+(?:\.[a-z0-9-]+)+)\s+(?:dominio|domain)/i)?.[1];
  const indirizzo = mail || destinatari.find(d => dom && d.toLowerCase().endsWith('@' + dom.toLowerCase())) || destinatari[0] || '';
  const dominio = (dom || indirizzo.split('@')[1] || '').toLowerCase();
  return { indirizzo, dominio };
}

export function spiegaErroreInvio(e: unknown, destinatari: string[] = []): string {
  const msg = (e instanceof Error ? e.message : String(e)).trim();
  const codice = codiceDi(msg);
  const coda = codice ? ` (codice ${codice})` : '';
  const { indirizzo, dominio } = chiDi(msg, destinatari);
  const chi = indirizzo ? `«${indirizzo}»` : 'del destinatario';

  // Dominio inesistente: dopo la @ c'è qualcosa di sbagliato
  if (/5\.1\.10|5\.1\.2|dominio non valido|invalid destination domain|domain not found|no mx|host not found|unrouteable/i.test(msg)) {
    const giusto = DOMINI_GIUSTI[dominio];
    return `L'indirizzo ${chi} è sbagliato: il dominio «${dominio || '?'}» (la parte dopo la @) non esiste, quindi la mail non può arrivare.`
      + (giusto ? ` Probabilmente è «${giusto}»: correggi l'indirizzo e invia di nuovo.` : ' Controlla come è scritto, correggilo e invia di nuovo.') + coda;
  }
  // Casella inesistente: il dominio va bene, la persona no
  if (/5\.1\.1\b|user unknown|unknown user|no such user|does not exist|mailbox unavailable|recipient address rejected|utente sconosciuto|inesistente/i.test(msg)) {
    return `L'indirizzo ${chi} non esiste: il server del destinatario non ha una casella con questo nome. Controlla se è scritto bene (lettere, punti, trattini) e invia di nuovo.${coda}`;
  }
  // Casella piena
  if (/5\.2\.2|4\.2\.2|mailbox full|quota|over quota|casella piena/i.test(msg)) {
    return `La casella ${chi} è piena e non riceve altre mail. Non dipende da noi: riprova più tardi o contatta la persona in un altro modo.${coda}`;
  }
  // Mail troppo grande
  if (/5\.3\.4|5\.2\.3|552|message (size|too large)|too big|dimensione/i.test(msg)) {
    return `La mail è troppo grande per essere accettata. Togli o riduci gli allegati e invia di nuovo.${coda}`;
  }
  // Rifiuto temporaneo di Aruba (abbiamo già riprovato da soli)
  if (/temporaneamente rifiutata|temporarily rejected|try again later|(?<![\d.])4\.\d{1,3}\.\d{1,3}|^4\d\d\b|greylist/i.test(msg)) {
    return `Il server di posta in questo momento sta rifiutando gli invii (blocco temporaneo, abbiamo già riprovato più volte). Aspetta qualche minuto e invia di nuovo.${coda}`;
  }
  // Password / accesso della nostra casella
  if (/535|5\.7\.8|authentication|auth failed|invalid login|credenziali|password/i.test(msg)) {
    return `Aruba non accetta la password della nostra casella da cui parte la mail. Va controllata la password della casella nelle impostazioni (non dipende dal destinatario).${coda}`;
  }
  // Spam / regole del destinatario
  if (/5\.7\.\d|spam|blocked|blacklist|policy|rejected for policy|bloccat/i.test(msg)) {
    return `Il server del destinatario ${chi} ha bloccato la mail per le sue regole antispam. Prova a togliere link o allegati, oppure contatta la persona in un altro modo.${coda}`;
  }
  // Tutti i destinatari rifiutati senza un motivo riconosciuto
  if (/all recipients were rejected|recipients? (were )?rejected/i.test(msg)) {
    return `Il server di posta ha rifiutato l'indirizzo ${chi}. Controlla che sia scritto bene e invia di nuovo.${coda}`;
  }
  // Server che non risponde
  if (/timeout|timed out|ETIMEDOUT|ECONNREFUSED|ECONNRESET|connection (closed|refused)|greeting never received|socket/i.test(msg)) {
    return `Il server di posta non ha risposto (problema di connessione). Aspetta un minuto e invia di nuovo; se ricapita, controlla prima in Inviata che non sia partita.`;
  }
  // Messaggi già scritti da noi in italiano: restano come sono
  if (/^(Manca|Il Mac mini|Invio dal Mac mini)/.test(msg)) return msg;
  return `Il server di posta ha rifiutato la mail. Risposta del server: ${msg}`;
}
