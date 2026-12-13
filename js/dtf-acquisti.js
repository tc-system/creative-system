/* DTF → Scorte: acquisti dei materiali (2026-12-13)
 * - Carica DDT: il PDF o la foto del DDT viene letto da Claude (funzione dtf-ddt), si controlla e si conferma.
 *   Alla conferma: file salvato (bucket ddt-materiali), riga in dtf_acquisti, quantità aggiunte alle scorte
 *   (dtf_materiali + dtf_materiali_log con nota), prezzo per pezzo aggiornato da quel DDT in poi
 *   (dtf_materiali.prezzi). Se un prezzo sale si segnala (nel DDT, nella scheda e nello storico).
 * - Spese: per prodotto e spedizioni, quest'anno e in totale; costo del materiale per metro stampato.
 * - Consigli: calcolati dal consumo (DtfFile.previsione), dai prezzi e dalle spedizioni dei DDT. */

const DtfAcq = {
  lista: null, at: 0, errore: null,
  bozza: null,   // { nome, tipo, file, leggendo, errore, ddt }

  eur(n) { return '€ ' + (Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); },
  nomeMat(id) { return DtfFile.TUTTI.find(m => m.id === id)?.nome || 'Altro'; },
  // DDT del reparto aperto in Scorte (DTF, Sublimazione, Grande formato)
  mie() { return (this.lista || []).filter(a => (a.reparto || 'dtf') === DtfFile.reparto); },
  prezzi() { return DtfFile.scorte().prezzi || {}; },
  data(iso) { return iso ? new Date(iso + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; },
  num(v) { const n = Number(String(v ?? '').replace(',', '.')); return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null; },

  async carica() {
    this.at = Date.now();
    const { data, error } = await supabaseClient.from('dtf_acquisti').select('*')
      .order('data', { ascending: false, nullsFirst: false }).order('creato', { ascending: false }).limit(500);
    if (error) { console.error('[dtf acquisti]', error); this.errore = error.message; this.at = 0; }
    else { this.lista = data || []; this.errore = null; }
    DtfFile.ridisegnaScorte();
  },

  // ── Spese ──
  spesa() {
    const anno = String(new Date().getFullYear());
    const per = {}; let spedAnno = 0, spedTot = 0, totAnno = 0, tot = 0, dalInizio = 0;
    for (const a of this.mie()) {
      const inAnno = String(a.data || a.creato || '').startsWith(anno);
      const sped = Number(a.spedizione) || 0;
      spedTot += sped; if (inAnno) spedAnno += sped;
      for (const r of a.righe || []) {
        const k = r.materiale || '';
        const imp = Number(r.totale) || (Number(r.prezzo) || 0) * (Number(r.quantita) || 0);
        const p = per[k] ||= { pezzi: 0, pezziAnno: 0, speso: 0, spesoAnno: 0 };
        p.pezzi += Number(r.quantita) || 0; p.speso += imp; tot += imp;
        if (inAnno) { p.pezziAnno += Number(r.quantita) || 0; p.spesoAnno += imp; totAnno += imp; }
        if (k && String(a.data || '') >= DtfFile.DAL) dalInizio += imp;
      }
      tot += sped; if (inAnno) totAnno += sped;
      if (String(a.data || '') >= DtfFile.DAL) dalInizio += sped;
    }
    const r = DtfFile.ritmo();
    return { per, spedAnno, spedTot, totAnno, tot, perMetro: r?.metri && dalInizio ? dalInizio / r.metri : null, anno };
  },

  // Prezzo più basso per pezzo negli ultimi 12 mesi, con fornitore
  migliore(id) {
    const da = localISODate(new Date(Date.now() - 365 * 864e5));
    let best = null;
    for (const a of this.mie()) {
      if (String(a.data || '') < da) continue;
      for (const r of a.righe || []) if (r.materiale === id && Number(r.prezzo) > 0 && (!best || Number(r.prezzo) < best.prezzo)) best = { prezzo: Number(r.prezzo), fornitore: a.fornitore, data: a.data };
    }
    return best;
  },
  spedMedia() {
    const s = this.mie().filter(a => a.spedizione != null).map(a => Number(a.spedizione) || 0);
    return s.length ? s.reduce((t, x) => t + x, 0) / s.length : null;
  },

  // ── Consigli automatici ──
  consigli() {
    if (!DtfFile.ritmo()) return [];
    const q = DtfFile.scorte(), prezzi = this.prezzi(), out = [];
    const GIORNI = 40;   // un ordine copre circa due mesi lavorativi
    const presto = [];
    for (const m of DtfFile.MATERIALI) {
      const n = Number(q[m.id]) || 0;
      const p = DtfFile.previsione(m.id, n);
      if (!p || !(p.perGiorno > 0)) continue;
      const serve = Math.max(1, Math.ceil(p.perGiorno * GIORNI + p.perCoda - n));
      const pr = prezzi[m.id]?.prezzo;
      const costo = pr ? ` · circa ${this.eur(serve * pr)}` : '';
      const durata = Math.floor(p.durata);
      if (p.subito) out.push({ liv: 'rosso', ord: 0, testo: `<b>${m.nome}: ordina subito ${serve} pz</b>${costo}. ${n ? `Restano ${n} pz, bastano per circa ${durata} giorni lavorativi` : 'Scorta a zero'} e il fornitore ci mette ${DtfFile.ATTESA_GIORNI} giorni.` });
      else if (durata <= DtfFile.ATTESA_GIORNI + 15) out.push({ liv: 'giallo', ord: 1, testo: `<b>${m.nome}: ordina ${serve} pz entro il ${p.riordino.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}</b>${costo}. Restano circa ${durata} giorni lavorativi.` });
      if (durata <= DtfFile.ATTESA_GIORNI + 15) presto.push(m.nome);
      // Prezzo: aumentato e altrove costava meno
      const best = this.migliore(m.id);
      if (pr && best && best.prezzo < pr * 0.97) out.push({ liv: 'blu', ord: 2, testo: `<b>${m.nome}</b>: oggi ${this.eur(pr)}/pz, ma il ${this.data(best.data)} da ${escapeHtml(best.fornitore || 'un altro fornitore')} costava ${this.eur(best.prezzo)}/pz: chiedi lo stesso prezzo o ordina lì.` });
    }
    if (presto.length >= 2) {
      const sm = this.spedMedia();
      out.push({ liv: 'verde', ord: 1.5, testo: `<b>Un solo ordine per ${presto.join(', ')}</b>: servono tutti nelle prossime settimane${sm ? `, e ogni spedizione costa in media ${this.eur(sm)}: risparmi circa ${this.eur(sm * (presto.length - 1))}` : ': paghi una sola spedizione'}.` });
    }
    const aum = this.aumentiRecenti();
    if (aum.length) out.push({ liv: 'rosso', ord: 0.5, testo: `<b>Prezzi aumentati</b> negli ultimi 60 giorni: ${aum.map(x => `${this.nomeMat(x.materiale)} da ${this.eur(x.prima)} a ${this.eur(x.dopo)} (+${Math.round((x.dopo / x.prima - 1) * 100)}%, ${escapeHtml(x.fornitore || '')})`).join(' · ')}.` });
    if (!out.length) {
      const zero = DtfFile.MATERIALI.every(m => !(Number(q[m.id]) > 0));
      out.push({ liv: 'verde', ord: 9, testo: zero ? 'Inserisci le quantità o carica un DDT: da lì partono i consigli su cosa e quando ordinare.' : 'Nessun materiale da ordinare nelle prossime 3 settimane.' });
    }
    return out.sort((a, b) => a.ord - b.ord);
  },
  aumentiRecenti() {
    const da = localISODate(new Date(Date.now() - 60 * 864e5));
    return this.mie().filter(a => String(a.data || a.creato || '') >= da)
      .flatMap(a => (a.aumenti || []).map(x => ({ ...x, fornitore: a.fornitore })));
  },

  // ── Pezzi della pagina Scorte ──
  prezzoCard(id) {
    const p = this.prezzi()[id];
    if (!p?.prezzo) return '<span class="dff-scorta-prezzo is-vuoto" title="Carica un DDT per avere il prezzo">€ —/pz</span>';
    const su = this.aumentiRecenti().some(x => x.materiale === id);
    return `<span class="dff-scorta-prezzo ${su ? 'is-su' : ''}" title="Ultimo prezzo dal DDT del ${this.data(p.data)}${p.fornitore ? ` · ${escapeHtml(p.fornitore)}` : ''}">${this.eur(p.prezzo)}/pz${su ? ' ▲' : ''}</span>`;
  },

  html() {
    if (!this.lista && Date.now() - this.at > 60000) setTimeout(() => this.carica());
    const s = this.lista ? this.spesa() : null;
    const righeSpesa = s ? [...DtfFile.MATERIALI.map(m => ({ id: m.id, nome: m.nome, colore: m.colore })), { id: '', nome: DtfFile.reparto === 'dtf' ? 'Altro (polvere, ricambi…)' : 'Altro', colore: '#cbd5e1' }]
      .map(m => ({ ...m, ...(s.per[m.id] || { pezzi: 0, pezziAnno: 0, speso: 0, spesoAnno: 0 }) }))
      .filter(m => m.id || m.speso) : [];
    return `
      <section class="dff-acq-sez">
        <div class="dff-acq-head"><h3>Spese</h3>
          <div class="dff-acq-tasti">
            <button type="button" class="of-ai-btn dff-consigli-btn" onclick="DtfAcq.apriConsigli()" title="Cosa ordinare e quando, per risparmiare e non restare senza"><span class="of-ai-stella" aria-hidden="true">✦</span> Consigli</button>
            <button type="button" class="btn btn-primary" onclick="DtfAcq.apri()">${Icons.paperclip(15)} Carica DDT</button>
          </div></div>
        ${!s ? `<div class="empty-list">${this.errore ? `Spese non caricate: ${escapeHtml(this.errore)}` : 'Caricamento…'}</div>` : `
        <div class="dff-spesa-kpi">
          <div class="dtf-cq-k"><span>Speso nel ${s.anno}</span><strong>${this.eur(s.totAnno)}</strong></div>
          <div class="dtf-cq-k"><span>Spedizioni ${s.anno}</span><strong>${this.eur(s.spedAnno)}</strong></div>
          <div class="dtf-cq-k"><span>Speso in totale</span><strong>${this.eur(s.tot)}</strong></div>
          ${DtfFile.conMetri() ? `<div class="dtf-cq-k" title="Materiali e spedizioni dei DDT dal 9 ottobre 2026 ÷ metri stampati"><span>Materiale per metro</span><strong>${s.perMetro ? this.eur(s.perMetro) : '—'}</strong></div>` : ''}
        </div>
        <div class="dff-spesa">
          ${righeSpesa.map(m => {
            const p = this.prezzi()[m.id];
            return `<div class="dff-spesa-riga" style="--mat:${m.colore}"><span class="dff-scorta-dot" aria-hidden="true"></span><strong>${m.nome}</strong>
              <span><small>Prezzo</small>${p?.prezzo ? `${this.eur(p.prezzo)}/pz` : '—'}</span>
              <span><small>Pezzi ${s.anno}</small>${m.pezziAnno}</span>
              <span><small>Speso ${s.anno}</small>${this.eur(m.spesoAnno)}</span>
              <span><small>Speso totale</small>${this.eur(m.speso)}</span></div>`;
          }).join('')}
          <div class="dff-spesa-riga" style="--mat:#64748b"><span class="dff-scorta-dot" aria-hidden="true"></span><strong>Spedizioni</strong>
            <span><small>Media a ordine</small>${this.spedMedia() != null ? this.eur(this.spedMedia()) : '—'}</span><span></span>
            <span><small>Speso ${s.anno}</small>${this.eur(s.spedAnno)}</span><span><small>Speso totale</small>${this.eur(s.spedTot)}</span></div>
        </div>`}
      </section>
      <section class="dff-acq-sez">
        <h3>Storico ordinazioni</h3>
        ${!this.lista ? '' : this.mie().length ? `<div class="dff-storico">${this.mie().map(a => this._acquisto(a)).join('')}</div>`
          : '<div class="empty-list">Nessun DDT caricato. Con «Carica DDT» le quantità arrivano da sole nelle scorte.</div>'}
      </section>`;
  },

  _acquisto(a) {
    const aum = a.aumenti || [];
    const righe = (a.righe || []).map(r => `<span class="dff-acq-chip ${aum.some(x => x.materiale === r.materiale) ? 'is-su' : ''}">${r.quantita ?? '?'} × ${escapeHtml(r.materiale ? this.nomeMat(r.materiale) : r.descrizione || 'Altro')}${Number(r.prezzo) ? ` · ${this.eur(r.prezzo)}` : ''}</span>`).join('');
    return `<article class="dff-acq">
      <div class="dff-acq-main"><strong>${this.data(a.data)} · ${escapeHtml(a.fornitore || 'Fornitore')}</strong>
        <span>${a.numero ? `DDT ${escapeHtml(a.numero)} · ` : ''}caricato da ${escapeHtml(a.utente || '—')}</span></div>
      <div class="dff-acq-righe">${righe}${aum.length ? `<span class="dff-acq-chip is-su">Prezzo aumentato: ${aum.map(x => `${this.nomeMat(x.materiale)} +${Math.round((x.dopo / x.prima - 1) * 100)}%`).join(', ')}</span>` : ''}</div>
      <div class="dff-acq-num"><small>Spedizione</small>${a.spedizione != null ? this.eur(a.spedizione) : '—'}</div>
      <div class="dff-acq-num"><small>Totale</small><b>${a.totale != null ? this.eur(a.totale) : '—'}</b></div>
      ${a.file_path ? `<button type="button" class="btn btn-secondary btn-sm" onclick="DtfAcq.apriFile('${a.id}')">Apri DDT</button>` : '<span></span>'}
    </article>`;
  },

  apriConsigli() {
    const el = document.getElementById('dtf-ddt-modal');
    if (!el) return;
    el.innerHTML = `
      <div class="modal" style="max-width:820px;" role="dialog" aria-modal="true" aria-labelledby="dtf-cons-title">
        <div class="modal-header"><h2 id="dtf-cons-title"><span class="of-ai-stella" aria-hidden="true">✦</span> Consigli</h2>
          <button class="btn-icon" onclick="closeModal('dtf-ddt-modal')" aria-label="Chiudi">${Icons.x()}</button></div>
        <div class="modal-body"><div class="dff-consigli">${this.consigli().map(c => `<p class="dff-consiglio is-${c.liv}">${c.testo}</p>`).join('')}</div></div>
      </div>`;
    el.classList.add('active');
    el.onclick = (e) => { if (e.target === el) closeModal('dtf-ddt-modal'); };
  },

  async apriFile(id) {
    const a = (this.lista || []).find(x => x.id === id);
    if (!a?.file_path) return;
    const w = window.open('', '_blank');
    const { data, error } = await supabaseClient.storage.from('ddt-materiali').createSignedUrl(a.file_path, 3600);
    if (error || !data?.signedUrl) { w?.close(); showToast('DDT non trovato', 'error'); return; }
    if (w) w.location = data.signedUrl; else window.location.href = data.signedUrl;
  },

  // ── Carica DDT (finestra) ──
  apri() {
    this.bozza = null;
    this._modal();
    const modal = document.getElementById('dtf-ddt-modal');
    modal.classList.add('active');
    modal.onclick = (e) => { if (e.target === modal && !this.bozza?.salvando) closeModal('dtf-ddt-modal'); };
  },

  _modal() {
    const b = this.bozza;
    const el = document.getElementById('dtf-ddt-modal');
    if (!el) return;
    let corpo;
    if (!b) corpo = `
      <label class="dff-ddt-drop" ondragover="event.preventDefault();this.classList.add('is-sopra')" ondragleave="this.classList.remove('is-sopra')"
        ondrop="event.preventDefault();this.classList.remove('is-sopra');DtfAcq.leggi(event.dataTransfer.files[0])">
        <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" hidden onchange="DtfAcq.leggi(this.files[0])">
        ${Icons.paperclip(26)}<strong>Scegli o trascina il DDT</strong><span>PDF o foto · lo legge Claude, poi controlli tu prima di caricare</span>
      </label>`;
    else if (b.leggendo) corpo = `<div class="empty-list">Sto leggendo «${escapeHtml(b.nome)}»…</div>`;
    else if (b.errore) corpo = `<div class="empty-list">${escapeHtml(b.errore)}</div><div class="modal-footer"><button type="button" class="btn btn-secondary" onclick="DtfAcq.bozza=null;DtfAcq._modal()">Riprova</button></div>`;
    else corpo = this._form();
    el.innerHTML = `
      <div class="modal" style="max-width:980px;" role="dialog" aria-modal="true" aria-labelledby="dtf-ddt-title">
        <div class="modal-header"><h2 id="dtf-ddt-title">Carica DDT</h2>
          <button class="btn-icon" onclick="closeModal('dtf-ddt-modal')" aria-label="Chiudi">${Icons.x()}</button></div>
        <div class="modal-body dff-ddt">${corpo}</div>
      </div>`;
  },

  async leggi(file) {
    if (!file) return;
    const tipo = file.type === 'image/jpg' ? 'image/jpeg' : file.type;
    if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(tipo)) { showToast('Carica un PDF o una foto', 'error'); return; }
    if (file.size > 15 * 1024 * 1024) { showToast('File troppo grande (massimo 15 MB)', 'error'); return; }
    this.bozza = { nome: file.name, tipo, file, leggendo: true, reparto: DtfFile.reparto };
    this._modal();
    try {
      const data = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = ko; r.readAsDataURL(file); });
      const { data: res, error } = await supabaseClient.functions.invoke('dtf-ddt', { body: { tipo, data, nome: file.name, materiali: DtfFile.MATERIALI.map(m => ({ id: m.id, nome: m.nome })) } });
      let msg = res?.error;
      if (error && !msg) { try { msg = (await error.context?.json?.())?.error; } catch { /* niente */ } }
      if (error || !res?.success) throw new Error(msg || error?.message || 'Lettura non riuscita');
      const d = res.ddt;
      this.bozza = { ...this.bozza, leggendo: false, ddt: {
        fornitore: d.fornitore || '', numero: d.numero || '', data: /^\d{4}-\d{2}-\d{2}$/.test(d.data) ? d.data : localISODate(new Date()),
        righe: (d.righe || []).map(r => ({ materiale: r.materiale || '', descrizione: r.descrizione || '', quantita: r.quantita, prezzo: r.prezzo, totale: r.totale })),
        spedizione: d.spedizione, totale: d.totale, dubbi: d.dubbi || '', reparto: this.bozza.reparto } };
    } catch (e) {
      console.error('[ddt]', e);
      this.bozza = { ...this.bozza, leggendo: false, errore: `Non sono riuscito a leggere il DDT: ${e.message}` };
    }
    this._modal();
  },

  // Aggiorna un campo della bozza senza ridisegnare (solo i segnali di prezzo)
  campo(k, v, i) {
    const d = this.bozza?.ddt; if (!d) return;
    if (i == null) d[k] = ['spedizione', 'totale'].includes(k) ? this.num(v) : v;
    else {
      d.righe[i][k] = ['quantita', 'prezzo', 'totale'].includes(k) ? this.num(v) : v;
      const s = document.getElementById(`ddt-segnale-${i}`);
      if (s) s.innerHTML = this._segnale(d.righe[i]);
    }
  },
  aggiungiRiga() { this.bozza.ddt.righe.push({ materiale: '', descrizione: '', quantita: null, prezzo: null, totale: null }); this._modal(); },
  togliRiga(i) { this.bozza.ddt.righe.splice(i, 1); this._modal(); },

  _segnale(r) {
    const prima = this.prezzi()[r.materiale]?.prezzo, ora = Number(r.prezzo);
    if (!r.materiale || !prima || !(ora > 0)) return '';
    if (ora > prima * 1.005) return `<b class="dtf-info is-rosso">+${Math.round((ora / prima - 1) * 100)}% (prima ${this.eur(prima)})</b>`;
    if (ora < prima * 0.995) return `<b class="dtf-info is-verde">−${Math.round((1 - ora / prima) * 100)}% (prima ${this.eur(prima)})</b>`;
    return '';
  },

  _form() {
    const d = this.bozza.ddt;
    const opt = (sel) => [...DtfFile.MATERIALI.map(m => [m.id, m.nome]), ['', 'Altro']]
      .map(([id, n]) => `<option value="${id}" ${id === sel ? 'selected' : ''}>${n}</option>`).join('');
    const v = (x) => x == null ? '' : String(x).replace('.', ',');
    return `
      ${d.dubbi ? `<p class="dff-consiglio is-giallo"><b>Da controllare:</b> ${escapeHtml(d.dubbi)}</p>` : ''}
      <div class="dff-ddt-testa">
        <label><small>Fornitore</small><input class="form-input" value="${escapeHtml(d.fornitore)}" oninput="DtfAcq.campo('fornitore', this.value)"></label>
        <label><small>Numero DDT</small><input class="form-input" value="${escapeHtml(d.numero)}" oninput="DtfAcq.campo('numero', this.value)"></label>
        <label><small>Data</small><input class="form-input" type="date" value="${d.data}" oninput="DtfAcq.campo('data', this.value)"></label>
      </div>
      <div class="dff-ddt-righe">
        <div class="dff-ddt-riga is-head"><span>Materiale</span><span>Descrizione sul DDT</span><span>Pezzi</span><span>€/pz</span><span>Totale riga</span><span></span><span></span></div>
        ${d.righe.map((r, i) => `<div class="dff-ddt-riga">
          <select class="form-input" onchange="DtfAcq.campo('materiale', this.value, ${i})">${opt(r.materiale)}</select>
          <input class="form-input" value="${escapeHtml(r.descrizione)}" oninput="DtfAcq.campo('descrizione', this.value, ${i})">
          <input class="form-input" inputmode="decimal" value="${v(r.quantita)}" oninput="DtfAcq.campo('quantita', this.value, ${i})">
          <input class="form-input" inputmode="decimal" value="${v(r.prezzo)}" oninput="DtfAcq.campo('prezzo', this.value, ${i})">
          <input class="form-input" inputmode="decimal" value="${v(r.totale)}" oninput="DtfAcq.campo('totale', this.value, ${i})">
          <span id="ddt-segnale-${i}">${this._segnale(r)}</span>
          <button type="button" class="btn-icon" onclick="DtfAcq.togliRiga(${i})" aria-label="Togli la riga">${Icons.x()}</button>
        </div>`).join('')}
        <button type="button" class="btn btn-secondary btn-sm" onclick="DtfAcq.aggiungiRiga()">+ Riga</button>
      </div>
      <div class="dff-ddt-testa">
        <label><small>Spedizione (IVA esclusa)</small><input class="form-input" inputmode="decimal" value="${v(d.spedizione)}" oninput="DtfAcq.campo('spedizione', this.value)"></label>
        <label><small>Totale documento (IVA esclusa)</small><input class="form-input" inputmode="decimal" value="${v(d.totale)}" oninput="DtfAcq.campo('totale', this.value)"></label>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="closeModal('dtf-ddt-modal')">Annulla</button>
        <button type="button" class="btn btn-primary" id="ddt-conferma" onclick="DtfAcq.conferma()">Carica nelle scorte</button>
      </div>`;
  },

  async conferma() {
    const b = this.bozza, d = b?.ddt;
    if (!d || b.salvando) return;
    const righe = d.righe.filter(r => r.materiale || r.descrizione || r.quantita);
    if (righe.some(r => r.materiale && !(Number(r.quantita) > 0))) { showToast('Scrivi i pezzi di ogni materiale', 'error'); return; }
    b.salvando = true;
    const btn = document.getElementById('ddt-conferma'); if (btn) { btn.disabled = true; btn.textContent = 'Carico…'; }
    try {
      // 1. File del DDT
      const sicuro = b.nome.normalize('NFD').replace(/[^\w.\-]+/g, '_').slice(-80);
      const percorso = `${d.data.slice(0, 4)}/${Date.now()}-${sicuro}`;
      const up = await supabaseClient.storage.from('ddt-materiali').upload(percorso, b.file, { contentType: b.tipo });
      if (up.error) throw up.error;
      // 2. Prezzi: aggiornati se il DDT non è più vecchio dell'ultimo prezzo; aumenti segnalati
      const sc = DtfFile.scorte(), prezzi = { ...(sc.prezzi || {}) }, aumenti = [], nuove = { ...sc };
      for (const r of righe) {
        if (!r.materiale) continue;
        nuove[r.materiale] = (Number(nuove[r.materiale]) || 0) + Number(r.quantita);
        const pr = Number(r.prezzo) || (Number(r.totale) && Number(r.quantita) ? Number(r.totale) / Number(r.quantita) : 0);
        if (!(pr > 0)) continue;
        const vecchio = prezzi[r.materiale];
        if (vecchio?.prezzo && pr > vecchio.prezzo * 1.005) aumenti.push({ materiale: r.materiale, prima: vecchio.prezzo, dopo: Math.round(pr * 100) / 100 });
        if (!vecchio || String(d.data) >= String(vecchio.data || '')) prezzi[r.materiale] = { prezzo: Math.round(pr * 100) / 100, data: d.data, fornitore: d.fornitore };
      }
      // 3. DDT salvato
      const { error } = await supabaseClient.from('dtf_acquisti').insert({
        reparto: d.reparto || DtfFile.reparto, data: d.data, fornitore: d.fornitore.trim(), numero: d.numero.trim(), file_path: percorso, file_nome: b.nome,
        righe, spedizione: d.spedizione, totale: d.totale, aumenti, utente: TCAuth.getNickname() });
      if (error) { supabaseClient.storage.from('ddt-materiali').remove([percorso]); throw error; }
      // 4. Scorte e storico delle quantità
      await TCFactory.setSetting('dtf_materiali', { ...nuove, prezzi, aggiornato: new Date().toISOString() });
      const log = righe.filter(r => r.materiale).map(r => ({ at: new Date().toISOString(), materiale: r.materiale, quantita: nuove[r.materiale], delta: Number(r.quantita),
        nota: `DDT ${d.numero || ''} ${d.fornitore || ''}`.trim(), utente: TCAuth.getNickname() }));
      if (log.length) {
        const { error: e2 } = await supabaseClient.from('dtf_materiali_log').insert(log);
        if (e2) console.error('[ddt log]', e2); else DtfFile.storico?.log.push(...log);
      }
      closeModal('dtf-ddt-modal');
      this.bozza = null;
      showToast(aumenti.length ? `DDT caricato · PREZZO AUMENTATO: ${aumenti.map(x => `${this.nomeMat(x.materiale)} +${Math.round((x.dopo / x.prima - 1) * 100)}%`).join(', ')}` : 'DDT caricato: scorte aggiornate', aumenti.length ? 'error' : 'success');
      await this.carica();
    } catch (e) {
      console.error('[ddt conferma]', e);
      b.salvando = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Carica nelle scorte'; }
      showToast(`Non caricato: ${e.message || 'riprova'}`, 'error');
    }
  },
};

window.DtfAcq = DtfAcq;
