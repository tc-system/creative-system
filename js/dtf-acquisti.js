/* Scorte: acquisti dei materiali di stampa dai DDT (2026-12-13)
 * - Carica DDT (tasto in alto in Scorte, vale per tutte le sezioni): PDF o foto dal computer, oppure col QR
 *   dal telefono (cs.pngs.it/ddt.html?t=<token>, js/ddt-telefono.js). La funzione dtf-ddt legge il DDT con Claude,
 *   salva i file (bucket ddt-materiali) e una riga in dtf_acquisti «da confermare».
 * - Arrivi da confermare: si controllano e si confermano; alla conferma ogni riga va nella sua sezione
 *   (DTF, Sublimazione, Grande formato), le quantità si aggiungono (dtf_materiali + dtf_materiali_log),
 *   il prezzo per pezzo si aggiorna da quel DDT in poi (dtf_materiali.prezzi, aumenti segnalati)
 *   e il fornitore nuovo si salva in anagrafica (suppliers).
 * - Spese, storico e consigli: per sezione; i Consigli (tasto in alto) sono di tutte le sezioni. */

const DtfAcq = {
  lista: null, at: 0, errore: null,
  bozza: null,       // arrivo aperto nel modulo: { id, ddt, allegati, salvando }
  caricando: null,   // { nomi, errore }
  qr: null,          // { token, visto, timer }
  fornitori: null,   // [{ id, nome }]

  eur(n) { return '€ ' + (Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); },
  mat(id) { return DtfFile.TUTTI.find(m => m.id === id); },
  nomeMat(id) { return this.mat(id)?.nome || 'Altro'; },
  // Sezioni delle scorte + abbigliamento e altro (solo spese e fornitori, niente scorte)
  EXTRA: { abb: 'Abbigliamento', altro: 'Altro' },
  SOCIETA: ['ragione_sociale', 'piva', 'codice_fiscale', 'indirizzo', 'cap', 'citta', 'provincia', 'nazione', 'pec', 'sdi', 'iban'],
  repRiga(r, a) { return this.mat(r.materiale)?.reparto || r.reparto || (['dtf', 'sub', 'gf', 'abb', 'altro'].includes(a?.reparto) ? a.reparto : 'dtf'); },
  confermati() { return (this.lista || []).filter(a => a.stato !== 'da_confermare'); },
  arrivi() { return (this.lista || []).filter(a => a.stato === 'da_confermare').sort((a, b) => String(a.creato).localeCompare(String(b.creato))); },
  // DDT da confermare: uno per tasto se sono pochi, altrimenti un tasto solo che apre il primo (caricamento a lotti)
  arriviHtml() {
    const arrivi = this.arrivi();
    if (arrivi.length > 2) return `<button type="button" class="dff-arrivo" onclick="DtfAcq.apriArrivo('${arrivi[0].id}')" title="DDT letti, da controllare e confermare uno dopo l'altro">
      ${Icons.package(16)}<span><b>Da confermare</b> ${arrivi.length} DDT</span></button>`;
    return arrivi.map(a => `<button type="button" class="dff-arrivo" onclick="DtfAcq.apriArrivo('${a.id}')" title="DDT letto, da controllare e confermare">
      ${Icons.package(16)}<span><b>Da confermare</b> ${escapeHtml(a.fornitore || 'DDT')}${a.numero ? ` n. ${escapeHtml(a.numero)}` : ''}</span></button>`).join('');
  },
  // Righe della sezione aperta e DDT che ne hanno
  righeMie(a) { return (a.righe || []).filter(r => this.repRiga(r, a) === DtfFile.reparto); },
  mie() { return this.confermati().filter(a => this.righeMie(a).length); },
  // Quota della spedizione della sezione: in proporzione agli importi delle righe
  quotaSped(a) {
    const imp = (r) => Number(r.totale) || (Number(r.prezzo) || 0) * (Number(r.quantita) || 0);
    const tutte = (a.righe || []).reduce((t, r) => t + imp(r), 0), mie = this.righeMie(a).reduce((t, r) => t + imp(r), 0);
    const quota = tutte > 0 ? mie / tutte : this.righeMie(a).length / Math.max(1, (a.righe || []).length);
    return a.spedizione == null ? null : (Number(a.spedizione) || 0) * quota;
  },
  prezzi() { return DtfFile.scorte().prezzi || {}; },
  data(iso) { return iso ? new Date(String(iso).slice(0, 10) + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; },
  num(v) { const n = Number(String(v ?? '').replace(',', '.')); return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null; },

  ridisegna() {
    if (typeof Nav !== 'undefined' && Nav.current === 'scorte' && typeof renderScortePage === 'function') renderScortePage();
    if (typeof Nav !== 'undefined' && Nav.current === 'fornitori' && typeof renderFornitoriPage === 'function') renderFornitoriPage();
  },
  async carica() {
    this.at = Date.now();
    const { data, error } = await supabaseClient.from('dtf_acquisti').select('*')
      .order('data', { ascending: false, nullsFirst: false }).order('creato', { ascending: false }).limit(1000);
    if (error) { console.error('[dtf acquisti]', error); this.errore = error.message; this.at = 0; }
    else { this.lista = data || []; this.errore = null; }
    this.ridisegna();
  },
  async caricaFornitori() {
    const { data } = await supabaseClient.from('suppliers').select('*').order('nome');
    this.fornitori = data || [];
  },
  fornitore(nome) {
    const n = String(nome || '').trim().toLowerCase();
    return n ? (this.fornitori || []).find(f => f.nome.toLowerCase() === n) || null : null;
  },

  // ── Spese della sezione ──
  spesa() {
    const anno = String(new Date().getFullYear());
    const per = {}; let spedAnno = 0, spedTot = 0, totAnno = 0, tot = 0, dalInizio = 0;
    for (const a of this.mie()) {
      const inAnno = String(a.data || a.creato || '').startsWith(anno);
      const sped = this.quotaSped(a) || 0;
      spedTot += sped; if (inAnno) spedAnno += sped;
      for (const r of this.righeMie(a)) {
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
    const r = DtfFile.conMetri() ? DtfFile.ritmo() : null;
    return { per, spedAnno, spedTot, totAnno, tot, perMetro: r?.metri && dalInizio ? dalInizio / r.metri : null, anno };
  },

  // Prezzo più basso per pezzo negli ultimi 12 mesi, con fornitore
  migliore(id) {
    const da = localISODate(new Date(Date.now() - 365 * 864e5));
    let best = null;
    for (const a of this.confermati()) {
      if (String(a.data || '') < da) continue;
      for (const r of a.righe || []) if (r.materiale === id && Number(r.prezzo) > 0 && (!best || Number(r.prezzo) < best.prezzo)) best = { prezzo: Number(r.prezzo), fornitore: a.fornitore, data: a.data };
    }
    return best;
  },
  spedMedia() {
    const s = this.confermati().filter(a => a.spedizione != null).map(a => Number(a.spedizione) || 0);
    return s.length ? s.reduce((t, x) => t + x, 0) / s.length : null;
  },

  // ── Consigli: di tutte le sezioni ──
  consigliSezione() {
    const q = DtfFile.scorte(), prezzi = this.prezzi(), out = [];
    const GIORNI = 40;   // un ordine copre circa due mesi lavorativi
    const presto = [], sez = DtfFile.REPARTI[DtfFile.reparto].nome;
    for (const m of DtfFile.MATERIALI) {
      const n = Number(q[m.id]) || 0;
      const p = DtfFile.previsione(m.id, n);
      const nome = `${sez} · ${m.nome}`;
      if (p?.impara) {
        if (!n) out.push({ liv: 'rosso', ord: 0, testo: `<b>${nome}: scorta a zero.</b> Il consumo non è ancora imparato: scala 1 a ogni pezzo finito.` });
        continue;
      }
      if (!p || !(p.perGiorno > 0)) continue;
      const serve = Math.max(1, Math.ceil(p.perGiorno * GIORNI + (p.perCoda || 0) - n));
      const pr = prezzi[m.id]?.prezzo;
      const costo = pr ? ` · circa ${this.eur(serve * pr)}` : '';
      const durata = Math.floor(p.durata);
      if (p.subito) out.push({ liv: 'rosso', ord: 0, testo: `<b>${nome}: ordina subito ${serve} pz</b>${costo}. ${n ? `Restano ${n} pz, bastano per circa ${durata} giorni lavorativi` : 'Scorta a zero'} e il fornitore ci mette ${DtfFile.ATTESA_GIORNI} giorni.` });
      else if (durata <= DtfFile.ATTESA_GIORNI + 15) out.push({ liv: 'giallo', ord: 1, testo: `<b>${nome}: ordina ${serve} pz entro il ${p.riordino.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}</b>${costo}. Restano circa ${durata} giorni lavorativi.` });
      if (durata <= DtfFile.ATTESA_GIORNI + 15) presto.push(nome);
      const best = this.migliore(m.id);
      if (pr && best && best.prezzo < pr * 0.97) out.push({ liv: 'blu', ord: 2, testo: `<b>${nome}</b>: oggi ${this.eur(pr)}/pz, ma il ${this.data(best.data)} da ${escapeHtml(best.fornitore || 'un altro fornitore')} costava ${this.eur(best.prezzo)}/pz: chiedi lo stesso prezzo o ordina lì.` });
    }
    return { out, presto };
  },
  consigli() {
    const prima = DtfFile.reparto, out = [], presto = [];
    for (const rep of Object.keys(DtfFile.REPARTI)) {
      DtfFile.reparto = rep;
      if (!DtfFile.MATERIALI.length) continue;
      const c = this.consigliSezione();
      out.push(...c.out); presto.push(...c.presto);
    }
    DtfFile.reparto = prima;
    if (presto.length >= 2) {
      const sm = this.spedMedia();
      out.push({ liv: 'verde', ord: 1.5, testo: `<b>Ordini insieme</b> ${presto.join(', ')}: servono tutti nelle prossime settimane${sm ? `, e ogni spedizione costa in media ${this.eur(sm)}: con lo stesso fornitore risparmi fino a ${this.eur(sm * (presto.length - 1))}` : ': con lo stesso fornitore paghi una sola spedizione'}.` });
    }
    const aum = this.aumentiRecenti();
    if (aum.length) out.push({ liv: 'rosso', ord: 0.5, testo: `<b>Prezzi aumentati</b> negli ultimi 60 giorni: ${aum.map(x => `${this.nomeMat(x.materiale)} da ${this.eur(x.prima)} a ${this.eur(x.dopo)} (+${Math.round((x.dopo / x.prima - 1) * 100)}%, ${escapeHtml(x.fornitore || '')})`).join(' · ')}.` });
    if (this.arrivi().length) out.push({ liv: 'giallo', ord: 0.2, testo: `<b>${this.arrivi().length === 1 ? '1 DDT arrivato' : `${this.arrivi().length} DDT arrivati`} da confermare</b>: finché non li confermi le scorte non li contano.` });
    if (!out.length) out.push({ liv: 'verde', ord: 9, testo: 'Niente da ordinare nelle prossime 3 settimane.' });
    return out.sort((a, b) => a.ord - b.ord);
  },
  aumentiRecenti(soloSezione = false) {
    const da = localISODate(new Date(Date.now() - 60 * 864e5));
    return (soloSezione ? this.mie() : this.confermati()).filter(a => String(a.data || a.creato || '') >= da)
      .flatMap(a => (a.aumenti || []).map(x => ({ ...x, fornitore: a.fornitore })));
  },

  // ── Barra in alto in Scorte: arrivi da confermare, Consigli, Carica DDT ──
  barra() {
    if (!this.lista && Date.now() - this.at > 60000) setTimeout(() => this.carica());
    return `<div class="dff-barra">
      ${this.arriviHtml()}
      ${this.lista ? this._riscontroHtml() : ''}
      <button type="button" class="of-ai-btn dff-consigli-btn" onclick="DtfAcq.apriConsigli()" title="Cosa ordinare e quando, per risparmiare e non restare senza"><span class="of-ai-stella" aria-hidden="true">✦</span> Consigli</button>
      <button type="button" class="btn btn-primary dff-ddt-btn" onclick="DtfAcq.apri()">${Icons.paperclip(15)} Carica DDT</button>
    </div>`;
  },

  // ── Pezzi della sezione ──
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
    const mie = this.mie();
    const spedMie = mie.map(a => this.quotaSped(a)).filter(x => x != null);
    return `
      <section class="dff-acq-sez">
        <h3>Spese</h3>
        ${!s ? `<div class="empty-list">${this.errore ? `Spese non caricate: ${escapeHtml(this.errore)}` : 'Caricamento…'}</div>` : `
        <div class="dff-spesa-kpi" style="--n:${DtfFile.conMetri() ? 4 : 3}">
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
            <span><small>Media a ordine</small>${spedMie.length ? this.eur(spedMie.reduce((t, x) => t + x, 0) / spedMie.length) : '—'}</span><span></span>
            <span><small>Speso ${s.anno}</small>${this.eur(s.spedAnno)}</span><span><small>Speso totale</small>${this.eur(s.spedTot)}</span></div>
        </div>`}
      </section>
      <section class="dff-acq-sez">
        <h3>Storico ordinazioni</h3>
        ${!this.lista ? '' : mie.length ? `<div class="dff-storico">${mie.map(a => this._acquisto(a)).join('')}</div>`
          : '<div class="empty-list">Nessun DDT per questa sezione. Con «Carica DDT» in alto le quantità arrivano da sole.</div>'}
      </section>`;
  },

  _acquisto(a) {
    const aum = a.aumenti || [];
    const altre = [...new Set((a.righe || []).map(r => this.repRiga(r, a)).filter(x => x !== DtfFile.reparto))].map(x => DtfFile.REPARTI[x]?.nome).filter(Boolean);
    const righe = this.righeMie(a).map(r => `<span class="dff-acq-chip ${aum.some(x => x.materiale === r.materiale) ? 'is-su' : ''}">${r.quantita ?? '?'} × ${escapeHtml(r.materiale ? this.nomeMat(r.materiale) : r.descrizione || 'Altro')}${Number(r.prezzo) ? ` · ${this.eur(r.prezzo)}` : ''}</span>`).join('');
    const sped = this.quotaSped(a);
    const file = (a.allegati?.length ? a.allegati : a.file_path ? [{ path: a.file_path }] : []);
    return `<article class="dff-acq">
      <div class="dff-acq-main"><strong>${this.data(a.data)} · ${escapeHtml(a.fornitore || 'Fornitore')}</strong>
        <span>${a.numero ? `DDT ${escapeHtml(a.numero)} · ` : ''}caricato da ${escapeHtml(a.utente || '—')}${altre.length ? ` · anche ${altre.join(', ')}` : ''}</span></div>
      <div class="dff-acq-righe">${righe}${aum.length ? `<span class="dff-acq-chip is-su">Prezzo aumentato: ${aum.map(x => `${this.nomeMat(x.materiale)} +${Math.round((x.dopo / x.prima - 1) * 100)}%`).join(', ')}</span>` : ''}</div>
      <div class="dff-acq-num"><small>Spedizione</small>${sped != null ? this.eur(sped) : '—'}</div>
      <div class="dff-acq-num"><small>Totale DDT</small><b>${a.totale != null ? this.eur(a.totale) : '—'}</b></div>
      <div class="dff-acq-file">${file.map((f, i) => `<button type="button" class="btn btn-secondary btn-sm" onclick="DtfAcq.apriFile('${a.id}', ${i})">${file.length > 1 ? `Pag. ${i + 1}` : 'Apri DDT'}</button>`).join('')}</div>
    </article>`;
  },

  apriConsigli() {
    const el = document.getElementById('dtf-ddt-modal');
    if (!el) return;
    this._chiudiQr();
    el.innerHTML = `
      <div class="modal" style="max-width:820px;" role="dialog" aria-modal="true" aria-labelledby="dtf-cons-title">
        <div class="modal-header"><h2 id="dtf-cons-title"><span class="of-ai-stella" aria-hidden="true">✦</span> Consigli</h2>
          <button class="btn-icon" onclick="closeModal('dtf-ddt-modal')" aria-label="Chiudi">${Icons.x()}</button></div>
        <div class="modal-body"><div class="dff-consigli">${this.storicoPronto() ? this.consigli().map(c => `<p class="dff-consiglio is-${c.liv}">${c.testo}</p>`).join('') : '<div class="empty-list">Calcolo…</div>'}</div></div>
      </div>`;
    el.classList.add('active');
    el.onclick = (e) => { if (e.target === el) closeModal('dtf-ddt-modal'); };
    if (!this.storicoPronto()) DtfFile.caricaStorico().then(() => { if (el.classList.contains('active') && el.querySelector('#dtf-cons-title')) this.apriConsigli(); });
  },
  storicoPronto() { return !!DtfFile.storico && !!this.lista; },

  async apriFile(id, i = 0) {
    const a = (this.lista || []).find(x => x.id === id);
    const path = a?.allegati?.[i]?.path || (i === 0 ? a?.file_path : null);
    if (!path) return;
    const w = window.open('', '_blank');
    const { data, error } = await supabaseClient.storage.from('ddt-materiali').createSignedUrl(path, 3600);
    if (error || !data?.signedUrl) { w?.close(); showToast('DDT non trovato', 'error'); return; }
    if (w) w.location = data.signedUrl; else window.location.href = data.signedUrl;
  },

  // ── Carica DDT: file dal computer o foto dal telefono (QR) ──
  urlTelefono(token) {
    const base = ['127.0.0.1', 'localhost'].includes(location.hostname) ? 'https://cs.pngs.it' : location.origin;
    return `${base}/ddt.html?t=${token}`;
  },
  async apri() {
    this.bozza = null; this.caricando = null; this.lotto = null;
    const el = document.getElementById('dtf-ddt-modal');
    el.classList.add('active');
    el.onclick = (e) => { if (e.target === el && !this.caricando) closeModal('dtf-ddt-modal'); };
    this._chiudiQr();
    const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b % 64]).join('');
    this.qr = { token, pronto: false };
    this._modal();
    const { error } = await supabaseClient.from('dtf_ddt_token').insert({ token, creato_da: TCAuth.getNickname() });
    if (error) { console.error('[ddt qr]', error); this.qr = { errore: true }; this._modal(); return; }
    this.qr.pronto = true;
    this._modal();
    // Il telefono manda il DDT: si apre da solo qui
    this.qr.timer = setInterval(async () => {
      const aperto = document.getElementById('dtf-ddt-modal')?.classList.contains('active');
      if (!aperto || !this.qr?.token) { this._chiudiQr(); return; }
      const { data } = await supabaseClient.from('dtf_ddt_token').select('ultimo_acquisto').eq('token', this.qr.token).maybeSingle();
      if (data?.ultimo_acquisto && data.ultimo_acquisto !== this.qr.visto) {
        this.qr.visto = data.ultimo_acquisto;
        await this.carica();
        this.apriArrivo(data.ultimo_acquisto);
      }
    }, 3000);
  },
  _chiudiQr() { if (this.qr?.timer) clearInterval(this.qr.timer); this.qr = null; },

  _qrSvg(testo) {
    try { const q = qrcode(0, 'M'); q.addData(testo); q.make(); return q.createSvgTag({ cellSize: 5, margin: 2, scalable: true }); }
    catch { return ''; }
  },

  _modal() {
    const el = document.getElementById('dtf-ddt-modal');
    if (!el) return;
    let corpo;
    if (this.bozza) corpo = this._form();
    else if (this.lotto) corpo = this._lottoHtml();
    else if (this.caricando && !this.caricando.errore) corpo = `<div class="empty-list">Sto leggendo ${escapeHtml(this.caricando.nomi)}…<br>Poi ti mostro cosa è arrivato da controllare.</div>`;
    else {
      const qr = this.qr;
      corpo = `
        ${this.caricando?.errore ? `<p class="dff-consiglio is-rosso">${escapeHtml(this.caricando.errore)}</p>` : ''}
        <div class="dff-ddt-scelta">
          <label class="dff-ddt-drop" ondragover="event.preventDefault();this.classList.add('is-sopra')" ondragleave="this.classList.remove('is-sopra')"
            ondrop="event.preventDefault();this.classList.remove('is-sopra');DtfAcq.leggi(event.dataTransfer.files)">
            <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" multiple hidden onchange="DtfAcq.leggi(this.files)">
            ${Icons.paperclip(26)}<strong>Scegli o trascina il DDT</strong><span>Un DDT: PDF o foto, anche più pagine</span>
          </label>
          <label class="dff-ddt-drop is-lotto" ondragover="event.preventDefault();this.classList.add('is-sopra')" ondragleave="this.classList.remove('is-sopra')"
            ondrop="event.preventDefault();this.classList.remove('is-sopra');DtfAcq.leggiTanti(event.dataTransfer.files)">
            <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" multiple hidden onchange="DtfAcq.leggiTanti(this.files)">
            ${Icons.package(26)}<strong>Più DDT insieme</strong><span>Un file = un DDT. Ognuno con la sua data (quella scritta sul DDT); i DDT vecchi non cambiano le scorte di oggi</span>
          </label>
          <div class="dff-ddt-qr">
            ${qr?.errore ? '<span>QR non disponibile: riprova</span>' : qr?.pronto ? `<div class="dff-qr-img">${this._qrSvg(this.urlTelefono(qr.token))}</div>` : '<div class="dff-qr-img is-vuoto"></div>'}
            <strong>Fotografa col telefono</strong>
            <span>Inquadra il QR con la fotocamera: si apre la pagina per fotografare il DDT. Quando lo invii si apre qui da solo. Vale 30 minuti.</span>
          </div>
        </div>
        <p class="dff-nota">${this.lista ? this._riscontroHtml() + ' · ' : ''}Il DDT lo legge Claude: fornitore, materiali, pezzi, prezzi e spedizione. Prima di caricare le scorte lo controlli tu; ogni materiale va da solo nella sua sezione (DTF, Sublimazione, Grande formato). Il riscontro dice quanto la lettura era giusta: quando resta al 100% per qualche DDT si può passare al caricamento automatico.</p>`;
    }
    el.innerHTML = `
      <div class="modal" style="max-width:1000px;" role="dialog" aria-modal="true" aria-labelledby="dtf-ddt-title">
        <div class="modal-header"><h2 id="dtf-ddt-title">${this.bozza ? 'DDT arrivato: controlla e conferma' : 'Carica DDT'}</h2>
          <button class="btn-icon" onclick="closeModal('dtf-ddt-modal')" aria-label="Chiudi">${Icons.x()}</button></div>
        <div class="modal-body dff-ddt">${corpo}</div>
      </div>`;
  },

  async leggi(lista) {
    const files = [...(lista || [])].filter(Boolean);
    if (!files.length) return;
    for (const f of files) {
      const t = f.type === 'image/jpg' ? 'image/jpeg' : f.type;
      if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(t)) { showToast(`${f.name}: carica PDF o foto`, 'error'); return; }
      if (f.size > 15 * 1024 * 1024) { showToast(`${f.name}: troppo grande (massimo 15 MB)`, 'error'); return; }
    }
    this.caricando = { nomi: files.map(f => `«${f.name}»`).join(', ') };
    this._modal();
    try {
      const corpo = await Promise.all(files.map(f => new Promise((ok, ko) => {
        const r = new FileReader();
        r.onload = () => ok({ tipo: f.type === 'image/jpg' ? 'image/jpeg' : f.type, data: String(r.result).split(',')[1], nome: f.name });
        r.onerror = ko; r.readAsDataURL(f);
      })));
      const { data: res, error } = await supabaseClient.functions.invoke('dtf-ddt', { body: { files: corpo } });
      let msg = res?.error;
      if (error && !msg) { try { msg = (await error.context?.json?.())?.error; } catch { /* niente */ } }
      if (error || !res?.success) throw new Error(msg || error?.message || 'Lettura non riuscita');
      this.caricando = null;
      await this.carica();
      this.apriArrivo(res.acquisto.id, res.acquisto);
    } catch (e) {
      console.error('[ddt]', e);
      this.caricando = { errore: `Non sono riuscito a leggere il DDT: ${e.message}` };
      this._modal();
    }
  },

  // ── Più DDT insieme: un file = un DDT, letti tre alla volta; poi si confermano uno dopo l'altro ──
  async leggiTanti(lista) {
    const files = [...(lista || [])].filter(Boolean);
    if (!files.length) return;
    const tipo = (f) => f.type === 'image/jpg' ? 'image/jpeg' : f.type;
    const scartati = files.filter(f => !['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(tipo(f)) || f.size > 15 * 1024 * 1024);
    const buoni = files.filter(f => !scartati.includes(f));
    this._chiudiQr();
    this.lotto = { tot: buoni.length, fatti: 0, errori: scartati.map(f => ({ nome: f.name, msg: 'non è un PDF o una foto, o supera 15 MB' })), finito: false };
    this._modal();
    const leggiUno = async (f) => {
      try {
        const data = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = ko; r.readAsDataURL(f); });
        const { data: res, error } = await supabaseClient.functions.invoke('dtf-ddt', { body: { files: [{ tipo: tipo(f), data, nome: f.name }] } });
        let msg = res?.error;
        if (error && !msg) { try { msg = (await error.context?.json?.())?.error; } catch { /* niente */ } }
        if (error || !res?.success) throw new Error(msg || error?.message || 'lettura non riuscita');
      } catch (e) {
        console.error('[ddt lotto]', f.name, e);
        this.lotto.errori.push({ nome: f.name, msg: e.message });
        if (/limite di spesa/i.test(e.message)) this.lotto.fermo = e.message;
      }
      this.lotto.fatti++;
      if (document.getElementById('dtf-ddt-modal')?.classList.contains('active') && !this.bozza) this._modal();
    };
    const coda = [...buoni];
    await Promise.all(Array.from({ length: Math.min(3, coda.length) }, async () => {
      while (coda.length && !this.lotto.fermo) await leggiUno(coda.shift());
    }));
    this.lotto.finito = true;
    await this.carica();
    if (!this.bozza) this._modal();
  },
  _lottoHtml() {
    const l = this.lotto, letti = l.fatti - l.errori.filter(e => !/supera 15 MB|non è un PDF/.test(e.msg)).length;
    const n = this.arrivi().length;
    return `
      <div class="dff-lotto">
        <strong>${l.finito ? 'Lettura finita' : `Sto leggendo i DDT: ${l.fatti} di ${l.tot}`}</strong>
        <div class="dff-lotto-barra"><i style="width:${l.tot ? Math.round(l.fatti / l.tot * 100) : 100}%"></i></div>
        <span>${letti} ${letti === 1 ? 'letto' : 'letti'}${l.errori.length ? ` · ${l.errori.length} non ${l.errori.length === 1 ? 'riuscito' : 'riusciti'}` : ''}. Ogni DDT prende la data scritta sopra.</span>
        ${l.fermo ? `<p class="dff-consiglio is-rosso">${escapeHtml(l.fermo)}: gli altri non li ho letti.</p>` : ''}
        ${l.errori.length ? `<ul class="dff-lotto-errori">${l.errori.map(e => `<li><b>${escapeHtml(e.nome)}</b>: ${escapeHtml(e.msg)}</li>`).join('')}</ul>` : ''}
        ${l.finito && n ? `<p>Ora controllali: confermato uno, si apre il successivo.</p>
          <div class="modal-footer"><button type="button" class="btn btn-secondary" onclick="closeModal('dtf-ddt-modal')">Più tardi</button>
          <button type="button" class="btn btn-primary" onclick="DtfAcq.lotto=null;DtfAcq.apriArrivo('${this.arrivi()[0].id}')">Controlla i ${n} DDT</button></div>` : ''}
        ${l.finito ? '' : '<p class="dff-nota">Puoi lasciare aperta questa finestra: la lettura va avanti da sola. Se la chiudi, i DDT già inviati restano da confermare.</p>'}
      </div>`;
  },

  // ── Arrivo da confermare (modulo) ──
  async apriArrivo(id, gia = null) {
    const a = gia || (this.lista || []).find(x => x.id === id);
    if (!a) { showToast('DDT non trovato', 'error'); return; }
    this._chiudiQr();
    if (!this.fornitori) await this.caricaFornitori();
    const dataDdt = a.fornitore_info?.data_mancante ? '' : (a.data || '');
    this.bozza = { id: a.id, allegati: a.allegati || [], scorte: this.recente(dataDdt), scorteToccate: false, ddt: {
      fornitore: a.fornitore || '', numero: a.numero || '', data: dataDdt,
      righe: (a.righe || []).map(r => ({ materiale: r.materiale || '', reparto: this.repRiga(r, a), descrizione: r.descrizione || '', quantita: r.quantita, prezzo: r.prezzo, totale: r.totale })),
      spedizione: a.spedizione, totale: a.totale, info: a.fornitore_info || {} } };
    const el = document.getElementById('dtf-ddt-modal');
    el.classList.add('active');
    el.onclick = (e) => { if (e.target === el && !this.bozza?.salvando) closeModal('dtf-ddt-modal'); };
    this._modal();
  },

  // DDT degli ultimi 21 giorni: la merce è appena arrivata e va nelle scorte; quelli più vecchi solo nello storico
  recente(data) { return !!data && (Date.now() - new Date(`${data}T12:00:00`).getTime()) / 86400000 <= 21; },
  campo(k, v, i) {
    const d = this.bozza?.ddt; if (!d) return;
    if (k === 'data' && i == null && !this.bozza.scorteToccate) {
      this.bozza.scorte = this.recente(v);
      const c = document.getElementById('ddt-scorte'); if (c) c.checked = this.bozza.scorte;
    }
    if (i == null) {
      d[k] = ['spedizione', 'totale'].includes(k) ? this.num(v) : v;
      if (k === 'fornitore') { const s = document.getElementById('ddt-forn-nuovo'); if (s) s.innerHTML = this._fornNuovo(); }
      return;
    }
    const r = d.righe[i];
    if (k === 'materiale') {
      if (v.startsWith('altro:')) { r.materiale = ''; r.reparto = v.slice(6); }
      else { r.materiale = v; r.reparto = this.mat(v)?.reparto || r.reparto; }
    } else r[k] = ['quantita', 'prezzo', 'totale'].includes(k) ? this.num(v) : v;
    const s = document.getElementById(`ddt-segnale-${i}`);
    if (s) s.innerHTML = this._segnale(r);
  },
  aggiungiRiga() { this.bozza.ddt.righe.push({ materiale: '', reparto: 'dtf', descrizione: '', quantita: null, prezzo: null, totale: null }); this._modal(); },
  togliRiga(i) { this.bozza.ddt.righe.splice(i, 1); this._modal(); },

  _segnale(r) {
    const prima = this.prezzi()[r.materiale]?.prezzo, ora = Number(r.prezzo);
    if (!r.materiale || !prima || !(ora > 0)) return '';
    if (ora > prima * 1.005) return `<b class="dtf-info is-rosso">+${Math.round((ora / prima - 1) * 100)}% (prima ${this.eur(prima)})</b>`;
    if (ora < prima * 0.995) return `<b class="dtf-info is-verde">−${Math.round((1 - ora / prima) * 100)}% (prima ${this.eur(prima)})</b>`;
    return '';
  },
  _fornNuovo() {
    const n = this.bozza?.ddt.fornitore.trim();
    return !n ? '' : this.fornitore(n) ? '<b class="dtf-info is-verde">In anagrafica</b>' : '<b class="dtf-info is-blu">Nuovo: lo salvo nei fornitori</b>';
  },

  _form() {
    const d = this.bozza.ddt;
    const opt = (r) => {
      const sel = r.materiale || `altro:${r.reparto}`;
      return Object.entries(DtfFile.REPARTI).map(([rep, R]) => `<optgroup label="${R.nome}">${[
        ...DtfFile.TUTTI.filter(m => m.reparto === rep).map(m => [m.id, `${R.nome} · ${m.nome.replace('Inchiostro ', '')}`]),
        [`altro:${rep}`, `${R.nome} · Altro (non in scorta)`]]
        .map(([id, n]) => `<option value="${id}" ${id === sel ? 'selected' : ''}>${n}</option>`).join('')}</optgroup>`).join('')
        + `<optgroup label="Non in scorta">${Object.entries(this.EXTRA).map(([rep, n]) => `<option value="altro:${rep}" ${`altro:${rep}` === sel ? 'selected' : ''}>${n}</option>`).join('')}</optgroup>`;
    };
    const soc = d.info || {};
    const socTesto = [soc.ragione_sociale, soc.piva && `P.IVA ${soc.piva}`, [soc.indirizzo, soc.cap, soc.citta, soc.provincia && `(${soc.provincia})`].filter(Boolean).join(' '), soc.pec && `PEC ${soc.pec}`, soc.sdi && `SDI ${soc.sdi}`].filter(Boolean).join(' · ');
    const v = (x) => x == null ? '' : String(x).replace('.', ',');
    const file = this.bozza.allegati || [];
    return `
      ${d.info?.dubbi ? `<p class="dff-consiglio is-giallo"><b>Da controllare:</b> ${escapeHtml(d.info.dubbi)}</p>` : ''}
      <div class="dff-ddt-testa">
        <label><small>Fornitore <span id="ddt-forn-nuovo">${this._fornNuovo()}</span></small>
          <input class="form-input" list="ddt-fornitori" value="${escapeHtml(d.fornitore)}" oninput="DtfAcq.campo('fornitore', this.value)">
          <datalist id="ddt-fornitori">${(this.fornitori || []).map(f => `<option value="${escapeHtml(f.nome)}">`).join('')}</datalist>
          ${socTesto ? `<small class="ddt-societa">Letto sul DDT: ${escapeHtml(socTesto)}</small>` : ''}</label>
        <label><small>Numero DDT</small><input class="form-input" value="${escapeHtml(d.numero)}" oninput="DtfAcq.campo('numero', this.value)"></label>
        <label><small>Data del DDT${d.data ? '' : ' <b class="dtf-info is-rosso">da scrivere</b>'}</small><input class="form-input ${d.data ? '' : 'is-manca'}" type="date" value="${d.data}" oninput="DtfAcq.campo('data', this.value);this.classList.toggle('is-manca', !this.value)"></label>
      </div>
      <div class="dff-ddt-righe">
        <div class="dff-ddt-riga is-head"><span>Materiale e sezione</span><span>Descrizione sul DDT</span><span>Pezzi</span><span>€/pz</span><span>Totale riga</span><span></span><span></span></div>
        ${d.righe.map((r, i) => `<div class="dff-ddt-riga">
          <select class="form-input" onchange="DtfAcq.campo('materiale', this.value, ${i})">${opt(r)}</select>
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
        <div class="dff-ddt-file"><small>File</small><div>${file.map((f, i) => `<button type="button" class="btn btn-secondary btn-sm" onclick="DtfAcq.apriFile('${this.bozza.id}', ${i})">${file.length > 1 ? `Pag. ${i + 1}` : 'Apri DDT'}</button>`).join('')}</div></div>
      </div>
      <label class="dff-ddt-scorte"><input type="checkbox" id="ddt-scorte" ${this.bozza.scorte ? 'checked' : ''} onchange="DtfAcq.bozza.scorte=this.checked;DtfAcq.bozza.scorteToccate=true">
        <span><b>Aggiungi i pezzi alle scorte di oggi</b> · sì per la merce appena arrivata; no per i DDT vecchi (restano nello storico, nelle spese e nei prezzi)</span></label>
      ${this.arrivi().length > 1 ? `<p class="dff-nota">Altri ${this.arrivi().length - 1} DDT da confermare: confermato questo, si apre il successivo.</p>` : ''}
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary dff-scarta" onclick="DtfAcq.scarta()">Scarta DDT</button>
        <span style="flex:1"></span>
        <button type="button" class="btn btn-secondary" onclick="closeModal('dtf-ddt-modal')">Più tardi</button>
        <button type="button" class="btn btn-primary" id="ddt-conferma" onclick="DtfAcq.conferma()">Conferma DDT</button>
      </div>`;
  },

  async scarta() {
    const b = this.bozza; if (!b) return;
    if (!await uiConfirm('Scartare questo DDT? Le scorte non cambiano e il file viene cancellato.', { ok: 'Scarta', danger: true })) return;
    const { error } = await supabaseClient.from('dtf_acquisti').delete().eq('id', b.id).eq('stato', 'da_confermare');
    if (error) { showToast(`Non scartato: ${error.message}`, 'error'); return; }
    const paths = (b.allegati || []).map(f => f.path).filter(Boolean);
    if (paths.length) supabaseClient.storage.from('ddt-materiali').remove(paths);
    this.bozza = null;
    closeModal('dtf-ddt-modal');
    showToast('DDT scartato', 'success');
    this.carica();
  },

  // ── Riscontro della lettura: lettura di Claude (riga salvata) contro quello confermato ──
  // Un punto per fornitore, numero, data, spedizione e totale; tre per riga (materiale e sezione, pezzi, prezzo).
  // Righe tolte o aggiunte a mano contano come sbagliate.
  riscontro(letto, d, righe) {
    const t = (x) => String(x ?? '').trim().toLowerCase();
    const n = (x) => x == null || x === '' ? null : Math.round(Number(x) * 100) / 100;
    const diff = [];
    let ok = 0, tot = 0;
    const prova = (nome, a, b) => { tot++; if (a === b) ok++; else diff.push(nome); };
    prova('fornitore', t(letto.fornitore), t(d.fornitore));
    prova('numero', t(letto.numero), t(d.numero));
    prova('data', t(letto.data), t(d.data));
    prova('spedizione', n(letto.spedizione), n(d.spedizione));
    prova('totale', n(letto.totale), n(d.totale));
    const orig = letto.righe || [];
    for (let i = 0; i < Math.max(orig.length, righe.length); i++) {
      const a = orig[i], b = righe[i], nome = b?.descrizione || a?.descrizione || `riga ${i + 1}`;
      if (!a || !b) { tot += 3; diff.push(`${nome}: ${a ? 'tolta' : 'aggiunta'}`); continue; }
      prova(`${nome}: materiale`, `${a.materiale || ''}|${this.repRiga(a, letto)}`, `${b.materiale || ''}|${b.reparto}`);
      prova(`${nome}: pezzi`, n(a.quantita), n(b.quantita));
      prova(`${nome}: prezzo`, n(a.prezzo), n(b.prezzo));
    }
    return { perc: tot ? Math.round(ok / tot * 100) : 100, diff };
  },
  // Riscontro degli ultimi DDT confermati (dal più recente)
  riscontri(k = 10) {
    return this.confermati().filter(a => a.riscontro != null).sort((a, b) => String(b.creato).localeCompare(String(a.creato))).slice(0, k);
  },
  _riscontroHtml() {
    const r = this.riscontri();
    if (!r.length) return '<span class="dff-riscontro" title="Si calcola a ogni DDT confermato">Riscontro lettura: —</span>';
    const media = Math.round(r.reduce((t, a) => t + Number(a.riscontro), 0) / r.length);
    const pieni = r.slice(0, 5).every(a => Number(a.riscontro) === 100) && r.length >= 5;
    const titolo = `Ultimi ${r.length} DDT: ${r.map(a => `${Math.round(a.riscontro)}%`).join(', ')}${pieni ? ' · ultimi 5 tutti al 100%: si può passare all\'automatico' : ''}`;
    return `<span class="dff-riscontro ${pieni ? 'is-pieno' : media >= 90 ? 'is-buono' : 'is-basso'}" title="${titolo}">Riscontro lettura <b>${media}%</b>${pieni ? ' · pronto per l\'automatico' : ''}</span>`;
  },

  async conferma() {
    const b = this.bozza, d = b?.ddt;
    if (!d || b.salvando) return;
    const righe = d.righe.filter(r => r.materiale || r.descrizione || r.quantita);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data || '')) { showToast('Scrivi la data del DDT', 'error'); return; }
    if (righe.some(r => r.materiale && !(Number(r.quantita) > 0))) { showToast('Scrivi i pezzi di ogni materiale', 'error'); return; }
    const inScorta = !!b.scorte;
    b.salvando = true;
    const btn = document.getElementById('ddt-conferma'); if (btn) { btn.disabled = true; btn.textContent = 'Carico…'; }
    try {
      // Fornitore nuovo: in anagrafica
      // Fornitore: nuovo → in anagrafica coi dati societari letti; già presente → si completano i campi vuoti
      let forn = this.fornitore(d.fornitore);
      const info = d.info || {}, reps = new Set(d.righe.map(r => r.reparto));
      const categoria = reps.has('abb') ? 'abbigliamento' : [...reps].some(x => ['dtf', 'sub', 'gf'].includes(x)) ? 'materiali' : 'altro';
      const dati = Object.fromEntries(['email', 'telefono', 'sito', ...this.SOCIETA].map(k => [k, String(info[k] || '').trim()]).filter(([, v]) => v));
      try {
        if (!forn && d.fornitore.trim()) {
          forn = await TCFactory.saveSupplier(null, { nome: d.fornitore.trim(), ...dati, categoria, note: 'Aggiunto da un DDT' });
          this.fornitori = [...(this.fornitori || []), forn];
        } else if (forn) {
          const vuoti = Object.fromEntries(Object.entries({ ...dati, categoria }).filter(([k]) => !String(forn[k] || '').trim()));
          if (Object.keys(vuoti).length) {
            const agg = await TCFactory.saveSupplier(forn.id, vuoti);
            this.fornitori = (this.fornitori || []).map(f => f.id === agg.id ? agg : f);
            forn = agg;
          }
        }
      } catch (e) { console.error('[ddt fornitore]', e); forn = forn?.id ? forn : null; }
      // Prezzi: aggiornati se il DDT non è più vecchio dell'ultimo prezzo; aumenti segnalati
      const sc = DtfFile.scorte(), prezzi = { ...(sc.prezzi || {}) }, aumenti = [], nuove = { ...sc };
      for (const r of righe) {
        if (!r.materiale) continue;
        if (inScorta) nuove[r.materiale] = (Number(nuove[r.materiale]) || 0) + Number(r.quantita);
        const pr = Number(r.prezzo) || (Number(r.totale) && Number(r.quantita) ? Number(r.totale) / Number(r.quantita) : 0);
        if (!(pr > 0)) continue;
        const vecchio = prezzi[r.materiale];
        // Aumento solo rispetto a un prezzo più vecchio di questo DDT (i DDT dello storico non segnalano aumenti)
        if (vecchio?.prezzo && pr > vecchio.prezzo * 1.005 && String(d.data) >= String(vecchio.data || '')) aumenti.push({ materiale: r.materiale, prima: vecchio.prezzo, dopo: Math.round(pr * 100) / 100 });
        if (!vecchio || String(d.data) >= String(vecchio.data || '')) prezzi[r.materiale] = { prezzo: Math.round(pr * 100) / 100, data: d.data, fornitore: forn?.nome || d.fornitore };
      }
      const reparti = [...new Set(righe.map(r => r.reparto))];
      const letto = (this.lista || []).find(x => x.id === b.id) || {};
      const risc = this.riscontro(letto, d, righe);
      // DDT confermato (solo se ancora da confermare: niente doppioni da due computer)
      const { data: ok, error } = await supabaseClient.from('dtf_acquisti').update({
        stato: 'confermato', data: d.data, fornitore: forn?.nome || d.fornitore.trim(), numero: d.numero.trim(), supplier_id: forn?.id || null,
        righe, spedizione: d.spedizione, totale: d.totale, aumenti, reparto: reparti.length === 1 ? reparti[0] : 'misto',
        riscontro: risc.perc, differenze: risc.diff,
      }).eq('id', b.id).eq('stato', 'da_confermare').select('id');
      if (error) throw error;
      if (!ok?.length) throw new Error('questo DDT è già stato confermato');
      // Scorte e storico delle quantità
      await TCFactory.setSetting('dtf_materiali', { ...nuove, prezzi, aggiornato: new Date().toISOString() });
      const log = righe.filter(r => r.materiale && inScorta).map(r => ({ at: new Date().toISOString(), materiale: r.materiale, quantita: nuove[r.materiale], delta: Number(r.quantita),
        nota: `DDT ${d.numero || ''} ${forn?.nome || d.fornitore || ''}`.trim(), utente: TCAuth.getNickname() }));
      if (log.length) {
        const { error: e2 } = await supabaseClient.from('dtf_materiali_log').insert(log);
        if (e2) console.error('[ddt log]', e2); else DtfFile.storico?.log.push(...log);
      }
      this.bozza = null;
      closeModal('dtf-ddt-modal');
      const smistati = Object.entries(DtfFile.REPARTI).map(([rep, R]) => [R.nome, righe.filter(r => r.materiale && r.reparto === rep).reduce((t, r) => t + Number(r.quantita), 0)]).filter(x => x[1]);
      const testo = !inScorta ? `DDT del ${this.data(d.data)} nello storico (scorte di oggi non cambiate) · lettura giusta al ${risc.perc}%` : `${smistati.length ? `Scorte caricate: ${smistati.map(([n, q]) => `${q} pz in ${n}`).join(', ')}` : 'DDT confermato'} · lettura giusta al ${risc.perc}%`;
      showToast(aumenti.length ? `${testo} · PREZZO AUMENTATO: ${aumenti.map(x => `${this.nomeMat(x.materiale)} +${Math.round((x.dopo / x.prima - 1) * 100)}%`).join(', ')}` : testo, aumenti.length ? 'error' : 'success');
      await this.carica();
      // Caricamento a lotti: si apre da solo il DDT successivo da confermare
      const prossimo = this.arrivi()[0];
      if (prossimo) this.apriArrivo(prossimo.id);
    } catch (e) {
      console.error('[ddt conferma]', e);
      b.salvando = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Conferma DDT'; }
      showToast(`Non caricato: ${e.message || 'riprova'}`, 'error');
    }
  },
};

window.DtfAcq = DtfAcq;
