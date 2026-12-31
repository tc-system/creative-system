/* Ordina ai fornitori (richiesta Riccardo 2026-12-30): dal tasto «Da ordinare» in cima agli Ordini si scelgono
 * gli ordini e i loro prodotti si raccolgono per fornitore, con le quantità sommate per codice, colore e taglia,
 * pronti da inserire sul sito del fornitore. «Segna ordinato» mette la spunta ORD. sulle righe del modulo.
 * Nella lista ordini il pulsante ORD, prima della C: grigio da ordinare, giallo in parte, verde ordinato. */

// Una riga è ordinata se ha la spunta, o se la merce è già arrivata
const rigaOrdinata = (r) => !!(r.ordinato || r.arrivo);
const rigaVuota = (r) => !(r.codice || r.descrizione || r.colore || r.tg || parseFloat(r.qnt));

// { tot, ordinate, mancano: [indici], stato: 'vuoto' | 'da' | 'parte' | 'ordinato', arrivata }
function ordineFornitori(o) {
  const righe = (o?.orderModule?.rows || []).map((r, i) => ({ r, i })).filter(({ r }) => !isPrevRow(r) && !rigaVuota(r));
  const p = Pulsanti.byStage('merceCompleta');
  const arrivata = !!p && Pulsanti.stato(o, p).done;   // C fatta: la merce c'è, quindi era stata ordinata
  const mancano = arrivata ? [] : righe.filter(({ r }) => !rigaOrdinata(r)).map(({ i }) => i);
  const stato = arrivata ? 'ordinato' : !righe.length ? 'vuoto' : !mancano.length ? 'ordinato' : mancano.length < righe.length ? 'parte' : 'da';
  return { tot: righe.length, ordinate: righe.length - mancano.length, mancano, stato, arrivata };
}

// Pulsante ORD della lista ordini e della scheda, prima della C
function ordinatoPill(o) {
  const s = ordineFornitori(o);
  const titolo = s.arrivata ? 'Ordinato: la merce è arrivata' : s.stato === 'vuoto' ? 'Nessun prodotto da ordinare nel modulo'
    : s.stato === 'ordinato' ? 'Ordinato ai fornitori: clic per togliere' : s.stato === 'parte' ? `Ordinate ${s.ordinate} righe di ${s.tot}: clic per segnarle tutte` : 'Da ordinare ai fornitori: clic per segnarlo ordinato';
  const cls = { ordinato: 'done', parte: 'mezzo', vuoto: 'locked', da: '' }[s.stato];
  const fermo = s.arrivata || s.stato === 'vuoto';
  return `<div class="stage-cell"><button type="button" class="stage-pill pill-ord ${cls}" ${fermo ? 'aria-disabled="true"' : ''} title="${titolo}" aria-label="${titolo}"
      onclick="event.stopPropagation();${fermo ? '' : `ordinatoClick('${o.id}')`}">ORD</button></div>`;
}
async function ordinatoClick(id) {
  const o = TCFactory.getOrderById(id);
  if (!o) return;
  const s = ordineFornitori(o), rows = o.orderModule?.rows || [];
  const togli = s.stato === 'ordinato';
  if (togli && !(await uiConfirm(`Togliere «ordinato» da ${o.nome}?`, { ok: 'Togli' }))) return;
  const idx = togli ? rows.map((r, i) => i).filter(i => rows[i].ordinato) : s.mancano;
  if (togli && !idx.length) { showToast('La merce è già arrivata: togli prima gli arrivi', 'error'); return; }
  try { await segnaOrdinate(id, idx.map(i => ({ i, firma: rigaFirma(rows[i]) })), !togli); }
  catch (e) { console.error('[ordinato]', e); showToast(e.message || 'Non salvato — riprova', 'error'); return; }
  showToast(togli ? `${o.nome}: tolto «ordinato»` : `${o.nome}: ordinato`);
  renderApp();
  odAggiornaModulo(id);
}

