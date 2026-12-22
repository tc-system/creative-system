/**
 * T&C Factory — Stampe del giorno (id scheda: 'file')
 *
 * Ogni box è un giorno di ordini, da mezzanotte a mezzanotte: "Ordini di Domenica 20 Dicembre" (richiesta 2026-12-21).
 * La cartella nel bucket ha la data del giorno dopo, quando si stampano (2026-12-21); gli ordini arrivati tra mezzanotte
 * e le 5 stanno già nella cartella del giorno seguente, che il giro successivo completa.
 *
 * DDT, file di stampa e fogli DTF che lo script del mattino carica ogni giorno nel bucket privato
 * file-mattino (AAAA-MM-GG/..., con la sottocartella DTF). Qui si elencano per giorno e si scaricano
 * con un link firmato. La pulizia della domenica cancella le cartelle delle settimane precedenti e tiene la settimana in corso (sql/file-mattino.sql).
 * Il DDT non si scarica: "Stampa" apre la finestra di stampa del browser. Gli altri file hanno "Scarica".
 * Entrambi segnano il file (file_mattino_stampe): il bottone diventa verde con data, ora e operatore,
 * e un nuovo clic chiede conferma.
 * I PDF dei calzini (nella cartella del giorno, DDT escluso) hanno anche "Apri": il PDF si apre nel browser e si
 * stampa da qualsiasi Mac con la finestra di stampa del sistema (driver Epson). Dal 27/11 i PDF hanno una pagina
 * per pezzo, in ordine di arrivo; dal 22/12 ogni PDF e il suo DDT hanno 10 ordini. Nei giorni prima le stampe identiche erano su una pagina
 * sola: le copie di ogni pagina arrivano dallo script del mattino in "<nome>.copie.json" e si leggono qui.
 * Ogni giorno è un box che si apre e si chiude (all'inizio sono tutti chiusi) e conta i file già stampati sul totale.
 * Anche da chiuso ogni giorno ha i box dei negozi con stampati/totale: un clic apre il giorno su quel negozio (2026-12-21).
 * Un giorno tutto stampato e vecchio di almeno 3 giorni ha il cestino: si elimina a mano (sql/file-mattino-elimina.sql).
 * Ogni DDT ha una casella: i DDT scelti di un giorno si stampano insieme in un PDF solo, in ordine di numerazione.
 * Ordini annullati o rimborsati dopo il giro delle 5 (sql/annullati-stampati.sql): se il foglio non è ancora stampato
 * le loro pagine si tolgono dal DDT e dal PDF dei calzini (una pagina condivisa con un ordine buono resta, con l'avviso).
 * Solo se il foglio era già stampato l'ordine sta nel riquadro in cima finché non si preme "Tolto" (richiesta 2026-12-19).
 */

const FileMattino = { giorni: null, errore: null, carica: null, stampe: {}, negozio: {}, aperti: {}, scelti: new Set(), annullati: [] };
// Una scheda per negozio, in quest'ordine; il negozio si riconosce dall'inizio del nome del file o della cartella
const FM_NEGOZI = [['ciucciami', 'Ciucciami il Calzino', 'Ciucciami'], ['bienjugado', 'Bienjugado'], ['boxfactorylab', 'Box Factory Lab'], ['asteroidi', 'Asteroidi']];
const fmNegozioDi = (nome) => (FM_NEGOZI.find(([, n, inizio]) => nome.startsWith(inizio || n)) || [null])[0];
// DDT: il vecchio "DDT.pdf" unico e, dal 2026-12-11, quelli divisi ("Ciucciami - 6373-6390 DDT.pdf",
// "DDT ordini con problemi.pdf", "Ciucciami - DDT altri ordini.pdf")
const fmDaStampare = (nome) => /(^|\s)DDT(\s|\.pdf$)/.test(nome);
// Ordine dell'elenco: prima i DDT con problemi (e il vecchio DDT unico), poi ogni file di stampa col suo DDT subito dopo
function fmOrdinaFile(a, b) {
  const testa = (n) => n === 'DDT.pdf' || n.startsWith('DDT ordini con problemi');
  const base = (n) => n.replace(/ DDT\.pdf$/, '.pdf');
  return testa(b.nome) - testa(a.nome)
    || base(a.nome).localeCompare(base(b.nome), 'it')
    || fmDaStampare(a.nome) - fmDaStampare(b.nome);
}
const fmCalzini = (f) => /^\d{4}-\d{2}-\d{2}\/[^/]+\.pdf$/.test(f.percorso) && !fmDaStampare(f.nome);
const FM_COPIE = '.copie.json';

const fmBucket = () => supabaseClient.storage.from('file-mattino');

function fmPeso(byte) {
  if (byte == null) return '';
  if (byte >= 1024 ** 3) return `${(byte / 1024 ** 3).toFixed(1).replace('.', ',')} GB`;
  if (byte >= 1024 ** 2) return `${Math.round(byte / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(byte / 1024))} KB`;
}

// Il giorno degli ordini di una cartella: quello prima della sua data
function fmGiornoOrdini(g) {
  const d = new Date(`${g}T12:00:00`);
  d.setDate(d.getDate() - 1);
  return d;
}

// "Ordini di Domenica 20 Dicembre"
function fmGiorno(g) {
  const s = fmGiornoOrdini(g).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
  return `Ordini di ${s.replace(/(^|\s)\p{L}/gu, x => x.toUpperCase())}`;
}

// Elenco di una cartella: i file con il loro peso, le sottocartelle a parte
async function fmElenca(cartella) {
  const { data, error } = await fmBucket().list(cartella, { limit: 1000, sortBy: { column: 'name', order: 'asc' } });
  if (error) throw error;
  const file = [], sotto = [];
  for (const x of data || []) {
    if (x.name.startsWith('.')) continue;
    if (x.id) file.push({ nome: x.name, percorso: `${cartella}/${x.name}`, peso: x.metadata?.size });
    else sotto.push(x.name);
  }
  return { file, sotto };
}

