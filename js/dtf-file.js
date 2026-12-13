/* DTF-FILE in Ordini (deciso da Riccardo il 2026-12-06: niente più sezione Task; dal 2026-12-13
 * niente più pagine Interne ed Esterne nella navbar: la stampa DTF sta tutta qui).
 * Box accanto ad Archivio, con cinque schede:
 *   Coda di stampa:     la lista DTF interno (ex Interne → DTF interno, renderDtfInterno)
 *   Ordini senza file:  ordini della lista DTF interno senza file (con la proposta del Mac mini se c'è)
 *   PDF senza TIF:      PDF in 1. Stampare senza il loro TIF (stato della cartella dal Mac mini)
 *   Nomi fuori regola:  file col nome fuori regola (stato della cartella dal Mac mini)
 *   Conto terzi:        stampe per clienti esterni (ex Interne → DTF Conto terzi, renderDtfTerzi), colore a parte
 *   Report:             metri stampati ogni mese e in totale (tc_dtf_report, sql/dtf-report.sql)
 *   Scorte:             rotoli di supporto, inchiostri e liquido di manutenzione (app_settings dtf_materiali)
 * Niente task: si legge direttamente dagli ordini e da app_settings dtf_cartella_stato, e quando
 * il lavoro è fatto la riga sparisce da sola. */

