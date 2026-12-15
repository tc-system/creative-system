// T&C Factory — Allegati delle mail letti dalla struttura (BODYSTRUCTURE) che dà il server IMAP.
// L'elenco è completo a qualsiasi peso e senza scaricare la mail: ci sono anche le foto «inline» (iPhone, Apple Mail,
// Gmail le mandano così), quelle dentro le mail inoltrate come allegato e quelle oltre i 2 MB.
// Ogni allegato ha la sua `parte` (es. "2.1"): si scarica solo quella, non tutta la mail.

import { decodeWords } from 'npm:postal-mime@2';
import { Imap } from './imap.ts';

export type Allegato = { nome: string; tipo: string; dimensione: number; parte: string; codifica?: string };
type Nodo = string | null | Nodo[];

// Immagini incorporate sotto questo peso: icone e loghi delle firme, non foto
const ICONA_MAX = 10_000;

// ── Lettura della risposta IMAP ──

// Parentesi → liste, "testo" e {n} → stringhe, NIL → null
export function leggiListe(testo: string, literal: Uint8Array[]): Nodo[] {
  const radice: Nodo[] = [];
  const pila: Nodo[][] = [radice];
  let lit = 0;
  const re = /\(|\)|"((?:[^"\\]|\\.)*)"|\{(\d+)\}|[^\s()"{}]+/g;
  for (let m = re.exec(testo); m; m = re.exec(testo)) {
    const cima = pila[pila.length - 1];
    if (m[0] === '(') { const l: Nodo[] = []; cima.push(l); pila.push(l); }
    else if (m[0] === ')') { if (pila.length > 1) pila.pop(); }
    else if (m[1] !== undefined) cima.push(m[1].replace(/\\(.)/g, '$1'));
    else if (m[2] !== undefined) cima.push(new TextDecoder().decode(literal[lit++] || new Uint8Array()));
    else cima.push(m[0].toUpperCase() === 'NIL' ? null : m[0]);
  }
  return radice;
}

const str = (n: Nodo | undefined) => typeof n === 'string' ? n : '';

function parametri(n: Nodo | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (Array.isArray(n)) for (let i = 0; i + 1 < n.length; i += 2) out.set(str(n[i]).toLowerCase(), str(n[i + 1]));
  return out;
}

const percento = (v: string, charset: string) => {
  const b: number[] = [];
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '%' && /^[0-9a-f]{2}$/i.test(v.slice(i + 1, i + 3))) { b.push(parseInt(v.slice(i + 1, i + 3), 16)); i += 2; }
    else b.push(...new TextEncoder().encode(v[i]));
  }
  try { return new TextDecoder(charset || 'utf-8').decode(new Uint8Array(b)); } catch { return new TextDecoder().decode(new Uint8Array(b)); }
};