async function fmCarica() {
  const [{ data, error }, stampe, annullati] = await Promise.all([
    fmBucket().list('', { limit: 1000 }),
    supabaseClient.from('file_mattino_stampe').select('*'),
    supabaseClient.from('annullati_stampati').select('*').is('tolto_at', null).order('created_at', { ascending: false }),
  ]);
  if (error) throw error;
  if (stampe.error) throw stampe.error;
  if (annullati.error) throw annullati.error;
  FileMattino.annullati = annullati.data || [];
  FileMattino.stampe = Object.fromEntries((stampe.data || []).map(x => [x.percorso, x]));
  const nomi = (data || []).filter(x => !x.id && /^\d{4}-\d{2}-\d{2}$/.test(x.name)).map(x => x.name).sort().reverse();
  return Promise.all(nomi.map(async g => {
    const elenco = await fmElenca(g);
    const { sotto } = elenco;
    const file = await fmLeggiCopie(elenco.file);
    const gruppi = await Promise.all(sotto.map(async s => ({ nome: s, file: (await fmElenca(`${g}/${s}`)).file })));
    file.sort(fmOrdinaFile);
    return { giorno: g, file: fmUnisciDdt(file), gruppi: gruppi.filter(x => x.file.length) };
  }));
}

// Il DDT gemello ("Ciucciami - 7922-7933 DDT.pdf") non ha una riga sua: è il bottone DDT del suo file di stampa
function fmUnisciDdt(file) {
  const perNome = Object.fromEntries(file.map(f => [f.nome, f]));
  const gemelli = new Set();
  for (const f of file) {
    const ddt = !fmDaStampare(f.nome) && perNome[f.nome.replace(/\.pdf$/, ' DDT.pdf')];
    if (ddt) { f.ddt = ddt; gemelli.add(ddt); }
  }
  return file.filter(f => !gemelli.has(f));
}

// Toglie dall'elenco i file delle copie e le attacca al loro PDF (f.copie = copie per pagina)
async function fmLeggiCopie(file) {
  const pdf = file.filter(f => !f.nome.endsWith(FM_COPIE));
  await Promise.all(file.filter(f => f.nome.endsWith(FM_COPIE)).map(async j => {
    const p = pdf.find(f => f.nome === j.nome.slice(0, -FM_COPIE.length) + '.pdf');
    if (!p) return;
    try {
      const { data, error } = await fmBucket().download(j.percorso);
      if (error) throw error;
      const copie = JSON.parse(await data.text()).copie;
      if (Array.isArray(copie) && copie.every(n => Number.isInteger(n) && n > 0)) p.copie = copie;
    } catch { /* senza copie il file si mostra lo stesso */ }
  }));
  return pdf;
}

// "pag. 1-40: 1 copia · pag. 41-43: 2 copie" (le pagine arrivano già in ordine di copie)
function fmTestoCopie(copie) {
  const gruppi = [];
  copie.forEach((n, i) => {
    const g = gruppi[gruppi.length - 1];
    if (g && g.n === n) g.a = i + 1; else gruppi.push({ da: i + 1, a: i + 1, n });
  });
  return gruppi.map(g => `pag. ${g.da}${g.a !== g.da ? `-${g.a}` : ''}: ${g.n} ${g.n === 1 ? 'copia' : 'copie'}`).join(' · ');
}

async function openFileMattinoPage() {
  const root = document.getElementById('file-mattino-root');
  if (!root) return;
  if (!FileMattino.giorni) root.innerHTML = `<div class="glass-card empty-state"><p>Caricamento…</p></div>`;
  const giro = FileMattino.carica = fmCarica();
  try {
    const giorni = await giro;
    if (giro !== FileMattino.carica) return;
    FileMattino.giorni = giorni;
    FileMattino.errore = null;
  } catch (e) {
    if (giro !== FileMattino.carica) return;
    FileMattino.errore = e.message || String(e);
  }
  if (Nav.current === 'file') renderFileMattino();
}

// DDT: Stampa. Tutti gli altri: Scarica. Dopo il clic il bottone è verde, con chi e quando, e la volta dopo chiede conferma
function fmRigaFile(f) {
  const stampa = fmDaStampare(f.nome);
  const s = FileMattino.stampe[f.percorso];
  const azione = stampa ? 'Stampa' : 'Scarica';
  const fatto = s ? `${stampa ? 'Stampato' : 'Scaricato'} ${fmQuando(s.stampato_at)}${s.stampato_da ? ` da ${s.stampato_da}` : ''}${fmPrimo(s)}` : '';
  const stato = s ? fatto : fmPeso(f.peso);
  const apri = !fmCalzini(f) ? '' : `
      <button type="button" class="btn btn-secondary fm-scarica" data-percorso="${escapeHtml(f.percorso)}" onclick="fmApri(this)"
        aria-label="Apri il PDF ${escapeHtml(f.nome)}">${Icons.eye(15)} Apri</button>`;
  const copie = f.copie ? `<span class="fm-file-copie">${f.copie.length} ${f.copie.length === 1 ? 'pagina' : 'pagine'}, ${f.copie.reduce((x, y) => x + y, 0)} stampe — ${escapeHtml(fmTestoCopie(f.copie))}</span>` : '';
  return `
    <li class="fm-file">
      <span class="fm-file-nome">${escapeHtml(f.nome)}${copie}</span>
      <span class="fm-file-peso">${escapeHtml(stato)}</span>
      <span class="fm-azioni">${apri}
      <button type="button" class="btn btn-secondary fm-scarica ${s ? 'is-fatto' : ''}" data-percorso="${escapeHtml(f.percorso)}"
        onclick="${stampa ? 'fmStampa' : 'fmScarica'}(this)"
        aria-label="${azione} ${escapeHtml(f.nome)}${s ? `, già ${stampa ? 'stampato' : 'scaricato'}` : ''}">${stampa ? Icons.printer(15) : Icons.download(15)} ${azione}</button>${stampa ? fmCasella(f) : ''}${fmBottoneDdt(f)}
      </span>
    </li>`;
}

