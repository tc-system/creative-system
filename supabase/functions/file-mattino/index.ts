// T&C Factory — File del mattino: caricamento e pulizia per lo script del mattino
//
// Lo script (automazioni/shopify-mattino) non ha chiavi del database: con la sua chiave (Vault,
// 'automazione_mattino_key') chiede qui
//   { chiave, azione: 'carica', percorsi: ['2026-11-16/DDT.pdf', ...] } → un link di caricamento per file
//   { chiave, azione: 'scarica', percorso } → link per scaricare (agente di stampa, automazioni/stampa)
//   { chiave, azione: 'pulisci', prima_del: 'AAAA-MM-GG' } → cancella le cartelle dei giorni delle settimane
//       precedenti (prima del lunedì della settimana in corso, come sul Mac in sede), anche dentro prova-server/
//   { chiave, azione: 'libreria' } → elenco della libreria DTF (bucket dtf-libreria) con peso, data e link
//       per scaricarla: la usa il server del mattino, che non ha la cartella del Mac in sede (sql/dtf-libreria.sql)
//   { chiave, azione: 'bozze-carica', percorsi: ['00411/ab12cd34-fronte.jpg', ...] } → link di caricamento nel bucket
//       bozze (bozze degli ordini dal NAS, automazioni/dtf-cartella/bozze_nas.py, sql/bozze-ordini.sql)
//   { chiave, azione: 'bozze-togli', percorsi } → cancella quelle bozze (ordine chiuso o file tolto dal NAS)
//   { chiave, azione: 'dtf-caricati' } → DTF caricati dal gestionale in attesa, con link per scaricarli (Mac mini)
//   { chiave, azione: 'dtf-caricati-esito', fatti: { id: dest }, errori: { id: msg } } → esito; i copiati escono dal bucket
//   { chiave, azione: 'elenca', giorno } → i file della cartella del giorno (nome e peso)
//   { chiave, azione: 'togli', percorsi } → cancella quei file del giorno (es. il DDT unico del Mac dopo la divisione)
//   { chiave, azione: 'giro-mac', giorno } → il giro del Mac in sede di quel giorno (inizio, fine, stato, output)
//       e quello del giorno lavorato prima: il server del mattino sistema i file del Mac o fa il giro al suo posto
// I file finiscono nel bucket privato file-mattino; la scheda "File del mattino" li elenca (sql/file-mattino.sql).
// Nelle mattine di prova il server carica in prova-server/AAAA-MM-GG/...: la scheda non le mostra.
//
// Va pubblicata con --no-verify-jwt: il controllo di chi chiama lo fa lei.

import { createClient } from 'npm:@supabase/supabase-js@2';

const BUCKET = 'file-mattino';
const LIBRERIA = 'dtf-libreria';
const PROVA = 'prova-server';
const GIORNO = /^\d{4}-\d{2}-\d{2}$/;
// Cartella del giorno (anche dentro prova-server/), al massimo una sottocartella (fogli DTF), niente percorsi strani
const PERCORSO = /^(?:prova-server\/)?\d{4}-\d{2}-\d{2}\/(?:[^/]+\/)?[^/]+$/;
// Bozze: <id ordine>/<nome pulito>, solo lettere, numeri, punto, trattino e trattino basso
const BOZZE = 'bozze';
const PERCORSO_BOZZA = /^[A-Za-z0-9_-]{1,40}\/[A-Za-z0-9._-]{1,180}$/;
// DTF caricati dal gestionale (sql/dtf-caricati.sql)
const DTF_CARICATI = 'dtf-caricati';

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

type Voce = { percorso: string; peso: number; data: string };

async function elenca(prefisso: string, bucket = BUCKET): Promise<Voce[]> {
  const file: Voce[] = [];
  for (let da = 0; ; da += 1000) {
    const { data, error } = await db.storage.from(bucket).list(prefisso, { limit: 1000, offset: da });
    if (error) throw error;
    for (const x of data || []) {
      const p = prefisso ? `${prefisso}/${x.name}` : x.name;
      if (x.id) file.push({ percorso: p, peso: Number(x.metadata?.size ?? 0), data: x.updated_at ?? '' });
      else file.push(...await elenca(p, bucket));
    }
    if ((data || []).length < 1000) return file;
  }
}

// Lunedì della settimana in corso (ora italiana)
function inizioSettimana(): string {
  const oggi = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Rome' }));
  oggi.setDate(oggi.getDate() - ((oggi.getDay() + 6) % 7));
  return `${oggi.getFullYear()}-${String(oggi.getMonth() + 1).padStart(2, '0')}-${String(oggi.getDate()).padStart(2, '0')}`;
}

