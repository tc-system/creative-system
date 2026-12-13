/* DTF-FILE in Ordini (deciso da Riccardo il 2026-12-06: niente più sezione Task; dal 2026-12-13
 * niente più pagine Interne ed Esterne nella navbar: la stampa DTF sta tutta qui).
 * Box accanto ad Archivio, con cinque schede:
 *   Coda di stampa:     la lista DTF interno (ex Interne → DTF interno, renderDtfInterno)
 *   Ordini senza file:  ordini della lista DTF interno senza file (con la proposta del Mac mini se c'è)
 *   PDF senza TIF:      PDF in 1. Stampare senza il loro TIF (stato della cartella dal Mac mini)
 *   Nomi fuori regola:  file col nome fuori regola (stato della cartella dal Mac mini)
 *   Conto terzi:        stampe per clienti esterni (ex Interne → DTF Conto terzi, renderDtfTerzi), colore a parte
 * Niente task: si legge direttamente dagli ordini e da app_settings dtf_cartella_stato, e quando
 * il lavoro è fatto la riga sparisce da sola. */

const DtfFile = {
  parte: 'coda',   // coda | caricare | tif | rinominare | terzi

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

  partiHtml() {
    const r = this.righe();
    const nTerzi = typeof DtfState !== 'undefined' && (DtfState.loaded || DtfState._dashClients) ? DtfState.clients.length : '';
    const parti = [
      { id: 'coda',       nome: 'Coda di stampa',    sotto: 'Da stampare',      n: r.coda,              fisso: true },
      { id: 'caricare',   nome: 'Ordini senza file', sotto: 'Caricare',         n: r.caricare.length },
      { id: 'tif',        nome: 'PDF senza TIF',     sotto: 'Creare TIF',       n: r.tif.length },
      { id: 'rinominare', nome: 'Nomi fuori regola', sotto: 'Rinominare',       n: r.rinominare.length },
      { id: 'terzi',      nome: 'Conto terzi',       sotto: 'Clienti esterni',  n: nTerzi,              fisso: true, cls: 'dff-terzi' },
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
    return this._dtf() && document.querySelector(`#orderlist-root #dff-corpo[data-parte="${this.parte}"]`);
  },
  aggiornaAperto() {
    const parti = document.querySelector('#orderlist-root .dff-parti');
    if (parti) parti.outerHTML = this.partiHtml();
    if (this.parte === 'coda') renderDtfInterno();
    else if (DtfState.loaded) dtfSyncClientOrder();
  },

  // Dopo aver scritto l'HTML: riempie Coda e Conto terzi (prima apertura: carica clienti e righe)
  async monta() {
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
