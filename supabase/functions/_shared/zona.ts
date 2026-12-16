// CAP e provincia di un ordine non cambiano mai, a meno che non lo chieda il cliente (Riccardo 2026-12-16).
// L'indirizzo letto dalla mail passa di qui prima di andare su Shopify o a GLS (cambio, svincolo, correzione):
//   • CAP uguale a quello dell'ordine, o stessa città: la provincia resta quella dell'ordine
//   • CAP diverso: vale solo se il cliente l'ha scritto in una sua mail; se la città è la stessa torna quello dell'ordine
//   • città diversa senza un CAP scritto dal cliente: il CAP si toglie e decide una persona

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const normCitta = (c: unknown) => String(c ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
const normCap = (c: unknown) => String(c ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Il CAP compare in quello che ha scritto il cliente (non dentro un telefono o un altro numero)
export function capScritto(cap: unknown, testi: unknown[]) {
  const c = normCap(cap);
  if (!c) return false;
  const re = new RegExp(`(?<![a-z0-9])${c.split('').join('[ \\t-]?')}(?![a-z0-9])`, 'i');
  return testi.some(t => re.test(String(t ?? '')));
}

// n: indirizzo letto dalla mail. ordine: indirizzo dell'ordine. sigla: provincia dell'ordine in 2 lettere ('' se non si sa).
// testi: solo mail scritte dal cliente, senza le parti citate.
export function proteggiZona(n: Row, ordine: Row, sigla: string, testi: unknown[]): { indirizzo: Row; dubbio: string } {
  const capOrdine = String(ordine?.cap ?? '').trim(), cap = String(n?.cap ?? '').trim();
  if (!capOrdine || (!cap && !normCitta(n?.citta))) return { indirizzo: n, dubbio: '' };   // solo via o civico: la zona è già quella dell'ordine
  const stessaCitta = !normCitta(n.citta) || normCitta(n.citta) === normCitta(ordine.citta);
  const dellOrdine = { provincia: sigla || '', provincia_ordine: true };
  if (normCap(cap) === normCap(capOrdine)) return { indirizzo: { ...n, ...dellOrdine }, dubbio: '' };
  if (cap && capScritto(cap, testi)) return { indirizzo: stessaCitta ? { ...n, ...dellOrdine } : n, dubbio: '' };
  if (stessaCitta) return { indirizzo: { ...n, cap: capOrdine, citta: n.citta || ordine.citta, ...dellOrdine }, dubbio: '' };
  return {
    indirizzo: { ...n, cap: '' },
    dubbio: `Il cliente indica ${n.citta} ma non ha scritto il CAP (l'ordine è ${capOrdine} ${ordine.citta || ''}): CAP e provincia non si cambiano da soli, controlla con lui.`,
  };
}

// CAP o provincia corretti: la bozza per il cliente deve riportare gli stessi
export function bozzaConZona(bozza: string, prima: Row, dopo: Row) {
  let b = String(bozza || '');
  const cap = String(prima?.cap || '').trim(), pr = String(prima?.provincia || '').trim();
  if (cap && dopo.cap && cap !== dopo.cap) b = b.replaceAll(cap, dopo.cap);
  if (pr && dopo.provincia && pr.toUpperCase() !== dopo.provincia) b = b.replaceAll(`(${pr})`, `(${dopo.provincia})`);
  return b;
}
