// T&C Factory — Cambio di taglia o colore di un articolo su Shopify, deciso dal cervello (modifica "articolo").
//
// Il cambio parte da solo solo se:
//   • la mail viene dall'email dell'ordine O porta il nome e cognome dell'ordine (non dal modulo contatti), un solo ordine;
//     se nessuno dei due coincide si risponde che i dati sono discordanti (mail_testi 'dati-discordanti');
//     se coincide solo il cognome, prima si chiede al cliente di confermare ordine e articoli (mail_testi
//     'conferma-ordine-cambio'): quando conferma, il cambio va avanti (e quell'ordine resta confermato per lui);
//   • l'ordine è ancora da evadere (se è già stampato si cambia lo stesso: task «RISTAMPARE DDT», vedi ristampa.ts);
//   • l'articolo non è personalizzato (Shopify, cambiando la variante, perderebbe i campi della personalizzazione);
//   • la variante nuova esiste nello stesso prodotto, è in vendita e costa uguale (niente differenze da pagare).
// Modalità in automazioni_impostazioni 'cambio-articolo' (Centro di controllo → Automazioni):
//   prova = scrive nel task cosa farebbe e lo lascia a una persona; automatica = cambia e manda la bozza; spenta = niente.
// Dopo il cambio la bozza di Claude (scritta come se il cambio fosse fatto) parte nella stessa conversazione.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { API_VERSION, getToken, type Store } from '../_shared/shopify.ts';
import { inviaRisposta } from '../_shared/mail.ts';
import { mailOriginale, testiMail } from '../_shared/testi-mail.ts';
import { creaRistampa } from './ristampa.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const senzaCancelletto = (n: unknown) => String(n ?? '').replace(/^#/, '').trim();
const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const daModuloContatti = (mail: Row) => /@shopify\.com>?$/i.test(mail.message_id || '');
const TAGLIA = /taglia|size|misura/i;
const COLORE = /colore|color|colour/i;

// Nome e cognome dell'ordine (almeno due parole) presenti nel nome del mittente o nella sua mail:
// 'pieno' se ci sono tutti, 'cognome' se c'è solo il cognome (le parole dopo la prima), '' altrimenti
const parole = (s: unknown) => norm(s).replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(p => p.length >= 2);
function stessoNome(cliente: unknown, mail: Row): 'pieno' | 'cognome' | '' {
  const nome = parole(cliente);
  if (nome.length < 2) return '';
  const dove = new Set([...parole(mail.da_nome), ...parole(String(mail.testo || '').slice(0, 3000))]);
  if (nome.every(p => dove.has(p))) return 'pieno';
  return nome.slice(1).some(p => p.length >= 3 && dove.has(p)) ? 'cognome' : '';
}

// Ordini che il mittente ha già confermato come suoi (solo cognome uguale), e quelli per cui gli abbiamo chiesto
// la conferma negli ultimi 7 giorni
export async function conferme(db: SupabaseClient, mittente: string) {
  if (!mittente) return { confermati: [] as string[], chiesti: [] as string[] };
  const { data: sue } = await db.from('mail_messaggi').select('id').eq('direzione', 'in').ilike('da_email', mittente.replace(/([%_\\])/g, '\\$1'))
    .gte('ricevuto_at', new Date(Date.now() - 60 * 86_400_000).toISOString()).limit(200);
  const ids = (sue || []).map((m: Row) => m.id);
  if (!ids.length) return { confermati: [], chiesti: [] };
  const { data: t } = await db.from('tasks').select('created_at, analisi').in('mail_id', ids)
    .or('analisi->>ordine_confermato.not.is.null,analisi->>conferma_ordine_richiesta.not.is.null');
  const sette = Date.now() - 7 * 86_400_000;
  return {
    confermati: (t || []).map((x: Row) => x.analisi?.ordine_confermato).filter(Boolean),
    chiesti: (t || []).filter((x: Row) => new Date(x.created_at).getTime() > sette).map((x: Row) => x.analisi?.conferma_ordine_richiesta).filter(Boolean),
  };
}

