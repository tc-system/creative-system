/* DTF-FILE in Ordini (deciso da Riccardo il 2026-12-06: niente più sezione Task; dal 2026-12-13
 * niente più pagine Interne ed Esterne nella navbar: la stampa DTF sta tutta qui).
 * Box accanto ad Archivio, con cinque schede:
 *   Coda di stampa:     la lista DTF interno (ex Interne → DTF interno, renderDtfInterno)
 *   Ordini senza file:  ordini della lista DTF interno senza file (con la proposta del Mac mini se c'è)
 *   PDF senza TIF:      PDF in 1. Stampare senza il loro TIF (stato della cartella dal Mac mini)
 *   Nomi fuori regola:  file col nome fuori regola (stato della cartella dal Mac mini)
 *   Conto terzi:        stampe per clienti esterni (ex Interne → DTF Conto terzi, renderDtfTerzi), colore a parte
 *   Report:             metri stampati ogni mese e in totale (tc_dtf_report, sql/dtf-report.sql)
 *   Scorte:             rotoli di supporto, inchiostri e liquido di manutenzione (app_settings dtf_materiali)
 * Niente task: si legge direttamente dagli ordini e da app_settings dtf_cartella_stato, e quando
 * il lavoro è fatto la riga sparisce da sola. */

const DtfFile = {
  parte: 'coda',   // coda | caricare | tif | rinominare | terzi | report | scorte
  report: null,    // righe di tc_dtf_report: [{mese, ordini, negozi, terzi, cartelle, totale}]
  reportAt: 0,

  righe() {
    const info = typeof DtfCartella !== 'undefined' ? DtfCartella.info() : null;
    const ordini = typeof dtfLists === 'function' ? dtfLists().todo : [];
    const caricare = ordini.filter(o => !dtfOrderStats(o).files)
      .sort((a, b) => (TCFactory.getEffectiveDeadline(a)?.date || '9').localeCompare(TCFactory.getEffectiveDeadline(b)?.date || '9'));
    return { coda: ordini.length, caricare, tif: info?.pdf || [], rinominare: info?.nomi || [] };
  },

  // Numero sul tasto DTF-FILE: solo quello che manca ai file (non la coda né il conto terzi)
  totale() { const r = this.righe(); return r.caricare.length + r.tif.length + r.rinominare.length; },

  // Coda e Conto terzi usano le schede DTF di sempre (js/dtf.js), che scrivono nel loro contenitore
  _dtf() { return ['coda', 'terzi'].includes(this.parte); },
  // Schede che non si ricostruiscono a ogni aggiornamento in tempo reale
  _ferma() { return ['coda', 'terzi', 'report', 'scorte'].includes(this.parte); },

  partiHtml() {
    const r = this.righe();
    const nTerzi = typeof DtfState !== 'undefined' && (DtfState.loaded || DtfState._dashClients) ? DtfState.clients.length : '';
    const parti = [
      { id: 'coda',       nome: 'Coda di stampa',    sotto: 'Da stampare',      n: r.coda,              fisso: true },
      { id: 'caricare',   nome: 'Ordini senza file', sotto: 'Caricare',         n: r.caricare.length },
      { id: 'tif',        nome: 'PDF senza TIF',     sotto: 'Creare TIF',       n: r.tif.length },
      { id: 'rinominare', nome: 'Nomi fuori regola', sotto: 'Rinominare',       n: r.rinominare.length },
      { id: 'terzi',      nome: 'Conto terzi',       sotto: 'Clienti esterni',  n: nTerzi,              fisso: true, cls: 'dff-terzi' },
      { id: 'report',     nome: 'Report',            sotto: 'Metri del mese',   n: this.metriMese(),    fisso: true },
      { id: 'scorte',     nome: 'Scorte',            sotto: 'Rotoli e inchiostri', n: '',               fisso: true },
    ];
    if (!parti.some(p => p.id === this.parte)) this.parte = 'coda';
    const box = (p) => {
      const on = p.id === this.parte, vuota = !p.fisso && !p.n;
      return `
      <button type="button" class="lav-box ${p.cls || ''} ${on ? 'active' : ''} ${vuota ? 'is-vuota' : ''}" aria-pressed="${on}"
        ${vuota && !on ? 'disabled' : ''} onclick="DtfFile.scegli('${p.id}')">
        <span class="lav-box-sotto">${p.sotto}</span>
        <span class="lav-box-nome">${p.nome}</span>
        <span class="lav-box-n">${p.n}</span>
      </button>`;
    };
    return `<div class="lav-boxes dff-parti" role="group" aria-label="DTF-FILE">${parti.map(box).join('')}</div>`;
  },

  html() {
    const parte = this.parte;
    const corpo = parte === 'coda' ? '<div class="dtf-box dff-dtf" id="dtf-interno-root"></div>'
      : parte === 'terzi' ? '<div class="dtf-box dff-dtf" id="dtf-terzi-root"><div class="empty-list">Caricamento…</div></div>'
      : parte === 'report' ? this._report()
      : parte === 'scorte' ? this._scorte()
      : this._lista(parte);
    return `${this.partiHtml()}<div id="dff-corpo" data-parte="${parte}">${corpo}</div>`;
  },

  _lista(parte) {
    const r = this.righe();
    const vuoto = { caricare: 'Tutti gli ordini della lista DTF hanno i file.', tif: 'Nessun PDF da trasformare in TIF.', rinominare: 'Tutti i nomi dei file sono a posto.' }[parte];
    const lista = parte === 'caricare' ? r.caricare.map(o => this._ordine(o))
      : parte === 'tif' ? r.tif.map(p => this._tif(p)) : r.rinominare.map(n => this._nomi(n));
    const mac = typeof DtfCartella !== 'undefined' && !DtfCartella.server() && parte !== 'caricare'
      ? '<p class="dff-nota">Il Mac mini non ha letto la cartella negli ultimi 15 minuti: l\'elenco potrebbe non essere aggiornato.</p>' : '';
    return `${mac}${lista.length ? `<div class="dff-lista">${lista.join('')}</div>` : `<div class="empty-list">${vuoto}</div>`}`;
  },

  // Coda e Conto terzi già aperti: si aggiornano da soli (renderDtfInterno / dtfSyncClientOrder),
  // senza ricostruirli, così non si perde quello che si sta scrivendo
  giaAperto() {
    return this._ferma() && document.querySelector(`#orderlist-root #dff-corpo[data-parte="${this.parte}"]`);
  },
  aggiornaAperto() {
    const parti = document.querySelector('#orderlist-root .dff-parti');
    if (parti) parti.outerHTML = this.partiHtml();
    if (this.parte === 'coda') renderDtfInterno();
    else if (this.parte === 'terzi') { if (DtfState.loaded) dtfSyncClientOrder(); }
    else this.ridisegna();
  },
  // Report e Scorte: si riscrive solo il contenuto (non mentre si scrive in un campo)
  ridisegna() {
    const corpo = document.querySelector(`#orderlist-root #dff-corpo[data-parte="${this.parte}"]`);
    if (!corpo || corpo.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    corpo.innerHTML = this.parte === 'report' ? this._report() : this._scorte();
  },

  // Dopo aver scritto l'HTML: riempie Coda e Conto terzi (prima apertura: carica clienti e righe)
  async monta() {
    if (Date.now() - this.reportAt > 5 * 60 * 1000) this.caricaReport();
    if (!this._dtf()) return;
    if (!DtfState.month) DtfState.month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    if (!DtfState.clientId) DtfState.clientId = dtfLs.get(DTF_CLIENT_KEY);
    if (this.parte === 'coda') {
      renderDtfInterno();
      if (typeof DtfCartella !== 'undefined' && !DtfCartella._avviata) DtfCartella.avvia();
    }
    if (!DtfState.loaded && !this._caricando) {
      this._caricando = true;
      try {
        await dtfLoadClients();
        await dtfLoadEntries();
        DtfState.loaded = true;
        DtfState.error = null;
      } catch (e) { DtfState.error = e.message || 'errore'; }
      this._caricando = false;
      const parti = document.querySelector('#orderlist-root .dff-parti');
      if (parti) parti.outerHTML = this.partiHtml();   // numero dei clienti conto terzi
    }
    if (this.parte === 'terzi') { renderDtfTerzi(); dtfScrollToToday(); }
    dtfSubscribe();
  },

  scegli(id) { dtfFlushSaves(); this.parte = id; renderOrderList(); },

  // ── Report: metri stampati per mese (ordini, negozi, conto terzi, cartelle senza ordine) ──
  async caricaReport() {
    this.reportAt = Date.now();
    const { data, error } = await supabaseClient.rpc('tc_dtf_report');
    if (error) { console.error('[dtf report]', error); this.reportErr = error.message; this.reportAt = 0; }
    else { this.report = data || []; this.reportErr = null; }
    const parti = document.querySelector('#orderlist-root .dff-parti');
    if (parti && AppState.view === 'dtffile') parti.outerHTML = this.partiHtml();
    if (this.parte === 'report') this.ridisegna();
  },
  metriMese() {
    if (!this.report) return '';
    const m = this.report.find(r => r.mese === localISODate(new Date()).slice(0, 7));
    return Math.round(Number(m?.totale) || 0);
  },
  _m(n) { return `${(Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`; },
  _report() {
    if (this.reportErr) return `<div class="empty-list">Report non disponibile: ${escapeHtml(this.reportErr)}</div>`;
    if (!this.report) return '<div class="empty-list">Caricamento…</div>';
    if (!this.report.length) return '<div class="empty-list">Nessun metro stampato registrato.</div>';
    const voci = [['ordini', 'Ordini'], ['negozi', 'Negozi'], ['terzi', 'Conto terzi'], ['cartelle', 'Senza ordine']];
    const somma = (rows, k) => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);
    const mese = localISODate(new Date()).slice(0, 7);
    const meseNome = (m) => { const s = new Date(m + '-01T00:00:00').toLocaleDateString('it-IT', { month: 'long' }); return s[0].toUpperCase() + s.slice(1); };
    const anni = [...new Set(this.report.map(r => r.mese.slice(0, 4)))];
    const riga = (nome, r, cls = '') => `
      <div class="dff-rep-riga ${cls}">
        <strong class="dff-rep-mese">${nome}</strong>
        ${voci.map(([k]) => `<span class="dff-rep-val">${r[k] ? this._m(r[k]) : '—'}</span>`).join('')}
        <strong class="dff-rep-tot">${this._m(r.totale)}</strong>
      </div>`;
    const tot = Object.fromEntries([...voci.map(([k]) => [k, somma(this.report, k)]), ['totale', somma(this.report, 'totale')]]);
    const corrente = this.report.find(r => r.mese === mese);
    return `
      <div class="dff-rep-kpi">
        <div class="dtf-kpi"><span>Questo mese</span><strong>${this._m(corrente?.totale)}</strong></div>
        <div class="dtf-kpi"><span>Quest'anno</span><strong>${this._m(somma(this.report.filter(r => r.mese.startsWith(mese.slice(0, 4))), 'totale'))}</strong></div>
        <div class="dtf-kpi dtf-kpi-total"><span>Totale stampato</span><strong>${this._m(tot.totale)}</strong></div>
      </div>
      <div class="dff-rep">
        <div class="dff-rep-riga dff-rep-head"><span>Mese</span>${voci.map(([, n]) => `<span class="dff-rep-val">${n}</span>`).join('')}<span class="dff-rep-tot">Totale</span></div>
        ${anni.map(a => {
          const righe = this.report.filter(r => r.mese.startsWith(a));
          const ta = Object.fromEntries([...voci.map(([k]) => [k, somma(righe, k)]), ['totale', somma(righe, 'totale')]]);
          return `<div class="dff-rep-anno">${riga(a, ta, 'dff-rep-annorow')}${righe.map(r => riga(meseNome(r.mese), r, r.mese === mese ? 'is-corrente' : '')).join('')}</div>`;
        }).join('')}
        ${riga('Totale', tot, 'dff-rep-totale')}
      </div>
      <p class="dff-nota">Ordini: metri dei file DTF nel giorno in cui sono segnati stampati · Conto terzi: calendario del conto terzi · Negozi e cartelle senza ordine: registrati dal 13 dicembre 2026.</p>`;
  },

  // ── Scorte dei materiali DTF ──
  MATERIALI: [
    { id: 'rotoli',       nome: 'Rotoli di supporto',     colore: '#94a3b8' },
    { id: 'bianco',       nome: 'Inchiostro bianco',      colore: '#ffffff' },
    { id: 'ciano',        nome: 'Inchiostro ciano',       colore: '#06b6d4' },
    { id: 'giallo',       nome: 'Inchiostro giallo',      colore: '#facc15' },
    { id: 'magenta',      nome: 'Inchiostro magenta',     colore: '#ec4899' },
    { id: 'nero',         nome: 'Inchiostro nero',        colore: '#111827' },
    { id: 'manutenzione', nome: 'Liquido di manutenzione', colore: '#a3e635' },
  ],
  scorte() { return TCFactory._settings?.dtf_materiali || {}; },
  _scorte() {
    const q = this.scorte();
    return `<div class="dff-scorte">${this.MATERIALI.map(m => {
      const n = Number(q[m.id]) || 0;
      return `
      <div class="dff-scorta" style="--mat:${m.colore}">
        <span class="dff-scorta-dot" aria-hidden="true"></span>
        <strong class="dff-scorta-nome">${m.nome}</strong>
        <div class="dff-scorta-q">
          <button type="button" class="dff-scorta-btn" onclick="DtfFile.cambia('${m.id}', -1)" aria-label="Uno in meno: ${m.nome}" ${n ? '' : 'disabled'}>−</button>
          <input type="number" min="0" step="1" inputmode="numeric" value="${n}" aria-label="Quantità: ${m.nome}"
            onchange="DtfFile.salva('${m.id}', this.value)" onkeydown="if(event.key==='Enter')this.blur()">
          <button type="button" class="dff-scorta-btn" onclick="DtfFile.cambia('${m.id}', 1)" aria-label="Uno in più: ${m.nome}">+</button>
        </div>
      </div>`;
    }).join('')}</div>`;
  },
  cambia(id, d) { this.salva(id, (Number(this.scorte()[id]) || 0) + d); },
  async salva(id, v) {
    const n = Math.max(0, Math.round(Number(String(v).replace(',', '.')) || 0));
    try {
      await TCFactory.setSetting('dtf_materiali', { ...this.scorte(), [id]: n, aggiornato: new Date().toISOString() });
    } catch (e) { console.error('[dtf scorte]', e); showToast('Non salvato: riprova', 'error'); }
    if (document.activeElement?.tagName === 'INPUT') document.activeElement.blur();
    this.ridisegna();
  },

  _riga(titolo, sotto, azioni, onclick = '') {
    return `
      <article class="dff-riga">
        ${onclick ? `<button type="button" class="dff-main" onclick="${onclick}">` : '<div class="dff-main">'}
          <strong>${titolo}</strong>${sotto ? `<span>${sotto}</span>` : ''}
        ${onclick ? '</button>' : '</div>'}
        <div class="dff-azioni">${azioni}</div>
      </article>`;
  },

  _scade(o) {
    const dl = TCFactory.getEffectiveDeadline(o)?.date;
    if (!dl) return '';
    const late = dl < localISODate(new Date());
    return `<em class="${late ? 'dff-late' : ''}">${late ? 'scaduto il' : 'scade il'} ${TCFactory.formatDate(dl, { day: 'numeric', month: 'short' })}</em>`;
  },

  _ordine(o) {
    const prep = typeof DtfPrep !== 'undefined' ? DtfPrep.get(o.id) : null;
    const sotto = [this._scade(o), orderDesc(o) ? escapeHtml(orderDesc(o)) : '',
      prep?.esito === 'proposta' ? `<b>Il Mac mini ha trovato ${prep.files} file: controlla e approva</b>`
        : prep?.esito === 'approvato' ? '<b>Approvato: il Mac mini sta copiando i file</b>' : ''].filter(Boolean).join(' · ');
    const azione = prep?.esito === 'proposta'
      ? `<button type="button" class="btn btn-primary btn-sm" onclick="dtfPrepApri('${o.id}')">Controlla</button>`
      : prep?.esito === 'approvato' ? '<button type="button" class="btn btn-secondary btn-sm" disabled>Copia in corso…</button>'
      : `<button type="button" class="btn btn-primary btn-sm" onclick="dtfOpenOrderFiles('${o.id}')">${Icons.paperclip(14)} Aggiungi file</button>`;
    return this._riga(escapeHtml(o.nome), sotto, azione, `openOrderDetail('${o.id}')`);
  },

  _copia(arch) {
    return arch?.percorso ? `<button type="button" class="btn btn-secondary btn-sm" onclick="dtfNasCopia(${escapeHtml(JSON.stringify(arch.percorso))})" title="Copia il percorso della cartella sul NAS">Copia percorso NAS</button>` : '';
  },
  _nas(arch) {
    return arch?.percorso ? `poi salvali sul NAS in <strong>${escapeHtml(dtfNasTesto(arch))}</strong>${arch.esiste ? '' : ' (cartella da creare)'}` : '';
  },

  _tif(p) {
    const corso = typeof dtfTiffInCorso === 'function' && dtfTiffInCorso(p.nome);
    const sotto = [p.errore && !corso ? `<b class="dff-late">Conversione non riuscita: ${escapeHtml(p.errore)}</b>` : '',
      (p.files || []).map(escapeHtml).join(', '), this._nas(p.archivio)].filter(Boolean).join(' · ');
    const azioni = (corso ? '<button type="button" class="btn btn-secondary btn-sm" disabled>TIF in preparazione…</button>'
      : `<button type="button" class="btn btn-primary btn-sm" onclick="dtfTiffGenera(${escapeHtml(JSON.stringify(p.nome))})">Genera TIF</button>`) + this._copia(p.archivio);
    return this._riga(escapeHtml(p.dir || p.nome), sotto, azioni);
  },

  _nomi(n) {
    const files = (n.files || []).map(f => `<span class="dff-nome"><s>${escapeHtml(f.file)}</s> → <strong>${escapeHtml(f.proposto)}</strong> <small>${escapeHtml((f.motivi || []).join(', '))}</small></span>`).join('');
    const sotto = `regola: <strong>parte-parte-12pz</strong>${n.archivio ? ' · ' + this._nas(n.archivio) : ''}<span class="dff-nomi">${files}</span>`;
    return this._riga(escapeHtml(n.dir || n.nome), sotto, this._copia(n.archivio));
  },
};

// Apre Ordini → DTF-FILE sulla scheda scelta (es. dal Centro di controllo)
function apriDtfFile(parte = 'coda') {
  DtfFile.parte = parte;
  AppState.view = 'dtffile';
  if (Nav.current === 'ordini') renderOrderList(); else Nav.go('ordini');
}

window.DtfFile = DtfFile;
window.apriDtfFile = apriDtfFile;
