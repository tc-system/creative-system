/* «Cosa manca» (richiesta Riccardo 2026-12-07): clic sul triangolo rosso (o su un indicatore rosso)
 * nella lista ordini → popup con ogni cosa che manca all'ordine, da sistemare lì:
 *   Lavorazione  tessere Interna/Esterna (salvate subito, come il form; o Neutro)
 *   Totale €     campo importo
 *   Modulo       apre il modulo d'ordine (form dell'ordine)
 *   Bozze        dove salvarle sul NAS (+ copia percorso) e caricamento del PDF: il Mac mini lo mette
 *                nella cartella del cliente (dtf_caricamenti tipo 'bozza', sql/dtf-caricati.sql),
 *                il giro delle bozze lo trova entro qualche minuto. */

const OrdineManca = {
  orderId: null,
  bozzaInfo: null,      // ordini_bozze_stato: { cartella, suggerito, nome_file }
  bozzeInArrivo: [],    // bozze caricate da qui non ancora sul gestionale
  busy: '',

  async apri(orderId) {
    const o = TCFactory.getOrderById(orderId);
    if (!o) return;
    this.orderId = orderId;
    this.bozzaInfo = null;
    this.bozzeInArrivo = [];
    this.busy = '';
    this._viste = null;
    let modal = document.getElementById('ordine-manca-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'ordine-manca-modal';
      modal.className = 'modal-overlay';
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <div class="modal om-modal" role="dialog" aria-modal="true" aria-labelledby="om-title">
        <div class="modal-header">
          <h2 id="om-title"><span class="om-tri" aria-hidden="true">${Icons.attenzione(20)}</span> Cosa manca · ${escapeHtml(o.nome)}</h2>
          <button class="btn-icon" onclick="OrdineManca.chiudi()" aria-label="Chiudi">${Icons.x()}</button>
        </div>
        <div class="modal-body" id="om-body"></div>
      </div>`;
    modal.classList.add('active');
    modal.onclick = (ev) => { if (ev.target === modal && !this.busy) this.chiudi(); };
    document.removeEventListener('keydown', this._esc);
    document.addEventListener('keydown', this._esc);
    this.render();
    document.querySelector('#om-body input, #om-body button')?.focus();
    if (ordineManca(o).bozze) {
      try {
        const [stato, arrivo] = await Promise.all([
          supabaseClient.from('ordini_bozze_stato').select('cartella, suggerito, nome_file').eq('order_id', orderId).maybeSingle(),
          supabaseClient.from('dtf_caricamenti').select('file, esito, errore, created_at').eq('order_id', orderId).eq('tipo', 'bozza')
            .order('created_at', { ascending: false }).limit(10),
        ]);
        if (this.orderId !== orderId) return;
        this.bozzaInfo = stato.data || null;
        this.bozzeInArrivo = arrivo.data || [];
        this.render();
      } catch (e) { console.warn('[cosa manca bozze]', e); }
    }
  },

  _esc(e) {
    if (e.key !== 'Escape') return;
    if (!document.getElementById('ordine-manca-modal')?.classList.contains('active')) { document.removeEventListener('keydown', OrdineManca._esc); return; }
    OrdineManca.chiudi();
  },

  chiudi() {
    if (this.busy) return;
    document.getElementById('ordine-manca-modal')?.classList.remove('active');
    document.removeEventListener('keydown', this._esc);
    this.orderId = null;
  },

  // ── Lavorazione: come nel form (ofKeepLavFatte tiene le spunte delle lavorazioni che restano) ──
  async lavorazione(kind, id) {
    const o = TCFactory.getOrderById(this.orderId);
    if (!o || this.busy) return;
    const mod = o.orderModule || {};
    const tipi = { interne: [...(isLavInterna(o) ? mod.lavInterne || [] : [])], esterne: [...(o.lavorazioneEsterna ? mod.lavEsterne || [] : [])] };
    if (kind === 'neutro') { tipi.interne = []; tipi.esterne = []; }
    else tipi[kind] = tipi[kind].includes(id) ? tipi[kind].filter(x => x !== id) : [...tipi[kind], id];
    const neutro = kind === 'neutro';
    const payload = {
      lavorazioneEsterna: !neutro && tipi.esterne.length > 0,
      orderModule: { ...mod, neutro, interna: !neutro && (tipi.interne.length > 0 || !tipi.esterne.length), lavInterne: tipi.interne, lavEsterne: tipi.esterne },
    };
    ofKeepLavFatte(o, payload);
    await this._salva(payload, neutro ? 'Ordine segnato come Neutro' : null);
  },

  async totale() {
    const el = document.getElementById('om-importo');
    const v = parseFloat(String(el?.value || '').replace(/\./g, '').replace(',', '.'));
    if (!(v > 0)) { showToast('Scrivi il totale in €', 'error'); el?.focus(); return; }
    await this._salva({ importo: Math.round(v * 100) / 100 }, 'Totale salvato');
  },

  async _salva(payload, msg) {
    const id = this.orderId;
    this.busy = 'Salvataggio…';
    try {
      await TCFactory.updateOrder(id, payload);
      if (msg) showToast(msg, 'success');
    } catch (e) { console.error('[cosa manca]', e); showToast('Non salvato: riprova', 'error'); }
    this.busy = '';
    renderApp();
    this.render();
  },

  modulo() {
    const o = TCFactory.getOrderById(this.orderId);
    if (!o) return;
    this.chiudi();
    openOrderForm(o);
  },

  // ── Bozze ──
  cartellaBozza() { return this.bozzaInfo?.cartella || this.bozzaInfo?.suggerito || ''; },
  nomeBozza(o) { return this.bozzaInfo?.nome_file || `${o.nome} bozza.pdf`; },

  async caricaBozza(file) {
    const o = TCFactory.getOrderById(this.orderId);
    if (!o || !file || this.busy) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { showToast('La bozza deve essere un PDF', 'error'); return; }
    const cartella = this.cartellaBozza();
    if (!cartella) { showToast('Non so ancora in che cartella del NAS va: riprova tra qualche minuto', 'error'); return; }
    const nome = this.nomeBozza(o);
    this.busy = `Caricamento di ${file.name}…`;
    this.render();
    try {
      const sicuro = nome.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-150);
      const percorso = `${o.id.replace(/[^A-Za-z0-9_-]+/g, '_')}/bozza-${Date.now().toString(36)}-${sicuro}`;
      const { error: errUp } = await supabaseClient.storage.from('dtf-caricati').upload(percorso, file, { contentType: 'application/pdf' });
      if (errUp) throw errUp;
      const { error } = await supabaseClient.from('dtf_caricamenti').insert({
        order_id: o.id, tipo: 'bozza', cartella, file: nome, percorso, peso: file.size, created_by: TCAuth.getNickname(),
      });
      if (error) { supabaseClient.storage.from('dtf-caricati').remove([percorso]); throw error; }
      this.bozzeInArrivo = [{ file: nome, esito: 'attesa', created_at: new Date().toISOString() }, ...this.bozzeInArrivo];
      showToast(`Bozza caricata: va sul NAS come «${nome}» e compare nell'ordine entro qualche minuto`, 'success');
    } catch (e) {
      console.error('[bozza]', e);
      showToast(`Bozza non caricata: ${e.message || e}`, 'error');
    }
    this.busy = '';
    this.render();
  },

  copiaPercorso() {
    const p = this.cartellaBozza();
    if (p && typeof dtfNasCopia === 'function') dtfNasCopia(p);
  },

  render() {
    const body = document.getElementById('om-body');
    const o = TCFactory.getOrderById(this.orderId);
    if (!body || !o) return;
    const m = ordineManca(o);
    const card = (k, titolo, testo, contenuto) => `
      <section class="om-card ${m[k] ? 'manca' : 'ok'}">
        <div class="om-card-head">
          <span class="om-stato" aria-hidden="true">${m[k] ? Icons.attenzione(16) : Icons.checkCircle(16)}</span>
          <h3>${titolo}</h3>
          ${m[k] ? '' : '<span class="om-fatto">A posto</span>'}
        </div>
        ${m[k] ? `${testo ? `<p>${testo}</p>` : ''}${contenuto}` : ''}
      </section>`;

    const tessere = (kind) => getLav(kind).map(l => {
      const on = orderLavTipi(o).some(t => t.kind === kind && t.id === l.id);
      return `<button type="button" class="lavpop-tessera ${kind} ${on ? 'on' : ''}" aria-pressed="${on}" ${this.busy ? 'disabled' : ''}
        onclick="OrdineManca.lavorazione('${kind}', '${escapeHtml(l.id)}')">${escapeHtml(l.nome)}</button>`;
    }).join('') || '<span class="lavpop-vuoto">Nessuna: aggiungile in Impostazioni → Lavorazioni</span>';

    const arrivo = this.bozzeInArrivo.filter(b => b.esito !== 'errore');
    const errBozza = this.bozzeInArrivo.find(b => b.esito === 'errore');
    const cartella = this.cartellaBozza();
    const nas = cartella ? `DATI/${cartella}` : '';

    const sezioni = [
      m.lavorazione || this._viste?.has('lavorazione') ? card('lavorazione', 'Lavorazione',
        'Scegli una o più lavorazioni: l\'ordine va nelle schede giuste (DTF, Interne, Esterne).',
        `<div class="lavpop-gruppo"><span class="lavpop-etichetta interne">Interna</span><div class="lavpop-tessere">${tessere('interne')}</div></div>
         <div class="lavpop-gruppo"><span class="lavpop-etichetta esterne">Esterna</span><div class="lavpop-tessere">${tessere('esterne')}</div></div>
         <button type="button" class="btn btn-ghost btn-sm om-neutro" onclick="OrdineManca.lavorazione('neutro')" ${this.busy ? 'disabled' : ''}>Nessuna lavorazione (Neutro)</button>`) : '',
      m.totale || this._viste?.has('totale') ? card('totale', 'Totale in €', '',
        `<form class="om-riga" onsubmit="event.preventDefault();OrdineManca.totale()">
           <span class="om-euro">€</span>
           <input id="om-importo" class="form-input" inputmode="decimal" placeholder="0,00" autocomplete="off" aria-label="Totale dell'ordine in euro">
           <button type="submit" class="btn btn-primary btn-sm" ${this.busy ? 'disabled' : ''}>Salva</button>
         </form>`) : '',
      m.modulo || this._viste?.has('modulo') ? card('modulo', 'Modulo d\'ordine', 'Le righe con prodotti, colori, taglie e quantità.',
        `<div class="om-riga"><button type="button" class="btn btn-primary btn-sm" onclick="OrdineManca.modulo()">Compila il modulo d'ordine</button>
         <span class="om-nota">Nel modulo c'è anche «Compila da file» per riempirlo da foto, PDF o Excel.</span></div>`) : '',
      m.bozze || this._viste?.has('bozze') ? card('bozze', 'Bozze',
        arrivo.length ? `<b>Bozza caricata</b> (${escapeHtml(arrivo[0].file)}): ${arrivo[0].esito === 'copiato' ? 'è sul NAS, compare nell\'ordine entro qualche minuto.' : 'il Mac mini la sta mettendo sul NAS.'}`
          : 'Carica qui il PDF con le bozze: il Mac mini lo salva nella cartella del cliente sul NAS e l\'ordine lo trova da solo.',
        `${cartella ? `<div class="om-nas"><span>Sul NAS: <strong>${escapeHtml(nas)}</strong> · nome <strong>${escapeHtml(this.nomeBozza(o))}</strong></span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="OrdineManca.copiaPercorso()">Copia percorso</button></div>`
          : '<p class="om-nota">Cartella del cliente sul NAS non ancora cercata: riprova tra qualche minuto.</p>'}
         ${errBozza ? `<p class="om-errore">Ultimo caricamento non riuscito: ${escapeHtml(errBozza.errore || '')}</p>` : ''}
         <label class="dtf-drop ${this.busy || !cartella ? 'is-busy' : ''}" tabindex="0"
           ondragover="event.preventDefault();this.classList.add('over')" ondragleave="this.classList.remove('over')"
           ondrop="event.preventDefault();this.classList.remove('over');OrdineManca.caricaBozza(event.dataTransfer.files[0])"
           onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();document.getElementById('om-bozza-pick').click()}">
           ${Icons.maglietta(20)}
           <strong>${this.busy && this.busy.startsWith('Caricamento') ? escapeHtml(this.busy) : 'Trascina qui il PDF delle bozze, oppure clicca per sceglierlo'}</strong>
           <span>Un PDF con tutte le bozze dell'ordine</span>
           <input type="file" id="om-bozza-pick" hidden accept=".pdf,application/pdf" onchange="OrdineManca.caricaBozza(this.files[0]);this.value=''">
         </label>`) : '',
    ];
    // Le voci sistemate restano visibili (verdi) finché il popup è aperto
    this._viste = new Set([...(this._viste || []), ...Object.keys(m).filter(k => m[k])]);
    const resta = Object.keys(m).filter(k => m[k]).length;
    body.innerHTML = `${sezioni.join('')}
      <div class="om-fine">${resta ? `<span>Manca ancora: ${Object.keys(ORDINE_MANCA_NOMI).filter(k => m[k]).map(k => ORDINE_MANCA_NOMI[k]).join(', ')}</span>` : '<span class="om-tutto">Tutto a posto</span>'}
        <button type="button" class="btn ${resta ? 'btn-secondary' : 'btn-primary'}" onclick="OrdineManca.chiudi()" ${this.busy ? 'disabled' : ''}>Chiudi</button></div>`;
  },
};

window.OrdineManca = OrdineManca;