// La riga com'era quando è stata mostrata: se intanto è cambiata non si segna al posto di un'altra
const rigaFirma = (r) => JSON.stringify([r?.catalogo, r?.codice, r?.descrizione, r?.colore, r?.tg, r?.qnt].map(v => String(v ?? '')));
// Mette o toglie la spunta ORD. su più righe di un ordine. Torna quante ne ha segnate.
const segnaOrdinate = (id, righe, si) => inCodaModulo(id, async () => {
  const o = TCFactory.getOrderById(id);
  const rows = [...(o?.orderModule?.rows || [])];
  let n = 0;
  righe.forEach(({ i, firma }) => {
    if (!rows[i] || isPrevRow(rows[i]) || rigaFirma(rows[i]) !== firma) return;
    rows[i] = { ...rows[i], ordinato: si };
    n++;
  });
  if (n) await TCFactory.updateOrder(id, { orderModule: { ...o.orderModule, rows } }, { baseModule: o.orderModule });
  return n;
});

const OrdinaFornitori = {
  passo: 'ordini',       // 'ordini' = scelta, 'gruppi' = prodotti per fornitore
  scelti: new Set(),
  cerca: '',
  ultimo: '',            // ultima casella cliccata: con Maiusc si prende tutto da lì fino alla nuova
  maiusc: false,
  fatti: new Map(),      // fornitore → gruppo segnato ordinato adesso (resta a schermo, si può annullare)
  occupato: '',

  // Ordini in lista (non archiviati, evasi o in bozza) con qualcosa ancora da ordinare
  daOrdinare() { return ordiniAttivi().filter(o => ordineFornitori(o).mancano.length); },

  apri() {
    this.passo = 'ordini'; this.scelti = new Set(); this.ultimo = ''; this.cerca = ''; this.fatti = new Map(); this.occupato = '';
    let m = document.getElementById('ordina-forn-modal');
    if (!m) { m = document.createElement('div'); m.id = 'ordina-forn-modal'; m.className = 'modal-overlay'; document.body.appendChild(m); }
    m.innerHTML = `<div class="modal ofo-modal" role="dialog" aria-modal="true" aria-labelledby="ofo-titolo">
        <div class="modal-header"><h2 id="ofo-titolo"></h2><button type="button" class="btn-icon" onclick="OrdinaFornitori.chiudi()" aria-label="Chiudi">${Icons.x()}</button></div>
        <div class="modal-body" id="ofo-corpo"></div>
        <div class="modal-footer ofo-fondo" id="ofo-fondo"></div>
      </div>`;
    m.classList.add('active');
    m.onclick = (e) => { if (e.target === m) this.chiudi(); };
    document.removeEventListener('keydown', this._esc);
    document.addEventListener('keydown', this._esc);
    this.render();
  },
  chiudi() { document.removeEventListener('keydown', this._esc); closeModal('ordina-forn-modal'); },
  _esc(e) { if (e.key === 'Escape' && !document.querySelector('.ui-dialog-overlay.active')) OrdinaFornitori.chiudi(); },
  aperto() { return !!document.getElementById('ordina-forn-modal')?.classList.contains('active'); },
  // Un ordine è cambiato (anche da un'altra persona): si ridisegna restando dove si era
  aggiorna() { if (this.aperto() && !this.occupato) this.render(); },

  render() {
    const corpo = document.getElementById('ofo-corpo');
    if (!corpo) return;
    const su = corpo.scrollTop;
    document.getElementById('ofo-titolo').textContent = this.passo === 'ordini' ? 'Ordini da ordinare' : 'Prodotti per fornitore';
    if (this.passo === 'ordini') this._ordini(corpo); else this._gruppi(corpo);
    corpo.scrollTop = su;
  },

  // ── 1. Scelta degli ordini ──
  _ordini(corpo) {
    // Da ordinare in cima, per scadenza; poi quelli già ordinati; in fondo quelli senza modulo
    const peso = { da: 0, parte: 0, ordinato: 1, vuoto: 2 };
    const scad = (o) => TCFactory.getEffectiveDeadline(o)?.date || '9999';
    this._lista = ordiniAttivi().map(o => ({ o, s: ordineFornitori(o) }))
      .sort((a, b) => peso[a.s.stato] - peso[b.s.stato] || scad(a.o).localeCompare(scad(b.o)));
    const validi = new Set(this._lista.filter(x => x.s.mancano.length).map(x => x.o.id));
    this.scelti.forEach(id => { if (!validi.has(id)) this.scelti.delete(id); });
    if (!document.getElementById('ofo-lista')) corpo.innerHTML = `
      <label class="ofo-cerca">${Icons.search()}<input type="search" placeholder="Cerca ordine o fornitore…" aria-label="Cerca ordine o fornitore" value="${escapeHtml(this.cerca)}" oninput="OrdinaFornitori.cerca=this.value;OrdinaFornitori._righe()"></label>
      <div class="ofo-lista" id="ofo-lista"></div>`;
    this._righe();
  },
  _visti() {
    const q = this.cerca.trim().toLowerCase();
    return this._lista.filter(({ o, s }) => !q || o.nome.toLowerCase().includes(q) || orderDesc(o).toLowerCase().includes(q)
      || s.mancano.some(i => String(o.orderModule.rows[i].catalogo || '').toLowerCase().includes(q)));
  },
  _righe() {
    const visti = this._visti();
    document.getElementById('ofo-lista').innerHTML = visti.map(({ o, s }) => {
      const si = this.scelti.has(o.id), puo = s.mancano.length > 0, tag = o.tags[0];
      const dl = TCFactory.getEffectiveDeadline(o);
      const forn = new Map();
      s.mancano.forEach(i => { const r = o.orderModule.rows[i], f = this._fornitore(r); forn.set(f.key, { nome: f.nome, n: (forn.get(f.key)?.n || 0) + (parseFloat(r.qnt) || 0) }); });
      const stato = s.stato === 'ordinato' ? '<span class="ofo-stato fatto">✓ Ordinato</span>'
        : s.stato === 'parte' ? `<span class="ofo-stato parte">Ordinato in parte · ${s.ordinate} di ${s.tot}</span>`
        : s.stato === 'vuoto' ? '<span class="ofo-stato">Senza prodotti nel modulo</span>' : '';
      return `<div class="ofo-riga ${si ? 'scelta' : ''} ${s.stato}" data-id="${o.id}">
          <input type="checkbox" aria-label="Scegli ${escapeHtml(o.nome)}" onpointerdown="OrdinaFornitori.maiusc=event.shiftKey" onkeydown="OrdinaFornitori.maiusc=event.shiftKey" ${si ? 'checked' : ''} ${puo ? '' : 'disabled'} onchange="OrdinaFornitori.scegli('${o.id}',this.checked)">
          ${tag ? `<span class="ofo-tag" style="--tag:${TCFactory.getTagColor(tag)}" title="${escapeHtml(tag)}">${escapeHtml(siglaTipologia(tag))}</span>` : '<span></span>'}
          <span class="ofo-nome"><strong>${escapeHtml(o.nome)}</strong>${orderDesc(o) ? ` <small>${escapeHtml(orderDesc(o))}</small>` : ''}</span>
          <span class="ofo-forn">${[...forn.values()].map(f => `<span>${escapeHtml(f.nome)} <b>${f.n || '?'}</b></span>`).join('')}${stato}</span>
          <span class="ofo-data">${dl ? TCFactory.formatDate(dl.date, { day: '2-digit', month: '2-digit' }) : ''}</span>
        </div>`;
    }).join('') || '<div class="empty-list">Nessun ordine.</div>';
    this._fondoOrdini();
  },
  _fondoOrdini() {
    const n = this.scelti.size, puo = this._visti().filter(x => x.s.mancano.length).map(x => x.o.id);
    const tutti = puo.length > 0 && puo.every(id => this.scelti.has(id));
    document.getElementById('ofo-fondo').innerHTML = `
      <button type="button" class="btn btn-ghost" ${puo.length ? '' : 'disabled'} onclick="OrdinaFornitori.tutti(${!tutti})">${tutti ? 'Deseleziona tutti' : 'Seleziona tutti'}</button>
      <button type="button" class="btn btn-primary" ${n ? '' : 'disabled'} onclick="OrdinaFornitori.raggruppa()">Raggruppa i prodotti${n ? ` · ${n} ${n === 1 ? 'ordine' : 'ordini'}` : ''}</button>`;
  },
  // Si sceglie solo dalla casella, non dalla riga. Con Maiusc premuto: tutti gli ordini a schermo tra l'ultimo cliccato e questo (2026-12-31)
  scegli(id, si) {
    const visti = this._visti(), da = visti.findIndex(x => x.o.id === this.ultimo), a = visti.findIndex(x => x.o.id === id);
    const tratto = this.maiusc && da >= 0 && a >= 0 ? visti.slice(Math.min(da, a), Math.max(da, a) + 1).filter(x => x.s.mancano.length).map(x => x.o.id) : [id];
    this.ultimo = id; this.maiusc = false;
    tratto.forEach(x => this.scelti[si ? 'add' : 'delete'](x));
    // Solo le righe toccate: la lista non si ridisegna e la casella tiene il focus
    const tocca = new Set(tratto);
    document.querySelectorAll('#ofo-lista .ofo-riga').forEach(r => {
      if (!tocca.has(r.dataset.id)) return;
      r.classList.toggle('scelta', si);
      r.querySelector('input').checked = si;
    });
    this._fondoOrdini();
  },
  tutti(si) { this.ultimo = ''; this._visti().filter(x => x.s.mancano.length).forEach(x => this.scelti[si ? 'add' : 'delete'](x.o.id)); this._righe(); },
  raggruppa() { this.passo = 'gruppi'; this.fatti = new Map(); this.render(); document.getElementById('ofo-corpo').scrollTop = 0; },
  indietro() { this.passo = 'ordini'; this.scelti = new Set(); this.ultimo = ''; document.getElementById('ofo-corpo').innerHTML = ''; this.render(); },

  // ── 2. Prodotti per fornitore ──
  // «TOP TEX», «TOP-TEX» e «TOPTEX» sono lo stesso fornitore
  _fornitore(r) {
    const nome = String(r.catalogo || '').trim().toUpperCase(), key = nome.replace(/[^A-Z0-9]/g, '');
    if (!key) return { key: '', nome: 'Senza fornitore' };
    const s = TCFactory.getSuppliers().find(x => String(x.nome).toUpperCase().replace(/[^A-Z0-9]/g, '') === key);
    return { key, nome: s?.nome || nome, sito: s?.sito || '' };
  },
  _calcola() {
    const n = (v) => String(v || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const gruppi = new Map();
    this.scelti.forEach(id => {
      const o = TCFactory.getOrderById(id);
      if (!o || o.deletedAt) return;
      ordineFornitori(o).mancano.forEach(i => {
        const r = o.orderModule.rows[i], f = this._fornitore(r), q = parseFloat(r.qnt) || 0;
        if (!gruppi.has(f.key)) gruppi.set(f.key, { ...f, pezzi: 0, prodotti: new Map(), righe: [] });
        const g = gruppi.get(f.key);
        g.pezzi += q;
        g.righe.push({ id, i, firma: rigaFirma(r) });
        const k = JSON.stringify([n(r.codice) || n(r.descrizione), n(r.colore)]);
        if (!g.prodotti.has(k)) g.prodotti.set(k, { codice: n(r.codice), descrizione: String(r.descrizione || '').trim(), colore: n(r.colore), pezzi: 0, taglie: new Map(), ordini: new Set() });
        const p = g.prodotti.get(k), rk = modTgRank(r.tg), tk = rk.join('|');
        p.pezzi += q; p.ordini.add(o.nome);
        const t = p.taglie.get(tk) || { rk, nome: n(r.tg), q: 0, manca: false };
        t.q += q; if (!q) t.manca = true;
        p.taglie.set(tk, t);
      });
    });
    const cmp = (a, b) => a.localeCompare(b, 'it', { numeric: true });
    return [...gruppi.values()].sort((a, b) => !a.key - !b.key || cmp(a.nome, b.nome)).map(g => ({ ...g,
      prodotti: [...g.prodotti.values()].sort((a, b) => cmp(a.codice || a.descrizione, b.codice || b.descrizione) || cmp(a.colore, b.colore))
        .map(p => ({ ...p, taglie: [...p.taglie.values()].sort((a, b) => a.rk[0] - b.rk[0] || a.rk[1] - b.rk[1] || cmp(a.rk[2], b.rk[2])) })) }));
  },
  _gruppoHtml(g, fatto) {
    const url = g.sito ? (/^https?:\/\//i.test(g.sito) ? g.sito : 'https://' + g.sito) : '';
    const fermo = this.occupato ? 'disabled' : '';
    return `<section class="ofo-gruppo ${fatto ? 'fatto' : ''}">
        <header><h3>${escapeHtml(g.nome)}</h3><span class="ofo-pezzi">${g.pezzi} pz</span>
          ${url ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(url)}" target="_blank" rel="noopener">Apri il sito ↗</a>` : ''}
          ${fatto ? `<span class="ofo-stato fatto">✓ Ordinato</span><button type="button" class="btn btn-ghost btn-sm" ${fermo} onclick="OrdinaFornitori.segna('${g.key}',false)">Annulla</button>`
            : `<button type="button" class="btn btn-primary btn-sm" ${fermo} onclick="OrdinaFornitori.segna('${g.key}',true)">${this.occupato === 'k' + g.key ? 'Salvo…' : 'Segna ordinato'}</button>`}
        </header>
        ${g.prodotti.map(p => `<div class="ofo-prod" title="${escapeHtml([...p.ordini].join(' · '))}">
          <span class="ofo-cod">${p.codice ? `<button type="button" title="Copia il codice" data-cod="${escapeHtml(p.codice)}" onclick="OrdinaFornitori.copia(this.dataset.cod)">${escapeHtml(p.codice)} ${Icons.copy(12)}</button>` : ''}</span>
          <span class="ofo-desc">${escapeHtml(p.descrizione)}</span>
          <strong class="ofo-col">${escapeHtml(p.colore)}</strong>
          <span class="ofo-tg">${p.taglie.map(t => `<span class="${t.manca ? 'manca' : ''}" ${t.manca ? 'title="Una riga è senza quantità"' : ''}>${t.nome ? escapeHtml(t.nome) : 'Senza taglia'} <b>${t.manca ? (t.q ? `${t.q} + ?` : '?') : t.q}</b></span>`).join('')}</span>
          <span class="ofo-tot">${p.pezzi}</span>
        </div>`).join('')}
      </section>`;
  },
  _gruppi(corpo) {
    this._dati = this._calcola();
    corpo.innerHTML = this._dati.map(g => this._gruppoHtml(g, false)).join('') + [...this.fatti.values()].map(g => this._gruppoHtml(g, true)).join('')
      || '<div class="empty-list">Niente da ordinare.</div>';
    document.getElementById('ofo-fondo').innerHTML = `
      <button type="button" class="btn btn-ghost" ${this.occupato ? 'disabled' : ''} onclick="OrdinaFornitori.indietro()">← Ordini</button>
      <button type="button" class="btn btn-secondary" onclick="OrdinaFornitori.chiudi()">Chiudi</button>`;
  },
  async copia(testo) {
    try { await navigator.clipboard.writeText(testo); showToast(`${testo} copiato`); }
    catch { showToast('Copia non riuscita', 'error'); }
  },
  // Segna (o toglie) «ordinato» sulle righe mostrate di un fornitore, ordine per ordine
  async segna(key, si) {
    const g = si ? this._dati.find(x => x.key === key) : this.fatti.get(key);
    if (!g || this.occupato) return;
    this.occupato = 'k' + key;
    this.render();
    const perOrdine = new Map();
    g.righe.forEach(r => perOrdine.set(r.id, [...(perOrdine.get(r.id) || []), r]));
    const fatte = [], errori = [];
    let saltate = 0;
    await Promise.all([...perOrdine].map(async ([id, righe]) => {
      try { const n = await segnaOrdinate(id, righe, si); if (n) fatte.push(...righe); saltate += righe.length - n; }
      catch (e) { console.error('[ordina fornitori]', e); errori.push(TCFactory.getOrderById(id)?.nome || id); }
    }));
    this.occupato = '';
    if (!errori.length && !saltate) {
      if (si) {
        // Stesso fornitore segnato due volte (righe aggiunte dopo): restano a schermo e si annullano insieme
        const gia = this.fatti.get(key);
        this.fatti.set(key, gia ? { ...g, pezzi: gia.pezzi + g.pezzi, prodotti: [...gia.prodotti, ...g.prodotti], righe: [...gia.righe, ...g.righe] } : g);
      } else this.fatti.delete(key);
      showToast(si ? `${g.nome}: ordinato` : `${g.nome}: di nuovo da ordinare`);
    } else {
      showToast(errori.length ? `Non salvato per ${errori.join(', ')}: riprova` : 'Alcune righe sono cambiate nel frattempo: ricontrolla l\'elenco', 'error');
    }
    renderApp();
    this.render();
  },
};
