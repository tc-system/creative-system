/**
 * T&C Factory — Trascrizione dei moduli d'ordine scritti a mano (solo col tasto, mai da sola)
 *
 * Finestra a due metà: a sinistra il foglio, a destra il modulo che si compila mentre Claude legge
 * (funzione order-from-photo con trascrizione: true). Entrando in una casella il foglio si sposta
 * e si ingrandisce dove sta quel dato; le caselle lette con incertezza sono gialle, col motivo.
 * Niente finisce nell'ordine finché non si preme «Usa nel modulo».
 *
 * Le pagine diventano immagini qui: le coordinate di Claude sono i pixel delle stesse immagini che si vedono.
 */

const TR_CAMPI = [['catalogo', 'Fornitore'], ['codice', 'Codice'], ['descrizione', 'Descrizione'], ['colore', 'Colore'],
  ['tg', 'Taglia'], ['qnt', 'Q.tà'], ['prezzo', 'Prezzo'], ['lavorazione', 'Lavorazione']];
const TR_PAGINE_MAX = 6;
const TR_LATO = 1960;       // lato lungo delle pagine
const TR_TOKEN_MAX = 4700;  // oltre 4784 riquadri da 28px Claude rimpicciolisce l'immagine e le coordinate non tornano
const TR_SPAZIO = 40;       // tra una pagina e l'altra

let Tr = null;   // trascrizione aperta

// ── Tasti nel form ordine ──

const trLeggibile = (f) => ['pdf', 'immagine'].includes(ofFileKind({ name: f.name || '', type: f.type || '' }));

// Altri allegati: i fogli caricati lì (anche negli ordini vecchi) hanno il loro tasto
const trBtnFile = (f, i) => trLeggibile(f) ? `<button type="button" class="of-ai-btn of-trascrivi" onclick="trApri([${i}])"
        title="È un modulo d'ordine scritto a mano: trascrivilo col foglio a fianco"><span class="of-ai-stella" aria-hidden="true">✦</span> Trascrivi</button>` : '';

// Riquadro «Modulo d'ordine»: un tasto solo per tutte le pagine caricate
function trTastoModulo() {
  const el = document.getElementById('of-modulo-trascrivi');
  if (!el) return;
  const ce = AppState.formFiles.some(f => f.categoria === 'modulo' && trLeggibile(f));
  el.innerHTML = ce ? '<button type="button" class="of-ai-btn of-trascrivi is-grande" onclick="trApriModulo()"><span class="of-ai-stella" aria-hidden="true">✦</span> Trascrivi il modulo</button>' : '';
}
const trApriModulo = () => trApri(AppState.formFiles.flatMap((f, i) => f.categoria === 'modulo' && trLeggibile(f) ? [i] : []));

// ── Pagine del foglio ──

// Misura massima che Claude legge senza rimpicciolire
function trScala(w, h, ingrandisci) {
  let s = TR_LATO / Math.max(w, h);
  if (!ingrandisci) s = Math.min(1, s);
  while (Math.ceil(w * s / 28) * Math.ceil(h * s / 28) > TR_TOKEN_MAX) s *= 0.98;
  return s;
}

