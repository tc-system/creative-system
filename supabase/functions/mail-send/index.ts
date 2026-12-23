// T&C Factory — Invio della risposta di un task (Centro di controllo, fase 2b)
//
// Una persona collegata approva la bozza dal task: la mail parte dalla casella che ha
// ricevuto il messaggio (SMTP Aruba, porta 465), nella stessa conversazione, e una copia
// va nella cartella Inviata. Il task viene completato a nome di chi ha inviato, tranne per i
// tipi in cui rispondere non basta (task_tipi.chiude_con_risposta): quelli restano aperti.
//
// Può inviare chi può lavorare il task: admin, l'assegnatario, o chiunque se è in coda comune.
//
// Dalla sezione Mail (body.mail_id al posto di task_id): risposta a una mail qualsiasi, per chi vede
// la scheda Mail. I task aperti ancora senza risposta di tutta la conversazione si aggiornano come
// se si fosse risposto da lì (si completano, tranne i tipi con chiude_con_risposta = false).
//
// Mail nuova (body.nuova = { casella, a, a_nome, oggetto, bozza? }): scritta da zero, da un modello o da una bozza
// preparata (mail_bozze, che diventa inviata), stessa regola di accesso.
// Allegati (sezione Mail, risposte e mail nuove): body.allegati = [{ nome, tipo, base64 }], al massimo
// 10 file e 10 MB in tutto.
// Se la risposta dice che abbiamo sollecitato GLS, il sollecito parte davvero, subito prima (_shared/sollecito-gls.ts).
// Il secondo sollecito no: si prepara in Bozze e lo manda una persona.
// Tasto «Sollecito» (body.sollecito = { fase: 'prepara' | 'invia', mail_id, ordine_id, oggetto, testo_gls }):
// 'prepara' controlla il ritardo e restituisce mail a GLS e risposta al cliente senza mandare niente;
// 'invia' manda prima la mail a GLS e poi, solo se è partita, la risposta al cliente (body.testo).
// Va pubblicata con --no-verify-jwt: il controllo di chi chiama lo fa lei.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { inviaRisposta, inviaNuova, type Allegato } from '../_shared/mail.ts';
import { sollecitaGls } from '../_shared/sollecito-gls.ts';
import { inviaSollecitoGls, preparaSollecito } from '../_shared/sollecito-manuale.ts';
import { disconoscimentoInviatoGls } from '../_shared/disconoscimento-gls.ts';
import { problemiOrdine } from '../_shared/ordini-dati.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

