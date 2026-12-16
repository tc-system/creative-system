// Regole di testo del sollecito a GLS (sollecito-gls.ts). diceSollecito e diceSecondo sono uguali a quelle in js/mail.js.

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

// «Abbiamo già sollecitato GLS», «abbiamo fatto un sollecito al corriere», «solleciteremo GLS»: lo facciamo noi, nella stessa frase
export function diceSollecito(testo: string) {
  return String(testo || '').split(/[.!?\n]+/).some(f => /\b(gls|corriere)\b/i.test(f)
    && /\b(abbiamo|ho|stiamo|sto)\b.*\bsollecit|\bsollecit(iamo|eremo|erò)(?![a-zà-ù])/i.test(f)
    && !/\bnon\s+(abbiamo|ho|stiamo|sto|sollecit)|\b(tuo|suo|vostro)\s+(\S+\s+)?sollecito/i.test(f));
}

// «Mandiamo un secondo sollecito a GLS», «sollecitiamo di nuovo il corriere»: il secondo si manda sempre a mano
export function diceSecondo(testo: string) {
  return String(testo || '').split(/[.!?\n]+/).some(f => /\b(gls|corriere)\b/i.test(f)
    && /\b(secondo|nuovo|altro|ulteriore)\s+sollecito\b|\b(di nuovo|nuovamente|ancora)\b.*\bsollecit|\bsollecit\S*\s+(di nuovo|nuovamente|ancora)\b/i.test(f)
    && !/\bnon\s+(abbiamo|ho|stiamo|sto|sollecit)|\b(tuo|suo|vostro)\s+(\S+\s+)?sollecito/i.test(f));
}

const pulito = (n: unknown) => String(n ?? '').replace(/^#/, '').trim().toLowerCase();
const cita = (testo: string, x: string) => !!x && new RegExp(`(?<![a-z0-9])${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'i').test(testo);

// Spedizioni non consegnate del cliente di cui parla la risposta: quelle citate (tracking o numero d'ordine),
// poi quelle degli ordini del task, infine l'unica aperta. Nel dubbio nessuna.
export function scegliSpedizioni(testo: string, aperte: Row[], citati: Row[]): Row[] {
  const nelTesto = aperte.filter(s => cita(testo, pulito(s.numero)) || cita(testo, pulito(s.ordine?.numero)));
  if (nelTesto.length) return nelTesto;
  const delTask = aperte.filter(s => citati.some(c => c.negozio === s.ordine?.store_id && pulito(c.numero) === pulito(s.ordine?.numero)));
  if (delTask.length === 1) return delTask;
  return aperte.length === 1 ? aperte : [];
}
