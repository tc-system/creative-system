/**
 * DDT — documento di trasporto dal modulo d'ordine (tasto «DDT» nel modulo e nella scheda ordine).
 *
 * Si apre una finestra con mittente (salvato nelle impostazioni, vale per tutti), destinatario
 * (dall'anagrafica del cliente), causale, trasporto, porto, colli, peso e annotazioni; «Crea»
 * prende il numero progressivo dell'anno dal database (sql/ddt.sql, tc_ddt_crea) e fa il PDF.
 * Le righe sono quelle da ordinare del modulo (niente preventivi), senza prezzi.
 * I DDT già fatti per l'ordine si ristampano identici (dati salvati nel DDT).
 */

const DDT_MITTENTE_KEY = 'ddt_mittente';
const DDT_CAUSALI = ['Vendita', 'Conto lavorazione', 'Reso', 'Conto visione', 'Omaggio'];
const DDT_TRASPORTO = ['Mittente', 'Destinatario', 'Vettore'];
const DDT_PORTO = ['Franco', 'Assegnato'];

const Ddt = {
  _orderId: null,
  _azione: 'scarica',
  _stato: null,      // { causale, trasporto, porto }
  _esistenti: [],

  async apri(orderId = null, azione = 'scarica') {
    const D = orderModuleData(orderId);
    if (!D) return;
    if (!window.jspdf?.jsPDF) { showToast('PDF non disponibile: ricarica la pagina e riprova', 'error'); return; }
    this._orderId = D.qrId;
    this._azione = azione;
    this._stato = { causale: 'Vendita', trasporto: 'Mittente', porto: 'Franco' };
    this._D = D;
    this._esistenti = [];
    this._render();
    if (D.qrId) {
      const { data, error } = await supabaseClient.from('ddt').select('*').eq('order_id', D.qrId).order('created_at', { ascending: false });
      if (!error) { this._esistenti = data || []; this._renderEsistenti(); }
    }
  },

  _cliente() {
    const D = this._D;
    const id = D.order?.clientId || AppState.formClientId || null;
    return id ? TCFactory.getClient(id) : null;
  },

  _righe() {
    return orderRows(this._D.rows).filter(r => (r.descrizione || r.codice || r.qnt))
      .map(r => ({ descrizione: r.descrizione || r.codice || '', colore: r.colore || '', taglia: r.tg || '', qnt: r.qnt || '' }));
  },

  _render() {
    document.getElementById('ddt-modal')?.remove();
    const m = TCFactory._settings[DDT_MITTENTE_KEY] || {};
    const c = this._cliente() || {};
    const nomeDest = c.id ? TCFactory.clientName(c) : this._D.cliente;
    const indDest = [c.indirizzo, [c.cap, c.citta, c.provincia ? `(${c.provincia})` : ''].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const oggi = localISODate(new Date());
    const ora = new Date().toTimeString().slice(0, 5);
    const righe = this._righe();
    const campo = (id, label, val = '', attr = '') => `
      <div class="form-group"><label class="form-label" for="ddt-${id}">${label}</label>
        <input id="ddt-${id}" class="form-input" value="${escapeHtml(val)}" ${attr}></div>`;
    const scelta = (key, opzioni) => `
      <div class="ddt-scelta" role="group">${opzioni.map(o => `
        <button type="button" class="ddt-opz ${this._stato[key] === o ? 'active' : ''}" aria-pressed="${this._stato[key] === o}"
          onclick="Ddt._scegli('${key}', '${o}')">${o}</button>`).join('')}</div>`;

    const html = `
    <div class="modal-overlay active" id="ddt-modal" onclick="if(event.target===this)Ddt.chiudi()">
      <div class="modal ddt-modal doc-tono-ddt" role="dialog" aria-labelledby="ddt-titolo">
        <div class="modal-header">
          <h2 id="ddt-titolo">DDT — ${escapeHtml(this._D.cliente || 'Ordine')}</h2>
          <div class="of-header-actions">
            <button class="btn btn-secondary" id="ddt-crea-scarica" title="Crea il DDT col numero successivo e scaricalo" onclick="Ddt.crea('scarica')">${Icons.download(15)} Scarica</button>
            <button class="btn btn-primary" id="ddt-crea-stampa" title="Crea il DDT col numero successivo e stampalo" onclick="Ddt.crea('stampa')">${Icons.printer(15)} Stampa</button>
            <button class="btn-icon" onclick="Ddt.chiudi()" aria-label="Chiudi">${Icons.x()}</button>
          </div>
        </div>
        <div class="modal-body ddt-body">
          <div id="ddt-esistenti"></div>

          <div class="ddt-due">
            <section class="ddt-box">
              <h3>Mittente</h3>
              ${campo('m-nome', 'Ragione sociale *', m.nome)}
              ${campo('m-indirizzo', 'Indirizzo', m.indirizzo)}
              <div class="ddt-riga3">${campo('m-cap', 'CAP', m.cap, 'maxlength="10"')}${campo('m-citta', 'Città', m.citta)}${campo('m-prov', 'Prov.', m.prov, 'maxlength="4"')}</div>
              ${campo('m-piva', 'P.IVA / C.F.', m.piva)}
              <small class="ddt-nota">Si ricorda per i prossimi DDT.</small>
            </section>
            <section class="ddt-box">
              <h3>Destinatario</h3>
              ${campo('d-nome', 'Nome / ragione sociale *', nomeDest)}
              ${campo('d-indirizzo', 'Indirizzo', c.indirizzo || '')}
              <div class="ddt-riga3">${campo('d-cap', 'CAP', c.cap || '', 'maxlength="10"')}${campo('d-citta', 'Città', c.citta || '')}${campo('d-prov', 'Prov.', c.provincia || '', 'maxlength="4"')}</div>
              ${campo('d-piva', 'P.IVA / C.F.', c.partita_iva || c.codice_fiscale || '')}
              ${campo('d-luogo', 'Luogo di destinazione (se diverso)', '', `placeholder="${escapeHtml(indDest ? 'Vuoto = ' + indDest : 'Vuoto = indirizzo del destinatario')}"`)}
            </section>
          </div>

          <section class="ddt-box">
            <div class="ddt-griglia">
              <div class="form-group"><span class="form-label">Causale</span>${scelta('causale', DDT_CAUSALI)}</div>
              <div class="form-group"><span class="form-label">Trasporto a cura del</span>${scelta('trasporto', DDT_TRASPORTO)}</div>
              <div class="form-group"><span class="form-label">Porto</span>${scelta('porto', DDT_PORTO)}</div>
            </div>
            <div id="ddt-vettore-wrap" ${this._stato.trasporto === 'Vettore' ? '' : 'hidden'}>${campo('vettore', 'Vettore (nome, indirizzo)', '', 'placeholder="Es. GLS"')}</div>
            <div class="ddt-riga5">
              ${campo('data', 'Data DDT *', oggi, 'type="date"')}
              ${campo('ora', 'Ora inizio trasporto', ora, 'type="time"')}
              ${campo('aspetto', 'Aspetto dei beni', 'Scatola')}
              ${campo('colli', 'N. colli', '1', 'type="number" min="1" step="1"')}
              ${campo('peso', 'Peso (kg)', '', 'type="number" min="0" step="0.1"')}
            </div>
            <div class="form-group"><label class="form-label" for="ddt-note">Annotazioni</label>
              <input id="ddt-note" class="form-input" maxlength="200"></div>
          </section>

          <section class="ddt-box">
            <h3>Merce <small>${righe.length} ${righe.length === 1 ? 'riga' : 'righe'} dal modulo d'ordine, senza prezzi</small></h3>
            ${righe.length ? `<div class="ddt-righe">${righe.map(r => `
              <div class="ddt-merce"><span>${escapeHtml(r.descrizione)}</span><span>${escapeHtml(r.colore)}</span><span>${escapeHtml(r.taglia)}</span><strong>${escapeHtml(String(r.qnt))}</strong></div>`).join('')}</div>`
              : '<p class="ddt-nota">Nessuna riga nel modulo d\'ordine: il DDT uscirebbe vuoto.</p>'}
          </section>
        </div>
      </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
    setTimeout(() => document.getElementById(m.nome ? 'ddt-colli' : 'ddt-m-nome')?.focus(), 50);
  },

  _renderEsistenti() {
    const box = document.getElementById('ddt-esistenti');
    if (!box) return;
    box.innerHTML = this._esistenti.length ? `
      <section class="ddt-box ddt-gia">
        <h3>DDT già fatti per questo ordine</h3>
        ${this._esistenti.map(d => `
          <div class="ddt-gia-riga">
            <strong>N. ${d.numero}/${d.anno}</strong><span>del ${omDate(d.data)} · ${escapeHtml(d.dati?.causale || '')}</span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="Ddt.ristampa('${d.id}', true)">${Icons.printer(13)} Stampa</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="Ddt.ristampa('${d.id}', false)">${Icons.download(13)} Scarica</button>
          </div>`).join('')}
        <small class="ddt-nota">Per un nuovo DDT (es. una seconda spedizione) compila qui sotto e premi Crea.</small>
      </section>` : '';
  },

  _scegli(key, val) {
    this._stato[key] = val;
    document.querySelectorAll(`#ddt-modal .ddt-opz`).forEach(b => {
      if (!b.getAttribute('onclick').includes(`'${key}'`)) return;
      const on = b.textContent.trim() === val;
      b.classList.toggle('active', on); b.setAttribute('aria-pressed', on);
    });
    if (key === 'trasporto') document.getElementById('ddt-vettore-wrap').hidden = val !== 'Vettore';
  },

  chiudi() { document.getElementById('ddt-modal')?.remove(); },

  async crea(azione) {
    const v = (id) => (document.getElementById('ddt-' + id)?.value || '').trim();
    const mitt = { nome: v('m-nome'), indirizzo: v('m-indirizzo'), cap: v('m-cap'), citta: v('m-citta'), prov: v('m-prov').toUpperCase(), piva: v('m-piva') };
    if (!mitt.nome) { showToast('Scrivi la ragione sociale del mittente', 'error'); document.getElementById('ddt-m-nome')?.focus(); return; }
    if (!v('d-nome')) { showToast('Scrivi il destinatario', 'error'); document.getElementById('ddt-d-nome')?.focus(); return; }
    if (!v('data')) { showToast('Scegli la data del DDT', 'error'); return; }
    if (this._stato.trasporto === 'Vettore' && !v('vettore')) { showToast('Scrivi il vettore', 'error'); document.getElementById('ddt-vettore')?.focus(); return; }
    const dati = {
      mittente: mitt,
      destinatario: { nome: v('d-nome'), indirizzo: v('d-indirizzo'), cap: v('d-cap'), citta: v('d-citta'), prov: v('d-prov').toUpperCase(), piva: v('d-piva') },
      luogo: v('d-luogo'),
      causale: this._stato.causale, trasporto: this._stato.trasporto, porto: this._stato.porto,
      vettore: this._stato.trasporto === 'Vettore' ? v('vettore') : '',
      ora: v('ora'), aspetto: v('aspetto'), colli: v('colli'), peso: v('peso'), note: v('note'),
      riferimento: [this._D.cliente, this._D.desc].filter(Boolean).join(' — '),
      righe: this._righe(),
    };
    const btns = ['ddt-crea-scarica', 'ddt-crea-stampa'].map(id => document.getElementById(id));
    btns.forEach(b => b && (b.disabled = true));
    try {
      const prima = TCFactory._settings[DDT_MITTENTE_KEY] || {};
      if (JSON.stringify(prima) !== JSON.stringify(mitt)) await TCFactory.setSetting(DDT_MITTENTE_KEY, mitt);
      const { data, error } = await supabaseClient.rpc('tc_ddt_crea', {
        p_order_id: this._orderId || null, p_data: v('data'), p_dati: dati,
        p_creato_da: typeof TCAuth !== 'undefined' ? TCAuth.getNickname() : null,
      });
      if (error) throw error;
      const riga = Array.isArray(data) ? data[0] : data;
      this.pdf(riga, azione === 'stampa');
      showToast(`DDT n. ${riga.numero}/${riga.anno} creato`);
      this.chiudi();
    } catch (e) {
      console.error(e);
      showToast('DDT non creato — riprova', 'error');
      btns.forEach(b => b && (b.disabled = false));
    }
  },

  ristampa(id, stampa) {
    const d = this._esistenti.find(x => x.id === id);
    if (d) this.pdf(d, stampa);
  },

  // PDF A4 del DDT da una riga della tabella ddt
  pdf(riga, stampa = false) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const d = riga.dati || {};
    const pw = doc.internal.pageSize.width, ph = doc.internal.pageSize.height;
    const M = 14, avail = pw - 2 * M;
    const INK = [34, 38, 44], MUTED = [111, 118, 134], LIGHT = [244, 246, 252];
    const label = (t, x, y) => { doc.setFont('helvetica', 'bold'); doc.setFontSize(7); doc.setTextColor(...MUTED); doc.text(t.toUpperCase(), x, y); };
    const testo = (t, x, y, size = 9.5, bold = false, maxW = 0) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); doc.setTextColor(...INK);
      const lines = maxW ? doc.splitTextToSize(String(t || ''), maxW) : [String(t || '')];
      doc.text(lines, x, y);
      return lines.length;
    };
    const blocco = (titolo, p, x, y, w) => {
      doc.setFillColor(...LIGHT); doc.roundedRect(x, y, w, 34, 2, 2, 'F');
      label(titolo, x + 4, y + 6);
      let yy = y + 12;
      yy += 5 * testo(p.nome, x + 4, yy, 11, true, w - 8);
      if (p.indirizzo) yy += 4.5 * testo(p.indirizzo, x + 4, yy, 9.5, false, w - 8);
      const loc = [p.cap, p.citta, p.prov ? `(${p.prov})` : ''].filter(Boolean).join(' ');
      if (loc) yy += 4.5 * testo(loc, x + 4, yy, 9.5, false, w - 8);
      if (p.piva) testo(`P.IVA / C.F. ${p.piva}`, x + 4, yy, 9);
    };

    // Intestazione
    doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(...INK);
    doc.text('DOCUMENTO DI TRASPORTO', M, 18);
    doc.setFontSize(8.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
    doc.text('D.P.R. 472/1996', M, 23);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...INK);
    doc.text(`N. ${riga.numero}/${riga.anno}`, pw - M, 16, { align: 'right' });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
    doc.text(`del ${omDate(riga.data)}`, pw - M, 22, { align: 'right' });

    const colW = (avail - 6) / 2;
    blocco('Mittente', d.mittente || {}, M, 30, colW);
    blocco('Destinatario', d.destinatario || {}, M + colW + 6, 30, colW);
    let y = 70;
    if (d.luogo) { label('Luogo di destinazione', M, y); testo(d.luogo, M + 40, y, 9.5, true, avail - 40); y += 7; }
    if (d.riferimento) { label('Riferimento', M, y); testo(d.riferimento, M + 40, y, 9.5, false, avail - 40); y += 7; }

    // Causale · trasporto · porto · inizio trasporto
    doc.autoTable({
      startY: y, margin: { left: M, right: M }, theme: 'plain',
      head: [['CAUSALE', 'TRASPORTO A CURA DEL', 'PORTO', 'INIZIO TRASPORTO']],
      body: [[d.causale || '', d.trasporto || '', d.porto || '', `${omDate(riga.data)}${d.ora ? ' ore ' + d.ora : ''}`]],
      styles: { font: 'helvetica', cellPadding: { top: 2, bottom: 2, left: 3, right: 3 } },
      headStyles: { fontSize: 7, fontStyle: 'bold', textColor: MUTED, fillColor: LIGHT },
      bodyStyles: { fontSize: 10, fontStyle: 'bold', textColor: INK, fillColor: LIGHT },
    });
    y = doc.lastAutoTable.finalY + 6;

    // Merce, senza prezzi
    const righe = d.righe || [];
    doc.autoTable({
      startY: y, margin: { left: M, right: M, bottom: 70 }, tableWidth: avail,
      head: [['Descrizione dei beni', 'Colore', 'Taglia', 'U.M.', 'Q.tà']],
      body: righe.length ? righe.map(r => [r.descrizione, r.colore, r.taglia, 'pz', String(r.qnt)]) : [['', '', '', '', '']],
      styles: { font: 'helvetica', fontSize: 9, cellPadding: { top: 2.2, bottom: 2.2, left: 2, right: 2 }, textColor: INK },
      headStyles: { fillColor: INK, textColor: 255, fontStyle: 'bold', fontSize: 8 },
      alternateRowStyles: { fillColor: LIGHT },
      columnStyles: { 0: { cellWidth: 'auto' }, 1: { cellWidth: 34 }, 2: { cellWidth: 22, halign: 'center' }, 3: { cellWidth: 14, halign: 'center' }, 4: { cellWidth: 16, halign: 'center', fontStyle: 'bold' } },
      didParseCell: (c) => { if (c.section === 'head') c.cell.styles.halign = [, , 'center', 'center', 'center'][c.column.index] || 'left'; },
    });
    const pezzi = righe.reduce((s, r) => s + (parseFloat(r.qnt) || 0), 0);

    // Piede: colli, peso, aspetto, vettore, annotazioni e firme (sull'ultima pagina, in fondo)
    if (doc.lastAutoTable.finalY > ph - 68) doc.addPage();
    let fy = ph - 64;
    doc.autoTable({
      startY: fy, margin: { left: M, right: M }, theme: 'plain',
      head: [['ASPETTO DEI BENI', 'N. COLLI', 'PESO', 'TOTALE PEZZI', d.vettore ? 'VETTORE' : '']],
      body: [[d.aspetto || '', d.colli || '', d.peso ? `${String(d.peso).replace('.', ',')} kg` : '', String(pezzi || ''), d.vettore || '']],
      styles: { font: 'helvetica', cellPadding: { top: 2, bottom: 2, left: 3, right: 3 } },
      headStyles: { fontSize: 7, fontStyle: 'bold', textColor: MUTED, fillColor: LIGHT },
      bodyStyles: { fontSize: 10, fontStyle: 'bold', textColor: INK, fillColor: LIGHT },
    });
    fy = doc.lastAutoTable.finalY + 6;
    if (d.note) { label('Annotazioni', M, fy); testo(d.note, M, fy + 5, 9, false, avail); fy += 12; }
    const fw = (avail - 12) / 3;
    ['Firma mittente', 'Firma vettore', 'Firma destinatario'].forEach((t, i) => {
      const x = M + i * (fw + 6);
      label(t, x, ph - 22);
      doc.setDrawColor(...MUTED); doc.setLineWidth(0.2); doc.line(x, ph - 12, x + fw, ph - 12);
    });

    if (stampa) return omStampaPdf(doc);
    const nome = `DDT-${riga.numero}-${riga.anno}-${(d.destinatario?.nome || '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
    doc.save(`${nome}.pdf`);
  },
};
