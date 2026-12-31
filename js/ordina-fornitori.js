/* Ordina ai fornitori (richiesta Riccardo 2026-12-30, pagina e file dal 2026-12-31): il tasto «Da ordinare» in cima
 * agli Ordini apre la pagina al posto della lista. Si spuntano gli ordini, «Raggruppa prodotti» somma le quantità per
 * codice, colore e taglia e prepara un PDF e un CSV per ogni fornitore, in alto, un fornitore per riga.
 * «Ordinato» mette la spunta ORD. sulle righe del modulo che stanno in quel file.
 * Nella lista ordini il pulsante ORD, prima della C: grigio da ordinare, giallo in parte, verde ordinato. */

// Una riga è ordinata se ha la spunta, o se la merce è già arrivata
const rigaOrdinata = (r) => !!(r.ordinato || r.arrivo);
const rigaVuota = (r) => !(r.codice || r.descrizione || r.colore || r.tg || parseFloat(r.qnt));

// Nomi scritti nei moduli che valgono un altro fornitore (Riccardo 2026-12-31)
const FORNITORE_ALIAS = { TOP: 'TOP TEX', MAG: 'MAGAZZINO' };
const fornitoreKey = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Ordine dei fornitori ovunque: MAGAZZINO per primo (la merce c'è già), poi alfabetico, in fondo «Senza fornitore»
const fornitorePeso = (f) => f.key === 'MAGAZZINO' ? 0 : f.key ? 1 : 2;
const fornitoreCmp = (a, b) => fornitorePeso(a) - fornitorePeso(b) || a.nome.localeCompare(b.nome, 'it', { numeric: true });
// Manifattura (e ogni altra lavorazione esterna) scritta come fornitore: è un lavoro, non merce da ordinare
const rigaLavEsterna = (r) => { const k = fornitoreKey(r.catalogo); return !!k && (k === 'MANIFATTURA' || getLavEsterne().some(l => fornitoreKey(l.nome) === k)); };

// { tot, ordinate, righe: [indici da ordinare o ordinati], mancano: [indici], stato: 'vuoto' | 'da' | 'parte' | 'ordinato', arrivata }
function ordineFornitori(o) {
  const righe = (o?.orderModule?.rows || []).map((r, i) => ({ r, i })).filter(({ r }) => !isPrevRow(r) && !rigaVuota(r) && !rigaLavEsterna(r));
  const p = Pulsanti.byStage('merceCompleta');
  const arrivata = !!p && Pulsanti.stato(o, p).done;   // C fatta: la merce c'è, quindi era stata ordinata
  const mancano = arrivata ? [] : righe.filter(({ r }) => !rigaOrdinata(r)).map(({ i }) => i);
  const stato = arrivata ? 'ordinato' : !righe.length ? 'vuoto' : !mancano.length ? 'ordinato' : mancano.length < righe.length ? 'parte' : 'da';
  return { righe: righe.map(({ i }) => i), tot: righe.length, ordinate: righe.length - mancano.length, mancano, stato, arrivata };
}

// Pulsante ORD della lista ordini e della scheda, prima della C
function ordinatoPill(o) {
  const s = ordineFornitori(o);
  const titolo = s.arrivata ? 'Ordinato: la merce è arrivata' : s.stato === 'vuoto' ? 'Nessun prodotto da ordinare nel modulo'
    : s.stato === 'ordinato' ? 'Ordinato ai fornitori: clic per togliere' : s.stato === 'parte' ? `Ordinato parzialmente, manca ${escapeHtml(OrdinaFornitori._mancanti(o, s).join(', '))}: clic per segnare tutto ordinato` : 'Da ordinare ai fornitori: clic per segnarlo ordinato';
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
  scelti: new Set(),
  ultimo: '',            // ultima casella cliccata: con Maiusc si prende tutto da lì fino alla nuova
  maiusc: false,
  cerca: '',
  fornitori: new Set(),  // fornitori di cui fare i file; vuoto = tutti
  file: [],              // un gruppo per fornitore, coi suoi PDF e CSV: restano com'erano quando sono stati generati
  occupato: '',

  // Ordini in lista (non archiviati, evasi o in bozza) con qualcosa ancora da ordinare
  daOrdinare() { return ordiniAttivi().filter(o => ordineFornitori(o).mancano.length); },

  // ── Pagina (Ordini, al posto della lista): file in alto, poi la scelta degli ordini ──
  html() {
    return `<div class="ofo-pagina" id="ofo-pagina">
      <div id="ofo-file"></div>
      <div class="ofo-barra">
        <label class="ofo-cerca">${Icons.search()}<input type="search" placeholder="Cerca ordine o fornitore…" aria-label="Cerca ordine o fornitore" value="${escapeHtml(this.cerca)}" oninput="OrdinaFornitori.cerca=this.value;OrdinaFornitori._righe()"></label>
        <div class="ofo-azioni" id="ofo-azioni"></div>
      </div>
      <div class="ofo-quali" id="ofo-quali" role="group" aria-label="Fornitori di cui fare i file"></div>
      <div class="ofo-lista" id="ofo-lista"></div>
    </div>`;
  },
  aperta() { return !!document.querySelector('#orderlist-root #ofo-pagina'); },
  // Anche quando un ordine cambia da un'altra persona: la ricerca non perde il cursore
  aggiorna() { if (!this.aperta()) return; this._prepara(); this._file(); this._quali(); this._righe(); },

  // ── Scelta degli ordini ──
  _prepara() {
    // Da ordinare in cima, per scadenza; poi quelli già ordinati; in fondo quelli senza modulo
    const peso = { da: 0, parte: 0, ordinato: 1, vuoto: 2 };
    const scad = (o) => TCFactory.getEffectiveDeadline(o)?.date || '9999';
    this._lista = ordiniAttivi().map(o => ({ o, s: ordineFornitori(o) }))
      .sort((a, b) => peso[a.s.stato] - peso[b.s.stato] || scad(a.o).localeCompare(scad(b.o)));
    const validi = new Set(this._lista.filter(x => x.s.mancano.length).map(x => x.o.id));
    this.scelti.forEach(id => { if (!validi.has(id)) this.scelti.delete(id); });
    // Fornitori con qualcosa da ordinare: { key, nome, pezzi }. Uno senza più niente non resta scelto di nascosto
    const m = new Map();
    this._lista.forEach(({ o, s }) => s.mancano.forEach(i => {
      const r = o.orderModule.rows[i], f = this._fornitore(r);
      m.set(f.key, { ...f, pezzi: (m.get(f.key)?.pezzi || 0) + (parseFloat(r.qnt) || 0) });
    }));
    this._daFare = [...m.values()].sort(fornitoreCmp);
    this.fornitori.forEach(k => { if (!m.has(k)) this.fornitori.delete(k); });
  },
  // ── Fornitori di cui fare i file: nessuno scelto = tutti ──
  _quali() {
    const box = document.getElementById('ofo-quali');
    if (!box) return;
    const tasto = (k, nome, n, on) => `<button type="button" class="ofo-quale" aria-pressed="${on}" data-k="${k}" onclick="OrdinaFornitori.quale(this.dataset.k)">${escapeHtml(nome)}${n === '' ? '' : ` <b>${n}</b>`}</button>`;
    box.innerHTML = this._daFare.length ? tasto('*', 'Tutti i fornitori', '', !this.fornitori.size) + this._daFare.map(f => tasto(f.key, f.nome, f.pezzi || '?', this.fornitori.has(f.key))).join('') : '';
  },
  quale(k) {
    if (k === '*') this.fornitori.clear(); else this.fornitori[this.fornitori.has(k) ? 'delete' : 'add'](k);
    this.ultimo = '';
    this._quali(); this._righe();
    document.querySelector(`#ofo-quali [data-k="${k}"]`)?.focus();
  },
  _vaFatto(r) { return !this.fornitori.size || this.fornitori.has(this._fornitore(r).key); },
  // Un ordine va nei file se gli manca qualcosa dei fornitori scelti
  _utile({ o, s }) { return s.mancano.some(i => this._vaFatto(o.orderModule.rows[i])); },
  _mancanti(o, s) { return [...new Set(s.mancano.map(i => this._fornitore(o.orderModule.rows[i])).sort(fornitoreCmp).map(f => f.nome))]; },
  _visti() {
    const q = this.cerca.trim().toLowerCase();
    return this._lista.filter(x => (!this.fornitori.size || this._utile(x)) && (!q || x.o.nome.toLowerCase().includes(q) || orderDesc(x.o).toLowerCase().includes(q)
      || this._mancanti(x.o, x.s).some(n => n.toLowerCase().includes(q))));
  },
  _righe() {
    const visti = this._visti(), lista = document.getElementById('ofo-lista');
    if (!lista) return;
    lista.innerHTML = visti.map(({ o, s }) => {
      const si = this.scelti.has(o.id), puo = s.mancano.length > 0, tag = o.tags[0];
      const dl = TCFactory.getEffectiveDeadline(o);
      // Verde = già ordinato, rosso = da ordinare; un fornitore ordinato a metà compare in tutti e due
      const forn = new Map(), manca = new Set(s.mancano);
      s.righe.forEach(i => {
        const r = o.orderModule.rows[i], f = this._fornitore(r), da = manca.has(i), k = f.key + (da ? '|da' : '|ok'), q = parseFloat(r.qnt) || 0;
        const v = forn.get(k) || { key: f.key, nome: f.nome, da, n: 0, senza: false };
        v.n += q; if (!q) v.senza = true;
        forn.set(k, v);
      });
      const pezzi = (v) => v.senza ? (v.n ? `${v.n} + ?` : '?') : v.n;
      const chip = [...forn.values()].sort((a, b) => b.da - a.da || fornitoreCmp(a, b)).map(v => `<span class="ofo-chip ${v.da ? 'da' : 'ok'}" title="${v.da ? 'Da ordinare' : 'Già ordinato'}">${v.da ? '' : '✓ '}${escapeHtml(v.nome)} <b>${pezzi(v)}</b></span>`).join('');
      const stato = s.stato === 'ordinato' ? '<span class="ofo-stato fatto">Ordinato</span>'
        : s.stato === 'parte' ? `<span class="ofo-stato parte">Ordinato parzialmente · manca ${escapeHtml(this._mancanti(o, s).join(', '))}</span>`
        : s.stato === 'vuoto' ? '<span class="ofo-stato">Niente da ordinare</span>' : '';
      return `<div class="ofo-riga ${si ? 'scelta' : ''} ${s.stato}" data-id="${o.id}">
          <input type="checkbox" aria-label="Scegli ${escapeHtml(o.nome)}" onpointerdown="OrdinaFornitori.maiusc=event.shiftKey" onkeydown="OrdinaFornitori.maiusc=event.shiftKey" ${si ? 'checked' : ''} ${puo ? '' : 'disabled'} onchange="OrdinaFornitori.scegli('${o.id}',this.checked)">
          ${tag ? `<span class="ofo-tag" style="--tag:${TCFactory.getTagColor(tag)}" title="${escapeHtml(tag)}">${escapeHtml(siglaTipologia(tag))}</span>` : '<span></span>'}
          <span class="ofo-nome"><strong>${escapeHtml(o.nome)}</strong>${orderDesc(o) ? ` <small>${escapeHtml(orderDesc(o))}</small>` : ''}</span>
          <span class="ofo-forn">${stato}${chip}</span>
          <span class="ofo-data">${dl ? TCFactory.formatDate(dl.date, { day: '2-digit', month: '2-digit' }) : ''}</span>
        </div>`;
    }).join('') || '<div class="empty-list">Nessun ordine.</div>';
    this._barra();
  },
  _barra() {
    const box = document.getElementById('ofo-azioni');
    if (!box) return;
    const n = this._lista.filter(x => this.scelti.has(x.o.id) && this._utile(x)).length, puo = this._visti().filter(x => x.s.mancano.length).map(x => x.o.id);
    const tutti = puo.length > 0 && puo.every(id => this.scelti.has(id));
    box.innerHTML = `
      <button type="button" class="btn btn-secondary" ${puo.length ? '' : 'disabled'} onclick="OrdinaFornitori.tutti(${!tutti})">${tutti ? 'Deseleziona tutti' : 'Seleziona tutti'}</button>
      <button type="button" class="btn btn-primary" ${n && !this.occupato ? '' : 'disabled'} onclick="OrdinaFornitori.raggruppa()">Raggruppa prodotti${n ? ` · ${n} ${n === 1 ? 'ordine' : 'ordini'}` : ''}</button>`;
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
    this._barra();
  },
  tutti(si) { this.ultimo = ''; this._visti().filter(x => x.s.mancano.length).forEach(x => this.scelti[si ? 'add' : 'delete'](x.o.id)); this._righe(); },

  // ── Prodotti sommati per fornitore ──
  // «TOP TEX», «TOP-TEX» e «TOPTEX» sono lo stesso fornitore
  _fornitore(r) {
    const scritto = String(r.catalogo || '').trim().toUpperCase(), nome = FORNITORE_ALIAS[fornitoreKey(scritto)] || scritto, key = fornitoreKey(nome);
    if (!key) return { key: '', nome: 'Senza fornitore' };
    const s = TCFactory.getSuppliers().find(x => fornitoreKey(x.nome) === key);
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
        if (!this._vaFatto(r)) return;
        if (!gruppi.has(f.key)) gruppi.set(f.key, { ...f, pezzi: 0, prodotti: new Map(), righe: [] });
        const g = gruppi.get(f.key);
        g.pezzi += q;
        g.righe.push({ id, i, firma: rigaFirma(r), q, prodotto: r.productId, codice: r.codice });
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
    return [...gruppi.values()].sort(fornitoreCmp).map(g => ({ ...g,
      prodotti: [...g.prodotti.values()].sort((a, b) => cmp(a.codice || a.descrizione, b.codice || b.descrizione) || cmp(a.colore, b.colore))
        .map(p => ({ ...p, taglie: [...p.taglie.values()].sort((a, b) => a.rk[0] - b.rk[0] || a.rk[1] - b.rk[1] || cmp(a.rk[2], b.rk[2])) })) }));
  },

  // Costo d'acquisto dall'anagrafica Prodotti (il prezzo del modulo è quello di vendita). Come nella redditività:
  // il prodotto collegato alla riga, altrimenti quello con lo stesso codice se è uno solo
  _costo(f) {
    const n = (v) => String(v || '').trim().toUpperCase(), tutti = TCFactory.getProducts();
    let euro = 0, senza = 0;
    f.righe.forEach(r => {
      let p = r.prodotto && tutti.find(x => String(x.id) === String(r.prodotto));
      if (!p && n(r.codice)) { const pari = tutti.filter(x => n(x.codice) === n(r.codice)); if (pari.length === 1) p = pari[0]; }
      const c = Number(p?.costo) || 0;
      if (c > 0) euro += r.q * c; else senza += r.q;
    });
    return { euro, senza };
  },

  // ── File: un PDF e un CSV per fornitore ──
  raggruppa() {
    if (!window.jspdf?.jsPDF) { showToast('PDF non disponibile: ricarica la pagina e riprova', 'error'); return; }
    const oggi = localISODate(new Date()), ora = new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    let nuovi;
    try {
      nuovi = this._calcola().map(g => {
        const nome = `ordine-${g.nome.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${oggi}`;
        const righe = g.prodotti.flatMap(p => p.taglie.map(t => ({ codice: p.codice, descrizione: p.descrizione, colore: p.colore, taglia: t.nome, q: t.q, manca: t.manca })));
        const csv = this._csv(righe), url = (parti, type) => URL.createObjectURL(new Blob(parti, { type }));
        return { ...g, nome, fornitore: g.nome, ora, ordini: new Set(g.righe.map(r => r.id)).size, manca: righe.some(r => r.manca), ordinato: false,
          pdf: url([this._pdf(g, righe).output('arraybuffer')], 'application/pdf'),
          csv: url(['\ufeff' + csv.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n')], 'text/csv;charset=utf-8'),
        };
      });
    } catch (e) { console.error('[ordina fornitori]', e); showToast('File non generati: riprova', 'error'); return; }
    if (!nuovi.length) return;
    // Il file nuovo prende il posto di quello dello stesso fornitore, se non è già ordinato; gli altri restano
    const rifatti = new Set(nuovi.map(f => f.key)), via = (f) => !f.ordinato && rifatti.has(f.key);
    this.file.filter(via).forEach(f => this._libera(f));
    this.file = [...nuovi, ...this.file.filter(f => !via(f))].sort((a, b) => (a.key !== 'MAGAZZINO') - (b.key !== 'MAGAZZINO') || a.ordinato - b.ordinato || fornitoreCmp(a, b));
    this._file();
    document.querySelector('.ofo-file-testa')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  },
  _libera(f) { [f.pdf, f.csv].forEach(u => URL.revokeObjectURL(u)); },
  // Toglie dall'elenco il file di un fornitore (k) o tutti: gli ordini restano come sono
  cancella(k) {
    if (this.occupato) return;
    const via = k == null ? this.file : this.file.slice(k, k + 1);
    via.forEach(f => this._libera(f));
    this.file = this.file.filter(f => !via.includes(f));
    this._file();
  },
  // Quantità di una riga: se nel modulo manca, si vede
  _q: (r) => r.manca ? (r.q ? `${r.q} + ?` : '?') : String(r.q),
  _csv(righe) {
    return [['Codice', 'Descrizione', 'Colore', 'Taglia', 'Quantità'], ...righe.map(r => [r.codice, r.descrizione, r.colore, r.taglia, this._q(r)])];
  },
  // Niente nomi di clienti o di ordini: il file può andare al fornitore
  _pdf(g, righe) {
    const doc = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const M = 14, INK = [34, 38, 44], MUTED = [111, 118, 134], RED = [185, 28, 28];
    doc.setProperties({ title: `Ordine ${g.nome}` });
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...MUTED);
    doc.text('ORDINE FORNITORE', M, 16);
    doc.setFontSize(20); doc.setTextColor(...INK);
    doc.text(g.nome, M, 25, { maxWidth: 180 });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(...MUTED);
    doc.text(new Date().toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' }), M, 32);
    doc.autoTable({
      startY: 38, margin: { left: M, right: M, bottom: 16 },
      head: [['Codice', 'Descrizione', 'Colore', 'Taglia', 'Q.tà']],
      body: righe.map(r => [r.codice, r.descrizione, r.colore, r.taglia, this._q(r)]),
      foot: [['Totale pezzi', '', '', '', String(g.pezzi)]], showFoot: 'lastPage',
      styles: { font: 'helvetica', fontSize: 9.5, cellPadding: { top: 2, bottom: 2, left: 2, right: 2 }, textColor: INK, lineColor: [226, 229, 238], lineWidth: { bottom: 0.2 } },
      headStyles: { fillColor: INK, textColor: 255, fontStyle: 'bold', fontSize: 8, lineWidth: 0 },
      footStyles: { fillColor: INK, textColor: 255, fontStyle: 'bold', fontSize: 10, lineWidth: 0 },
      alternateRowStyles: { fillColor: [244, 246, 252] },
      columnStyles: { 0: { cellWidth: 32, fontStyle: 'bold' }, 2: { cellWidth: 42 }, 3: { cellWidth: 20, halign: 'center' }, 4: { cellWidth: 20, halign: 'right', fontStyle: 'bold' } },
      didParseCell: (c) => {
        if (c.section !== 'body') c.cell.styles.halign = [, , , 'center', 'right'][c.column.index] || 'left';
        else if (c.column.index === 4 && righe[c.row.index]?.manca) c.cell.styles.textColor = RED;
      },
    });
    const n = doc.internal.getNumberOfPages();
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...MUTED);
    for (let i = 1; n > 1 && i <= n; i++) { doc.setPage(i); doc.text(`${i} di ${n}`, 210 - M, 289, { align: 'right' }); }
    return doc;
  },
  // Una riga del modulo è cambiata dopo aver generato i file: le quantità potrebbero non tornare
  _vecchio(f) { return !f.ordinato && f.righe.some(({ id, i, firma }) => { const o = TCFactory.getOrderById(id), r = o?.orderModule?.rows?.[i]; return !r || o.deletedAt || rigaFirma(r) !== firma; }); },
  // Intanto qualcuno li ha segnati ordinati altrove (pulsante ORD, modulo, merce arrivata): non si ordinano due volte
  _giaOrdinati(f) { return !f.ordinato && f.righe.some(({ id, i }) => { const o = TCFactory.getOrderById(id); return o && !ordineFornitori(o).mancano.includes(i); }); },
  // Un fornitore per riga: nome (apre il sito), ordini, pezzi, costo, PDF, CSV, ordinato
  _file() {
    const box = document.getElementById('ofo-file');
    if (!box) return;
    if (!this.file.length) { box.innerHTML = ''; return; }
    const soldi = TCAuth.canViewEconomics();   // i costi li vede chi li vede in Prodotti
    const righe = this.file.map((f, k) => {
      const nome = escapeHtml(f.fornitore), url = f.sito ? (/^https?:\/\//i.test(f.sito) ? f.sito : 'https://' + f.sito) : '';
      const avviso = this._vecchio(f) ? 'Un ordine è cambiato: raggruppa di nuovo' : !this.occupato && this._giaOrdinati(f) ? 'Alcuni prodotti risultano già ordinati: raggruppa di nuovo' : f.manca ? 'Una riga del modulo è senza quantità' : '';
      const c = soldi ? this._costo(f) : null;
      return `<div class="ofo-forn-riga ${f.ordinato ? 'fatto' : ''}" role="group" aria-label="${nome}">
          <div class="ofo-f-nome">${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener" title="Apri il sito di ${nome}">${nome} <span aria-hidden="true">↗</span></a>` : `<strong>${nome}</strong>`} <small class="ofo-ora">alle ${f.ora}</small>${avviso ? `<small class="ofo-avviso">${avviso}</small>` : ''}</div>
          <div class="ofo-f-num" data-l="Ordini">${f.ordini}</div>
          <div class="ofo-f-num" data-l="Pezzi">${f.pezzi}</div>
          ${c ? `<div class="ofo-f-num ofo-f-tot" data-l="Totale">${c.euro ? euro(c.euro) : '—'}${c.senza ? `<small title="Nell'anagrafica Prodotti manca il costo: non sono nel totale">${c.senza} pz senza costo</small>` : ''}</div>` : ''}
          <div class="ofo-f-file" data-l="PDF">
            <a class="btn btn-secondary btn-sm" href="${f.pdf}" target="_blank" rel="noopener" aria-label="Apri il PDF di ${nome}">${Icons.eye(14)} Apri</a>
            <a class="btn btn-secondary btn-sm" href="${f.pdf}" download="${escapeHtml(f.nome)}.pdf" aria-label="Scarica il PDF di ${nome}">${Icons.download(14)} Scarica</a>
            <button type="button" class="btn btn-secondary btn-sm" onclick="OrdinaFornitori.stampa(${k})" aria-label="Stampa il PDF di ${nome}">${Icons.printer(14)} Stampa</button>
          </div>
          <div class="ofo-f-file" data-l="CSV">
            <a class="btn btn-secondary btn-sm" href="${f.csv}" download="${escapeHtml(f.nome)}.csv" aria-label="Scarica il CSV di ${nome}">${Icons.download(14)} Scarica</a>
          </div>
          <button type="button" class="ofo-f-ord" aria-pressed="${f.ordinato}" ${this.occupato ? 'disabled' : ''} onclick="OrdinaFornitori.segna(${k},${!f.ordinato})"
            title="${f.ordinato ? 'Ordinato: clic per togliere' : 'Clic per segnare ordinati questi prodotti'}">${this.occupato === 'k' + k ? 'Salvo…' : f.ordinato ? '✓ Ordinato' : 'Ordinato'}</button>
          <button type="button" class="btn-icon ofo-f-via" ${this.occupato ? 'disabled' : ''} onclick="OrdinaFornitori.cancella(${k})" title="Cancella i file di ${nome} (gli ordini non cambiano)" aria-label="Cancella i file di ${nome}">${Icons.trash(16)}</button>
        </div>`;
    }).join('');
    box.innerHTML = `<div class="ofo-file-testa"><h2>File per fornitore</h2><button type="button" class="btn btn-ghost btn-sm" ${this.occupato ? 'disabled' : ''} onclick="OrdinaFornitori.cancella()">Cancella tutti</button></div>
      <div class="ofo-forn-elenco ${soldi ? '' : 'senza-costi'}">
        <div class="ofo-forn-riga ofo-forn-testa" aria-hidden="true"><span>Fornitore</span><span class="ofo-f-num">Ordini</span><span class="ofo-f-num">Pezzi</span>${soldi ? '<span class="ofo-f-num">Totale</span>' : ''}<span>PDF</span><span>CSV</span><span></span><span></span></div>
        ${righe}
      </div>`;
  },
  stampa(k) {
    const url = this.file[k]?.pdf;
    if (!url) return;
    document.getElementById('ofo-stampa-frame')?.remove();
    const frame = document.createElement('iframe');
    Object.assign(frame, { id: 'ofo-stampa-frame', className: 'fm-stampa-frame', title: 'File da stampare', src: url });
    frame.onload = () => {
      try { frame.contentWindow.focus(); frame.contentWindow.print(); }
      catch { window.open(url, '_blank', 'noopener'); }   // browser che non stampano dal riquadro: si apre in una scheda
    };
    document.body.appendChild(frame);
  },

  // Segna (o toglie) «ordinato» sulle righe di un file, ordine per ordine
  async segna(k, si) {
    const f = this.file[k];
    if (!f || this.occupato) return;
    this.occupato = 'k' + k;
    this._file(); this._barra();
    const perOrdine = new Map();
    f.righe.forEach(r => perOrdine.set(r.id, [...(perOrdine.get(r.id) || []), r]));
    const errori = [];
    let saltate = 0;
    await Promise.all([...perOrdine].map(async ([id, righe]) => {
      try { saltate += righe.length - await segnaOrdinate(id, righe, si); }
      catch (e) { console.error('[ordina fornitori]', e); errori.push(TCFactory.getOrderById(id)?.nome || id); }
    }));
    this.occupato = '';
    if (!errori.length && !saltate) {
      f.ordinato = si;
      showToast(si ? `${escapeHtml(f.fornitore)}: ordinato` : `${escapeHtml(f.fornitore)}: di nuovo da ordinare`);
    } else {
      showToast(errori.length ? `Non salvato per ${escapeHtml(errori.join(', '))}: riprova` : 'Alcune righe sono cambiate nel frattempo: raggruppa di nuovo', 'error');
    }
    renderApp();
    this.aggiorna();
  },
};
function setOrdiniDaOrdinare() { AppState.view = AppState.view === 'ordina' ? 'active' : 'ordina'; renderOrderList(); renderHeader(); }