// Solo cognome uguale: chiediamo al cliente se l'ordine è proprio quello, con gli articoli. Task chiuso: quando
// risponde confermando, la sua mail torna al cervello e il cambio va avanti
export async function chiediConfermaOrdine(db: SupabaseClient, casella: Row, mail: Row, a: Row, ordini: Row[], taskId: string) {
  if ((a.lingua || 'it') !== 'it') return false;
  const numero = a.articolo_ordine?.numero || '';
  const o = ordini.find(x => x.numero === numero && x.store_id === a.articolo_ordine?.negozio);
  if (!o) return false;
  const articoli = (o.righe || []).map((r: Row) => `- ${r.qnt} × ${r.titolo}${r.variante ? ` (${r.variante})` : ''}`).join('\n');
  const primaRiga = String(a.bozza || '').trim().split('\n')[0] || '';
  const lei = /^(buongiorno|buonasera|gentile|salve)\b/i.test(primaRiga);
  const nome = (primaRiga.match(/^(?:ciao|buongiorno|buonasera|gentile|salve)\s+([^,\n]{2,40}),/i) || [])[1] || '';
  const testo = mailOriginale(await testiMail(db), 'conferma-ordine-cambio', {
    saluto: lei ? 'Buongiorno,' : nome ? `Ciao ${nome},` : 'Ciao,', tu: !lei, lei, negozio: casella.nome || '', ordine: numero, articoli,
  }).testo;
  const { data: t } = await db.from('tasks').select('analisi').eq('id', taskId).maybeSingle();
  try {
    await inviaRisposta(db, casella, mail, testo);
    await db.from('tasks').update({ stato: 'completato', motivo: `Solo il cognome coincide: chiesto al cliente di confermare l'ordine ${numero}`,
      risposta_inviata_at: new Date().toISOString(), analisi: { ...(t?.analisi || {}), conferma_ordine_richiesta: numero, automatica: true } }).eq('id', taskId);
    return true;
  } catch (e) {
    console.error('Conferma ordine', taskId, e instanceof Error ? e.message : e);
    return false;
  }
}

// Dati discordanti: email e nome diversi da quelli dell'ordine. Risposta automatica (solo italiano) e task chiuso:
// quando il cliente risponde, la sua mail torna al cervello
export async function rispondiDiscordante(db: SupabaseClient, casella: Row, mail: Row, a: Row, taskId: string) {
  if ((a.lingua || 'it') !== 'it') return false;
  const primaRiga = String(a.bozza || '').trim().split('\n')[0] || '';
  const lei = /^(buongiorno|buonasera|gentile|salve)\b/i.test(primaRiga);
  const nome = (primaRiga.match(/^(?:ciao|buongiorno|buonasera|gentile|salve)\s+([^,\n]{2,40}),/i) || [])[1] || '';
  const testo = mailOriginale(await testiMail(db), 'dati-discordanti', {
    saluto: lei ? 'Buongiorno,' : nome ? `Ciao ${nome},` : 'Ciao,', tu: !lei, lei, negozio: casella.nome || '',
  }).testo;
  const { data: t } = await db.from('tasks').select('analisi').eq('id', taskId).maybeSingle();
  try {
    await inviaRisposta(db, casella, mail, testo);
    await db.from('tasks').update({ stato: 'completato', motivo: 'Dati discordanti: email e nome diversi da quelli dell\'ordine, richiesta non presa in carico',
      risposta_inviata_at: new Date().toISOString(), analisi: { ...(t?.analisi || {}), automatica: true } }).eq('id', taskId);
    return true;
  } catch (e) {
    console.error('Dati discordanti', taskId, e instanceof Error ? e.message : e);
    return false;
  }
}