// Le cartelle dei giorni di una radice ('' o prova-server) prima di `limite`: domenica 6/12 cancella fino al 29/11
async function pulisci(radice: string, limite: string) {
  const { data, error } = await db.storage.from(BUCKET).list(radice, { limit: 1000 });
  if (error) throw error;
  const giorni = (data || []).filter(x => !x.id && GIORNO.test(x.name) && x.name < limite).map(x => x.name).sort();
  const cancellate: string[] = [];
  for (const g of giorni) {
    const cartella = radice ? `${radice}/${g}` : g;
    const file = (await elenca(cartella)).map(x => x.percorso);
    for (let i = 0; i < file.length; i += 100) {
      const { error: e } = await db.storage.from(BUCKET).remove(file.slice(i, i + 100));
      if (e) throw new Error(`${cartella}: ${e.message}`);
    }
    await db.from('file_mattino_stampe').delete().like('percorso', `${cartella}/%`);
    cancellate.push(cartella);
  }
  return { cancellate };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return fail('Solo POST', 405);
  let body: { chiave?: string; azione?: string; percorsi?: unknown };
  try { body = await req.json(); } catch { return fail('Richiesta non valida'); }

  const { data: ok, error: errChiave } = await db.rpc('_tc_mattino_chiave_ok', { p_chiave: body.chiave ?? null });
  if (errChiave) return fail(errChiave.message, 500);
  if (!ok) return fail('Chiave non valida', 401);

  if (body.azione === 'carica') {
    const percorsi = Array.isArray(body.percorsi) ? body.percorsi : [];
    if (!percorsi.length || percorsi.length > 500) return fail('Percorsi mancanti');
    const link: Record<string, string> = {};
    for (const p of percorsi) {
      if (typeof p !== 'string' || !PERCORSO.test(p) || p.includes('..')) return fail(`Percorso non valido: ${p}`);
      const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(p, { upsert: true });
      if (error) return fail(`${p}: ${error.message}`, 500);
      link[p] = data.signedUrl;
    }
    return reply({ success: true, link });
  }

  // L'agente di stampa in sede, se il file non è già sul suo disco
  if (body.azione === 'scarica') {
    const p = (body as { percorso?: unknown }).percorso;
    if (typeof p !== 'string' || !PERCORSO.test(p) || p.includes('..')) return fail('Percorso non valido');
    const { data, error } = await db.storage.from(BUCKET).createSignedUrl(p, 3600);
    if (error) return fail(`${p}: ${error.message}`, 404);
    return reply({ success: true, link: data.signedUrl });
  }

  if (body.azione === 'elenca') {
    const g = (body as { giorno?: unknown }).giorno;
    if (typeof g !== 'string' || !GIORNO.test(g)) return fail('Giorno non valido');
    const { data, error } = await db.storage.from(BUCKET).list(g, { limit: 1000 });
    if (error) return fail(error.message, 500);
    return reply({ success: true, file: (data || []).filter(x => x.id).map(x => ({ nome: x.name, peso: Number(x.metadata?.size ?? 0) })) });
  }

  if (body.azione === 'togli') {
    const percorsi = Array.isArray(body.percorsi) ? body.percorsi : [];
    if (!percorsi.length || percorsi.length > 100) return fail('Percorsi mancanti');
    for (const p of percorsi) {
      if (typeof p !== 'string' || !PERCORSO.test(p) || p.includes('..')) return fail(`Percorso non valido: ${p}`);
    }
    const { error } = await db.storage.from(BUCKET).remove(percorsi as string[]);
    if (error) return fail(error.message, 500);
    await db.from('file_mattino_stampe').delete().in('percorso', percorsi as string[]);
    return reply({ success: true });
  }

  // Giri del Mac in sede (registro 'mattino'): quello del giorno e quello prima, con l'output (rimandati, non pagati)
  if (body.azione === 'giro-mac') {
    const g = (body as { giorno?: unknown }).giorno;
    if (typeof g !== 'string' || !GIORNO.test(g)) return fail('Giorno non valido');
    const { data, error } = await db.from('automazione_esecuzioni').select('nome, giorno, at, fine, stato, output')
      .in('nome', ['mattino', 'mattino-server']).neq('stato', 'prova').lte('giorno', g)
      .order('at', { ascending: false }).limit(2);
    if (error) return fail(error.message, 500);
    const righe = data || [];
    const oggi = righe.find(x => x.giorno === g) ?? null;
    const prima = righe.find(x => x !== oggi) ?? null;
    return reply({ success: true, oggi, prima });
  }

  if (body.azione === 'pulisci') {
    try {
      const p = (body as { prima_del?: unknown }).prima_del;
      const limite = typeof p === 'string' && GIORNO.test(p) ? p : inizioSettimana();
      const veri = await pulisci('', limite);
      const prova = await pulisci(PROVA, limite);
      return reply({ success: true, tenuta: limite, cancellate: [...veri.cancellate, ...prova.cancellate] });
    } catch (e) {
      return fail((e as Error).message, 500);
    }
  }

  // Il server del mattino: elenco della libreria DTF con i link per scaricare i file nuovi o cambiati
  if (body.azione === 'libreria') {
    try {
      const file = await elenca('', LIBRERIA);
      const link: Record<string, string> = {};
      for (let i = 0; i < file.length; i += 200) {
        const { data, error } = await db.storage.from(LIBRERIA).createSignedUrls(file.slice(i, i + 200).map(x => x.percorso), 3600);
        if (error) throw error;
        for (const x of data || []) if (x.path && x.signedUrl) link[x.path] = x.signedUrl;
      }
      return reply({ success: true, file: file.map(x => ({ ...x, link: link[x.percorso] })) });
    } catch (e) {
      return fail((e as Error).message, 500);
    }
  }

  if (body.azione === 'bozze-carica' || body.azione === 'bozze-togli') {
    const percorsi = Array.isArray(body.percorsi) ? body.percorsi : [];
    if (!percorsi.length || percorsi.length > 500) return fail('Percorsi mancanti');
    for (const p of percorsi) {
      if (typeof p !== 'string' || !PERCORSO_BOZZA.test(p) || p.includes('..')) return fail(`Percorso non valido: ${p}`);
    }
    if (body.azione === 'bozze-togli') {
      const { error } = await db.storage.from(BOZZE).remove(percorsi as string[]);
      if (error) return fail(error.message, 500);
      return reply({ success: true });
    }
    const link: Record<string, string> = {};
    for (const p of percorsi as string[]) {
      const { data, error } = await db.storage.from(BOZZE).createSignedUploadUrl(p, { upsert: true });
      if (error) return fail(`${p}: ${error.message}`, 500);
      link[p] = data.signedUrl;
    }
    return reply({ success: true, link });
  }

  // DTF caricati dal gestionale (js/dtf-carica.js): il Mac mini li scarica in 1. Stampare/<cartella>
  if (body.azione === 'dtf-caricati') {
    const { data: righe, error } = await db.from('dtf_caricamenti').select('id, tipo, cartella, file, percorso, peso')
      .eq('esito', 'attesa').order('created_at').limit(50);
    if (error) return fail(error.message, 500);
    if (!righe?.length) return reply({ success: true, file: [] });
    const { data: link, error: errLink } = await db.storage.from(DTF_CARICATI).createSignedUrls(righe.map(r => r.percorso), 3600);
    if (errLink) return fail(errLink.message, 500);
    const url = new Map((link || []).map(x => [x.path, x.signedUrl]));
    return reply({ success: true, file: righe.map(r => ({ ...r, link: url.get(r.percorso) || null })) });
  }
  // Esito della copia: { fatti: { id: percorso in 1. Stampare }, errori: { id: messaggio } }; i copiati escono dal bucket
  if (body.azione === 'dtf-caricati-esito') {
    const b = body as { fatti?: Record<string, string>; errori?: Record<string, string> };
    const fatti = b.fatti && typeof b.fatti === 'object' ? b.fatti : {};
    const errori = b.errori && typeof b.errori === 'object' ? b.errori : {};
    const ids = Object.keys(fatti);
    if (ids.length) {
      const { data: righe } = await db.from('dtf_caricamenti').select('id, percorso').in('id', ids);
      for (const id of ids) {
        await db.from('dtf_caricamenti').update({ esito: 'copiato', dest: String(fatti[id]).slice(0, 500), errore: null, copiato_at: new Date().toISOString() }).eq('id', id);
      }
      const percorsi = (righe || []).map(r => r.percorso);
      if (percorsi.length) await db.storage.from(DTF_CARICATI).remove(percorsi);
    }
    for (const [id, msg] of Object.entries(errori)) {
      await db.from('dtf_caricamenti').update({ esito: 'errore', errore: String(msg).slice(0, 500) }).eq('id', id);
    }
    return reply({ success: true });
  }

  return fail('Azione sconosciuta');
});