// Bottone DDT del file di stampa: stampa i DDT dei suoi ordini, verde con chi e quando dopo il clic
function fmBottoneDdt(f) {
  if (!f.ddt) return '';
  const s = FileMattino.stampe[f.ddt.percorso];
  const titolo = s ? `DDT stampato ${fmQuando(s.stampato_at)}${s.stampato_da ? ` da ${s.stampato_da}` : ''}${fmPrimo(s)}` : 'Stampa i DDT di questi ordini';
  return `
      <button type="button" class="btn btn-secondary fm-scarica ${s ? 'is-fatto' : ''}" data-percorso="${escapeHtml(f.ddt.percorso)}"
        onclick="fmStampa(this)" title="${escapeHtml(titolo)}"
        aria-label="Stampa il DDT di ${escapeHtml(f.nome)}${s ? ', già stampato' : ''}">${Icons.printer(15)} DDT</button>${fmCasella(f.ddt)}`;
}

// Se il file è già stato stampato o scaricato: popup con data, ora e operatore
async function fmConferma(percorso, stampa) {
  const s = FileMattino.stampe[percorso];
  if (!s) return true;
  return uiConfirm(`Già ${stampa ? 'stampato' : 'scaricato'} ${fmQuando(s.stampato_at)}${s.stampato_da ? ` da ${s.stampato_da}` : ''}${fmPrimo(s)}. ${stampa ? 'Stampare' : 'Scaricare'} di nuovo?`,
    { title: 'Attenzione', ok: 'Sì', cancel: 'No' });
}

// ordini = numeri degli ordini nel foglio, segnati = quelli annullati usciti col segno (null se non si sono potuti leggere)
async function fmSegna(percorso, ordini = null, segnati = null) {
  const { data, error } = await supabaseClient.rpc('tc_file_mattino_stampato', { p_percorso: percorso, p_ordini: ordini, p_segnati: segnati });
  if (error) throw error;
  FileMattino.stampe[percorso] = data;
  renderFileMattino();
}

// Il PDF si apre in una scheda nuova (aperta subito, se no il browser la blocca) e si stampa da lì
async function fmApri(btn) {
  const percorso = btn.dataset.percorso;
  let w = window.open('', '_blank');
  try {
    const { data, error } = await fmBucket().createSignedUrl(percorso, 3600);
    if (error) throw error;
    const c = await fmControllaCalzini(percorso, data.signedUrl);
    const senza = await fmSenzaAnnullati(percorso, data.signedUrl, c);
    if (senza?.vuoto) { w?.close(); uiAlert(`Niente da stampare: ${fmElencoTesto(c.segnati)} ${c.segnati.length === 1 ? 'è annullato' : 'sono annullati'}.`); fmSegna(percorso, c.ordini, c.segnati).catch(() => {}); return; }
    const avviso = [senza ? '' : fmAvvisoVia(c), c.avviso].filter(Boolean).join('\n');
    if (avviso) {
      w?.close();
      if (!(await uiConfirm(avviso, { title: 'Ordini annullati', ok: 'Apri il PDF', cancel: 'Chiudi' }))) return;
      w = window.open('', '_blank');
    }
    const dove = senza?.url || data.signedUrl;
    if (w) { w.location.href = dove; if (!senza) w.opener = null; }
    else window.location.assign(dove);
    // Aperto per stamparlo: conta come stampa (la prima diventa un task fatto da chi stampa)
    fmSegna(percorso, c.ordini, c.segnati).catch(e => console.warn('Stampa non segnata', e));
  } catch (e) {
    w?.close();
    uiAlert(`Il PDF non si apre: ${e.message || e}`);
  }
}

