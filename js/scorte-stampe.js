/**
 * T&C Factory — Scorte delle stampe dei negozi (sezione Scorte nella navbar, dal 2026-12-06; prima era la coda SCORTE dei Task)
 *
 *  Elenco delle stampe per famiglia di prodotti (es. "Short Uomo") con i colori della stampa.
 *  La spunta sulla famiglia dice di contarla: da lì ogni ordine pagato scala i pezzi da solo
 *  (trigger su shopify_orders, sql/stampe-scorte.sql). Qui si correggono pezzi, soglia, pezzi per file
 *  e il file sul NAS: scesi alla soglia, il Mac mini copia il file in "1. Stampare/1 - Ordini sito".
 */

const ScorteStampe = {
  negozio: null,
  stampe: null,     // righe di stampe_scorte + venduti
  dal: null,        // primo ordine importato (per "venduti")
  cerca: '',
  filtro: 'tutte',  // tutte | contate | nuove
  errore: null,
  caricatoAt: 0,
  inCarico: false,
  contate: null,    // { store_id, quantita, soglia } di tutte le scorte contate con la soglia (numero della coda)
  prev: {},         // id → previsione dei prossimi 7 giorni (tc_stampe_previsione, sql/brand-crescita.sql)
};

// Negozi con le scorte delle stampe (le chip della coda SCORTE)
// Ciucciami: articoli (calzini per taglia, polsini) scalati da tutti i siti e dagli ordini del gestionale/Kamon
// Box in Scorte (2026-12-13): DTF (materiali), Calzini (Ciucciami il Calzino), Stampe (Bienjugado)
const SCORTE_NEGOZI = [{ id: 'ciucciamilcalzino', label: 'Calzini' }, { id: 'bienjugado', label: 'Stampe' }];

// Articoli (non stampe): calzini e polsini di Ciucciami, senza file. Le bandierine sono stampe "su richiesta".
const scorteArticolo = (r) => r.regola === 'calzini' || r.regola === 'polsini';

const SCORTE_FILTRI = { tutte: 'Tutte', contate: 'Da contare', nuove: 'Nuove', stampare: 'Da stampare' };
// Da stampare: la previsione dei prossimi 7 giorni porta i pezzi sotto la soglia
const scorteDaStampare = (r) => r.conteggia && r.regola !== 'bandiere' && (ScorteStampe.prev[r.id]?.da_stampare || 0) > 0;

async function scorteCarica(negozio) {
  ScorteStampe.negozio = negozio;
  ScorteStampe.inCarico = true;
  const [{ data, error }, , prev] = await Promise.all([supabaseClient.rpc('tc_stampe_lista', { p_store: negozio }), scorteContaCarica(),
    supabaseClient.rpc('tc_stampe_previsione', { p_store: negozio })]);
  ScorteStampe.prev = prev?.data?.success ? prev.data.previsione : {};
  ScorteStampe.inCarico = false;
  ScorteStampe.caricatoAt = Date.now();
  if (ScorteStampe.negozio !== negozio) return;
  if (error || !data?.success) {
    ScorteStampe.errore = error?.message || data?.error || 'Elenco non letto';
    ScorteStampe.stampe = [];
  } else {
    ScorteStampe.errore = null;
    ScorteStampe.stampe = data.stampe;
    ScorteStampe.dal = data.dal;
  }
  // Nella sezione Scorte si ridisegna la pagina intera: cambiano anche i numeri dei negozi
  if (typeof Nav !== 'undefined' && Nav.current === 'scorte') renderScortePage(); else scorteRender();
}

// Scorte contate con la soglia, di tutti i negozi (per i numeri della coda e dei negozi)
async function scorteContaCarica() {
  const { data } = await supabaseClient.from('stampe_scorte').select('id, store_id, quantita, soglia').eq('conteggia', true).not('soglia', 'is', null);
  if (data) ScorteStampe.contate = data;
}

// Scorte contate scese alla soglia (il numero sulla coda SCORTE), di un negozio o di tutti; la prima volta carica l'elenco
function scorteSottoSoglia(negozio = null) {
  if (ScorteStampe.stampe === null && !ScorteStampe.inCarico && typeof supabaseClient !== 'undefined') scorteCarica(ScorteStampe.negozio || SCORTE_NEGOZI[0].id);
  // Il negozio aperto conta dall'elenco (appena salvato), gli altri dall'ultimo conteggio
  const aperto = ScorteStampe.stampe ? ScorteStampe.negozio : null;
  return (ScorteStampe.contate || []).filter(r => r.store_id !== aperto && (!negozio || r.store_id === negozio) && r.quantita <= r.soglia).length
    + (aperto && (!negozio || negozio === aperto) ? ScorteStampe.stampe.filter(scorteSotto).length : 0);
}