function trTela(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.round(w); c.height = Math.round(h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  return { c, ctx };
}

async function trPagineDi(file) {
  if (ofFileKind(file) === 'pdf') {
    const lib = await DtfMisure._loadPdfJs();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    if (doc.numPages > TR_PAGINE_MAX) throw new Error(`${file.name}: ha ${doc.numPages} pagine, al massimo ${TR_PAGINE_MAX}`);
    const pagine = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: trScala(base.width, base.height, true) });
      const { c, ctx } = trTela(viewport.width, viewport.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      pagine.push(c);
    }
    doc.destroy();
    return pagine;
  }
  const apri = (f) => new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(f);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${f.name}: immagine non leggibile`)); };
    img.src = url;
  });
  let img;
  try { img = await apri(file); } catch (e) {
    if (!['heic', 'heif'].includes(ofFileExt(file))) throw e;
    img = await apri(await ofHeicToJpeg(file));
  }
  const s = trScala(img.naturalWidth, img.naturalHeight, false);
  const { c, ctx } = trTela(img.naturalWidth * s, img.naturalHeight * s);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return [c];
}

// ── Apertura e lettura ──

async function trApri(indici) {
  const scelti = indici.map(i => AppState.formFiles[i]).filter(Boolean);
  if (!scelti.length || Tr) return;
  if (ofLetturaInCorso()) { showToast('Sto già leggendo un file: aspetta che finisca', 'error'); return; }
  if (scelti.length > TR_PAGINE_MAX) { showToast(`Al massimo ${TR_PAGINE_MAX} file per volta`, 'error'); return; }
  Tr = { form: OfLettura.form, scelti, pagine: [], prima: document.activeElement };
  trAzzera();
  trDisegna();
  await trLeggi();
}

function trAzzera() {
  Object.assign(Tr, { testata: null, posizioni: [], colonne: [], lette: [], dubbiTestata: {}, dubbi: '', totale: null, fine: false, errore: '', qui: null, stop: new AbortController() });
}

async function trLeggi() {
  const t = Tr;
  try {
    if (!t.pagine.length) {
      trStato('Apro il foglio…');
      const files = await Promise.all(t.scelti.map(async f => {
        const res = await fetch(await TCFactory.getFileUrl(f));
        if (!res.ok) throw new Error(`${f.name}: non riesco ad aprirlo`);
        return new File([await res.blob()], f.name, { type: f.type });
      }));
      const tele = (await Promise.all(files.map(trPagineDi))).flat();
      if (tele.length > TR_PAGINE_MAX) throw new Error(`Sono ${tele.length} pagine: al massimo ${TR_PAGINE_MAX} per volta`);
      let y = 0;
      t.pagine = tele.map(c => { const p = { w: c.width, h: c.height, y, url: c.toDataURL('image/jpeg', 0.88) }; y += c.height + TR_SPAZIO; return p; });
      if (Tr !== t) return;
      trDisegnaFoglio();
    }
    trStato('Leggo la scrittura…');
    const { data } = await supabaseClient.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/order-from-photo`, {
      method: 'POST', signal: t.stop.signal,
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${data?.session?.access_token || ''}` },
      body: JSON.stringify({
        trascrizione: true, oggi: TCFactory.getDefaultDate(),
        immagini: t.pagine.map(p => ({ media_type: 'image/jpeg', data: p.url.split(',')[1], w: p.w, h: p.h })),
        clienti: TCFactory.getClients().map(c => TCFactory.clientName(c)).filter(Boolean),
        prodotti: TCFactory.getProducts().filter(p => p.attivo && p.codice).map(p => [p.codice, p.descrizione, TCFactory.supplierName(p.fornitore_id)].filter(Boolean).join(' · ')),
        lavorazioni: { interne: getLavInterne().map(l => l.nome), esterne: getLavEsterne().map(l => l.nome) },
      }),
    });
    if (!res.ok || !res.body) { let m; try { m = (await res.json()).error; } catch {} throw new Error(m || 'Lettura non riuscita'); }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let resto = '', testo = '', ordine = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (Tr !== t) return;
      if (done) break;
      const linee = (resto + value).split('\n');
      resto = linee.pop();
      for (const l of linee.filter(Boolean)) {
        const m = JSON.parse(l);
        if (m.errore) throw new Error(m.errore);
        if (m.d) testo += m.d;
        if (m.ordine) ordine = m.ordine;
      }
      if (!ordine) trRicevi(trParziale(testo));
    }
    if (!ordine) throw new Error('Lettura interrotta, riprova');
    trRicevi(ordine);
    t.fine = true;
    t.dubbi = String(ordine.dubbi || '').trim();
    trAggiorna();
  } catch (e) {
    if (Tr !== t || e.name === 'AbortError') return;
    t.errore = e.message || 'Lettura non riuscita';
    trAggiorna();
  }
}

async function trRiprova() {
  trAzzera();
  document.getElementById('tr-righe').innerHTML = '';
  document.getElementById('tr-testata').innerHTML = '';
  trAggiorna();
  await trLeggi();
}

// Dal JSON ancora a metà: l'intestazione quando è completa e le righe già chiuse
function trParziale(testo) {
  const k = testo.search(/"righe"\s*:\s*\[/);
  if (k < 0) return {};
  let o = {};
  try { o = JSON.parse(testo.slice(0, k).replace(/,\s*$/, '') + '}'); } catch { return {}; }
  o.righe = [];
  let i = testo.indexOf('[', k) + 1, inizio = -1, liv = 0, str = false;
  for (; i < testo.length; i++) {
    const c = testo[i];
    if (str) { if (c === '\\') i++; else if (c === '"') str = false; continue; }
    if (c === '"') str = true;
    else if (c === '{') { if (liv++ === 0) inizio = i; }
    else if (c === '}') { if (--liv === 0) o.righe.push(JSON.parse(testo.slice(inizio, i + 1))); }
    else if (c === ']' && liv === 0) break;
  }
  return o;
}

// Aggiunge solo ciò che è nuovo: quello già corretto a mano durante la lettura non si tocca
function trRicevi(o) {
  if (!Array.isArray(o.righe)) return;
  if (!Tr.testata) {
    const v = (x) => String(x ?? '').trim();
    Tr.testata = { cliente: ofUpper(v(o.cliente)), data_ordine: v(o.data_ordine), deadline: v(o.deadline), urgente: o.urgente === true, descrizione: ofUpper(v(o.descrizione)), note: ofUpper(v(o.note)) };
    Tr.totale = Number(o.totale) > 0 ? Number(o.totale) : null;
    Tr.posizioni = o.posizioni || [];
    Tr.colonne = o.colonne || [];
    (o.incerti || []).forEach(d => { Tr.dubbiTestata[d.campo] = d.motivo || 'Lettura incerta'; });
    trDisegnaTestata();
  }
  const nuove = o.righe.slice(Tr.lette.length);
  if (!nuove.length) return;
  for (const l of nuove) {
    const r = trRiga(l, Tr.lette.length);
    Tr.lette.push(r);
    document.getElementById('tr-righe').insertAdjacentHTML('beforeend', trRigaHtml(r));
  }
  trAggiorna();
}

const TR_LAV_STAMPA = 's';
function trRiga(l, n) {
  const v = (x) => ofUpper(String(x ?? '').trim());
  const r = { n, catalogo: v(l.catalogo), codice: v(l.codice), descrizione: v(l.descrizione), colore: v(l.colore), tg: v(l.tg),
    qnt: Number(l.qnt) > 0 ? Number(l.qnt) : '', prezzo: Number(l.prezzo) > 0 ? Number(l.prezzo) : '',
    lavorazione: lavIdByName('interne', l.interna) ? 'i:' + lavIdByName('interne', l.interna) : lavIdByName('esterne', l.esterna) ? 'e:' + lavIdByName('esterne', l.esterna)
      : l.neutro ? 'n' : l.stampa ? TR_LAV_STAMPA : '',
    pos: { pagina: l.pagina, y0: l.y0, y1: l.y1 }, ripetuti: l.ripetuti || [], dubbi: {}, via: false };
  (l.incerti || []).forEach(d => { r.dubbi[d.campo] = d.motivo || 'Lettura incerta'; });
  if (!r.qnt && (r.codice || r.descrizione)) r.dubbi.qnt ||= 'Quantità non letta';
  const p = ofProdottoLetto(r.codice, r.catalogo);
  if (p) {
    r.codice = ofUpper(p.codice);
    r.catalogo = ofUpper(TCFactory.supplierName(p.fornitore_id)) || r.catalogo;
    r.descrizione = ofUpper(p.descrizione) || r.descrizione;
  }
  // Valori ripetuti: il dubbio sta solo dove il dato è scritto
  if (r.codice && !p && !r.ripetuti.includes('codice')) r.dubbi.codice ||= 'Questo codice non è in anagrafica: controlla che sia scritto così';
  const colori = p ? modSplitList(p.colori) : [];
  // Sotto 500 è solo una somiglianza di lettere (Kelly / Kaki), non lo stesso colore
  const coloreNoto = () => [r.colore, ...r.colore.split(/[\s\/]+/).filter(x => x.length > 3)].some(x => colori.some(c => modVarScore(modVarNorm(x), c, 'colore') >= 500));
  if (r.colore && colori.length && !r.ripetuti.includes('colore') && !coloreNoto()) {
    r.dubbi.colore ||= `Colore non tra quelli di ${r.codice}: ${colori.slice(0, 12).join(', ')}${colori.length > 12 ? '…' : ''}`;
  }
  if (r.lavorazione === TR_LAV_STAMPA && !r.ripetuti.includes('lavorazione')) r.dubbi.lavorazione ||= `St = stampa: scegli quale (${getLavInterne().map(x => x.nome).join(', ')}). Vale per tutte le righe St`;
  return r;
}

// ── Finestra ──

function trDisegna() {
  const el = document.createElement('div');
  el.id = 'tr-finestra';
  el.className = 'tr-velo';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Trascrizione del modulo d\'ordine');
  el.innerHTML = `
    <div class="tr-box">
      <header class="tr-testa">
        <div><h2>Trascrizione del modulo</h2><p id="tr-stato" role="status"></p></div>
        <div class="tr-azioni">
          <button type="button" class="tr-dubbi-btn" id="tr-dubbi-btn" onclick="trProssimoDubbio()" hidden></button>
          <button type="button" class="btn btn-secondary" id="tr-riprova" onclick="trRiprova()" hidden>Riprova</button>
          <button type="button" class="btn btn-secondary" onclick="trChiudi()">Annulla</button>
          <button type="button" class="btn btn-primary" id="tr-usa" onclick="trUsa()" disabled>Usa nel modulo</button>
        </div>
      </header>
      <div class="tr-corpo">
        <section class="tr-foglio" id="tr-foglio" aria-label="Foglio scritto a mano">
          <div class="tr-piano" id="tr-piano"></div>
          <div class="tr-zoom">
            <button type="button" onclick="trZoom(1.3)" aria-label="Ingrandisci">+</button>
            <button type="button" onclick="trZoom(1 / 1.3)" aria-label="Rimpicciolisci">−</button>
            <button type="button" onclick="trIntero()">Intero</button>
          </div>
          <div class="tr-motivo" id="tr-motivo" hidden></div>
        </section>
        <section class="tr-modulo" id="tr-modulo" aria-label="Modulo trascritto">
          <div class="tr-testata" id="tr-testata"></div>
          <div class="tr-avviso" id="tr-avviso" hidden></div>
          <div class="tr-tabella">
            <table><thead><tr>${TR_CAMPI.map(([k, n]) => `<th class="tr-${k}">${n}</th>`).join('')}<th></th></tr></thead><tbody id="tr-righe"></tbody></table>
            <div class="tr-attesa" id="tr-attesa"><span></span><span></span><span></span></div>
          </div>
        </section>
      </div>
    </div>`;
  document.body.appendChild(el);
  const modulo = el.querySelector('#tr-modulo');
  modulo.addEventListener('focusin', (e) => { Tr.prima0 = e.target.value; trVai(e.target); });
  modulo.addEventListener('change', trRipeti);
  modulo.addEventListener('click', (e) => trVai(e.target));
  modulo.addEventListener('input', trScrivi);
  modulo.addEventListener('keydown', trTasti);
  // Scorrendo il modulo il foglio segue la riga che sta al centro
  const segui = () => { cancelAnimationFrame(Tr?.segui); if (Tr) Tr.segui = requestAnimationFrame(() => requestAnimationFrame(trSeguiScorrimento)); };
  modulo.addEventListener('wheel', segui, { passive: true });
  modulo.addEventListener('touchmove', segui, { passive: true });
  trTrascina(el.querySelector('#tr-foglio'));
  document.addEventListener('keydown', trEsc, true);
  window.addEventListener('resize', trRidimensiona);
}

function trDisegnaFoglio() {
  document.getElementById('tr-piano').innerHTML = Tr.pagine.map((p, i) =>
    `<img src="${p.url}" alt="Pagina ${i + 1} del foglio" draggable="false" style="top:${p.y}px;width:${p.w}px;height:${p.h}px;">`).join('')
    + '<div class="tr-riga-luce" hidden></div><div class="tr-luce" hidden></div>';
  trIntero();
}

const trCampoNome = { cliente: 'Cliente', data_ordine: 'Data ordine', deadline: 'Deadline', descrizione: 'Descrizione', note: 'Note', urgente: 'Ordine urgente' };
const trGiaScritto = (id) => !!document.getElementById(id)?.value.trim();

// Ciò che nell'ordine c'è già resta com'è: qui non si mostra nemmeno
function trCampiTestata() {
  const nuovo = !AppState.formEditOrder;
  return [
    !trGiaScritto('of-nome') && 'cliente', (nuovo || !trGiaScritto('of-data')) && 'data_ordine', !trGiaScritto('of-deadline') && 'deadline',
    !trGiaScritto('of-descrizione') && 'descrizione', 'note', 'urgente',
  ].filter(Boolean);
}

function trDisegnaTestata() {
  const t = Tr.testata;
  document.getElementById('tr-testata').innerHTML = trCampiTestata().map(k => {
    const attr = `data-testata="${k}"`;
    const campo = k === 'urgente' ? `<input type="checkbox" ${attr} ${t.urgente ? 'checked' : ''}>`
      : k === 'note' ? `<textarea ${attr} rows="2">${escapeHtml(t.note)}</textarea>`
      : `<input type="${/data|deadline/.test(k) ? 'date' : 'text'}" autocomplete="off" ${attr} value="${escapeHtml(t[k])}">`;
    return `<label class="tr-campo tr-t-${k} ${Tr.dubbiTestata[k] ? 'is-dubbio' : ''}"><span>${trCampoNome[k]}</span>${campo}</label>`;
  }).join('');
}

function trRigaHtml(r) {
  const cella = ([k, nome]) => {
    const attr = `data-riga="${r.n}" data-campo="${k}" aria-label="${nome}, riga ${r.n + 1}"`;
    const op = (v, t) => `<option value="${escapeHtml(v)}" ${r.lavorazione === v ? 'selected' : ''}>${escapeHtml(t)}</option>`;
    const campo = k === 'lavorazione'
      ? `<select ${attr}>${op('', '—')}${r.lavorazione === TR_LAV_STAMPA ? op(TR_LAV_STAMPA, 'STAMPA: QUALE?') : ''}${getLavInterne().map(l => op('i:' + l.id, l.nome)).join('')}${getLavEsterne().map(l => op('e:' + l.id, l.nome)).join('')}${op('n', 'NEUTRO')}</select>`
      : `<input ${attr} autocomplete="off" ${k === 'qnt' || k === 'prezzo' ? 'type="number" min="0" step="any" inputmode="decimal"' : 'type="text"'} value="${escapeHtml(String(r[k]))}">`;
    return `<td class="tr-${k} ${r.dubbi[k] ? 'is-dubbio' : ''}">${campo}</td>`;
  };
  return `<tr data-n="${r.n}">${TR_CAMPI.map(cella).join('')}<td class="tr-via"><button type="button" onclick="trTogli(${r.n})" aria-label="Togli la riga ${r.n + 1}">${Icons.x(13)}</button></td></tr>`;
}

const trRighe = () => Tr.lette.filter(r => !r.via && (r.codice || r.descrizione || r.catalogo || r.qnt));
const trStato = (s) => { const el = document.getElementById('tr-stato'); if (el) el.textContent = s; };

// Elenco dei punti da controllare, dall'alto in basso
function trDubbi() {
  if (!Tr.testata) return [];
  const testa = trCampiTestata().filter(k => Tr.dubbiTestata[k]).map(k => ({ testata: k }));
  return [...testa, ...Tr.lette.filter(r => !r.via).flatMap(r => TR_CAMPI.filter(([k]) => r.dubbi[k]).map(([k]) => ({ riga: r.n, campo: k })))];
}

function trAggiorna() {
  const righe = trRighe(), n = righe.length;
  const somma = righe.reduce((s, r) => s + (Number(r.qnt) || 0) * (Number(r.prezzo) || 0), 0);
  const euro = (v) => v.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const conta = `${n} ${n === 1 ? 'riga' : 'righe'}, ${euro(somma)}`;
  trStato(Tr.errore || (Tr.fine ? (n ? `Finito: ${conta}` : 'Sul foglio non ho trovato righe d\'ordine') : n ? `Trascrivo… ${conta}` : 'Leggo la scrittura…'));
  document.getElementById('tr-stato').classList.toggle('is-errore', !!Tr.errore);
  document.getElementById('tr-attesa').hidden = Tr.fine || !!Tr.errore;
  document.getElementById('tr-riprova').hidden = !Tr.errore;
  document.getElementById('tr-usa').disabled = !Tr.fine;
  const d = trDubbi().length, btn = document.getElementById('tr-dubbi-btn');
  btn.hidden = !d;
  btn.textContent = `${d} da controllare ›`;
  const avvisi = [];
  if (Tr.fine && Tr.totale && Math.abs(somma - Tr.totale) > 1) avvisi.push(`Sul foglio il totale è ${euro(Tr.totale)}, le righe fanno ${euro(somma)}: controlla quantità e prezzi.`);
  if (Tr.dubbi) avvisi.push(Tr.dubbi);
  const av = document.getElementById('tr-avviso');
  av.hidden = !avvisi.length;
  av.textContent = avvisi.join('\n');
}

// ── Modulo: scrivere e spostarsi ──

function trScrivi(e) {
  const el = e.target, { riga, campo, testata } = el.dataset;
  if (el.matches('input[type=text], textarea')) {
    const a = el.selectionStart, su = ofUpper(el.value);
    if (su !== el.value) { el.value = su; el.setSelectionRange(a, a); }
  }
  if (testata) {
    Tr.testata[testata] = el.type === 'checkbox' ? el.checked : el.value;
  } else if (campo) {
    const r = Tr.lette[riga], prima = r[campo];
    r[campo] = campo === 'qnt' || campo === 'prezzo' ? (parseFloat(el.value) || '') : el.value;
    // Scelta la stampa per una riga «St», vale per tutte le altre ancora da scegliere
    if (campo === 'lavorazione' && prima === TR_LAV_STAMPA) {
      const altre = Tr.lette.filter(x => x !== r && x.lavorazione === TR_LAV_STAMPA);
      altre.forEach(x => {
        x.lavorazione = r.lavorazione; delete x.dubbi.lavorazione;
        const cella = trCella({ riga: x.n, campo: 'lavorazione' });
        cella.value = x.lavorazione;
        cella.closest('td').classList.remove('is-dubbio');
      });
      if (altre.length) showToast(`Messa anche sulle altre ${altre.length} righe St`);
    }
  } else return;
  trRisolvi(testata ? { testata } : { riga: +riga, campo });
}

// Corretto un dato, cambia anche nelle righe sotto dove sul foglio vale «come sopra»
function trRipeti(e) {
  const { riga, campo } = e.target.dataset, prima = Tr.prima0;
  if (!campo || prima === e.target.value || ['qnt', 'tg'].includes(campo)) return;
  Tr.prima0 = e.target.value;
  let n = 0;
  for (const x of Tr.lette.slice(+riga + 1)) {
    if (!x.ripetuti.includes(campo)) break;
    if (x.via || String(x[campo]) !== prima) continue;
    x[campo] = Tr.lette[riga][campo];
    delete x.dubbi[campo];
    const cella = trCella({ riga: x.n, campo });
    cella.value = x[campo];
    cella.closest('td').classList.remove('is-dubbio');
    n++;
  }
  if (n) { trAggiorna(); showToast(`Corretto anche ${n === 1 ? 'nella riga' : `nelle ${n} righe`} sotto`); }
}

const trCella = (q) => document.querySelector(q.testata ? `#tr-testata [data-testata="${q.testata}"]` : `#tr-righe [data-riga="${q.riga}"][data-campo="${q.campo}"]`);
const trDubbio = (q) => q.testata ? Tr.dubbiTestata[q.testata] : Tr.lette[q.riga]?.dubbi[q.campo];

function trRisolvi(q) {
  if (q.testata) delete Tr.dubbiTestata[q.testata]; else delete Tr.lette[q.riga].dubbi[q.campo];
  trCella(q)?.closest('td, .tr-campo').classList.remove('is-dubbio');
  trMotivo();
  trAggiorna();
}

function trGiusto() {
  if (!Tr.qui) return;
  trRisolvi(Tr.qui);
  trProssimoDubbio();
}

function trProssimoDubbio() {
  const d = trDubbi();
  if (!d.length) return;
  const posto = (q) => q.testata ? -1 : q.riga * 100 + TR_CAMPI.findIndex(([k]) => k === q.campo);
  const ora = Tr.qui ? posto(Tr.qui) : -2;
  const q = d.find(x => posto(x) > ora) || d[0];
  const el = trCella(q);
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  trVai(el);
}

function trTogli(n) {
  Tr.lette[n].via = true;
  document.querySelector(`#tr-righe tr[data-n="${n}"]`)?.remove();
  if (Tr.qui?.riga === n) { Tr.qui = null; trMotivo(); }
  trAggiorna();
}

// Frecce su e giù e Invio: stessa colonna, riga sopra o sotto
function trTasti(e) {
  const { riga, campo } = e.target.dataset;
  if (!campo || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key) || (campo === 'lavorazione' && e.key !== 'Enter')) return;
  e.preventDefault();
  let tr = e.target.closest('tr');
  tr = e.key === 'ArrowUp' ? tr.previousElementSibling : tr.nextElementSibling;
  const el = tr?.querySelector(`[data-campo="${campo}"]`);
  if (el) { el.focus(); el.select?.(); }
}