// ── Ordini annullati o rimborsati dopo il giro del mattino ──
const FM_STORE = { ciucciami: 'ciucciamilcalzino', bienjugado: 'bienjugado', boxfactorylab: 'boxfactorylab', asteroidi: 'asteroidi' };
const fmNome = (percorso) => percorso.split('/').pop();
const fmElencoTesto = (l) => l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}`;

// Chiesti a ogni stampa, così vale anche un annullo di pochi minuti fa: [{ numero, store_id, tipo }]
async function fmLeggiAnnullati() {
  const { data, error } = await supabaseClient.rpc('tc_ordini_annullati');
  if (error) throw error;
  return data || [];
}

// numero → 'annullato' | 'rimborsato', solo del negozio del file («DDT ordini con problemi» li ha tutti)
function fmAnnullatiDi(percorso, annullati) {
  const store = FM_STORE[fmNegozioDi(fmNome(percorso))];
  return new Map(annullati.filter(a => !store || a.store_id === store).map(a => [a.numero, a.tipo]));
}

// I testi di ogni pagina di un PDF. sorgente: quella di pdf.js ({ data } o { range })
async function fmTestiPdf(sorgente) {
  const lib = await DtfMisure._loadPdfJs();
  const lavoro = lib.getDocument(sorgente);
  try {
    const doc = await lavoro.promise;
    const pagine = [];
    for (let i = 1; i <= doc.numPages; i++) pagine.push((await (await doc.getPage(i)).getTextContent()).items.map(x => x.str.trim()).filter(Boolean));
    return pagine;
  } finally { lavoro.destroy(); }
}

// L'ordine di ogni pagina di un DDT ("Ordine CIC-9137" in alto a destra); null per il riepilogo
async function fmOrdiniDdt(byte) {
  const pagine = await fmTestiPdf({ data: new Uint8Array(byte.slice(0)) });   // copia: pdf.js si prende il buffer
  return pagine.map(testi => testi.map(t => t.match(/^Ordine (\S+)$/)?.[1]).find(Boolean) || null);
}

// Il DDT senza le pagine degli ordini annullati: { byte, ordini, segnati } (segnati = ordini tolti; byte null se non resta niente)
async function fmSegnaDdt(percorso, byte, annullati) {
  const pagine = await fmOrdiniDdt(byte);
  const ordini = [...new Set(pagine.filter(Boolean))];
  const tipi = fmAnnullatiDi(percorso, annullati);
  const segnati = ordini.filter(n => tipi.has(n));
  if (!segnati.length) return { byte, ordini, segnati };
  const tenute = pagine.map((n, i) => tipi.has(n) ? -1 : i).filter(i => i >= 0);
  if (!tenute.some(i => pagine[i])) return { byte: null, ordini, segnati };   // restano solo riepiloghi: niente da stampare
  const { PDFDocument } = await fmCaricaPdfLib();
  const pdf = await PDFDocument.load(byte), nuovo = await PDFDocument.create();
  (await nuovo.copyPages(pdf, tenute)).forEach(pg => nuovo.addPage(pg));
  return { byte: await nuovo.save(), ordini, segnati };
}

// Scarica i DDT e ne toglie gli annullati: [{ percorso, byte, ordini, segnati }], o null se si rinuncia a stampare
async function fmPreparaDdt(percorsi) {
  const file = await Promise.all(percorsi.map(async p => {
    const { data, error } = await fmBucket().download(p);
    if (error) throw new Error(`${fmNome(p)}: ${error.message || error}`);
    return { percorso: p, byte: await data.arrayBuffer(), ordini: null, segnati: null };
  }));
  try {
    const annullati = await fmLeggiAnnullati();
    return await Promise.all(file.map(async f => ({ percorso: f.percorso, ...await fmSegnaDdt(f.percorso, f.byte, annullati) })));
  } catch (e) {
    const ok = await uiConfirm(`Non riesco a controllare se ci sono ordini annullati (${e.message || e}). Stampare lo stesso, senza il controllo?`,
      { title: 'Attenzione', ok: 'Stampa', cancel: 'No' });
    return ok ? file : null;
  }
}

function fmAvvisaSegnati(file) {
  const n = [...new Set(file.flatMap(f => f.segnati || []))];
  if (n.length) showToast(`Tolt${n.length === 1 ? 'o' : 'i'} dal DDT perché annullat${n.length === 1 ? 'o' : 'i'}: ${fmElencoTesto(n)}`);
}

// I PDF dei calzini pesano anche 200 MB: si leggono a pezzi, senza le grafiche. Per il testo pdf.js chiede anche quelle ma
// non le guarda: dei pezzi lunghi si scaricano solo l'inizio e la fine. Se una pagina resta senza numero si rilegge tutto
async function fmTestiCalzini(url, peso) {
  const numerate = (pagine) => pagine.every(t => t.some(x => /^\d+$/.test(x)));
  const veloce = await fmTestiAPezzi(url, peso, true).catch(() => null);
  return veloce && numerate(veloce) ? veloce : fmTestiAPezzi(url, peso, false);
}

async function fmTestiAPezzi(url, peso, saltaGrafiche) {
  const lib = await DtfMisure._loadPdfJs();
  const range = new lib.PDFDataRangeTransport(peso, null);
  const PEZZO = 65536;
  const leggi = async (da, a) => {
    const r = await fetch(url, { headers: { Range: `bytes=${da}-${a - 1}` } });
    if (r.status !== 206) { r.body?.cancel(); throw new Error(`lettura a pezzi non riuscita (${r.status})`); }
    return new Uint8Array(await r.arrayBuffer());
  };
  let ko;
  const guasto = new Promise((_, no) => { ko = no; });
  range.requestDataRange = async (da, a) => {
    try {
      let byte;
      if (saltaGrafiche && a - da > 4 * PEZZO) {
        const [inizio, fine] = await Promise.all([leggi(da, da + PEZZO), leggi(a - PEZZO, a)]);
        byte = new Uint8Array(a - da);
        byte.set(inizio); byte.set(fine, a - da - PEZZO);
      } else byte = await leggi(da, a);
      range.onDataRange(da, byte);
    } catch (e) { ko(e); }
  };
  return Promise.race([fmTestiPdf({ range, disableAutoFetch: true, disableStream: true }), guasto]);
}

// Ordini misti (Flash Sale e calzini da stampare) del PDF dei calzini: il loro DDT sta in «Ciucciami - DDT Flash Sale.pdf»,
// che li elenca nelle Keywords («CSMisti CIC-9170 CIC-9175», mattino.py)
async function fmOrdiniMisti(f, fileGiorno) {
  const ddt = fileGiorno.find(x => x.nome.includes('DDT Flash Sale') && fmNegozioDi(x.nome) === fmNegozioDi(f.nome));
  const [, da, a] = f.nome.match(/ - (\d+)(?:-(\d+))?/) || [];
  if (!ddt || !da) return [];
  const { data, error } = await fmBucket().download(ddt.percorso);
  if (error) throw error;
  const lavoro = (await DtfMisure._loadPdfJs()).getDocument({ data: new Uint8Array(await data.arrayBuffer()) });
  try {
    const { info } = await (await lavoro.promise).getMetadata();
    const [segno, ...numeri] = String(info?.Keywords || '').split(/\s+/);
    return segno !== 'CSMisti' ? [] : numeri.filter(n => { const x = Number(n.replace(/\D/g, '')); return x >= Number(da) && x <= Number(a || da); });
  } finally { lavoro.destroy(); }
}

// Gli ordini del PDF dei calzini sono quelli del suo DDT, più i misti della Flash Sale: { ordini, segnati, avviso } con le
// pagine da saltare
async function fmControllaCalzini(percorso, url) {
  const fileGiorno = (FileMattino.giorni || []).map(g => g.file).find(l => l.some(x => x.percorso === percorso)) || [];
  const f = fileGiorno.find(x => x.percorso === percorso);
  if (!f) return { ordini: null, segnati: null };
  try {
    const [annullati, ddt, misti] = await Promise.all([fmLeggiAnnullati(), f.ddt && fmBucket().download(f.ddt.percorso), fmOrdiniMisti(f, fileGiorno)]);
    if (ddt?.error) throw ddt.error;
    if (!ddt && !misti.length) return { ordini: null, segnati: null };
    const ordini = [...new Set([...(ddt ? await fmOrdiniDdt(await ddt.data.arrayBuffer()) : []), ...misti].filter(Boolean))];
    const tipi = fmAnnullatiDi(percorso, annullati);
    const segnati = ordini.filter(n => tipi.has(n));
    if (!segnati.length) return { ordini, segnati };
    const testi = await fmTestiCalzini(url, f.peso).catch(e => { console.warn('Pagine non lette', e); return []; });
    const cifre = new Set(segnati.map(n => n.replace(/\D/g, '')));
    const pagine = (l) => `${l.length === 1 ? 'la pagina' : 'le pagine'} ${fmElencoTesto(l)}`;
    const via = new Set(), righe = [];
    segnati.forEach(n => {
      const mio = n.replace(/\D/g, '');
      const sue = testi.map((t, i) => ({ n: i + 1, t: t.filter(x => /^\d+$/.test(x)) })).filter(x => x.t.includes(mio));
      // Pagine solo di annullati: si tolgono dal PDF. Due calzini corti nella stessa pagina con un ordine buono: si stampa
      sue.filter(x => x.t.every(y => cifre.has(y))).forEach(x => via.add(x.n));
      const meta = sue.filter(x => x.t.some(y => !cifre.has(y))).map(x => x.n);
      if (meta.length) righe.push(`${n} ${tipi.get(n)}: stampa ${pagine(meta)} ma scarta il suo calzino, l'altro è di un ordine buono`);
      else if (!sue.length) righe.push(`${n} ${tipi.get(n)}: non stampare i suoi calzini`);
    });
    return { ordini, segnati, via: [...via].sort((x, y) => x - y), avviso: righe.length ? `${righe.join('.\n')}.` : null };
  } catch (e) {
    console.warn('Annullati non controllati', e);
    showToast('Non ho potuto controllare se ci sono ordini annullati', 'error');
    return { ordini: null, segnati: null };
  }
}

