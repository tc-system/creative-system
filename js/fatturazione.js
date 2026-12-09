/**
 * T&C Factory — Fatturazione (fase 1: senza collegamenti ai programmi)
 * Società che fatturano (sql/fatturazione.sql → fatt_societa) e, su ogni ordine:
 * società scelta, numero/data/totale della fattura, incassi ricevuti.
 * Da qui leggono il dettaglio ordine (riquadro Pagamento), Cassa e Impostazioni → Società.
 * Fase 2: Fatture in Cloud (Bienjugado, RP Enterprises) e Mexal (T&C) riempiranno gli stessi campi.
 */

const FATT_PROGRAMMI = [
  { id: 'fattureincloud', label: 'Fatture in Cloud' },
  { id: 'mexal',          label: 'Mexal' },
  { id: 'altro',          label: 'Altro' },
];

const FATT_BRAND = [
  { id: 'ciucciamilcalzino', label: 'Ciucciami il Calzino' },
  { id: 'bienjugado',        label: 'Bien Jugado' },
  { id: 'liveprinting',      label: 'Live Printing' },
  { id: 'boxfactorylab',     label: 'Box Factory Lab' },
  { id: 'asteroidi',         label: 'Asteroidi Store' },
];

const FATT_METODI = ['Bonifico', 'Contanti', 'Carta', 'PayPal', 'Stripe', 'Assegno', 'Altro'];

const Fatt = {
  societa: [],
  caricato: false,
  errore: '',

  _inCorso: null,
  carica() {
    return this._inCorso ||= (async () => {
      const { data, error } = await supabaseClient.from('fatt_societa').select('*').order('ordine').order('nome');
      this.errore = error ? error.message : '';
      if (!error) this.societa = data || [];
      this.caricato = true;
      this._inCorso = null;
    })();
  },

  attive()        { return this.societa.filter(s => s.attiva); },
  get(id)         { return this.societa.find(s => s.id === id) || null; },
  predefinitaId() { return this.societa.find(s => s.predefinita && s.attiva)?.id || null; },
  programma(id)   { return FATT_PROGRAMMI.find(p => p.id === id)?.label || 'Altro'; },
  brandLabel(id)  { return FATT_BRAND.find(b => b.id === id)?.label || id; },

  // ── Conti dell'ordine ──
  num(v) { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : 0; },
  totale(o)       { return o.fattTotale != null ? o.fattTotale : (parseFloat(o.importo) || 0); },
  fatturato(o)    { return !!o.invoiceConfirmed || !!o.fattNumero; },
  // Incassato: segnato pagato = tutto; altrimenti la somma degli incassi (o l'acconto del modulo, per gli ordini di prima)
  incassato(o) {
    if (o.paymentDone) return this.totale(o);
    if (o.incassi?.length) return o.incassi.reduce((s, i) => s + this.num(i.importo), 0);
    return this.num(o.orderModule?.acconto);
  },
  daRiscuotere(o) { return o.paymentDone ? 0 : Math.max(0, this.totale(o) - this.incassato(o)); },

  // ── Riquadro Pagamento nel dettaglio ordine ──
  cardHtml(order) {
    const id = order.id;
    const s = this.get(order.fattSocietaId);
    const tot = this.totale(order), resto = this.daRiscuotere(order);
    const pagato = !!order.paymentDone, fatt = this.fatturato(order);
    const riga = (l, v) => `<div class="od-riga"><span>${l}</span><strong>${v}</strong></div>`;
    const data = (d) => d ? TCFactory.formatDate(d, { day: '2-digit', month: '2-digit', year: '2-digit' }) : '';
    const incassi = order.incassi?.length ? order.incassi
      : (this.num(order.orderModule?.acconto) ? [{ data: '', importo: this.num(order.orderModule.acconto), metodo: '', nota: 'Acconto' }] : []);
    return `
    <section class="of-card of-tono-soldi">
      <div class="od-card-head">
        <h3 class="of-card-title">Fattura e incassi</h3>
        <button type="button" class="btn btn-sm btn-secondary" onclick="FattOrdine.apri('${id}')">${Icons.edit(13)} Modifica</button>
      </div>
      ${riga('Società', s ? escapeHtml(s.nome) : '<span class="od-muted">da scegliere</span>')}
      ${riga('Totale', tot ? euro(tot) : '—')}
      ${riga('Fattura', order.fattNumero
        ? `n. ${escapeHtml(order.fattNumero)}${order.fattData ? ` <small class="od-muted">del ${data(order.fattData)}</small>` : ''}`
        : fatt ? 'fatta' : '<span class="od-muted">da fare</span>')}
      ${incassi.map(i => `<div class="od-riga fatt-inc"><span>Incasso${i.data ? ' ' + data(i.data) : ''}${[i.metodo, i.nota].filter(Boolean).length ? `<small>${escapeHtml([i.metodo, i.nota].filter(Boolean).join(' · '))}</small>` : ''}</span><strong>${euro(this.num(i.importo))}</strong></div>`).join('')}
      <div class="od-saldo ${pagato ? 'pagato' : resto > 0 ? 'dovuto' : ''}"><span>${pagato ? 'Pagato' : 'Da riscuotere'}</span><strong>${pagato ? euro(tot) : euro(resto)}</strong></div>
      <div class="od-tasti">
        <button type="button" class="od-tasto ${pagato ? 'on' : ''}" aria-pressed="${pagato}" onclick="odAzione('${id}', () => togglePayment('${id}', ${!pagato}))">€ ${pagato ? 'Pagato' : 'Segna pagato'}</button>
        <button type="button" class="od-tasto ${fatt ? 'on' : ''}" aria-pressed="${fatt}" onclick="odAzione('${id}', () => toggleInvoiceConfirmed('${id}', ${!fatt}))">🧾 ${fatt ? 'Fatturato' : 'Fattura'}</button>
      </div>
    </section>`;
  },
};