function trVai(target) {
  const d = target.closest?.('[data-campo], [data-testata]')?.dataset
    || target.closest?.('td, .tr-campo')?.querySelector('[data-campo], [data-testata]')?.dataset;
  if (!d) return;
  const q = d.testata ? { testata: d.testata } : { riga: +d.riga, campo: d.campo };
  if (Tr.scorsa == null && Tr.qui && Tr.qui.testata === q.testata && Tr.qui.riga === q.riga && Tr.qui.campo === q.campo) return;
  Tr.qui = q;
  Tr.scorsa = null;   // finito di scorrere: si torna sulla casella
  document.querySelectorAll('#tr-righe tr.is-qui').forEach(x => x.classList.remove('is-qui'));
  if (!q.testata) document.querySelector(`#tr-righe tr[data-n="${q.riga}"]`)?.classList.add('is-qui');
  trMotivo();
  trMostra(q);
}

function trSeguiScorrimento() {
  if (!Tr) return;
  const box = document.getElementById('tr-modulo').getBoundingClientRect();
  const testa = document.querySelector('#tr-modulo thead').getBoundingClientRect().bottom;
  const mezzo = (Math.max(box.top, testa) + box.bottom) / 2;
  const tr = [...document.querySelectorAll('#tr-righe tr')].find(x => { const r = x.getBoundingClientRect(); return r.top <= mezzo && r.bottom >= mezzo; });
  if (tr && +tr.dataset.n !== Tr.scorsa) { Tr.scorsa = +tr.dataset.n; trMostra({ riga: Tr.scorsa, campo: null }); }
}