// Il PDF dei calzini senza le pagine degli annullati (c.via): un blob URL, o null se non serve o non riesce (resta l'avviso)
async function fmSenzaAnnullati(percorso, url, c) {
  const f = (FileMattino.giorni || []).flatMap(g => g.file).find(x => x.percorso === percorso);
  if (!c.via?.length || f?.copie) return null;   // coi file vecchi a copie le pagine non si toccano
  try {
    showToast(`Tolgo dal PDF ${c.via.length === 1 ? 'la pagina' : 'le pagine'} ${fmElencoTesto(c.via)} (${fmElencoTesto(c.segnati)} annullat${c.segnati.length === 1 ? 'o' : 'i'})…`);
    const [{ PDFDocument }, r] = await Promise.all([fmCaricaPdfLib(), fetch(url)]);
    if (!r.ok) throw new Error(`download ${r.status}`);
    const pdf = await PDFDocument.load(await r.arrayBuffer());
    const via = new Set(c.via.map(n => n - 1));
    if (via.size >= pdf.getPageCount()) return { vuoto: true };
    for (let i = pdf.getPageCount() - 1; i >= 0; i--) if (via.has(i)) pdf.removePage(i);
    return { url: URL.createObjectURL(new Blob([await pdf.save()], { type: 'application/pdf' })) };
  } catch (e) {
    console.warn('Pagine non tolte', e);
    return null;
  }
}

// Avviso quando le pagine non si sono potute togliere dal PDF
const fmAvvisoVia = (c) => c.via?.length ? `Non stampare ${c.via.length === 1 ? 'la pagina' : 'le pagine'} ${fmElencoTesto(c.via)} (${fmElencoTesto(c.segnati)} annullat${c.segnati.length === 1 ? 'o' : 'i'}).` : '';

// In cima: annullati quando il foglio era già stampato, finché qualcuno non li toglie dalla lavorazione
function fmRenderAnnullati() {
  const l = FileMattino.annullati;
  if (!l.length) return '';
  const foglio = (x) => `${fmNome(x.percorso).replace(/\.pdf$/, '')}, ${fmDaStampare(fmNome(x.percorso)) ? 'stampato' : 'aperto'} ${fmQuando(x.at)}${x.da ? ` da ${x.da}` : ''}`;
  return `
    <section class="fm-giorno is-aperto fm-annullati" aria-labelledby="fm-annullati-titolo">
      <h2 id="fm-annullati-titolo">Annullati dopo la stampa: da togliere dalla lavorazione</h2>
      <ul class="fm-lista">${l.map(a => `
        <li class="fm-file">
          <span class="fm-file-nome">${escapeHtml(a.numero)} ${escapeHtml(a.tipo)}${(a.fogli || []).map(x => `<span class="fm-foglio">${escapeHtml(foglio(x))}</span>`).join('')}</span>
          <span class="fm-azioni"><button type="button" class="btn btn-primary fm-scarica" onclick="fmTolto('${a.ordine_id}', this)" aria-label="Ordine ${escapeHtml(a.numero)} tolto dalla lavorazione">Tolto</button></span>
        </li>`).join('')}</ul>
    </section>`;
}

