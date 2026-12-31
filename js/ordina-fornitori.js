/* Ordina ai fornitori (richiesta Riccardo 2026-12-30, pagina e file dal 2026-12-31): il tasto «Da ordinare» in cima
 * agli Ordini apre la pagina al posto della lista. Si spuntano gli ordini, «Raggruppa prodotti» somma le quantità per
 * codice, colore e taglia e prepara un PDF e un CSV per ogni fornitore, in alto: apri, salva, stampa.
 * «Segna ordinato» mette la spunta ORD. sulle righe del modulo che stanno in quel file.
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
  scelti: new Set(),
  ultimo: '',            // ultima casella cliccata: con Maiusc si prende tutto da lì fino alla nuova
  maiusc: false,
  cerca: '',
  file: [],              // un gruppo per fornitore, coi suoi PDF e CSV: restano com'erano quando sono stati generati
  fatto: null,           // { ora, ordini } dell'ultimo raggruppamento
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
      <div class="ofo-lista" id="ofo-lista"></div>
    </div>`;
  },
  aperta() { return !!document.querySelector('#orderlist-root #ofo-pagina'); },
  // Anche quando un ordine cambia da un'altra persona: la ricerca non perde il cursore
  aggiorna() { if (!this.aperta()) return; this._prepara(); this._file(); this._righe(); },

  // ── Scelta degli ordini ──
  _prepara() {
    // Da ordinare in cima, per scadenza; poi quelli già ordinati; in fondo quelli senza modulo
    const peso = { da: 0, parte: 0, ordinato: 1, vuoto: 2 };
    const scad = (o) => TCFactory.getEffectiveDeadline(o)?.date || '9999';
    this._lista = ordiniAttivi().map(o => ({ o, s: ordineFornitori(o) }))
      .sort((a, b) => peso[a.s.stato] - peso[b.s.stato] || scad(a.o).localeCompare(scad(b.o)));
    const validi = new Set(this._lista.filter(x => x.s.mancano.length).map(x => x.o.id));
    this.scelti.forEach(id => { if (!validi.has(id)) this.scelti.delete(id); });
  },
  _visti() {
    const q = this.cerca.trim().toLowerCase();
    return this._lista.filter(({ o, s }) => !q || o.nome.toLowerCase().includes(q) || orderDesc(o).toLowerCase().includes(q)
      || s.mancano.some(i => String(o.orderModule.rows[i].catalogo || '').toLowerCase().includes(q)));
  },
  _righe() {
    const visti = this._visti(), lista = document.getElementById('ofo-lista');
    if (!lista) return;
    lista.innerHTML = visti.map(({ o, s }) => {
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
    this._barra();
  },
  _barra() {
    const box = document.getElementById('ofo-azioni');
    if (!box) return;
    const n = this.scelti.size, puo = this._visti().filter(x => x.s.mancano.length).map(x => x.o.id);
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

  // ── File: un PDF e un CSV per fornitore ──
  raggruppa() {
    if (!window.jspdf?.jsPDF) { showToast('PDF non disponibile: ricarica la pagina e riprova', 'error'); return; }
    const oggi = localISODate(new Date());
    let nuovi;
    try {
      nuovi = this._calcola().map(g => {
        const nome = `ordine-${g.nome.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${oggi}`;
        const righe = g.prodotti.flatMap(p => p.taglie.map(t => ({ codice: p.codice, descrizione: p.descrizione, colore: p.colore, taglia: t.nome, q: t.q, manca: t.manca })));
        const csv = this._csv(righe), url = (parti, type) => URL.createObjectURL(new Blob(parti, { type }));
        return { ...g, nome, fornitore: g.nome, ordini: new Set(g.righe.map(r => r.id)).size, manca: righe.some(r => r.manca), ordinato: false,
          pdf: url([this._pdf(g, righe).output('arraybuffer')], 'application/pdf'),
          csv: url(['\ufeff' + csv.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n')], 'text/csv;charset=utf-8'),
          // Il browser non mostra né stampa un CSV: per Apri e Stampa lo stesso contenuto in tabella
          tabella: url([this._tabella(`${nome}.csv`, csv)], 'text/html;charset=utf-8') };
      });
    } catch (e) { console.error('[ordina fornitori]', e); showToast('File non generati: riprova', 'error'); return; }
    this.file.forEach(f => [f.pdf, f.csv, f.tabella].forEach(u => URL.revokeObjectURL(u)));
    this.file = nuovi;
    this.fatto = { ora: new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }), ordini: this.scelti.size };
    this._file();
    document.querySelector('.ofo-file-testa')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  },
  // Quantità di una riga: se nel modulo manca, si vede
  _q: (r) => r.manca ? (r.q ? `${r.q} + ?` : '?') : String(r.q),
  _csv(righe) {
    return [['Codice', 'Descrizione', 'Colore', 'Taglia', 'Quantità'], ...righe.map(r => [r.codice, r.descrizione, r.colore, r.taglia, this._q(r)])];
  },
  _tabella(titolo, csv) {
    const riga = (r, t) => `<tr>${r.map(v => `<${t}>${escapeHtml(String(v))}</${t}>`).join('')}</tr>`;
    return `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><title>${escapeHtml(titolo)}</title><style>
      body{font:13px/1.4 system-ui,sans-serif;color:#22262c;margin:24px} table{border-collapse:collapse;width:100%} thead{display:table-header-group}
      th,td{border:1px solid #d5d9e2;padding:6px 10px;text-align:left} th{background:#f4f6fc} th:last-child,td:last-child{text-align:right} tr{break-inside:avoid}
      </style></head><body><table><thead>${riga(csv[0], 'th')}</thead><tbody>${csv.slice(1).map(r => riga(r, 'td')).join('')}</tbody></table></body></html>`;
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
  _file() {
    const box = document.getElementById('ofo-file');
    if (!box) return;
    if (!this.file.length) { box.innerHTML = ''; return; }
    const fermo = this.occupato ? 'disabled' : '', o = this.fatto.ordini;
    const riga = (f, k, tipo) => `<div class="ofo-doc" role="group" aria-label="${tipo.toUpperCase()} ${escapeHtml(f.fornitore)}">
        <b class="ofo-tipo ofo-tipo-${tipo}">${tipo.toUpperCase()}</b>
        <a class="btn btn-secondary btn-sm" href="${tipo === 'pdf' ? f.pdf : f.tabella}" target="_blank" rel="noopener">${Icons.eye(14)} Apri</a>
        <a class="btn btn-secondary btn-sm" href="${f[tipo]}" download="${escapeHtml(f.nome)}.${tipo}">${Icons.download(14)} Salva</a>
        <button type="button" class="btn btn-secondary btn-sm" onclick="OrdinaFornitori.stampa(${k},'${tipo}')">${Icons.printer(14)} Stampa</button>
      </div>`;
    box.innerHTML = `<div class="ofo-file-testa"><h2>File per fornitore</h2><span>${o} ${o === 1 ? 'ordine' : 'ordini'} · generati alle ${this.fatto.ora}</span></div>
      <div class="ofo-file-griglia">${this.file.map((f, k) => {
        const url = f.sito ? (/^https?:\/\//i.test(f.sito) ? f.sito : 'https://' + f.sito) : '';
        const avviso = this._vecchio(f) ? 'Un ordine è cambiato: raggruppa di nuovo' : f.manca ? 'Una riga del modulo è senza quantità' : '';
        return `<section class="ofo-gruppo ${f.ordinato ? 'fatto' : ''}">
          <header><h3>${escapeHtml(f.fornitore)}</h3><span class="ofo-pezzi">${f.pezzi} pz · ${f.ordini} ${f.ordini === 1 ? 'ordine' : 'ordini'}</span></header>
          ${avviso ? `<p class="ofo-avviso">${avviso}</p>` : ''}
          ${riga(f, k, 'pdf')}${riga(f, k, 'csv')}
          <footer>${url ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(url)}" target="_blank" rel="noopener">Apri il sito ↗</a>` : ''}
            ${f.ordinato ? `<span class="ofo-stato fatto">✓ Ordinato</span><button type="button" class="btn btn-ghost btn-sm" ${fermo} onclick="OrdinaFornitori.segna(${k},false)">Annulla</button>`
              : `<button type="button" class="btn btn-primary btn-sm" ${fermo} onclick="OrdinaFornitori.segna(${k},true)">${this.occupato === 'k' + k ? 'Salvo…' : 'Segna ordinato'}</button>`}</footer>
        </section>`;
      }).join('')}</div>`;
  },
  stampa(k, tipo) {
    const f = this.file[k];
    if (!f) return;
    const url = tipo === 'pdf' ? f.pdf : f.tabella;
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