function trMotivo() {
  const el = document.getElementById('tr-motivo');
  const m = Tr.qui && trDubbio(Tr.qui);
  el.hidden = !m;
  el.innerHTML = m ? `<span>${escapeHtml(m)}</span><button type="button" onclick="trGiusto()">È giusto</button>` : '';
}

// ── Foglio: dove sta il dato e inquadratura ──

function trDove(q) {
  const pag = (n) => Tr.pagine[(n || 1) - 1];
  if (q.testata) {
    const b = Tr.posizioni.find(x => x.campo === q.testata), p = b && pag(b.pagina);
    return p ? { cella: { x: b.x0, y: p.y + b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 }, p } : null;
  }
  const fascia = (r) => { const p = pag(r.pos.pagina); return p && r.pos.y1 > r.pos.y0 ? { p, x: 0, y: p.y + r.pos.y0, w: p.w, h: r.pos.y1 - r.pos.y0 } : null; };
  const riga = fascia(Tr.lette[q.riga]);
  if (!riga || !q.campo) return riga && { riga, p: riga.p };
  // Valore «come sopra»: il dato è scritto nella prima riga del gruppo
  let n = q.riga;
  while (n > 0 && Tr.lette[n].ripetuti.includes(q.campo)) n--;
  const f = fascia(Tr.lette[n]) || riga;
  const c = Tr.colonne.find(x => x.campo === q.campo && x.pagina === Tr.lette[n].pos.pagina);
  return { riga, p: f.p, cella: c && c.x1 > c.x0 ? { x: c.x0, y: f.y, w: c.x1 - c.x0, h: f.h } : f };
}