async function fmTolto(id, btn) {
  btn.disabled = true;
  const { error } = await supabaseClient.rpc('tc_annullato_tolto', { p_ordine: id });
  if (error) { btn.disabled = false; uiAlert(`Non segnato: ${error.message}`); return; }
  FileMattino.annullati = FileMattino.annullati.filter(a => a.ordine_id !== id);
  renderFileMattino();
}

function renderFileMattino() {
  const root = document.getElementById('file-mattino-root');
  if (!root) return;
  if (FileMattino.errore) {
    root.innerHTML = `<div class="glass-card empty-state"><h2>File non disponibili</h2><p>${escapeHtml(FileMattino.errore)}</p></div>`;
    return;
  }
  const giorni = FileMattino.giorni || [];
  if (!giorni.length) {
    root.innerHTML = `${fmRenderAnnullati()}<div class="glass-card empty-state"><h2>Nessun file</h2><p>I file compaiono qui dopo il giro del mattino.</p></div>`;
    return;
  }
  root.innerHTML = `<div class="fm-giorni">${fmRenderAnnullati()}${giorni.map(fmRenderGiorno).join('')}</div>`;
}

// Quanti file sono già stampati o scaricati, sul totale: una riga con PDF e DDT vale 2 (2026-12-21), le anteprime no.
// ddtFatti/ddtTot = la parte dei soli DDT col loro bottone
function fmConta(file) {
  const fatti = (l) => l.filter(f => FileMattino.stampe[f.percorso]).length;
  const righe = file.filter(f => !/ - anteprima\.\w+$/.test(f.nome));
  const ddt = file.filter(f => f.ddt).map(f => f.ddt);
  return { fatti: fatti(righe) + fatti(ddt), tot: righe.length + ddt.length, ddtFatti: fatti(ddt), ddtTot: ddt.length };
}

const fmAperto = (giorno) => !!FileMattino.aperti[giorno];

function fmApriGiorno(giorno) {
  FileMattino.aperti[giorno] = !fmAperto(giorno);
  renderFileMattino();
  document.querySelector(`#fm-${giorno} button`)?.focus({ preventScroll: true });
}

const fmGiorniFa = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('sv-SE'); };

// "Oggi" o "Ieri" accanto alla data, secondo il giorno degli ordini
const fmQuandoGiorno = (g) => { const o = fmGiornoOrdini(g).toLocaleDateString('sv-SE'); return o === fmGiorniFa(0) ? 'Oggi' : o === fmGiorniFa(1) ? 'Ieri' : ''; };

const fmTuttoFatto = (c) => c.tot > 0 && c.fatti === c.tot;

// Elimina i file di un giorno finito; il database ricontrolla da sé che sia tutto stampato e di almeno 3 giorni fa
async function fmEliminaGiorno(giorno, btn) {
  if (!(await uiConfirm(`Eliminare ${fmGiorno(giorno)}?\n\nI DDT e i file di stampa di questo giorno non si potranno più scaricare da qui.`,
    { title: 'Elimina giorno', ok: 'Elimina', danger: true }))) return;
  btn.disabled = true;
  try {
    const { file, sotto } = await fmElenca(giorno);
    for (const s of sotto) file.push(...(await fmElenca(`${giorno}/${s}`)).file);
    // Anteprime e copie per prime: se qualcosa si ferma a metà restano i file veri
    const percorsi = file.map(f => f.percorso).sort((a, b) => /\.pdf$/.test(a) - /\.pdf$/.test(b));
    for (let i = 0; i < percorsi.length; i += 100) {
      const gruppo = percorsi.slice(i, i + 100);
      const { data, error } = await fmBucket().remove(gruppo);
      if (error) throw error;
      if ((data || []).length < gruppo.length) throw new Error('non tutti i file sono stati eliminati');
    }
    const { error } = await supabaseClient.rpc('tc_file_mattino_giorno_tolto', { p_giorno: giorno });
    if (error) throw error;
    fmSceltiDi(giorno).forEach(p => FileMattino.scelti.delete(p));
    delete FileMattino.aperti[giorno];
    showToast('Giorno eliminato');
  } catch (e) {
    uiAlert(`Giorno non eliminato: ${e.message || e}`);
  }
  openFileMattinoPage();
}