const MAX_ALLEGATI = 10;
const MAX_BYTE = 10 * 1024 * 1024;   // in base64 la richiesta resta sotto i 14 MB
// File allegati dalla pagina (base64): stringa d'errore se qualcosa non va
function leggiAllegati(lista: unknown): Allegato[] | string {
  if (lista == null) return [];
  if (!Array.isArray(lista)) return 'Allegati non validi';
  if (lista.length > MAX_ALLEGATI) return `Al massimo ${MAX_ALLEGATI} allegati`;
  const out: Allegato[] = [];
  let totale = 0;
  for (const x of lista) {
    const nome = String(x?.nome || '').replace(/[\\/\r\n\t]+/g, ' ').trim().slice(0, 180);
    if (!nome || typeof x?.base64 !== 'string') return 'Allegato non valido';
    let contenuto: Uint8Array;
    try { contenuto = Uint8Array.from(atob(x.base64), ch => ch.charCodeAt(0)); } catch { return `Allegato non leggibile: ${nome}`; }
    if (!contenuto.length) return `Il file ${nome} è vuoto`;
    totale += contenuto.length;
    if (totale > MAX_BYTE) return 'Allegati troppo grandi: al massimo 10 MB in tutto';
    out.push({ nome, tipo: String(x.tipo || '').slice(0, 120), contenuto });
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const auth = req.headers.get('Authorization') || '';
  const { data: caller } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
  if (!caller?.user) return fail('Accesso richiesto', 401);
  const { data: me } = await db.from('app_users').select('nickname, is_admin').eq('auth_id', caller.user.id).maybeSingle();
  if (!me) return fail('Accesso riservato allo staff', 403);

  let body: { task_id?: string; mail_id?: string; testo?: string; allegati?: unknown; sollecito?: { fase?: string; mail_id?: string; ordine_id?: string; oggetto?: string; testo_gls?: string }; nuova?: { casella?: string; a?: string; a_nome?: string; oggetto?: string; bozza?: string } };
  try { body = await req.json(); } catch { return fail('Richiesta non valida'); }
  const testo = (body.testo || '').trim();
  if (body.sollecito?.fase === 'prepara') {
    const vede = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: auth } } });
    const { data: puo } = await vede.rpc('app_vede_scheda', { p_scheda: 'mail' });
    if (puo !== true) return fail('Non hai accesso alle mail', 403);
    return sollecitoPrepara(db, body.sollecito);
  }
  if ((!body.task_id && !body.mail_id && !body.nuova && !body.sollecito) || !testo) return fail('Scrivi il testo della mail');
  if (testo.length > 20_000) return fail('Risposta troppo lunga');
  if (/\[[^\]\n]{2,300}\]|\{\{[^}\n]*\}\}|<[A-Z_ ]{3,}>/.test(testo)) return fail('La risposta contiene ancora un segnaposto tra parentesi quadre');

  // Con il login di chi invia, così lo storico del task registra la persona giusta
  const utente = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: auth } },
  });

  const allegati = leggiAllegati(body.allegati);
  if (typeof allegati === 'string') return fail(allegati);

  if (body.sollecito?.fase === 'invia') return sollecitoInvia(db, utente, me.nickname, body.sollecito, testo, allegati);
  if (body.nuova) return mailNuova(db, utente, me.nickname, body.nuova, testo, me.is_admin, allegati);
  if (!body.task_id) return rispondiAMail(db, utente, me.nickname, body.mail_id!, testo, allegati);

  const { data: task } = await db.from('tasks').select('id, assegnato_a, mail_id, risposta_inviata_at, task_tipi(chiude_con_risposta)').eq('id', body.task_id).maybeSingle();
  if (!task) return fail('Task non trovato', 404);
  if (!me.is_admin && task.assegnato_a && task.assegnato_a !== me.nickname) return fail(`Il task è assegnato a ${task.assegnato_a}`, 403);
  if (!task.mail_id) return fail('Questo task non nasce da una mail');
  if (task.risposta_inviata_at) return fail('La risposta è già stata inviata');

  const { data: mail } = await db.from('mail_messaggi').select('*').eq('id', task.mail_id).maybeSingle();
  if (!mail?.da_email) return fail('Mail d\'origine non trovata');
  const { data: casella } = await db.from('mail_caselle').select('*').eq('id', mail.casella_id).maybeSingle();
  if (!casella) return fail('Casella non trovata');

  // Prenota l'invio: due clic o due persone non mandano la stessa risposta due volte
  const { data: prenotato } = await db.from('tasks').update({ risposta_inviata_at: new Date().toISOString() })
    .eq('id', task.id).is('risposta_inviata_at', null).select('id');
  if (!prenotato?.length) return fail('La risposta è già stata inviata');

  try {
    const sollecito_gls = await sollecitaGls(db, testo, mail.da_email, [mail.id], me.nickname);
    const { copia_in_inviata } = await inviaRisposta(db, casella, mail, testo, { persona: me.nickname });
    await db.from('tasks').update({ bozza_risposta: testo }).eq('id', task.id);

    // deno-lint-ignore no-explicit-any
    const completa = (task as any).task_tipi?.chiude_con_risposta !== false;
    if (completa) await utente.rpc('tc_task_stato', { p_id: task.id, p_stato: 'completato' });

    return reply({ success: true, copia_in_inviata, completato: completa, sollecito_gls });
  } catch (e) {
    await db.from('tasks').update({ risposta_inviata_at: null }).eq('id', task.id);
    console.error('Invio', e);
    return fail(`Invio non riuscito: ${e instanceof Error ? e.message : e}`, 502);
  }
});