function trMostra(q) {
  const d = trDove(q);
  const luce = document.querySelector('.tr-luce'), rigaLuce = document.querySelector('.tr-riga-luce');
  if (!luce) return;
  const metti = (el, b, m) => {
    el.hidden = !b;
    if (b) Object.assign(el.style, { left: `${b.x - m}px`, top: `${b.y - m}px`, width: `${b.w + m * 2}px`, height: `${b.h + m * 2}px` });
  };
  metti(luce, d?.cella, 8);
  metti(rigaLuce, d?.riga, 3);
  luce.classList.toggle('is-dubbio', !!(q.campo || q.testata) && !!trDubbio(q));
  if (!d) return trIntero();
  // Si inquadra la casella; con un «come sopra» vicino, anche la riga in cui si è
  let y0 = (d.cella || d.riga).y, y1 = y0 + (d.cella || d.riga).h;
  if (d.cella && d.riga && Math.abs(d.riga.y - d.cella.y) < d.p.h * 0.3) { y0 = Math.min(y0, d.riga.y); y1 = Math.max(y1, d.riga.y + d.riga.h); }
  const largo = d.cella ? Math.max(d.cella.w * 1.5, d.p.w * 0.5) : d.p.w * 0.95;
  const cx = d.cella ? d.cella.x + d.cella.w / 2 : d.p.w / 2;
  trInquadra(cx, (y0 + y1) / 2, largo, Math.max((y1 - y0) * 1.5, d.p.h * 0.14));
}