// In cima i file di tutti i negozi (DDT ordini con problemi), sotto una scheda per negozio
function fmRenderGiorno(g) {
  const lista = (file) => `<ul class="fm-lista">${file.map(fmRigaFile).join('')}</ul>`;
  const cartelle = (gruppi) => gruppi.map(s => `<h3>${escapeHtml(s.nome)}</h3>${lista(s.file)}`).join('');
  const comuni = g.file.filter(f => !fmNegozioDi(f.nome));
  const negozi = FM_NEGOZI.map(([id, nome]) => ({ id, nome, file: g.file.filter(f => fmNegozioDi(f.nome) === id),
    gruppi: g.gruppi.filter(s => fmNegozioDi(s.nome) === id) }));   // tutti i negozi, anche senza file (2026-12-14)
  const altre = g.gruppi.filter(s => !fmNegozioDi(s.nome));
  const conFile = (n) => n.file.length || n.gruppi.length;
  const scelto = negozi.find(n => n.id === FileMattino.negozio[g.giorno]) || negozi.find(conFile) || negozi[0];
  const aperto = fmAperto(g.giorno);
  const tutti = fmConta([...g.file, ...g.gruppi.flatMap(s => s.file)]);
  const quando = fmQuandoGiorno(g.giorno);
  const elimina = fmTuttoFatto(tutti) && g.giorno <= fmGiorniFa(3) ? `
        <button type="button" class="btn-icon fm-elimina" onclick="fmEliminaGiorno('${g.giorno}', this)" aria-label="Elimina ${fmGiorno(g.giorno)}" title="Elimina giorno">${Icons.trash(18)}</button>` : '';
  const testa = `
      <div class="fm-testata"><h2 id="fm-${g.giorno}"><button type="button" class="fm-testa" aria-expanded="${aperto}" onclick="fmApriGiorno('${g.giorno}')">
        <i class="fm-freccia" aria-hidden="true">${Icons.chevronRight(18)}</i>
        <span class="fm-data">${fmGiorno(g.giorno)}${quando ? `<span class="fm-quando">${quando}</span>` : ''}</span>
        <span class="fm-conta ${fmTuttoFatto(tutti) ? 'is-fatto' : ''}"><b>${tutti.fatti}/${tutti.tot}</b> stampati</span>
      </button></h2>${elimina}</div>`;
  const box = (n) => {
    const c = fmConta([...n.file, ...n.gruppi.flatMap(s => s.file)]);
    const attivo = aperto && n === scelto;
    return `<button type="button" id="fm-${g.giorno}-${n.id}" ${aperto ? `role="tab" aria-selected="${attivo}"` : 'aria-expanded="false"'} class="tag-sezione ${attivo ? 'active' : ''}" style="--tag:${coloreNegozio(n.id) || '#64748b'};"
            onclick="fmScegliNegozio('${g.giorno}', '${n.id}')"><span class="tag-sezione-dot"></span><span class="tag-sezione-nome">${escapeHtml(n.nome)}${c.ddtTot ? `<small class="fm-box-ddt">DDT ${c.ddtFatti}/${c.ddtTot}</small>` : ''}</span><span class="tag-sezione-n" title="Stampati / da stampare in tutto">${c.fatti}/${c.tot}</span></button>`;
  };
  const boxNegozi = `
        <div class="tag-sezioni fm-negozi" role="${aperto ? 'tablist' : 'group'}" aria-label="Negozi">
          ${negozi.map(box).join('')}
        </div>`;
  if (!aperto) return `<section class="fm-giorno" aria-labelledby="fm-${g.giorno}">${testa}${boxNegozi}</section>`;
  return `
    <section class="fm-giorno is-aperto" aria-labelledby="fm-${g.giorno}">
      ${testa}
      ${fmBarraScelti(g.giorno)}
      ${comuni.length ? lista(comuni) : ''}${cartelle(altre)}
      ${scelto ? `${boxNegozi}
        <div class="fm-negozio" role="tabpanel">${conFile(scelto) ? `${scelto.file.length ? lista(scelto.file) : ''}${cartelle(scelto.gruppi)}` : `<div class="empty-list">Nessun file di ${escapeHtml(scelto.nome)} in questo giorno.</div>`}</div>` : ''}
    </section>`;
}

// Dal giorno chiuso lo apre già su quel negozio
function fmScegliNegozio(giorno, id) {
  FileMattino.negozio[giorno] = id;
  FileMattino.aperti[giorno] = true;
  renderFileMattino();
  document.getElementById(`fm-${giorno}-${id}`)?.focus({ preventScroll: true });
}

async function fmScarica(btn) {
  const percorso = btn.dataset.percorso;
  if (!(await fmConferma(percorso, false))) return;
  btn.disabled = true;
  try {
    const { data, error } = await fmBucket().createSignedUrl(percorso, 3600, { download: percorso.split('/').pop() });
    if (error) throw error;
    const c = fmCalzini({ percorso, nome: fmNome(percorso) }) ? await fmControllaCalzini(percorso, data.signedUrl) : {};
    const senza = c.via ? await fmSenzaAnnullati(percorso, data.signedUrl, c) : null;
    if (senza?.vuoto) { uiAlert(`Niente da scaricare: ${fmElencoTesto(c.segnati)} ${c.segnati.length === 1 ? 'è annullato' : 'sono annullati'}.`); await fmSegna(percorso, c.ordini, c.segnati); return; }
    const avviso = [senza ? '' : fmAvvisoVia(c), c.avviso].filter(Boolean).join('\n');
    if (avviso && !(await uiConfirm(avviso, { title: 'Ordini annullati', ok: 'Scarica', cancel: 'Chiudi' }))) { btn.disabled = false; return; }
    const a = document.createElement('a');
    a.href = senza?.url || data.signedUrl;
    if (senza) a.download = fmNome(percorso);
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    await fmSegna(percorso, c.ordini, c.segnati);
  } catch (e) {
    uiAlert(`Download non riuscito: ${e.message || e}`);
    btn.disabled = false;
  }
}

// Se il file è stato ricliccato, anche la prima volta (ora e chi): il nuovo clic non la cancella
function fmPrimo(s) {
  if (!s.primo_at || s.primo_at === s.stampato_at) return '';
  return ` (la prima volta ${fmQuando(s.primo_at)}${s.primo_da && s.primo_da !== s.stampato_da ? ` da ${s.primo_da}` : ''})`;
}

function fmQuando(iso) {
  const d = new Date(iso);
  return `il ${d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' })} alle ${d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`;
}

// Il PDF si apre in un riquadro nascosto della pagina e parte la finestra di stampa del browser
function fmStampaBlob(blob) {
  const url = URL.createObjectURL(blob);
  document.getElementById('fm-stampa-frame')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'fm-stampa-frame';
  frame.className = 'fm-stampa-frame';
  frame.title = 'DDT da stampare';
  frame.src = url;
  frame.onload = () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print(); }
    catch { window.open(url, '_blank', 'noopener'); }   // browser che non stampano dal riquadro: si apre in una scheda
  };
  document.body.appendChild(frame);
}

async function fmStampa(btn) {
  const percorso = btn.dataset.percorso;
  if (!(await fmConferma(percorso, true))) return;
  btn.disabled = true;
  try {
    const file = await fmPreparaDdt([percorso]);
    if (!file) { btn.disabled = false; return; }
    if (file[0].byte) fmStampaBlob(new Blob([file[0].byte], { type: 'application/pdf' }));
    else uiAlert(`Niente da stampare: ${fmElencoTesto(file[0].segnati)} ${file[0].segnati.length === 1 ? 'è annullato' : 'sono annullati'}.`);
    fmAvvisaSegnati(file);
    await fmSegna(percorso, file[0].ordini, file[0].segnati);
  } catch (e) {
    uiAlert(`Stampa non riuscita: ${e.message || e}`);
    btn.disabled = false;
  }
}

