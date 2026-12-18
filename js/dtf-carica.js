/* Carica DTF (richiesta Riccardo 2026-12-07).
 * Nella lista ordini il tasto DTF è ROSSO quando l'ordine ha la lavorazione DTF ma nessun file DTF:
 * il clic apre questa scheda invece di spuntare il tasto.
 * I file devono chiamarsi cliente-descrizione-<N>pz (la descrizione non per forza quella dell'ordine):
 * quelli fuori regola si segnalano col nome da usare e non si caricano.
 * Caricando: metri contati subito sull'ordine (dtf_items, come la pagina DTF), file nel bucket privato
 * dtf-caricati e una riga in dtf_caricamenti; il Mac mini (dtf_cartella.py, ogni 10 minuti) li scarica in
 * DATI/DTF/1. Stampa/1. Stampare/<cliente-descrizione>. Database: sql/dtf-caricati.sql. */

const DTF_CARICA_EXT = /\.(tiff?|pdf|png|jpe?g)$/i;
// Stessa regola di nome_fuori_regola() in automazioni/dtf-cartella/dtf_cartella.py
const DTF_CARICA_QTA = /(?<!\d)(\d+)\s*(pz|pezzi|pezzo|pcs|copie|copia)(?![a-z])/gi;

const DtfCarica = {
  orderId: null,
  files: [],       // { file, name, motivi: [], proposto, misura }
  caricati: [],    // righe di dtf_caricamenti dell'ordine
  busy: '',

  // Ordine col DTF da fare e senza file: tasto DTF rosso
  serve(o) {
    if (!o || o.deletedAt || o.archived || typeof dtfDone !== 'function') return false;
    if (TCFactory.isBozza?.(o) || !isLavInterna(o)) return false;
    const lav = interneLavId('interno');
    if (!(orderLavInterne(o).includes(lav) || interneRows(o).some(r => r.interna === lav))) return false;
    if (dtfDone(o) || dtfSettings().removed.some(r => r.id === o.id)) return false;
    return !dtfOrderStats(o).files;
  },

  cliente(o) { return String(o?.nome || '').trim(); },

  // Cartella in 1. Stampare: cliente-descrizione (senza descrizione, o se è già nel nome, solo il cliente)
  cartella(o) {
    const pulito = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '');
    const cli = pulito(this.cliente(o)), descr = pulito(orderDesc(o));
    const tk = (s) => dtfCaricaTokens(s).filter(t => t.length >= 3);
    const nomeTk = new Set(tk(cli));
    const giaNelNome = descr && tk(descr).length && tk(descr).every(t => nomeTk.has(t));
    return descr && !giaNelNome ? `${cli}-${descr}` : cli;
  },

  // Motivi per cui il nome non va (vuoto = ok) e nome proposto
  controlla(nome, o) {
    const dot = nome.lastIndexOf('.');
    const radice = dot > 0 ? nome.slice(0, dot) : nome, ext = dot > 0 ? nome.slice(dot).toLowerCase() : '';
    if (!DTF_CARICA_EXT.test(nome)) return { motivi: ['formato non da stampa (servono TIF, PDF, PNG o JPG)'], proposto: '' };
    const motivi = [];
    const parti = radice.split('-');
    if (radice !== radice.trim()) motivi.push('spazi in fondo o all\'inizio');
    if (radice.includes('  ')) motivi.push('spazi doppi');
    if (parti.slice(1, -1).some(p => p !== p.trim()) || (parti.length > 1 && (parti[0] !== parti[0].trimEnd() || parti.at(-1) !== parti.at(-1).trimStart())))
      motivi.push('spazi attorno ai trattini');
    if (parti.slice(1, -1).some(p => !p.trim())) motivi.push('trattini doppi');
    if (radice.includes('_')) motivi.push('trattino basso al posto del trattino');
    if (parti.length === 1 && radice.trim().includes(' ')) motivi.push('parole separate da spazi invece che da trattini');
    const m = [...radice.matchAll(DTF_CARICA_QTA)];
    const nonPz = m.find(x => x[2].toLowerCase() !== 'pz');
    if (nonPz) motivi.push(`«${nonPz[2]}» al posto di pz`);
    const ultima = radice.split(/[-_]/);
    const pzInFondo = ultima.length > 1 && /^[1-9]\d*pz$/i.test(ultima.at(-1).trim());
    if (!pzInFondo) {
      if (!m.length) motivi.push(/-\s*\d+\s*$/.test(radice) ? 'manca «pz» dopo il numero di pezzi' : 'manca il numero di pezzi (-<numero>pz in fondo)');
      else if (!nonPz) motivi.push('i pezzi vanno in fondo, dopo un trattino');
    }

    // Parti pulite e pezzi in fondo (come il Mac mini)
    let pz = m.length ? m.at(-1)[1] : null;
    let resto = m.length ? radice.replace(DTF_CARICA_QTA, '') : radice;
    if (!pz) { const nudo = resto.match(/-\s*(\d+)\s*$/); if (nudo) { pz = nudo[1]; resto = resto.slice(0, nudo.index); } }
    resto = resto.replace(/_/g, '-');
    if (!resto.replace(/^[\s-]+|[\s-]+$/g, '').includes('-')) resto = resto.trim().replace(/\s+/g, '-');
    let pezzi = resto.split('-').map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);

    // cliente-descrizione: la prima parte è il cliente dell'ordine, poi almeno una parte di descrizione
    const cli = this.cliente(o);
    const eCliente = (p) => {
      const a = dtfCaricaCore(p), b = dtfCaricaCore(cli);
      if (a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a))) return true;
      const bt = new Set(dtfCaricaTokens(cli).filter(t => t.length >= 4));
      return dtfCaricaTokens(p).some(t => t.length >= 4 && bt.has(t));
    };
    if (pezzi.length && !eCliente(pezzi[0])) {
      motivi.push(`deve iniziare col cliente (${cli})`);
      pezzi = [cli, ...pezzi];
    }
    if (pezzi.length < 2) {
      motivi.push('manca la descrizione dopo il cliente');
      pezzi.push('<descrizione>');
    }
    if (!motivi.length) return { motivi, proposto: '' };
    return { motivi, proposto: [...pezzi, pz ? `${parseInt(pz, 10)}pz` : '<pezzi>pz'].join('-') + ext };
  },

  async apri(orderId) {
    const o = TCFactory.getOrderById(orderId);
    if (!o) return;
    this.orderId = orderId;
    this.files = [];
    this.caricati = [];
    this.busy = '';
    let modal = document.getElementById('dtf-carica-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'dtf-carica-modal';
      modal.className = 'modal-overlay';
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <div class="modal dtfc-modal" role="dialog" aria-modal="true" aria-labelledby="dtfc-title">
        <div class="modal-header">
          <h2 id="dtfc-title">Carica DTF · ${escapeHtml(o.nome)}</h2>
          <button class="btn-icon" onclick="DtfCarica.chiudi()" aria-label="Chiudi">${Icons.x()}</button>
        </div>
        <div class="modal-body" id="dtfc-body"></div>
      </div>`;
    modal.classList.add('active');
    modal.onclick = (ev) => { if (ev.target === modal && !this.busy) this.chiudi(); };
    this.render();
    try {
      const { data } = await supabaseClient.from('dtf_caricamenti').select('file, cartella, esito, errore, dest, created_at')
        .eq('order_id', orderId).order('created_at', { ascending: false }).limit(50);
      if (this.orderId === orderId) { this.caricati = data || []; this.render(); }
    } catch (e) { console.warn('[dtf caricati]', e); }
  },

  chiudi() {
    if (this.busy) return;
    document.getElementById('dtf-carica-modal')?.classList.remove('active');
    this.orderId = null;
    this.files = [];
  },

  async aggiungi(lista) {
    const o = TCFactory.getOrderById(this.orderId);
    if (!o) return;
    const gia = new Set([...this.files.map(f => f.name), ...(o.dtfItems || []).map(f => f?.name)]);
    const nuovi = [];
    for (const file of lista) {
      if (!file?.name || file.name.startsWith('.')) continue;
      if (gia.has(file.name)) { showToast(`${file.name}: già presente`, 'error'); continue; }
      gia.add(file.name);
      nuovi.push({ file, name: file.name, ...this.controlla(file.name, o), misura: null });
    }
    if (!nuovi.length) return;
    this.files.push(...nuovi);
    this.render();
    // Metri solo dei file col nome giusto (gli altri vanno rinominati e ricaricati)
    for (const f of nuovi.filter(f => !f.motivi.length)) {
      try { f.misura = await DtfMisure.describe(f.file); } catch (e) { f.misura = { name: f.name, metri: null, errore: 'misura non letta' }; }
      this.render();
    }
  },

  togli(i) { if (this.busy) return; this.files.splice(i, 1); this.render(); },

  async carica() {
    const o = TCFactory.getOrderById(this.orderId);
    if (!o || this.busy) return;
    const male = this.files.filter(f => f.motivi.length);
    if (male.length) { showToast('Rinomina i file segnati in rosso, poi trascinali di nuovo', 'error'); return; }
    const pronti = this.files.filter(f => f.misura);
    if (!pronti.length || pronti.length < this.files.length) return;
    const cartella = this.cartella(o), orderId = o.id;
    const fatti = [];
    try {
      for (let i = 0; i < pronti.length; i++) {
        const f = pronti[i];
        this.busy = `Caricamento ${i + 1} di ${pronti.length}: ${f.name}`;
        this.render();
        const sicuro = f.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-150);
        const percorso = `${orderId.replace(/[^A-Za-z0-9_-]+/g, '_')}/${Date.now().toString(36)}-${sicuro}`;
        const { error: errUp } = await supabaseClient.storage.from('dtf-caricati').upload(percorso, f.file, { contentType: f.file.type || 'application/octet-stream' });
        if (errUp) throw new Error(`${f.name}: ${errUp.message}`);
        const { error: errDb } = await supabaseClient.from('dtf_caricamenti').insert({
          order_id: orderId, cartella, file: f.name, percorso, peso: f.file.size, created_by: TCAuth.getNickname(),
        });
        if (errDb) { supabaseClient.storage.from('dtf-caricati').remove([percorso]); throw new Error(`${f.name}: ${errDb.message}`); }
        fatti.push(f);
      }
    } catch (e) {
      console.error('[carica dtf]', e);
      showToast(`Caricamento interrotto: ${e.message}`, 'error');
    }
    // Metri sull'ordine: i file caricati contano subito (il Mac mini poi li ritrova nella cartella per nome)
    if (fatti.length) {
      const cur = TCFactory.getOrderById(orderId);
      const items = [...(cur.dtfItems || []).filter(x => x && x.name), ...fatti.map(f => ({ ...f.misura, name: f.name }))];
      try { await TCFactory.updateOrder(orderId, { dtfItems: items }); }
      catch (e) { console.error('[carica dtf ordine]', e); showToast('File caricati, ma metri non salvati sull\'ordine: riprova', 'error'); }
      const metri = Math.round(fatti.reduce((s, f) => s + (f.misura.metri > 0 ? f.misura.metri : 0), 0) * 100) / 100;
      showToast(`${fatti.length} ${fatti.length === 1 ? 'file caricato' : 'file caricati'} · ${dtfMetri(metri)} m · entro 10 minuti in 1. Stampare/${cartella}`, 'success');
    }
    this.busy = '';
    this.files = this.files.filter(f => !fatti.includes(f));
    if (!this.files.length) { this.chiudi(); } else this.render();
    renderApp();
  },

  render() {
    const body = document.getElementById('dtfc-body');
    const o = TCFactory.getOrderById(this.orderId);
    if (!body || !o) return;
    const male = this.files.filter(f => f.motivi.length).length;
    const daMisurare = this.files.filter(f => !f.motivi.length && !f.misura).length;
    const metri = Math.round(this.files.reduce((s, f) => s + (f.misura?.metri > 0 ? f.misura.metri : 0), 0) * 100) / 100;
    const riga = (f, i) => {
      const ok = !f.motivi.length;
      const info = !ok
        ? `<span class="dtfc-motivi">${f.motivi.map(escapeHtml).join(' · ')}</span>
           ${f.proposto ? `<span class="dtfc-proposto">Rinominalo: <strong>${escapeHtml(f.proposto)}</strong></span>` : ''}`
        : !f.misura ? '<span class="dtfc-misura">misura in corso…</span>'
        : `<span class="dtfc-misura">${f.misura.w_cm && f.misura.h_cm ? `${dtfFmtCm(f.misura.w_cm)} × ${dtfFmtCm(f.misura.h_cm)} cm · ` : ''}${f.misura.pz || 1} pz · ${f.misura.metri > 0 ? `<strong>${dtfMetri(f.misura.metri)} m</strong>` : 'metri da misurare a mano'}</span>`;
      return `<li class="dtfc-file ${ok ? 'ok' : 'male'}">
        <span class="dtfc-stato" aria-hidden="true">${ok ? Icons.checkCircle(14) : Icons.attenzione(14)}</span>
        <div class="dtfc-testo"><span class="dtfc-nome">${escapeHtml(f.name)}</span>${info}</div>
        <button type="button" class="btn-icon" onclick="DtfCarica.togli(${i})" ${this.busy ? 'disabled' : ''} aria-label="Togli ${escapeHtml(f.name)}" title="Togli">${Icons.x(14)}</button>
      </li>`;
    };
    const esito = { attesa: 'in arrivo in 1. Stampare', copiato: 'in 1. Stampare', errore: 'non copiato' };
    body.innerHTML = `
      <p class="dtfc-dove">Vanno in <strong>1. Stampare/${escapeHtml(this.cartella(o))}</strong>. Nome dei file: <strong>cliente-descrizione-<em>N</em>pz</strong>, es. <code>${escapeHtml(this.cliente(o).toLowerCase() || 'cliente')}-fronte bianco-25pz.tif</code></p>
      <label class="dtf-drop ${this.busy ? 'is-busy' : ''}" tabindex="0"
        ondragover="event.preventDefault();this.classList.add('over')" ondragleave="this.classList.remove('over')"
        ondrop="event.preventDefault();this.classList.remove('over');DtfCarica.aggiungi([...event.dataTransfer.files])"
        onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();document.getElementById('dtfc-pick').click()}">
        ${Icons.paperclip(20)}
        <strong>Trascina qui i file DTF, oppure clicca per sceglierli</strong>
        <span>TIF, PDF, PNG o JPG</span>
        <input type="file" id="dtfc-pick" multiple hidden accept=".tif,.tiff,.pdf,.png,.jpg,.jpeg" onchange="DtfCarica.aggiungi([...this.files]);this.value=''">
      </label>
      ${male ? `<div class="dtfc-avviso">${male === 1 ? 'Un file ha' : `${male} file hanno`} il nome fuori regola: rinominali sul computer come indicato e trascinali di nuovo. Finché ci sono, non si carica niente.</div>` : ''}
      ${this.files.length ? `<ul class="dtfc-lista">${this.files.map(riga).join('')}</ul>` : ''}
      ${this.caricati.length ? `<div class="dtfc-gia"><span>Già caricati</span>${this.caricati.map(c => `
        <div class="dtfc-gia-riga ${c.esito}"><span>${escapeHtml(c.file)}</span><em title="${escapeHtml(c.errore || c.dest || '')}">${esito[c.esito] || c.esito}${c.esito === 'errore' && c.errore ? `: ${escapeHtml(c.errore)}` : ''}</em></div>`).join('')}</div>` : ''}
      <div class="dtfc-azioni">
        <span class="dtfc-tot">${this.busy ? escapeHtml(this.busy) : this.files.length ? `${this.files.length} file · ${dtfMetri(metri)} m` : ''}</span>
        <button type="button" class="btn btn-secondary" onclick="DtfCarica.chiudi()" ${this.busy ? 'disabled' : ''}>Annulla</button>
        <button type="button" class="btn btn-primary" onclick="DtfCarica.carica()" ${!this.files.length || male || daMisurare || this.busy ? 'disabled' : ''}>
          Carica in 1. Stampare
        </button>
      </div>`;
  },
};

function dtfCaricaTokens(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).map(t => t === 'cf' ? 'crossfit' : t);
}
function dtfCaricaCore(s) { return dtfCaricaTokens(s).filter(t => t !== 'crossfit').join(''); }

window.DtfCarica = DtfCarica;
