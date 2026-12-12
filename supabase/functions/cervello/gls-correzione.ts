// T&C Factory — Correzione dell'indirizzo di un pacco già partito: mail automatica a GLS.
//
// Il cliente corregge l'indirizzo di un ordine già spedito e in viaggio (nessuna giacenza: per quella
// c'è lo svincolo). Shopify non serve più: il pacco lo devia GLS. Il cervello scrive da solo alla sede
// di partenza (Lucca) da riccardo@tcfactory.it, col tracking nell'oggetto, se:
//   • la mail chiede solo il cambio d'indirizzo e cita un solo ordine, che è del mittente;
//   • il mittente è autentico (Aruba) oppure scrive dal modulo contatti col telefono dell'ordine;
//   • il pacco è in viaggio, senza problemi, e per quel tracking GLS non ha già avuto una correzione.
// La risposta al cliente resta a una persona; nel task la nota dice che GLS è già stata avvisata.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { inviaNuova } from '../_shared/mail.ts';
import { haCivico } from '../_shared/ordini-dati.ts';
import { mittenteVerificato } from './indirizzi.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

// Sede GLS di partenza dei nostri pacchi (la stessa delle pratiche di Resi e reclami)
export const GLS_MAIL = 'lucca@gls-italy.com';
export const GLS_CASELLA = 'tcfactory';   // a GLS si scrive sempre da riccardo@tcfactory.it, non dalla casella del negozio