// ── Più DDT insieme ──
// Casella a destra di ogni bottone di stampa di un DDT; con Maiusc premuto si scelgono tutte quelle in mezzo
function fmCasella(f) {
  return `
      <label class="fm-scegli" title="Scegli per stamparlo insieme ad altri DDT">
        <input type="checkbox" data-percorso="${escapeHtml(f.percorso)}" ${FileMattino.scelti.has(f.percorso) ? 'checked' : ''}
          onclick="fmScegli(this, event)" onmousedown="if (event.shiftKey) event.preventDefault()" aria-label="Scegli ${escapeHtml(f.nome)} per la stampa insieme">
      </label>`;
}

const fmSceltiDi = (giorno) => [...FileMattino.scelti].filter(p => p.startsWith(`${giorno}/`));

// Barra del giorno: compare quando c'è almeno un DDT scelto
function fmBarraScelti(giorno) {
  const n = fmSceltiDi(giorno).length;
  return `<div class="fm-scelti" id="fm-scelti-${giorno}" ${n ? '' : 'hidden'}>
      <span>${n} DDT ${n === 1 ? 'scelto' : 'scelti'}</span>
      <button type="button" class="btn btn-secondary fm-scarica" onclick="fmAnnullaScelti('${giorno}')">Annulla</button>
      <button type="button" class="btn btn-primary fm-scarica" onclick="fmStampaScelti('${giorno}', this)">${Icons.printer(15)} Stampa insieme</button>
    </div>`;
}

function fmAggiornaBarra(giorno) {
  const el = document.getElementById(`fm-scelti-${giorno}`);
  if (el) el.outerHTML = fmBarraScelti(giorno);
}

function fmScegli(input, ev) {
  const p = input.dataset.percorso;
  const caselle = [...(input.closest('.fm-giorno')?.querySelectorAll('.fm-scegli input') || [])];
  const da = ev?.shiftKey ? caselle.findIndex(c => c.dataset.percorso === FileMattino.ultimo) : -1;
  const a = caselle.indexOf(input);
  const gruppo = da >= 0 && a >= 0 ? caselle.slice(Math.min(da, a), Math.max(da, a) + 1) : [input];
  for (const c of gruppo) {
    c.checked = input.checked;
    if (input.checked) FileMattino.scelti.add(c.dataset.percorso); else FileMattino.scelti.delete(c.dataset.percorso);
  }
  FileMattino.ultimo = p;
  fmAggiornaBarra(p.split('/')[0]);
}

function fmAnnullaScelti(giorno) {
  fmSceltiDi(giorno).forEach(p => FileMattino.scelti.delete(p));
  renderFileMattino();
}

// Ordine di numerazione: il primo numero nel nome ("Ciucciami - 6373-6390 DDT.pdf" → 6373); quelli senza numero in fondo
function fmOrdineNumero(a, b) {
  const num = (p) => { const m = p.split('/').pop().match(/\d+/); return m ? Number(m[0]) : Infinity; };
  return num(a) - num(b) || a.localeCompare(b, 'it');
}

let fmPdfLib = null;
function fmCaricaPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  return fmPdfLib ??= new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js';
    s.onload = () => ok(window.PDFLib);
    s.onerror = () => { fmPdfLib = null; ko(new Error('libreria PDF non caricata')); };
    document.head.appendChild(s);
  });
}

// Scarica i DDT scelti, li unisce in un PDF solo in ordine di numerazione e apre la finestra di stampa
async function fmStampaScelti(giorno, btn) {
  const percorsi = fmSceltiDi(giorno).sort(fmOrdineNumero);
  if (!percorsi.length) return;
  const gia = percorsi.filter(p => FileMattino.stampe[p]);
  if (gia.length) {
    const righe = gia.map(p => { const s = FileMattino.stampe[p]; return `${p.split('/').pop()}: ${fmQuando(s.stampato_at)}${s.stampato_da ? ` da ${s.stampato_da}` : ''}`; });
    const ok = await uiConfirm(`${gia.length === 1 ? 'Un DDT è già stato stampato' : `${gia.length} DDT sono già stati stampati`}. Stampare di nuovo?\n\n${righe.join(' · ')}`,
      { title: 'Attenzione', ok: 'Sì', cancel: 'No' });
    if (!ok) return;
  }
  btn.disabled = true;
  try {
    const [PDFLib, file] = await Promise.all([fmCaricaPdfLib(), fmPreparaDdt(percorsi)]);
    if (!file) { btn.disabled = false; return; }
    const unito = await PDFLib.PDFDocument.create();
    for (const { byte } of file) {
      if (!byte) continue;
      const pdf = await PDFLib.PDFDocument.load(byte);
      (await unito.copyPages(pdf, pdf.getPageIndices())).forEach(pg => unito.addPage(pg));
    }
    if (unito.getPageCount()) fmStampaBlob(new Blob([await unito.save()], { type: 'application/pdf' }));
    else uiAlert('Niente da stampare: gli ordini di questi DDT sono annullati.');
    fmAvvisaSegnati(file);
    for (const { percorso: p, ordini, segnati } of file) {
      const { data, error } = await supabaseClient.rpc('tc_file_mattino_stampato', { p_percorso: p, p_ordini: ordini, p_segnati: segnati });
      if (error) console.warn('Stampa non segnata', p, error); else FileMattino.stampe[p] = data;
    }
    percorsi.forEach(p => FileMattino.scelti.delete(p));
    renderFileMattino();
  } catch (e) {
    uiAlert(`Stampa non riuscita: ${e.message || e}`);
    btn.disabled = false;
  }
}