// Famiglie in ordine alfabetico, con i loro colori
function scorteFamiglie() {
  const m = new Map();
  for (const s of ScorteStampe.stampe || []) {
    if (!m.has(s.famiglia)) m.set(s.famiglia, []);
    m.get(s.famiglia).push(s);
  }
  return [...m].map(([nome, righe]) => ({
    nome, righe,
    conteggia: righe.some(r => r.conteggia),
    nuovo: righe.some(r => r.nuovo),
    articolo: righe.some(scorteArticolo),
    venduti: righe.reduce((t, r) => t + (r.venduti || 0), 0),
    sotto: righe.filter(scorteSotto).length,
  }));
}

const scorteSotto = (r) => r.conteggia && r.soglia != null && r.quantita <= r.soglia;

function renderScorteStampe(negozio) {
  if (ScorteStampe.negozio !== negozio || ScorteStampe.stampe === null) {
    if (ScorteStampe.negozio !== negozio) ScorteStampe.stampe = null;
    if (!ScorteStampe.inCarico || ScorteStampe.negozio !== negozio) scorteCarica(negozio);
    return `<div id="scorte-root"><div class="empty-list">Caricamento…</div></div>`;
  }
  // Riaperta dopo un po': rilegge i pezzi scalati dagli ordini, intanto mostra quelli che ha
  if (!ScorteStampe.inCarico && Date.now() - ScorteStampe.caricatoAt > 60000) scorteCarica(negozio);
  return `<div class="scorte" id="scorte-root">${scorteHtml()}</div>`;
}