// Campi da aggiungere all'analisi se il cambio può essere preparato da solo; null se resta a una persona
export function articoloDaMail(a: Row, mail: Row, mittente: string, ordini: Row[], conf: { confermati: string[]; chiesti: string[] } = { confermati: [], chiesti: [] }): Row | null {
  if (a.categoria !== 'modifica_ordine' || a.modifica !== 'articolo' || daModuloContatti(mail)) return null;
  const cercato = senzaCancelletto(a.ordine_modifica);
  const trovati = ordini.filter(o => senzaCancelletto(o.numero) === cercato);
  if (!cercato || trovati.length !== 1) return null;
  const ordine = { negozio: trovati[0].store_id, numero: trovati[0].numero };
  // Regola di Riccardo (2026-12-13): email dell'ordine O nome e cognome dell'ordine uguali a quelli di chi scrive;
  // se nessuno dei due coincide, la richiesta non si prende in carico (dati discordanti)
  const stessaMail = (trovati[0].email || '').toLowerCase() === mittente;
  const nome = stessaMail ? 'pieno' : stessoNome(trovati[0].cliente, mail);
  if (!nome) return { articolo_stato: 'discordante', articolo_ordine: ordine };
  // Solo il cognome (Riccardo 2026-12-13): si accetta, ma prima il cliente conferma che l'ordine è quello
  let confermato: Row = {};
  if (nome === 'cognome' && !conf.confermati.includes(ordine.numero)) {
    if (!conf.chiesti.includes(ordine.numero)) return { articolo_stato: 'da_confermare', articolo_ordine: ordine };
    if (!a.conferma_ordine) return null;   // già chiesto e non conferma: lo vede una persona, niente seconda richiesta
    confermato = { ordine_confermato: ordine.numero };
  }
  const conConferma = Object.keys(confermato).length ? confermato : null;   // la conferma resta anche se il cambio va a una persona
  if ((a.dubbi || '').trim() || a.chiede_rimborso || !(a.bozza || '').trim()) return conConferma;
  const c = a.cambio_articolo || {};
  if (!(c.articolo || '').trim() || (!(c.taglia_nuova || '').trim() && !(c.colore_nuovo || '').trim())) return conConferma;
  return { articolo_stato: 'da_applicare', articolo_cambio: c, articolo_ordine: ordine, ...confermato };
}