const DtfFile = {
  parte: 'coda',   // coda | terzi | report (le scorte DTF stanno nella pagina Scorte)
  report: null,    // righe di tc_dtf_report: [{mese, ordini, negozi, terzi, cartelle, totale}]
  reportAt: 0,

  righe() {
    const info = typeof DtfCartella !== 'undefined' ? DtfCartella.info() : null;
    const ordini = typeof dtfLists === 'function' ? dtfLists().todo : [];
    const caricare = ordini.filter(o => !dtfOrderStats(o).files)
      .sort((a, b) => (TCFactory.getEffectiveDeadline(a)?.date || '9').localeCompare(TCFactory.getEffectiveDeadline(b)?.date || '9'));
    return { coda: ordini.length, caricare, tif: info?.pdf || [], rinominare: info?.nomi || [] };
  },

  // Numero sul tasto DTF-FILE: solo quello che manca ai file (non la coda né il conto terzi)
  // Numero sul tasto DTF: ordini da stampare (2026-12-13)
  totale() { return this.righe().coda; },

  // Coda e Conto terzi usano le schede DTF di sempre (js/dtf.js), che scrivono nel loro contenitore
  _dtf() { return ['coda', 'terzi'].includes(this.parte); },
  // Schede che non si ricostruiscono a ogni aggiornamento in tempo reale
  _ferma() { return ['coda', 'terzi', 'report'].includes(this.parte); },

  // Niente più schede (2026-12-13): si apre la coda; Conto terzi, Report e Scorte si aprono dalla coda
  // e hanno il tasto per tornare indietro
  partiHtml() {
    if (!['coda', 'terzi', 'report'].includes(this.parte)) this.parte = 'coda';
    if (this.parte === 'coda') return '<div class="dff-parti" hidden></div>';
    const nome = { terzi: 'Conto terzi', report: 'Report' }[this.parte];
    return `<div class="dff-parti dff-torna dff-torna-${this.parte}">
      <button type="button" class="dff-torna-btn" onclick="DtfFile.scegli('coda')">${Icons.chevronLeft(16)} Da stampare</button>
      <h2>${nome}</h2>
    </div>`;
  },

  html() {
    const parte = this.parte;
    const corpo = parte === 'coda' ? '<div class="dtf-box dff-dtf" id="dtf-interno-root"></div>'
      : parte === 'terzi' ? '<div class="dtf-box dff-dtf" id="dtf-terzi-root"><div class="empty-list">Caricamento…</div></div>'
      : parte === 'report' ? this._report()
      : this._lista(parte);
    return `${this.partiHtml()}<div id="dff-corpo" data-parte="${parte}">${corpo}</div>`;
  },

  _lista(parte) {
    const r = this.righe();
    const vuoto = { caricare: 'Tutti gli ordini della lista DTF hanno i file.', tif: 'Nessun PDF da trasformare in TIF.', rinominare: 'Tutti i nomi dei file sono a posto.' }[parte];
    const lista = parte === 'caricare' ? r.caricare.map(o => this._ordine(o))
      : parte === 'tif' ? r.tif.map(p => this._tif(p)) : r.rinominare.map(n => this._nomi(n));
    const mac = typeof DtfCartella !== 'undefined' && !DtfCartella.server() && parte !== 'caricare'
      ? '<p class="dff-nota">Il Mac mini non ha letto la cartella negli ultimi 15 minuti: l\'elenco potrebbe non essere aggiornato.</p>' : '';
    return `${mac}${lista.length ? `<div class="dff-lista">${lista.join('')}</div>` : `<div class="empty-list">${vuoto}</div>`}`;
  },

  // Coda e Conto terzi già aperti: si aggiornano da soli (renderDtfInterno / dtfSyncClientOrder),
  // senza ricostruirli, così non si perde quello che si sta scrivendo
  giaAperto() {
    return this._ferma() && document.querySelector(`#orderlist-root #dff-corpo[data-parte="${this.parte}"]`);
  },
  aggiornaAperto() {
    const parti = document.querySelector('#orderlist-root .dff-parti');
    if (parti) parti.outerHTML = this.partiHtml();
    if (this.parte === 'coda') renderDtfInterno();
    else if (this.parte === 'terzi') { if (DtfState.loaded) dtfSyncClientOrder(); }
    else this.ridisegna();
  },
  // Report: si riscrive solo il contenuto (non mentre si scrive in un campo)
  ridisegna() {
    const corpo = document.querySelector(`#orderlist-root #dff-corpo[data-parte="report"]`);
    if (this.parte !== 'report' || !corpo || corpo.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    corpo.innerHTML = this._report();
  },
  // Scorte DTF: nella pagina Scorte della navbar (2026-12-13), box «DTF»
  ridisegnaScorte() {
    const el = document.getElementById('scorte-dtf-root');
    if (!el || el.contains(document.activeElement) && ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
    el.innerHTML = this._scorte();
  },
  daRiordinare(rep = 'dtf') {   // materiali da ordinare subito (numero sul box del reparto in Scorte)
    const lista = this.TUTTI.filter(m => m.reparto === rep);
    if (!this.storico || !lista.length) return '';
    return lista.filter(m => this.previsione(m.id, Number(this.scorte()[m.id]) || 0)?.subito).length;
  },


  // Dopo aver scritto l'HTML: riempie Coda e Conto terzi (prima apertura: carica clienti e righe)
  async monta() {
    if (Date.now() - this.reportAt > 5 * 60 * 1000) this.caricaReport();
    if (!this._dtf()) return;
    if (!DtfState.month) DtfState.month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    if (!DtfState.clientId) DtfState.clientId = dtfLs.get(DTF_CLIENT_KEY);
    if (this.parte === 'coda') {
      renderDtfInterno();
      if (typeof DtfCartella !== 'undefined' && !DtfCartella._avviata) DtfCartella.avvia();
    }
    if (!DtfState.loaded && !this._caricando) {
      this._caricando = true;
      try {
        await dtfLoadClients();
        await dtfLoadEntries();
        DtfState.loaded = true;
        DtfState.error = null;
      } catch (e) { DtfState.error = e.message || 'errore'; }
      this._caricando = false;
      const parti = document.querySelector('#orderlist-root .dff-parti');
      if (parti) parti.outerHTML = this.partiHtml();   // numero dei clienti conto terzi
    }
    if (this.parte === 'terzi') { renderDtfTerzi(); dtfScrollToToday(); }
    dtfSubscribe();
  },

  scegli(id) { dtfFlushSaves(); this.parte = id; renderOrderList(); },

  // ── Report: metri stampati per mese (ordini, negozi, conto terzi, cartelle senza ordine) ──
  async caricaReport() {
    this.reportAt = Date.now();
    const { data, error } = await supabaseClient.rpc('tc_dtf_report');
    if (error) { console.error('[dtf report]', error); this.reportErr = error.message; this.reportAt = 0; }
    else { this.report = data || []; this.reportErr = null; }
    const parti = document.querySelector('#orderlist-root .dff-parti');
    if (parti && AppState.view === 'dtffile') parti.outerHTML = this.partiHtml();
    if (this.parte === 'report') this.ridisegna();
  },
  metriMese() {
    if (!this.report) return '';
    const m = this.report.find(r => r.mese === localISODate(new Date()).slice(0, 7));
    return Math.round(Number(m?.totale) || 0);
  },
  _m(n) { return `${(Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`; },
  mese: null,   // mese scelto nel Report ('AAAA-MM'), null = quello in corso
  INIZIO: '2026-10',   // dal 9 ottobre 2026 il gestionale registra i DTF degli ordini stampati (sql/dtf-report-dal.sql)
  sceltaMese(m) { this.mese = m; this.ridisegna(); },
  sceltaAnno(a) {
    const oggi = localISODate(new Date()).slice(0, 7);
    const m = `${a}-${(this.mese || oggi).slice(5)}`;
    this.mese = m < this.INIZIO ? this.INIZIO : m > oggi ? oggi : m;
    this.ridisegna();
  },
  _report() {
    if (this.reportErr) return `<div class="empty-list">Report non disponibile: ${escapeHtml(this.reportErr)}</div>`;
    if (!this.report) return '<div class="empty-list">Caricamento…</div>';
    const voci = [['ordini', 'Ordini'], ['negozi', 'Negozi'], ['terzi', 'Conto terzi'], ['cartelle', 'Senza ordine'], ['ristampe', 'Ristampe']];
    const somma = (rows, k) => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);
    const oggi = localISODate(new Date()).slice(0, 7);
    const sel = this.mese && this.mese >= this.INIZIO && this.mese <= oggi ? this.mese : oggi;
    const anno = +sel.slice(0, 4), primoAnno = +this.INIZIO.slice(0, 4), ultimoAnno = +oggi.slice(0, 4);
    const dati = (m) => this.report.find(r => r.mese === m) || { mese: m };
    const nomeMese = (m, lungo = true) => { const s = new Date(m + '-15T12:00:00').toLocaleDateString('it-IT', { month: lungo ? 'long' : 'short' }); return s[0].toUpperCase() + s.slice(1).replace('.', ''); };
    const r = dati(sel), righeAnno = this.report.filter(x => x.mese.startsWith(String(anno)));
    const js = (x) => escapeHtml(JSON.stringify(x));
    const mesi = Array.from({ length: 12 }, (_, k) => `${anno}-${String(k + 1).padStart(2, '0')}`);
    return `
      <div class="dff-rep-barra">
        <div class="dff-rep-anno-btn" role="group" aria-label="Anno">
          <button type="button" ${anno > primoAnno ? `onclick="DtfFile.sceltaAnno(${anno - 1})"` : 'disabled'} aria-label="Anno prima">‹</button>
          <strong>${anno}</strong>
          <button type="button" ${anno < ultimoAnno ? `onclick="DtfFile.sceltaAnno(${anno + 1})"` : 'disabled'} aria-label="Anno dopo">›</button>
        </div>
        <div class="dff-rep-mesi" role="group" aria-label="Mese">
          ${mesi.map(m => {
            const fuori = m < this.INIZIO || m > oggi;
            return `<button type="button" class="dff-rep-mese-btn ${m === sel ? 'active' : ''}" aria-pressed="${m === sel}" ${fuori ? 'disabled' : `onclick="DtfFile.sceltaMese(${js(m)})"`}>
              ${nomeMese(m, false)}<small>${fuori ? '—' : `${Math.round(Number(dati(m).totale) || 0)} m`}</small></button>`;
          }).join('')}
        </div>
      </div>
      <div class="dff-rep-kpi">
        ${voci.map(([k, n]) => `<div class="dtf-cq-k"><span>${n}</span><strong>${this._m(r[k])}</strong></div>`).join('')}
        <div class="dtf-cq-k dff-rep-k-tot"><span>Totale ${nomeMese(sel).toLowerCase()} ${anno}</span><strong>${this._m(r.totale)}</strong></div>
      </div>
      <div class="dff-rep-kpi dff-rep-kpi-2">
        <div class="dtf-cq-k"><span>Totale ${anno}</span><strong>${this._m(somma(righeAnno, 'totale'))}</strong></div>
        <div class="dtf-cq-k"><span>Totale stampato</span><strong>${this._m(somma(this.report, 'totale'))}</strong><small>dal 9 ottobre 2026</small></div>
      </div>
      <p class="dff-nota">Si conta dal 9 ottobre 2026, quando il gestionale ha iniziato a registrare i file DTF degli ordini stampati (ottobre quindi è parziale). Ordini: metri dei file DTF nel giorno in cui sono segnati stampati · Conto terzi: calendario del conto terzi · Negozi, cartelle senza ordine e ristampe: dal 13 dicembre 2026.</p>`;
  },

  // ── Scorte dei materiali DTF ──
  // Reparti delle Scorte (2026-12-13): DTF, Sublimazione, Grande formato. Stesse quantità (app_settings dtf_materiali),
  // stesso storico (dtf_materiali_log) e stessi DDT (dtf_acquisti.reparto); gli id di Sublimazione iniziano con sub_.
  // Solo il DTF ha i metri stampati: per gli altri il consumo si impara dai pezzi finiti (cali registrati).
  REPARTI: { dtf: { nome: 'DTF', metri: true }, sub: { nome: 'Sublimazione' }, gf: { nome: 'Grande formato' } },
  reparto: 'dtf',
  TUTTI: [
    { id: 'rotoli',       reparto: 'dtf', nome: 'Supporto',                colore: '#94a3b8' },
    { id: 'bianco',       reparto: 'dtf', nome: 'Inchiostro bianco',       colore: '#ffffff' },
    { id: 'ciano',        reparto: 'dtf', nome: 'Inchiostro ciano',        colore: '#06b6d4' },
    { id: 'magenta',      reparto: 'dtf', nome: 'Inchiostro magenta',      colore: '#ec4899' },
    { id: 'giallo',       reparto: 'dtf', nome: 'Inchiostro giallo',       colore: '#facc15' },
    { id: 'nero',         reparto: 'dtf', nome: 'Inchiostro nero',         colore: '#111827' },
    { id: 'manutenzione', reparto: 'dtf', nome: 'Liquido di manutenzione', colore: '#a3e635' },
    { id: 'sub_supporto', reparto: 'sub', nome: 'Supporto',                colore: '#94a3b8' },
    { id: 'sub_ciano',    reparto: 'sub', nome: 'Inchiostro ciano',        colore: '#06b6d4' },
    { id: 'sub_magenta',  reparto: 'sub', nome: 'Inchiostro magenta',      colore: '#ec4899' },
    { id: 'sub_giallo',   reparto: 'sub', nome: 'Inchiostro giallo',       colore: '#facc15' },
    { id: 'sub_nero',     reparto: 'sub', nome: 'Inchiostro nero',         colore: '#111827' },
    // Grande formato (2026-12-13): CMYK e liquido; i supporti (più tipi) si aggiungono quando arrivano i nomi
    { id: 'gf_ciano',        reparto: 'gf', nome: 'Inchiostro ciano',        colore: '#06b6d4' },
    { id: 'gf_magenta',      reparto: 'gf', nome: 'Inchiostro magenta',      colore: '#ec4899' },
    { id: 'gf_giallo',       reparto: 'gf', nome: 'Inchiostro giallo',       colore: '#facc15' },
    { id: 'gf_nero',         reparto: 'gf', nome: 'Inchiostro nero',         colore: '#111827' },
    { id: 'gf_manutenzione', reparto: 'gf', nome: 'Liquido di manutenzione', colore: '#a3e635' },
  ],
  get MATERIALI() { return this.TUTTI.filter(m => m.reparto === this.reparto); },
  conMetri() { return !!this.REPARTI[this.reparto]?.metri; },
  scorte() { return TCFactory._settings?.dtf_materiali || {}; },

  // ── Previsione (2026-12-13) ──
  // Ritmo = metri stampati dal 9 ottobre 2026 (Report) ÷ giorni lavorativi passati (sabato, domenica e festivi esclusi).
  // Consumo per metro = 1 ÷ resa del prodotto (1 pezzo = N metri, da correggere nella scheda); quando ci sono
  // abbastanza cali registrati (scalare di 1 a ogni pezzo finito) si usa quello imparato dallo storico.
  // Riordino: 7 giorni lavorativi prima della fine (attesa del fornitore).
  ATTESA_GIORNI: 7,
  DAL: '2026-10-09',
  RESE: { rotoli: 100, bianco: 120, ciano: 250, giallo: 250, magenta: 250, nero: 250, manutenzione: 500 },   // stime di partenza
  storico: null, storicoAt: 0,
  async caricaStorico() {
    this.storicoAt = Date.now();
    const dal = this.DAL;
    const [log, giorni] = await Promise.all([
      supabaseClient.from('dtf_materiali_log').select('at, materiale, quantita, delta').gte('at', dal).order('at').limit(1000),
      supabaseClient.rpc('tc_dtf_metri_giorni', { p_dal: dal }),
    ]);
    if (log.error || giorni.error) { console.error('[dtf scorte]', log.error || giorni.error); this.storicoAt = 0; return; }
    this.storico = { log: log.data || [], giorni: giorni.data || [] };
    // Pagina Scorte: ridisegna anche il numero sul box «Materiali DTF»
    if (typeof Nav !== 'undefined' && Nav.current === 'scorte' && typeof renderScortePage === 'function') renderScortePage();
  },
  _lav(iso) {
    if (typeof ctrlLavorativo === 'function') return ctrlLavorativo(iso);
    const dow = new Date(iso + 'T12:00:00Z').getUTCDay(); return dow !== 0 && dow !== 6;
  },
  _piuLavorativi(n) {   // data dopo n giorni lavorativi da oggi
    const d = new Date(localISODate(new Date()) + 'T12:00:00Z');
    let k = 0;
    while (k < n && k < 2000) { d.setUTCDate(d.getUTCDate() + 1); if (this._lav(d.toISOString().slice(0, 10))) k++; }
    return d;
  },
  ritmo() {   // metri per giorno lavorativo
    if (!this.storico) return null;
    const oggi = localISODate(new Date());
    const metri = this.storico.giorni.reduce((t, g) => t + (g.giorno >= this.DAL && g.giorno <= oggi ? Number(g.metri) || 0 : 0), 0);
    let lav = 0;
    for (let d = new Date(this.DAL + 'T12:00:00Z'); d.toISOString().slice(0, 10) <= oggi; d.setUTCDate(d.getUTCDate() + 1)) if (this._lav(d.toISOString().slice(0, 10))) lav++;
    return { metri, lav, perGiorno: lav ? metri / lav : 0 };
  },
  metriCoda() {
    if (typeof dtfCoda !== 'function') return 0;
    return dtfCoda().reduce((t, x) => t + (x.kind === 'order' ? dtfOrderStats(x.o).metri : Number(x.c?.metri) || 0), 0);
  },
  resa(id) { return Number(this.scorte().rese?.[id]) || this.RESE[id] || 100; },
  // Reparti senza metri: pezzi finiti (cali) ÷ giorni lavorativi dal primo calo; servono 10 giorni e un calo
  previsioneSenzaMetri(id, qty) {
    if (!this.storico) return null;
    const log = this.storico.log.filter(x => x.materiale === id);
    const cali = log.filter(x => x.delta < 0);
    const usati = cali.reduce((t, x) => t - x.delta, 0);
    let lav = 0;
    if (cali.length) {
      const oggi = localISODate(new Date());
      for (let d = new Date(localISODate(new Date(cali[0].at)) + 'T12:00:00Z'); d.toISOString().slice(0, 10) <= oggi; d.setUTCDate(d.getUTCDate() + 1)) if (this._lav(d.toISOString().slice(0, 10))) lav++;
    }
    if (!usati || lav < 10) return { impara: true, subito: qty <= 0 };
    const perGiorno = usati / lav, durata = qty / perGiorno;
    return { imparato: true, senzaMetri: true, perGiorno, coda: 0, perCoda: 0, durata,
      fine: this._piuLavorativi(Math.floor(durata)), riordino: this._piuLavorativi(Math.max(0, Math.floor(durata) - this.ATTESA_GIORNI)),
      subito: qty <= 0 || durata <= this.ATTESA_GIORNI };
  },
  previsione(id, qty) {
    if (!this.TUTTI.find(m => m.id === id && this.REPARTI[m.reparto]?.metri)) return this.previsioneSenzaMetri(id, qty);
    const r = this.ritmo();
    if (!r) return null;
    // Imparato: cali registrati ÷ metri stampati da quando si registra (almeno 15 giorni e 50 m)
    const log = this.storico.log.filter(x => x.materiale === id);
    const usati = log.reduce((t, x) => t + (x.delta < 0 ? -x.delta : 0), 0);
    const primo = log[0]?.at && localISODate(new Date(log[0].at));
    const metriDa = primo ? this.storico.giorni.reduce((t, g) => t + (g.giorno >= primo ? Number(g.metri) || 0 : 0), 0) : 0;
    const imparato = usati > 0 && metriDa >= 50 && (Date.now() - new Date(log[0].at).getTime()) / 864e5 >= 15;
    const perMetro = imparato ? usati / metriDa : 1 / this.resa(id);
    const perGiorno = r.perGiorno * perMetro;
    const coda = this.metriCoda();
    const durata = perGiorno > 0 ? qty / perGiorno : Infinity;   // giorni lavorativi
    return { imparato, perMetro, perGiorno, metriGiorno: r.perGiorno, coda, perCoda: coda * perMetro, durata,
      fine: Number.isFinite(durata) ? this._piuLavorativi(Math.floor(durata)) : null,
      riordino: Number.isFinite(durata) ? this._piuLavorativi(Math.max(0, Math.floor(durata) - this.ATTESA_GIORNI)) : null,
      subito: qty <= coda * perMetro || durata <= this.ATTESA_GIORNI };
  },
  _num(n, d = 1) { return (Number(n) || 0).toLocaleString('it-IT', { maximumFractionDigits: d }); },
  _prev(id, qty) {
    const p = this.previsione(id, qty);
    if (!p) return '<div class="dff-prev"><span>Calcolo…</span></div>';
    if (p.impara) return `<div class="dff-prev ${p.subito ? 'is-subito' : ''}"><span>Sto imparando il consumo: scala 1 a ogni pezzo finito (servono 10 giorni lavorativi)</span>${p.subito ? '<strong class="dff-prev-riordino">Scorta a zero</strong>' : ''}</div>`;
    if (p.senzaMetri) {
      const dt = (d) => d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
      return `<div class="dff-prev ${p.subito ? 'is-subito' : ''}">
        <span>Si consumano <b>${this._num(p.perGiorno, 2)} pz</b> al giorno</span>
        <span>1 pz dura <b>${this._num(1 / p.perGiorno)} giorni</b> lavorativi</span>
        <span>Finisce: <b>${dt(p.fine)}</b></span>
        <strong class="dff-prev-riordino">${p.subito ? 'Riordina subito' : `Riordina entro il ${dt(p.riordino)}`}</strong>
      </div>`;
    }
    const data = (d) => d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
    return `<div class="dff-prev ${p.subito ? 'is-subito' : ''}">
        <span>Si stampano <b>${this._num(p.metriGiorno)} m</b> al giorno</span>
        <span>1 pz dura <b>${p.perGiorno > 0 ? `${this._num(1 / p.perGiorno)} giorni` : '—'}</b> lavorativi</span>
        <span>Coda ${this._num(p.coda)} m = <b>${this._num(p.perCoda, 2)} pz</b></span>
        <span>${p.fine ? `Finisce: <b>${data(p.fine)}</b>` : 'Non si consuma'}</span>
        <strong class="dff-prev-riordino">${p.subito ? 'Riordina subito' : p.riordino ? `Riordina entro il ${data(p.riordino)}` : ''}</strong>
        <label class="dff-resa" title="${p.imparato ? 'Consumo imparato dai cali registrati' : 'Quanti metri si stampano con un pezzo: stima da correggere'}">
          ${p.imparato ? `<span>imparato: 1 pz ≈ ${this._num(1 / p.perMetro, 0)} m stampati</span>` : `<span>1 pz stampa</span><input type="number" min="1" step="1" inputmode="numeric" value="${this.resa(id)}"
            onchange="DtfFile.salvaResa('${id}', this.value)" onkeydown="if(event.key==='Enter')this.blur()" aria-label="Metri per pezzo"><span>m</span>`}
        </label>
      </div>`;
  },
  async salvaResa(id, v) {
    const n = Math.round(Number(String(v).replace(',', '.')));
    if (!(n > 0)) { showToast('Scrivi i metri per pezzo', 'error'); return; }
    try { await TCFactory.setSetting('dtf_materiali', { ...this.scorte(), rese: { ...(this.scorte().rese || {}), [id]: n } }); }
    catch (e) { console.error('[dtf scorte]', e); showToast('Non salvato: riprova', 'error'); }
    if (document.activeElement?.tagName === 'INPUT') document.activeElement.blur();
    this.ridisegnaScorte();
  },
  _scorte() {
    const q = this.scorte();
    if (Date.now() - this.storicoAt > 5 * 60 * 1000) setTimeout(() => this.caricaStorico());
    const r = this.ritmo();
    if (!this.MATERIALI.length) return `<div class="empty-list">Nessun materiale in ${escapeHtml(this.REPARTI[this.reparto]?.nome || '')}: dimmi quali mettere.</div>`;
    const nota = !this.conMetri() ? '<p class="dff-nota">Il consumo si impara dai pezzi finiti: scala 1 a ogni rotolo o flacone finito. Riordino 7 giorni lavorativi prima della fine.</p>'
      : r ? `<p class="dff-nota">Stampati dal 9 ottobre 2026: <b>${this._num(r.metri, 0)} m</b> in ${r.lav} giorni lavorativi = <b>${this._num(r.perGiorno)} m al giorno</b> · Coda: ${this._num(this.metriCoda())} m da stampare · Riordino ${this.ATTESA_GIORNI} giorni lavorativi prima della fine · «1 pz stampa … m» = quanti metri fai con un rotolo o un flacone: stima da correggere, poi si impara dai pezzi finiti.</p>` : '';
    return `${nota}<div class="dff-scorte" style="--n:${this.MATERIALI.length}">${this.MATERIALI.map(m => {
      const n = Number(q[m.id]) || 0;
      return `
      <div class="dff-scorta" style="--mat:${m.colore}">
        <span class="dff-scorta-dot" aria-hidden="true"></span>
        <strong class="dff-scorta-nome">${m.nome}</strong>
        ${typeof DtfAcq !== 'undefined' ? DtfAcq.prezzoCard(m.id) : ''}
        <div class="dff-scorta-q">
          <button type="button" class="dff-scorta-btn" onclick="DtfFile.cambia('${m.id}', -1)" aria-label="Uno in meno: ${m.nome}" ${n ? '' : 'disabled'}>−</button>
          <input type="number" min="0" step="1" inputmode="numeric" value="${n}" aria-label="Quantità: ${m.nome}"
            onchange="DtfFile.salva('${m.id}', this.value)" onkeydown="if(event.key==='Enter')this.blur()">
          <button type="button" class="dff-scorta-btn" onclick="DtfFile.cambia('${m.id}', 1)" aria-label="Uno in più: ${m.nome}">+</button>
        </div>
        ${this._prev(m.id, n)}
      </div>`;
    }).join('')}</div>${typeof DtfAcq !== 'undefined' ? DtfAcq.html() : ''}`;
  },
  cambia(id, d) { this.salva(id, (Number(this.scorte()[id]) || 0) + d); },
  async salva(id, v) {
    const n = Math.max(0, Math.round(Number(String(v).replace(',', '.')) || 0));
    const prima = Number(this.scorte()[id]) || 0;
    try {
      await TCFactory.setSetting('dtf_materiali', { ...this.scorte(), [id]: n, aggiornato: new Date().toISOString() });
      if (n !== prima) {
        const riga = { at: new Date().toISOString(), materiale: id, quantita: n, delta: n - prima };
        const { error } = await supabaseClient.from('dtf_materiali_log').insert({ ...riga, utente: TCAuth.getNickname() });
        if (error) console.error('[dtf scorte storico]', error);
        else if (this.storico) this.storico.log.push(riga);
      }
    } catch (e) { console.error('[dtf scorte]', e); showToast('Non salvato: riprova', 'error'); }
    if (document.activeElement?.tagName === 'INPUT') document.activeElement.blur();
    this.ridisegnaScorte();
  },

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

// Apre Ordini → DTF-FILE sulla scheda scelta (es. dal Centro di controllo)
function apriDtfFile(parte = 'coda') {
  DtfFile.parte = parte;
  AppState.view = 'dtffile';
  if (Nav.current === 'ordini') renderOrderList(); else Nav.go('ordini');
}

window.DtfFile = DtfFile;
window.apriDtfFile = apriDtfFile;