// Tasto «Sollecito»: verifica del ritardo, mail a GLS e risposta al cliente pronte, niente parte
// deno-lint-ignore no-explicit-any
async function sollecitoPrepara(db: any, s: { mail_id?: string; ordine_id?: string }) {
  const { data: mail } = await db.from('mail_messaggi').select('id, da_email, da_nome, direzione').eq('id', s.mail_id || '').maybeSingle();
  if (!mail?.da_email || mail.direzione !== 'in') return fail('Mail del cliente non trovata', 404);
  try {
    return reply({ success: true, ...(await preparaSollecito(db, mail, s.ordine_id || undefined)) });
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

// «Invia sollecito»: prima GLS, poi (solo se GLS è partita) la risposta al cliente nella sua conversazione
// deno-lint-ignore no-explicit-any
async function sollecitoInvia(db: any, utente: any, nickname: string, s: { mail_id?: string; ordine_id?: string; oggetto?: string; testo_gls?: string }, testo: string, allegati: Allegato[]) {
  const { data: puo } = await utente.rpc('app_vede_scheda', { p_scheda: 'mail' });
  if (puo !== true) return fail('Non hai accesso alle mail', 403);
  if (!s.mail_id || !s.ordine_id) return fail('Mail o ordine mancante');
  if (!testo) return fail('Scrivi la risposta al cliente');
  if (/\[[^\]\n]{2,300}\]|\{\{[^}\n]*\}\}|\{[a-z_]+\}|<[A-Z_ ]{3,}>/.test(testo)) return fail('La risposta al cliente contiene ancora un segnaposto');
  let tracking: string;
  try {
    tracking = await inviaSollecitoGls(db, s.ordine_id, s.oggetto || '', s.testo_gls || '', nickname);
  } catch (e) {
    console.error('Sollecito a GLS', e);
    return fail(`Il sollecito a GLS non è partito (${e instanceof Error ? e.message : e}): al cliente non ho scritto niente`, 502);
  }
  const r = await rispondiAMail(db, utente, nickname, s.mail_id, testo, allegati, true);
  const esito = await r.json();
  if (!esito.success) return fail(`Sollecito a GLS inviato per ${tracking}, ma la risposta al cliente non è partita: ${esito.error}`, 502);
  return reply({ ...esito, sollecito_inviato: tracking });
}

// Risposta dalla sezione Mail. sollecitoFatto: il sollecito a GLS è appena partito dal tasto, non va ripreparato
// deno-lint-ignore no-explicit-any
async function rispondiAMail(db: any, utente: any, nickname: string, mailId: string, testo: string, allegati: Allegato[] = [], sollecitoFatto = false) {
  const { data: puo } = await utente.rpc('app_vede_scheda', { p_scheda: 'mail' });
  if (puo !== true) return fail('Non hai accesso alle mail', 403);

  const { data: mail } = await db.from('mail_messaggi').select('*').eq('id', mailId).maybeSingle();
  if (!mail) return fail('Mail non trovata', 404);
  if (mail.direzione !== 'in' || !mail.da_email) return fail('Si può rispondere solo a una mail ricevuta');
  const { data: casella } = await db.from('mail_caselle').select('*').eq('id', mail.casella_id).maybeSingle();
  if (!casella) return fail('Casella non trovata');

  // Task aperti di tutta la conversazione ancora senza risposta: si prenotano come nell'invio dal task,
  // così né il cron delle risposte né un altro invio li toccano nel frattempo
  const { data: delFilo } = await db.from('mail_messaggi').select('id').eq('casella_id', mail.casella_id).eq('filo', mail.filo).eq('direzione', 'in');
  const mailIds = (delFilo || []).map((m: { id: string }) => m.id);
  if (!mailIds.includes(mail.id)) mailIds.push(mail.id);
  const { data: prenotati } = await db.from('tasks')
    .update({ risposta_inviata_at: new Date().toISOString() })
    .in('mail_id', mailIds).is('risposta_inviata_at', null).not('stato', 'in', '("completato","non_completato")')
    .select('id, task_tipi(chiude_con_risposta)');

  try {
    const sollecito_gls = sollecitoFatto ? { bozze: [] } : await sollecitaGls(db, testo, mail.da_email, mailIds, nickname);
    const { copia_in_inviata } = await inviaRisposta(db, casella, mail, testo, { persona: nickname }, allegati);
    let completati = 0;
    for (const t of prenotati || []) {
      await db.from('tasks').update({ bozza_risposta: testo }).eq('id', t.id);
      if (t.task_tipi?.chiude_con_risposta === false) continue;
      const { data: esito, error } = await utente.rpc('tc_task_stato', { p_id: t.id, p_stato: 'completato' });
      // Task assegnato a un altro: lo chiude il sistema, come quando si risponde dal programma di posta
      if (error || esito?.success === false) await db.from('tasks').update({ stato: 'completato', motivo: 'Risposta inviata dalla sezione Mail' }).eq('id', t.id);
      completati++;
    }
    return reply({ success: true, copia_in_inviata, task_completati: completati, sollecito_gls });
  } catch (e) {
    const ids = (prenotati || []).map((t: { id: string }) => t.id);
    if (ids.length) await db.from('tasks').update({ risposta_inviata_at: null }).in('id', ids);
    console.error('Invio dalla sezione Mail', e);
    return fail(`Invio non riuscito: ${e instanceof Error ? e.message : e}`, 502);
  }
}

