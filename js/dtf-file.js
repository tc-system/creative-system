/* DTF-FILE in Ordini (deciso da Riccardo il 2026-12-06: niente più sezione Task).
 * Box quadrata accanto ad Archivio: cosa manca ai file DTF prima della stampa, in tre parti.
 *   Caricare:    ordini della lista DTF interno senza file (con la proposta del Mac mini se c'è)
 *   Creare TIF:  PDF in 1. Stampare senza il loro TIF (stato della cartella dal Mac mini)
 *   Rinominare:  file col nome fuori regola (stato della cartella dal Mac mini)
 * Niente task: si legge direttamente dagli ordini e da app_settings dtf_cartella_stato, e quando
 * il lavoro è fatto la riga sparisce da sola. */

const DtfFile = {
  parte: null,   // caricare | tif | rinominare (null = la prima con qualcosa)

  righe() {
    const info = typeof DtfCartella !== 'undefined' ? DtfCartella.info() : null;
    const ordini = typeof dtfLists === 'function' ? dtfLists().todo : [];
    const caricare = ordini.filter(o => !dtfOrderStats(o).files)
      .sort((a, b) => (TCFactory.getEffectiveDeadline(a)?.date || '9').localeCompare(TCFactory.getEffectiveDeadline(b)?.date || '9'));
    return { caricare, tif: info?.pdf || [], rinominare: info?.nomi || [] };
  },

  totale() { const r = this.righe(); return r.caricare.length + r.tif.length + r.rinominare.length; },

  html() {
    const r = this.righe();
    const parti = [
      { id: 'caricare',   nome: 'Caricare',   sotto: 'Ordini senza file',  n: r.caricare.length },
      { id: 'tif',        nome: 'Creare TIF', sotto: 'PDF senza TIF',      n: r.tif.length },
      { id: 'rinominare', nome: 'Rinominare', sotto: 'Nomi fuori regola',  n: r.rinominare.length },
    ];
    const att = parti.find(p => p.id === this.parte) || parti.find(p => p.n) || parti[0];
    const box = (p) => `
      <button type="button" class="lav-box ${p.id === att.id ? 'active' : ''} ${p.n ? '' : 'is-vuota'}" aria-pressed="${p.id === att.id}"
        ${!p.n && p.id !== att.id ? 'disabled' : ''} onclick="DtfFile.scegli('${p.id}')">
        <span class="lav-box-sotto">${p.sotto}</span>
        <span class="lav-box-nome">${p.nome}</span>
        <span class="lav-box-n">${p.n}</span>
      </button>`;
    const vuoto = { caricare: 'Tutti gli ordini della lista DTF hanno i file.', tif: 'Nessun PDF da trasformare in TIF.', rinominare: 'Tutti i nomi dei file sono a posto.' }[att.id];
    const lista = att.id === 'caricare' ? r.caricare.map(o => this._ordine(o))
      : att.id === 'tif' ? r.tif.map(p => this._tif(p)) : r.rinominare.map(n => this._nomi(n));
    const mac = typeof DtfCartella !== 'undefined' && !DtfCartella.server() && att.id !== 'caricare'
      ? '<p class="dff-nota">Il Mac mini non ha letto la cartella negli ultimi 15 minuti: l\'elenco potrebbe non essere aggiornato.</p>' : '';
    return `
      <div class="lav-boxes dff-parti" role="group" aria-label="DTF-FILE">${parti.map(box).join('')}</div>
      ${mac}
      ${lista.length ? `<div class="dff-lista">${lista.join('')}</div>` : `<div class="empty-list">${vuoto}</div>`}`;
  },

  scegli(id) { this.parte = id; renderOrderList(); },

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

window.DtfFile = DtfFile;