// ── Sezione Scorte: un box per negozio in alto (col numero sotto soglia), sotto le sue scorte ──
function renderScortePage() {
  const root = document.getElementById('scorte-page-root');
  if (!root) return;
  // Foglio quantità già aperto: non si ridisegna, si perderebbe il numero che si sta scrivendo
  if (ScorteStampe.vista === 'quantita' && document.getElementById('scorte-quantita')) return;
  if (!SCORTE_NEGOZI.some(x => x.id === ScorteStampe.negozio)) ScorteStampe.negozio = null;
  // Box aperto: 'dtf' (primo, si apre all'inizio) o un negozio; ScorteStampe.negozio resta il negozio caricato
  if (ScorteStampe.vista == null) ScorteStampe.vista = typeof DtfFile !== 'undefined' ? 'dtf' : SCORTE_NEGOZI[0].id;
  // DTF, Sublimazione e Grande formato: materiali con DDT (js/dtf-file.js + js/dtf-acquisti.js)
  const dtfOn = ['dtf', 'sub', 'gf'].includes(ScorteStampe.vista) && typeof DtfFile !== 'undefined';
  if (dtfOn) DtfFile.reparto = ScorteStampe.vista;
  const neg = ScorteStampe.vista;
  if (dtfOn && document.activeElement?.closest?.('#scorte-dtf-root') && ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
  // Il numero sul box sta tra le cifre che si stanno scrivendo: non si ridisegna sotto le mani
  if (document.activeElement?.closest?.('#scorte-root input[type="text"], #scorte-root input[type="number"]')) return;
  // Materiali DTF (supporto, inchiostri, liquido, DDT): js/dtf-file.js + js/dtf-acquisti.js
  if (dtfOn && Date.now() - DtfFile.storicoAt > 5 * 60 * 1000) setTimeout(() => DtfFile.caricaStorico());
  const corpo = dtfOn ? `<div id="scorte-dtf-root">${DtfFile._scorte()}</div>` : neg === 'quantita' ? scorteQuantitaHtml() : renderScorteStampe(neg);
  root.innerHTML = `
    <div class="glass-card list-shell">
      <div class="scorte-testa">
      <div class="lav-boxes scorte-negozi ctrl-schede" role="group" aria-label="Scorte">
        ${[['dtf', 'DTF'], ['sub', 'Sublimazione'], ['gf', 'Grande formato'], ['ciucciamilcalzino', 'Calzini'], ['bienjugado', 'Stampe'], ['quantita', 'Tutti i calzini']].map(([id, nome]) => {
          const rep = ['dtf', 'sub', 'gf'].includes(id);
          if (rep && typeof DtfFile === 'undefined') return '';
          const on = id === neg;
          // Solo il nome (2026-12-13: i numeri sui box non servono)
          return `<button type="button" class="lav-box lav-box-riga ${on ? 'active' : ''}" aria-pressed="${on}" onclick="scorteScegliNegozio('${id}')">
            <span class="lav-box-nome">${nome}</span>
          </button>`;
        }).join('')}
      </div>
      ${typeof DtfAcq !== 'undefined' ? DtfAcq.barra() : ''}
      </div>
      ${corpo}
    </div>`;
}
// Tutti i calzini: lo stesso foglio del link personale (quantita.html, sql/fogli-quantita.sql), che si compila anche senza account
function scorteQuantitaHtml() {
  if (ScorteStampe.codiceQuantita) {
    return `<iframe id="scorte-quantita" class="scorte-quantita" title="Quantità Tutti i calzini" src="/quantita.html#${encodeURIComponent(ScorteStampe.codiceQuantita)}"></iframe>`;
  }
  supabaseClient.rpc('tc_quantita_codice').then(({ data, error }) => {
    if (ScorteStampe.vista !== 'quantita') return;
    if (data) { ScorteStampe.codiceQuantita = data; renderScortePage(); return; }
    if (error) console.error('[scorte quantità]', error);
    const el = document.getElementById('scorte-quantita-attesa');
    if (el) el.textContent = 'Foglio non caricato: ricarica la pagina';
  });
  return '<div class="empty-list" id="scorte-quantita-attesa">Caricamento…</div>';
}
function scorteScegliNegozio(id) {
  if (ScorteStampe.vista === id) return;
  ScorteStampe.vista = id;
  if (['dtf', 'sub', 'gf', 'quantita'].includes(id) || ScorteStampe.negozio === id) { renderScortePage(); return; }
  ScorteStampe.negozio = id;
  ScorteStampe.stampe = null;
  ScorteStampe.cerca = '';
  renderScortePage();
}

function scorteRender() {
  const root = document.getElementById('scorte-root');
  if (!root) return;
  root.classList.add('scorte');
  const fuoco = document.activeElement?.id;
  root.innerHTML = scorteHtml();
  if (fuoco) document.getElementById(fuoco)?.focus();
}

function scorteHtml() {
  if (ScorteStampe.errore) return `<div class="empty-list">${escapeHtml(ScorteStampe.errore)}</div>`;
  const tutte = scorteFamiglie();
  const q = ScorteStampe.cerca.trim().toLowerCase();
  const fam = tutte.filter(f => (!q || f.nome.toLowerCase().includes(q) || f.righe.some(r => r.colore.toLowerCase().includes(q)))
    && (ScorteStampe.filtro !== 'contate' || f.conteggia) && (ScorteStampe.filtro !== 'nuove' || f.nuovo)
    && (ScorteStampe.filtro !== 'stampare' || f.righe.some(scorteDaStampare)));
  const daStampare = tutte.reduce((t, f) => t + f.righe.filter(scorteDaStampare).length, 0);
  const contate = tutte.filter(f => f.conteggia).length;
  const sotto = tutte.reduce((t, f) => t + f.sotto, 0);
  const articoli = tutte.some(f => f.articolo);
  const dal = ScorteStampe.dal ? new Date(ScorteStampe.dal).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
  // Calzini (2026-12-13): solo i box, senza ricerca, filtri, spiegazione e spunte
  if (articoli && tutte.every(f => f.articolo)) return `<div class="scorte-tabella">${scorteArticoliRiga(tutte)}</div>`;
  return `
    <div class="scorte-testa">
      <div class="search-box"><input type="text" id="scorte-cerca" placeholder="Cerca prodotto o colore" value="${escapeHtml(ScorteStampe.cerca)}"
        oninput="ScorteStampe.cerca = this.value; scorteRender()" aria-label="Cerca prodotto o colore"></div>
      <div class="scorte-filtri" role="tablist" aria-label="Filtro">
        ${Object.entries(SCORTE_FILTRI).map(([k, v]) => `<button type="button" role="tab" aria-selected="${ScorteStampe.filtro === k}"
          class="chip-btn ${ScorteStampe.filtro === k ? 'is-on' : ''}" onclick="ScorteStampe.filtro = '${k}'; scorteRender()">${v}</button>`).join('')}
      </div>
    </div>
    <p class="scorte-info">${contate} su ${tutte.length} da contare${sotto ? ` · <b class="scorte-rosso">${sotto} sotto soglia</b>` : ''}${daStampare ? ` · <b>${daStampare} da ${articoli ? 'riordinare' : 'stampare'} per la prossima settimana</b>` : ''}${dal ? ` · venduti dal ${dal}` : ''}.
      ${articoli ? 'Spunta gli articoli da contare: da quel momento li scalano gli ordini pagati di tutti i siti e gli ordini del gestionale (anche da Kamon).'
                 : 'Spunta le stampe da contare: da quel momento ogni ordine pagato scala i pezzi.'}</p>
    <div class="scorte-tabella" role="table" aria-label="Scorte">
      ${articoli ? '' : `<div class="scorte-tr scorte-th" role="row"><span role="columnheader">${articoli ? 'Articolo' : 'Stampa'}</span><span role="columnheader">Pezzi</span>
        <span role="columnheader">Soglia</span><span role="columnheader">${articoli ? 'Pezzi per arrivo' : 'Pezzi per file'}</span>
        <span role="columnheader">${articoli ? '' : 'File sul NAS (dentro DATI)'}</span><span role="columnheader"></span></div>`}
      ${articoli && fam.every(f => f.articolo) ? scorteArticoliRiga(fam) : fam.map(scorteFamigliaHtml).join('') || '<div class="empty-list">Nessuna stampa</div>'}
    </div>`;
}

// Una famiglia: con un colore solo sta su una riga; con più colori/taglie, una riga per ciascuno sotto il nome
function scorteFamigliaHtml(f) {
  const id = 'sf-' + scorteChiave(f.nome);
  const colori = f.righe.filter(r => r.colore).length;
  const singola = f.righe.length === 1 && !f.righe[0].colore;
  const nome = `
      <span role="cell" class="scorte-fam-nome">
        <label class="check-inline scorte-check"><input type="checkbox" id="${id}" ${f.conteggia ? 'checked' : ''}
          onchange="scorteConteggia(${escapeHtml(JSON.stringify(f.nome))}, this.checked)"><span class="scorte-nome">${escapeHtml(f.nome)}</span></label>
        ${f.nuovo ? '<span class="chip chip-muted">nuovo</span>' : ''}
        <span class="scorte-meta">${colori ? `${colori} ${f.articolo ? (colori === 1 ? 'taglia' : 'taglie') : f.righe[0].regola === 'bandiere' ? (colori === 1 ? 'bandiera' : 'bandiere') : (colori === 1 ? 'colore' : 'colori')} · ` : ''}${f.venduti} vendut${f.venduti === 1 ? 'o' : 'i'}</span>
      </span>`;
  // Articoli (calzini, polsini): un box per taglia, come le scorte degli inchiostri (2026-12-13)
  if (f.articolo) return `
    <div class="scorte-fam ${f.conteggia ? 'is-on' : ''}">
      <div class="scorte-tr" role="row">${nome}</div>
      ${f.conteggia ? `<div class="dff-scorte scorte-box" style="--n:${Math.max(f.righe.length, 5)}">${f.righe.map(r => scorteBoxHtml(r, singola ? f.nome : r.colore || '—')).join('')}</div>` : ''}
    </div>`;
  if (singola) return `<div class="scorte-fam ${f.conteggia ? 'is-on' : ''}">${scorteRigaHtml(f.righe[0], nome, f.conteggia)}</div>`;
  return `
    <div class="scorte-fam ${f.conteggia ? 'is-on' : ''}">
      <div class="scorte-tr" role="row">${nome}</div>
      ${f.conteggia ? f.righe.map(r => scorteRigaHtml(r, `<span role="cell" class="scorte-colore">${escapeHtml(r.colore || '—')}${r.capi?.length
        ? ` <span class="scorte-meta">su ${escapeHtml(r.capi.map(c => c.toLowerCase()).join(', '))}</span>` : ''}</span>`, true)).join('') : ''}
    </div>`;
}

// Riga dei pezzi; prima = la cella iniziale (nome della famiglia o colore). Senza spunta niente campi.
function scorteRigaHtml(r, prima, campi) {
  if (!campi) return `<div class="scorte-tr" role="row">${prima}</div>`;
  const campo = (k, tipo, extra = '') => `<input class="form-input scorte-in scorte-in-${k}" id="sr-${r.id}-${k}" type="${tipo}" ${extra}
    value="${r[k] == null ? '' : escapeHtml(String(r[k]))}" ${k === 'file' && r.file ? `title="${escapeHtml(r.file)}"` : ''} aria-label="${k}" onchange="scorteSalva('${r.id}', '${k}', this.value)">`;
  let stato = '';
  if (r.ristampa_at) stato = `<span class="scorte-stato is-giallo" title="Caricato in 1. Stampare/1 - Ordini sito">In Stampare dal ${new Date(r.ristampa_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}</span>`;
  else if (scorteSotto(r)) stato = `<span class="scorte-stato is-rosso">${r.file || scorteArticolo(r) ? 'Sotto soglia' : 'Sotto soglia, manca il file'}</span>`;
  if (r.file && r.file_ok === false) stato += `<span class="scorte-stato is-rosso">File non trovato</span>`;
  const pv = ScorteStampe.prev[r.id];
  if (pv && r.regola !== 'bandiere' && (pv.v28 > 0 || pv.da_stampare > 0)) {
    const tip = `Usati ${pv.v7} negli ultimi 7 giorni e ${pv.v28} negli ultimi 28: circa ${String(pv.ritmo).replace('.', ',')} al giorno.`
      + ` Prossimi 7 giorni: ${pv.prossimi7} pezzi (con il 10% di margine).${pv.giorni != null ? (pv.giorni ? ` I pezzi bastano per circa ${pv.giorni} giorni.` : " I pezzi sono finiti.") : ''}`;
    stato += pv.da_stampare > 0
      ? `<span class="scorte-stato is-giallo" title="${escapeHtml(tip)}">Settimana: servono ${pv.prossimi7} · ${scorteArticolo(r) ? 'riordina' : 'stampa'} ${pv.file ? `${pv.file} ${pv.file === 1 ? 'file' : 'file'} (${pv.file * r.pezzi_file} pz)` : `${pv.da_stampare} pz`}</span>`
      : `<span class="scorte-stato is-verde" title="${escapeHtml(tip)}">Bastano ${pv.giorni != null ? `${pv.giorni} gg` : ''}</span>`;
  }
  return `
    <div class="scorte-tr ${scorteSotto(r) ? 'is-sotto' : ''}" role="row">
      ${prima}
      <span role="cell" data-label="Pezzi">${campo('quantita', 'number', 'inputmode="numeric" step="1"')}</span>
      <span role="cell" data-label="Soglia">${r.regola === 'bandiere' ? '<span class="scorte-richiesta" title="Se un ordine la vuole e non c\'è, il file va subito in 1. Stampare">su richiesta</span>'
        : campo('soglia', 'number', 'inputmode="numeric" step="1" min="0" placeholder="—"')}</span>
      <span role="cell" data-label="${scorteArticolo(r) ? 'Pezzi per arrivo' : 'Pezzi per file'}">${campo('pezzi_file', 'number', 'inputmode="numeric" step="1" min="1" placeholder="—"')}</span>
      ${scorteArticolo(r) ? '<span role="cell" class="scorte-vuota"></span>' : `<span role="cell" data-label="File sul NAS">${campo('file', 'text', 'placeholder="Percorso del file" spellcheck="false"')}</span>`}
      <span role="cell" class="scorte-azioni">${r.pezzi_file ? `<button type="button" class="btn btn-secondary scorte-ristampa"
        title="${scorteArticolo(r) ? 'Merce arrivata' : 'Ristampa arrivata'}: aggiunge ${r.pezzi_file} pezzi" onclick="scorteSalva('${r.id}', 'aggiungi', ${r.pezzi_file})">+${r.pezzi_file}</button>` : ''}${stato}</span>
    </div>`;
}

// Calzini (2026-12-13): tutti gli articoli contati su una riga sola, un box per taglia di tutte le famiglie
function scorteArticoliRiga(fam) {
  if (!fam.length) return '<div class="empty-list">Nessun articolo</div>';
  const box = fam.filter(f => f.conteggia).flatMap(f => {
    const singola = f.righe.length === 1 && !f.righe[0].colore;
    return f.righe.map(r => scorteBoxHtml(r, singola ? f.nome : r.colore || '—'));
  });
  return `${box.length ? `<div class="dff-scorte scorte-box" style="--n:${box.length}">${box.join('')}</div>` : ''}`;
}

// Box di un articolo: pezzi con − e +, soglia, pezzi per arrivo, merce arrivata e previsione della settimana
function scorteBoxHtml(r, nome) {
  const campo = (k, extra = '') => `<input class="form-input scorte-in scorte-in-${k}" id="sr-${r.id}-${k}" type="number" ${extra}
    value="${r[k] == null ? '' : escapeHtml(String(r[k]))}" aria-label="${k}" onchange="scorteSalva('${r.id}', '${k}', this.value)">`;
  const q = Number(r.quantita) || 0;
  const pv = ScorteStampe.prev[r.id];
  let stato = '';
  if (scorteSotto(r)) stato = '<strong class="dff-prev-riordino">Sotto soglia</strong>';
  if (pv && (pv.v28 > 0 || pv.da_stampare > 0)) {
    const tip = `Usati ${pv.v7} negli ultimi 7 giorni e ${pv.v28} negli ultimi 28: circa ${String(pv.ritmo).replace('.', ',')} al giorno.`
      + ` Prossimi 7 giorni: ${pv.prossimi7} pezzi (con il 10% di margine).${pv.giorni != null ? (pv.giorni ? ` I pezzi bastano per circa ${pv.giorni} giorni.` : ' I pezzi sono finiti.') : ''}`;
    stato = `<span title="${escapeHtml(tip)}">Settimana: servono <b>${pv.prossimi7} pz</b></span>${pv.giorni != null ? `<span>Bastano: <b>${pv.giorni} giorni</b></span>` : ''}
      ${pv.da_stampare > 0 ? `<strong class="dff-prev-riordino">Riordina ${pv.da_stampare} pz</strong>` : '<strong class="dff-prev-riordino is-ok">Bastano</strong>'}${scorteSotto(r) ? '<strong class="dff-prev-riordino">Sotto soglia</strong>' : ''}`;
  }
  const rosso = scorteSotto(r) || pv?.da_stampare > 0;
  return `
    <div class="dff-scorta scorte-art" style="--mat:#94a3b8">
      <strong class="dff-scorta-nome">${escapeHtml(nome)}</strong>
      <div class="dff-scorta-q">
        <button type="button" class="dff-scorta-btn" onclick="scorteSalva('${r.id}', 'quantita', ${q - 1})" aria-label="Uno in meno: ${escapeHtml(nome)}">−</button>
        ${campo('quantita', 'inputmode="numeric" step="1"')}
        <button type="button" class="dff-scorta-btn" onclick="scorteSalva('${r.id}', 'quantita', ${q + 1})" aria-label="Uno in più: ${escapeHtml(nome)}">+</button>
      </div>
      <div class="scorte-art-campi">
        <label><span>Soglia</span>${campo('soglia', 'inputmode="numeric" step="1" min="0" placeholder="—"')}</label>
        <label><span>Per arrivo</span>${campo('pezzi_file', 'inputmode="numeric" step="1" min="1" placeholder="—"')}</label>
      </div>
      ${r.pezzi_file ? `<button type="button" class="btn btn-secondary scorte-art-arrivo" title="Merce arrivata: aggiunge ${r.pezzi_file} pezzi" onclick="scorteSalva('${r.id}', 'aggiungi', ${r.pezzi_file})">Arrivati +${r.pezzi_file}</button>` : ''}
      ${stato ? `<div class="dff-prev ${rosso ? 'is-subito' : ''}">${stato}</div>` : ''}
    </div>`;
}

const scorteChiave = (s) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function scorteConteggia(nome, on) {
  const { data, error } = await supabaseClient.rpc('tc_stampe_conteggia', { p_store: ScorteStampe.negozio, p_famiglia: nome, p_on: on });
  if (error || !data?.success) { showToast(`Non salvato: ${error?.message || data?.error}`, 'error'); return scorteRender(); }
  for (const r of ScorteStampe.stampe) if (r.famiglia === nome) { r.conteggia = on; r.nuovo = false; }
  scorteRender();
}

async function scorteSalva(id, campo, valore) {
  const v = typeof valore === 'string' ? valore.trim() : valore;
  if (['quantita', 'soglia', 'pezzi_file', 'aggiungi'].includes(campo) && v !== '' && !/^-?\d+$/.test(String(v))) {
    showToast('Scrivi un numero intero', 'error');
    return scorteRender();
  }
  if (campo === 'quantita' && v === '') return scorteRender();
  const { data, error } = await supabaseClient.rpc('tc_stampe_salva', { p_id: id, p_campi: { [campo]: v } });
  if (error || !data?.success) { showToast(`Non salvato: ${error?.message || data?.error}`, 'error'); return scorteRender(); }
  const i = ScorteStampe.stampe.findIndex(r => r.id === id);
  if (i >= 0) ScorteStampe.stampe[i] = { ...ScorteStampe.stampe[i], ...data.stampa };
  if (campo === 'aggiungi') showToast(`Aggiunti ${v} pezzi`);
  scorteRender();
}