async function shopify(store: Store, token: string, query: string, variables: Row) {
  const res = await fetch(`https://${store.dominio}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json().catch(() => ({}));
  const testo = JSON.stringify(json.errors || json).slice(0, 300);
  if (/access denied|ACCESS_DENIED|write_order_edits/i.test(testo)) throw new Error('all\'app Shopify del negozio manca il permesso di modificare gli ordini (write_order_edits)');
  if (!res.ok) throw new Error(`Shopify ${res.status}: ${testo}`);
  if (json.errors?.length) throw new Error(`Shopify: ${testo}`);
  return json.data;
}
const controlla = (r: Row, nome: string) => {
  const e = r?.[nome]?.userErrors || [];
  if (e.length) throw new Error(`Shopify (${nome}): ${e.map((x: Row) => x.message).join('; ').slice(0, 300)}`);
  return r[nome];
};

const LEGGI = `query($id: ID!) { order(id: $id) { displayFulfillmentStatus cancelledAt tags
  lineItems(first: 50) { nodes { id title currentQuantity customAttributes { key value }
    variant { id title price selectedOptions { name value }
      product { title variants(first: 100) { nodes { id title price availableForSale selectedOptions { name value } } } } } } } } }`;

// Cosa cambiare: riga dell'ordine e variante nuova. { blocco } se il cambio resta a una persona
async function prepara(db: SupabaseClient, a: Row) {
  const { negozio, numero } = a.articolo_ordine;
  const c = a.articolo_cambio || {};
  const [{ data: store }, { data: ordine }] = await Promise.all([
    db.from('shopify_stores').select('id, nome, dominio, client_id').eq('id', negozio).maybeSingle(),
    db.from('shopify_orders').select('shopify_id').eq('store_id', negozio).eq('numero', numero).maybeSingle(),
  ]);
  if (!store || !ordine) throw new Error(`Ordine ${numero} non trovato`);
  const token = await getToken(db, store as Store);
  const { order } = await shopify(store as Store, token, LEGGI, { id: ordine.shopify_id });
  if (!order) throw new Error(`Ordine ${numero} non trovato su Shopify`);

  if (order.cancelledAt) return { blocco: 'ordine annullato' };
  if (order.displayFulfillmentStatus !== 'UNFULFILLED') return { blocco: `ordine non più da evadere (${order.displayFulfillmentStatus})` };
  // Già stampato: si cambia lo stesso, poi task «RISTAMPARE DDT» e la risposta aspetta la ristampa (ristampa.ts)
  const stampato = (order.tags || []).some((x: string) => ['stampato', 'auto-stampato'].includes(x.toLowerCase()));

  // La riga: stesso prodotto (nome come nell'ordine) e, se il cliente le scrive, taglia e colore di adesso
  const opz = (v: Row, re: RegExp) => (v?.selectedOptions || []).find((o: Row) => re.test(o.name))?.value || '';
  const vale = (v: Row, re: RegExp, atteso: string) => !atteso.trim() || norm(opz(v, re)) === norm(atteso);
  const nome = norm(c.articolo);
  const righe = (order.lineItems?.nodes || []).filter((r: Row) => r.currentQuantity > 0 && r.variant
    && (norm(r.title) === nome || norm(r.title).includes(nome) || nome.includes(norm(r.title)))
    && vale(r.variant, TAGLIA, c.taglia_attuale || '') && vale(r.variant, COLORE, c.colore_attuale || ''));
  if (righe.length !== 1) return { blocco: righe.length ? 'più articoli dell\'ordine corrispondono alla richiesta' : `articolo «${c.articolo}» non trovato nell'ordine` };
  const riga = righe[0];
  if ((riga.customAttributes || []).some((x: Row) => String(x.value || '').trim())) return { blocco: 'articolo personalizzato: cambiandolo su Shopify si perderebbe la personalizzazione' };
  if (riga.currentQuantity !== 1) return { blocco: `l'articolo è in ${riga.currentQuantity} pezzi: non è chiaro quanti cambiarne` };

  // La variante nuova: stesse opzioni di adesso, con taglia e/o colore nuovi
  const voluto = (riga.variant.selectedOptions || []).map((o: Row) => ({
    name: o.name,
    value: TAGLIA.test(o.name) && (c.taglia_nuova || '').trim() ? c.taglia_nuova
      : COLORE.test(o.name) && (c.colore_nuovo || '').trim() ? c.colore_nuovo : o.value,
  }));
  const chiede = [(c.taglia_nuova || '').trim() && 'taglia', (c.colore_nuovo || '').trim() && 'colore'].filter(Boolean);
  for (const x of chiede) if (!riga.variant.selectedOptions.some((o: Row) => (x === 'taglia' ? TAGLIA : COLORE).test(o.name)))
    return { blocco: `il prodotto non ha la scelta del ${x}` };
  const nuova = (riga.variant.product?.variants?.nodes || []).find((v: Row) =>
    voluto.every((o: Row) => norm((v.selectedOptions || []).find((s: Row) => s.name === o.name)?.value) === norm(o.value)));
  const descr = voluto.map((o: Row) => o.value).join(' / ');
  if (!nuova) return { blocco: `la variante «${descr}» non esiste per ${riga.title}` };
  if (nuova.id === riga.variant.id) return { blocco: 'la variante chiesta è già quella dell\'ordine' };
  if (!nuova.availableForSale) return { blocco: `la variante «${nuova.title}» non è disponibile` };
  if (Number(nuova.price) !== Number(riga.variant.price)) return { blocco: `prezzo diverso (${riga.variant.price} → ${nuova.price} €)` };
  return { blocco: '', stampato, store, token, ordineId: ordine.shopify_id, riga, nuova, descr: `${riga.title}: ${riga.variant.title} → ${nuova.title}` };
}

async function esegui(p: Row, numero: string) {
  const s = p.store as Store, t = p.token as string;
  const inizio = controlla(await shopify(s, t, `mutation($id: ID!) { orderEditBegin(id: $id) {
    calculatedOrder { id lineItems(first: 50) { nodes { id quantity variant { id } } } } userErrors { field message } } }`, { id: p.ordineId }), 'orderEditBegin');
  const calc = inizio.calculatedOrder;
  const li = (calc.lineItems?.nodes || []).find((x: Row) => x.variant?.id === p.riga.variant.id && x.quantity > 0);
  if (!li) throw new Error('riga da cambiare non trovata nella modifica dell\'ordine');
  controlla(await shopify(s, t, `mutation($id: ID!, $li: ID!) { orderEditSetQuantity(id: $id, lineItemId: $li, quantity: 0, restock: true) {
    userErrors { field message } } }`, { id: calc.id, li: li.id }), 'orderEditSetQuantity');
  controlla(await shopify(s, t, `mutation($id: ID!, $v: ID!) { orderEditAddVariant(id: $id, variantId: $v, quantity: 1, allowDuplicates: false) {
    userErrors { field message } } }`, { id: calc.id, v: p.nuova.id }), 'orderEditAddVariant');
  controlla(await shopify(s, t, `mutation($id: ID!, $nota: String) { orderEditCommit(id: $id, notifyCustomer: false, staffNote: $nota) {
    order { id } userErrors { field message } } }`, { id: calc.id, nota: `Cambio chiesto dal cliente per mail, fatto da CS (${numero}): ${p.descr}` }), 'orderEditCommit');
}

export async function applicaArticoli(db: SupabaseClient) {
  const [{ data: tasks }, { data: imp }] = await Promise.all([
    db.from('tasks').select('id, mail_id, bozza_risposta, analisi, stato, risposta_inviata_at')
      .eq('analisi->>articolo_stato', 'da_applicare').not('stato', 'in', '(completato,non_completato)').limit(10),
    db.from('automazioni_impostazioni').select('modo').eq('nome', 'cambio-articolo').maybeSingle(),
  ]);
  const modo = imp?.modo || 'prova';
  for (const t of (tasks || []) as Row[]) {
    const salva = (extra: Row, resto: Row = {}) => db.from('tasks').update({ analisi: { ...t.analisi, ...extra }, ...resto }).eq('id', t.id);
    if (modo === 'spenta') { await salva({ articolo_stato: 'spento' }); continue; }
    try {
      const p = await prepara(db, t.analisi);
      if (p.blocco) { await salva({ articolo_stato: 'fermato', dubbi: `Taglia/colore NON cambiati in automatico: ${p.blocco}.` }); continue; }
      if (modo !== 'automatica') {
        await salva({ articolo_stato: 'prova', note: `In prova: il gestionale avrebbe cambiato da solo ${p.descr} e mandato la bozza. ${t.analisi.note || ''}`.trim() });
        continue;
      }
      await esegui(p, t.analisi.articolo_ordine.numero);
      if (p.stampato) {
        const { negozio, numero } = t.analisi.articolo_ordine;
        const ristampa = await creaRistampa(db, { negozio, numero, cosa: p.descr, di: t.id });
        await salva({ articolo_stato: 'applicato', articolo_fatto: p.descr, attende_ristampa: ristampa });
      } else {
        await salva({ articolo_stato: 'applicato', articolo_fatto: p.descr });
        await rispondi(db, t, p.descr);
      }
    } catch (e) {
      const motivo = `Cambio di taglia/colore non riuscito: ${e instanceof Error ? e.message : e}`;
      console.error('Articolo', t.id, motivo);
      await salva({ articolo_stato: 'errore', dubbi: motivo.slice(0, 300) });
    }
  }
}

// Bozza mandata subito nella conversazione del cliente, poi il task si chiude
async function rispondi(db: SupabaseClient, t: Row, descr: string) {
  const fatto = { stato: 'completato', motivo: `Cambiato su Shopify da CS: ${descr}`.slice(0, 300) };
  if (!(t.bozza_risposta || '').trim() || t.risposta_inviata_at) { await db.from('tasks').update(fatto).eq('id', t.id); return; }
  const { data: mail } = await db.from('mail_messaggi').select('*').eq('id', t.mail_id).maybeSingle();
  const { data: casella } = mail ? await db.from('mail_caselle').select('*').eq('id', mail.casella_id).maybeSingle() : { data: null };
  if (!mail || !casella) return;
  const { data: presa } = await db.from('tasks').update({ risposta_inviata_at: new Date().toISOString() })
    .eq('id', t.id).is('risposta_inviata_at', null).select('id');
  if (!presa?.length) return;
  try {
    await inviaRisposta(db, casella, mail, t.bozza_risposta.trim());
    await db.from('tasks').update({ ...fatto, analisi: { ...t.analisi, articolo_stato: 'applicato', articolo_fatto: descr, automatica: true } }).eq('id', t.id);
  } catch (e) {
    const msg = `Cambio fatto su Shopify, ma la risposta non è partita: ${e instanceof Error ? e.message : e}`;
    await db.from('tasks').update({ risposta_inviata_at: null, analisi: { ...t.analisi, articolo_stato: 'applicato', articolo_fatto: descr, dubbi: msg.slice(0, 300) } }).eq('id', t.id);
  }
}