// ─────────────────────────────────────────────
// Finestra «Fattura e incassi» dell'ordine
// ─────────────────────────────────────────────
const FattOrdine = {
  orderId: null,
  bozza: null,   // copia modificabile: { societa, numero, data, totale, incassi: [] }
  salvando: false,

  apri(orderId) {
    const o = TCFactory.getOrderById(orderId);
    if (!o) return;
    this.orderId = orderId;
    const acconto = Fatt.num(o.orderModule?.acconto);
    this.bozza = {
      societa: o.fattSocietaId || '',
      numero: o.fattNumero || '',
      data: o.fattData || '',
      totale: o.fattTotale != null ? String(o.fattTotale).replace('.', ',') : '',
      // Gli ordini di prima con l'acconto nel modulo: l'acconto diventa il primo incasso
      incassi: (o.incassi?.length ? o.incassi : acconto ? [{ data: o.dataOrdine || '', importo: acconto, metodo: '', nota: 'Acconto' }] : [])
        .map(i => ({ data: i.data || '', importo: i.importo === '' || i.importo == null ? '' : String(i.importo).replace('.', ','), metodo: i.metodo || '', nota: i.nota || '' })),
    };
    let modal = document.getElementById('fatt-ordine-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fatt-ordine-modal';
      modal.className = 'modal-overlay';
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <div class="modal fatt-modal" role="dialog" aria-modal="true" aria-labelledby="fatt-title">
        <div class="modal-header">
          <h2 id="fatt-title">Fattura e incassi · ${escapeHtml(o.nome)}</h2>
          <button class="btn-icon" onclick="FattOrdine.chiudi()" aria-label="Chiudi">${Icons.x()}</button>
        </div>
        <div class="modal-body" id="fatt-body"></div>
      </div>`;
    modal.classList.add('active');
    modal.onclick = (ev) => { if (ev.target === modal && !this.salvando) this.chiudi(); };
    document.removeEventListener('keydown', this._esc);
    document.addEventListener('keydown', this._esc);
    this.render();
    document.querySelector('#fatt-body button, #fatt-body input')?.focus();
  },

  _esc(e) { if (e.key === 'Escape' && !FattOrdine.salvando) { e.stopPropagation(); FattOrdine.chiudi(); } },

  chiudi() {
    document.removeEventListener('keydown', this._esc);
    closeModal('fatt-ordine-modal');
  },

  set(campo, v) { this.bozza[campo] = v; if (campo === 'societa') this.render(); else this._totali(); },
  setInc(i, campo, v) { this.bozza.incassi[i][campo] = v; this._totali(); },
  aggiungi() {
    const resto = Math.max(0, this._tot() - this._somma());
    this.bozza.incassi.push({ data: localISODate(new Date()), importo: resto ? String(resto.toFixed(2)).replace('.', ',') : '', metodo: 'Bonifico', nota: '' });
    this.render();
    const righe = document.querySelectorAll('#fatt-body .fatt-inc-riga');
    righe[righe.length - 1]?.querySelector('input')?.focus();
  },
  togli(i) { this.bozza.incassi.splice(i, 1); this.render(); },

  _tot()   { const o = TCFactory.getOrderById(this.orderId); return this.bozza.totale.trim() ? Fatt.num(this.bozza.totale) : (parseFloat(o?.importo) || 0); },
  _somma() { return this.bozza.incassi.reduce((s, i) => s + Fatt.num(i.importo), 0); },
  _totali() {
    const el = document.getElementById('fatt-resto');
    if (!el) return;
    const resto = this._tot() - this._somma();
    el.textContent = euro(Math.max(0, resto));
    el.closest('.od-saldo').className = `od-saldo ${resto <= 0.005 ? 'pagato' : 'dovuto'}`;
    el.previousElementSibling.textContent = resto <= 0.005 ? 'Tutto incassato' : 'Da riscuotere';
  },

  render() {
    const body = document.getElementById('fatt-body');
    const o = TCFactory.getOrderById(this.orderId);
    if (!body || !o) return;
    const b = this.bozza;
    const soc = Fatt.attive();
    const scelta = Fatt.get(b.societa);
    const importo = parseFloat(o.importo) || 0;
    body.innerHTML = `
      <div class="fatt-sez">
        <span class="fatt-etichetta">Società che fattura</span>
        ${soc.length ? `<div class="fatt-scelte" role="radiogroup" aria-label="Società che fattura">
          ${soc.map(s => `<button type="button" role="radio" aria-checked="${b.societa === s.id}" class="fatt-scelta ${b.societa === s.id ? 'on' : ''}" onclick="FattOrdine.set('societa', '${s.id}')">
            <strong>${escapeHtml(s.nome)}</strong><small>${Fatt.programma(s.programma)}</small></button>`).join('')}
          ${scelta && !scelta.attiva ? `<span class="od-muted">${escapeHtml(scelta.nome)} (non più attiva)</span>` : ''}
        </div>` : `<p class="od-muted" style="margin:0;">Nessuna società: aggiungile da Impostazioni → Società che fatturano.</p>`}
      </div>

      <div class="fatt-sez">
        <span class="fatt-etichetta">Fattura</span>
        <div class="fatt-campi">
          <label>Numero<input class="form-input" value="${escapeHtml(b.numero)}" maxlength="40" placeholder="es. 125/2026" oninput="FattOrdine.set('numero', this.value)"></label>
          <label>Data<input class="form-input" type="date" value="${escapeHtml(b.data)}" onchange="FattOrdine.set('data', this.value)"></label>
          <label>Totale €<input class="form-input" inputmode="decimal" value="${escapeHtml(b.totale)}" placeholder="${importo ? String(importo.toFixed(2)).replace('.', ',') : '0,00'}" oninput="FattOrdine.set('totale', this.value)"></label>
        </div>
        <small class="od-muted">Senza totale vale l'importo dell'ordine${importo ? ` (${euro(importo)})` : ''}.</small>
      </div>

      <div class="fatt-sez">
        <span class="fatt-etichetta">Incassi</span>
        ${b.incassi.length ? b.incassi.map((i, n) => `
          <div class="fatt-inc-riga">
            <input class="form-input" type="date" aria-label="Data incasso" value="${escapeHtml(i.data)}" onchange="FattOrdine.setInc(${n}, 'data', this.value)">
            <input class="form-input fatt-inc-imp" inputmode="decimal" aria-label="Importo incasso" placeholder="0,00" value="${escapeHtml(i.importo)}" oninput="FattOrdine.setInc(${n}, 'importo', this.value)">
            <select class="form-input" aria-label="Metodo" onchange="FattOrdine.setInc(${n}, 'metodo', this.value)">
              <option value="">Metodo…</option>
              ${FATT_METODI.map(m => `<option ${i.metodo === m ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
            <input class="form-input" aria-label="Nota" placeholder="Nota" maxlength="80" value="${escapeHtml(i.nota)}" oninput="FattOrdine.setInc(${n}, 'nota', this.value)">
            <button type="button" class="btn-icon" onclick="FattOrdine.togli(${n})" aria-label="Togli incasso">${Icons.trash(15)}</button>
          </div>`).join('') : '<p class="od-muted" style="margin:0;">Nessun incasso.</p>'}
        <button type="button" class="btn btn-sm btn-secondary" style="align-self:flex-start;" onclick="FattOrdine.aggiungi()">+ Aggiungi incasso</button>
        <div class="od-saldo"><span></span><strong id="fatt-resto"></strong></div>
      </div>

      <div class="fatt-azioni">
        <button type="button" class="btn btn-ghost" onclick="FattOrdine.chiudi()">Annulla</button>
        <button type="button" class="btn btn-primary" id="fatt-salva" onclick="FattOrdine.salva()">Salva</button>
      </div>`;
    this._totali();
  },

  async salva() {
    const o = TCFactory.getOrderById(this.orderId);
    if (!o || this.salvando) return;
    const b = this.bozza;
    const incassi = b.incassi
      .filter(i => Fatt.num(i.importo) || i.data || i.nota)
      .map(i => ({ data: i.data || null, importo: Math.round(Fatt.num(i.importo) * 100) / 100, metodo: i.metodo || '', nota: (i.nota || '').trim() }));
    if (incassi.some(i => !i.importo)) { await uiAlert('Ogni incasso deve avere un importo.'); return; }
    const totale = b.totale.trim() ? Math.round(Fatt.num(b.totale) * 100) / 100 : null;
    const patch = {
      fattSocietaId: b.societa || null,
      fattNumero: b.numero.trim(),
      fattData: b.data || null,
      fattTotale: totale,
      incassi,
    };
    if (patch.fattNumero && !o.invoiceConfirmed) patch.invoiceConfirmed = true;
    const tot = totale != null ? totale : (parseFloat(o.importo) || 0);
    const somma = incassi.reduce((s, i) => s + i.importo, 0);
    const tuttoIncassato = tot > 0 && somma >= tot - 0.005;

    this.salvando = true;
    const btn = document.getElementById('fatt-salva');
    if (btn) { btn.disabled = true; btn.textContent = 'Salvo…'; }
    try {
      await TCFactory.updateOrder(o.id, patch);
      // Incassato tutto: l'ordine diventa pagato (con la data dell'ultimo incasso), come col tasto €
      if (tuttoIncassato && !o.paymentDone) {
        await togglePayment(o.id, true);
        const ultima = incassi.map(i => i.data).filter(Boolean).sort().pop();
        if (ultima) await TCFactory.updateOrder(o.id, { paymentDate: ultima });
      }
      this.salvando = false;
      this.chiudi();
      showToast('Fattura e incassi salvati');
      odAzione(o.id, async () => {});
      if (typeof renderApp === 'function') renderApp();
    } catch (e) {
      console.error(e);
      this.salvando = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Salva'; }
      showToast('Errore nel salvataggio', 'error');
    }
  },
};

// ─────────────────────────────────────────────
// Impostazioni → Società che fatturano
// ─────────────────────────────────────────────
function fattSettingsHtml() {
  if (!TCAuth.canViewEconomics()) return '';
  if (!Fatt.caricato) { Fatt.carica().then(() => typeof renderSettingsDialog === 'function' && renderSettingsDialog()); }
  const lista = Fatt.societa;
  return `
    <div class="settings-block ${settingsOpen('societa')}">
      ${settingsHead('societa', `${Icons.receipt(14)} Società che fatturano`)}
      <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px;">
        <div class="settings-section-hint" style="margin:0;">Le ragioni sociali che emettono fattura. Sull'ordine si sceglie quale fattura; quella «proposta» compare già scelta sugli ordini nuovi.</div>
        ${Fatt.errore ? `<p class="od-rosso" style="margin:0;">${escapeHtml(Fatt.errore)}</p>` : ''}
        ${lista.map(s => `
          <div class="fatt-soc-riga ${s.attiva ? '' : 'spenta'}">
            <div class="fatt-soc-testo">
              <span><strong>${escapeHtml(s.nome)}</strong>${s.predefinita ? ' <span class="fatt-badge">proposta</span>' : ''}${s.attiva ? '' : ' <span class="fatt-badge spenta">non attiva</span>'}</span>
              <small>${Fatt.programma(s.programma)}${s.partita_iva ? ` · P.IVA ${escapeHtml(s.partita_iva)}` : ''}${s.brand?.length ? ` · ${s.brand.map(b => escapeHtml(Fatt.brandLabel(b))).join(', ')}` : ''}</small>
            </div>
            <button type="button" class="btn btn-sm btn-secondary" onclick="FattSocieta.apri('${s.id}')">${Icons.edit(13)} Modifica</button>
          </div>`).join('') || (Fatt.caricato ? '<p class="od-muted" style="margin:0;">Nessuna società.</p>' : '')}
        <button type="button" class="btn btn-sm btn-primary" style="align-self:flex-start;" onclick="FattSocieta.apri(null)">+ Aggiungi società</button>
      </div>
    </div>`;
}

const FattSocieta = {
  bozza: null,
  salvando: false,

  apri(id) {
    const s = id ? Fatt.get(id) : null;
    this.bozza = s ? { ...s, brand: [...(s.brand || [])] }
      : { id: null, nome: '', programma: 'fattureincloud', partita_iva: '', codice_fiscale: '', indirizzo: '', iban: '', brand: [], predefinita: false, attiva: true };
    let modal = document.getElementById('fatt-societa-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fatt-societa-modal';
      modal.className = 'modal-overlay';
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <div class="modal fatt-modal" role="dialog" aria-modal="true" aria-labelledby="fs-title">
        <div class="modal-header">
          <h2 id="fs-title">${s ? 'Modifica società' : 'Nuova società'}</h2>
          <button class="btn-icon" onclick="FattSocieta.chiudi()" aria-label="Chiudi">${Icons.x()}</button>
        </div>
        <div class="modal-body" id="fs-body"></div>
      </div>`;
    modal.classList.add('active');
    modal.onclick = (ev) => { if (ev.target === modal && !this.salvando) this.chiudi(); };
    this.render();
    document.getElementById('fs-nome')?.focus();
  },

  chiudi() { closeModal('fatt-societa-modal'); },

  set(campo, v) { this.bozza[campo] = v; },
  setProgramma(v) { this.bozza.programma = v; this.render(); },
  toggleBrand(b) {
    const l = this.bozza.brand;
    this.bozza.brand = l.includes(b) ? l.filter(x => x !== b) : [...l, b];
    this.render();
  },
  toggle(campo) { this.bozza[campo] = !this.bozza[campo]; this.render(); },

  render() {
    const body = document.getElementById('fs-body');
    if (!body) return;
    const b = this.bozza;
    const campo = (id, label, val, extra = '') => `<label>${label}<input id="fs-${id}" class="form-input" value="${escapeHtml(val || '')}" ${extra} oninput="FattSocieta.set('${id === 'piva' ? 'partita_iva' : id === 'cf' ? 'codice_fiscale' : id}', this.value)"></label>`;
    body.innerHTML = `
      <div class="fatt-sez">
        <div class="fatt-campi fatt-campi-1">${campo('nome', 'Ragione sociale *', b.nome, 'maxlength="160"')}</div>
        <div class="fatt-campi">
          ${campo('piva', 'Partita IVA', b.partita_iva, 'maxlength="20"')}
          ${campo('cf', 'Codice fiscale', b.codice_fiscale, 'maxlength="20"')}
        </div>
        <div class="fatt-campi fatt-campi-1">
          ${campo('indirizzo', 'Sede', b.indirizzo, 'maxlength="200"')}
          ${campo('iban', 'IBAN', b.iban, 'maxlength="40"')}
        </div>
      </div>
      <div class="fatt-sez">
        <span class="fatt-etichetta">Programma di fatturazione</span>
        <div class="segmented" role="radiogroup" aria-label="Programma di fatturazione">
          ${FATT_PROGRAMMI.map(p => `<button type="button" role="radio" aria-checked="${b.programma === p.id}" class="${b.programma === p.id ? 'active' : ''}" onclick="FattSocieta.setProgramma('${p.id}')">${p.label}</button>`).join('')}
        </div>
      </div>
      <div class="fatt-sez">
        <span class="fatt-etichetta">Brand per cui fattura</span>
        <div class="fatt-scelte">
          ${FATT_BRAND.map(x => `<button type="button" aria-pressed="${b.brand.includes(x.id)}" class="fatt-scelta ${b.brand.includes(x.id) ? 'on' : ''}" onclick="FattSocieta.toggleBrand('${x.id}')"><strong>${x.label}</strong></button>`).join('')}
        </div>
      </div>
      <div class="fatt-sez">
        <label class="switch-row"><span><strong>Proposta sugli ordini nuovi</strong><small>Già scelta quando si crea un ordine (una sola società)</small></span>
          <input type="checkbox" class="switch" ${b.predefinita ? 'checked' : ''} onchange="FattSocieta.toggle('predefinita')"></label>
        <label class="switch-row"><span><strong>Attiva</strong><small>Le società non attive non si possono più scegliere sugli ordini</small></span>
          <input type="checkbox" class="switch" ${b.attiva ? 'checked' : ''} onchange="FattSocieta.toggle('attiva')"></label>
      </div>
      <div class="fatt-azioni">
        ${b.id ? `<button type="button" class="btn btn-ghost fatt-elimina" onclick="FattSocieta.elimina()">Elimina</button>` : ''}
        <button type="button" class="btn btn-ghost" onclick="FattSocieta.chiudi()">Annulla</button>
        <button type="button" class="btn btn-primary" id="fs-salva" onclick="FattSocieta.salva()">Salva</button>
      </div>`;
  },

  async salva() {
    const b = this.bozza;
    if (!b.nome.trim()) { await uiAlert('Scrivi la ragione sociale.'); return; }
    if (this.salvando) return;
    this.salvando = true;
    const riga = {
      nome: b.nome.trim(), programma: b.programma, partita_iva: b.partita_iva.trim(), codice_fiscale: b.codice_fiscale.trim().toUpperCase(),
      indirizzo: b.indirizzo.trim(), iban: b.iban.replace(/\s+/g, '').toUpperCase(), brand: b.brand, predefinita: !!b.predefinita, attiva: !!b.attiva,
    };
    try {
      // Una sola proposta: si toglie alle altre prima
      if (riga.predefinita) {
        const q = supabaseClient.from('fatt_societa').update({ predefinita: false }).eq('predefinita', true);
        const { error } = b.id ? await q.neq('id', b.id) : await q;
        if (error) throw error;
      }
      const { error } = b.id
        ? await supabaseClient.from('fatt_societa').update(riga).eq('id', b.id)
        : await supabaseClient.from('fatt_societa').insert({ ...riga, ordine: Fatt.societa.length + 1 });
      if (error) throw error;
      await Fatt.carica();
      this.salvando = false;
      this.chiudi();
      showToast('Società salvata');
      renderSettingsDialog();
    } catch (e) {
      console.error(e);
      this.salvando = false;
      showToast(e.message?.includes('permission') || e.code === '42501' ? 'Serve la gestione economica' : 'Errore nel salvataggio', 'error');
    }
  },

  async elimina() {
    const b = this.bozza;
    const usata = TCFactory.getOrders().filter(o => o.fattSocietaId === b.id).length;
    const msg = usata
      ? `Eliminare ${b.nome}?\n\nÈ scelta su ${usata} ${usata === 1 ? 'ordine' : 'ordini'}: lì tornerà «da scegliere». Per non usarla più basta spegnere «Attiva».`
      : `Eliminare ${b.nome}?`;
    if (!(await uiConfirm(msg, { ok: 'Elimina', danger: true }))) return;
    const { error } = await supabaseClient.from('fatt_societa').delete().eq('id', b.id);
    if (error) { showToast('Errore eliminando la società', 'error'); return; }
    await Fatt.carica();
    this.chiudi();
    showToast('Società eliminata');
    renderSettingsDialog();
  },
};

window.Fatt = Fatt;
window.FattOrdine = FattOrdine;
window.FattSocieta = FattSocieta;