function trInquadra(cx, cy, w, h) {
  const f = document.getElementById('tr-foglio');
  if (!f?.clientWidth) return;
  const s = Math.min(f.clientWidth / w, f.clientHeight / h, 2.5);
  Tr.vista = { s, x: f.clientWidth / 2 - cx * s, y: f.clientHeight / 2 - cy * s };
  trApplica(true);
}
function trApplica(dolce) {
  const f = document.getElementById('tr-foglio'), piano = document.getElementById('tr-piano'), v = Tr.vista;
  const largo = Math.max(...Tr.pagine.map(p => p.w)) * v.s, ult = Tr.pagine[Tr.pagine.length - 1], alto = (ult.y + ult.h) * v.s;
  // Il foglio non esce dalla finestra; se è più stretto sta al centro
  const dentro = (pos, tutto, spazio) => tutto <= spazio ? (spazio - tutto) / 2 : Math.min(0, Math.max(spazio - tutto, pos));
  v.x = dentro(v.x, largo, f.clientWidth);
  v.y = dentro(v.y, alto, f.clientHeight);
  piano.classList.toggle('is-dolce', !!dolce);
  piano.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.s})`;
}
function trIntero() {
  if (!Tr?.pagine.length) return;
  const q = Tr.qui && trDove(Tr.qui), p = q?.p || Tr.pagine[0];
  trInquadra(p.w / 2, p.y + p.h / 2, p.w * 1.02, p.h * 1.02);
}
function trZoom(k, px, py) {
  if (!Tr?.vista) return;
  const f = document.getElementById('tr-foglio'), v = Tr.vista;
  const x = px ?? f.clientWidth / 2, y = py ?? f.clientHeight / 2;
  const s = Math.min(4, Math.max(0.15, v.s * k));
  Tr.vista = { s, x: x - (x - v.x) * s / v.s, y: y - (y - v.y) * s / v.s };
  trApplica(px == null);
}
const trRidimensiona = () => { if (Tr?.pagine.length) Tr.qui ? trMostra(Tr.qui) : trIntero(); };

// Il foglio si sposta anche a mano: trascinando, con la rotella, e con ctrl + rotella si ingrandisce
function trTrascina(f) {
  let da = null;
  f.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || !Tr?.vista) return;
    da = { x: e.clientX - Tr.vista.x, y: e.clientY - Tr.vista.y };
    f.setPointerCapture(e.pointerId);
  });
  f.addEventListener('pointermove', (e) => { if (da && Tr?.vista) { Tr.vista.x = e.clientX - da.x; Tr.vista.y = e.clientY - da.y; trApplica(); } });
  ['pointerup', 'pointercancel'].forEach(n => f.addEventListener(n, () => { da = null; }));
  f.addEventListener('wheel', (e) => {
    if (!Tr?.vista) return;
    e.preventDefault();
    const b = f.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) return trZoom(Math.exp(-e.deltaY / 200), e.clientX - b.left, e.clientY - b.top);
    Tr.vista.x -= e.deltaX; Tr.vista.y -= e.deltaY;
    trApplica();
  }, { passive: false });
}

// ── Chiusura ──

function trEsc(e) {
  if (e.key !== 'Escape' || document.querySelector('#ui-dialog.active')) return;
  e.preventDefault(); e.stopPropagation();
  trChiudi();
}

async function trChiudi() {
  const t = Tr;
  if (t.lette.length && !(await uiConfirm('Chiudere senza usare la trascrizione?', { ok: 'Chiudi' }))) return;
  if (Tr === t) trVia();
}
function trVia() {
  const t = Tr;
  Tr = null;
  t.stop.abort();
  cancelAnimationFrame(t.segui);
  document.getElementById('tr-finestra')?.remove();
  document.removeEventListener('keydown', trEsc, true);
  window.removeEventListener('resize', trRidimensiona);
  try { t.prima?.focus?.(); } catch {}
}

async function trUsa() {
  const t = Tr, righe = trRighe(), d = trDubbi().length;
  if (!t.fine) return;
  if (d && !(await uiConfirm(`${d === 1 ? 'Resta 1 punto' : `Restano ${d} punti`} da controllare. Usare lo stesso la trascrizione?`, { ok: 'Usa lo stesso' }))) return;
  if (!ofModuloVuoto() && !(await uiConfirm('Il modulo dell\'ordine ha già delle righe: quelle trascritte si aggiungono sotto. Continuare?', { ok: 'Aggiungi le righe' }))) return;
  if (Tr !== t || OfLettura.form !== t.form) return;
  const usati = trCampiTestata();
  const testata = Object.fromEntries(Object.entries(t.testata).filter(([k]) => usati.includes(k)));
  const nome = (kind, l, p) => l.startsWith(p) ? lavName(kind, l.slice(2)) : '';
  const n = ofApplyFileOrder({ ...testata, righe: righe.map(r => ({
    catalogo: r.catalogo, codice: r.codice, descrizione: r.descrizione, colore: r.colore, tg: r.tg, qnt: r.qnt, prezzo: r.prezzo,
    interna: nome('interne', r.lavorazione, 'i:'), esterna: nome('esterne', r.lavorazione, 'e:'),
    neutro: r.lavorazione === 'n', stampa: r.lavorazione === TR_LAV_STAMPA,
  })) }, { rivisto: true });
  trVia();
  const msg = document.getElementById('of-photo-msg'), box = document.getElementById('of-photo');
  if (msg) msg.textContent = `Modulo trascritto: ${n} ${n === 1 ? 'riga' : 'righe'}.` + (d ? ` ${d === 1 ? 'Un punto era ancora' : `${d} punti erano ancora`} da controllare.` : '');
  box?.classList.remove('done', 'warn');
  box?.classList.add(d ? 'warn' : 'done');
  document.getElementById('of-modules')?.scrollIntoView({ block: 'start' });
}

const ofModuloVuoto = () => !AppState.formModuleRows.some(r => r.catalogo || r.codice || r.descrizione || r.qnt);