// filename, filename*=utf-8''…, filename*0*=… (nomi lunghi spezzati), =?utf-8?…?=
function nomeDa(p: Map<string, string>, chiave: string): string {
  const intero = p.get(`${chiave}*`);
  let grezzo = intero ?? '', codificato = intero !== undefined;
  if (intero === undefined) {
    for (let i = 0; ; i++) {
      const c = p.get(`${chiave}*${i}*`), s = p.get(`${chiave}*${i}`);
      if (c === undefined && s === undefined) break;
      if (c !== undefined) codificato = true;
      grezzo += c ?? s;
    }
  }
  if (codificato) {
    const m = grezzo.match(/^([^']*)'[^']*'([\s\S]*)$/);
    return percento(m ? m[2] : grezzo, m?.[1] || 'utf-8').trim();
  }
  const v = grezzo || p.get(chiave) || '';
  return (v.includes('=?') ? decodeWords(v) : v).replace(/[\r\n\t]+/g, ' ').trim();
}

const ESTENSIONI: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/svg+xml': 'svg', 'application/pdf': 'pdf', 'message/rfc822': 'eml', 'text/plain': 'txt',
  'text/html': 'html', 'text/calendar': 'ics', 'video/quicktime': 'mov', 'application/zip': 'zip', 'application/octet-stream': 'bin',
};
// Firme digitali e ricevute tecniche: non sono file da guardare
const TECNICI = /^(application\/(x-)?pkcs7-signature|application\/pgp-signature|message\/(delivery-status|disposition-notification)|text\/rfc822-headers)$/;

export function allegatiDaStruttura(corpo: Nodo): Allegato[] {
  const out: Allegato[] = [];
  const visita = (n: Nodo, parte: string) => {
    if (!Array.isArray(n)) return;
    if (Array.isArray(n[0])) {   // multipart: i figli vengono prima del sottotipo
      n.filter(Array.isArray).slice(0, n.findIndex(x => !Array.isArray(x))).forEach((f, i) => visita(f, parte ? `${parte}.${i + 1}` : `${i + 1}`));
      return;
    }
    const tipo = `${str(n[0])}/${str(n[1])}`.toLowerCase();
    const sezione = parte || '1';
    const inoltrata = tipo === 'message/rfc822' && Array.isArray(n[8]);
    // Dopo i campi fissi: md5, disposizione (i testi hanno in più le righe, le mail inoltrate busta, corpo e righe)
    const disp = n[(inoltrata ? 10 : tipo.startsWith('text/') ? 8 : 7) + 1];
    const modo = Array.isArray(disp) ? str(disp[0]).toLowerCase() : '';
    const cid = str(n[3]);
    const codifica = str(n[5]).toLowerCase();
    const peso = Number(str(n[6])) || 0;
    const dimensione = codifica === 'base64' ? Math.floor(peso * 0.73) : peso;   // base64 con gli a capo: circa 73%
    let nome = nomeDa(parametri(Array.isArray(disp) ? disp[1] : null), 'filename') || nomeDa(parametri(n[2]), 'name');
    const salta = TECNICI.test(tipo)
      || (/^text\/(plain|html|enriched|x-amp-html|watch-html)$/.test(tipo) && !nome && modo !== 'attachment')   // il testo della mail
      || (tipo.startsWith('image/') && modo !== 'attachment' && (modo === 'inline' || !!cid) && dimensione < ICONA_MAX)
      || (tipo.startsWith('image/') && (/firma@cs/i.test(cid) || /^firma\.(png|jpe?g|gif)$/i.test(nome)));   // la nostra firma, anche citata dal cliente
    if (!salta) {
      if (!nome) nome = `${tipo.startsWith('image/') ? 'immagine' : inoltrata ? 'mail inoltrata' : 'allegato'}-${out.length + 1}.${ESTENSIONI[tipo] || tipo.split('/')[1].replace(/^x-/, '').slice(0, 8) || 'bin'}`;
      out.push({ nome: nome.slice(0, 200), tipo, dimensione, parte: sezione, codifica });
    }
    if (inoltrata) {   // anche i file dentro la mail inoltrata
      const dentro = n[8] as Nodo[];
      if (Array.isArray(dentro[0])) visita(dentro, sezione); else visita(dentro, `${sezione}.1`);
    }
  };
  visita(corpo, '');
  return out;
}

// Elenco degli allegati per UID, nella cartella già aperta. Una mail che il server non sa descrivere manca dalla mappa.
export async function allegatiPerUid(imap: Imap, uids: number[]): Promise<Map<number, { messageId: string | null; allegati: Allegato[] }>> {
  const out = new Map<number, { messageId: string | null; allegati: Allegato[] }>();
  if (!uids.length) return out;
  const risposte = await imap.comando(`UID FETCH ${uids.join(',')} (UID BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])`, 60_000, 'elenco allegati');
  for (const r of risposte) {
    if (!/^\* \d+ FETCH /i.test(r.testo)) continue;
    const voci = leggiListe(r.testo, r.literal).find(Array.isArray) as Nodo[] | undefined;
    const i = voci?.findIndex(v => str(v).toUpperCase() === 'BODYSTRUCTURE') ?? -1;
    const uid = Number(str(voci?.[(voci?.findIndex(v => str(v).toUpperCase() === 'UID') ?? -1) + 1]));
    if (!voci || i < 0 || !uid) continue;
    const testata = voci.map(str).find(v => /^message-id:/i.test(v)) || '';
    out.set(uid, { messageId: testata.match(/<[^>]+>/)?.[0] || null, allegati: allegatiDaStruttura(voci[i + 1]) });
  }
  return out;
}

// ── Contenuto ──

const B64 = new Uint8Array(256).fill(255);
[...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].forEach((c, i) => { B64[c.charCodeAt(0)] = i; });

export function decodificaParte(b: Uint8Array, codifica = ''): Uint8Array {
  if (codifica === 'base64') {
    const out = new Uint8Array(Math.ceil(b.length * 3 / 4));
    let n = 0, acc = 0, bit = 0;
    for (const x of b) {
      const v = B64[x];
      if (v === 255) continue;   // a capo, spazi, "="
      acc = ((acc << 6) | v) & 0xffffff; bit += 6;
      if (bit >= 8) { bit -= 8; out[n++] = (acc >> bit) & 0xff; }
    }
    return out.slice(0, n);
  }
  if (codifica === 'quoted-printable') {
    const out = new Uint8Array(b.length);
    let n = 0;
    for (let i = 0; i < b.length; i++) {
      if (b[i] !== 61) { out[n++] = b[i]; continue; }
      if (b[i + 1] === 13 && b[i + 2] === 10) { i += 2; continue; }
      if (b[i + 1] === 10) { i++; continue; }
      const h = String.fromCharCode(b[i + 1] || 0, b[i + 2] || 0);
      if (/^[0-9a-f]{2}$/i.test(h)) { out[n++] = parseInt(h, 16); i += 2; } else out[n++] = b[i];
    }
    return out.slice(0, n);
  }
  return b;
}