// Mail nuova dalla sezione Mail
// deno-lint-ignore no-explicit-any
async function mailNuova(db: any, utente: any, nickname: string, n: { casella?: string; a?: string; a_nome?: string; oggetto?: string; richiesta_ordine?: string; bozza?: string }, testo: string, admin = false, allegati: Allegato[] = []) {
  const { data: puo } = await utente.rpc('app_vede_scheda', { p_scheda: 'mail' });
  if (puo !== true) return fail('Non hai accesso alle mail', 403);
  const a = (n.a || '').trim().toLowerCase();
  const oggetto = (n.oggetto || '').trim();
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i.test(a)) return fail('Indirizzo del destinatario non valido');
  if (!oggetto) return fail('Scrivi l\'oggetto');
  if (oggetto.length > 200) return fail('Oggetto troppo lungo');
  if (/\[[^\]\n]{2,300}\]|\{[a-z_]+\}/.test(oggetto)) return fail('L\'oggetto contiene ancora un segnaposto');
  if (/\{[a-z_]+\}/.test(testo)) return fail('Il testo contiene ancora un dato da riempire tra parentesi graffe');
  const { data: casella } = await db.from('mail_caselle').select('*').eq('id', n.casella || '').eq('attivo', true).maybeSingle();
  if (!casella) return fail('Scegli la casella da cui inviare');
  try {
    const { copia_in_inviata } = await inviaNuova(db, casella, a, (n.a_nome || '').trim() || null, oggetto, testo, { persona: nickname }, allegati);
    // Richiesta dei dati mancanti mandata a mano: la segue ordini-dati (risposta, task, chiusura)
    if (n.richiesta_ordine) await registraRichiesta(db, n.richiesta_ordine, a, nickname).catch(e => console.error('Richiesta dati', e));
    // Bozza preparata per questa persona, o per chiunque se invia l'amministratore (Mail → Bozze): esce dall'elenco
    if (n.bozza) {
      let q = db.from('mail_bozze').update({ inviata_at: new Date().toISOString(), inviata_da: nickname })
        .eq('id', n.bozza).is('inviata_at', null);
      if (!admin) q = q.eq('per', nickname);
      const { data: inviata, error } = await q.select('dopo_invio').maybeSingle();
      if (error) console.error('Bozza inviata', error);
      // Mail a GLS del disconoscimento partita: pratica «Inviato a GLS» e conferma al cliente
      const pratica = inviata?.dopo_invio?.disconoscimento;
      if (pratica) await disconoscimentoInviatoGls(db, String(pratica), a).catch(e => console.error('Disconoscimento dopo l\'invio', e));
    }
    return reply({ success: true, copia_in_inviata });
  } catch (e) {
    console.error('Mail nuova', e);
    return fail(`Invio non riuscito: ${e instanceof Error ? e.message : e}`, 502);
  }
}

// deno-lint-ignore no-explicit-any
async function registraRichiesta(db: any, ordineId: string, a: string, nickname: string) {
  const { data: o } = await db.from('shopify_orders').select('id, store_id, email, telefono, indirizzo, spedizione, ritiro').eq('id', ordineId).maybeSingle();
  if (!o || String(o.email || '').toLowerCase() !== a) return;
  const probs = problemiOrdine(o);
  if (!probs.length) return;
  // Un sollecito a mano riparte da capo: nuova data, il task già aperto resta
  await db.from('ordini_richieste_dati').upsert({
    ordine_id: o.id, store_id: o.store_id, mancanti: probs.map(p => p[1]),
    inviata_at: new Date().toISOString(), inviata_da: nickname, esito: 'inviata', risolta_at: null, sollecito_at: null,
  }, { onConflict: 'ordine_id' });
}