const senzaCancelletto = (n: unknown) => String(n ?? '').replace(/^#/, '').trim();
const semplice = (s: unknown) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const cifre9 = (s: unknown) => String(s || '').replace(/\D/g, '').slice(-9);
const daModuloContatti = (mail: Row) => /@shopify\.com>?$/i.test(mail.message_id || '');

// Telefono dell'ordine scritto nella mail (il modulo contatti ha il campo Phone)
function telefonoDellOrdine(mail: Row, ordine: Row) {
  const tel = cifre9(ordine.telefono);
  return tel.length === 9 && String(mail.testo || '').replace(/\D/g, '').includes(tel);
}

// Indirizzo da dare a GLS: CAP e provincia mancanti si prendono dall'ordine solo se la città è la stessa
// (il cliente ha corretto via o nome del paese, non la zona)
function indirizzoPerGls(n: Row, etichetta: Row) {
  if (!haCivico(n.via)) return null;
  const citta = String(n.citta || '').trim() || String(etichetta.citta || '').trim();
  const stessa = !String(n.citta || '').trim() || (() => {
    const a = semplice(n.citta), b = semplice(etichetta.citta);
    return !!a && !!b && (a.startsWith(b) || b.startsWith(a));
  })();
  const cap = String(n.cap || '').trim() || (stessa ? String(etichetta.cap || '').trim() : '');
  if (!citta || !/^\d{5}$/.test(cap)) return null;
  const paese = String(n.paese || 'IT').toUpperCase();
  if (paese !== 'IT') return null;
  const provincia = String(n.provincia || '').trim().toUpperCase();
  return { presso: String(n.presso || '').trim(), via: String(n.via).trim(), cap, citta, provincia };
}

// Se la correzione può partire: dati per la mail, altrimenti il motivo (o null se non c'entra)
export function correzioneGls(a: Row, mail: Row, mittente: string, ordini: Row[], tracciate: Row[]):
  { ok: true; ordine: Row; tracking: Row; indirizzo: Row; telefono: string } | { ok: false; motivo: string } | null {
  if (a.categoria !== 'modifica_ordine' || a.modifica !== 'indirizzo') return null;
  const cercato = senzaCancelletto(a.ordine_modifica);
  const trovati = ordini.filter(o => senzaCancelletto(o.numero) === cercato);
  if (trovati.length !== 1) return null;
  const ordine = trovati[0];
  const t = tracciate.find(x => x.ordine_id === ordine.id);
  // Solo i pacchi in viaggio: prima della spedizione si cambia Shopify, in giacenza si fa lo svincolo
  if (!t || t.stato !== 'in_viaggio' || t.consegnata_at) return null;
  if (t.problema) return { ok: false, motivo: `il pacco ha un problema GLS (${t.problema}): serve lo svincolo, non la correzione` };
  if ((ordine.email || '').toLowerCase() !== mittente) return { ok: false, motivo: 'l\'ordine ha un\'email diversa dal mittente' };
  const autentico = daModuloContatti(mail) ? telefonoDellOrdine(mail, ordine) : mittenteVerificato(mail.autenticazione, mittente);
  if (!autentico) return { ok: false, motivo: daModuloContatti(mail) ? 'dal modulo contatti senza il telefono dell\'ordine' : 'mittente non verificato' };
  const indirizzo = indirizzoPerGls(a.nuovo_indirizzo || {}, ordine.indirizzo || {});
  if (!indirizzo) return { ok: false, motivo: 'indirizzo nuovo incompleto (via con civico, CAP e città)' };
  const telefono = String(a.memoria?.telefono || '').replace(/[^\d+]/g, '') || String(ordine.telefono || '');
  return { ok: true, ordine, tracking: t, indirizzo, telefono };
}

const rigaIndirizzo = (i: Row) => [
  i.presso, i.via, `${i.cap || ''} ${i.citta || ''}${i.provincia ? ` (${i.provincia})` : ''}`.trim(),
].map(s => String(s || '').trim()).filter(Boolean);

export function testoGls(c: { ordine: Row; tracking: Row; indirizzo: Row; telefono: string }) {
  const vecchio = c.tracking.indirizzo || c.ordine.indirizzo || {};
  return [
    'Buongiorno,',
    `per la spedizione ${c.tracking.numero} (ordine ${c.ordine.numero}) destinata a ${c.ordine.cliente || vecchio.nome || ''} vi chiediamo di correggere l'indirizzo di consegna.`,
    '',
    'Indirizzo corretto:',
    c.ordine.cliente || vecchio.nome || '',
    ...rigaIndirizzo(c.indirizzo),
    ...(c.telefono ? [`Telefono: ${c.telefono}`] : []),
    '',
    `Indirizzo sull'etichetta: ${[vecchio.via, `${vecchio.cap || ''} ${vecchio.citta || ''}`.trim(), vecchio.provincia].filter(Boolean).join(', ')}`,
    '',
    'Grazie per la collaborazione.',
  ].filter((r, i, tutte) => r !== '' || tutte[i - 1] !== '').join('\n');
}

// Manda la correzione, una volta sola per tracking. Ritorna i campi da mettere nell'analisi del task.
export async function mandaCorrezioneGls(db: SupabaseClient, c: Row): Promise<Row> {
  const tracking = c.tracking.numero;
  const { data: gia } = await db.from('tasks').select('id').eq('analisi->gls_correzione->>tracking', tracking)
    .not('analisi->gls_correzione->>inviata_at', 'is', null).limit(1);
  if (gia?.length) return { gls_correzione: { tracking, gia_mandata: true } };
  const { data: casella } = await db.from('mail_caselle').select('*').eq('id', GLS_CASELLA).maybeSingle();
  if (!casella) return { gls_correzione: { tracking, errore: 'casella riccardo@tcfactory.it non trovata' } };
  const oggetto = `Correzione indirizzo - Spedizione ${tracking} - ordine ${c.ordine.numero} - ${c.ordine.cliente || ''}`.replace(/ - $/, '');
  const testo = testoGls(c as { ordine: Row; tracking: Row; indirizzo: Row; telefono: string });
  try {
    await inviaNuova(db, casella, GLS_MAIL, 'GLS', oggetto, testo);
    return { gls_correzione: { tracking, a: GLS_MAIL, indirizzo: c.indirizzo, inviata_at: new Date().toISOString() } };
  } catch (e) {
    return { gls_correzione: { tracking, errore: String(e instanceof Error ? e.message : e).slice(0, 200) } };
  }
}
