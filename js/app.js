/**
 * T&C Factory — App UI v5.0
 * Pagina unica: header, statistiche, calendario, lista ordini, dialog.
 */

// ─────────────────────────────────────────────
// STATO LOCALE DI INTERFACCIA
// ─────────────────────────────────────────────

const AppState = {
  view: 'active',
  searchQuery: '',
  sortKey: 'data',
  sortDir: 'asc',
  groupBy: '',             // id dell'etichetta per cui raggruppare gli ordini ('' = nessun raggruppamento)          // 'asc' | 'desc' — si inverte cliccando l'intestazione della colonna
  filterTags: [],
  filterLav: '',           // box di lavorazione scelta negli Ordini ('kind:id'; '' = Tutti)
  filterCreator: '',       // nickname di chi ha inserito l'ordine ('' = tutti)
  calYear: new Date().getFullYear(),
  calMonth: -1, // -1 = annual, 0-11 = specific month
  calOpen: false,
  filterArchive: 'all',   // 'all' | 'fatturati' | 'non-fatturati'
  logFilterUser: '',
  logSearchQuery: '',
  logOffset: 0,
  selectedOrder: null,
  dayOpen: null,
  formEditOrder: null,
  formDefaultDate: null,
  formFiles: [],
  formInvoiceFiles: [],
  formTags: [],
  formModuleRows: [],
  formModuleAcconto: '',
  formModuleCount: 1,
  formModuleClosed: [],
  formPrevGroups: [],   // moduli del form che sono preventivi
  formPhotoCodes: [],          // codici letti da "Compila da file": se non sono in anagrafica vanno in Prodotti → Da inserire
};



// ─────────────────────────────────────────────
// TEMA CHIARO/SCURO + ACCESSIBILITÀ
// ─────────────────────────────────────────────

// Modalità: 'light' | 'dark' | 'auto' (segue il sistema operativo)
const Theme = {
  KEY: 'tcf_theme',
  MEDIA: '(prefers-color-scheme: dark)',
  FRAME: { light: '#F4F6FC', dark: '#1B1E24' },   // colore della barra del browser su telefono

  mode() {
    let v = null;
    try { v = localStorage.getItem(this.KEY); } catch {}
    return ['light', 'dark', 'auto'].includes(v) ? v : 'auto';
  },
  // Tema effettivo in uso
  get() {
    const m = this.mode();
    if (m !== 'auto') return m;
    return window.matchMedia?.(this.MEDIA).matches ? 'dark' : 'light';
  },
  apply() {
    const t = this.get();
    document.documentElement.classList.toggle('dark', t === 'dark');
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', this.FRAME[t]);
  },
  set(mode) {
    try { localStorage.setItem(this.KEY, mode); } catch {}
    this.apply();
    this._rerender();
  },
  // Pulsante rapido (menu account, pannello Altro): passa all'opposto di quello in uso
  toggle() { this.set(this.get() === 'dark' ? 'light' : 'dark'); },
  _rerender() {
    if (!TCAuth.isLoggedIn()) return;
    renderApp();
    if (Nav.current === 'impostazioni') renderSettingsDialog();
  },
  init() {
    this.apply();
    window.matchMedia?.(this.MEDIA).addEventListener?.('change', () => {
      if (this.mode() === 'auto') { this.apply(); this._rerender(); }
    });
    A11yPrefs.init();
    initPasswordToggles();
  }
};

// Riduci trasparenza / movimento: se l'utente non ha scelto, segue il sistema operativo
const A11yPrefs = {
  PREFS: {
    transparency: { key: 'tcf_reduce_transparency', cls: 'reduce-transparency', media: '(prefers-reduced-transparency: reduce)' },
    motion:       { key: 'tcf_reduce_motion',       cls: 'reduce-motion',       media: '(prefers-reduced-motion: reduce)' },
  },
  get(name) {
    const p = this.PREFS[name];
    const saved = localStorage.getItem(p.key);
    if (saved !== null) return saved === '1';
    return window.matchMedia?.(p.media).matches || false;
  },
  set(name, on) {
    localStorage.setItem(this.PREFS[name].key, on ? '1' : '0');
    this.apply();
  },
  apply() {
    for (const name of Object.keys(this.PREFS)) {
      document.documentElement.classList.toggle(this.PREFS[name].cls, this.get(name));
    }
  },
  init() {
    this.apply();
    for (const p of Object.values(this.PREFS)) {
      window.matchMedia?.(p.media).addEventListener?.('change', () => this.apply());
    }
  },
};

// ─────────────────────────────────────────────
// MOSTRA / NASCONDI PASSWORD
// Ogni campo password riceve l'occhio, anche quelli creati dopo
// ─────────────────────────────────────────────

function enhancePasswordField(input) {
  if (input.dataset.pwToggle) return;
  input.dataset.pwToggle = '1';
  const wrap = document.createElement('div');
  wrap.className = 'pw-wrap';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pw-toggle';
  const sync = () => {
    const visible = input.type === 'text';
    btn.innerHTML = visible ? Icons.eyeOff(17) : Icons.eye(17);
    btn.setAttribute('aria-label', visible ? 'Nascondi password' : 'Mostra password');
    btn.setAttribute('aria-pressed', visible);
    btn.title = visible ? 'Nascondi password' : 'Mostra password';
  };
  // mousedown: il campo non perde il focus e il cursore resta dov'era
  btn.addEventListener('mousedown', e => e.preventDefault());
  btn.addEventListener('click', () => { input.type = input.type === 'password' ? 'text' : 'password'; sync(); input.focus(); });
  sync();
  wrap.appendChild(btn);
}

function initPasswordToggles() {
  const scan = (root) => root.querySelectorAll?.('input[type="password"]').forEach(enhancePasswordField);
  scan(document);
  new MutationObserver(muts => muts.forEach(m => m.addedNodes.forEach(n => {
    if (n.nodeType !== 1) return;
    if (n.matches?.('input[type="password"]')) enhancePasswordField(n); else scan(n);
  }))).observe(document.body, { childList: true, subtree: true });
}

// ─────────────────────────────────────────────
// TOAST
// ─────────────────────────────────────────────

function showToast(message, type = 'success') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `${type === 'success' ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><polyline points="20 6 9 17 4 12"/></svg>' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>'}<span>${message}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.animation = 'toastIn 0.25s ease reverse';
    setTimeout(() => toast.remove(), 250);
  }, 3000);
}

// ─────────────────────────────────────────────
// RENDER PRINCIPALE
// ─────────────────────────────────────────────

function renderApp() {
  renderSidebar();
  renderHeader();
  renderOrderList();
  // Sezioni che dipendono da ordini/clienti: si aggiornano anche in tempo reale
  if (Nav.current === 'cestino') renderCestinoPage();
  if (Nav.current === 'planner') renderCalendarSection();
  if (Nav.current === 'clienti') renderClientsPage();
  if (Nav.current === 'prodotti') renderProductsPage();
  if (Nav.current === 'cassa')   renderCassaPage();
}

// ─────────────────────────────────────────────
// LISTA ORDINI
// ─────────────────────────────────────────────

function setView(v) { AppState.view = v; renderOrderList(); }
function setSortKey(v) { AppState.sortKey = v; AppState.sortDir = 'asc'; renderOrderList(); }

// Clic sull'intestazione: stessa colonna → inverte il verso, altra colonna → crescente
function toggleSort(key) {
  if (AppState.sortKey === key) AppState.sortDir = AppState.sortDir === 'asc' ? 'desc' : 'asc';
  else { AppState.sortKey = key; AppState.sortDir = 'asc'; }
  renderOrderList();
  document.querySelector(`.sort-hdr[data-sort="${key}"]`)?.focus();
}

function setSearchQuery(v) {
  AppState.searchQuery = v;
  renderOrderList();
  if (document.getElementById('dtf-interno-root') && typeof renderDtfInterno === 'function') renderDtfInterno();
  // Re-focalizza il campo cerca dopo il re-render
  const el = document.querySelector('#ordini-tb input[type="text"]');
  if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}


function toggleTagFilter(tag) {
  // Selezione esclusiva: cliccare un tag deseleziona gli altri
  if (AppState.filterTags.includes(tag)) {
    AppState.filterTags = [];
  } else {
    AppState.filterTags = [tag];
  }
  renderOrderList();
}

function renderOrderList() {
  // Niente più schede Attivi / Evasione / Da riscuotere. Tutti = ordini attivi (non evasi, non
  // archiviati); Archivio (box quadrata in fondo alle lavorazioni) = archiviati + evasi, pagati o no.
  // DTF-FILE (box accanto ad Archivio, js/dtf-file.js): al posto della lista, cosa manca ai file DTF
  if (!['archived', 'dtffile', 'bozze', 'ordina'].includes(AppState.view)) AppState.view = 'active';
  const nArchived = ordiniArchivio().length;
  if (typeof TrackingOrdini !== 'undefined') { TrackingOrdini.controlla(); TrackingOrdini.caricaStati(); }
  if (typeof BozzeOrdini !== 'undefined') BozzeOrdini.carica();
  if (typeof Fatt !== 'undefined' && !Fatt.caricato) Fatt.carica();

  let source = AppState.view === 'archived' ? ordiniArchivio() : AppState.view === 'bozze' ? ordiniBozze() : ordiniAttivi();

  // Filtro archivio
  if (AppState.view === 'archived' && AppState.filterArchive !== 'all') {
    source = source.filter(o =>
      AppState.filterArchive === 'dariscuotere' ? !o.paymentDone :   // tutto l'archivio non pagato (evasi o archiviati col tasto Archivia)
      AppState.filterArchive === 'fatturati' ? o.invoiceConfirmed : !o.invoiceConfirmed
    );
  }

  // Con la ricerca si cerca in tutti gli ordini (tutte le schede, archivio compreso), senza filtri di tag/autore
  const q = AppState.searchQuery.trim().toLowerCase();
  if (q) source = TCFactory.getOrders().filter(o => !o.deletedAt);
  const clientOf = (o) => TCFactory.clientName(TCFactory.getClient(o.clientId)) || '';
  let filtered = q
    ? source.filter(o => o.nome.toLowerCase().includes(q) || orderDesc(o).toLowerCase().includes(q) || o.tags.some(t => t.toLowerCase().includes(q))
        || (o.createdBy || '').toLowerCase().includes(q) || clientOf(o).toLowerCase().includes(q) || TCFactory.orderCode(o).includes(q))
    : source;
  // Scheda di ogni ordine, mostrata accanto al nome nei risultati della ricerca
  AppState.sectionOf = q ? new Map(ordiniArchivio().map(o => [o.id, 'Archivio'])) : null;

  // Chi ha inserito almeno un ordine: il filtro compare solo se il dato esiste
  const creators = [...new Set(TCFactory.getOrders().filter(o => !o.deletedAt && o.createdBy).map(o => o.createdBy))]
    .sort((a, b) => a.localeCompare(b, 'it'));
  if (AppState.filterCreator && !creators.includes(AppState.filterCreator)) AppState.filterCreator = '';
  if (AppState.filterCreator && !q) filtered = filtered.filter(o => o.createdBy === AppState.filterCreator);

  const primaDeiTag = filtered;   // per il numero di ordini su ogni tag
  if (AppState.filterTags.length > 0 && !q) {
    filtered = filtered.filter(o => AppState.filterTags.every(t => o.tags.includes(t)));
  }

  // Box di lavorazione: Tutti + una per ogni lavorazione delle Impostazioni. Un ordine con più
  // lavorazioni compare in ognuna. Il conteggio segue la scheda e i filtri di tag/autore.
  const lavBoxes = [...getLavInterne().map(l => ({ kind: 'interne', ...l })), ...getLavEsterne().map(l => ({ kind: 'esterne', ...l }))]
    .map(l => ({ ...l, key: `${l.kind}:${l.id}` }));
  if (AppState.filterLav && !lavBoxes.some(l => l.key === AppState.filterLav)) AppState.filterLav = '';
  const hasLav = (o, l) => orderLavTipi(o).some(t => t.kind === l.kind && t.id === l.id);
  const lavCount = new Map(lavBoxes.map(l => [l.key, filtered.filter(o => hasLav(o, l)).length]));
  const lavTotale = filtered.length;
  const lavSel = !q && lavBoxes.find(l => l.key === AppState.filterLav);
  if (lavSel) filtered = filtered.filter(o => hasLav(o, lavSel));
  const lavBox = (key, nome, sotto, n) => {
    const on = (AppState.filterLav || '') === key && (key ? !['dtffile', 'ordina'].includes(AppState.view) : AppState.view === 'active');
    // Senza ordini è grigia e non si clicca (se era già scelta resta cliccabile per toglierla)
    const off = !n && !on;
    // Nome e numero sulla stessa riga; Interna/Esterna la dice il gruppo (sotto)
    return `<button type="button" class="lav-box lav-box-riga ${key ? '' : 'lav-box-tutti'} ${on ? 'active' : ''} ${n ? '' : 'is-vuota'}" aria-pressed="${on}" ${off ? 'disabled' : ''}
      onclick="${key ? `setLavFilter('${escapeHtml(key)}')` : 'setOrdiniTutti()'}" title="${off ? `Nessun ordine con ${escapeHtml(nome)} in questa scheda` : key ? `Solo gli ordini con ${escapeHtml(nome)} (${sotto.toLowerCase()})` : 'Tutti gli ordini della scheda'}">
      <span class="lav-box-nome">${escapeHtml(nome)}</span>
      <span class="lav-box-n">${n}</span>
    </button>`;
  };
  const archOn = AppState.view === 'archived', dffOn = AppState.view === 'dtffile', bozzeOn = AppState.view === 'bozze', ordinaOn = AppState.view === 'ordina';
  const nDff = typeof DtfFile !== 'undefined' ? DtfFile.totale() : 0;
  const nOrdina = typeof OrdinaFornitori !== 'undefined' ? OrdinaFornitori.daOrdinare().length : 0;
  const lavBoxRow = `<div class="lav-boxes-wrap">
    <div class="lav-boxes ord-lav" role="group" aria-label="Filtra per lavorazione">
      ${lavBox('', 'Tutti', 'Ordini', archOn || dffOn || bozzeOn || ordinaOn ? ordiniAttivi().length : lavTotale)}
      ${[['interne', 'Interne', 'Interna'], ['esterne', 'Esterne', 'Esterna']].map(([k, titolo, sotto]) => {
        const del = lavBoxes.filter(l => l.kind === k);
        return del.length ? `<div class="lav-gruppo lav-gruppo-${k}" role="group" aria-label="Lavorazioni ${titolo.toLowerCase()}">
          <span class="lav-gruppo-nome">${titolo}</span>
          <div class="lav-gruppo-boxes">${del.map(l => lavBox(l.key, l.nome, sotto, lavCount.get(l.key))).join('')}</div>
        </div>` : '';
      }).join('')}
    ${typeof DtfFile !== 'undefined' ? `<button type="button" class="lav-box-archivio lav-box-dff ${dffOn ? 'active' : ''} ${nDff ? 'has-n' : ''}" aria-pressed="${dffOn}" onclick="setOrdiniDtfFile()"
      title="${dffOn ? 'Torna agli ordini' : 'Stampa DTF: coda, file, conto terzi, report e scorte'}">
      ${Icons.printer(22)}<span class="lav-box-archivio-riga"><span class="lav-box-archivio-nome">DTF</span><span class="lav-box-archivio-n">${nDff}</span></span>
    </button>` : ''}
    ${typeof OrdinaFornitori !== 'undefined' ? `<button type="button" class="lav-box-archivio lav-box-ordina ${ordinaOn ? 'active' : ''} ${nOrdina ? 'has-n' : ''}" aria-pressed="${ordinaOn}" onclick="setOrdiniDaOrdinare()"
      title="${ordinaOn ? 'Torna agli ordini' : 'Scegli gli ordini e prepara i file per i fornitori'}">
      ${Icons.package(22)}<span class="lav-box-archivio-riga"><span class="lav-box-archivio-nome">Da ordinare</span><span class="lav-box-archivio-n">${nOrdina}</span></span>
    </button>` : ''}
    <button type="button" class="lav-box-archivio ${archOn ? 'active' : ''}" aria-pressed="${archOn}" onclick="setOrdiniArchivio()"
      title="${archOn ? 'Torna agli ordini' : 'Ordini archiviati'}">
      ${Icons.archive(22)}<span class="lav-box-archivio-riga"><span class="lav-box-archivio-nome">Archivio</span><span class="lav-box-archivio-n">${nArchived}</span></span>
    </button>
    </div>
  </div>`;

  // Data: dal più vecchio al più recente, nient'altro.
  // Scadenza: scadenza più vicina prima (deadline, oppure quella automatica), anche se l'ordine è più recente.
  const NO_DATE = '9999-12-31';
  const deadlineOf = (o) => TCFactory.getEffectiveDeadline(o)?.date || NO_DATE;
  const cmpDate     = (a, b) => (a.dataOrdine || NO_DATE).localeCompare(b.dataOrdine || NO_DATE);
  const cmpScadenza = (a, b) => deadlineOf(a).localeCompare(deadlineOf(b));

  if (AppState.sortKey === 'priorita') AppState.sortKey = 'scadenza';   // vecchio nome
  if (!['data', 'scadenza'].includes(AppState.sortKey)) AppState.sortKey = 'data';

  const cmp = AppState.sortKey === 'scadenza' ? cmpScadenza : cmpDate;
  const dir = AppState.sortDir === 'desc' ? -1 : 1;
  // Solo l'ordinamento scelto (gli urgenti si riconoscono dal rosso, non vengono più messi in cima);
  // a parità, l'altro criterio
  const cmp2 = AppState.sortKey === 'scadenza' ? cmpDate : cmpScadenza;
  const sorted = [...filtered].sort((a, b) => dir * cmp(a, b) || cmp2(a, b));

  // Intestazione cliccabile con freccia del verso attuale
  const sortHdr = (key, label, cls) => {
    const active = AppState.sortKey === key;
    const arrow  = active ? (AppState.sortDir === 'asc' ? '↑' : '↓') : '↕';
    const next   = active && AppState.sortDir === 'asc' ? 'decrescente' : 'crescente';
    return `<div class="${cls} orc-hdr"><button type="button" class="sort-hdr ${active ? 'active' : ''}" data-sort="${key}"
      onclick="event.stopPropagation();toggleSort('${key}')" aria-label="Ordina per ${label.toLowerCase()} in ordine ${next}"
      ${active ? `aria-sort="${AppState.sortDir === 'asc' ? 'ascending' : 'descending'}"` : ''}>${label} <span class="sort-arrow" aria-hidden="true">${arrow}</span></button></div>`;
  };


  const allTags = TCFactory.getTags();
  // Tag come tasti grandi (sezioni): colore del tag, pieno quando è scelto. Il numero segue
  // la scheda, l'autore e la box di lavorazione (non gli altri tag).
  const perTag = lavSel ? primaDeiTag.filter(o => hasLav(o, lavSel)) : primaDeiTag;
  const tagCount = (name) => perTag.filter(o => o.tags.includes(name)).length;
  const tagFilterRow = allTags.length > 0 ? `
    <div class="tag-sezioni" role="group" aria-label="Filtra per tag">
      ${allTags.map(t => {
        const active = AppState.filterTags.includes(t.name);
        const n = tagCount(t.name), off = !n && !active;
        return `<button type="button" class="tag-sezione ${active ? 'active' : ''}" aria-pressed="${active}" ${off ? 'disabled title="Nessun ordine con questo tag qui"' : ''} onclick="toggleTagFilter('${escapeHtml(t.name)}')"
          style="--tag:${t.color};">
          <span class="tag-sezione-dot"></span><span class="tag-sezione-nome">${escapeHtml(t.name)}</span><span class="tag-sezione-n">${n}</span>
        </button>`;
      }).join('')}
    </div>` : '';

  // Filtri dell'archivio: tasti grandi come quelli dei brand, ognuno col suo colore e il numero
  const archiveFilterRow = AppState.view === 'archived' ? (() => {
    const arch = ordiniArchivio();
    const filtri = [
      { id: 'all',           nome: 'Tutti',          colore: '#94A3B8', n: arch.length },
      { id: 'dariscuotere',  nome: 'Da riscuotere',  colore: '#EF4444', n: arch.filter(o => !o.paymentDone).length },
      { id: 'fatturati',     nome: 'Fatturati',      colore: '#22C55E', n: arch.filter(o => o.invoiceConfirmed).length },
      { id: 'non-fatturati', nome: 'Non fatturati',  colore: '#F59E0B', n: arch.filter(o => !o.invoiceConfirmed).length },
    ];
    return `<div class="tag-sezioni arch-filtri" role="group" aria-label="Filtro dell'archivio">${filtri.map(f => {
      const active = AppState.filterArchive === f.id;
      return `<button type="button" class="tag-sezione ${active ? 'active' : ''}" aria-pressed="${active}" onclick="setArchiveFilter('${f.id}')" style="--tag:${f.colore};">
          <span class="tag-sezione-dot"></span><span class="tag-sezione-nome">${f.nome}</span><span class="tag-sezione-n">${f.n}</span>
        </button>`;
    }).join('')}</div>`;
  })() : '';

  const emptyMsg =
    q || AppState.filterTags.length > 0 || AppState.filterCreator || lavSel ? 'Nessun risultato.' :
    AppState.view === 'archived'       ? 'Nessun ordine archiviato.' :
    AppState.view === 'bozze'          ? 'Nessuna bozza.' :
    'Nessun ordine.';

  // Header colonne: una per ogni etichetta dei pulsanti che compare in questa scheda
  const rowView = ordiniVistaColonne();
  const hdrGrid = `<div class="order-row-grid" style="${Pulsanti.gridStyle(rowView)}">
        <div class="orc-name orc-hdr">Nome</div>
        <div class="orc-tags orc-hdr" title="Tipologia">Tipo</div>
        ${sortHdr('data', 'Creato', 'orc-date')}
        ${sortHdr('scadenza', 'Scade', 'orc-deadline')}
        <div class="orc-files orc-hdr">Ordine</div>
        ${Pulsanti.gruppiCentro(rowView).map(g => {
          if (!Pulsanti.raggruppabile(g.id)) return `<div class="orc-lav orc-hdr orc-gruppo">${escapeHtml(g.nome)}</div>`;
          const on = AppState.groupBy === g.id;
          return `<div class="orc-lav orc-hdr orc-gruppo"><button type="button" class="sort-hdr ${on ? 'active' : ''}" aria-pressed="${on}"
            onclick="event.stopPropagation();toggleGroupBy('${escapeHtml(g.id)}')" title="${on ? 'Togli il raggruppamento' : `Raggruppa gli ordini per lavorazione di ${escapeHtml(g.nome)}`}">${escapeHtml(g.nome)} <span class="sort-arrow" aria-hidden="true">${on ? '▤' : '☰'}</span></button></div>`;
        }).join('')}
        <div class="orc-evasione orc-hdr">Evasione</div>
        <div class="orc-payment orc-hdr">Pagamento</div>
        ${Pulsanti.gruppiFondo(rowView).map(g => `<div class="orc-lav orc-hdr orc-gruppo orc-gruppo-fondo" aria-label="${escapeHtml(g.nome)}"></div>`).join('')}
        <div class="orc-archivio orc-hdr" aria-label="Archivia"></div>
      </div>`;

  // Telefono e tablet: niente intestazione a colonne, una fila di tasti per ordinare e raggruppare
  const compatto = typeof Disp !== 'undefined' && Disp.compatto();
  const ordiniBarraSchede = compatto ? `<div class="oc-ordina" role="group" aria-label="Ordina e raggruppa">
        ${sortHdr('data', 'Creato', 'oc-ordina-voce')}
        ${sortHdr('scadenza', 'Scade', 'oc-ordina-voce')}
        ${Pulsanti.gruppiCentro(rowView).filter(g => Pulsanti.raggruppabile(g.id)).map(g => {
          const on = AppState.groupBy === g.id;
          return `<div class="oc-ordina-voce orc-hdr"><button type="button" class="sort-hdr ${on ? 'active' : ''}" aria-pressed="${on}"
            onclick="event.stopPropagation();toggleGroupBy('${escapeHtml(g.id)}')">${on ? 'Raggruppati' : 'Raggruppa'}: ${escapeHtml(g.nome)}</button></div>`;
        }).join('')}
      </div>` : '';

  // Ricerca, autore e ordinamento stanno nella barra in alto, accanto al titolo (ordiniToolbarHtml)
  AppState._ordiniTb = { creators, nRisultati: q ? filtered.length : null };
  aggiornaOrdiniToolbar();
  // DTF-FILE su Coda di stampa o Conto terzi già aperti: si aggiornano le box, non la scheda (non si perde quello che si scrive)
  if (dffOn && !q && DtfFile.giaAperto()) {
    const wrap = document.querySelector('#orderlist-root .lav-boxes-wrap');
    if (wrap) wrap.outerHTML = lavBoxRow;
    DtfFile.aggiornaAperto();
    return;
  }
  // Da ordinare già aperta: si aggiornano i riquadri e l'elenco, non il campo di ricerca
  if (ordinaOn && !q && OrdinaFornitori.aperta()) {
    const wrap = document.querySelector('#orderlist-root .lav-boxes-wrap');
    if (wrap) wrap.outerHTML = lavBoxRow;
    if (typeof Disp !== 'undefined') Disp.filtriOrdini();
    OrdinaFornitori.aggiorna();
    return;
  }
  document.getElementById('orderlist-root').innerHTML = `
    <div class="glass-card list-shell">
      ${q ? '' : lavBoxRow}
      ${dffOn && !q ? DtfFile.html() : ordinaOn && !q ? OrdinaFornitori.html() : `
      ${q ? '' : tagFilterRow}
      ${q ? '' : archiveFilterRow}
      <div class="order-rows">
        ${compatto ? ordiniBarraSchede : `<div class="order-row-item order-row-header-row" onclick="event.stopPropagation()">
          ${hdrGrid}
        </div>`}
        ${sorted.length === 0
          ? `<div class="empty-list">${emptyMsg}</div>`
          : groupedRows(sorted, rowView)}
      </div>`}
    </div>
  `;
  Pulsanti.adattaColonne(document.getElementById('orderlist-root'));
  if (dffOn && !q) DtfFile.monta();
  if (ordinaOn && !q) OrdinaFornitori.aggiorna();
}


// Raggruppa per lavorazione: clic sull'intestazione di un'etichetta (es. INTERNA). Un gruppo per ogni
// pulsante dell'etichetta, nell'ordine delle Impostazioni; un ordine con più lavorazioni compare in ognuna.
// Dentro ogni gruppo resta l'ordinamento scelto (data di creazione o scadenza).
function toggleGroupBy(id) { AppState.groupBy = AppState.groupBy === id ? '' : id; renderOrderList(); }
function groupedRows(sorted, view) {
  const g = AppState.groupBy && Pulsanti.raggruppabile(AppState.groupBy) && Pulsanti.gruppiVista(view).find(x => x.id === AppState.groupBy);
  if (!g) return sorted.map(o => renderOrderRow(o)).join('');
  const pulsanti = Pulsanti.all().filter(p => Pulsanti.gruppoDi(p) === g.id && p.attivo !== false && !Pulsanti.orfano(p));
  const head = (nome, n) => `<div class="order-group-head"><strong>${escapeHtml(nome)}</strong><span>${n} ${n === 1 ? 'ordine' : 'ordini'}</span></div>`;
  const sections = pulsanti.map(p => {
    const list = sorted.filter(o => Pulsanti.visibile(o, p));
    return list.length ? head(Pulsanti.nome(p), list.length) + list.map(o => renderOrderRow(o)).join('') : '';
  });
  const senza = sorted.filter(o => !pulsanti.some(p => Pulsanti.visibile(o, p)));
  if (senza.length) sections.push(head(`Senza ${g.nome.toLowerCase()}`, senza.length) + senza.map(o => renderOrderRow(o)).join(''));
  return sections.join('');
}

// Controlli degli Ordini nella barra in alto (js/nav.js li mette in .toolbar-center accanto al titolo)
function ordiniToolbarHtml() {
  if (typeof Nav === 'undefined' || Nav.current !== 'ordini') return '';
  const { creators = [], nRisultati = null } = AppState._ordiniTb || {};
  return `<div class="ordini-tb" id="ordini-tb">
      <label class="ordini-tb-cerca">
        ${Icons.search()}
        <input type="text" placeholder="Cerca in tutti gli ordini…" aria-label="Cerca in tutti gli ordini: nome, cliente, tag, autore" value="${escapeHtml(AppState.searchQuery)}" oninput="setSearchQuery(this.value)">
        ${nRisultati != null ? `<span class="ordini-tb-n">${nRisultati} ${nRisultati === 1 ? 'risultato' : 'risultati'}</span>` : ''}
      </label>
      ${creators.length ? `
      <select class="ordini-tb-sel" aria-label="Inserito da" onchange="AppState.filterCreator=this.value;renderOrderList()">
        <option value="">Autore: tutti</option>
        ${creators.map(c => `<option value="${escapeHtml(c)}" ${AppState.filterCreator === c ? 'selected' : ''}>Autore: ${escapeHtml(c)}</option>`).join('')}
      </select>` : ''}
      <select class="ordini-tb-sel" aria-label="Ordina per" onchange="setSortKey(this.value)">
        <option value="data" ${AppState.sortKey === 'data' ? 'selected' : ''}>Ordina: data</option>
        <option value="scadenza" ${AppState.sortKey === 'scadenza' ? 'selected' : ''}>Ordina: scadenza</option>
      </select>
      <button type="button" class="ordini-tb-info" onclick="event.stopPropagation();toggleLegendaOrdini(this)" title="Legenda: cosa vogliono dire colori e simboli" aria-label="Legenda degli ordini" aria-haspopup="dialog">i</button>
    </div>`;
}

// ── Legenda della lista Ordini (tasto «i» nella barra) ──
function legendaOrdiniHtml() {
  const voce = (esempio, testo) => `<div class="leg-voce"><div class="leg-es">${esempio}</div><div class="leg-txt">${testo}</div></div>`;
  const riga = (cls, txt) => `<span class="leg-riga ${cls}">${txt}</span>`;
  const pill = (cls, txt, data = '') => `<span class="leg-pill-wrap"><span class="stage-pill ${cls}">${txt}</span>${data ? `<span class="leg-data">${data}</span>` : ''}</span>`;
  const btn = (cls, inner) => `<span class="file-quick-btn ${cls}">${inner}</span>`;
  return `
    <div class="leg-testa"><strong>Legenda ordini</strong><button type="button" class="leg-chiudi" onclick="chiudiLegendaOrdini()" aria-label="Chiudi">${Icons.x(14)}</button></div>
    <div class="leg-corpo">
      <section><h4>Colore della riga</h4>
        ${voce(riga('', 'Ordine'), 'Normale: niente da segnalare.')}
        ${voce(riga('leg-giallo', 'Ordine'), '<b>Striscia gialla</b>: il DTF è fatto ma l\'ordine non è finito (c\'è ancora un\'altra lavorazione da fare, o manca la spunta finale).')}
        ${voce(riga('leg-rosso', 'Ordine'), '<b>Striscia arancione</b> (urgente): priorità «Urgente» scelta a mano, oppure mancano 3 giorni o meno alla scadenza (anche scaduto). Vince sul giallo.')}
        ${voce(riga('leg-rosso leg-bordo', 'Ordine'), '<b>Striscia rossa</b>: la scadenza messa a mano è a 3 giorni o meno, o è già passata. Vince su tutti.')}
        <p class="leg-nota">Gli ordini evasi non diventano mai arancioni né rossi.</p>
      </section>
      <section><h4>Cose che mancano</h4>
        ${voce(btn('manca', '<span class="manca-ico">📋</span>') + btn('bozze-btn manca', Icons.maglietta(17)), 'Riquadro rosso: manca il modulo d\'ordine o mancano le bozze (clic per sistemare).')}
        ${voce('<span class="pay-manca">€ —</span>', 'Manca il totale in € (clic per scriverlo).')}
        ${voce('<span class="leg-tratteggio"></span>', 'Manca la lavorazione (interna o esterna) e l\'ordine non è Neutro (clic per sceglierla).')}
        ${voce(btn('allegati-vuoto', '<span class="manca-ico">📄</span>'), 'Icona grigia: nessun allegato (non è obbligatorio, non viene segnalato).')}
        <p class="leg-nota">Gli ordini Neutri non hanno lavorazione né bozze; gli ordini in archivio non vengono segnalati.</p>
      </section>
      <section><h4>Colonne</h4>
        ${voce(`<span class="leg-sigle"><span class="leg-sigla" style="--tag:${coloreNegozio('boxfactorylab')}">BFL</span><span class="leg-sigla" style="--tag:${coloreNegozio('bienjugado')}">BJ</span><span class="leg-sigla" style="--tag:${coloreNegozio('salvatore')}">SAL</span><span class="leg-sigla" style="--tag:${coloreNegozio('tcfactory')}">T&amp;C</span></span>`, '<b>Tipo</b>: Box Factory Lab, Bienjugado, Salvatore, T&amp;C Factory. Cliccando filtri gli ordini di quel negozio.')}
        ${voce('<span class="leg-date"><span>21/10/26</span><b>05/11/26</b></span>', '<b>Creato</b>: data dell\'ordine. <b>Scade</b>: la scadenza. Cliccando l\'intestazione si ordina la lista.')}
        ${voce(btn('allegati-btn', '📄<span class="file-quick-n">3</span>') + btn('', '📋') + btn('bozze-btn', Icons.maglietta(17)), '<b>Ordine</b>: allegati (un\'icona sola, il numero dice quanti sono: cliccala e scorrili con le frecce), modulo d\'ordine, bozze (maglietta blu = ci sono, cliccala per vederle).')}
        ${voce('<span class="prev-badge">Preventivo da approvare</span>', 'Accanto al nome: ci sono righe in preventivo, non ordinarle finché il cliente non approva.')}
      </section>
      <section><h4>Pulsanti delle lavorazioni</h4>
        ${voce(pill('', 'DTF'), 'Grigio: da fare.')}
        ${voce(pill('senza-file', 'DTF'), 'Rosso: DTF da fare ma il file non è caricato. Cliccalo per caricarlo: va in 1. Stampare.')}
        ${voce(pill('mezzo', 'STAMPA', '18/11'), 'Giallo: passaggio a metà (DTF stampato; per le esterne, merce mandata al fornitore). Sotto, la data.')}
        ${voce(pill('done', 'RICAMO', '20/11'), 'Verde: fatto, con la data.')}
        ${voce(pill('', 'ORD') + pill('mezzo', 'ORD') + pill('done', 'ORD'), '<b>ORD</b>: prodotti da ordinare ai fornitori, ordinati in parte, ordinati tutti.')}
        ${voce(pill('done', 'C', '02/11'), '<b>C</b>: la merce è arrivata tutta.')}
        ${voce(pill('done', '✔', '10/11'), '<b>Spunta</b>: lavorazione finita, l\'ordine passa in Evasione.')}
        <p class="leg-nota">Un clic avanza il pulsante (grigio → giallo → verde), un altro clic lo toglie.</p>
      </section>
      <section><h4>Evasione e pagamento</h4>
        ${voce(`<span class="evas-btn leg-evas">${Icons.pacco(16)}</span><span class="evas-btn done leg-evas">${Icons.truck(16)}</span>`, 'Pacco: segna l\'ordine come evaso (verde = evaso). Camion: c\'è il numero di tracking; scriverlo rende l\'ordine evaso.')}
        ${voce('<span class="stage-pill leg-mini">🧾</span><span class="stage-pill done leg-mini">€</span>', '🧾 fattura confermata, € ordine pagato: verdi quando sono fatti.')}
        ${voce('<span class="pay-cifra" style="color:#ef4444">€ 78,00</span><span class="pay-cifra" style="color:#22c55e">€ 30,00</span>', 'Importo rosso: da incassare. Verde: pagato (sotto, la data del pagamento).')}
        ${voce(`<span class="arch-btn leg-arch">${Icons.archive(16)}<span>Archivia</span></span>`, 'Sposta l\'ordine in Archivio (o lo riporta tra gli attivi).')}
      </section>
    </div>`;
}
function toggleLegendaOrdini(btn) {
  if (document.getElementById('legenda-ordini')) return chiudiLegendaOrdini();
  // Popup al centro dello schermo, con lo sfondo scurito dietro
  const velo = document.createElement('div');
  velo.id = 'legenda-ordini'; velo.className = 'legenda-velo';
  velo.innerHTML = `<div class="legenda-ordini" role="dialog" aria-modal="true" aria-label="Legenda ordini">${legendaOrdiniHtml()}</div>`;
  document.body.appendChild(velo);
  velo.querySelector('.leg-chiudi')?.focus();
  btn.classList.add('on');
  setTimeout(() => {
    document.addEventListener('click', _legendaFuori);
    document.addEventListener('keydown', _legendaEsc);
  });
}
function chiudiLegendaOrdini() {
  document.getElementById('legenda-ordini')?.remove();
  document.querySelector('.ordini-tb-info')?.classList.remove('on');
  document.removeEventListener('click', _legendaFuori);
  document.removeEventListener('keydown', _legendaEsc);
}
function _legendaFuori(e) { if (!e.target.closest('.legenda-ordini')) chiudiLegendaOrdini(); }
function _legendaEsc(e) { if (e.key === 'Escape') chiudiLegendaOrdini(); }
// Ridisegna i controlli nella barra; mentre si scrive nella ricerca aggiorna solo il numero dei risultati
function aggiornaOrdiniToolbar() {
  const box = document.getElementById('ordini-tb');
  const centro = document.querySelector('#header-root .toolbar-center');
  if (!centro || (typeof Nav !== 'undefined' && Nav.current !== 'ordini')) return;
  if (box && box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') {
    const n = AppState._ordiniTb?.nRisultati;
    let el = box.querySelector('.ordini-tb-n');
    if (n == null) { el?.remove(); return; }
    if (!el) { el = document.createElement('span'); el.className = 'ordini-tb-n'; box.querySelector('.ordini-tb-cerca').appendChild(el); }
    el.textContent = `${n} ${n === 1 ? 'risultato' : 'risultati'}`;
    return;
  }
  const html = ordiniToolbarHtml();
  if (box) box.outerHTML = html; else centro.insertAdjacentHTML('beforeend', html);
}

function setLavFilter(key) {
  if (['dtffile', 'ordina'].includes(AppState.view)) { AppState.view = 'active'; AppState.filterLav = key; }
  else AppState.filterLav = AppState.filterLav === key ? '' : key;
  renderOrderList();
}
// Attivi = non evasi e non archiviati; Archivio = archiviati o evasi (pagati o no)
const inArchivio = (o) => !!o.archived || isEvasoOrdine(o);
const ordiniAttivi = () => TCFactory.getOrders().filter(o => !o.deletedAt && !inArchivio(o) && !TCFactory.isBozza(o));
// Bozze: ordini salvati incompleti, stanno nel tasto Bozze accanto a Nuovo ordine (non nella lista)
const ordiniBozze = () => TCFactory.getOrders().filter(o => !o.deletedAt && !inArchivio(o) && TCFactory.isBozza(o));
const ordiniArchivio = () => TCFactory.getOrders().filter(o => !o.deletedAt && inArchivio(o));
// Tutti: lista completa (esce anche dall'archivio)
function setOrdiniTutti() { AppState.filterLav = ''; AppState.view = 'active'; renderOrderList(); }
function setOrdiniBozze() { AppState.view = AppState.view === 'bozze' ? 'active' : 'bozze'; renderOrderList(); renderHeader(); }
function setOrdiniArchivio() { AppState.view = AppState.view === 'archived' ? 'active' : 'archived'; renderOrderList(); }
function setOrdiniDtfFile() { AppState.view = AppState.view === 'dtffile' ? 'active' : 'dtffile'; renderOrderList(); }
// Colonne dei pulsanti: quelle della scheda Attivi (anche nella ricerca: la spedizione ora è la colonna EVASIONE)
function ordiniVistaColonne() { return AppState.view === 'archived' && !AppState.searchQuery.trim() ? 'archived' : 'active'; }

// ── Evasione: tasto scatola (verde = evaso), camioncino quando c'è il tracking, archivia ──
// Evaso = i pulsanti "Evade l'ordine" (Impostazioni → Pulsanti) spuntati; senza, la fase "spedito".
// Il tracking sta in stages.tracking = { numero, auto, date, spedita }; { numero: '', manuale: true }
// quando è stato tolto a mano, così il tracking automatico non lo rimette.
function isEvasoOrdine(o) {
  if (!o) return false;
  return Pulsanti._ruolo(o, 'evade').length ? Pulsanti.isEvaso(o) : !!o.stages?.spedito?.done;
}
async function setEvasoOrdine(id, done) {
  const o = TCFactory.getOrderById(id);
  if (!o) return;
  const ps = Pulsanti._ruolo(o, 'evade');
  if (ps.length) { for (const p of ps) if (Pulsanti.stato(TCFactory.getOrderById(id), p).done !== done) await Pulsanti.set(id, p, done); }
  else await TCFactory.setStage(id, 'spedito', done, 'Evaso');
  // Evaso e già pagato → Archivio, come prima
  const now = TCFactory.getOrderById(id);
  if (done && now?.paymentDone && !now.archived) await TCFactory.setArchived(id, true);
}
async function setTrackingOrdine(id, numero, info = {}) {
  const o = TCFactory.getOrderById(id);
  if (!o) return;
  TrackingOrdini._statiAt = 0;   // numero nuovo: si rilegge lo stato della spedizione
  const { tracking: _, ...stages } = o.stages || {};
  stages.tracking = numero
    ? { numero, auto: !!info.auto, date: localISODate(new Date()), ...(info.spedita ? { spedita: info.spedita } : {}) }
    : { numero: '', manuale: true, date: localISODate(new Date()) };
  await TCFactory.updateOrder(id, { stages });
  TCFactory._log(numero ? `🚚 Tracking ${numero}${info.auto ? ' (automatico)' : ''}` : 'Tracking tolto', id, o.nome);
  if (numero && !isEvasoOrdine(TCFactory.getOrderById(id))) await setEvasoOrdine(id, true);
}
// ── Evasione totale o parziale (2026-12-14) ──
// I prodotti lavorati sono le righe del modulo evidenziate in giallo (rows[i].spunta.s).
// Totale: se non sono tutti segnati chiede conferma e li segna tutti. Parziale: si scelgono i prodotti
// NON lavorati; gli altri si segnano lavorati, l'ordine diventa «Parziale» e resta tra gli attivi.
function righeDaLavorare(o) {
  return (o?.orderModule?.rows || []).map((r, i) => ({ r, i }))
    .filter(({ r }) => !isPrevRow(r) && (r.codice || r.descrizione || r.catalogo || parseFloat(r.qnt)));
}
function isParzialeOrdine(o) {
  if (!o) return false;
  const ps = Pulsanti._ruolo(o, 'parziale');
  return ps.length ? ps.some(p => Pulsanti.stato(o, p).done) : !!o.stages?.speditoParzialmente?.done;
}
async function setParzialeOrdine(id, done) {
  const o = TCFactory.getOrderById(id);
  if (!o) return;
  if (Pulsanti._ruolo(o, 'parziale').length) await Pulsanti.setRuolo(id, 'parziale', done);
  else await TCFactory.setStage(id, 'speditoParzialmente', done, 'Spedito parzialmente');
}
// Segna lavorate (giallo) le righe indicate, toglie il segno alle altre se "altreNo"
async function segnaLavorate(id, indici, altreNo = false) {
  const o = TCFactory.getOrderById(id);
  if (!o?.orderModule?.rows) return;
  const set = new Set(indici);
  const daLav = new Set(righeDaLavorare(o).map(x => x.i));
  const rows = o.orderModule.rows.map((r, i) => {
    if (!daLav.has(i)) return r;
    const on = set.has(i) ? 1 : altreNo ? 0 : (r.spunta?.s || 0);
    const n = r.spunta?.n;
    const x = { ...r };
    if (on || n) x.spunta = { s: on, ...(n ? { n } : {}) }; else delete x.spunta;
    return x;
  });
  await TCFactory.updateOrder(id, { orderModule: { ...o.orderModule, rows } });
}
async function evasioneTotale(id) {
  const o = TCFactory.getOrderById(id);
  const righe = righeDaLavorare(o);
  const fatte = righe.filter(x => x.r.spunta?.s).length;
  if (fatte < righe.length) {
    const ok = await uiConfirm(`Attenzione: in ${o.nome} sono segnati come lavorati ${fatte} prodotti su ${righe.length}.\n\nSei sicuro che siano stati tutti lavorati?`, { ok: 'Sì, spuntali tutti' });
    if (!ok) return false;
    await segnaLavorate(id, righe.map(x => x.i));
  }
  await setEvasoOrdine(id, true);
  if (isParzialeOrdine(TCFactory.getOrderById(id))) TCFactory._log('📦 Evaso il resto: ordine evaso tutto', id, o.nome);
  return true;
}
function evasioneParzialeApri(id) {
  const o = TCFactory.getOrderById(id);
  const righe = righeDaLavorare(o);
  let el = document.getElementById('evas-parz-modal');
  if (!el) { el = document.createElement('div'); el.id = 'evas-parz-modal'; el.className = 'modal-overlay'; document.body.appendChild(el); }
  el.innerHTML = `
    <div class="modal evas-parz" style="max-width:920px;" role="dialog" aria-modal="true" aria-labelledby="evas-parz-title">
      <div class="modal-header"><h2 id="evas-parz-title">Evasione parziale · ${escapeHtml(o.nome)}</h2>
        <button class="btn-icon" onclick="closeModal('evas-parz-modal')" aria-label="Chiudi">${Icons.x()}</button></div>
      <div class="modal-body">
        <p class="evas-parz-testo">Spunta i prodotti <b>non ancora lavorati</b>: restano da evadere. Gli altri si segnano come lavorati.</p>
        <div class="om-scroll"><table class="om-table evas-parz-tab">
          <thead><tr><th class="om-c">Non lavorato</th><th>Fornitore</th><th>Codice</th><th>Descrizione</th><th>Colore</th><th class="om-c">QNT</th><th class="om-c">TG</th><th>Lavorazione</th></tr></thead>
          <tbody>${righe.map(({ r, i }) => `<tr class="${r.spunta?.s ? '' : 'is-manca'}" onclick="if(event.target.type!=='checkbox'){const c=this.querySelector('input');c.checked=!c.checked;}this.classList.toggle('is-manca',this.querySelector('input').checked)">
            <td class="om-c"><input type="checkbox" data-riga="${i}" ${r.spunta?.s ? '' : 'checked'} aria-label="${escapeHtml(r.descrizione || r.codice || 'Prodotto')} non lavorato"></td>
            <td class="om-strong">${escapeHtml(r.catalogo || '')}</td><td>${escapeHtml(r.codice || '')}</td><td>${escapeHtml(r.descrizione || '')}</td>
            <td>${escapeHtml(r.colore || '')}</td><td class="om-c">${escapeHtml(String(r.qnt || ''))}</td><td class="om-c">${escapeHtml(r.tg || '')}</td>
            <td class="om-strong">${escapeHtml(modRowLav(r))}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="closeModal('evas-parz-modal')">Annulla</button>
        <button type="button" class="btn btn-primary" onclick="evasioneParzialeConferma('${id}', this)">Conferma evasione parziale</button>
      </div>
    </div>`;
  el.classList.add('active');
}
async function evasioneParzialeConferma(id, btn) {
  const o = TCFactory.getOrderById(id);
  const box = [...document.querySelectorAll('#evas-parz-modal input[data-riga]')];
  const mancano = box.filter(c => c.checked).map(c => Number(c.dataset.riga));
  const fatte = box.filter(c => !c.checked).map(c => Number(c.dataset.riga));
  if (!mancano.length) { showToast('Nessun prodotto da lasciare indietro: usa Evasione totale', 'error'); return; }
  if (!fatte.length) { showToast('Spunta solo i prodotti non lavorati: almeno uno deve partire', 'error'); return; }
  btn.disabled = true;
  try {
    await segnaLavorate(id, fatte, true);
    await setParzialeOrdine(id, true);
    const rows = TCFactory.getOrderById(id)?.orderModule?.rows || [];
    const nomi = mancano.map(i => [rows[i]?.descrizione || rows[i]?.codice, rows[i]?.colore, rows[i]?.tg].filter(Boolean).join(' ')).filter(Boolean);
    TCFactory._log(`📦 Evasione parziale: mancano ${mancano.length} ${mancano.length === 1 ? 'prodotto' : 'prodotti'}${nomi.length ? ` (${nomi.join(', ')})` : ''}`, id, o.nome);
    closeModal('evas-parz-modal');
    showToast(`${o.nome}: evaso in parte, ${mancano.length} ${mancano.length === 1 ? 'prodotto resta' : 'prodotti restano'} da evadere`);
  } catch (e) { btn.disabled = false; showToast('Errore — riprova', 'error'); console.error(e); }
  renderApp();
}

async function evasioneClick(id) {
  const o = TCFactory.getOrderById(id);
  if (!o) return;
  try {
    if (!isEvasoOrdine(o) && righeDaLavorare(o).length) {
      const parz = isParzialeOrdine(o);
      const scelta = await uiScegli(`Evasione di ${o.nome}${parz ? '\n\nÈ già stato evaso in parte.' : ''}`, [
        { value: 'totale', label: parz ? 'Evasione totale (il resto)' : 'Evasione totale' },
        { value: 'parziale', label: 'Evasione parziale' },
      ]);
      if (scelta === 'parziale') { evasioneParzialeApri(id); return; }
      if (scelta !== 'totale') return;
      if (!(await evasioneTotale(id))) return;
      if (AppState.view !== 'archived') showToast(`${o.nome}: evaso, ora è nell'Archivio`);
    }
    else if (!isEvasoOrdine(o)) { await setEvasoOrdine(id, true); if (AppState.view !== 'archived') showToast(`${o.nome}: evaso, ora è nell'Archivio`); }
    else {
      const t = TrackingOrdini.numeroDi(o);
      if (!(await uiConfirm(`Togliere «evaso» da ${o.nome}?${t ? `\n\nSi toglie anche il tracking ${t}.` : ''}`, { ok: 'Togli' }))) return;
      await setTrackingOrdine(id, '');
      await setEvasoOrdine(id, false);
      if (TCFactory.getOrderById(id)?.archived) await TCFactory.setArchived(id, false);
    }
  } catch (e) { showToast('Errore — riprova', 'error'); console.error(e); }
  renderApp();
}
// Campo tracking nella riga: Invio o uscita dal campo salvano; vuoto toglie il tracking
// Cambiare (o togliere) il numero di tracking già salvato
async function modificaTracking(id) {
  const o = TCFactory.getOrderById(id);
  if (!o) return;
  const v = await uiPrompt(`Numero di tracking di ${o.nome}\n\nLascia vuoto per toglierlo.`, { value: TrackingOrdini.numeroDi(o), ok: 'Salva' });
  if (v === null || v === undefined) return;
  trackingInput(id, v);
}
async function trackingInput(id, valore) {
  const o = TCFactory.getOrderById(id);
  if (!o) return;
  const n = String(valore || '').trim().toUpperCase().replace(/\s+/g, '');
  if (n === TrackingOrdini.numeroDi(o)) return renderApp();
  try {
    await setTrackingOrdine(id, n);
    if (n && AppState.view !== 'archived') showToast(`${o.nome}: tracking salvato, ora è nell'Archivio`);
  } catch (e) { showToast('Errore — riprova', 'error'); console.error(e); }
  renderApp();
}
// Archivia / riporta tra gli attivi. Un ordine evaso torna attivo solo togliendo l'evaso (e il tracking).
async function archivioClick(id) {
  const o = TCFactory.getOrderById(id);
  if (!o) return;
  try {
    if (!inArchivio(o)) {
      await TCFactory.setArchived(id, true);
      showToast(`${o.nome}: archiviato`);
    } else {
      if (isEvasoOrdine(o)) {
        const t = TrackingOrdini.numeroDi(o);
        if (!(await uiConfirm(`Riportare ${o.nome} tra gli ordini attivi?\n\nSi toglie anche «evaso»${t ? ` e il tracking ${t}` : ''}.`, { ok: 'Riporta' }))) return;
        await setTrackingOrdine(id, '');
        await setEvasoOrdine(id, false);
      }
      if (TCFactory.getOrderById(id)?.archived) await TCFactory.setArchived(id, false);
      showToast(`${o.nome}: di nuovo tra gli attivi`);
    }
  } catch (e) { showToast('Errore — riprova', 'error'); console.error(e); }
  renderApp();
}
function setArchiveFilter(f) { AppState.filterArchive = f; renderOrderList(); }


// Ordine segnato "Urgente" (priorità scelta a mano)
// Deadline messa a mano a 3 giorni o meno (scadute comprese), ordine non ancora evaso
function isNearDeadline(o) {
  if (!o?.deadline || (typeof Pulsanti !== 'undefined' && Pulsanti.isEvaso(o))) return false;
  return (new Date(o.deadline + 'T00:00:00') - new Date(new Date().toDateString())) / 86400000 <= 3;
}

// Urgente: priorità scelta a mano, oppure in automatico a 3 giorni dalla deadline
function isUrgentOrder(o) {
  if (isEvasoOrdine(o)) return false;   // evaso: non è più urgente (niente rosso, non va in cima)
  const p = TCFactory.getPriority(o.priorityId);
  return o.priorityId === 'urgente' || (p?.label || '').trim().toLowerCase() === 'urgente' || isNearDeadline(o);
}

// Tipologia nella lista Ordini: sigla corta (nome intero nel suggerimento)
const SIGLE_TIPOLOGIA = { 'box factory lab': 'BFL', 'bienjugado': 'BJ', 'bien jugado': 'BJ', 'salvatore': 'SAL', 't&c factory': 'T&C', 't&c': 'T&C' };
function siglaTipologia(t) {
  const k = String(t || '').trim().toLowerCase();
  if (SIGLE_TIPOLOGIA[k]) return SIGLE_TIPOLOGIA[k];
  const parole = k.split(/\s+/).filter(Boolean);
  return (parole.length > 1 ? parole.map(w => w[0]).join('') : k.slice(0, 3)).toUpperCase().slice(0, 3);
}

function renderOrderRow(o) {
  const view  = ordiniVistaColonne();

  // Scadenza: data impostata o automatica; urgente se scelto a mano o a 3 giorni dalla deadline
  const dl = TCFactory.getEffectiveDeadline(o);
  const isUrgent = isUrgentOrder(o);
  // Bordo rosso solo per scadenze impostate a mano, a 3 giorni o meno (scadute comprese)
  const nearDeadline = isNearDeadline(o);

  // Tag cliccabili
  const tagPills = o.tags.slice(0, 3).map(t => {
    const c = TCFactory.getTagColor(t);
    const active = AppState.filterTags.includes(t);
    return `<button class="chip chip-btn orc-tag" onclick="event.stopPropagation();toggleTagFilter('${escapeHtml(t)}')" title="${escapeHtml(t)}" aria-label="${escapeHtml(t)}"
      style="background:${active ? c : `color-mix(in srgb, ${c} 14%, transparent)`};color:${active ? '#fff' : c};--tag:${c};">${escapeHtml(siglaTipologia(t))}</button>`;
  }).join('');

  // Allegati ordine + modulo
  // Allegati: UNA sola icona col numero in apice se sono più di uno; il clic li apre e si scorrono.
  // Grigia e ferma se non ce ne sono (non è un dato obbligatorio)
  const nFiles = (o.files || []).length;
  const f0 = (o.files || [])[0];
  const filesIco = nFiles === 1 && f0.type?.startsWith('image/') ? '🖼' : nFiles === 1 && f0.type !== 'application/pdf' ? '📎' : '📄';
  const filesBtns = nFiles
    ? `<button class="file-quick-btn allegati-btn" onclick="event.stopPropagation();quickPreviewFile('${o.id}',0)"
        title="${nFiles === 1 ? escapeHtml(f0.name) : `${nFiles} allegati: clic per vederli`}" aria-label="${nFiles === 1 ? `Allegato: ${escapeHtml(f0.name)}` : `${nFiles} allegati`}">${filesIco}${nFiles > 1 ? `<span class="file-quick-n" aria-hidden="true">${nFiles}</span>` : ''}</button>`
    : `<button type="button" class="file-quick-btn allegati-vuoto" disabled title="Nessun allegato" aria-label="Nessun allegato"><span class="manca-ico">📄</span></button>`;
  // Cosa manca all'ordine (solo tra gli attivi): lavorazione, totale €, modulo d'ordine, bozze.
  // Gli ordini Neutri non hanno lavorazione né bozze.
  const nBozze = BozzeOrdini.di(o.id).length;
  const manca = ordineManca(o);
  // Triangolo rosso: il clic apre «Cosa manca» (js/ordine-manca.js), da cui si sistema tutto
  const moduleBtn  = !manca.modulo && (o.orderModule?.rows?.length || 0) > 0
    ? `<button class="file-quick-btn ${orderPrevCount(o) ? 'has-prev' : ''}" onclick="event.stopPropagation();previewOrderModule('${o.id}')" title="Visualizza modulo d'ordine${orderPrevCount(o) ? ' (con preventivi da approvare)' : ''}">📋</button>`
    : manca.modulo ? `<button type="button" class="file-quick-btn manca" onclick="event.stopPropagation();OrdineManca.apri('${o.id}')" title="Manca il modulo d'ordine: clic per sistemare"><span class="manca-ico">📋</span></button>` : '';

  // Pagamento con importo colorato condizionalmente
  const payDone  = o.paymentDone || false;
  const invConf  = o.invoiceConfirmed || false;
  const importo  = parseFloat(o.importo) || 0;
  const impStr   = importo > 0 ? `€ ${importo.toLocaleString('it-IT', {minimumFractionDigits:2, maximumFractionDigits:2})}` : '';

  // Pagamento su una riga: fattura, €, poi l'importo (grande)
  const paymentCell = `
    <div class="orc-payment">
      <div class="pay-tasti">
        <button class="stage-pill ${invConf?'done':''}"
          onclick="event.stopPropagation();toggleInvoiceConfirmed('${o.id}',${!invConf})"
          title="${invConf ? 'Fattura confermata' : 'Conferma fattura'}"
          style="font-size:0.82rem;padding:2px 6px;">🧾</button>
      </div>
      ${manca.totale
        ? `<button type="button" class="pay-euro pay-manca manca" onclick="event.stopPropagation();OrdineManca.apri('${o.id}')" title="Manca il totale in €: clic per scriverlo">€ —</button>`
        : `<button type="button" class="pay-euro ${payDone ? 'pagato' : importo > 0 ? 'da-pagare' : ''}"
          onclick="event.stopPropagation();togglePayment('${o.id}',${!payDone})"
          title="${payDone ? 'Pagato (clic per togliere)' : 'Segna come pagato'}">${impStr || '€'}</button>`}
    </div>`;

  const scadenzaCell = `<div class="orc-deadline">${dl
    ? `<span class="deadline-date">${TCFactory.formatDate(dl.date, { day: '2-digit', month: '2-digit', year: '2-digit' })}</span>`
    : '<span style="color:var(--text-muted);">—</span>'}</div>`;
  // Bozze (PDF dal NAS): maglietta cliccabile se ci sono, grigia altrimenti
  const bozzeBtn = `<button type="button" class="file-quick-btn bozze-btn ${manca.bozze ? 'manca' : ''}" ${nBozze || manca.bozze ? '' : 'disabled'}
      onclick="event.stopPropagation();${nBozze ? `apriBozzeOrdine('${o.id}')` : `OrdineManca.apri('${o.id}')`}" title="${nBozze ? (nBozze > 1 ? `Apri le bozze (${nBozze})` : 'Apri la bozza') : manca.bozze ? 'Mancano le bozze: clic per caricarle' : 'Nessuna bozza'}"
      aria-label="${nBozze ? 'Apri le bozze' : manca.bozze ? 'Mancano le bozze: carica' : 'Nessuna bozza'}">${Icons.maglietta(17)}</button>`;
  const ordineCell   = `<div class="orc-files">${filesBtns}${moduleBtn}${bozzeBtn}</div>`;

  // Pulsanti di avanzamento, una colonna per etichetta (Impostazioni → Pulsanti ordine, js/pulsanti.js)
  const section = AppState.searchQuery.trim() ? AppState.sectionOf?.get(o.id) : '';

  // Ultima colonna, dopo il pagamento: archivia / riporta tra gli attivi
  const archivioCell = `<div class="orc-archivio">
      <button type="button" class="arch-btn ${inArchivio(o) ? 'on' : ''}" onclick="event.stopPropagation();archivioClick('${o.id}')"
        title="${inArchivio(o) ? 'Riporta tra gli attivi' : 'Archivia'}" aria-label="${inArchivio(o) ? 'Riporta tra gli attivi' : 'Archivia'}">${inArchivio(o) ? Icons.archiveRestore(18) : Icons.archive(18)}<span>${inArchivio(o) ? 'Riporta' : 'Archivia'}</span></button>
    </div>`;
  // Evasione: scatola (verde se evaso) o camioncino col tracking, numero di tracking
  const evaso = isEvasoOrdine(o), trk = TrackingOrdini.numeroDi(o), trkAuto = !!o.stages?.tracking?.auto;
  const evasioneCell = `<div class="orc-evasione">
      <div class="evas-tasti">
        <button type="button" class="evas-btn ${evaso ? 'done' : isParzialeOrdine(o) ? 'parziale' : ''}" aria-pressed="${evaso}" onclick="event.stopPropagation();evasioneClick('${o.id}')"
          title="${evaso ? 'Evaso — clic per toglierlo' : isParzialeOrdine(o) ? 'Evaso in parte — clic per evadere il resto' : 'Segna come evaso'}" aria-label="${evaso ? 'Evaso' : isParzialeOrdine(o) ? 'Evaso in parte' : 'Segna come evaso'}">${trk ? Icons.truck(18) : Icons.pacco(18)}</button>
      </div>
      ${!inArchivio(o) ? '' : trk ? `<div class="evas-trk-box trk-${TrackingOrdini.colore(trk)}">
        <a class="evas-trk-link" href="${escapeHtml(TrackingOrdini.url(trk))}" target="_blank" rel="noopener" onclick="event.stopPropagation()"
          title="${escapeHtml(TrackingOrdini.testoStato(trk))} — apri il tracciamento" aria-label="Tracciamento ${escapeHtml(trk)}: ${escapeHtml(TrackingOrdini.testoStato(trk))}">${escapeHtml(trk)}</a>
        <button type="button" class="evas-trk-mod" onclick="event.stopPropagation();modificaTracking('${o.id}')" title="Cambia il numero di tracking" aria-label="Cambia il numero di tracking">${Icons.edit(13)}</button>
      </div>` : `<input type="text" class="evas-trk ${trk ? 'has' : ''}" value="${escapeHtml(trk)}" placeholder="Tracking" maxlength="40" spellcheck="false" autocomplete="off"
        aria-label="Numero di tracking di ${escapeHtml(o.nome)}" title="${trk ? (trkAuto ? 'Trovato in automatico dalle spedizioni GLS' : 'Numero di tracking') : 'Scrivi il numero di tracking: l\'ordine diventa evaso'}"
        onclick="event.stopPropagation()" onkeydown="event.stopPropagation();if(event.key==='Enter')this.blur();if(event.key==='Escape'){this.value=this.defaultValue;this.blur();}"
        onchange="trackingInput('${o.id}', this.value)">`}
    </div>`;
  // Lavorazione mancante: bordo rosso sulle colonne delle lavorazioni (es. INTERNA / ESTERNA)
  const mancaLav = (g) => manca.lavorazione && Pulsanti.gruppoLavorazioni(g.id) ? 'manca' : '';
  const gruppiCells = Pulsanti.gruppiCentro(view).map(g =>
    `<div class="orc-lav orc-pills orc-gruppo ${mancaLav(g)}" ${mancaLav(g) ? `onclick="event.stopPropagation();OrdineManca.apri('${o.id}')" title="Manca la lavorazione: clic per sceglierla"` : ''}>${pulsantiPills(o, g.id)}</div>`).join('');
  const gruppiFondoCells = Pulsanti.gruppiFondo(view).map(g =>
    `<div class="orc-lav orc-pills orc-gruppo orc-gruppo-fondo ${mancaLav(g)}" ${mancaLav(g) ? `onclick="event.stopPropagation();OrdineManca.apri('${o.id}')" title="Manca la lavorazione: clic per sceglierla"` : ''}>${pulsantiPills(o, g.id)}</div>`).join('');

  const nomeHtml = `<span class="orc-nome" title="${escapeHtml(o.nome)}">${TCFactory.isBozza(o) ? '<span class="bozza-badge" title="Ordine salvato come bozza: aprilo e premi Crea ordine per mandarlo in lavorazione">BOZZA</span>' : ''}${escapeHtml(o.nome)}${section ? ` <span class="order-section-badge">${section}</span>` : ''}${orderPrevCount(o) ? ` <span class="prev-badge" title="Righe in preventivo: non ordinare fino all'approvazione">${prevBadgeText(o)}</span>` : ''}</span>${orderDesc(o) ? `<small class="orc-desc">${escapeHtml(orderDesc(o))}</small>` : ''}`;
  const rigaCls = `order-row-item ${isUrgent ? 'order-urgent' : ''} ${Pulsanti.rigaGialla(o) ? 'order-giallo' : ''} ${nearDeadline ? 'order-near-deadline' : ''}`;

  // Telefono e tablet in verticale: scheda invece della riga a colonne. Stesse celle e stessi tasti,
  // messi su righe: nome e tipo · date e file · pulsanti di lavorazione col nome del gruppo · evasione, pagamento, archivio
  if (typeof Disp !== 'undefined' && Disp.compatto()) {
    const gruppo = (g) => {
      const pills = pulsantiPills(o, g.id), m = mancaLav(g);
      if (!pills && !m) return '';
      return `<div class="oc-gruppo ${m}" ${m ? `onclick="event.stopPropagation();OrdineManca.apri('${o.id}')" title="Manca la lavorazione: tocca per sceglierla"` : ''}>
        <span class="oc-gruppo-nome">${escapeHtml(g.nome)}</span>
        <div class="orc-pills">${pills || '<span class="oc-manca">Manca la lavorazione</span>'}</div>
      </div>`;
    };
    const gruppi = [...Pulsanti.gruppiCentro(view), ...Pulsanti.gruppiFondo(view)].map(gruppo).join('');
    const data = (etichetta, d, cls = '') => `<span class="oc-data ${cls}"><small>${etichetta}</small>${d}</span>`;
    return `
    <div class="${rigaCls} order-card" role="button" tabindex="0"
      onclick="openOrderDetail('${o.id}')" onkeydown="if(event.key==='Enter')openOrderDetail('${o.id}')">
      <div class="oc-testa">
        <div class="orc-name">${nomeHtml}</div>
        <div class="orc-tags">${tagPills}</div>
      </div>
      <div class="oc-meta">
        ${data('Creato', TCFactory.formatDate(o.dataOrdine, { day: '2-digit', month: '2-digit', year: '2-digit' }) || '—')}
        ${data('Scade', dl ? TCFactory.formatDate(dl.date, { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—', 'oc-scade')}
        ${ordineCell}
      </div>
      ${gruppi ? `<div class="oc-gruppi">${gruppi}</div>` : ''}
      <div class="oc-azioni">
        ${evasioneCell}
        ${paymentCell}
        ${archivioCell}
      </div>
    </div>`;
  }

  return `
    <div class="${rigaCls}" role="button" tabindex="0"
      onclick="openOrderDetail('${o.id}')" onkeydown="if(event.key==='Enter')openOrderDetail('${o.id}')">
      <div class="order-row-grid" style="${Pulsanti.gridStyle(view)}">
        <div class="orc-name">${nomeHtml}</div>
        <div class="orc-tags">${tagPills}</div>
        <div class="orc-date">${TCFactory.formatDate(o.dataOrdine,{day:'2-digit',month:'2-digit',year:'2-digit'})}</div>
        ${scadenzaCell}
        ${ordineCell}
        ${gruppiCells}
        ${evasioneCell}
        ${paymentCell}
        ${gruppiFondoCells}
        ${archivioCell}
      </div>
    </div>`;
}

// Cosa manca a un ordine attivo: lavorazione, totale €, modulo d'ordine, bozze (i Neutri non hanno lavorazione né bozze)
const ORDINE_MANCA_NOMI = { lavorazione: 'lavorazione', totale: 'totale in €', modulo: 'modulo d\'ordine', bozze: 'bozze' };
function ordineManca(o) {
  if (!o || inArchivio(o)) return {};
  const neutro = TCFactory.isNeutro(o);
  return {
    lavorazione: !neutro && orderLavTipi(o).length === 0,
    totale: !(parseFloat(o.importo) > 0),
    modulo: !(o.orderModule?.rows?.length > 0),
    bozze: !neutro && !BozzeOrdini.di(o.id).length,
  };
}

function quickPreviewFile(orderId, fileIndex = 0) {
  const order = TCFactory.getOrderById(orderId);
  if (!order || !order.files?.[fileIndex]) return;
  previewFiles(order.files, fileIndex);
}


async function togglePayment(orderId, done) {
  try {
    // Leggi stato PRIMA dell'aggiornamento (cache locale è aggiornata)
    const order   = TCFactory.getOrderById(orderId);
    const isEvaso = !!order && Pulsanti.isEvaso(order);
    const today   = TCFactory.getDefaultDate();

    await TCFactory.updateOrder(orderId, {
      paymentDone: done,
      paymentDate: done ? today : null,
    });

    // Archivio SOLO se ENTRAMBI Evaso E € sono true
    if (done && isEvaso) {
      await TCFactory.setArchived(orderId, true);   // → Archivio
    } else if (!done) {
      await TCFactory.setArchived(orderId, false);  // Deseleziona € → esce dall'archivio
    }
    // done=true ma !isEvaso → resta in Evasione (non archivia)

    renderApp();
  } catch(e) { showToast('Errore pagamento', 'error'); console.error(e); }
}


async function toggleInvoiceConfirmed(orderId, confirmed) {
  try {
    await TCFactory.updateOrder(orderId, { invoiceConfirmed: confirmed });
    renderApp();
  } catch(e) { showToast('Errore fattura', 'error'); }
}


// Modulo a cui appartiene una riga: 0 = modulo d'ordine, 1… = integrazioni
// (le righe vecchie con integrazione: true valgono come prima integrazione)
const modGroup = (r) => r?.integrazione === true ? 1 : (parseInt(r?.integrazione) || 0);

// Preventivi: un modulo (anche il primo) può essere un preventivo. Le sue righe hanno preventivo: true
// e NON vanno ordinate né lavorate finché non viene approvato: niente spunta "Ord.", fuori dal totale
// dell'ordine e dalle lavorazioni (schede Interne/Esterne). Approvato, diventa un modulo normale.
const isPrevRow = (r) => !!r?.preventivo;
const prevGroupsOf = (rows) => [...new Set((rows || []).filter(isPrevRow).map(modGroup))];
const orderRows = (rows) => (rows || []).filter(r => !isPrevRow(r));        // righe da ordinare

// ── Merce arrivata, riga per riga (richiesta Riccardo 2026-11-23) ──
// rows[i].arrivo = { at: ISO, da: nickname }: quando e chi l'ha segnata. Tutte le righe da ordinare arrivate →
// la fase Merce ("C") si spunta da sola; solo alcune → Merce risulta PARZIALE; se se ne toglie una torna da fare.
// La colonna è la prima della riga, tonda e verde col pacco: non si confonde con la spunta gialla della lavorazione.
function merceArrivo(o) {
  const righe = orderRows(o?.orderModule?.rows);
  const arrivate = righe.filter(r => r.arrivo);
  const ultima = arrivate.map(r => r.arrivo.at).filter(Boolean).sort().pop() || null;
  return { tot: righe.length, arrivate: arrivate.length, ultima };
}
const arrivoTesto = (a) => a ? `Arrivato il ${new Date(a.at).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}${a.da ? ' · ' + a.da : ''}` : '';
const arrivoBreve = (a) => a?.at ? new Date(a.at).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' }) : '';
// Fase Merce allineata alle righe: fatta se sono arrivate tutte, da fare se ne manca anche una.
// Dal form (dopoRiga false) solo se qualche riga è segnata: gli ordini con Merce spuntata a mano restano com'erano.
async function syncMerceArrivo(orderId, dopoRiga = false) {
  const o = TCFactory.getOrderById(orderId);
  const p = typeof Pulsanti !== 'undefined' ? Pulsanti.byStage('merceCompleta') : null;
  if (!o || !p) return;
  const { tot, arrivate } = merceArrivo(o);
  if (!tot || (!arrivate && !dopoRiga)) return;
  const tutte = arrivate === tot;
  if (Pulsanti.stato(o, p).done !== tutte) await Pulsanti.set(orderId, p, tutte);
}
// Spunte messe una dietro l'altra: ogni salvataggio aspetta il precedente, altrimenti il secondo partirebbe
// dalle righe vecchie e cancellerebbe il primo
const _modCoda = {};
const inCodaModulo = (orderId, fn) => (_modCoda[orderId] = (_modCoda[orderId] || Promise.resolve()).then(fn, fn));
// Spunta ORD. dalla scheda dell'ordine: la riga è stata ordinata al fornitore
const toggleModOrdinato = (orderId, idx) => inCodaModulo(orderId, async () => {
  const order = TCFactory.getOrderById(orderId);
  const rows = [...(order?.orderModule?.rows || [])];
  if (!rows[idx] || isPrevRow(rows[idx])) return;
  rows[idx] = { ...rows[idx], ordinato: !rows[idx].ordinato };
  try { await TCFactory.updateOrder(orderId, { orderModule: { ...order.orderModule, rows } }); }
  catch (e) { console.error('[ordinato]', e); showToast('Spunta non salvata — riprova', 'error'); }
  odAggiornaModulo(orderId);
});
const toggleModArrivo = (orderId, idx, btn) => inCodaModulo(orderId, () => _toggleModArrivo(orderId, idx, btn));
async function _toggleModArrivo(orderId, idx, btn) {
  const order = TCFactory.getOrderById(orderId);
  const rows = [...(order?.orderModule?.rows || [])];
  if (!rows[idx] || isPrevRow(rows[idx])) return;
  const r = { ...rows[idx] };
  if (r.arrivo) delete r.arrivo;
  else r.arrivo = { at: new Date().toISOString(), da: TCAuth.getNickname() };
  rows[idx] = r;
  try {
    await TCFactory.updateOrder(orderId, { orderModule: { ...order.orderModule, rows } });
    await syncMerceArrivo(orderId, true);
  } catch (e) { console.error('[arrivo]', e); showToast('Arrivo non salvato — riprova', 'error'); return; }
  if (btn) {
    btn.classList.toggle('is-on', !!r.arrivo);
    btn.title = r.arrivo ? arrivoTesto(r.arrivo) + ' — clic per toglierlo' : 'Segna arrivato';
    const d = btn.parentElement?.querySelector('.mod-arr-data');
    if (d) d.textContent = arrivoBreve(r.arrivo);
  }
  const { tot, arrivate } = merceArrivo(TCFactory.getOrderById(orderId));
  showToast(r.arrivo ? (arrivate === tot ? 'Merce arrivata tutta: C ✓' : `Arrivato · ${arrivate} di ${tot} righe`) : 'Arrivo tolto');
  renderApp();
  odAggiornaModulo(orderId);
}
// Intestazione ARR.: segna arrivate in un colpo tutte le righe da ordinare (C fatta); se sono già tutte arrivate
// le toglie tutte (C da fare). Poi si depennano una per una e la Merce passa a PARZIALE. Si salva sull'ordine.
const arrivoTutte = (orderId) => inCodaModulo(orderId, () => _arrivoTutte(orderId));
async function _arrivoTutte(orderId) {
  const order = TCFactory.getOrderById(orderId);
  const rows = order?.orderModule?.rows || [];
  if (!orderRows(rows).length) return;
  const tutte = orderRows(rows).every(r => r.arrivo);
  const arrivo = { at: new Date().toISOString(), da: TCAuth.getNickname() };
  const nuove = rows.map(r => {
    if (isPrevRow(r)) return r;
    if (tutte) { const { arrivo: _, ...resto } = r; return resto; }
    return r.arrivo ? r : { ...r, arrivo };
  });
  try {
    await TCFactory.updateOrder(orderId, { orderModule: { ...order.orderModule, rows: nuove } });
    await syncMerceArrivo(orderId, true);
  } catch (e) { console.error('[arrivo]', e); showToast('Arrivo non salvato — riprova', 'error'); return; }
  showToast(tutte ? 'Arrivi tolti da tutte le righe' : 'Merce arrivata tutta: C ✓');
  renderApp();
  odAggiornaModulo(orderId);
  if (typeof SchedaOrdine !== 'undefined' && SchedaOrdine.id === orderId) SchedaOrdine.render();
}
function modArrivoTesta(orderId, rows) {
  const righe = orderRows(rows);
  if (!righe.length) return 'Arr.';
  const tutte = righe.every(r => r.arrivo);
  return `<button type="button" class="mod-arr mod-arr-tutte ${tutte ? 'is-on' : ''}" aria-label="Segna o togli l\'arrivo di tutte le righe"
      title="${tutte ? 'Arrivate tutte — clic per toglierle tutte' : 'Segna arrivate tutte le righe'}"
      onclick="event.stopPropagation();arrivoTutte('${orderId}')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></button><span class="mod-arr-data">TUTTE</span>`;
}
function modArrivoCella(orderId, idx, r) {
  if (isPrevRow(r)) return '<td class="om-arr"></td>';
  const on = !!r.arrivo;
  return `<td class="om-arr"><button type="button" class="mod-arr ${on ? 'is-on' : ''}" aria-label="Merce arrivata"
      title="${escapeHtml(on ? arrivoTesto(r.arrivo) + ' — clic per toglierlo' : 'Segna arrivato')}"
      onclick="event.stopPropagation();toggleModArrivo('${orderId}',${idx},this)">${Icons.package(14)}</button><span class="mod-arr-data">${arrivoBreve(r.arrivo)}</span></td>`;
}
const rowsTotal = (rows) => (rows || []).reduce((s, r) => s + (parseFloat(r.qnt)||0)*(parseFloat(r.prezzo)||0), 0);
const orderPrevCount = (o) => prevGroupsOf(o?.orderModule?.rows).length;

// Moduli in ordine con la loro etichetta: i preventivi numerati a parte ("Preventivo 1, 2…"),
// gli altri "Modulo d'ordine" il primo e "Integrazione 1, 2…" i successivi.
// count: moduli aperti nel form (anche vuoti); prev: gruppi che sono preventivi.
function moduleGroups(rows, count = 0, prev = prevGroupsOf(rows)) {
  rows = rows || [];
  const max = Math.max(count - 1, rows.reduce((m, r) => Math.max(m, modGroup(r)), 0));
  const nPrev = prev.filter(g => g <= max).length;
  const out = [];
  let kMod = 0, kPrev = 0;
  for (let g = 0; g <= max; g++) {
    const rs = rows.filter(r => modGroup(r) === g);
    if (!rs.length && g >= count) continue;
    const isPrev = prev.includes(g);
    let label;
    if (isPrev) { kPrev++; label = nPrev > 1 ? `Preventivo ${kPrev}` : 'Preventivo'; }
    else { label = kMod ? `Integrazione ${kMod}` : "Modulo d'ordine"; kMod++; }
    out.push({ g, label, rows: rs, prev: isPrev });
  }
  return out;
}
// Avviso sugli ordini con preventivi: "solo preventivo" se non c'è ancora niente da ordinare
function prevBadgeText(o) {
  const n = orderPrevCount(o);
  if (!n) return '';
  const testo = n === 1 ? 'Preventivo da approvare' : `${n} preventivi da approvare`;
  return orderRows(o.orderModule?.rows).length ? testo : `${testo} · non ordinare`;
}

// Approva un preventivo dall'anteprima del modulo: le sue righe diventano da ordinare e da lavorare
async function approvePreventivo(orderId, g) {
  const order = TCFactory.getOrderById(orderId);
  const rows = order?.orderModule?.rows || [];
  const m = moduleGroups(rows).find(x => x.g === g && x.prev);
  if (!m) return;
  const altri = orderPrevCount(order) - 1;
  if (!(await uiConfirm(`Approvare ${m.label.toLowerCase()} (€ ${rowsTotal(m.rows).toFixed(2)})? Le sue righe diventano da ordinare e da lavorare.`
    + (altri ? ` ${altri === 1 ? "L'altro preventivo resta" : `Gli altri ${altri} preventivi restano`} da approvare: eliminali dal modulo se non servono.` : ''),
    { ok: 'Approva' }))) return;
  const oldTot = rowsTotal(orderRows(rows));
  const today = localISODate(new Date());
  const nuove = rows.map(r => {
    if (modGroup(r) !== g || !isPrevRow(r)) return r;
    const u = { ...r, approvato: today };
    delete u.preventivo;
    return u;
  });
  const mod = { ...order.orderModule, rows: nuove };
  const changes = { orderModule: mod };
  // Le lavorazioni delle righe approvate valgono per l'ordine (se non è neutro)
  if (!TCFactory.isNeutro(order)) {
    if (m.rows.some(r => r.interna)) mod.interna = true;
    if (m.rows.some(r => r.esterna || r.lavEsterna)) changes.lavorazioneEsterna = true;
  }
  // Importo: se era quello calcolato dal modulo (o vuoto) si aggiorna col nuovo totale
  const imp = parseFloat(order.importo) || 0;
  if (!imp || Math.abs(imp - oldTot) < 0.005) changes.importo = rowsTotal(orderRows(nuove));
  try {
    await TCFactory.updateOrder(orderId, changes);
    TCFactory._log(`✓ ${m.label} approvato`, orderId, order.nome, { preventivo: g });
    showToast(`${m.label} approvato ✓`);
    previewOrderModule(orderId);
    if (AppState.selectedOrder?.id === orderId) { AppState.selectedOrder = TCFactory.getOrderById(orderId); renderOrderDetail(); }
    renderApp();
  } catch (e) {
    console.error('[preventivo]', e);
    showToast('Errore — riprova', 'error');
  }
}

const modGroupLabel = (g) => moduleGroups(AppState.formModuleRows, AppState.formModuleCount, AppState.formPrevGroups)
  .find(m => m.g === g)?.label || (g ? `Integrazione ${g}` : "Modulo d'ordine");

// ── Modulo d'ordine: anteprima, PDF e stampa ──
// Dati presi SOLO dall'ordine salvato, oppure SOLO dal form se si scarica mentre lo si compila: mai
// mescolati (prima un ordine senza note prendeva quelle rimaste nel form di un altro ordine).
// La data è quella dell'ordine, non quella del giorno in cui si stampa.
function orderModuleData(orderId) {
  const order = orderId ? TCFactory.getOrderById(orderId) : null;
  if (orderId && !order) return null;
  const val = (id) => (document.getElementById(id)?.value || '').trim();
  const rows = order ? (order.orderModule?.rows || []) : (AppState.formModuleRows || []).map(r => {
    // Dal form: le righe dei moduli segnati come preventivo
    const u = { ...r };
    if ((AppState.formPrevGroups || []).includes(modGroup(u))) u.preventivo = true; else delete u.preventivo;
    return u;
  });
  const tags   = (order ? order.tags : AppState.formTags) || [];
  const creato = order?.created_at || AppState.formEditOrder?.created_at;
  const daOrd  = orderRows(rows);
  const colore = tags[0] ? TCFactory.getTagColor(tags[0]) : '#22262C';
  return {
    order, rows, tags,
    // Ordine del QR: anche dal form di modifica (lì order è null); un ordine nuovo non ancora salvato non ce l'ha
    qrId: order?.id || AppState.formEditOrder?.id || null,
    tipologia: tags[0] || 'Ordine',
    colore, inchiostro: omInkOn(colore),
    cliente:   order ? order.nome : val('of-nome'),
    desc:      order ? orderDesc(order) : val('of-descrizione'),
    data:      (order ? order.dataOrdine : val('of-data')) || (creato ? localISODate(new Date(creato)) : ''),
    deadline:  (order ? order.deadline : val('of-deadline')) || '',
    notes:     ((order ? order.notes : val('of-notes')) || '').trim(),
    isUrgent:  order ? isUrgentOrder(order) : !!document.getElementById('of-urgent')?.checked,
    acconto:   parseFloat(order ? order.orderModule?.acconto : AppState.formModuleAcconto) || 0,
    total:     rowsTotal(daOrd),
    pezzi:     daOrd.reduce((s, r) => s + (parseFloat(r.qnt) || 0), 0),
  };
}
// Testo leggibile sul colore della tipologia (scuro sui colori chiari, bianco sugli altri)
function omInkOn(hex) {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(h)) return '#FFFFFF';
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.substr(i, 2), 16));
  return (0.299 * r + 0.587 * g + 0.114 * b) > 170 ? '#22262C' : '#FFFFFF';
}
const omDate = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
const omEuro = (n) => '€ ' + (parseFloat(n) || 0).toFixed(2);
// I prezzi del gestionale sono sempre IVA esclusa: l'IVA si aggiunge in fattura (e nel riepilogo per il cliente)
const OM_IVA = 22;
const omIva = (netto) => Math.round((parseFloat(netto) || 0) * OM_IVA + 1e-6) / 100;
// Quante volte il ricavo copre il costo dell'ordine: «× 2,50»
const moltiplicatore = (ricavo, costo) => Number(costo) > 0
  ? `× ${(Number(ricavo) / Number(costo)).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '';
const omPezzi = (n) => `${Number.isInteger(n) ? n : n.toFixed(2)} pz`;
// Scadenza: rossa se passata, arancio se entro 7 giorni
function omDeadlineClass(dl) {
  if (!dl) return '';
  const diff = Math.ceil((new Date(dl + 'T00:00:00') - new Date(localISODate(new Date()) + 'T00:00:00')) / 86400000);
  return diff < 0 ? 'is-late' : diff <= 7 ? 'is-soon' : '';
}

// Tabella del modulo con totali e note: anteprima del modulo e pagina dell'ordine aperta col QR
// (lì senza "Approva": il modulo è in lettura, si possono solo evidenziare le righe e scrivere le note)
// ordina: la colonna ORD. si spunta; totali: false = solo la tabella (nella scheda dell'ordine il resto c'è già)
function omCorpoHtml(D, { approva = true, ordina = false, totali = true } = {}) {
  const { order, rows } = D;
  const checks = modPreviewChecks(order.id);
  const renderModRow = (r) => {
    const t   = (parseFloat(r.qnt)||0)*(parseFloat(r.prezzo)||0);
    const idx = rows.indexOf(r);
    const c   = checks[idx] || {};
    return `<tr class="mod-preview-row ${c.s ? 'is-checked' : ''} ${isPrevRow(r) ? 'is-prev' : ''}" onclick="toggleModPreviewRow('${order.id}',${idx},this)">
      ${modArrivoCella(order.id, idx, r)}
      <td class="om-tools"><button type="button" class="mod-preview-check" aria-label="Evidenzia riga in giallo" title="Evidenzia in giallo" onclick="event.stopPropagation();toggleModPreviewRow('${order.id}',${idx},this.closest('tr'))"></button><button type="button" class="mod-preview-notebtn ${c.n ? 'has-note' : ''}" aria-label="Nota sulla riga" title="Nota sulla riga" onclick="event.stopPropagation();toggleModPreviewNote('${order.id}',${idx},this.closest('tr'))">${Icons.edit(12)}</button></td>
      <td class="om-strong">${escapeHtml(r.catalogo||'')}</td>
      <td>${escapeHtml(r.codice||'')}</td>
      <td>${escapeHtml(r.descrizione||'')}</td>
      <td>${escapeHtml(r.colore||'')}</td>
      <td class="om-c">${escapeHtml(String(r.qnt||''))}</td>
      <td class="om-c">${escapeHtml(r.tg||'')}</td>
      <td class="om-r">${r.prezzo ? omEuro(r.prezzo) : ''}</td>
      <td class="om-r om-strong">${t>0 ? omEuro(t) : ''}</td>
      <td class="om-c om-ok">${isPrevRow(r) ? '<span class="mod-prev-no" title="Preventivo: non ordinare">—</span>' : ordina ? `<input type="checkbox" class="om-ord" aria-label="Ordinato" title="Ordinato al fornitore" ${r.ordinato ? 'checked' : ''} onclick="event.stopPropagation()" onchange="toggleModOrdinato('${order.id}',${idx})">` : r.ordinato ? '✓' : ''}</td>
      <td class="om-strong">${escapeHtml(modRowLav(r))}</td>
    </tr>${c.n ? modPreviewNoteRow(order.id, idx, c.n) : ''}`;
  };
  const integHeaderRow = (label) => `<tr><td colspan="12" class="om-integ">${escapeHtml(label)}</td></tr>`;
  // Preventivo: intestazione ambra con il totale e il pulsante per approvarlo
  const prevHeaderRow = (m) => `<tr><td colspan="12" class="mod-prev-head">
      <div><strong>${escapeHtml(m.label)}</strong> · da approvare — non ordinare · Totale ${omEuro(rowsTotal(m.rows))}</div>
      ${approva ? `<button type="button" class="btn btn-sm mod-prev-approve" onclick="event.stopPropagation();approvePreventivo('${order.id}',${m.g})">✓ Approva</button>` : ''}
    </td></tr>`;
  const groups = moduleGroups(rows);
  const rowsHtml = rows.length
    ? groups.map((m, k) => (m.prev ? prevHeaderRow(m) : k ? integHeaderRow(m.label) : '') + m.rows.map(renderModRow).join('')).join('')
    : `<tr><td colspan="12" class="om-empty">Nessuna riga</td></tr>`;

  const th = (txt, cls = '') => `<th class="${cls}">${txt}</th>`;
  return `
        <div class="om-scroll">
          <table class="om-table">
            <thead><tr>${th(modArrivoTesta(order.id, rows), 'om-arr')}${th('', 'om-tools')}${th('Fornitore')}${th('Codice')}${th('Descrizione')}${th('Colore')}${th('QNT', 'om-c')}${th('TG', 'om-c')}${th('Prezzo', 'om-r')}${th('Totale', 'om-r')}${th('Ord.', 'om-c')}${th('Lavorazione')}</tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>${!totali ? '' : `
        <div class="om-tot">
          <div><span>Totale prodotti</span><strong>${omPezzi(D.pezzi)}</strong></div>
          <div><span>Totale ordine</span><strong>${omEuro(D.total)}</strong></div>
          <div><span>Acconto</span><strong>${omEuro(D.acconto)}</strong></div>
          <div class="om-saldo"><span>Saldo</span><strong>${omEuro(D.total - D.acconto)}</strong></div>
        </div>
        ${D.notes ? `<div class="om-note"><div class="om-label">Note</div><div class="om-note-text">${escapeHtml(D.notes)}</div></div>` : ''}`}`;
}

function previewOrderModule(orderId) {
  const D = orderModuleData(orderId);
  if (!D) return;
  const { order } = D;
  const modal = document.getElementById('file-preview-modal');

  migrateModPreviewChecks(order.id);
  const nPrev = moduleGroups(D.rows).filter(m => m.prev).length;
  modal.innerHTML = `
    <div class="modal modal-fullscreen om" style="--om-c:${D.colore};--om-fg:${D.inchiostro};">
      <div class="modal-header om-head">
        <div class="om-intest">
          <div class="om-tipo">${escapeHtml(D.tipologia)}${D.isUrgent ? ' <span class="om-urg">Urgente</span>' : ''}${nPrev ? ` <span class="prev-badge lg">${prevBadgeText(order)}</span>` : ''}</div>
          <div class="om-cliente"><strong>${escapeHtml(D.cliente)}</strong>${D.desc ? ` <span>— ${escapeHtml(D.desc)}</span>` : ''}</div>
          <div class="om-date">
            <span>Data ordine <strong>${omDate(D.data)}</strong></span>
            <span>Scadenza <strong class="${omDeadlineClass(D.deadline)}">${omDate(D.deadline)}</strong></span>
          </div>
        </div>
        ${(() => { const lp = modLavParti(order); return lp.length ? `<div class="om-lav"><div class="om-lav-label">Lavorazioni</div>${lp.map(t => `<div class="om-lav-item">${escapeHtml(t)}</div>`).join('')}</div>` : ''; })()}
        ${(() => { const q = omQr(schedaOrdineUrl(order.id)); return q ? `<a class="om-qr" href="${schedaOrdineUrl(order.id)}" target="_blank" rel="noopener" title="QR dell'ordine: scansionato apre fasi, modulo e bozze">${q.svg()}<span>${escapeHtml(order.id)}</span></a>` : ''; })()}
        <div class="om-actions">
          <span class="mod-docs" role="group" aria-label="Documenti">
            <button class="btn btn-sm mod-doc mod-doc-ordine" onclick="downloadOrderModule('${order.id}','anteprima')">${Icons.printer(14)} Ordine</button>
            <button class="btn btn-sm mod-doc mod-doc-riep" title="Per il cliente: senza fornitori, codici, QR e lavorazioni" onclick="downloadRiepilogoCliente('${order.id}','anteprima')">${Icons.printer(14)} Riepilogo</button>
            <button class="btn btn-sm mod-doc mod-doc-ddt" title="Documento di trasporto" onclick="Ddt.apri('${order.id}')">🚚 DDT</button>
          </span>
          <button class="btn-icon" onclick="closeModal('file-preview-modal')" aria-label="Chiudi">${Icons.x()}</button>
        </div>
      </div>
      <div class="modal-body om-body">${omCorpoHtml(D)}
      </div>
    </div>
  `;
  modal.classList.add('active');
  modal.onclick = e => { if (e.target === modal) closeModal('file-preview-modal'); };
}

// Righe evidenziate con la spunta nella preview del modulo: salvate nell'ordine su Supabase, dentro
// la riga stessa (rows[i].spunta = { s: 1|2, n: nota }), così si vedono da ogni dispositivo e restano
// attaccate all'articolo anche se le righe si spostano. La spunta accende/spegne il giallo; il
// tastino a fianco apre la nota sotto la riga (la riga resta del suo colore). Il vecchio s: 2 (rosso) vale giallo.
const MOD_CHECKS_KEY = 'tc-mod-checks-';   // versione vecchia: solo su questo dispositivo, per indice
function modPreviewChecks(orderId) {
  const rows = TCFactory.getOrderById(orderId)?.orderModule?.rows || [];
  return Object.fromEntries(rows.map((r, i) => [i, r.spunta || {}]));
}
// Spunte rimaste nel localStorage dalla versione precedente: portate una volta sola nell'ordine
function migrateModPreviewChecks(orderId) {
  let v;
  try { v = JSON.parse(localStorage.getItem(MOD_CHECKS_KEY + orderId) || 'null'); } catch { v = null; }
  if (!v) return;
  const old = Array.isArray(v) ? Object.fromEntries(v.map(i => [i, { s: 1 }])) : (typeof v === 'object' ? v : {});
  const order = TCFactory.getOrderById(orderId);
  const rows = order?.orderModule?.rows || [];
  let changed = false;
  const nuove = rows.map((r, i) => {
    const c = old[i];
    if (!c || r.spunta || !(c.s || c.n)) return r;
    changed = true;
    return { ...r, spunta: { s: c.s || 0, ...(c.n ? { n: c.n } : {}) } };
  });
  const done = () => { try { localStorage.removeItem(MOD_CHECKS_KEY + orderId); } catch {} };
  if (!changed) return done();
  order.orderModule = { ...order.orderModule, rows: nuove };
  TCFactory.updateOrder(orderId, { orderModule: order.orderModule }).then(done).catch(e => console.error('[spunte]', e));
}
// Aggiorna subito la cache locale e salva su Supabase (la nota con un piccolo ritardo mentre si scrive)
const _modCheckTimers = {};
function saveModPreviewCheck(orderId, idx, c, delay = 0) {
  const order = TCFactory.getOrderById(orderId);
  const rows = [...(order?.orderModule?.rows || [])];
  if (!rows[idx]) return;
  const r = { ...rows[idx] };
  if (c.s || c.n) r.spunta = { s: c.s || 0, ...(c.n ? { n: c.n } : {}) }; else delete r.spunta;
  rows[idx] = r;
  order.orderModule = { ...order.orderModule, rows };
  clearTimeout(_modCheckTimers[orderId]);
  _modCheckTimers[orderId] = setTimeout(() => {
    const cur = TCFactory.getOrderById(orderId);
    TCFactory.updateOrder(orderId, { orderModule: cur.orderModule })
      .catch(e => { console.error('[spunte]', e); showToast('Spunta non salvata — riprova', 'error'); });
  }, delay);
}
function modPreviewNoteRow(orderId, idx, nota) {
  return `<tr class="mod-preview-note"><td></td><td></td><td colspan="10" style="padding:0 10px 9px;">
    <input class="form-input" placeholder="Nota sulla riga…" aria-label="Nota sulla riga" value="${escapeHtml(nota || '')}"
      oninput="setModPreviewNote('${orderId}',${idx},this.value)"></td></tr>`;
}
function toggleModPreviewRow(orderId, idx, tr) {
  const c = { ...(modPreviewChecks(orderId)[idx] || {}) };
  c.s = c.s ? 0 : 1;
  saveModPreviewCheck(orderId, idx, c);
  tr.classList.toggle('is-checked', !!c.s);
}
// Tastino nota: apre il campo sotto la riga, riclicco lo chiude (la nota scritta resta salvata)
function toggleModPreviewNote(orderId, idx, tr) {
  const next = tr.nextElementSibling;
  if (next?.classList.contains('mod-preview-note')) { next.remove(); return; }
  const c = modPreviewChecks(orderId)[idx] || {};
  tr.insertAdjacentHTML('afterend', modPreviewNoteRow(orderId, idx, c.n));
  tr.nextElementSibling.querySelector('input')?.focus();
}
function setModPreviewNote(orderId, idx, value) {
  const c = { ...(modPreviewChecks(orderId)[idx] || {}), n: value };
  saveModPreviewCheck(orderId, idx, c, 700);
  const btn = document.activeElement?.closest('tr')?.previousElementSibling?.querySelector('.mod-preview-notebtn');
  btn?.classList.toggle('has-note', !!value.trim());
}

// Lavorazioni dell'ordine, una voce per tipo (es. ["INTERNA — UV, LASER", "ESTERNA — RICAMO"]):
// in alto a destra nel modulo, ben visibili. Senza ordine (form aperto) usa le scelte del form.
function modLavParti(order) {
  if (order ? TCFactory.isNeutro(order) : AppState.formLavNeutro) return ['NEUTRO'];
  const o = order || {
    lavorazioneEsterna: !!AppState.formLavEsterna,
    orderModule: { rows: (AppState.formModuleRows || []).filter(r => !AppState.formPrevGroups.includes(modGroup(r))), interna: !!AppState.formLavInterna,
      lavInterne: AppState.formLavTipi?.interne || [], lavEsterne: AppState.formLavTipi?.esterne || [] },
  };
  const tipi = orderLavTipi(o);
  const parte = (kind, label, attiva) => {
    const nomi = tipi.filter(t => t.kind === kind).map(t => t.nome.toLocaleUpperCase('it-IT'));
    return nomi.length ? `${label} — ${nomi.join(', ')}` : attiva ? label : '';
  };
  return [parte('interne', 'INTERNA', isLavInterna(o)), parte('esterne', 'ESTERNA', !!o.lavorazioneEsterna)].filter(Boolean);
}

function downloadOrderModule(orderId, stampa = false) {
  const D = orderModuleData(orderId);
  if (!D) return;
  D.lavParti = modLavParti(D.order);
  // Usa jsPDF se disponibile, altrimenti la stampa del browser
  if (window.jspdf?.jsPDF) _generatePDF(D, stampa); else _generatePrintPreview(D);
}

// Stampa: stesso PDF, mandato alla finestra di stampa senza salvarlo
function printOrderModule(orderId) { downloadOrderModule(orderId, true); }

function omStampaPdf(doc) {
  const url = URL.createObjectURL(doc.output('blob'));
  document.getElementById('om-stampa-frame')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'om-stampa-frame';
  frame.className = 'fm-stampa-frame';
  frame.title = 'Modulo da stampare';
  frame.src = url;
  frame.onload = () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print(); }
    catch { window.open(url, '_blank', 'noopener'); }   // browser che non stampano dal riquadro: si apre in una scheda
  };
  document.body.appendChild(frame);
}

// Anteprima di un PDF (Ordine, Riepilogo) con Scarica e Stampa in alto
const DocAnteprima = {
  _doc: null, _nome: '', _url: '',
  mostra(doc, nome, titolo, tono = '') {
    this.chiudi();
    this._doc = doc; this._nome = nome;
    this._url = URL.createObjectURL(doc.output('blob'));
    document.body.insertAdjacentHTML('beforeend', `
      <div class="modal-overlay active doc-anteprima-overlay" id="doc-anteprima" onclick="if(event.target===this)DocAnteprima.chiudi()">
        <div class="modal doc-anteprima doc-tono-${tono}" role="dialog" aria-labelledby="doc-anteprima-titolo">
          <div class="modal-header">
            <h2 id="doc-anteprima-titolo">${escapeHtml(titolo)}</h2>
            <div class="of-header-actions">
              <button class="btn btn-secondary" onclick="DocAnteprima.scarica()">${Icons.download(15)} Scarica</button>
              <button class="btn btn-primary" onclick="DocAnteprima.stampa()">${Icons.printer(15)} Stampa</button>
              <button class="btn-icon" onclick="DocAnteprima.chiudi()" aria-label="Chiudi">${Icons.x()}</button>
            </div>
          </div>
          <iframe class="doc-anteprima-pdf" src="${this._url}#toolbar=0&navpanes=0" title="${escapeHtml(titolo)}"></iframe>
        </div>
      </div>`);
  },
  scarica() { this._doc?.save(this._nome); },
  stampa() { if (this._doc) omStampaPdf(this._doc); },
  chiudi() {
    document.getElementById('doc-anteprima')?.remove();
    if (this._url) URL.revokeObjectURL(this._url);
    this._url = '';
  },
};

const omRgb = (hex) => { const h = String(hex || '').replace('#', ''); return /^[0-9a-f]{6}$/i.test(h) ? [0, 2, 4].map(i => parseInt(h.substr(i, 2), 16)) : [34, 38, 44]; };

// Indirizzo della pagina dell'ordine nel QR: sempre il gestionale pubblicato, anche se il PDF si fa in locale
const SCHEDA_ORDINE_URL = 'https://cs.pngs.it/dashboard.html?ordine=';
function schedaOrdineUrl(id) { return SCHEDA_ORDINE_URL + encodeURIComponent(id); }
// Matrice del QR (libreria qrcode-generator); null se la libreria non si è caricata
function omQr(text) {
  if (typeof qrcode !== 'function') return null;
  try {
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    return { n: q.getModuleCount(), dark: (r, c) => q.isDark(r, c), svg: () => q.createSvgTag({ cellSize: 3, margin: 0, scalable: true }) };
  } catch { return null; }
}

function _generatePDF(D, stampa = false) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pw = doc.internal.pageSize.width, ph = doc.internal.pageSize.height;
  const M = 12;
  const C = omRgb(D.colore), FG = omRgb(D.inchiostro);
  const INK = [34, 38, 44], MUTED = [111, 118, 134], RED = [214, 40, 40];

  // Tipologia, nel suo colore
  // Niente va mai a capo: se un testo non ci sta, il carattere si rimpicciolisce finché entra in una riga
  const fitSize = (txt, maxW, size, min = 5) => {
    for (; size > min; size -= 0.25) { doc.setFontSize(size); if (doc.getTextWidth(txt) <= maxW) return size; }
    doc.setFontSize(min); return min;
  };
  // QR dell'ordine nell'angolo in alto a destra: scansionato apre la pagina dell'ordine (fasi, modulo, bozze)
  const qr = D.qrId ? omQr(schedaOrdineUrl(D.qrId)) : null;
  const QR_S = 22, qrOff = qr ? QR_S + 4 : 0;
  if (qr) {
    const cell = QR_S / qr.n, x0 = pw - M - QR_S, y0 = 8;
    doc.setFillColor(...INK);
    for (let r = 0; r < qr.n; r++) {
      for (let c = 0; c < qr.n; c++) {
        if (!qr.dark(r, c)) continue;
        let e = c; while (e + 1 < qr.n && qr.dark(r, e + 1)) e++;   // una striscia per riga: PDF leggero
        doc.rect(x0 + c * cell, y0 + r * cell, (e - c + 1) * cell + 0.01, cell + 0.01, 'F');
        c = e;
      }
    }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(6); doc.setTextColor(...MUTED);
    doc.text(String(D.qrId), x0 + QR_S / 2, y0 + QR_S + 3, { align: 'center' });
  }
  // Lavorazioni: riquadro pieno nel colore della tipologia, in alto a destra (a fianco del QR), ben visibili
  const lavParti = D.lavParti || [];
  const R = pw - M - qrOff;   // bordo destro di lavorazioni e URGENTE
  let lavW = 0, lavBottom = 0;
  if (lavParti.length) {
    const maxW = (pw - 2 * M - qrOff) * 0.45, padX = 4, lh = 6.2, top = 9;
    doc.setFont('helvetica', 'bold');
    let fsL = 12;
    for (; fsL > 7; fsL -= 0.25) { doc.setFontSize(fsL); if (Math.max(...lavParti.map(t => doc.getTextWidth(t))) <= maxW - 2 * padX) break; }
    lavW = Math.max(34, Math.min(maxW, Math.max(...lavParti.map(t => doc.getTextWidth(t))) + 2 * padX));
    const bh = 7 + lh * lavParti.length;
    doc.setFillColor(...C); doc.roundedRect(R - lavW, top, lavW, bh, 2.5, 2.5, 'F');
    doc.setTextColor(...FG); doc.setFontSize(6.5); doc.text('LAVORAZIONI', R - lavW + padX, top + 4.6);
    lavParti.forEach((t, i) => { fitSize(t, lavW - 2 * padX, fsL); doc.text(t, R - lavW + padX, top + 4.6 + lh * (i + 1)); });
    lavBottom = top + bh;
  }
  const leftW = pw - 2 * M - qrOff - (lavW ? lavW + 6 : 0);
  doc.setFont('helvetica', 'bold'); doc.setTextColor(...C);
  fitSize(D.tipologia.toUpperCase(), leftW - (D.isUrgent && !lavW ? 25 : 0), 12);
  doc.text(D.tipologia.toUpperCase(), M, 15);
  if (D.isUrgent) {
    doc.setFontSize(10); doc.setTextColor(...RED);
    doc.text('URGENTE', R, lavW ? lavBottom + 5 : 15, { align: 'right' });
  }

  // Cliente — descrizione
  let y = 25;   // nome dell'ordine grande, tipologia piccola sopra (richiesta Riccardo 2026-11-23)
  doc.setFont('helvetica', 'bold'); doc.setTextColor(...INK);
  const cliTxt = D.cliente + (D.desc ? ` — ${D.desc}` : '');
  fitSize(cliTxt, leftW, 22);
  doc.text(cliTxt, M, y); y += 7;

  // Data ordine — scadenza
  doc.setFontSize(9.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
  doc.text('Data ordine', M, y);
  doc.setFont('helvetica', 'bold'); doc.setTextColor(...INK); doc.text(omDate(D.data), M + 20, y);
  doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED); doc.text('Scadenza', M + 52, y);
  doc.setFont('helvetica', 'bold'); doc.setTextColor(...INK); doc.text(omDate(D.deadline), M + 68, y);
  y += 5;
  y = Math.max(y, lavBottom + (D.isUrgent && lavW ? 8 : 3), qr ? 8 + QR_S + 6 : 0);

  // Righe: barra di intestazione nel colore della tipologia
  // Prima colonna: merce arrivata (SI + giorno), come nel gestionale
  const head = [['Arr.','Fornitore','Codice','Descrizione','Colore','QNT','TG','Prezzo','Totale','Ord.','Lavorazione']];
  const rowToArr = r => {
    const t = (parseFloat(r.qnt)||0)*(parseFloat(r.prezzo)||0);
    return [!isPrevRow(r) && r.arrivo ? `SI ${arrivoBreve(r.arrivo)}` : '', r.catalogo||'', r.codice||'', r.descrizione||'', r.colore||'', r.qnt||'', r.tg||'',
      r.prezzo ? omEuro(r.prezzo) : '', t > 0 ? omEuro(t) : '', isPrevRow(r) ? 'NO' : r.ordinato ? 'SI' : '', modRowLav(r)];
  };
  // Colonne larghe quanto il loro testo più lungo (stesse larghezze per modulo, integrazioni e
  // preventivi, così restano allineati). Se la tabella non entra nel foglio si rimpicciolisce il
  // carattere: le celle non vanno MAI a capo.
  const groups = moduleGroups(D.rows);
  const bodyAll = D.rows.map(rowToArr);
  const boldCol = [1, 8], PAD = 1.6, avail = pw - 2 * M;
  const misura = (fs) => head[0].map((h, c) => {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(Math.max(fs - 1, 5));
    let w = doc.getTextWidth(h);
    doc.setFontSize(fs);
    bodyAll.forEach(r => { doc.setFont('helvetica', boldCol.includes(c) ? 'bold' : 'normal'); w = Math.max(w, doc.getTextWidth(String(r[c] ?? ''))); });
    return w + 2 * PAD + 0.6;
  });
  let fs = 8.5, widths = misura(fs);
  while (fs > 5 && widths.reduce((a, b) => a + b, 0) > avail) { fs -= 0.25; widths = misura(fs); }
  // Spazio avanzato a Descrizione e Lavorazione
  const extra = avail - widths.reduce((a, b) => a + b, 0);
  if (extra > 0) { widths[3] += extra * 0.6; widths[10] += extra * 0.4; }
  const halign = { 0: 'center', 5: 'center', 6: 'center', 7: 'right', 8: 'right', 9: 'center' };
  const base = {
    margin: { left: M, right: M }, tableWidth: avail,
    styles: { font: 'helvetica', fontSize: fs, cellPadding: { top: 2, bottom: 2, left: PAD, right: PAD }, overflow: 'ellipsize',
      textColor: INK, lineColor: [226, 229, 238], lineWidth: { bottom: 0.2 } },
    headStyles: { fillColor: C, textColor: FG, fontStyle: 'bold', fontSize: Math.max(fs - 1, 5), lineWidth: 0 },
    alternateRowStyles: { fillColor: [244, 246, 252] },
    columnStyles: Object.fromEntries(widths.map((w, c) => [c, { cellWidth: w, ...(halign[c] ? { halign: halign[c] } : {}), ...(boldCol.includes(c) ? { fontStyle: 'bold' } : {}) }])),
  };
  let fy = y + 1;
  const ensure = (h) => { if (fy + h > ph - 12) { doc.addPage(); fy = 15; } };
  if (!groups.length) {
    doc.autoTable({ ...base, startY: fy, head, body: [['','','','','','','','','','','']] });
    fy = doc.lastAutoTable.finalY + 6;
  }
  groups.forEach((m, k) => {
    if (m.prev || k) {
      ensure(18);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...(m.prev ? [180, 83, 9] : C));
      const sez = m.prev ? `${m.label.toUpperCase()} — DA APPROVARE, NON ORDINARE · TOTALE ${omEuro(rowsTotal(m.rows))} (FUORI DAL TOTALE ORDINE)` : m.label.toUpperCase();
      fitSize(sez, avail, 9);
      doc.text(sez, M, fy + 3);
      fy += 5;
    }
    doc.autoTable({
      ...base, startY: fy, head, body: m.rows.map(rowToArr),
      ...(m.prev ? { headStyles: { ...base.headStyles, fillColor: [180, 83, 9], textColor: 255 }, alternateRowStyles: { fillColor: [255, 247, 237] } } : {}),
    });
    fy = doc.lastAutoTable.finalY + 6;
  });

  // Riga finale: totale prodotti, totale ordine, acconto, saldo
  ensure(20);
  doc.autoTable({
    startY: fy, margin: { left: M, right: M }, theme: 'plain',
    head: [['TOTALE PRODOTTI', 'TOTALE ORDINE', 'ACCONTO', 'SALDO']],
    body: [[omPezzi(D.pezzi), omEuro(D.total), omEuro(D.acconto), omEuro(D.total - D.acconto)]],
    styles: { font: 'helvetica', halign: 'center', overflow: 'ellipsize', cellPadding: { top: 2.5, bottom: 2.5, left: 2, right: 2 } },
    headStyles: { fontSize: 7, fontStyle: 'bold', textColor: MUTED, fillColor: [244, 246, 252] },
    bodyStyles: { fontSize: 12, fontStyle: 'bold', textColor: INK, fillColor: [244, 246, 252] },
    didParseCell: (c) => { if (c.section === 'body' && c.column.index === 3) c.cell.styles.textColor = RED; },
  });
  fy = doc.lastAutoTable.finalY + 8;

  // Note
  if (D.notes) {
    doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.setTextColor(...MUTED);
    ensure(10); doc.text('NOTE', M, fy); fy += 4.5;
    doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK); doc.setFontSize(9.5);
    doc.splitTextToSize(D.notes, pw - 2 * M).forEach(line => { ensure(5); doc.text(line, M, fy); fy += 4.5; });
  }

  const nomeFile = `${D.cliente || 'ordine'}${D.desc ? '-' + D.desc : ''}`.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (stampa === 'anteprima') return DocAnteprima.mostra(doc, `ordine-${nomeFile}-${D.data || 'senza-data'}.pdf`, `Ordine — ${D.cliente || ''}`, 'ordine');
  if (stampa) return omStampaPdf(doc);
  doc.save(`ordine-${nomeFile}-${D.data || 'senza-data'}.pdf`);
}

// ── Riepilogo per il cliente ──
// Solo ciò che riguarda il cliente: descrizione, colore, taglia, quantità, prezzi e totali.
// Niente fornitore, codice, QR, lavorazioni, tipologia, arrivi, note interne né nomi delle nostre aziende.
function downloadRiepilogoCliente(orderId, stampa = false) {
  const D = orderModuleData(orderId);
  if (!D) return;
  if (!window.jspdf?.jsPDF) { showToast('PDF non disponibile: ricarica la pagina e riprova', 'error'); return; }
  _generateRiepilogoCliente(D, stampa);
}
function printRiepilogoCliente(orderId) { downloadRiepilogoCliente(orderId, true); }

function _generateRiepilogoCliente(D, stampa = false) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pw = doc.internal.pageSize.width, ph = doc.internal.pageSize.height;
  const M = 14, avail = pw - 2 * M;
  const INK = [34, 38, 44], MUTED = [111, 118, 134], LIGHT = [244, 246, 252], AMBER = [180, 83, 9];
  const fitSize = (txt, maxW, size, min = 6) => {
    for (; size > min; size -= 0.25) { doc.setFontSize(size); if (doc.getTextWidth(txt) <= maxW) return size; }
    doc.setFontSize(min); return min;
  };

  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...MUTED);
  doc.text('RIEPILOGO ORDINE', M, 16);
  doc.setTextColor(...INK);
  const cliTxt = D.cliente + (D.desc ? ` — ${D.desc}` : '');
  fitSize(cliTxt, avail, 20);
  doc.text(cliTxt, M, 25);
  doc.setFontSize(9.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
  doc.text('Data ordine', M, 32);
  doc.setFont('helvetica', 'bold'); doc.setTextColor(...INK); doc.text(omDate(D.data), M + 20, 32);

  const head = [['Descrizione', 'Colore', 'Taglia', 'Q.tà', 'Prezzo', 'Totale']];
  const rowToArr = r => {
    const t = (parseFloat(r.qnt) || 0) * (parseFloat(r.prezzo) || 0);
    return [r.descrizione || '', r.colore || '', r.tg || '', r.qnt || '', r.prezzo ? omEuro(r.prezzo) : '', t > 0 ? omEuro(t) : ''];
  };
  const base = {
    margin: { left: M, right: M }, tableWidth: avail,
    styles: { font: 'helvetica', fontSize: 9, cellPadding: { top: 2.2, bottom: 2.2, left: 2, right: 2 },
      textColor: INK, lineColor: [226, 229, 238], lineWidth: { bottom: 0.2 } },
    headStyles: { fillColor: INK, textColor: 255, fontStyle: 'bold', fontSize: 8, lineWidth: 0 },
    alternateRowStyles: { fillColor: LIGHT },
    columnStyles: { 0: { cellWidth: 'auto' }, 1: { cellWidth: 32 }, 2: { cellWidth: 18, halign: 'center' },
      3: { cellWidth: 14, halign: 'center' }, 4: { cellWidth: 22, halign: 'right' }, 5: { cellWidth: 24, halign: 'right', fontStyle: 'bold' } },
    didParseCell: (c) => { if (c.section === 'head') c.cell.styles.halign = [, , 'center', 'center', 'right', 'right'][c.column.index] || 'left'; },
  };
  let fy = 38;
  const ensure = (h) => { if (fy + h > ph - 14) { doc.addPage(); fy = 16; } };
  const groups = moduleGroups(D.rows);
  if (!groups.length) {
    doc.autoTable({ ...base, startY: fy, head, body: [['', '', '', '', '', '']] });
    fy = doc.lastAutoTable.finalY + 6;
  }
  groups.forEach((m, k) => {
    if (m.prev || k) {
      ensure(18);
      doc.setFont('helvetica', 'bold'); doc.setTextColor(...(m.prev ? AMBER : INK));
      const sez = m.prev ? `${m.label.toUpperCase()} — DA APPROVARE · TOTALE ${omEuro(rowsTotal(m.rows))} + IVA (ESCLUSO DAL TOTALE ORDINE)` : m.label.toUpperCase();
      fitSize(sez, avail, 9);
      doc.text(sez, M, fy + 3);
      fy += 5;
    }
    doc.autoTable({
      ...base, startY: fy, head, body: m.rows.map(rowToArr),
      ...(m.prev ? { headStyles: { ...base.headStyles, fillColor: AMBER }, alternateRowStyles: { fillColor: [255, 247, 237] } } : {}),
    });
    fy = doc.lastAutoTable.finalY + 6;
  });

  // Totali: imponibile, IVA e totale ivato. L'acconto è denaro già incassato: il saldo si conta sul totale ivato
  const iva = omIva(D.total), ivato = D.total + iva;
  ensure(D.acconto ? 46 : 28);
  const totali = (head, body) => {
    doc.autoTable({
      startY: fy, margin: { left: M, right: M }, theme: 'plain',
      head: [head], body: [body],
      styles: { font: 'helvetica', halign: 'center', cellPadding: { top: 2.5, bottom: 2.5, left: 2, right: 2 } },
      headStyles: { fontSize: 7, fontStyle: 'bold', textColor: MUTED, fillColor: LIGHT },
      bodyStyles: { fontSize: 12, fontStyle: 'bold', textColor: INK, fillColor: LIGHT },
    });
    fy = doc.lastAutoTable.finalY + 3;
  };
  totali(['TOTALE PEZZI', 'TOTALE IVA ESCLUSA', `IVA ${OM_IVA}%`, 'TOTALE IVA INCLUSA'], [omPezzi(D.pezzi), omEuro(D.total), omEuro(iva), omEuro(ivato)]);
  if (D.acconto) totali(['ACCONTO VERSATO', 'SALDO IVA INCLUSA'], [omEuro(D.acconto), omEuro(ivato - D.acconto)]);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...MUTED);
  doc.text(`Tutti i prezzi indicati sono IVA esclusa. L'IVA (${OM_IVA}%) viene applicata in fattura.`, M, fy + 3);

  const nomeFile = `${D.cliente || 'ordine'}${D.desc ? '-' + D.desc : ''}`.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (stampa === 'anteprima') return DocAnteprima.mostra(doc, `riepilogo-${nomeFile}-${D.data || 'senza-data'}.pdf`, `Riepilogo — ${D.cliente || ''}`, 'riep');
  if (stampa) return omStampaPdf(doc);
  doc.save(`riepilogo-${nomeFile}-${D.data || 'senza-data'}.pdf`);
}

// Riserva se jsPDF non si carica: stessa struttura, stampata dal browser
function _generatePrintPreview(D) {
  const rowHtml = r => { const t=(parseFloat(r.qnt)||0)*(parseFloat(r.prezzo)||0); return `<tr><td class="c">${!isPrevRow(r) && r.arrivo ? 'SI ' + arrivoBreve(r.arrivo) : ''}</td><td><strong>${escapeHtml(r.catalogo||'')}</strong></td><td>${escapeHtml(r.codice||'')}</td><td>${escapeHtml(r.descrizione||'')}</td><td>${escapeHtml(r.colore||'')}</td><td class="c">${escapeHtml(String(r.qnt||''))}</td><td class="c">${escapeHtml(r.tg||'')}</td><td class="r">${r.prezzo?omEuro(r.prezzo):''}</td><td class="r"><strong>${t>0?omEuro(t):''}</strong></td><td class="c">${isPrevRow(r)?'NO':r.ordinato?'✓':''}</td><td>${escapeHtml(modRowLav(r))}</td></tr>`; };
  const groups = moduleGroups(D.rows);
  const body = D.rows.length ? groups.map((m, k) => (m.prev || k
      ? `<tr><td colspan="11" class="sez${m.prev ? ' prev' : ''}">${escapeHtml(m.label)}${m.prev ? ` — da approvare, non ordinare · Totale ${omEuro(rowsTotal(m.rows))} (fuori dal totale ordine)` : ''}</td></tr>` : '')
      + m.rows.map(rowHtml).join('')).join('')
    : '<tr><td colspan="11" class="c" style="color:#6F7686;padding:20px">Nessuna riga</td></tr>';
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Modulo - ${escapeHtml(D.cliente)}</title>
<style>body{font-family:Nunito,'Segoe UI',Arial,sans-serif;margin:24px;color:#22262C}
.tipo{font-size:15px;font-weight:900;color:${D.colore};text-transform:uppercase;line-height:1.1}
.urg{font-size:12px;color:#d62828;border:2px solid #d62828;border-radius:99px;padding:2px 10px;vertical-align:middle;margin-left:8px}
.cli{font-size:28px;font-weight:900;margin-top:4px;line-height:1.1}.date{font-size:12px;color:#6F7686;margin:4px 0 14px;display:flex;gap:24px}.date b{color:#22262C}
table{width:100%;border-collapse:collapse;font-size:12px}
th{background:${D.colore};color:${D.inchiostro};padding:8px 10px;white-space:nowrap;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.06em}
td{padding:7px 10px;border-bottom:1px solid #E2E5EE;white-space:nowrap}tbody tr:nth-child(even) td{background:#F4F6FC}
.c{text-align:center}.r{text-align:right}.sez{font-weight:800;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:${D.colore};border-top:2px solid ${D.colore};background:#fff!important}.sez.prev{color:#b45309;border-color:#b45309}
.tot{display:grid;grid-template-columns:repeat(4,1fr);margin-top:14px;background:#F4F6FC;border-radius:12px}.tot div{padding:10px;text-align:center}
.tot span{display:block;font-size:9px;font-weight:800;color:#6F7686;text-transform:uppercase;letter-spacing:.06em}.tot strong{font-size:16px}.tot .s strong{color:#d62828}
.nl{margin-top:16px;font-size:10px;font-weight:800;color:#6F7686;text-transform:uppercase;letter-spacing:.06em}.nt{font-size:13px;white-space:pre-wrap;margin-top:4px}
.hd{display:flex;justify-content:space-between;align-items:flex-start;gap:20px}
.lav{background:${D.colore};color:${D.inchiostro};border-radius:12px;padding:8px 14px;display:flex;flex-direction:column;gap:2px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.lav span{font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.08em;opacity:.85}.lav b{font-size:16px;font-weight:900;white-space:nowrap}
.qr{width:84px;text-align:center}.qr svg{width:84px;height:84px;display:block}.qr span{font-size:8px;font-weight:800;color:#6F7686}
@media print{body{margin:10px}}</style></head><body>
<div class="hd"><div>
<div class="tipo">${escapeHtml(D.tipologia)}${D.isUrgent ? '<span class="urg">URGENTE</span>' : ''}</div>
<div class="cli">${escapeHtml(D.cliente)}${D.desc ? ` — ${escapeHtml(D.desc)}` : ''}</div>
<div class="date"><span>Data ordine <b>${omDate(D.data)}</b></span><span>Scadenza <b>${omDate(D.deadline)}</b></span></div>
</div><div style="display:flex;gap:14px;align-items:flex-start">${(D.lavParti || []).length ? `<div class="lav"><span>Lavorazioni</span>${D.lavParti.map(t => `<b>${escapeHtml(t)}</b>`).join('')}</div>` : ''}${(() => { const q = D.qrId ? omQr(schedaOrdineUrl(D.qrId)) : null; return q ? `<div class="qr">${q.svg()}<span>${escapeHtml(D.qrId)}</span></div>` : ''; })()}</div></div>
<table><thead><tr><th class="c">Arr.</th><th>Fornitore</th><th>Codice</th><th>Descrizione</th><th>Colore</th><th class="c">QNT</th><th class="c">TG</th><th class="r">Prezzo</th><th class="r">Totale</th><th class="c">Ord.</th><th>Lavorazione</th></tr></thead><tbody>${body}</tbody></table>
<div class="tot"><div><span>Totale prodotti</span><strong>${omPezzi(D.pezzi)}</strong></div><div><span>Totale ordine</span><strong>${omEuro(D.total)}</strong></div><div><span>Acconto</span><strong>${omEuro(D.acconto)}</strong></div><div class="s"><span>Saldo</span><strong>${omEuro(D.total - D.acconto)}</strong></div></div>
${D.notes ? `<div class="nl">Note</div><div class="nt">${escapeHtml(D.notes)}</div>` : ''}
<script>window.onload=()=>window.print()<\/script></body></html>`;
  const win = window.open('', '_blank');
  if (win) { win.document.write(html); win.document.close(); }
  else showToast('Abilita i popup per stampare il modulo', 'error');
}

// ─────────────────────────────────────────────
// AZIONI RAPIDE LISTA
// ─────────────────────────────────────────────


// Spunta di una fase per id (es. "lavorazioneEsterna" dalla pagina Esterne): passa dal suo pulsante
async function toggleStageInline(orderId, stageId, done) {
  const p = Pulsanti.byStage(stageId);
  if (p) return pulsanteToggle(orderId, p.id, done);
  try { await TCFactory.setStage(orderId, stageId, done); }
  catch (e) { showToast('Errore aggiornamento fase', 'error'); console.error(e); }
  renderApp();
}

async function moveOrderTo(id, target) {
  try {
    await Pulsanti.setRuolo(id, 'parziale', false);
    await Pulsanti.setRuolo(id, 'evade', false);
    await TCFactory.updateOrder(id, { paymentDone: false, paymentDate: null });
    await TCFactory.setArchived(id, false);
    if (target === 'partial')      await Pulsanti.setRuolo(id, 'parziale', true);
    if (target === 'dariscuotere') { await Pulsanti.setRuolo(id, 'parziale', true); await Pulsanti.setRuolo(id, 'evade', true); }
    AppState.selectedOrder = TCFactory.getOrderById(id);
    renderOrderDetail();
    renderApp();
    const labels = { active: 'Attivi', partial: 'Parziale', dariscuotere: 'Da riscuotere' };
    showToast('Spostato in: ' + (labels[target] || target));
  } catch(e) { showToast('Errore spostamento', 'error'); }
}
async function restoreOrder(id) {
  await moveOrderTo(id, 'active');
}

// ─────────────────────────────────────────────
// DETTAGLIO ORDINE
// ─────────────────────────────────────────────

function openOrderDetail(id) {
  const order = TCFactory.getOrderById(id);
  if (!order) { showToast('Ordine non trovato', 'error'); return; }
  AppState.selectedOrder = order;
  renderOrderDetail();
  const modal = document.getElementById('order-detail-modal');
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('order-detail-modal'); };
}

// Scheda dell'ordine (clic su una riga): cruscotto con tutto ciò che serve, nello stile del form.
// Fasi e pagamento si cliccano da qui; per cambiare il resto «Modifica».
function renderOrderDetail() {
  const order = AppState.selectedOrder;
  if (!order) return;
  const modal = document.getElementById('order-detail-modal');
  const id = order.id;
  const c = TCFactory.getClient(order.clientId);
  const tag = order.tags[0] || '';
  const tagColor = tag ? TCFactory.getTagColor(tag) : '#64748B';
  const urgente = isUrgentOrder(order);
  const dl = TCFactory.getEffectiveDeadline(order);
  const vicina = isNearDeadline(order);
  const desc = orderDesc(order);
  const euro = (n) => `€ ${(parseFloat(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  // Cella della riga in alto: etichetta, valore e un dettaglio piccolo
  const cella = (label, val, sub = '', cls = '') => `<div class="od-cella ${cls}"><span class="od-cella-nome">${label}</span><div class="od-cella-val">${val}</div>${sub ? `<small>${sub}</small>` : ''}</div>`;

  // Cliente: i recapiti dall'anagrafica
  const tel = c?.telefono ? `<a href="tel:${escapeHtml(c.telefono.replace(/\s+/g, ''))}">${escapeHtml(c.telefono)}</a>` : '';
  const mail = c?.email ? `<a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : '';
  const indirizzo = c ? [c.indirizzo, [c.cap, c.citta, c.provincia ? `(${c.provincia})` : ''].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '';
  const fiscale = c?.partita_iva ? `P.IVA ${c.partita_iva}` : c?.codice_fiscale ? `C.F. ${c.codice_fiscale}` : '';
  const clienteCella = cella('Cliente',
    c ? `<a class="od-cliente" href="#/clienti/${order.clientId}" onclick="closeModal('order-detail-modal')" title="${escapeHtml([indirizzo, fiscale].filter(Boolean).join(' · ') || 'Apri la scheda del cliente')}">${escapeHtml(TCFactory.clientName(c))} ↗</a>`
      : `<span class="od-cliente">${escapeHtml(order.nome)}</span>`,
    c ? [tel, mail].filter(Boolean).join(' · ') : "Non in anagrafica: collegalo da «Modifica»", 'od-cella-cliente');

  // Tempi
  const breve = (d) => TCFactory.formatDate(d, { day: 'numeric', month: 'short', year: 'numeric' });
  const inserito = order.createdBy ? `${escapeHtml(order.createdBy)}${order.created_at ? ` · ${new Date(order.created_at).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}` : '';
  const tempiCelle = cella('Creazione', order.dataOrdine ? breve(order.dataOrdine) : '—', inserito)
    + cella('Scadenza', `<span class="${vicina ? 'od-rosso' : ''}">${dl ? breve(dl.date) : '—'}</span>`, dl && !order.deadline ? 'automatica' : '');

  // Lavorazioni scelte e avanzamento (stessi pulsanti della lista)
  const lavNomi = (kind) => (order.orderModule?.[kind === 'interne' ? 'lavInterne' : 'lavEsterne'] || [])
    .map(x => getLav(kind).find(l => l.id === x)?.nome).filter(Boolean);
  const lavTipo = TCFactory.isNeutro(order) ? 'Neutro' : [isLavInterna(order) ? 'Interna' : '', order.lavorazioneEsterna ? 'Esterna' : ''].filter(Boolean).join(' + ') || '—';
  const evaso = isEvasoOrdine(order), trk = TrackingOrdini.numeroDi(order);
  const lavScelte = [...lavNomi('interne'), ...lavNomi('esterne')];
  const fasiCella = cella(escapeHtml([lavTipo, ...lavScelte].join(' · ')), `
        <span class="od-pillole" id="od-pillole">${odPilloleHtml(order)}</span>
        ${Pulsanti._ruolo(order, 'evade').length ? '' : `<button type="button" class="od-tasto ${evaso ? 'on' : ''}" aria-pressed="${evaso}" onclick="odAzione('${id}', () => evasioneClick('${id}'))">${trk ? Icons.truck(15) : Icons.pacco(15)} ${evaso ? 'Evaso' : 'Segna evaso'}</button>`}`,
    trk ? `Tracking ${escapeHtml(trk)}` : '', 'od-cella-fasi');
  const infoCard = `
    <section class="of-card of-tono-info od-info" aria-label="Informazioni dell'ordine">
      ${clienteCella}${tempiCelle}${Fatt.celleHtml(order, cella)}${fasiCella}${odCostoEsternaHtml(order)}
    </section>`;

  // I file dell'ordine per riquadro
  const apriFile = (f) => `previewFile(${JSON.stringify(f).replace(/"/g, '&quot;')})`;
  const fileBtn = (f, icona) => `<button type="button" class="od-file" onclick="${apriFile(f)}">${icona} <span>${escapeHtml(f.name)}</span></button>`;
  const perCat = (cat) => (order.files || []).filter(f => (f.categoria || '') === cat);

  // Modulo d'ordine a sinistra: le righe; finché non è trascritto, il foglio scritto a mano
  const rows = order.orderModule?.rows || [];
  const fogli = perCat('modulo');
  const moduloCard = `
    <section class="of-card of-tono-modulo">
      <div class="od-card-head">
        <h3 class="of-card-title">Modulo d'ordine <small class="od-muted">${rows.length} ${rows.length === 1 ? 'riga' : 'righe'}</small>
          ${orderPrevCount(order) ? `<span class="prev-badge">${prevBadgeText(order)}</span>` : ''}</h3>
        <span class="mod-docs" role="group" aria-label="Documenti">
          <button class="btn btn-sm mod-doc mod-doc-ordine" onclick="downloadOrderModule('${id}','anteprima')">${Icons.printer(13)} Ordine</button>
          <button class="btn btn-sm mod-doc mod-doc-riep" title="Per il cliente: senza fornitori, codici, QR e lavorazioni" onclick="downloadRiepilogoCliente('${id}','anteprima')">${Icons.printer(13)} Riepilogo</button>
          <button class="btn btn-sm mod-doc mod-doc-ddt" title="Documento di trasporto" onclick="Ddt.apri('${id}')">🚚 DDT</button>
        </span>
      </div>
      ${rows.length ? `
        <div class="od-modulo om" id="od-modulo">${odModuloHtml(id)}</div>
        <button type="button" class="od-link" onclick="previewOrderModule('${id}')">Apri il modulo completo →</button>
        ${fogli.length ? `<div class="od-file-lista">${fogli.map(f => fileBtn(f, '📝')).join('')}</div>` : ''}`
        : fogli.length ? `<div class="od-ante-lista od-ante-fogli">${fogli.map(f => OdAnteprime.diFile(f, apriFile(f))).join('')}</div>`
        : '<p class="od-muted od-vuoto">Nessuna riga: aggiungile da «Modifica».</p>'}
    </section>`;

  // Bozze a destra, già visibili: dal NAS e caricate a mano
  const bozze = [
    ...BozzeOrdini.di(id).map(b => OdAnteprime.diNas(id, b, `closeModal('order-detail-modal');apriBozzeOrdine('${id}')`)),
    ...perCat('bozza').map(f => OdAnteprime.diFile(f, apriFile(f))),
  ];
  const bozzeCard = `
    <section class="of-card of-tono-lav">
      <h3 class="of-card-title">Bozze${bozze.length > 1 ? ` <small class="od-muted">${bozze.length}</small>` : ''}</h3>
      ${bozze.length ? `<div class="od-ante-lista">${bozze.join('')}</div>` : '<p class="od-muted od-vuoto">Nessuna bozza.</p>'}
    </section>`;

  // Il resto dei file, solo se ce ne sono
  const gruppiFile = [
    ['Fattura', (order.invoiceFiles || []).map(f => fileBtn(f, '🧾'))],
    ['Pagamento', perCat('pagamento').map(f => fileBtn(f, '💶'))],
    ['Altri allegati', perCat('').map(f => fileBtn(f, '📎'))],
  ].filter(([, l]) => l.length);
  const fileCard = gruppiFile.length ? `
    <section class="of-card of-tono-doc">
      <h3 class="of-card-title">Allegati</h3>
      <div class="od-file-gruppi">${gruppiFile.map(([t, l]) => `<div class="od-file-gruppo"><span class="od-fase-nome">${t}</span><div class="od-file-lista">${l.join('')}</div></div>`).join('')}</div>
    </section>` : '';

  const noteCard = order.notes ? `
    <section class="of-card of-tono-note">
      <h3 class="of-card-title">Note</h3>
      <div class="od-note">${escapeHtml(order.notes)}</div>
    </section>` : '';

  modal.innerHTML = `
    <div class="modal od-modal">
      <div class="modal-header od-header" style="--tag:${tagColor};">
        <div class="od-titolo">
          <div class="od-chips">
            ${tag ? `<span class="od-chip" style="--tag:${tagColor};"><span class="tag-sezione-dot"></span>${escapeHtml(tag)}</span>` : ''}
            ${urgente ? '<span class="od-chip od-urgente">Urgente</span>' : ''}
            ${evaso ? '<span class="od-chip od-evaso">Evaso</span>' : ''}
            ${order.archived ? '<span class="od-chip">Archiviato</span>' : ''}
          </div>
          <h2>${escapeHtml(order.nome)}</h2>
          ${desc ? `<div class="od-desc">${escapeHtml(desc)}</div>` : ''}
        </div>
        <div class="of-header-actions">
          <button class="btn btn-primary" onclick="closeModal('order-detail-modal');openOrderForm(TCFactory.getOrderById('${id}') || AppState.selectedOrder)">${Icons.edit(15)} Modifica</button>
          <button class="btn-icon" onclick="closeModal('order-detail-modal')" aria-label="Chiudi">${Icons.x()}</button>
        </div>
      </div>
      <div class="modal-body od-body">
        ${infoCard}
        <div class="od-lavoro">${moduloCard}${bozzeCard}</div>
        ${fileCard || noteCard ? `<div class="od-due">${fileCard}${noteCard}</div>` : ''}
        ${TCAuth.vedeRedditivita() ? `<section class="of-card of-tono-soldi" id="od-margine" aria-live="polite">${odMargineHtml(order)}</section>` : ''}
        <div class="od-fondo">
          <button class="btn btn-ghost btn-sm" style="color:var(--priority-urgent);" onclick="deleteOrderConfirm('${id}')">${Icons.trash(13)} Elimina ordine</button>
        </div>
      </div>
    </div>
  `;
  OdAnteprime.riempi(modal);
}

// Modulo d'ordine nella scheda: lo stesso del modulo completo, con le spunte (arrivata, giallo e nota, ordinata)
function odModuloHtml(id) {
  const D = orderModuleData(id);
  return `<div style="display:contents;--om-c:${D.colore};--om-fg:${D.inchiostro};">${omCorpoHtml(D, { ordina: true, totali: false })}</div>`;
}
const odPilloleHtml = (o) => Pulsanti.gruppi().map(g => pulsantiPills(o, g.id)).join('');
// Dopo una spunta si rifanno solo tabella e fasi: la scheda e le righe restano dove si erano scorse
function odAggiornaModulo(id) {
  const o = TCFactory.getOrderById(id), box = document.getElementById('od-modulo');
  if (!o || !box || AppState.selectedOrder?.id !== id) return;
  AppState.selectedOrder = o;
  // Se si sta scrivendo una nota la tabella non si tocca
  if (!box.contains(document.activeElement) || !document.activeElement.matches('.mod-preview-note input')) {
    const { scrollTop, scrollLeft } = box.querySelector('.om-scroll') || {};
    box.innerHTML = odModuloHtml(id);
    box.querySelector('.om-scroll')?.scrollTo(scrollLeft || 0, scrollTop || 0);
  }
  const pillole = document.getElementById('od-pillole');
  if (pillole) pillole.innerHTML = odPilloleHtml(o);
}

// Costo della lavorazione esterna: si scrive direttamente dalla scheda dell'ordine (conta nella redditività)
const haLavEsterna = (o) => !TCFactory.isNeutro(o) && (!!o.lavorazioneEsterna || (o.orderModule?.rows || []).some(r => r.esterna));
function odCostoEsternaHtml(order) {
  if (!haLavEsterna(order)) return '';
  const v = order.orderModule?.costoEsterne, manca = v == null || v === '';
  return `
      <label class="od-cella" for="od-costo-esterne"><span class="od-cella-nome">Costo esterna</span>
        <span class="of-money-input small"><span>€</span><input id="od-costo-esterne" type="text" inputmode="decimal" autocomplete="off"
          value="${manca ? '' : escapeHtml(String(v).replace('.', ','))}" placeholder="0,00" onkeydown="if (event.key === 'Enter') this.blur()"
          onchange="odSalvaCostoEsterna('${order.id}', this.value)"></span>
        <small class="${manca ? 'od-rosso' : ''}">${manca ? 'da scrivere' : 'senza IVA'}</small></label>`;
}
function odSalvaCostoEsterna(id, testo) {
  return odAzione(id, async () => {
    // «1.250,50», «1250,50» e «1250.50» valgono uguale
    let t = String(testo).replace(/[€\s]/g, '');
    if (t.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');   // «1.250» = milleduecentocinquanta
    if (t !== '' && !/^\d+(\.\d+)?$/.test(t)) { showToast('Scrivi un importo, per esempio 120,50', 'error'); return; }
    const o = TCFactory.getOrderById(id);
    if (!o) return;
    const costo = t === '' ? null : Math.round(parseFloat(t) * 100) / 100;
    try {
      await TCFactory.updateOrder(id, { orderModule: { ...o.orderModule, costoEsterne: costo } }, { baseModule: o.orderModule });
      delete OdMargine[id];
      showToast(costo == null ? 'Costo della lavorazione esterna tolto' : 'Costo della lavorazione esterna salvato');
    } catch (e) { console.error('[costo esterna]', e); showToast('Costo non salvato: ' + (e.message || e), 'error'); }
  });
}

// Margine dell'ordine (solo Riccardo e T&C Factory, anche nel database: tc_vede_redditivita): ricavo senza IVA meno i costi di Centro di controllo → Costi vivi
const OdMargine = {};   // id → { chiave, dati, errore }
function odMargineHtml(order) {
  const chiave = `${order.id}|${order.updated_at || ''}|${order.importo || ''}`;
  const st = OdMargine[order.id];
  if (!st || st.chiave !== chiave) {
    OdMargine[order.id] = { chiave };
    supabaseClient.rpc('tc_margine_ordine', { p_ordine: order.id }).then(({ data, error }) => {
      const cur = OdMargine[order.id];
      if (!cur || cur.chiave !== chiave) return;
      if (error || !data?.success) cur.errore = error?.message || data?.error || 'Margine non disponibile';
      else cur.dati = data.margine;
      const el = document.getElementById('od-margine');
      if (el && AppState.selectedOrder?.id === order.id) el.innerHTML = odMargineHtml(AppState.selectedOrder);
    });
  }
  const cur = OdMargine[order.id], m = cur.dati;
  const titolo = '<h3 class="of-card-title">Redditività</h3>';
  if (cur.errore) return `${titolo}<small class="od-muted">${escapeHtml(cur.errore)}</small>`;
  if (!m) return `${titolo}<small class="od-muted">Calcolo…</small>`;
  const e = (n) => `€ ${(Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const voce = (label, v, sub = '') => v ? `<div class="od-riga"><span>${label}${sub ? ` <small class="od-muted">${sub}</small>` : ''}</span><strong>${e(v)}</strong></div>` : '';
  const molt = moltiplicatore(m.ricavo, m.costo);
  const voci = `
        ${voce('Ricavo senza IVA', m.ricavo, `+ IVA ${e(m.iva)}`)}
        ${voce('Merce', m.prodotti, `${m.pezzi} pz`)}
        ${voce('Manodopera', m.operatore, `${String(m.minuti).replace('.', ',')} min`)}
        ${voce('DTF', m.dtf, `${String(m.metri_dtf).replace('.', ',')} m`)}
        ${voce('Lavorazioni esterne', m.lavorazioni)}
        ${voce('Imballaggio', m.imballaggio)}${voce('Spedizione', m.spedizione)}
        ${voce('Provvigione', m.commissioni, m.commissione_di ? escapeHtml(m.commissione_di) : '')}
        ${voce('Errori', m.errori, [m.errori_dtf_m ? `${String(m.errori_dtf_m).replace('.', ',')} m DTF` : '', m.errori_capi ? `${m.errori_capi} capi rovinati` : ''].filter(Boolean).join(' · '))}`;
  return `${titolo}
    <div class="od-margine ${voci.trim() ? '' : 'od-margine-vuoto'}">
      ${voci.trim() ? `<div>${voci}</div>` : ''}
      <div>
        <div class="od-riga"><span>Costi</span><strong>${e(m.costo)}</strong></div>
        ${m.mancano.length
          // Finché manca un dato il guadagno sarebbe falso: si dice cosa manca
          ? `<div class="od-saldo dovuto"><span>Guadagno</span><strong>Incompleto</strong></div>
             <small class="od-muted od-rosso">Manca: ${m.mancano.map(escapeHtml).join(' · ')}</small>`
          : `<div class="od-saldo ${m.margine < 0 ? 'dovuto' : 'pagato'}"><span>Guadagno</span><strong>${e(m.margine)}</strong></div>
             <div class="od-indici">
               ${m.margine_pct == null ? '' : `<div title="Guadagno diviso ricavo senza IVA"><span>Redditività</span><strong>${String(m.margine_pct).replace('.', ',')}%</strong><small>del ricavo</small></div>`}
               ${molt ? `<div title="Ricavo senza IVA diviso costi"><span>Moltiplicatore</span><strong>${molt}</strong><small>il costo</small></div>` : ''}
             </div>`}
      </div>
    </div>`;
}

// Azione cliccata nella scheda: poi la scheda si ridisegna con l'ordine aggiornato
async function odAzione(id, fn) {
  try { await fn(); } catch (e) { console.error(e); }
  const o = TCFactory.getOrderById(id);
  if (o && AppState.selectedOrder?.id === id && document.getElementById('order-detail-modal')?.classList.contains('active')) {
    AppState.selectedOrder = o; renderOrderDetail();
  }
}

async function deleteOrderConfirm(id) {
  const order = TCFactory.getOrderById(id);
  if (!order) return;
  if (!(await uiConfirm(`Spostare "${order.nome}" nel cestino? Potrai ripristinarlo dalle Impostazioni per 7 giorni.`, { ok: 'Sposta nel cestino', danger: true }))) return;
  try {
    await TCFactory.deleteOrder(id);
    closeModal('order-detail-modal');
    renderApp();
    showToast('Ordine spostato nel cestino 🗑');
  } catch(e) { showToast('Errore eliminazione', 'error'); }
}

async function previewFile(stored) {
  if (stored) previewFiles([stored], 0);
}

// Visualizzatore degli allegati: con più file frecce ‹ › (anche da tastiera) e "2 di 5"
const FileGallery = { list: [], i: 0, urls: new Map() };

async function previewFiles(list, i = 0) {
  FileGallery.list = (list || []).filter(Boolean);
  FileGallery.urls = new Map();
  if (!FileGallery.list.length) return;
  await fileGalleryShow(i);
  document.removeEventListener('keydown', fileGalleryKey);
  document.addEventListener('keydown', fileGalleryKey);
}

function fileGalleryKey(e) {
  const modal = document.getElementById('file-preview-modal');
  if (!modal?.classList.contains('active')) { document.removeEventListener('keydown', fileGalleryKey); return; }
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (e.key === 'ArrowRight' && FileGallery.list.length > 1) { e.preventDefault(); fileGalleryShow(FileGallery.i + 1); }
  else if (e.key === 'ArrowLeft' && FileGallery.list.length > 1) { e.preventDefault(); fileGalleryShow(FileGallery.i - 1); }
  else if (e.key === 'Escape') closeModal('file-preview-modal');
}

async function fileGalleryShow(i) {
  const n = FileGallery.list.length;
  i = ((i % n) + n) % n;
  FileGallery.i = i;
  const stored = FileGallery.list[i];
  let url = FileGallery.urls.get(i);
  if (!url) {
    try { url = await TCFactory.getFileUrl(stored); FileGallery.urls.set(i, url); }
    catch (e) { showToast('Impossibile aprire il file', 'error'); return; }
  }
  if (FileGallery.i !== i) return;   // nel frattempo si è passati a un altro file
  const file = { ...stored, url };
  const modal = document.getElementById('file-preview-modal');
  const isImg = file.type?.startsWith('image/');
  const isPdf = file.type === 'application/pdf';
  const piu = n > 1;
  modal.innerHTML = `
    <div class="modal file-gallery" style="max-width:860px;">
      <div class="modal-header">
        <span class="file-gallery-nome">${escapeHtml(file.name)}${piu ? ` <small>${i + 1} di ${n}</small>` : ''}</span>
        <div style="display:flex;gap:8px;">
          <a href="${file.url}" target="_blank" class="btn btn-secondary btn-sm">↗ Apri</a>
          <button class="btn-icon" onclick="closeModal('file-preview-modal')" aria-label="Chiudi">${Icons.x()}</button>
        </div>
      </div>
      <div class="modal-body file-gallery-body">
        ${piu ? `<button type="button" class="file-gallery-nav prev" onclick="fileGalleryShow(FileGallery.i - 1)" aria-label="Allegato precedente">${Icons.chevronLeft(22)}</button>` : ''}
        <div class="file-gallery-vista">
        ${isImg ? `<img src="${file.url}" alt="${escapeHtml(file.name)}" style="width:100%;border-radius:var(--radius-md);">` :
          isPdf ? `<iframe src="${file.url}" title="${escapeHtml(file.name)}" style="width:100%;height:70vh;border:none;border-radius:var(--radius-md);"></iframe>` :
          `<div style="text-align:center;padding:32px;color:var(--text-muted);">${Icons.paperclip(32)}<p style="margin-top:12px;">Anteprima non disponibile</p><a href="${file.url}" target="_blank" class="btn btn-primary" style="margin-top:16px;">Apri file</a></div>`}
        </div>
        ${piu ? `<button type="button" class="file-gallery-nav next" onclick="fileGalleryShow(FileGallery.i + 1)" aria-label="Allegato successivo">${Icons.chevronRight(22)}</button>` : ''}
      </div>
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('file-preview-modal'); };
}

// ─────────────────────────────────────────────
// FORM ORDINE
// ─────────────────────────────────────────────

function openOrderForm(order = null, defaultDate = null, defaultClientId = null) {
  ofLetturaNuovoForm();
  AppState.formEditOrder    = order;
  // Il modulo com'era all'apertura: al salvataggio si controlla che nessun altro l'abbia cambiato nel frattempo
  AppState.formBaseModule   = order ? JSON.parse(JSON.stringify(order.orderModule || { rows: [], acconto: '' })) : null;
  AppState.formDefaultDate  = defaultDate;
  AppState.formFiles        = order ? [...(order.files || [])] : [];
  AppState.formInvoiceFiles = order ? [...(order.invoiceFiles || [])] : [];
  AppState.formTags         = order ? [...order.tags] : [];
  const mod = order?.orderModule || { rows: [], acconto: '' };
  AppState.formModuleRows    = mod.rows.map(r => ({...r}));
  AppState.formModuleAcconto = mod.acconto || '';
  AppState.formCostoEsterne  = mod.costoEsterne ?? '';
  AppState.formImbustato     = mod.imbustato !== false;   // ordini Salvatore: imbustati salvo spunta tolta
  AppState.formErrori        = { dtf_m: mod.errori?.dtf_m ?? '', capi: mod.errori?.capi ?? '' };
  AppState.formModuleCount   = AppState.formModuleRows.reduce((m, r) => Math.max(m, modGroup(r)), 0) + 1;
  AppState.formModuleClosed  = [];
  AppState.formPrevGroups    = prevGroupsOf(AppState.formModuleRows);
  AppState.formPhotoCodes    = [];

  const isEdit    = !!order;
  const tags       = TCFactory.getTags();
  const modal      = document.getElementById('order-form-modal');
  // Urgente o normale: niente altre priorità nel form
  const isUrgent   = order ? isUrgentOrder(order) : false;
  AppState.formLavEsterna = !!order?.lavorazioneEsterna;
  AppState.formLavNeutro  = TCFactory.isNeutro(order);
  AppState.formLavInterna = !AppState.formLavNeutro && isLavInterna(order);
  if (AppState.formLavNeutro) AppState.formLavEsterna = false;
  // Tipi di lavorazione scelti per l'ordine (anche senza modulo d'ordine compilato)
  AppState.formLavTipi = { interne: [...(mod.lavInterne || [])], esterne: [...(mod.lavEsterne || [])] };
  AppState.formClientId   = order?.clientId || defaultClientId || null;
  const clientName = !order && defaultClientId ? TCFactory.clientName(TCFactory.getClient(defaultClientId)) : '';

  // Un riquadro per caricare file: titolo, pulsante, elenco. Nessun limite al numero di file.
  const ofDrop = (id, titolo, accept, onchange, hint) => `
    <div class="of-drop">
      <input type="file" id="${id}-input" multiple accept="${accept}" style="display:none;" onchange="${onchange}">
      <button type="button" class="of-drop-btn" onclick="document.getElementById('${id}-input').click()">
        ${Icons.upload ? Icons.upload(16) : '↑'}<span class="of-drop-testo"><strong>${titolo}</strong><small>${hint}</small></span>
      </button>
      <div id="${id}-list" class="of-drop-list"></div>
    </div>`;
  const ACC_DOC = 'image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx';

  modal.innerHTML = `
    <div class="modal modal-wide">
      <div class="modal-header of-header">
        <div class="of-header-titolo">
          <h2>${isEdit ? 'Modifica ordine' : 'Nuovo ordine'}</h2>
          <input type="file" id="of-photo-input" multiple accept="${OF_FILE_ACCEPT}" style="display:none;" onchange="ofReadFiles(event)">
          <button type="button" class="of-ai-btn" id="of-photo-btn" onclick="document.getElementById('of-photo-input').click()"
            title="Importa un documento (foto, PDF, Excel, Word, mail o testo) e compila automaticamente i dati dell'ordine"><span class="of-ai-stella" aria-hidden="true">✦</span> Compilazione intelligente</button>
        </div>
        <div class="of-header-actions">
          <button class="btn btn-secondary" onclick="closeModal('order-form-modal')">Annulla</button>
          ${!isEdit || TCFactory.isBozza(order) ? `<button type="button" class="btn btn-secondary of-bozza-btn" onclick="submitOrderForm({ bozza: true })" title="Salva l'ordine incompleto: va in Bozze (accanto a Nuovo ordine) e non va in lavorazione finché non lo crei">Salva come bozza</button>` : ''}
          <button class="btn btn-primary" data-salva onclick="submitOrderForm()">${ofTestoSalva()}</button>
          <button class="btn-icon" onclick="closeModal('order-form-modal')" aria-label="Chiudi">${Icons.x()}</button>
        </div>
      </div>
      <div class="modal-body order-form">

        <div class="of-photo" id="of-photo" aria-live="polite"><span class="of-photo-msg" id="of-photo-msg" role="status"></span></div>

        <div class="of-cards of-cards-top">
          <section class="of-card of-tono-info">
            <h3 class="of-card-title">Informazioni ordine</h3>
            <div class="of-grid of-grid-2">
              <div class="form-group of-client-group">
                <label class="form-label" for="of-nome">Cliente *</label>
                <div class="of-client-field">
                <input id="of-nome" class="form-input" autocomplete="off" placeholder="Cerca o scrivi il cliente…" value="${escapeHtml(order?.nome || clientName)}"
                  role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="of-client-suggest"
                  oninput="ofClientInput(this.value)" onkeydown="ofClientKey(event)" onfocus="ofClientInput(this.value, true)" onblur="setTimeout(ofCloseSuggest, 150)">
                <ul id="of-client-suggest" class="of-suggest" role="listbox" hidden></ul>
                </div>
                <span class="of-client-linked" id="of-client-linked"></span>
              </div>
              <div class="form-group">
                <label class="form-label" for="of-descrizione">Descrizione</label>
                <input id="of-descrizione" class="form-input" maxlength="200" autocomplete="off" placeholder="Es. divise staff, felpe squadra…" value="${escapeHtml(orderDesc(order))}">
              </div>
            </div>

            <div class="of-grid of-grid-3">
              <div class="form-group">
                <label class="form-label" for="of-data">Data ordine *</label>
                <input id="of-data" type="date" class="form-input" value="${order?.dataOrdine || TCFactory.getDefaultDate()}">
              </div>
              <div class="form-group">
                <label class="form-label" for="of-deadline">Deadline<span id="of-deadline-req" ${isUrgent ? '' : 'hidden'}> *</span></label>
                <input id="of-deadline" type="date" class="form-input" value="${order?.deadline || ''}" ${isUrgent ? 'required aria-required="true"' : ''} oninput="ofCheckDeadline()" onblur="setTimeout(ofCheckDeadline, 0)">
                <span class="of-deadline-msg" id="of-deadline-msg" role="alert"></span>
              </div>
              <label class="of-urgent">
                <input type="checkbox" id="of-urgent" ${isUrgent ? 'checked' : ''} onchange="ofUrgentChange(this.checked)">
                <span class="of-urgent-box" aria-hidden="true"></span>
                <span>Ordine urgente</span>
              </label>
            </div>

            <div class="form-group" style="margin:0;">
              <span class="form-label" id="of-tag-label">Tipologia *</span>
              <div class="tag-sezioni of-tag-picker" id="of-tag-picker" role="group" aria-labelledby="of-tag-label">
                ${tags.map(t => renderTagPickerChip(t)).join('')}
              </div>
            </div>
          </section>

          <section class="of-card of-tono-lav">
            <h3 class="of-card-title" id="of-lav-label">Lavorazioni</h3>
            <div class="segmented of-lav" role="group" aria-labelledby="of-lav-label">
              <button type="button" data-lav="interna" aria-pressed="${AppState.formLavInterna}" class="${AppState.formLavInterna ? 'active' : ''}" onclick="ofToggleLav('interna')">Interna</button>
              <button type="button" data-lav="esterna" aria-pressed="${AppState.formLavEsterna}" class="${AppState.formLavEsterna ? 'active' : ''}" onclick="ofToggleLav('esterna')">Esterna</button>
              <button type="button" data-lav="neutro" aria-pressed="${AppState.formLavNeutro}" class="${AppState.formLavNeutro ? 'active' : ''}" onclick="ofToggleLav('neutro')" title="Nessuna lavorazione: l'ordine va direttamente in Evasione">Neutro</button>
            </div>
            <div class="of-lav-tipi" id="of-lav-tipi">${ofLavTipiHtml()}</div>
            <div class="of-lav-tipi" id="of-lav-costi">${ofLavCostiHtml()}</div>
          </section>
        </div>

        <!-- MODULO D'ORDINE + INTEGRAZIONI -->
        <section class="of-card of-tono-modulo">
          <div id="of-modules" style="display:flex;flex-direction:column;gap:10px;"></div>
          <div id="mod-grand-total" style="display:none;justify-content:flex-end;align-items:center;gap:12px;font-size:0.82rem;padding:0 14px;">
            <span style="color:var(--text-muted);">Totale ordine</span>
            <strong id="mod-total-val" style="font-size:1.05rem;min-width:80px;text-align:right;">€ 0.00</strong>
          </div>
        </section>

        <div class="of-cards of-cards-bottom">
          <!-- DOCUMENTI: bozze · allegati (fattura, pagamento, altri) -->
          <section class="of-card of-tono-doc">
            <h3 class="of-card-title">Documenti e allegati</h3>
            <div class="of-docs">
              <div class="of-doc-box">
                <h4 class="of-doc-title">Modulo d'ordine</h4>
                ${ofDrop('of-modulo', "Modulo d'ordine", 'image/*,application/pdf,.pdf', "handleFormFiles(event,'modulo')", 'Scritto a mano')}
                <div id="of-modulo-trascrivi"></div>
              </div>
              <div class="of-doc-box">
                <h4 class="of-doc-title">Bozze</h4>
                ${ofDrop('of-bozze', 'Bozze', ACC_DOC, "handleFormFiles(event,'bozza')", 'File e foto')}
              </div>
              <div class="of-doc-box">
                <h4 class="of-doc-title">Allegati</h4>
                <div class="of-drop-riga">
                  ${ofDrop('of-invoice', 'Fattura', 'image/*,application/pdf,.pdf', 'handleInvoiceFiles(event)', 'PDF o immagine')}
                  ${ofDrop('of-pagamento', 'Pagamento', 'image/*,application/pdf,.pdf', "handleFormFiles(event,'pagamento')", 'Ricevuta, bonifico…')}
                  ${ofDrop('of-files', 'Altri allegati', ACC_DOC, 'handleFormFiles(event)', 'File e foto')}
                </div>
              </div>
            </div>
          </section>

          <!-- IMPORTO · ACCONTO · SALDO -->
          <section class="of-card of-tono-soldi">
            <h3 class="of-card-title">Riepilogo economico</h3>
            <div class="of-riepilogo">
              <label class="of-riep-riga" for="of-importo"><span>Importo totale <small>(dal modulo se compilato)</small></span>
                <span class="of-money-input small"><span>€</span><input id="of-importo" type="number" step="0.01" min="0" value="${order?.importo || ''}" placeholder="0,00" oninput="ofUpdateSaldo()"></span></label>
              <label class="of-riep-riga" for="of-acconto"><span>Acconto</span>
                <span class="of-money-input small"><span>€</span><input id="of-acconto" type="number" step="0.01" min="0" value="${escapeHtml(String(AppState.formModuleAcconto || ''))}" placeholder="0,00"
                  oninput="AppState.formModuleAcconto=this.value;ofUpdateSaldo()"></span></label>
              <div class="of-riep-riga of-riep-saldo"><span>Saldo residuo</span><strong id="of-saldo" class="of-saldo">€ 0,00</strong></div>
            </div>
          </section>
        </div>

        <section class="of-card of-tono-note">
          <h3 class="of-card-title"><label for="of-notes">Note</label></h3>
          <textarea id="of-notes" class="form-textarea" placeholder="Note interne, comunicazioni ai colleghi…">${escapeHtml(order?.notes || '')}</textarea>
        </section>
      </div>
      <!-- Telefono: salvataggio in una barra fissa in fondo al foglio, sotto il pollice (css/mobile.css) -->
      <div class="of-barra-tel">
        ${!isEdit || TCFactory.isBozza(order) ? `<button type="button" class="btn btn-secondary" onclick="submitOrderForm({ bozza: true })">Salva bozza</button>` : ''}
        <button type="button" class="btn btn-primary" data-salva onclick="submitOrderForm()">${ofTestoSalva()}</button>
      </div>
    </div>
  `;

  // Seleziona tag attivi
  AppState.formTags.forEach(tagName => {
    const tag = tags.find(t => t.name === tagName);
    if (tag) selectTagChip(tagName, false);
  });

  renderFormFilesList();
  renderFormInvoiceList();
  renderModuleRows();
  ofShowLinkedClient();
  ofUpdateSaldo();
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('order-form-modal'); };
}

function toggleFormModule(g) {
  const closed = AppState.formModuleClosed;
  const k = closed.indexOf(g);
  if (k >= 0) closed.splice(k, 1); else closed.push(g);
  const open = k >= 0;
  const body = document.getElementById(`module-body-${g}`);
  const chev = document.getElementById(`module-chevron-${g}`);
  if (body) body.style.display = open ? 'block' : 'none';
  if (chev) chev.style.transform = `rotate(${open ? 180 : 0}deg)`;
}

// Nuovo modulo d'ordine: i moduli dopo il primo sono integrazioni (o preventivi)
function addFormModule(prev = false) {
  const g = AppState.formModuleCount++;
  if (prev && !AppState.formPrevGroups.includes(g)) AppState.formPrevGroups.push(g);
  addModRow(g);
  document.getElementById(`module-panel-${g}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function removeFormModule(g) {
  const rows = AppState.formModuleRows.filter(r => modGroup(r) === g);
  const filled = rows.some(r => r.catalogo || r.codice || r.descrizione || r.qnt || r.prezzo);
  if (filled && !(await uiConfirm(`Eliminare ${modGroupLabel(g)} e le sue righe?`, { ok: 'Elimina', danger: true }))) return;
  // Le integrazioni successive scalano di un numero
  AppState.formModuleRows = AppState.formModuleRows.filter(r => modGroup(r) !== g)
    .map(r => modGroup(r) > g ? { ...r, integrazione: modGroup(r) - 1 } : r);
  AppState.formModuleCount = Math.max(1, AppState.formModuleCount - 1);
  AppState.formModuleClosed = AppState.formModuleClosed.filter(x => x !== g).map(x => x > g ? x - 1 : x);
  AppState.formPrevGroups = AppState.formPrevGroups.filter(x => x !== g).map(x => x > g ? x - 1 : x);
  renderModuleRows();
}

// Modulo ↔ preventivo. Da preventivo a modulo = approvato: le righe diventano da ordinare.
async function toggleFormPreventivo(g) {
  const prev = AppState.formPrevGroups.includes(g);
  const rows = AppState.formModuleRows.filter(r => modGroup(r) === g);
  if (prev) {
    if (!(await uiConfirm(`Approvare ${modGroupLabel(g).toLowerCase()}? Le sue righe diventano da ordinare e da lavorare.`, { ok: 'Approva' }))) return;
    const today = localISODate(new Date());
    rows.forEach(r => { delete r.preventivo; r.approvato = today; });
    AppState.formPrevGroups = AppState.formPrevGroups.filter(x => x !== g);
    // Le lavorazioni delle righe approvate valgono per l'ordine
    rows.forEach(r => {
      if (r.interna) { if (!AppState.formLavInterna && !AppState.formLavNeutro) ofSetLav(false); ofAddLavTipo('interne', r.interna); }
      if (r.esterna) { if (!AppState.formLavEsterna && !AppState.formLavNeutro) ofSetLav(true); ofAddLavTipo('esterne', r.esterna); }
    });
  } else {
    if (rows.some(r => r.ordinato) && !(await uiConfirm(`In ${modGroupLabel(g).toLowerCase()} ci sono righe già ordinate. Trasformarlo comunque in preventivo?`, { ok: 'Sì, preventivo' }))) return;
    rows.forEach(r => { r.preventivo = true; delete r.approvato; });
    AppState.formPrevGroups.push(g);
  }
  renderModuleRows();
}

function modPanelHtml(g) {
  const open = !AppState.formModuleClosed.includes(g);
  const prev = AppState.formPrevGroups.includes(g);
  const chevron = `<svg id="module-chevron-${g}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" style="transform:rotate(${open?180:0}deg);transition:transform 0.2s;"><polyline points="6 9 12 15 18 9"/></svg>`;
  return `
    <div id="module-panel-${g}" class="mod-panel ${prev ? 'is-prev' : ''}" style="border:1px solid var(--border);border-radius:var(--radius-md);overflow:hidden;">
      <div class="mod-panel-head" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:10px 14px;background:var(--bg-secondary);cursor:pointer;" onclick="toggleFormModule(${g})">
        <div style="display:flex;align-items:center;gap:8px;">
          <span style="font-weight:700;font-size:0.88rem;">${prev ? '📝' : g ? '➕' : '📋'} ${modGroupLabel(g)}</span>
          ${prev ? `<span class="prev-badge">Da approvare · non ordinare</span>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <button type="button" class="btn btn-secondary btn-sm" title="Riordina le righe per fornitore, codice, colore e taglia e unisce quelle uguali sommando le quantità" onclick="event.stopPropagation();sortModRows(${g})">⇅ Riordina</button>
          ${prev
            ? `<button type="button" class="btn btn-sm mod-prev-approve" title="Il cliente ha approvato: le righe diventano da ordinare" onclick="event.stopPropagation();toggleFormPreventivo(${g})">✓ Approva</button>`
            : `<button type="button" class="btn btn-secondary btn-sm" title="Trasforma in preventivo: le righe non si ordinano fino all'approvazione" onclick="event.stopPropagation();toggleFormPreventivo(${g})">📝 Preventivo</button>`}
          ${g ? `<button type="button" class="btn-icon" style="color:var(--priority-urgent);" title="Elimina ${prev ? 'preventivo' : 'integrazione'}" onclick="event.stopPropagation();removeFormModule(${g})">${Icons.trash(13)}</button>` : `
          <button type="button" class="btn btn-secondary btn-sm" title="Aggiungi un modulo d'ordine di integrazione (con «Preventivo» diventa un preventivo da approvare)" onclick="event.stopPropagation();addFormModule()">${Icons.plus(13)} Integrazione</button>
          <span class="mod-docs" role="group" aria-label="Documenti">
            <button type="button" class="btn btn-sm mod-doc mod-doc-ordine" title="Modulo d'ordine: anteprima, poi scarica o stampa" onclick="event.stopPropagation();downloadOrderModule(null,'anteprima')">${Icons.printer(13)} Ordine</button>
            <button type="button" class="btn btn-sm mod-doc mod-doc-riep" title="Riepilogo per il cliente (senza fornitori, codici, QR e lavorazioni): anteprima, poi scarica o stampa" onclick="event.stopPropagation();downloadRiepilogoCliente(null,'anteprima')">${Icons.printer(13)} Riepilogo</button>
            <button type="button" class="btn btn-sm mod-doc mod-doc-ddt" title="Documento di trasporto" onclick="event.stopPropagation();Ddt.apri(null)">🚚 DDT</button>
          </span>`}
          ${chevron}
        </div>
      </div>
      <div id="module-body-${g}" style="display:${open?'block':'none'};padding:12px 14px;">
        ${prev ? `<div class="mod-prev-note">Preventivo: queste righe <strong>non vanno ordinate</strong> e non entrano nel totale dell'ordine finché il cliente non lo approva.</div>` : ''}
        <div class="mod-table-scroll">
          <table class="mod-table" style="width:100%;table-layout:fixed;">
            <thead>
              <tr>
                <th style="width:4%;text-align:center;" title="Merce arrivata">ARR.</th>
                <th style="width:10%;">CATALOGO</th>
                <th style="width:8%;">CODICE</th>
                <th style="width:10%;">DESCRIZIONE</th>
                <th style="width:8%;">COLORE</th>
                <th style="width:6%;">QNT</th>
                <th style="width:5%;">TG</th>
                <th style="width:8%;">PREZZO</th>
                <th style="width:8%;">TOTALE</th>
                <th style="width:5%;text-align:center;">ORD.</th>
                <th style="width:10%;" title="Lavorazione interna">INTERNA</th>
                <th style="width:8%;" title="Lavorazione esterna">ESTERNA</th>
                <th style="width:5%;text-align:center;">NEUTRO</th>
                <th style="width:5%;"></th>
              </tr>
            </thead>
            <tbody id="mod-rows-body-${g}"></tbody>
          </table>
        </div>
        <button type="button" onclick="addModRow(${g})" class="btn btn-secondary btn-sm" style="margin-top:8px;">${Icons.plus(13)} Aggiungi riga</button>
        <div style="margin-top:12px;display:flex;justify-content:flex-end;align-items:center;gap:12px;border-top:1px solid var(--border);padding-top:10px;font-size:0.82rem;">
          <span style="color:var(--text-muted);">Totale ${prev ? 'preventivo' : g ? 'integrazione' : 'modulo'}</span>
          <strong id="mod-subtotal-${g}" style="font-size:1.05rem;min-width:80px;text-align:right;">€ 0.00</strong>
        </div>
      </div>
    </div>`;
}

// Tipologia: tasti grandi col colore del tag, come le sezioni della lista Ordini (pieno quando è scelto)
function renderTagPickerChip(t) {
  const active = AppState.formTags.includes(t.name);
  return `<button type="button" class="tag-sezione of-tag ${active ? 'active' : ''}" data-tag="${escapeHtml(t.name)}" aria-pressed="${active}"
    style="--tag:${t.color};" onclick="selectTagChip('${escapeHtml(t.name)}',true)">
    <span class="tag-sezione-dot"></span><span class="tag-sezione-nome">${escapeHtml(t.name)}</span></button>`;
}

function selectTagChip(name, toggle = true) {
  if (toggle) {
    // Comportamento radio: seleziona questo, deseleziona tutti gli altri
    AppState.formTags = AppState.formTags.includes(name) ? [] : [name];
  }
  document.querySelectorAll('#of-tag-picker .of-tag').forEach(btn => {
    const active = AppState.formTags.includes(btn.dataset.tag);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active);
  });
  const costi = document.getElementById('of-lav-costi');
  if (costi) costi.innerHTML = ofLavCostiHtml();
}

// ── Form ordine: cliente con suggerimenti, lavorazione, saldo ──

const ofNorm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const ofMatchClient = (name) => TCFactory.getClients().find(c => ofNorm(TCFactory.clientName(c)) === ofNorm(name)) || null;

function ofClientInput(value, onFocus = false) {
  const list = document.getElementById('of-client-suggest');
  const input = document.getElementById('of-nome');
  if (!list || !input) return;
  const q = ofNorm(value);
  if (!onFocus) {
    // Scrivendo si scollega il cliente, a meno che il nome non coincida
    const linked = AppState.formClientId ? TCFactory.getClient(AppState.formClientId) : null;
    if (linked && ofNorm(TCFactory.clientName(linked)) !== q) AppState.formClientId = null;
    if (!AppState.formClientId) AppState.formClientId = ofMatchClient(value)?.id || null;
    ofShowLinkedClient();
  }
  if (!q || (onFocus && AppState.formClientId)) { ofCloseSuggest(); return; }
  const matches = TCFactory.getClients()
    .map(c => ({ c, n: ofNorm(TCFactory.clientName(c)) }))
    .filter(x => x.n.includes(q))
    .sort((a, b) => (b.n.startsWith(q) - a.n.startsWith(q)) || a.n.localeCompare(b.n, 'it'))
    .slice(0, 6);
  const exact = matches.some(x => x.n === q);
  list.innerHTML = matches.map(({ c }, i) => `
      <li role="option" id="of-sug-${i}" data-id="${c.id}" onmousedown="event.preventDefault();ofPickClient('${c.id}')">
        <span class="client-avatar sm">${escapeHtml((TCFactory.clientName(c)[0] || '?').toUpperCase())}</span>
        <span>${escapeHtml(TCFactory.clientName(c))}</span>${c.citta ? `<small>${escapeHtml(c.citta)}</small>` : ''}
      </li>`).join('')
    + (exact ? '' : `<li role="option" class="of-sug-new" data-new="1" onmousedown="event.preventDefault();ofNewClient()">${Icons.plus(13)} Crea cliente «${escapeHtml(value.trim())}»</li>`);
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  list.dataset.active = '-1';
}

function ofCloseSuggest() {
  const list = document.getElementById('of-client-suggest');
  if (list) { list.hidden = true; list.innerHTML = ''; }
  document.getElementById('of-nome')?.setAttribute('aria-expanded', 'false');
}

function ofClientKey(e) {
  const list = document.getElementById('of-client-suggest');
  if (!list || list.hidden) return;
  const items = [...list.querySelectorAll('li')];
  let i = parseInt(list.dataset.active, 10);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    i = e.key === 'ArrowDown' ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
    list.dataset.active = i;
    items.forEach((li, k) => li.classList.toggle('active', k === i));
    items[i]?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && i >= 0 && items[i]) {
    e.preventDefault();
    items[i].dataset.new ? ofNewClient() : ofPickClient(items[i].dataset.id);
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    ofCloseSuggest();
  }
}

function ofPickClient(id) {
  const c = TCFactory.getClient(id);
  if (!c) return;
  AppState.formClientId = id;
  const input = document.getElementById('of-nome');
  if (input) input.value = ofUpper(TCFactory.clientName(c));
  ofCloseSuggest();
  ofShowLinkedClient();
}

function ofNewClient() {
  const name = document.getElementById('of-nome')?.value?.trim() || '';
  ofCloseSuggest();
  openClientForm(null, (c) => ofPickClient(c.id), name);
}

function ofShowLinkedClient() {
  const el = document.getElementById('of-client-linked');
  if (!el) return;
  const c = AppState.formClientId ? TCFactory.getClient(AppState.formClientId) : null;
  el.innerHTML = c ? `${Icons.check ? Icons.check(12) : '✓'} Cliente in anagrafica` : '';
  el.classList.toggle('on', !!c);
}

// Interna ed Esterna si possono spuntare entrambe (almeno una).
// Con entrambe: le righe con una lavorazione esterna vanno in Esterne, il resto si fa in casa.
// Neutro si sceglie solo da solo: esclude Interna ed Esterna (e viceversa).
function ofToggleLav(which) {
  if (which === 'neutro') {
    AppState.formLavNeutro = !AppState.formLavNeutro;
    if (AppState.formLavNeutro) { AppState.formLavInterna = false; AppState.formLavEsterna = false; }
    else AppState.formLavInterna = true;
    return ofRenderLav();
  }
  const key = which === 'esterna' ? 'formLavEsterna' : 'formLavInterna';
  const other = which === 'esterna' ? 'formLavInterna' : 'formLavEsterna';
  AppState[key] = !AppState[key];
  if (AppState[key]) AppState.formLavNeutro = false;
  // Spegnendo Interna / Esterna si tolgono anche le sue lavorazioni spuntate
  else if (AppState.formLavTipi) AppState.formLavTipi[which === 'esterna' ? 'esterne' : 'interne'] = [];
  if (!AppState[key] && !AppState[other] && !AppState.formLavNeutro) AppState[other] = true;   // mai nessuna
  ofRenderLav();
}
function ofSetLav(esterna) {
  if (esterna) AppState.formLavEsterna = true; else AppState.formLavInterna = true;
  AppState.formLavNeutro = false;
  ofRenderLav();
}
function ofRenderLav() {
  document.querySelectorAll('.of-lav button').forEach(b => {
    const on = { esterna: AppState.formLavEsterna, interna: AppState.formLavInterna, neutro: AppState.formLavNeutro }[b.dataset.lav];
    b.classList.toggle('active', !!on);
    b.setAttribute('aria-pressed', !!on);
  });
  const tipi = document.getElementById('of-lav-tipi');
  if (tipi) tipi.innerHTML = ofLavTipiHtml();
}

// Tipi di lavorazione dell'ordine: righe INTERNA e ESTERNA sempre visibili (tranne Neutro) con le
// loro lavorazioni; spuntarne una accende Interna / Esterna. Smistano l'ordine nelle schede
// (Interne → UV, Laser, Stampa, DTF; Esterne → per tipo) anche senza modulo d'ordine.
function ofLavTipiHtml() {
  const group = (kind, label, on) => {
    const list = getLav(kind), sel = AppState.formLavTipi?.[kind] || [];
    const gone = sel.filter(id => !list.some(l => l.id === id)).map(id => ({ id, nome: '(eliminata)' }));
    return `
      <div class="of-lav-tipi-row ${on ? '' : 'off'}" role="group" aria-label="Lavorazioni ${label.toLowerCase()}">
        <span class="of-lav-tipi-label">${label}</span>
        ${[...list, ...gone].map(l => `
          <label class="of-lav-tipo">
            <input type="checkbox" ${sel.includes(l.id) ? 'checked' : ''} onchange="ofToggleLavTipo('${kind}', '${escapeHtml(l.id)}', this.checked)">
            <span>${escapeHtml(l.nome)}</span>
          </label>`).join('')
        || `<span class="of-lav-tipi-empty">Nessun tipo: aggiungili in Impostazioni → Lavorazioni</span>`}
      </div>`;
  };
  if (AppState.formLavNeutro) return '';
  // Costo della lavorazione esterna: diverso ogni volta, si scrive sull'ordine (conta nel margine)
  const costo = AppState.formLavEsterna ? `
      <label class="of-lav-costo" for="of-costo-esterne"><span>Costo lavorazione esterna <small class="od-muted">senza IVA</small></span>
        <span class="of-money-input small"><span>€</span><input id="of-costo-esterne" type="number" step="0.01" min="0" inputmode="decimal"
          value="${escapeHtml(String(AppState.formCostoEsterne ?? ''))}" placeholder="0,00" oninput="AppState.formCostoEsterne = this.value"></span></label>` : '';
  return group('interne', 'INTERNA', AppState.formLavInterna) + group('esterne', 'ESTERNA', AppState.formLavEsterna) + costo;
}
// Dati per la redditività dell'ordine: imbustato (solo Salvatore) ed errori (ordine già creato)
function ofLavCostiHtml() {
  const err = AppState.formErrori || {};
  const campo = (id, label, k, passo) => `
      <label class="of-lav-costo" for="${id}"><span>${label}</span>
        <span class="of-money-input small"><input id="${id}" type="number" step="${passo}" min="0" inputmode="decimal"
          value="${escapeHtml(String(err[k] ?? ''))}" placeholder="0" oninput="AppState.formErrori.${k} = this.value"></span></label>`;
  return (AppState.formTags.includes('Salvatore') ? `
      <label class="of-lav-tipo"><input type="checkbox" id="of-imbustato" ${AppState.formImbustato ? 'checked' : ''}
        onchange="AppState.formImbustato = this.checked"><span>Imbustato</span></label>` : '')
    + (AppState.formEditOrder ? campo('of-err-dtf', 'DTF ristampato (metri)', 'dtf_m', '0.01') + campo('of-err-capi', 'Capi rovinati', 'capi', '1') : '');
}
// Errori da salvare: null se non ce ne sono
function ofErroriModulo() {
  const n = (v) => Math.max(0, Math.round((parseFloat(v) || 0) * 100) / 100);
  const e = { dtf_m: n(AppState.formErrori?.dtf_m), capi: Math.round(n(AppState.formErrori?.capi)) };
  return e.dtf_m || e.capi ? e : null;
}
function ofToggleLavTipo(kind, id, on) {
  const sel = AppState.formLavTipi[kind];
  const i = sel.indexOf(id);
  if (on && i < 0) sel.push(id);
  if (!on && i >= 0) sel.splice(i, 1);
  // Una lavorazione spuntata rende l'ordine interno / esterno
  if (on && !AppState[kind === 'esterne' ? 'formLavEsterna' : 'formLavInterna']) ofSetLav(kind === 'esterne');
}
// Una riga del modulo con un tipo di lavorazione spunta anche quel tipo per l'ordine
function ofAddLavTipo(kind, id) {
  if (!id || AppState.formLavTipi[kind].includes(id)) return;
  AppState.formLavTipi[kind].push(id);
  ofRenderLav();
}

// Ordini e modulo d'ordine: tutto in MAIUSCOLO, come con il blocco maiuscole attivo
const ofUpper = (v) => String(v ?? '').toLocaleUpperCase('it-IT');
// Anche prodotti e categorie prodotti si scrivono in MAIUSCOLO
const OF_UPPER_SEL = ['#order-form-modal', '#product-form-modal', '#product-cat-modal', '#supplier-form-modal']
  .map(m => `${m} input:not([type]), ${m} input[type=text], ${m} input[type=search], ${m} textarea`).join(', ');
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el.matches?.(OF_UPPER_SEL) || e.isComposing) return;
  const up = ofUpper(el.value);
  if (up === el.value) return;
  const { selectionStart: a, selectionEnd: b } = el;
  el.value = up;
  try { el.setSelectionRange(a, b); } catch {}
}, true);   // prima dei gestori dei campi, che così salvano già il maiuscolo

// URGENTE spuntato → la deadline diventa obbligatoria
function ofUrgentChange(on) {
  const dl = document.getElementById('of-deadline');
  if (!dl) return;
  dl.required = on;
  dl.setAttribute('aria-required', on);
  document.getElementById('of-deadline-req').hidden = !on;
  if (on && !dl.value) { dl.focus(); try { dl.showPicker?.(); } catch {} }
  ofCheckDeadline();
}
function ofCheckDeadline(show = false) {
  const dl = document.getElementById('of-deadline'), msg = document.getElementById('of-deadline-msg');
  if (!dl || !msg) return true;
  const missing = !!document.getElementById('of-urgent')?.checked && !dl.value;
  const visible = missing && (show || dl.classList.contains('invalid') || document.activeElement !== dl);
  dl.classList.toggle('invalid', visible);
  dl.setAttribute('aria-invalid', visible);
  msg.textContent = visible ? 'Obbligatoria per gli ordini urgenti' : '';
  return !missing;
}

function ofUpdateSaldo() {
  const el = document.getElementById('of-saldo');
  if (!el) return;
  const importo = parseFloat(document.getElementById('of-importo')?.value) || 0;
  const acconto = parseFloat(document.getElementById('of-acconto')?.value) || 0;
  const saldo = importo - acconto;
  el.textContent = '€ ' + saldo.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  el.classList.toggle('due', saldo > 0.005);
  el.classList.toggle('paid', importo > 0 && saldo <= 0.005);
}


// Allegati dell'ordine per categoria (in files: categoria 'modulo', 'bozza' o 'pagamento', senza = altri allegati)
const ofFileRiga = (f, onRemove, icona, extra = '') => `
    <div class="of-file-riga">
      <span aria-hidden="true">${icona || (f.type?.startsWith('image/') ? '🖼' : '📄')}</span>
      <span class="of-file-nome">${escapeHtml(f.name)}</span>
      <span class="of-file-kb">${(f.size/1024).toFixed(0)} KB</span>
      <button type="button" class="btn-icon" onclick="${onRemove}" aria-label="Togli ${escapeHtml(f.name)}" style="color:var(--priority-urgent);">${Icons.x(13)}</button>
      ${extra}
    </div>`;
function renderFormFilesList() {
  const liste = { 'of-modulo-list': 'modulo', 'of-bozze-list': 'bozza', 'of-pagamento-list': 'pagamento', 'of-files-list': '' };
  for (const [id, cat] of Object.entries(liste)) {
    const c = document.getElementById(id);
    if (!c) continue;
    c.innerHTML = AppState.formFiles.map((f, i) => (f.categoria || '') === cat ? ofFileRiga(f, `removeFormFile(${i})`, '', cat ? '' : trBtnFile(f, i)) : '').join('');
  }
  trTastoModulo();
}

function removeFormFile(i) {
  AppState.formFiles.splice(i, 1);
  renderFormFilesList();
}

// Prodotto dell'anagrafica per una riga letta: lo stesso codice può essere di un altro fornitore
// (B050 è un cappellino TopTex e un calendario Silan), quindi se il fornitore scritto è un altro non vale
function ofProdottoLetto(codice, fornitore) {
  const n = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const c = n(codice), f = n(fornitore);
  if (!c) return null;
  const stessi = TCFactory._products.filter(p => n(p.codice) === c);
  const noto = f && TCFactory._suppliers.some(s => n(s.nome) === f);
  return noto ? stessi.find(p => n(TCFactory.supplierName(p.fornitore_id)) === f) || null : stessi[0] || null;
}

// Campi e righe letti da "Compila da file" (js/ordine-da-file.js)
// tieni: ordine già creato, cliente e date che ci sono non si toccano
// rivisto: righe già controllate a mano nella trascrizione, valgono come sono scritte
function ofApplyFileOrder(o, { tieni = false, rivisto = false } = {}) {
  const text = (v) => String(v ?? '').trim();
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(text(v));
  const set = (id, v) => { const el = document.getElementById(id); if (el && text(v)) el.value = text(v); };

  const pieno = (id) => tieni && !!text(document.getElementById(id)?.value);
  if (text(o.cliente) && !pieno('of-nome')) {
    const c = ofMatchClient(o.cliente);
    if (c) ofPickClient(c.id);
    else { set('of-nome', ofUpper(o.cliente)); AppState.formClientId = null; ofShowLinkedClient(); }
  }
  if (!text(document.getElementById('of-descrizione')?.value)) set('of-descrizione', o.descrizione);
  if (isDate(o.data_ordine) && !pieno('of-data')) set('of-data', o.data_ordine);
  if (isDate(o.deadline) && !pieno('of-deadline')) set('of-deadline', o.deadline);
  const urgent = document.getElementById('of-urgent');
  if (o.urgente && urgent && !urgent.checked) { urgent.checked = true; ofUrgentChange(true); }
  ofCheckDeadline();
  if (text(o.note)) {
    const notes = document.getElementById('of-notes');
    if (notes) notes.value = [text(notes.value), text(o.note)].filter(Boolean).join('\n');
  }

  // Righe nel modulo d'ordine: le righe vuote lasciano il posto a quelle lette
  const rows = (Array.isArray(o.righe) ? o.righe : []).map(r => {
    const row = { catalogo: text(r.catalogo), codice: text(r.codice), descrizione: text(r.descrizione), colore: text(r.colore),
      qnt: Number(r.qnt) > 0 ? Number(r.qnt) : '', tg: text(r.tg), prezzo: Number(r.prezzo) > 0 ? Number(r.prezzo) : '',
      ordinato: false, interna: lavIdByName('interne', r.interna), esterna: lavIdByName('esterne', r.esterna), lavEsterna: false, neutro: false };
    row.neutro = r.neutro === true && !row.interna && !row.esterna;
    const p = ofProdottoLetto(row.codice, row.catalogo);
    if (p) {
      row.productId = p.id;
      row.codice = p.codice;
      row.catalogo = TCFactory.supplierName(p.fornitore_id) || row.catalogo;
      row.descrizione = (rivisto && row.descrizione) || p.descrizione || row.descrizione;
      if (row.prezzo === '' && p.prezzo !== null && p.prezzo !== undefined) row.prezzo = p.prezzo;
    }
    return row;
  }).filter(r => r.catalogo || r.codice || r.descrizione || r.qnt);
  AppState.formPhotoCodes.push(...rows.filter(r => r.codice && !r.productId).map(r => ofNorm(r.codice)));
  if (rows.length) {
    AppState.formModuleRows = AppState.formModuleRows
      .filter(r => r.catalogo || r.codice || r.descrizione || r.qnt || r.prezzo || modGroup(r) > 0);
    const firstInteg = AppState.formModuleRows.findIndex(r => modGroup(r) > 0);
    AppState.formModuleRows.splice(firstInteg < 0 ? AppState.formModuleRows.length : firstInteg, 0, ...rows);
    AppState.formModuleClosed = AppState.formModuleClosed.filter(g => g !== 0);
    // Lavorazioni lette: come sceglierle dalla tendina della riga (accendono Interna / Esterna dell'ordine)
    rows.forEach(r => {
      const i = AppState.formModuleRows.indexOf(r);
      if (r.interna) storeModInterna(i, r.interna);
      if (r.esterna) storeModEsterna(i, r.esterna);
    });
    // «St» sul foglio: stampa in casa, il tipo (DTF, plotter…) lo sceglie chi salva
    if (!AppState.formLavInterna && (o.righe || []).some(r => r.stampa && !text(r.interna) && !text(r.esterna))) ofSetLav(false);
    renderModuleRows();
  }
  return rows.length;
}

// ── Modulo d'ordine ──────────────────────────

function renderModuleRows() {
  const wrap = document.getElementById('of-modules');
  if (!wrap) return;
  modProductDatalist();
  const rowHtml = (r, i) => {
    const tot = (parseFloat(r.qnt)||0) * (parseFloat(r.prezzo)||0);
    const prod = modProductByCode(r.codice);
    const prevRiga = AppState.formPrevGroups.includes(modGroup(r));
    return `<tr class="mod-riga">
      <td class="mr-arr" data-l="Arrivata" style="text-align:center;">${prevRiga ? '' : `<button type="button" class="mod-arr ${r.arrivo ? 'is-on' : ''}" aria-label="Merce arrivata"
        title="${escapeHtml(r.arrivo ? arrivoTesto(r.arrivo) + ' — clic per toglierlo' : 'Segna arrivato')}" onclick="storeModArrivo(${i},this)">${Icons.package(13)}</button>`}</td>
      <td class="mr-cat" data-l="Catalogo"><input class="mod-input" value="${escapeHtml(r.catalogo||'')}" oninput="storeMod(${i},'catalogo',this.value)"></td>
      <td class="mr-cod" data-l="Codice"><input id="mod-codice-${i}" class="mod-input" list="mod-prod-list" autocomplete="off" value="${escapeHtml(r.codice||'')}" oninput="modCodiceInput(${i},this.value)"></td>
      <td class="mr-desc" data-l="Descrizione"><input class="mod-input" value="${escapeHtml(r.descrizione||'')}" oninput="storeMod(${i},'descrizione',this.value)"></td>
      <td class="mr-col" data-l="Colore">${modVariantField(i, r, 'colore', prod && prod.colori)}</td>
      <td class="mr-qnt" data-l="Q.tà"><input class="mod-input mod-num" type="number" inputmode="numeric" min="0" value="${r.qnt||''}" oninput="storeMod(${i},'qnt',this.value);calcModRow(${i})"></td>
      <td class="mr-tg" data-l="Taglia">${modVariantField(i, r, 'tg', prod && prod.taglie, 'mod-sm')}</td>
      <td class="mr-prezzo" data-l="Prezzo"><input class="mod-input mod-num" type="number" inputmode="decimal" min="0" step="0.01" value="${r.prezzo||''}" oninput="storeMod(${i},'prezzo',this.value);calcModRow(${i})"></td>
      <td class="mr-tot" data-l="Totale"><span id="mod-tot-${i}" class="mod-calc">${tot>0 ? '€ '+tot.toFixed(2) : ''}</span></td>
      <td class="mr-ord" data-l="Ordinato" style="text-align:center;">${AppState.formPrevGroups.includes(modGroup(r))
        ? `<input type="checkbox" disabled title="Preventivo: non ordinare fino all'approvazione" aria-label="Non ordinabile: preventivo">`
        : `<input type="checkbox" ${r.ordinato?'checked':''} onchange="storeMod(${i},'ordinato',this.checked)">`}</td>
      <td class="mr-int" data-l="Interna"><select class="mod-input mod-esterna" aria-label="Lavorazione interna" onchange="storeModInterna(${i},this.value)">${modInternaOptions(r)}</select></td>
      <td class="mr-est" data-l="Esterna"><select class="mod-input mod-esterna" aria-label="Lavorazione esterna" onchange="storeModEsterna(${i},this.value)">${modEsternaOptions(r)}</select></td>
      <td class="mr-neu" data-l="Neutro" style="text-align:center;"><input type="checkbox" title="Neutro" ${r.neutro?'checked':''} onchange="storeMod(${i},'neutro',this.checked)"></td>
      <td class="mr-az" style="display:flex;gap:3px;">
        <button type="button" class="btn-icon" onclick="copyModRow(${i})" title="Copia riga" aria-label="Copia riga">${Icons.copy ? Icons.copy(12) : '⧉'}</button>
        <button type="button" class="btn-icon" style="color:var(--priority-urgent);" onclick="removeModRow(${i})" title="Elimina riga" aria-label="Elimina riga">${Icons.x(12)}</button>
      </td>
    </tr>`;
  };
  const indexed = AppState.formModuleRows.map((r, i) => ({ r, i }));
  const groups = Array.from({ length: AppState.formModuleCount }, (_, g) => g);
  wrap.innerHTML = groups.map(modPanelHtml).join('');
  groups.forEach(g => {
    document.getElementById(`mod-rows-body-${g}`).innerHTML =
      indexed.filter(x => modGroup(x.r) === g).map(x => rowHtml(x.r, x.i)).join('');
  });
  updateModuleTotals();
}

// ── Prodotti nel modulo d'ordine ──
// Il codice suggerisce i prodotti in anagrafica; scelto un prodotto si compilano
// catalogo (fornitore), descrizione e prezzo, mentre colore e taglia diventano menu.
const modProductByCode = (codice) => {
  const c = String(codice || '').trim().toLowerCase();
  return c ? TCFactory._products.find(p => (p.codice || '').trim().toLowerCase() === c) || null : null;
};
const modSplitList = (s) => String(s || '').split(',').map(x => x.trim()).filter(Boolean);

function modProductDatalist() {
  let dl = document.getElementById('mod-prod-list');
  if (!dl) { dl = document.createElement('datalist'); dl.id = 'mod-prod-list'; document.getElementById('order-form-modal')?.appendChild(dl); }
  dl.innerHTML = TCFactory.getProducts().filter(p => p.attivo && p.codice).map(p =>
    `<option value="${escapeHtml(p.codice)}" label="${escapeHtml([p.descrizione, TCFactory.supplierName(p.fornitore_id)].filter(Boolean).join(' · '))}"></option>`).join('');
}

// Colore / taglia: si scrive e si sceglie tra le varianti del prodotto
// (senza prodotto, tra quelle di tutta l'anagrafica). Per il colore valgono
// anche i sinonimi: «nero» trova BLACK o «036 Black»; si perdonano gli errori di battitura.
function modVariantField(i, r, field, list, cls = '') {
  const cur = r[field] || '';
  return `<input class="mod-input mod-variant ${cls}" autocomplete="off" value="${escapeHtml(cur)}"
    aria-label="${field === 'tg' ? 'Taglia' : 'Colore'}" role="combobox" aria-autocomplete="list" aria-controls="mod-var-suggest"
    oninput="modVarInput(${i},'${field}',this)" onfocus="modVarInput(${i},'${field}',this,true)"
    onkeydown="modVarKey(event,${i},'${field}',this)" onblur="modVarCommit(${i},'${field}',this)">`;
}

const modVarNorm = (s) => typeof imgNorm === 'function' ? imgNorm(s) : String(s || '').toLowerCase().trim();

// Distanza tra due parole (lettere da cambiare, aggiungere, togliere o scambiare)
function modLev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

// Colori equivalenti (italiano / inglese / varianti di scrittura): suggerimenti del colore nel modulo d'ordine
const COLORI_EQUIVALENTI = [
  ['nero', 'nera', 'black', 'noir'],
  ['bianco', 'bianca', 'white', 'blanc', 'blank white'],
  ['grigio', 'grey', 'gray'],
  ['grigio scuro', 'dark grey', 'dark gray', 'antracite', 'anthracite', 'charcoal'],
  ['grigio chiaro', 'light grey', 'light gray'],
  ['grigio melange', 'grey melange', 'gray melange', 'heather grey', 'sport grey', 'melange'],
  ['blu', 'blue'],
  ['navy', 'blu navy', 'navy blue', 'blu notte', 'light navy'],
  ['royal', 'blu royal', 'royal blue', 'blu reale'],
  ['azzurro', 'celeste', 'light blue', 'sky blue', 'sky'],
  ['rosso', 'rossa', 'red'],
  ['bordeaux', 'bordo', 'burgundy', 'maroon', 'wine'],
  ['verde', 'green'],
  ['verde militare', 'army', 'military green', 'army green'],
  ['oliva', 'olive', 'verde oliva'],
  ['verde bottiglia', 'bottle green', 'forest green'],
  ['giallo', 'gialla', 'yellow'],
  ['arancione', 'arancio', 'orange'],
  ['rosa', 'pink'],
  ['fucsia', 'fuchsia'],
  ['viola', 'purple'],
  ['lilla', 'lilac', 'liliac', 'lavanda', 'lavender'],
  ['marrone', 'brown', 'chocolate', 'cioccolato'],
  ['beige', 'sand', 'sabbia'],
  ['kaki', 'khaki'],
  ['panna', 'off white', 'ecru', 'natural', 'naturale', 'crema', 'cream'],
  ['turchese', 'turquoise'],
];

// Quanto una variante somiglia a quanto scritto (0 = per niente)
function modVarScore(q, o, field) {
  const n = modVarNorm(o), t = ` ${n} `;
  if (n === q) return 1000;
  if (n.startsWith(q)) return 900 - n.length;
  if (t.includes(` ${q}`)) return 800 - n.length;
  if (n.includes(q)) return 700 - n.length;
  const words = new Set(n.split(' '));
  if (field === 'colore') {
    let syn = 0;
    for (const g of COLORI_EQUIVALENTI) {
      if (!g.some(x => t.includes(` ${x} `))) continue;
      g.forEach(x => { words.add(x); if (x.startsWith(q)) syn = Math.max(syn, x.length); });
    }
    if (syn) return 600 + syn - n.length;
  }
  // Errori di battitura: confronto con l'inizio di ogni parola
  const max = Math.max(1, Math.floor(q.length / 3));
  let best = Infinity;
  for (const w of words) best = Math.min(best, modLev(q, w), modLev(q, w.slice(0, q.length)));
  return q.length >= 2 && best <= max ? 300 - best * 50 - n.length : 0;
}

// Varianti ordinate per somiglianza; se nessuna somiglia, tutte (ordine originale)
function modVarMatches(query, opts, field, onlyHits = false) {
  const q = modVarNorm(query);
  if (!q) return opts;
  const hits = opts.map(o => ({ o, s: modVarScore(q, o, field) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).map(x => x.o);
  return hits.length || onlyHits ? hits : opts;
}

// Varianti del prodotto; senza prodotto, quelle di tutti i prodotti più i nomi comuni
const MOD_TAGLIE = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL', 'TU'];
function modVarOpts(i, field) {
  const key = field === 'tg' ? 'taglie' : 'colori';
  const p = modProductByCode(AppState.formModuleRows[i]?.codice);
  const own = modSplitList(p && p[key]);
  if (own.length) return own;
  const all = TCFactory.getProducts().flatMap(x => modSplitList(x[key]));
  if (field === 'tg') all.push(...MOD_TAGLIE);
  else all.push(...COLORI_EQUIVALENTI.map(g => g[0].toUpperCase()));
  const seen = new Set();
  return all.filter(x => { const k = x.toLowerCase(); return seen.has(k) ? false : seen.add(k); });
}

function modVarInput(i, field, input, onFocus = false) {
  if (!onFocus) storeMod(i, field, input.value);
  const opts = modVarOpts(i, field);
  const isExact = opts.some(o => o.toLowerCase() === input.value.trim().toLowerCase());
  const matches = (onFocus || isExact ? opts : modVarMatches(input.value, opts, field)).slice(0, 12);
  let list = document.getElementById('mod-var-suggest');
  if (!list) {
    list = document.createElement('ul');
    list.id = 'mod-var-suggest'; list.className = 'of-suggest mod-var-suggest'; list.setAttribute('role', 'listbox');
    document.body.appendChild(list);
  }
  if (!matches.length) { modVarClose(); return; }
  const cur = input.value.trim().toLowerCase();
  list.innerHTML = matches.map(o => `<li role="option" data-value="${escapeHtml(o)}" class="${o.toLowerCase() === cur ? 'active' : ''}"
    onmousedown="event.preventDefault();modVarPick(${i},'${field}',this.dataset.value)">${escapeHtml(o)}</li>`).join('');
  // Scrivendo, la prima variante è già evidenziata: Invio o Tab la scelgono
  let active = matches.findIndex(o => o.toLowerCase() === cur);
  if (active < 0 && !onFocus && cur && modVarMatches(input.value, opts, field, true).length) { active = 0; list.firstElementChild.classList.add('active'); }
  list.dataset.active = active;
  const rc = input.getBoundingClientRect();
  Object.assign(list.style, { top: `${rc.bottom + 4}px`, left: `${rc.left}px`, minWidth: `${Math.max(rc.width, 160)}px` });
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  list.children[active]?.scrollIntoView({ block: 'nearest' });
}

function modVarClose() {
  const list = document.getElementById('mod-var-suggest');
  if (list) { list.hidden = true; list.innerHTML = ''; }
}
// Il menu è fisso sullo schermo: scorrendo il modulo si chiude
document.addEventListener('scroll', (e) => { if (!e.target.closest?.('#mod-var-suggest')) modVarClose(); }, true);

function modVarKey(e, i, field, input) {
  const list = document.getElementById('mod-var-suggest');
  if (!list || list.hidden) return;
  const items = [...list.querySelectorAll('li')];
  let k = parseInt(list.dataset.active, 10);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    k = e.key === 'ArrowDown' ? Math.min(items.length - 1, k + 1) : Math.max(0, k - 1);
    list.dataset.active = k;
    items.forEach((li, n) => li.classList.toggle('active', n === k));
    items[k]?.scrollIntoView({ block: 'nearest' });
  } else if ((e.key === 'Enter' || e.key === 'Tab') && k >= 0 && items[k]) {
    if (e.key === 'Enter') e.preventDefault();
    input.value = items[k].dataset.value;
    storeMod(i, field, input.value);
    modVarClose();
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    modVarClose();
  }
}

function modVarPick(i, field, value) {
  storeMod(i, field, value);
  const input = document.activeElement;
  if (input?.classList.contains('mod-variant')) input.value = value;
  modVarClose();
}

// Uscendo dal campo, quanto scritto diventa la variante più vicina
function modVarCommit(i, field, input) {
  modVarClose();
  const v = input.value.trim();
  const opts = modVarOpts(i, field);
  if (!v || opts.some(o => o.toLowerCase() === v.toLowerCase())) return;
  const best = modVarMatches(v, opts, field, true)[0];
  if (best) { input.value = best; storeMod(i, field, best); }
}

function modCodiceInput(i, value) {
  const r = AppState.formModuleRows[i];
  if (!r) return;
  r.codice = value;
  const p = modProductByCode(value);
  if (!p || r.productId === p.id) { if (!p) r.productId = null; return; }
  // Prodotto riconosciuto: compila tutto tranne colore, quantità e taglia
  r.productId = p.id;
  r.catalogo = TCFactory.supplierName(p.fornitore_id) || r.catalogo || '';
  r.descrizione = p.descrizione || r.descrizione || '';
  if (p.prezzo !== null && p.prezzo !== undefined) r.prezzo = p.prezzo;
  const okColore = modSplitList(p.colori).some(c => c.toLowerCase() === String(r.colore || '').toLowerCase());
  const okTg = modSplitList(p.taglie).some(t => t.toLowerCase() === String(r.tg || '').toLowerCase());
  if (!okColore) r.colore = '';
  if (!okTg) r.tg = '';
  renderModuleRows();
  const el = document.getElementById(`mod-codice-${i}`);
  if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}

function copyModRow(i) {
  const row = { ...AppState.formModuleRows[i] };
  delete row.spunta;   // la copia parte senza evidenziazione
  delete row.arrivo;   // e non ancora arrivata
  row.ordinato = false;   // né ordinata
  AppState.formModuleRows.splice(i + 1, 0, row);
  renderModuleRows();
}

function storeMod(i, field, value) {
  if (!AppState.formModuleRows[i]) return;
  const textFields = ['catalogo','codice','descrizione','colore','tg'];
  AppState.formModuleRows[i][field] = textFields.includes(field) ? value : (['ordinato','lavEsterna','neutro'].includes(field) ? value : (parseFloat(value) || ''));
}
// Arrivo dal form: si salva con l'ordine (con data e chi), poi la fase Merce si allinea (syncMerceArrivo)
function storeModArrivo(i, btn) {
  const r = AppState.formModuleRows[i];
  if (!r) return;
  if (r.arrivo) delete r.arrivo; else r.arrivo = { at: new Date().toISOString(), da: TCAuth.getNickname() };
  btn.classList.toggle('is-on', !!r.arrivo);
  btn.title = r.arrivo ? arrivoTesto(r.arrivo) + ' — clic per toglierlo' : 'Segna arrivato';
}
function calcModRow(i) {
  const r = AppState.formModuleRows[i] || {};
  const tot = (parseFloat(r.qnt)||0) * (parseFloat(r.prezzo)||0);
  const el = document.getElementById(`mod-tot-${i}`);
  if (el) el.textContent = tot > 0 ? '€ ' + tot.toFixed(2) : '';
  updateModuleTotals();
}
function updateModuleTotals() {
  // I preventivi non entrano nel totale dell'ordine
  const total   = rowsTotal(AppState.formModuleRows.filter(r => !AppState.formPrevGroups.includes(modGroup(r))));
  const acconto = parseFloat(AppState.formModuleAcconto) || 0;
  const saldo   = total - acconto;
  for (let g = 0; g < AppState.formModuleCount; g++) {
    const sub = document.getElementById(`mod-subtotal-${g}`);
    if (sub) sub.textContent = '€ ' + AppState.formModuleRows.filter(r => modGroup(r) === g)
      .reduce((s,r) => s + (parseFloat(r.qnt)||0)*(parseFloat(r.prezzo)||0), 0).toFixed(2);
  }
  const gt = document.getElementById('mod-grand-total');
  if (gt) gt.style.display = AppState.formModuleCount - AppState.formPrevGroups.length > 1 ? 'flex' : 'none';
  const et = document.getElementById('mod-total-val');
  const es = document.getElementById('mod-saldo-val');
  if (et) et.textContent = '€ ' + total.toFixed(2);
  if (es) { es.textContent = '€ ' + saldo.toFixed(2); es.style.color = saldo > 0 ? '#ef4444' : '#22c55e'; }
  // Auto-popola il campo importo se il modulo ha prezzi
  if (total > 0) {
    const importoField = document.getElementById('of-importo');
    if (importoField) importoField.value = total.toFixed(2);
  }
  ofUpdateSaldo();
}
// Riordina le righe di un modulo e unisce quelle uguali: fornitore, poi codice, colore e taglia (XS, S, M… non in ordine alfabetico).
// Le righe vuote vanno in fondo; le righe degli altri moduli restano dove sono.
function modTgRank(tg) {
  let t = String(tg || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!t) return [2, 0, ''];
  t = t.replace(/^XXXXXL$/, '5XL').replace(/^XXXXL$/, '4XL').replace(/^XXXL$/, '3XL').replace(/^2XL$/, 'XXL').replace(/^2XS$/, 'XXS');
  const i = MOD_TAGLIE.indexOf(t);
  if (i >= 0) return [1, i, ''];
  const n = parseFloat(t);                       // taglie bambino o numeriche (3/4, 116, 42…) prima delle lettere
  if (!isNaN(n)) return [0, n, t];
  return [3, 0, t];
}
// Stesso prodotto, stesso colore e stessa taglia (2XL = XXL)
function modRigaStessa(r) {
  const n = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return JSON.stringify([n(r.catalogo), n(r.codice) || n(r.descrizione), n(r.colore), modTgRank(r.tg)]);
}
// Righe uguali in una sola, con le quantità sommate (richiesta Riccardo 2026-12-29). Si uniscono solo se è uguale
// anche il resto (prezzo, ordinato, arrivato, lavorazioni, neutro, evidenziazione…): altrimenti si perderebbe un dato.
// Senza taglia o quantità la riga è ancora da completare: resta com'è.
function modUnisciRighe(righe) {
  const viste = new Map();
  let unite = 0;
  const out = [];
  righe.forEach(r => {
    const qnt = parseFloat(r.qnt) || 0;
    if (!(r.codice || r.descrizione) || !String(r.tg || '').trim() || qnt <= 0) { out.push(r); return; }
    const { qnt: _q, catalogo, codice, colore, tg, productId, arrivo, prezzo, descrizione, ...resto } = r;
    const altro = Object.keys(resto).filter(k => resto[k]).sort().map(k => [k, resto[k]]);
    const chiave = modRigaStessa(r) + JSON.stringify([ofNorm(descrizione), parseFloat(prezzo) || 0, !!arrivo, altro]);
    const prima = viste.get(chiave);
    if (!prima) { const copia = { ...r }; viste.set(chiave, copia); out.push(copia); return; }
    prima.qnt = (parseFloat(prima.qnt) || 0) + qnt;
    if (arrivo && String(arrivo.at || '') > String(prima.arrivo.at || '')) prima.arrivo = arrivo;   // vale l'ultimo arrivo
    unite++;
  });
  const complete = out.filter(r => (r.codice || r.descrizione) && String(r.tg || '').trim() && parseFloat(r.qnt) > 0);
  const diverse = complete.length - new Set(complete.map(modRigaStessa)).size;
  return { righe: out, unite, diverse };
}
function sortModRows(g) {
  const cmpTxt = (a, b) => String(a || '').trim().localeCompare(String(b || '').trim(), 'it', { numeric: true, sensitivity: 'base' });
  const vuota = (r) => !(r.catalogo || r.codice || r.descrizione || r.colore || r.tg || r.qnt);
  const cmp = (a, b) => {
    if (vuota(a) !== vuota(b)) return vuota(a) ? 1 : -1;
    const c = cmpTxt(a.catalogo, b.catalogo) || cmpTxt(a.codice, b.codice) || cmpTxt(a.colore, b.colore);
    if (c) return c;
    const ta = modTgRank(a.tg), tb = modTgRank(b.tg);
    return ta[0] - tb[0] || ta[1] - tb[1] || cmpTxt(ta[2], tb[2]);
  };
  const rows = AppState.formModuleRows;
  const pos = rows.map((r, i) => i).filter(i => modGroup(rows[i]) === g);
  if (pos.length < 2) return;
  const { righe, unite, diverse } = modUnisciRighe(pos.map(i => rows[i]));
  righe.sort(cmp);
  pos.forEach((i, k) => { rows[i] = righe[k]; });
  AppState.formModuleRows = rows.filter(Boolean);   // i posti delle righe unite
  renderModuleRows();
  const msg = [
    unite ? (unite === 1 ? '1 riga unita, quantità sommate' : `${unite} righe unite, quantità sommate`) : '',
    diverse ? `${diverse === 1 ? '1 riga uguale non unita' : `${diverse} righe uguali non unite`}: cambia un altro dato (prezzo, descrizione, ordinato, arrivo o lavorazione)` : '',
  ].filter(Boolean).join(' · ');
  if (msg) showToast(msg);
}

function addModRow(g = 0) {
  const row = { catalogo:'', codice:'', colore:'', qnt:'', tg:'', prezzo:'', ordinato:false, interna:'', esterna:'', lavEsterna:false, neutro:false };
  if (g) row.integrazione = g;
  if (AppState.formPrevGroups.includes(g)) row.preventivo = true;
  AppState.formModuleRows.push(row);
  renderModuleRows();
}
// Lavorazione interna/esterna della riga: id da Impostazioni → Lavorazioni.
// Le righe vecchie con la sola spunta valgono come "Da specificare".
// Lavorazione interna: gli ordini vecchi senza la scelta sono interni se non sono esterni
// Descrizione dell'ordine, a fianco del cliente (salvata nel modulo d'ordine)
const orderDesc = (o) => String(o?.orderModule?.descrizione || '').trim();

function isLavInterna(o) {
  if (!o) return true;
  if (TCFactory.isNeutro(o)) return false;
  const v = o.orderModule?.interna;
  return typeof v === 'boolean' ? v : !o.lavorazioneEsterna;
}
// Tipi di lavorazione spuntati nel form (Interna / Esterna), validi solo se l'ordine lo è
const orderLavInterne = (o) => isLavInterna(o) ? (o?.orderModule?.lavInterne || []) : [];
const orderLavEsterne = (o) => o?.lavorazioneEsterna && !TCFactory.isNeutro(o) ? (o?.orderModule?.lavEsterne || []) : [];
// Tipi di lavorazione dell'ordine per la lista: spuntati nel form più quelli delle righe del modulo
function orderLavTipi(o) {
  return typeof Pulsanti !== 'undefined' ? Pulsanti._perOrdine(o, 'lavTipi', () => _orderLavTipi(o)) : _orderLavTipi(o);
}
function _orderLavTipi(o) {
  const rows = orderRows(o?.orderModule?.rows);   // i preventivi non si lavorano
  const ids = {
    interne: isLavInterna(o) ? [...orderLavInterne(o), ...rows.map(r => r.interna)] : [],
    esterne: o?.lavorazioneEsterna && !TCFactory.isNeutro(o) ? [...orderLavEsterne(o), ...rows.map(r => r.esterna)] : [],
  };
  return ['interne', 'esterne'].flatMap(kind => [...new Set(ids[kind].filter(Boolean))]
    .map(id => ({ kind, id, nome: lavName(kind, id) })).filter(t => t.nome));
}
// Completamento di un tipo di lavorazione: data (o true) se fatto, altrimenti null.
// Interne: orderModule.interneFatte (come le schede UV/Laser/Stampa).
// Esterne: orderModule.esterneFatte, oppure tutte fatte se la fase "Esterna" è completata.
function lavTipoDone(o, kind, id) {
  const m = o?.orderModule || {};
  if (kind === 'interne') return m.interneFatte?.[id] || null;
  return m.esterneFatte?.[id] || (o.stages?.lavorazioneEsterna?.done ? (o.stages.lavorazioneEsterna.date || true) : null);
}
async function toggleLavTipoInline(orderId, kind, id, done) {
  try { await setLavTipo(orderId, kind, id, done); }
  catch (e) { showToast('Errore — riprova', 'error'); }
  renderApp();
}
async function setLavTipo(orderId, kind, id, done) {
  const o = TCFactory.getOrderById(orderId);
  if (!o) return;
  const today = localISODate(new Date());
  const mod = o.orderModule || { rows: [], acconto: '' };
  const changes = {};
  if (kind === 'interne') {
    const fatte = { ...(mod.interneFatte || {}) };
    if (done) fatte[id] = today; else delete fatte[id];
    changes.orderModule = { ...mod, interneFatte: fatte };
  } else {
    // La fase "Esterna" è completata quando lo sono tutti i tipi esterni dell'ordine
    const tipi = orderLavTipi(o).filter(t => t.kind === 'esterne').map(t => t.id);
    const fatte = {};
    tipi.forEach(t => { const d = lavTipoDone(o, 'esterne', t); if (d) fatte[t] = d; });
    if (done) fatte[id] = today; else delete fatte[id];
    changes.orderModule = { ...mod, esterneFatte: fatte };
    const allDone = tipi.every(t => fatte[t]);
    if (allDone !== !!o.stages?.lavorazioneEsterna?.done)
      changes.stages = { ...o.stages, lavorazioneEsterna: allDone ? { done: true, date: today } : { done: false } };
  }
  await TCFactory.updateOrder(orderId, changes);
  TCFactory._log(`${done ? '✓' : '☐'} ${lavName(kind, id) || id}`, orderId, o.nome, { [kind === 'interne' ? 'interna' : 'esterna']: id, done });
}

function modRowEsterna(r, legacy = '✓') {
  if (r?.esterna) return lavEsternaName(r.esterna) || 'Esterna';
  return r?.lavEsterna ? legacy : '';
}
// Colonna "Lavorazione" del modulo stampato: solo il tipo (es. UV, RICAMO) oppure NEUTRO
function modRowLav(r) {
  if (r?.neutro) return 'NEUTRO';
  return [modRowInterna(r), modRowEsterna(r, 'Esterna')].filter(Boolean).join(', ').toLocaleUpperCase('it-IT');
}
function modEsternaOptions(r) {
  const list = getLavEsterne();
  const known = list.some(l => l.id === r.esterna);
  return `<option value="">—</option>`
    + list.map(l => `<option value="${escapeHtml(l.id)}" ${l.id === r.esterna ? 'selected' : ''}>${escapeHtml(l.nome)}</option>`).join('')
    + (r.esterna && !known ? `<option value="${escapeHtml(r.esterna)}" selected>(eliminata)</option>` : '')
    + (!r.esterna && r.lavEsterna ? `<option value="__legacy" selected>Da specificare</option>` : '');
}
function modRowInterna(r) {
  return r?.interna ? (lavName('interne', r.interna) || 'Interna') : '';
}
function modInternaOptions(r) {
  const list = getLavInterne();
  return `<option value="">—</option>`
    + list.map(l => `<option value="${escapeHtml(l.id)}" ${l.id === r.interna ? 'selected' : ''}>${escapeHtml(l.nome)}</option>`).join('')
    + (r.interna && !list.some(l => l.id === r.interna) ? `<option value="${escapeHtml(r.interna)}" selected>(eliminata)</option>` : '');
}
function storeModInterna(i, value) {
  const r = AppState.formModuleRows[i];
  if (!r) return;
  r.interna = value;
  if (AppState.formPrevGroups.includes(modGroup(r))) return;   // preventivo: vale solo dopo l'approvazione
  // Una riga interna rende interno l'ordine
  if (value && !AppState.formLavInterna) ofSetLav(false);
  ofAddLavTipo('interne', value);
}
function storeModEsterna(i, value) {
  const r = AppState.formModuleRows[i];
  if (!r) return;
  if (value === '__legacy') return;
  r.esterna = value;
  r.lavEsterna = !!value;
  if (AppState.formPrevGroups.includes(modGroup(r))) return;   // preventivo: vale solo dopo l'approvazione
  // Una riga esterna rende esterno l'ordine
  if (value && !AppState.formLavEsterna) ofSetLav(true);
  ofAddLavTipo('esterne', value);
}

function removeModRow(i) {
  AppState.formModuleRows.splice(i, 1);
  renderModuleRows();
}

// ── Fattura ───────────────────────────────────

function renderFormInvoiceList() {
  const c = document.getElementById('of-invoice-list');
  if (!c) return;
  c.innerHTML = AppState.formInvoiceFiles.map((f, i) => ofFileRiga(f, `removeInvoiceFile(${i})`, '🧾')).join('');
}

async function handleInvoiceFiles(event) {
  const list = event.target.files;
  if (!list) return;
  for (const f of Array.from(list)) {
    try {
      let file = f;
      if (f.type.startsWith('image/') && f.size > TCFactory.MAX_FILE_BYTES) {
        showToast(`Comprimo ${f.name}…`);
        file = await compressImageIfNeeded(f);
      }
      if (file.size > TCFactory.MAX_FILE_BYTES) { showToast(`${f.name} supera 2MB`, 'error'); continue; }
      const uploaded = await TCFactory.uploadFile(file);
      AppState.formInvoiceFiles.push({ ...uploaded, name: f.name });
    } catch(e) { showToast(`Errore caricando ${f.name}`, 'error'); }
  }
  event.target.value = '';
  renderFormInvoiceList();
}

function removeInvoiceFile(i) {
  AppState.formInvoiceFiles.splice(i, 1);
  renderFormInvoiceList();
}

// ── Submit ────────────────────────────────────

// Modifica di un ordine: il form riscrive il modulo d'ordine, quindi qui si riportano le spunte
// "fatto" delle lavorazioni (interneFatte / esterneFatte) solo per i tipi che restano. Una lavorazione
// aggiunta parte sempre da NON fatta, anche se la fase "Esterna" generica era già completata.
function ofKeepLavFatte(old, payload) {
  const oldMod = old.orderModule || {};
  const prima = orderLavTipi(old);
  const dopo = orderLavTipi({ ...old, ...payload });
  const cEra = (t) => prima.some(x => x.kind === t.kind && x.id === t.id);
  const interneFatte = {}, esterneFatte = {};
  dopo.forEach(t => {
    if (!cEra(t)) return;
    const d = lavTipoDone(old, t.kind, t.id);
    if (d) (t.kind === 'interne' ? interneFatte : esterneFatte)[t.id] = d;
  });
  payload.orderModule = { ...oldMod, ...payload.orderModule, interneFatte, esterneFatte };
  const stages = { ...old.stages };
  let cambiate = false;
  // Fase "Esterna": completata solo se lo sono tutti i tipi esterni rimasti
  const est = dopo.filter(t => t.kind === 'esterne');
  if (est.length) {
    const tutte = est.every(t => esterneFatte[t.id]);
    if (tutte !== !!old.stages?.lavorazioneEsterna?.done) {
      stages.lavorazioneEsterna = tutte ? { done: true, date: localISODate(new Date()) } : { done: false };
      cambiate = true;
    }
  }
  // DTF: la spunta è la fase dtfPronti dell'ordine; se il DTF viene aggiunto ora parte da non fatto
  // (una vecchia spunta, es. "Stampato" dalla pagina DTF, non deve valere per la lavorazione nuova)
  const dtf = typeof interneLavId === 'function' ? interneLavId('interno') : 'li-dtf';
  const dtfNuovo = dopo.some(t => t.kind === 'interne' && t.id === dtf) && !prima.some(t => t.kind === 'interne' && t.id === dtf);
  if (dtfNuovo && old.stages?.dtfPronti?.done) { stages.dtfPronti = { done: false }; cambiate = true; }
  const dtfP = typeof Pulsanti !== 'undefined' ? Pulsanti.byStage('dtfPronti') : null;
  if (dtfNuovo && dtfP && stages[Pulsanti.mezzoKey(dtfP)]) { delete stages[Pulsanti.mezzoKey(dtfP)]; cambiate = true; }
  if (cambiate) payload.stages = stages;
}

// Testo del tasto principale: una bozza si «crea» come un ordine nuovo
function ofTestoSalva() {
  const o = AppState.formEditOrder;
  return o && !TCFactory.isBozza(o) ? 'Salva modifiche' : 'Crea ordine';
}
// L'ordine ha almeno una lavorazione (spuntata nel form o su una riga del modulo), oppure è Neutro
function ofHaLavorazione() {
  if (AppState.formLavNeutro) return true;
  const t = AppState.formLavTipi || {};
  if ((AppState.formLavInterna && t.interne?.length) || (AppState.formLavEsterna && t.esterne?.length)) return true;
  return AppState.formModuleRows.some(r => !isPrevRow(r) && (r.interna || r.esterna));
}

// Popup «Scegli la lavorazione»: si sceglie qui (come nel form) oppure si salva comunque
function ofPopupLavorazione() {
  return new Promise(resolve => {
    const velo = document.createElement('div');
    velo.className = 'lavpop-velo';
    const tessere = (kind) => getLav(kind).map(l => {
      const on = (AppState.formLavTipi?.[kind] || []).includes(l.id);
      return `<button type="button" class="lavpop-tessera ${kind} ${on ? 'on' : ''}" aria-pressed="${on}" data-kind="${kind}" data-id="${escapeHtml(l.id)}">${escapeHtml(l.nome)}</button>`;
    }).join('') || '<span class="lavpop-vuoto">Nessuna: aggiungile in Impostazioni → Lavorazioni</span>';
    const disegna = () => {
      const scelte = ofHaLavorazione();
      velo.innerHTML = `
        <div class="lavpop" role="dialog" aria-modal="true" aria-labelledby="lavpop-titolo">
          <div class="lavpop-ico">${Icons.attenzione(26)}</div>
          <h3 id="lavpop-titolo">Scegli la lavorazione</h3>
          <p>Questo ordine non ha nessuna lavorazione. Sceglierne una o più lo manda nelle schede giuste (DTF, Interne, Esterne).</p>
          <div class="lavpop-gruppo"><span class="lavpop-etichetta interne">Interna</span><div class="lavpop-tessere">${tessere('interne')}</div></div>
          <div class="lavpop-gruppo"><span class="lavpop-etichetta esterne">Esterna</span><div class="lavpop-tessere">${tessere('esterne')}</div></div>
          <div class="lavpop-tasti">
            <button type="button" class="btn btn-secondary" data-az="annulla">Torna all'ordine</button>
            <button type="button" class="btn btn-secondary" data-az="comunque">Salva comunque</button>
            <button type="button" class="btn btn-primary" data-az="crea" ${scelte ? '' : 'disabled'}>Crea ordine</button>
          </div>
        </div>`;
    };
    const chiudi = (esito) => { velo.remove(); document.removeEventListener('keydown', esc, true); resolve(esito); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); chiudi('annulla'); } };
    velo.addEventListener('click', (e) => {
      const t = e.target.closest('.lavpop-tessera');
      if (t) {
        const on = !t.classList.contains('on');
        ofToggleLavTipo(t.dataset.kind, t.dataset.id, on);
        ofRenderLav();
        disegna();
        return;
      }
      const az = e.target.closest('[data-az]')?.dataset.az;
      if (az) return chiudi(az);
      if (!e.target.closest('.lavpop')) chiudi('annulla');
    });
    document.addEventListener('keydown', esc, true);
    disegna();
    document.body.appendChild(velo);
    velo.querySelector('.lavpop-tessera, [data-az="comunque"]')?.focus();
  });
}

async function submitOrderForm(opts = {}) {
  const bozza = !!opts.bozza;
  const nome       = ofUpper(document.getElementById('of-nome')?.value?.trim());
  const dataOrdine = document.getElementById('of-data')?.value;
  const deadline   = document.getElementById('of-deadline')?.value || null;
  const notes      = ofUpper(document.getElementById('of-notes')?.value || '');
  const urgent     = !!document.getElementById('of-urgent')?.checked;
  // Urgente o normale: chi non è urgente è normale. In modifica una priorità diversa resta com'è.
  const prevPri    = AppState.formEditOrder?.priorityId;
  const priorityId = urgent ? 'urgente'
    : (prevPri && !isUrgentOrder(AppState.formEditOrder) ? prevPri : (TCFactory.getDefaultPriorityId() || 'normale'));

  if (ofLetturaInCorso() && !(await uiConfirm('Sto ancora leggendo il foglio. Salvare senza aspettare le righe?', { ok: 'Salva senza righe' }))) return;

  if (!nome) { showToast('Inserisci il cliente', 'error'); document.getElementById('of-nome')?.focus(); return; }
  if (!dataOrdine && !bozza) { showToast('Inserisci una data', 'error'); return; }
  if (AppState.formTags.length === 0 && !bozza) { showToast('Seleziona una tipologia (tag)', 'error'); return; }
  if (AppState.formTags.length > 1)   { showToast('Puoi selezionare una sola tipologia', 'error'); return; }

  // La priorità (anche "Urgente") si sceglie solo a mano
  if (urgent && !deadline && !bozza) {
    ofCheckDeadline(true);
    document.getElementById('of-deadline')?.focus();
    showToast('Gli ordini urgenti richiedono una deadline', 'error');
    return;
  }

  // Creando l'ordine senza lavorazione: popup per sceglierla (o salvare comunque). Le bozze no.
  if (!bozza && (!AppState.formEditOrder || TCFactory.isBozza(AppState.formEditOrder)) && !ofHaLavorazione()) {
    const esito = await ofPopupLavorazione();
    if (esito === 'annulla') return;
  }

  const payload = {
    nome, dataOrdine: dataOrdine || new Date().toISOString().slice(0, 10), deadline, notes, priorityId,
    lavorazioneEsterna: !!AppState.formLavEsterna && !AppState.formLavNeutro,
    tags: AppState.formTags,
    files: AppState.formFiles,
    invoiceFiles: AppState.formInvoiceFiles,
    importo: parseFloat(document.getElementById('of-importo')?.value) || 0,
    orderModule: { rows: AppState.formModuleRows.map(r => {
        const u = { ...r };
        if (AppState.formPrevGroups.includes(modGroup(u))) { u.preventivo = true; u.ordinato = false; } else delete u.preventivo;
        ['catalogo', 'codice', 'descrizione', 'colore', 'tg'].forEach(k => { if (typeof u[k] === 'string') u[k] = ofUpper(u[k]); });
        return u;
      }), acconto: AppState.formModuleAcconto, interna: !!AppState.formLavInterna && !AppState.formLavNeutro, neutro: !!AppState.formLavNeutro,
      descrizione: ofUpper((document.getElementById('of-descrizione')?.value || '').trim()),
      lavInterne: AppState.formLavInterna && !AppState.formLavNeutro ? [...AppState.formLavTipi.interne] : [],
      lavEsterne: AppState.formLavEsterna && !AppState.formLavNeutro ? [...AppState.formLavTipi.esterne] : [],
      ...(AppState.formLavEsterna && !AppState.formLavNeutro && String(AppState.formCostoEsterne ?? '').trim() !== ''
            && !isNaN(parseFloat(AppState.formCostoEsterne)) ? { costoEsterne: Math.round(parseFloat(AppState.formCostoEsterne) * 100) / 100 } : AppState.formLavEsterna && AppState.formBaseModule?.costoEsterne != null ? { costoEsterne: null } : {}),   // campo svuotato
      ...(AppState.formTags.includes('Salvatore') ? { imbustato: AppState.formImbustato !== false } : {}),
      ...(ofErroriModulo() || AppState.formBaseModule?.errori ? { errori: ofErroriModulo() } : {}),
      bozza },
  };
  // Cliente collegato solo se il nome scritto è ancora quello del cliente scelto
  const linked = AppState.formClientId ? TCFactory.getClient(AppState.formClientId) : null;
  payload.clientId = linked && ofNorm(TCFactory.clientName(linked)) === ofNorm(nome) ? linked.id : (ofMatchClient(nome)?.id || null);

  // Tasto in alto e, sul telefono, quello nella barra in fondo
  const btns = [...document.querySelectorAll('#order-form-modal [data-salva]')];
  btns.forEach(b => { b.disabled = true; b.textContent = 'Salvataggio…'; });

  if (AppState.formEditOrder) ofKeepLavFatte(TCFactory.getOrderById(AppState.formEditOrder.id) || AppState.formEditOrder, payload);

  let saved = false;
  try {
    let orderId;
    if (AppState.formEditOrder) {
      await TCFactory.updateOrder(AppState.formEditOrder.id, payload, { baseModule: AppState.formBaseModule });
      orderId = AppState.formEditOrder.id;
    } else {
      orderId = (await TCFactory.addOrder(payload)).id;
    }
    saved = true;
    ofPendingFromPhoto(payload.orderModule.rows, orderId);
    syncMerceArrivo(orderId).catch(e => console.error('[arrivo]', e));
    Pulsanti.archivioDiretto(orderId, true).catch(e => console.error('[archivio diretto]', e));
  } catch(e) {
    console.error('[submit]', e);
    showToast('Ordine non salvato: ' + ofSaveErrorText(e), 'error');
    // Resta nel registro attività con il dettaglio, per capire il motivo anche dopo
    TCFactory._log('Errore salvataggio ordine', AppState.formEditOrder?.id || null, nome, {
      code: e?.code || null, message: e?.message || String(e), details: e?.details || null, hint: e?.hint || null,
      modifica: !!AppState.formEditOrder, righe: payload.orderModule.rows.length,
    });
  } finally {
    // Il pulsante torna sempre cliccabile
    btns.forEach(b => { b.disabled = false; b.textContent = ofTestoSalva(); });
  }

  if (saved) {
    const eraBozza = TCFactory.isBozza(AppState.formEditOrder);
    closeModal('order-form-modal');
    showToast(bozza ? 'Bozza salvata ✓' : AppState.formEditOrder && !eraBozza ? 'Ordine aggiornato ✓' : 'Ordine creato ✓');
  }
}

// Motivo leggibile di un salvataggio fallito (al posto del solito "riprova")
function ofSaveErrorText(e) {
  const msg = String(e?.message || e || '');
  if (/failed to fetch|network|load failed/i.test(msg)) return 'connessione assente, riprova';
  if (e?.code === '42501' || /row-level security|JWT|token/i.test(msg)) return 'sessione scaduta, ricarica la pagina';
  if (e?.code === '23505') return 'codice ordine già usato, riprova';
  if (e?.code === '23503') return 'cliente o priorità non più esistente';
  if (e?.code === 'PGRST116') return 'ordine non trovato, ricarica la pagina';
  return msg || 'errore sconosciuto';
}

// Righe lette dalla foto con un codice che non è in anagrafica (né scelto a mano dopo):
// finiscono in Prodotti → Da inserire, collegate all'ordine
async function ofPendingFromPhoto(rows, orderId) {
  const codes = new Set(AppState.formPhotoCodes);
  const items = rows.filter(r => r.codice && codes.has(ofNorm(r.codice)) && !ofProdottoLetto(r.codice, r.catalogo));
  if (!items.length) return;
  try {
    await TCFactory.addProductsPending(items.map(r => ({
      fornitore: r.catalogo, codice: r.codice, descrizione: r.descrizione, colore: r.colore, taglia: r.tg,
    })), orderId);
  } catch (e) { console.error('[da inserire]', e); }
}

// ─────────────────────────────────────────────
// FILE COMPRESSIONE + UPLOAD
// ─────────────────────────────────────────────

async function compressImageIfNeeded(file) {
  if (!file.type.startsWith('image/')) return file;
  if (file.size <= TCFactory.MAX_FILE_BYTES) return file;
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let w = img.naturalWidth, h = img.naturalHeight;
      const MAX_DIM = 1920;
      if (w > MAX_DIM || h > MAX_DIM) { const s = MAX_DIM / Math.max(w, h); w = Math.round(w*s); h = Math.round(h*s); }
      const attempt = (width, height, quality) => {
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        canvas.toBlob((blob) => {
          if (!blob) { resolve(file); return; }
          if (blob.size <= TCFactory.MAX_FILE_BYTES) {
            resolve(new File([blob], file.name, { type: 'image/jpeg', lastModified: Date.now() }));
          } else if (quality > 0.25) {
            attempt(width, height, quality - 0.15);
          } else if (width > 900) {
            attempt(Math.round(width * 0.7), Math.round(height * 0.7), 0.75);
          } else { resolve(file); }
        }, 'image/jpeg', quality);
      };
      attempt(w, h, 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}

async function handleFormFiles(event, categoria = '') {
  const list = event.target.files;
  if (!list) return;
  for (const f of Array.from(list)) {
    try {
      let file = f;
      if (f.type.startsWith('image/') && f.size > TCFactory.MAX_FILE_BYTES) {
        showToast(`Comprimo ${f.name}…`);
        file = await compressImageIfNeeded(f);
        if (file !== f) showToast(`📷 ${f.name} → ${(file.size / 1024).toFixed(0)} KB`);
      }
      if (file.size > TCFactory.MAX_FILE_BYTES) { showToast(`${f.name} supera 2MB`, 'error'); continue; }
      const uploaded = await TCFactory.uploadFile(file);
      AppState.formFiles.push({ ...uploaded, name: f.name, ...(categoria ? { categoria } : {}) });
    } catch(e) { showToast(`Errore caricando ${f.name}`, 'error'); }
  }
  event.target.value = '';
  renderFormFilesList();
}

// ─────────────────────────────────────────────
// MODAL HELPERS
// ─────────────────────────────────────────────

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal || !modal.classList.contains('active')) return;
  modal.classList.remove('active');
  if (A11yPrefs.get('motion')) return;
  // Resta visibile per l'animazione di chiusura; se viene riaperto subito, .active ha la precedenza
  modal.classList.add('closing');
  clearTimeout(modal._closeTimer);
  modal._closeTimer = setTimeout(() => modal.classList.remove('closing'), 180);
}

// ─────────────────────────────────────────────
// IMPOSTAZIONI
// ─────────────────────────────────────────────

let _newPrioColor = '#3b82f6';
let _newTagColor  = '#10b981';


// Impostazioni: ogni sezione si apre e si chiude toccando la sua intestazione.
// Aprendo la pagina Impostazioni sono tutte chiuse (vedi renderSettingsPage).
const SettingsOpen = new Set();
const settingsOpen = (id) => SettingsOpen.has(id) ? 'open' : '';
const settingsHead = (id, title) => `
  <button type="button" class="settings-block-head" aria-expanded="${SettingsOpen.has(id)}" onclick="toggleSettingsBlock('${id}', this)">
    <span>${title}</span>
    <svg class="settings-block-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
  </button>`;

function toggleSettingsBlock(id, btn) {
  const open = !SettingsOpen.has(id);
  if (open) SettingsOpen.add(id); else SettingsOpen.delete(id);
  btn.setAttribute('aria-expanded', open);
  btn.closest('.settings-block')?.classList.toggle('open', open);
  if (open) loadSettingsBlock(id);
}

function renderSettingsDialog() {
  const priorities = TCFactory.getPriorities();
  const tags       = TCFactory.getTags();
  const dtfCosti   = DtfMisure.costi();
  const root       = document.getElementById('settings-root');
  if (!root) return;

  const switchRow = (label, hint, checked, onchange) => `
    <label class="switch-row">
      <span><strong>${label}</strong><small>${hint}</small></span>
      <input type="checkbox" class="switch" ${checked ? 'checked' : ''} onchange="${onchange}">
    </label>`;

  root.innerHTML = `
    <div class="glass-card page-card page-narrow">
      <div class="page-card-body settings-grid">

        <div class="settings-block ${settingsOpen('aspetto')}">
          ${settingsHead('aspetto', `${Icons.sun(14)} Aspetto`)}
          <div style="padding:4px 14px 10px;">
            <div class="switch-row" style="cursor:default;">
              <span><strong>Tema</strong><small>Automatico segue l'impostazione del computer o del telefono</small></span>
              <div class="segmented" role="radiogroup" aria-label="Tema">
                ${[['light','Chiaro'],['dark','Scuro'],['auto','Automatico']].map(([id, label]) =>
                  `<button type="button" role="radio" aria-checked="${Theme.mode() === id}" class="${Theme.mode() === id ? 'active' : ''}" onclick="Theme.set('${id}')">${label}</button>`).join('')}
              </div>
            </div>
            ${switchRow('Riduci trasparenza', 'Superfici opache al posto del vetro', A11yPrefs.get('transparency'), "A11yPrefs.set('transparency', this.checked)")}
            ${switchRow('Riduci movimento', 'Disattiva animazioni e transizioni', A11yPrefs.get('motion'), "A11yPrefs.set('motion', this.checked)")}
            <div class="switch-row" style="cursor:default;flex-wrap:wrap;">
              <span><strong>Salvaschermo</strong><small>Dopo quanto tempo senza usare il gestionale parte la rete neurale. Si sblocca toccando lo schermo o un tasto. Vale per questo dispositivo.</small></span>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <div class="segmented" role="radiogroup" aria-label="Salvaschermo">
                  ${Salvaschermo.OPZIONI.map(m => `<button type="button" role="radio" aria-checked="${Salvaschermo.minuti() === m}" class="${Salvaschermo.minuti() === m ? 'active' : ''}" onclick="Salvaschermo.set(${m})">${m ? m + ' min' : 'Mai'}</button>`).join('')}
                </div>
                <button type="button" class="btn btn-secondary btn-sm" onclick="Salvaschermo.mostra()">Prova</button>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-block ${settingsOpen('lavorazioni')}">
          ${settingsHead('lavorazioni', `${Icons.truck(14)} Lavorazioni`)}
          <div style="padding:12px 14px;display:flex;flex-direction:column;gap:16px;">
            ${lavSettingsList('interne', 'Interne', 'Compaiono nel menu "Interna" del modulo d\'ordine.', 'es. DTF, UV, Laser…')}
            ${lavSettingsList('esterne', 'Esterne', 'Compaiono nel menu "Esterna" del modulo d\'ordine e raggruppano la sezione Esterne.', 'es. Ricamo, Serigrafia…')}
          </div>
        </div>

        <div class="settings-block ${settingsOpen('pulsanti')}">
          ${settingsHead('pulsanti', `${Icons.checkCircle('currentColor', 14)} Pulsanti ordine`)}
          <div style="padding:12px 14px;display:flex;flex-direction:column;gap:10px;">
            ${pulsantiSettingsHtml()}
          </div>
        </div>

        ${typeof fattSettingsHtml === 'function' ? fattSettingsHtml() : ''}

        <div class="settings-block ${settingsOpen('dtf')}">
          ${settingsHead('dtf', `${Icons.printer(14)} DTF`)}
          <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px;">
            <div class="settings-section-hint" style="margin:0;">Usati per calcolare metri, tempo e costo dai file (Interno e Conto terzi). Vale per tutti gli utenti.</div>
            <div class="settings-fields">
              <label for="dtf-roll">Larghezza rotolo</label>
              <span class="settings-field"><input id="dtf-roll" class="form-input" inputmode="decimal" value="${String(DtfMisure.rollCm()).replace('.', ',')}"><span>cm</span></span>
              <label for="dtf-margin">Margine tra i pezzi</label>
              <span class="settings-field"><input id="dtf-margin" class="form-input" inputmode="decimal" value="${String(DtfMisure.marginCm()).replace('.', ',')}"><span>cm</span></span>
              <label for="dtf-speed">Velocità stampante</label>
              <span class="settings-field"><input id="dtf-speed" class="form-input" inputmode="decimal" value="${String(DtfMisure.speedMh()).replace('.', ',')}"><span>m/ora</span></span>
            </div>

            <div style="font-size:0.8rem;font-weight:700;margin-top:6px;">Costo al metro</div>
            <div class="settings-section-hint" style="margin:0;">Per ogni materiale: prezzo e metri che si stampano. CMYK sono 4 inchiostri, quindi il loro costo al metro conta × 4.</div>
            <div class="settings-fields" oninput="dtfCostPreview()">
              ${DtfMisure.MATERIALI.map(x => `
              <label for="dtf-${x.id}-eur">${x.label}${x.molt ? ` <small style="font-weight:500;color:var(--text-muted);">× ${x.molt}</small>` : ''}</label>
              <span class="settings-field dtf-mat">
                <input id="dtf-${x.id}-eur" class="form-input" inputmode="decimal" placeholder="0,00" value="${dtfSetVal(dtfCosti[x.id].eur)}"><span>€ a ${x.per} ·</span>
                <input id="dtf-${x.id}-m" class="form-input" inputmode="decimal" placeholder="0" aria-label="Metri stampati con 1 ${x.per} (${x.label})" value="${dtfSetVal(dtfCosti[x.id].m)}"><span>m con 1 ${x.per}</span>
              </span>`).join('')}
              <span style="font-size:0.82rem;font-weight:600;color:var(--text-secondary);">Costo al metro</span>
              <strong id="dtf-cost-preview" style="font-size:0.95rem;">${DtfMisure.costoAlMetro() ? euro(DtfMisure.costoAlMetro()) : '—'}</strong>
            </div>
            <button class="btn btn-primary btn-sm" style="align-self:flex-end;" onclick="saveDtfSettings()">Salva</button>
          </div>
        </div>

        <div class="settings-block ${settingsOpen('scadenze')}">
          ${settingsHead('scadenze', `${Icons.calendarDays(14)} Scadenze automatiche`)}
          <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px;">
            <div class="settings-section-hint" style="margin:0;">Per gli ordini senza deadline il Planner calcola la scadenza come data ordine + questi giorni. Vale per tutti gli utenti.</div>
            <div style="display:flex;align-items:center;gap:8px;">
              <input id="auto-deadline-days" type="number" min="0" max="365" class="form-input" style="width:100px;" value="${TCFactory.getAutoDeadlineDays()}"
                onkeydown="if(event.key==='Enter')saveAutoDeadlineDays()">
              <span style="font-size:0.85rem;color:var(--text-secondary);">giorni dopo la data ordine</span>
              <button class="btn btn-primary btn-sm" style="margin-left:auto;" onclick="saveAutoDeadlineDays()">Salva</button>
            </div>
          </div>
        </div>

        <div class="settings-block ${settingsOpen('priorita')}">
          ${settingsHead('priorita', `${Icons.flag(14)} Priorità`)}
          <div style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;">
            <div class="settings-section-hint">L'ordine in alto determina la priorità più alta.</div>
            ${priorities.map((p, idx) => `
              <div class="config-row">
                <div class="reorder-arrows">
                  <button ${idx === 0 ? 'disabled' : ''} onclick="reorderPrio('${p.id}','up')">${Icons.arrowUp()}</button>
                  <button ${idx === priorities.length - 1 ? 'disabled' : ''} onclick="reorderPrio('${p.id}','down')">${Icons.arrowDown()}</button>
                </div>
                <div class="color-dot-picker" style="background:${p.color};">
                  <input type="color" value="${p.color}" onchange="updatePrioColor('${p.id}', this.value)">
                </div>
                <input class="form-input" value="${escapeHtml(p.label)}" maxlength="40" onchange="updatePrioLabel('${p.id}', this.value)">
                ${TCFactory.isPriorityFixed(p.id)
                  ? `<button class="btn-icon" disabled title="Urgente e Normale non si eliminano" aria-label="${escapeHtml(p.label)} non si può eliminare">${Icons.trash(15)}</button>`
                  : `<button class="btn-icon" style="color:var(--priority-urgent);" onclick="deletePrioConfirm('${p.id}')" aria-label="Elimina ${escapeHtml(p.label)}">${Icons.trash(15)}</button>`}
              </div>
            `).join('')}
            <div class="config-add-row">
              <div class="color-dot-picker" style="background:${_newPrioColor};">
                <input type="color" value="${_newPrioColor}" onchange="_newPrioColor=this.value">
              </div>
              <input id="new-prio-input" class="form-input" placeholder="Nuova priorità" maxlength="40" onkeydown="if(event.key==='Enter'){addNewPriority();}">
              <button class="btn btn-secondary btn-icon" onclick="addNewPriority()">${Icons.plus()}</button>
            </div>
          </div>
        </div>

        <div class="settings-block ${settingsOpen('tag')}">
          ${settingsHead('tag', `${Icons.tag(14)} Tag`)}
          <div style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;">
            ${tags.map(t => `
              <div class="config-row">
                ${t.fisso ? `<div class="color-dot-picker" style="background:${t.color};cursor:default;" title="Colore fisso del negozio"></div>` : `<div class="color-dot-picker" style="background:${t.color};">
                  <input type="color" value="${t.color}" onchange="updateTagColorSetting('${escapeHtml(t.name)}', this.value)">
                </div>`}
                <span style="flex:1;font-size:0.88rem;">${escapeHtml(t.name)}</span>
                <button class="btn-icon" style="color:var(--priority-urgent);" onclick="deleteTagConfirm('${escapeHtml(t.name)}')">${Icons.trash(15)}</button>
              </div>
            `).join('')}
            <div class="config-add-row">
              <div class="color-dot-picker" style="background:${_newTagColor};">
                <input type="color" value="${_newTagColor}" onchange="_newTagColor=this.value">
              </div>
              <input id="new-tag-input" class="form-input" placeholder="Nuovo tag" maxlength="40" onkeydown="if(event.key==='Enter'){addNewTagSetting();}">
              <button class="btn btn-secondary btn-icon" onclick="addNewTagSetting()">${Icons.plus()}</button>
            </div>
          </div>
        </div>

        ${TCAuth.isAdmin() ? `
        <div class="settings-block ${settingsOpen('account')}">
          ${settingsHead('account', `${Icons.users(14)} Account`)}
          <div id="users-section-body" class="settings-block-body"></div>
        </div>

        <div class="settings-block ${settingsOpen('registro')}">
          ${settingsHead('registro', `${Icons.clock(14)} Registro modifiche`)}
          <div id="log-section-body" class="settings-block-body"></div>
        </div>` : ''}

      </div>
    </div>
  `;
  ['account', 'registro'].forEach(id => { if (SettingsOpen.has(id)) loadSettingsBlock(id); });
}

// Account e registro modifiche (solo admin) si caricano quando si apre la loro sezione
function loadSettingsBlock(id) {
  if (id === 'account')  renderUsersSection(document.getElementById('users-section-body'));
  if (id === 'registro') renderLogSection(document.getElementById('log-section-body'));
}

// ── Lavorazioni interne ed esterne (impostazioni condivise) ──
// Le interne partono dalle schede della pagina Interne finché non si modificano.
const LAV_KINDS = {
  interne: { key: 'lavorazioni_interne', prefix: 'li-', field: 'interna', defaults: [
    { id: 'li-dtf', nome: 'DTF' }, { id: 'li-uv', nome: 'UV' }, { id: 'li-laser', nome: 'Laser' }, { id: 'li-stampa', nome: 'Stampa' },
  ] },
  esterne: { key: 'lavorazioni_esterne', prefix: 'le-', field: 'esterna', defaults: [] },
};
function getLav(kind) {
  const v = TCFactory._settings[LAV_KINDS[kind].key];
  return Array.isArray(v) ? v.filter(l => l && l.id && l.nome) : LAV_KINDS[kind].defaults;
}
const getLavEsterne = () => getLav('esterne');
const getLavInterne = () => getLav('interne');
const lavName = (kind, id) => getLav(kind).find(l => l.id === id)?.nome || '';
const lavEsternaName = (id) => lavName('esterne', id);
const lavIdByName = (kind, nome) => {
  const n = String(nome ?? '').trim().toLowerCase();
  return n ? getLav(kind).find(l => l.nome.trim().toLowerCase() === n)?.id || '' : '';
};

function lavSettingsList(kind, title, hint, placeholder) {
  return `
    <div style="display:flex;flex-direction:column;gap:6px;">
      <div style="font-size:0.8rem;font-weight:700;">${title}</div>
      <div class="settings-section-hint" style="margin:0 0 4px;">${hint}</div>
      ${getLav(kind).map(l => `
        <div class="config-row">
          <input class="form-input" value="${escapeHtml(l.nome)}" maxlength="60" aria-label="Nome lavorazione" onchange="renameLav('${kind}', '${l.id}', this.value)">
          <button class="btn-icon" style="color:var(--priority-urgent);" onclick="deleteLav('${kind}', '${l.id}')" aria-label="Elimina ${escapeHtml(l.nome)}">${Icons.trash(15)}</button>
        </div>`).join('') || `<div class="settings-section-hint" style="margin:0;">Nessuna lavorazione ${kind === 'interne' ? 'interna' : 'esterna'}: aggiungine una.</div>`}
      <form class="config-add-row" onsubmit="event.preventDefault();addLav('${kind}')">
        <input id="new-lav-${kind}" class="form-input" placeholder="${placeholder}" maxlength="60">
        <button type="submit" class="btn btn-secondary btn-icon" aria-label="Aggiungi lavorazione ${kind === 'interne' ? 'interna' : 'esterna'}">${Icons.plus()}</button>
      </form>
    </div>`;
}

async function saveLav(kind, list, msg) {
  try { await TCFactory.setSetting(LAV_KINDS[kind].key, list); if (msg) showToast(msg); }
  catch { showToast('Salvataggio non riuscito', 'error'); }
  renderSettingsDialog();
  // Lista ordini, schede Interne, pagina Esterne e menu del modulo usano subito i nuovi nomi
  renderApp();
  if (document.getElementById('of-lav-tipi')) ofRenderLav();
}

function addLav(kind) {
  const input = document.getElementById('new-lav-' + kind);
  const nome = input.value.trim();
  if (!nome) return;
  const list = getLav(kind);
  if (list.some(l => l.nome.toLowerCase() === nome.toLowerCase())) { showToast('Esiste già', 'error'); return; }
  saveLav(kind, [...list, { id: LAV_KINDS[kind].prefix + Date.now().toString(36), nome }], `Aggiunta "${nome}"`);
}

function renameLav(kind, id, nome) {
  nome = nome.trim();
  if (!nome) { renderSettingsDialog(); return; }
  saveLav(kind, getLav(kind).map(l => l.id === id ? { ...l, nome } : l));
}

async function deleteLav(kind, id) {
  const l = getLav(kind).find(x => x.id === id);
  const field = LAV_KINDS[kind].field;
  const used = TCFactory.getOrders().filter(o => !o.deletedAt && (o.orderModule?.rows || []).some(r => r[field] === id)).length;
  if (!(await uiConfirm(`Eliminare "${l?.nome}"?${used ? `\n\nÈ usata in ${used} ordini: le righe resteranno segnate come ${kind}, senza tipo.` : ''}`, { ok: 'Elimina', danger: true }))) return;
  saveLav(kind, getLav(kind).filter(x => x.id !== id), 'Lavorazione eliminata');
}

// Costi dei materiali DTF dal modulo delle Impostazioni (vuoto = 0)
const dtfSetVal = (v) => v ? String(v).replace('.', ',') : '';
function dtfCostiFromForm() {
  const val = (id) => {
    const raw = String(document.getElementById(id)?.value || '').trim().replace(/\s|€/g, '').replace(',', '.');
    return raw ? Number(raw) : 0;
  };
  return Object.fromEntries(DtfMisure.MATERIALI.map(x => [x.id, { eur: val(`dtf-${x.id}-eur`), m: val(`dtf-${x.id}-m`) }]));
}
function dtfCostPreview() {
  const el = document.getElementById('dtf-cost-preview');
  if (!el) return;
  const c = dtfCostiFromForm();
  const m = Object.values(c).every(v => Number.isFinite(v.eur) && Number.isFinite(v.m)) ? DtfMisure.costoAlMetro(c) : NaN;
  el.textContent = m > 0 ? euro(m) : '—';
}

async function saveDtfSettings() {
  const num = (id) => parseFloat(String(document.getElementById(id)?.value).replace(',', '.'));
  const roll = num('dtf-roll'), margin = num('dtf-margin'), speed = num('dtf-speed');
  const costi = dtfCostiFromForm();
  if (!(roll >= 10 && roll <= 500)) { showToast('Larghezza del rotolo non valida', 'error'); return; }
  if (!(margin >= 0 && margin <= 10)) { showToast('Margine non valido (da 0 a 10 cm)', 'error'); return; }
  if (!(speed > 0 && speed <= 200)) { showToast('Velocità della stampante non valida', 'error'); return; }
  if (Object.values(costi).some(v => !(v.eur >= 0 && v.eur <= 100000 && v.m >= 0 && v.m <= 1000000))) { showToast('Costi dei materiali non validi', 'error'); return; }
  const senzaMetri = DtfMisure.MATERIALI.find(x => costi[x.id].eur && !costi[x.id].m);
  if (senzaMetri) { showToast(`${senzaMetri.label}: indica quanti metri si stampano`, 'error'); document.getElementById(`dtf-${senzaMetri.id}-m`)?.focus(); return; }
  try {
    await TCFactory.setSetting('dtf_roll_cm', roll);
    await TCFactory.setSetting('dtf_margin_cm', margin);
    await TCFactory.setSetting('dtf_speed_mh', speed);
    for (const x of DtfMisure.MATERIALI) {
      await TCFactory.setSetting(x.eurKey, costi[x.id].eur);
      await TCFactory.setSetting(x.mKey, costi[x.id].m);
    }
    const m = DtfMisure.costoAlMetro();
    showToast(`DTF salvato${m ? ` · costo al metro ${euro(m)}` : ''} (rotolo e margine valgono per i file aggiunti o modificati da ora)`);
  } catch { showToast('Salvataggio non riuscito', 'error'); }
}

async function saveAutoDeadlineDays() {
  const v = parseInt(document.getElementById('auto-deadline-days')?.value, 10);
  if (!Number.isFinite(v) || v < 0 || v > 365) { showToast('Inserisci un numero tra 0 e 365', 'error'); return; }
  try {
    await TCFactory.setSetting('auto_deadline_days', v);
    showToast(`Scadenza automatica: ${v} giorni dopo la data ordine`);
  } catch (e) {
    showToast('Impossibile salvare: esegui prima sql/clienti-setup.sql su Supabase', 'error');
  }
}


async function renderCestinoSection(container) {
  const trashed = TCFactory.getTrashedOrders();
  const now     = new Date();

  const isAdmin = TCAuth.isAdmin();

  // Auto-pulizia dopo 7 giorni: solo un admin può eliminare definitivamente
  if (isAdmin) for (const o of trashed) {
    const deletedMs = new Date(o.deletedAt).getTime();
    if (now - deletedMs > 7 * 24 * 60 * 60 * 1000) {
      await TCFactory.permanentDeleteOrder(o.id).catch(() => {});
    }
  }

  const current = TCFactory.getTrashedOrders(); // aggiornato dopo pulizia

  if (current.length === 0) {
    container.innerHTML = `<div style="font-size:0.82rem;color:var(--text-muted);text-align:center;padding:12px 0;">Il cestino è vuoto.</div>`;
    return;
  }

  container.innerHTML = `
    <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:8px;">
      ${isAdmin ? 'Gli ordini vengono eliminati definitivamente dopo 7 giorni.' : 'Puoi ripristinare gli ordini. Solo un admin può eliminarli definitivamente.'}
    </div>
    <div style="display:flex;flex-direction:column;gap:6px;">
      ${current.map(o => {
        const deletedDate = new Date(o.deletedAt);
        const daysLeft = Math.max(0, 7 - Math.floor((now - deletedDate) / (24*60*60*1000)));
        const dt = deletedDate.toLocaleDateString('it-IT',{day:'2-digit',month:'2-digit',year:'2-digit'});
        const tag = o.tags?.[0] ? `<span style="font-size:0.7rem;color:${TCFactory.getTagColor(o.tags[0])};font-weight:600;">${escapeHtml(o.tags[0])}</span>` : '';
        return `<div style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:var(--bg-secondary);border-radius:var(--radius-md);">
          <div style="flex:1;min-width:0;">
            <div style="font-size:0.85rem;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(o.nome)}</div>
            <div style="display:flex;flex-wrap:wrap;gap:2px 6px;align-items:center;margin-top:2px;">
              ${tag.replace('font-weight:600;', 'font-weight:600;white-space:nowrap;')}
              <span style="font-size:0.7rem;color:var(--text-muted);">Eliminato ${dt} · ${daysLeft > 0 ? `${daysLeft}gg rimasti` : 'in attesa di eliminazione'}</span>
            </div>
          </div>
          <button class="btn btn-secondary btn-sm" onclick="restoreOrderFromTrash('${o.id}')">Ripristina</button>
          ${isAdmin ? `<button class="btn-icon" style="color:var(--priority-urgent);" onclick="permanentDeleteConfirm('${o.id}')" title="Elimina definitivamente" aria-label="Elimina definitivamente ${escapeHtml(o.nome)}">${Icons.trash(14)}</button>` : ''}
        </div>`;
      }).join('')}
    </div>`;
}

async function restoreOrderFromTrash(id) {
  try {
    await TCFactory.restoreOrder(id);
    showToast('Ordine ripristinato');
    renderApp();
    const b = document.getElementById('cestino-body');
    if (b) renderCestinoSection(b);
  } catch(e) { showToast('Errore ripristino', 'error'); }
}

async function permanentDeleteConfirm(id) {
  if (!TCAuth.isAdmin()) { showToast('Solo un admin può eliminare definitivamente', 'error'); return; }
  const o = TCFactory.getTrashedOrders().find(x => x.id === id);
  if (!(await uiConfirm(`Eliminare definitivamente "${o?.nome || id}"? Impossibile annullare.`, { ok: 'Elimina', danger: true }))) return;
  try {
    await TCFactory.permanentDeleteOrder(id);
    showToast('Eliminato definitivamente');
    const b = document.getElementById('cestino-body');
    if (b) renderCestinoSection(b);
  } catch(e) { showToast(e.message || 'Errore', 'error'); }
}

// ─────────────────────────────────────────────
// PRIORITÀ settings actions
// ─────────────────────────────────────────────

// Ogni azione aspetta il database: se rifiuta, l'errore si vede e la pagina resta com'era
async function settingsAzione(fn, erroreTesto) {
  try { await fn(); return true; }
  catch (e) { console.error('[impostazioni]', e); showToast(e?.message ? `${erroreTesto}: ${e.message}` : erroreTesto, 'error'); return false; }
  finally { renderSettingsDialog(); renderApp(); }
}

const reorderPrio      = (id, dir)   => settingsAzione(() => TCFactory.reorderPriority(id, dir), 'Ordine delle priorità non salvato');
const updatePrioColor  = (id, color) => settingsAzione(() => TCFactory.updatePriority(id, { color }), 'Colore non salvato');
async function updatePrioLabel(id, label) {
  const l = (label || '').trim();
  if (!l) { renderSettingsDialog(); return; }
  await settingsAzione(() => TCFactory.updatePriority(id, { label: l }), 'Nome della priorità non salvato');
}

async function deletePrioConfirm(id) {
  if (TCFactory.isPriorityFixed(id)) { uiAlert('Urgente e Normale non si possono eliminare: il gestionale le usa per gli ordini urgenti e come priorità predefinita.'); return; }
  const n = TCFactory.getOrders().filter(o => o.priorityId === id).length;
  if (!(await uiConfirm(`Eliminare questa priorità?${n ? `\n\n${n === 1 ? 'L\'ordine che la usa passa' : `I ${n} ordini che la usano passano`} a Normale.` : ''}`, { ok: 'Elimina', danger: true }))) return;
  await settingsAzione(() => TCFactory.deletePriority(id), 'Priorità non eliminata');
}

async function addNewPriority() {
  const label = document.getElementById('new-prio-input')?.value?.trim();
  if (!label) return;
  await settingsAzione(() => TCFactory.addPriority(label, _newPrioColor), 'Priorità non aggiunta');
}

// ─────────────────────────────────────────────
// TAG settings actions
// ─────────────────────────────────────────────

const updateTagColorSetting = (name, color) => settingsAzione(() => TCFactory.updateTagColor(name, color), 'Colore non salvato');

async function deleteTagConfirm(name) {
  const n = TCFactory.getOrders().filter(o => (o.tags || []).includes(name)).length;
  if (!(await uiConfirm(`Eliminare il tag "${name}"?${n ? `\n\nViene tolto anche da ${n === 1 ? '1 ordine' : `${n} ordini`}.` : ''}`, { ok: 'Elimina', danger: true }))) return;
  await settingsAzione(() => TCFactory.deleteTag(name), 'Tag non eliminato');
}

async function addNewTagSetting() {
  const name = document.getElementById('new-tag-input')?.value?.trim();
  if (!name) return;
  await settingsAzione(() => TCFactory.addTag(name, _newTagColor), 'Tag non aggiunto');
}

// ─────────────────────────────────────────────
// GESTIONE UTENTI (settings)
// ─────────────────────────────────────────────

let _usersList = [];

const sectionsSummary = (schede) => !Array.isArray(schede) ? 'Tutte le schede'
  : `${schede.filter(id => !Nav._item(id)?.soloAdmin).length} di ${ALL_SECTIONS().filter(i => !i.soloAdmin).length} schede`;

async function renderUsersSection(container) {
  _usersList = await TCAuth.listUsers().catch(() => []);
  const me = TCAuth.getNickname();
  const accessLabel = (u) => u.is_admin ? 'Vede tutto' : sectionsSummary(u.schede);
  container.innerHTML = `
    <div class="settings-section-hint">Solo gli admin possono creare e rimuovere account e decidere quali schede vede ognuno. Gli admin vedono sempre tutto.</div>
    <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:16px;">
      ${_usersList.map(u => `
        <div class="config-row" style="justify-content:space-between;flex-wrap:wrap;gap:4px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="font-size:0.88rem;font-weight:600;">${escapeHtml(u.nickname)}</span>
            ${u.is_admin ? `<span class="chip" style="background:var(--brand-gold)22;color:var(--brand-gold);font-size:0.65rem;">admin</span>` : ''}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${u.is_admin || u.nickname === me
              ? `<span style="font-size:0.75rem;color:var(--text-muted);">${accessLabel(u)}</span>`
              : `<button class="btn btn-secondary btn-sm" style="font-size:0.72rem;" onclick="openUserAccessDialog('${escapeHtml(u.nickname)}')" title="Schede visibili">${Icons.lock(12)} ${accessLabel(u)}</button>`}
            <span style="font-size:0.72rem;color:var(--text-muted);">${new Date(u.created_at).toLocaleDateString('it-IT')}</span>
            ${u.nickname !== me ? `
              <button class="btn btn-secondary btn-sm" style="font-size:0.72rem;" onclick="adminResetPwdPrompt('${escapeHtml(u.nickname)}')" title="Reimposta password">🔑</button>
              <button class="btn-icon" style="color:var(--priority-urgent);" onclick="deleteUserConfirm('${escapeHtml(u.nickname)}')">${Icons.trash(14)}</button>
            ` : `<span style="font-size:0.7rem;color:var(--text-muted);">(sei tu)</span>`}
          </div>
        </div>
      `).join('')}
    </div>

    <div style="border:1px solid var(--border);border-radius:var(--radius-md);padding:12px;background:var(--bg-secondary);">
      <div style="font-size:0.78rem;font-weight:700;margin-bottom:8px;">Crea nuovo account</div>
      <div style="display:flex;flex-direction:column;gap:6px;">
        <input id="new-user-nick" class="form-input" placeholder="Nickname" maxlength="30">
        <input id="new-user-pwd" type="password" class="form-input" placeholder="Password">
        <div style="display:flex;align-items:center;gap:8px;">
          <label style="display:flex;align-items:center;gap:6px;font-size:0.82rem;cursor:pointer;">
            <input type="checkbox" id="new-user-admin"> Admin
          </label>
          <button class="btn btn-primary btn-sm" style="margin-left:auto;" onclick="createNewUser()">Crea account</button>
        </div>
      </div>
    </div>
  `;
}

const refreshUsersSection = () => {
  const container = document.getElementById('users-section-body');
  if (container) renderUsersSection(container);
};

async function createNewUser() {
  const nick  = document.getElementById('new-user-nick')?.value?.trim();
  const pwd   = document.getElementById('new-user-pwd')?.value;
  const isAdm = document.getElementById('new-user-admin')?.checked || false;
  if (!nick || !pwd) { showToast('Compila nickname e password', 'error'); return; }
  if (pwd.length < MIN_PASSWORD_LENGTH) { showToast(`Password troppo corta (min. ${MIN_PASSWORD_LENGTH} caratteri)`, 'error'); return; }
  try {
    await TCAuth.createUser(nick, pwd, isAdm);
    showToast(`Account "${nick}" creato`);
    refreshUsersSection();
  } catch(e) { showToast(e.message, 'error'); }
}

// ── Permessi di un account: schede visibili + gestione economica ──

let _access = null;   // { nick, schede: Set, economia, corrispettivi, pagamenti }

function openUserAccessDialog(nick) {
  const u = _usersList.find(x => x.nickname === nick);
  if (!u) return;
  _access = {
    nick,
    schede: new Set(Array.isArray(u.schede) ? u.schede : ALL_SECTIONS().map(i => i.id)),
    economia: !!u.can_view_economics,
    corrispettivi: !!u.vede_corrispettivi,
    pagamenti: !!u.vede_pagamenti,
  };
  renderAccessDialog();
}

function renderAccessDialog() {
  const a = _access;
  const modal = document.getElementById('access-modal');
  modal.innerHTML = `
    <div class="modal" style="max-width:480px;" role="dialog" aria-modal="true" aria-labelledby="ac-title">
      <div class="modal-header">
        <h2 id="ac-title">Permessi di ${escapeHtml(a.nick)}</h2>
        <button class="btn-icon" onclick="closeModal('access-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <form class="modal-body" style="gap:12px;" onsubmit="event.preventDefault();saveAccessDialog()">
        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span class="form-label" style="margin:0;">Schede visibili</span>
            <span style="display:flex;gap:4px;">
              <button type="button" class="btn btn-ghost btn-sm" onclick="setAllAccessSections(true)">Tutte</button>
              <button type="button" class="btn btn-ghost btn-sm" onclick="setAllAccessSections(false)">Nessuna</button>
            </span>
          </div>
          ${ALL_SECTIONS().filter(i => !i.soloAdmin).map(i => `
            <label class="switch-row">
              <span><strong>${i.label}</strong><small>${i.subtitle}${i.note ? ` · ${i.note}` : ''}</small></span>
              <input type="checkbox" class="switch" ${a.schede.has(i.id) ? 'checked' : ''}
                onchange="toggleAccessSection('${i.id}', this.checked)">
            </label>`).join('')}
        </div>
        <label class="switch-row" style="border-top:1px solid var(--border);">
          <span><strong>Gestione economica</strong><small>Cassa e costi dei prodotti</small></span>
          <input type="checkbox" class="switch" ${a.economia ? 'checked' : ''} onchange="_access.economia=this.checked">
        </label>
        <label class="switch-row">
          <span><strong>Corrispettivi</strong><small>Solo gli incassi giornalieri, senza Cassa e costi (con la gestione economica li vede già)</small></span>
          <input type="checkbox" class="switch" ${a.corrispettivi ? 'checked' : ''} onchange="_access.corrispettivi=this.checked">
        </label>
        <label class="switch-row">
          <span><strong>Ordini non pagati</strong><small>In Brand: vede gli ordini Shopify da pagare e li segna pagati</small></span>
          <input type="checkbox" class="switch" ${a.pagamenti ? 'checked' : ''} onchange="_access.pagamenti=this.checked">
        </label>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
          <button type="button" class="btn btn-secondary" onclick="closeModal('access-modal')">Annulla</button>
          <button type="submit" class="btn btn-primary" id="ac-save">Salva</button>
        </div>
      </form>
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('access-modal'); };
}

function toggleAccessSection(id, on) {
  if (on) _access.schede.add(id); else _access.schede.delete(id);
}

function setAllAccessSections(on) {
  _access.schede = new Set(on ? ALL_SECTIONS().map(i => i.id) : []);
  renderAccessDialog();
}

async function saveAccessDialog() {
  const a = _access;
  // In ordine di navbar, solo schede che esistono ancora
  const schede = ALL_SECTIONS().map(i => i.id).filter(id => a.schede.has(id));
  if (!schede.length) { showToast('Scegli almeno una scheda', 'error'); return; }
  const btn = document.getElementById('ac-save');
  btn.disabled = true;
  try {
    await TCAuth.setUserAccess(a.nick, { schede, economia: a.economia, corrispettivi: a.corrispettivi, pagamenti: a.pagamenti });
    showToast(`Permessi di ${a.nick} aggiornati — effettivi al prossimo accesso`);
    closeModal('access-modal');
    refreshUsersSection();
  } catch(e) { showToast(e.message, 'error'); btn.disabled = false; }
}

async function adminResetPwdPrompt(nick) {
  const newPwd = await uiPrompt(`Nuova password per "${nick}" (min. ${MIN_PASSWORD_LENGTH} caratteri):`, { ok: 'Salva password' });
  if (!newPwd) return;
  if (newPwd.length < MIN_PASSWORD_LENGTH) { showToast(`Minimo ${MIN_PASSWORD_LENGTH} caratteri`, 'error'); return; }
  try {
    await TCAuth.adminResetPassword(nick, newPwd);
    showToast(`Password di "${nick}" aggiornata ✓`);
  } catch(e) { showToast(e.message, 'error'); }
}

async function deleteUserConfirm(nick) {
  if (!(await uiConfirm(`Eliminare l'account "${nick}"?`, { ok: 'Elimina', danger: true }))) return;
  try {
    await TCAuth.deleteUser(nick);
    showToast(`Account "${nick}" eliminato`);
    refreshUsersSection();
  } catch(e) { showToast(e.message, 'error'); }
}

async function renderLogSection(container) {
  const users = await TCFactory.getLogUsers().catch(() => []);
  container.innerHTML = `
    <div style="display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap;align-items:center;">
      <select id="log-user-filter" class="form-select" style="width:auto;font-size:0.8rem;" onchange="AppState.logFilterUser=this.value;AppState.logOffset=0;loadLogEntries()">
        <option value="">Tutti gli utenti</option>
        ${users.map(u => `<option value="${escapeHtml(u)}" ${AppState.logFilterUser===u?'selected':''}>${escapeHtml(u)}</option>`).join('')}
      </select>
      <div class="search-box" style="flex:1;min-width:140px;">
        ${Icons.search(13)}
        <input id="log-search-input" class="form-input" style="font-size:0.8rem;" placeholder="Cerca azione o ordine…"
          value="${escapeHtml(AppState.logSearchQuery)}"
          onkeydown="if(event.key==='Enter'){AppState.logSearchQuery=this.value;AppState.logOffset=0;loadLogEntries();}">
      </div>
      <button class="btn btn-primary btn-sm" onclick="AppState.logSearchQuery=document.getElementById('log-search-input').value;AppState.logOffset=0;loadLogEntries()">Cerca</button>
      <button class="btn btn-ghost btn-sm" onclick="AppState.logFilterUser='';AppState.logSearchQuery='';AppState.logOffset=0;renderLogSection(document.getElementById('log-section-body'))">Reset</button>
    </div>
    <div id="log-entries-wrap"><div style="color:var(--text-muted);font-size:0.8rem;">Caricamento…</div></div>
  `;
  window._logContainer = container;
  loadLogEntries();
}

async function loadLogEntries() {
  const wrap = document.getElementById('log-entries-wrap');
  if (!wrap) return;
  wrap.innerHTML = `<div style="color:var(--text-muted);font-size:0.8rem;padding:8px 0;">Caricamento…</div>`;
  try {
    const { entries, total } = await TCFactory.getActivityLog({
      filterUser:  AppState.logFilterUser,
      searchQuery: AppState.logSearchQuery,
      offset:      AppState.logOffset,
      pageSize:    100,
    });
    const hasMore = AppState.logOffset + entries.length < total;
    wrap.innerHTML = entries.length === 0
      ? '<div style="font-size:0.8rem;color:var(--text-muted);">Nessuna voce trovata.</div>'
      : `<div class="log-list">
          ${entries.map(e => {
            const dt = new Date(e.created_at).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
            return `<div class="log-row">
              <span style="color:var(--text-muted);">${dt}</span>
              <span style="font-weight:700;color:var(--brand-gold);">${escapeHtml(e.user_nickname)}</span>
              <div><span style="font-weight:600;">${escapeHtml(e.action)}</span>${e.order_name ? `<span style="color:var(--text-muted);"> · ${escapeHtml(e.order_name)}</span>` : ''}</div>
            </div>`;
          }).join('')}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;font-size:0.75rem;color:var(--text-muted);">
          <span>${AppState.logOffset+1}–${AppState.logOffset+entries.length} di ${total}</span>
          <div style="display:flex;gap:6px;">
            ${AppState.logOffset > 0 ? `<button class="btn btn-ghost btn-sm" onclick="AppState.logOffset=Math.max(0,AppState.logOffset-100);loadLogEntries()">← Prec.</button>` : ''}
            ${hasMore ? `<button class="btn btn-ghost btn-sm" onclick="AppState.logOffset+=100;loadLogEntries()">Succ. →</button>` : ''}
          </div>
        </div>`;
  } catch(e) { wrap.innerHTML = `<div style="color:var(--priority-urgent);font-size:0.8rem;">Errore: ${e.message}</div>`; }
}

// ─────────────────────────────────────────────
// LOGIN
// ─────────────────────────────────────────────

function renderLoginScreen() {
  const overlay = document.getElementById('login-overlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  overlay.innerHTML = `
    <div class="login-card glass">
      <div class="login-brand">
        <span class="cs-logo cs-logo-login" role="img" aria-label="Creative System">
          <img class="cs-logo-full cs-on-light" src="img/brand/cs-testo-nero.png" alt="" width="784" height="273">
          <img class="cs-logo-full cs-on-dark" src="img/brand/cs-testo-bianco.png" alt="" width="784" height="273">
        </span>
      </div>
      <h1 class="sr-only">Creative System</h1>
      <p style="text-align:center;font-size:0.78rem;color:var(--text-muted);margin-bottom:24px;">Accedi per continuare</p>
      <div class="form-group">
        <label class="form-label">Nickname</label>
        <input id="login-nick" class="form-input" placeholder="es. mario" autocomplete="username"
          onkeydown="if(event.key==='Enter')document.getElementById('login-pwd').focus()">
      </div>
      <div class="form-group">
        <label class="form-label">Password</label>
        <input id="login-pwd" type="password" class="form-input" placeholder="••••••••" autocomplete="current-password"
          onkeydown="if(event.key==='Enter')doLogin()">
      </div>
      <div id="login-error" style="color:var(--priority-urgent);font-size:0.82rem;min-height:18px;text-align:center;margin-bottom:8px;"></div>
      <button id="login-btn" class="btn btn-primary" style="width:100%;justify-content:center;" onclick="doLogin()">Accedi</button>
    </div>
  `;
}

// Il database non risponde all'apertura: lo si dice, invece di lasciare la pagina vuota.
// Se la risposta arriva dopo si entra da soli; altrimenti si ricarica ogni 30 secondi.
let avvioRiprova = null;
function renderDatabaseFermo() {
  clearTimeout(avvioRiprova);
  avvioRiprova = setTimeout(() => location.reload(), 30000);
  const overlay = document.getElementById('login-overlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  overlay.innerHTML = `
    <div class="login-card glass" role="alert">
      <div class="login-brand">
        <span class="cs-logo cs-logo-login" role="img" aria-label="Creative System">
          <img class="cs-logo-full cs-on-light" src="img/brand/cs-testo-nero.png" alt="" width="784" height="273">
          <img class="cs-logo-full cs-on-dark" src="img/brand/cs-testo-bianco.png" alt="" width="784" height="273">
        </span>
      </div>
      <h1 style="text-align:center;font-size:1.1rem;margin:0 0 8px;">Il database non risponde</h1>
      <p style="text-align:center;font-size:0.85rem;color:var(--text-muted);margin-bottom:24px;">Appena torna, il gestionale si apre da solo.</p>
      <button class="btn btn-primary" style="width:100%;justify-content:center;" onclick="location.reload()">Riprova</button>
    </div>
  `;
}

// Apertura della pagina: sessione salvata → app, altrimenti login
const AVVIO_ATTESA_MS = 12000;
async function avviaGestionale(authPronta) {
  const avviso = setTimeout(renderDatabaseFermo, AVVIO_ATTESA_MS);
  try {
    await authPronta;
    if (TCAuth.isLoggedIn()) await startApp();
    else if (TCAuth._erroreProfilo) renderDatabaseFermo();
    else renderLoginScreen();
    if (!TCAuth._erroreProfilo) clearTimeout(avvioRiprova);
  } catch (e) {
    console.error('[Avvio]', e);
    renderDatabaseFermo();
  } finally { clearTimeout(avviso); }
}

async function doLogin() {
  const nick = document.getElementById('login-nick')?.value?.trim();
  const pwd  = document.getElementById('login-pwd')?.value;
  const err  = document.getElementById('login-error');
  const btn  = document.getElementById('login-btn');
  if (!nick || !pwd) { if (err) err.textContent = 'Inserisci nickname e password'; return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Accesso in corso…'; }
  if (err) err.textContent = '';
  try {
    await TCAuth.login(nick, pwd);
    await startApp();
  } catch(e) {
    if (err) err.textContent = e.message;
    if (btn) { btn.disabled = false; btn.textContent = 'Accedi'; }
  }
}

// Dopo il login (o con una sessione già attiva): carica i dati e mostra l'app.
// I dati si leggono solo da autenticati: il database rifiuta le richieste anonime.
async function startApp() {
  await TCFactory.init();
  document.getElementById('login-overlay').style.display = 'none';
  Nav.init();
  Nav.show(Nav._fromHash(), Nav._paramFromHash()); // ricontrolla i permessi delle sezioni per l'utente
  renderApp();
  initCalendar();
  Messages.start();
  Ctrl.start();
  Presenze.start();
  MailBox.start();
  Salvaschermo.start();
  AvvisoClaude.start();
  if (typeof DtfCartella !== 'undefined') DtfCartella.avvia();   // cartella DTF: controllo ogni 5 minuti
  if (typeof SchedaOrdine !== 'undefined') SchedaOrdine.avvia(); // ?ordine=<id> dal QR del modulo, lettore di codici
}

// Claude bloccato dal tetto di spesa (o credito finito): riquadro rosso fisso in cima per gli admin,
// finché il cervello non torna a rispondere. Dal 21/12/2026 si era fermato per due giorni senza che nessuno lo sapesse.
const AvvisoClaude = {
  _timer: null,
  start() {
    if (!TCAuth.isAdmin()) return;
    this.controlla();
    this._timer = setInterval(() => this.controlla(), 5 * 60 * 1000);
  },
  stop() { clearInterval(this._timer); this._timer = null; document.getElementById('avviso-claude')?.remove(); },
  async controlla() {
    const { data, error } = await supabaseClient.rpc('tc_claude_stato');
    if (error) return;   // connessione assente: il riquadro resta com'è, si riprova tra 5 minuti
    let el = document.getElementById('avviso-claude');
    if (!data?.bloccato) { el?.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'avviso-claude'; el.className = 'avviso-claude'; el.setAttribute('role', 'alert'); document.body.appendChild(el); }
    const dal = new Date(data.dal).toLocaleString('it-IT', { timeZone: 'Europe/Rome', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    el.innerHTML = `<div class="avviso-claude-testo"><strong>Claude è bloccato: ${escapeHtml(data.motivo)}</strong>
      <span>Da ${escapeHtml(dal)} · ${data.mail} mail non analizzate: niente bozze, svincoli né risposte automatiche.</span></div>
      <a class="btn btn-sm avviso-claude-btn" href="https://platform.claude.com/spending/spend-limits" target="_blank" rel="noopener">Alza il limite</a>`;
  },
};

async function doLogout() {
  if (!(await uiConfirm('Vuoi uscire?', { ok: 'Esci' }))) return;
  Messages.stop();
  Ctrl.stop();
  Presenze.stop();
  MailBox.stop();
  Salvaschermo.stop();
  AvvisoClaude.stop();
  ['msg-modal', 'msg-compose-modal', 'ctrl-modal'].forEach(closeModal);
  TCFactory.reset();
  await TCAuth.logout();
  renderLoginScreen();
}

// ─────────────────────────────────────────────
// HELPERS UI
// ─────────────────────────────────────────────

function renderTagChip(name) {
  const color = TCFactory.getTagColor(name);
  return `<span class="chip" style="background:color-mix(in srgb, ${color} 14%, transparent);color:${color};">
    <span class="chip-dot" style="background:${color};"></span>${escapeHtml(name)}
  </span>`;
}

function renderPriorityChip(p) {
  if (!p) return '';
  return `<span class="chip" style="background:color-mix(in srgb, ${p.color} 12%, transparent);color:${p.color};">
    <span class="chip-dot" style="background:${p.color};"></span>${escapeHtml(p.label)}
  </span>`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// ─────────────────────────────────────────────
// ICONE SVG
// ─────────────────────────────────────────────

const Icons = {
  shirt: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M20.38 3.46L16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.57a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.57a2 2 0 0 0-1.34-2.23z"/></svg>`,
  plus: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  check: (s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="20 6 9 17 4 12"/></svg>`,
  x: (s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  search: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  settings: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  moon: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  sun: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`,
  paperclip: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`,
  archive: (s=14) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>`,
  archiveRestore: (s=14) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><path d="M9 13l3-3 3 3"/><line x1="12" y1="10" x2="12" y2="17"/></svg>`,
  maglietta: (s=14) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M20.38 3.46L16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"/></svg>`,
  attenzione: (s=16) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" fill="currentColor"/><line x1="12" y1="9" x2="12" y2="13.5" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="17.2" r="1.4" fill="#fff"/></svg>`,
  pacco: (s=14) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5"/><line x1="12" y1="13" x2="12" y2="21"/><line x1="7.5" y1="5.5" x2="16.5" y2="10.5"/></svg>`,
  truck: (s=14) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>`,
  trash: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>`,
  edit: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`,
  flag: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>`,
  tag: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`,
  grafico: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><line x1="4" y1="20" x2="20" y2="20"/><rect x="6" y="11" width="3" height="7"/><rect x="11" y="6" width="3" height="12"/><rect x="16" y="13" width="3" height="5"/></svg>`,
  printer: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>`,
  magic: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M15 4V2"/><path d="M15 16v-2"/><path d="M8 9h2"/><path d="M20 9h2"/><path d="M17.8 11.8 19 13"/><path d="M15 9h.01"/><path d="M17.8 6.2 19 5"/><path d="m3 21 9-9"/><path d="M12.2 6.2 11 5"/></svg>`,
  logOut: (s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>`,
  users: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  clock: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  lock: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
  arrowUp: (s=13) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="18 15 12 9 6 15"/></svg>`,
  arrowDown: (s=13) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="6 9 12 15 18 9"/></svg>`,
  chevronLeft: (s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="15 18 9 12 15 6"/></svg>`,
  chevronRight: (s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="9 18 15 12 9 6"/></svg>`,
  checkCircle: (color='currentColor', s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
  package: (s=20) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>`,
  calendarDays: (s=15) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01"/></svg>`,
  receipt: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M5 2h14v20l-3-2-2 2-2-2-2 2-2-2-3 2z"/><line x1="9" y1="7" x2="15" y2="7"/><line x1="9" y1="11" x2="15" y2="11"/><line x1="9" y1="15" x2="13" y2="15"/></svg>`,
  wallet: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3"/><path d="M21 8h-5a3 3 0 0 0 0 6h5a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1z"/><line x1="16" y1="11" x2="16.01" y2="11"/></svg>`,
  idBadge: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="11" r="2.5"/><path d="M5.5 17a3.5 3.5 0 0 1 7 0"/><line x1="15" y1="10" x2="18" y2="10"/><line x1="15" y1="14" x2="18" y2="14"/></svg>`,
  menu: (s=20) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>`,
  eye: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`,
  panelClose: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><rect x="3" y="3" width="18" height="18" rx="3"/><line x1="9" y1="3" x2="9" y2="21"/><polyline points="16 15 13 12 16 9"/></svg>`,
  panelOpen: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><rect x="3" y="3" width="18" height="18" rx="3"/><line x1="9" y1="3" x2="9" y2="21"/><polyline points="13 9 16 12 13 15"/></svg>`,
  zap: (s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  image: (s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  copy: (s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  mail: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>`,
  download: (s=14) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  reply: (s=14) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>`,
  messageCircle: (s=18) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`,
  link: (s=16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
  // Marchio Creative System (la "S"): nero sul chiaro, bianco sullo scuro
};

window.Icons = Icons;


// ═════════════════════════════════════════════════════════════
// CALENDARIO AZIENDALE
// ═════════════════════════════════════════════════════════════

const CAL_MODE_KEY = 'tcf_cal_mode';
const PLANNER_LAYERS_KEY = 'tcf_planner_layers';

const CalState = {
  mode: ['week','month','year'].includes(localStorage.getItem(CAL_MODE_KEY)) ? localStorage.getItem(CAL_MODE_KEY) : 'month',
  year: new Date().getFullYear(),
  month: new Date().getMonth(),   // usato dalla vista mese
  weekStart: startOfWeek(new Date()),
  pickerOpen: false,
  editingEvent: null,
  eventListOpen: false,
  slide: 0,                        // direzione dell'ultima navigazione, per l'animazione
  layers: loadPlannerLayers(),     // selettori attivi: ferie / eventi / scadenze
};

// Data locale in formato YYYY-MM-DD (toISOString userebbe UTC e sbaglierebbe giorno dopo mezzanotte)
function localISODate(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

function startOfWeek(d) {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  r.setDate(r.getDate() - ((r.getDay() + 6) % 7)); // lunedì
  return r;
}

// ── Selettori del Planner (multi-selezione) ──
// Solo ferie ed eventi: gli ordini (scadenze) non stanno più nel Planner
const PLANNER_LAYERS = [
  { id: 'ferie',    label: 'Ferie',    color: '#f97316', emoji: '🏖' },
  { id: 'eventi',   label: 'Eventi',   color: '#6366f1', emoji: '📅' },
];

function loadPlannerLayers() {
  try {
    const saved = JSON.parse(localStorage.getItem(PLANNER_LAYERS_KEY));
    const scelti = Array.isArray(saved) ? saved.filter(id => ['ferie','eventi'].includes(id)) : [];
    if (scelti.length) return scelti;
  } catch {}
  return ['ferie', 'eventi'];   // di default ferie ed eventi
}

function togglePlannerLayer(id) {
  const on = CalState.layers.includes(id);
  CalState.layers = on ? CalState.layers.filter(l => l !== id) : [...CalState.layers, id];
  try { localStorage.setItem(PLANNER_LAYERS_KEY, JSON.stringify(CalState.layers)); } catch {}
  renderCalendarSection();
}

// Indice scadenze ordini per data, ricalcolato a ogni render
let _deadlineIndex = {};
function buildDeadlineIndex() {
  const idx = {};
  TCFactory.getOrdersToDeliver().forEach(o => {
    const dl = TCFactory.getEffectiveDeadline(o);
    if (!dl) return;
    (idx[dl.date] = idx[dl.date] || []).push({ order: o, auto: dl.auto });
  });
  Object.values(idx).forEach(list => list.sort((a, b) =>
    TCFactory.getPriorityRank(a.order.priorityId) - TCFactory.getPriorityRank(b.order.priorityId)));
  _deadlineIndex = idx;
  return idx;
}

// Elementi da mostrare in un giorno, secondo i selettori attivi
function plannerItemsForDate(dateStr) {
  const L = CalState.layers;
  const items = [];

  TCFactory.getEventsForDate(dateStr).forEach(e => {
    const layer = e.event_type === 'ferie' ? 'ferie' : 'eventi';
    if (e.event_type !== 'chiusura' && !L.includes(layer)) return;   // le chiusure si vedono sempre
    items.push({
      kind: 'event', key: 'e:' + e.id, eventId: e.id, color: e.color, text: getEventChipText(e),
      sub: e.event_type !== 'ferie' && (e.user_ids || []).length ? '👥 ' + e.user_ids.join(', ') : '',
      open: `openCalEventDialog('${e.id}',null)`,
    });
  });

  if (L.includes('scadenze')) {
    (_deadlineIndex[dateStr] || []).forEach(({ order: o, auto }) => {
      const client = TCFactory.getClient(o.clientId);
      const subParts = [client ? TCFactory.clientName(client) : ''].filter(Boolean);
      items.push({
        kind: 'order', key: 'o:' + o.id, orderId: o.id, auto, urgent: isUrgentOrder(o), color: TCFactory.getPriority(o.priorityId)?.color || '#64748b',
        text: '📦 ' + o.nome, sub: subParts.join(' · '),
        open: `openOrderDetail('${o.id}')`,
      });
    });
  }

  // Ordine manuale del giorno (trascinamento); gli elementi nuovi vanno in fondo
  const manual = TCFactory.getPlannerOrder()[dateStr] || [];
  const rank = (it) => { const i = manual.indexOf(it.key); return i < 0 ? Infinity : i; };
  return items.map((it, i) => ({ it, i })).sort((a, b) => rank(a.it) - rank(b.it) || a.i - b.i).map(x => x.it);
}

function renderPlannerChip(item, compact = false, dateStr = null) {
  const drag = dateStr
    ? `draggable="true" data-key="${item.key}" ondragstart="plannerDragStart(event,'${item.key}','${dateStr}')" ondragend="plannerDragEnd()"` : '';
  return `<button type="button" class="pl-chip ${item.kind === 'order' ? 'pl-chip-order' : ''} ${item.urgent ? 'pl-chip-urgent' : ''} ${compact ? 'pl-chip-compact' : ''}"
    style="--ev:${item.color};" ${drag} onclick="event.stopPropagation();${item.open}" title="${escapeHtml(item.text + (item.sub ? ' — ' + item.sub : ''))}${drag ? ' · trascinalo su un altro giorno o riordinalo' : ''}">
    <span class="pl-chip-title">${escapeHtml(item.text)}</span>
    ${item.sub && !compact ? `<span class="pl-chip-sub">${escapeHtml(item.sub)}</span>` : ''}
  </button>`;
}

const EVENT_TYPES = [
  { id:'impegno', label:'Impegno', color:'#6366f1' },
  { id:'ferie',   label:'Ferie',   color:'#f97316' },
  { id:'scadenza',label:'Scadenza',color:'#ef4444' },
  { id:'chiusura',label:'Chiusura',color:'#111827' },   // azienda chiusa: si fermano task e automazioni
];

async function initCalendar() {
  await TCFactory.loadCalendarEvents();
  renderCalendarSection();
}

function renderCalendarSection() {
  const root = document.getElementById('calendar-root');
  if (!root) return;

  root.innerHTML = `<div class="glass-card planner-card">${renderCalendarBody()}</div>`;
  CalState.slide = 0;
  bindPlannerGestures(root);
}

// Frecce ← → da tastiera e swipe su touch per scorrere settimane/mesi/anni
function bindPlannerGestures(root) {
  if (root._gesturesBound) return;
  root._gesturesBound = true;

  document.addEventListener('keydown', (e) => {
    if (Nav.current !== 'planner') return;
    if (e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (document.querySelector('.modal-overlay.active')) return;
    if (e.key === 'ArrowLeft')  { e.preventDefault(); calNav(-1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); calNav(1); }
  });

  let x0 = null, y0 = null;
  root.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  root.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0;
    const dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) calNav(dx < 0 ? 1 : -1);
  });
}

function calcCalendarStats(year) {
  const events = TCFactory.getCalendarEvents().filter(ev => {
    // Considera solo eventi che cadono nell'anno visualizzato
    return ev.date_from.slice(0, 4) === String(year) || ev.date_to.slice(0, 4) === String(year);
  });

  const stats = {}; // { nickname: { ferie: days, impegno: days, scadenza: days } }

  events.forEach(ev => {
    const d1   = new Date(ev.date_from + 'T00:00:00');
    const d2   = new Date(ev.date_to   + 'T00:00:00');
    const days = Math.round((d2 - d1) / 86400000) + 1;
    (ev.user_ids || []).forEach(user => {
      if (!stats[user]) stats[user] = { ferie: 0, impegno: 0, scadenza: 0 };
      const type = ev.event_type || 'impegno';
      stats[user][type] = (stats[user][type] || 0) + days;
    });
  });

  return stats;
}

function calPeriodLabel() {
  const MESI_LUNGHI = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];
  if (CalState.mode === 'year')  return String(CalState.year);
  if (CalState.mode === 'month') return `${MESI_LUNGHI[CalState.month]} ${CalState.year}`;
  const ws = CalState.weekStart;
  const we = new Date(ws); we.setDate(ws.getDate() + 6);
  const fmt = (d, withYear) => d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) });
  return `${fmt(ws, ws.getFullYear() !== we.getFullYear())} – ${fmt(we, true)}`;
}

function renderCalendarBody() {
  const MESI = ['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic'];
  buildDeadlineIndex();

  // Statistiche utenti per anno
  const stats = calcCalendarStats(CalState.year);
  const statsEntries = Object.entries(stats).sort((a, b) => a[0].localeCompare(b[0]));

  const statsSection = statsEntries.length > 0 && (CalState.layers.includes('ferie') || CalState.layers.includes('eventi')) ? `
    <div style="padding:10px 16px;border-bottom:1px solid var(--border);background:var(--bg-secondary);">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
        <span style="font-size:0.72rem;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.06em;">Statistiche ${CalState.year}</span>
        <span style="margin-left:auto;display:flex;gap:6px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="openStaffReport('ferie')">🏖 Riepilogo ferie</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="openStaffReport('eventi')">📅 Riepilogo eventi</button>
        </span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        ${statsEntries.map(([user, s]) => {
          const u = escapeHtml(user).replace(/'/g, '&#39;');
          const eventi = (s.impegno || 0) + (s.scadenza || 0);
          return `
          <div style="background:var(--bg-card);border:1px solid var(--border-light);border-radius:var(--radius-md);padding:6px 8px 6px 12px;display:flex;align-items:center;gap:8px;">
            <span style="font-size:0.82rem;font-weight:700;">${escapeHtml(user)}</span>
            ${eventi > 0  ? `<button type="button" class="stat-chip" style="--c:#6366f1;" onclick="openStaffReport('eventi','${u}')" title="Giorni di eventi di ${escapeHtml(user)}">📅 ${eventi}gg</button>` : ''}
            ${s.ferie > 0 ? `<button type="button" class="stat-chip" style="--c:#f97316;" onclick="openStaffReport('ferie','${u}')" title="Giorni di ferie di ${escapeHtml(user)}">🏖 ${s.ferie}gg</button>` : ''}
          </div>`;
        }).join('')}
      </div>
    </div>` : '';

  const unit = { week: 'settimana', month: 'mese', year: 'anno' }[CalState.mode];
  const modes = [['week','Settimana'],['month','Mese'],['year','Anno']];

  // Controlli navigazione
  const nav = `
    <div class="planner-toolbar">
      <div class="planner-nav">
        <button class="btn-icon" onclick="calNav(-1)" aria-label="${unit === 'settimana' ? 'Settimana precedente' : unit === 'mese' ? 'Mese precedente' : 'Anno precedente'}">${Icons.chevronLeft()}</button>
        <div style="position:relative;">
          <button class="btn btn-ghost btn-sm planner-period" onclick="toggleCalPicker()" aria-expanded="${CalState.pickerOpen}" aria-haspopup="true">
            ${calPeriodLabel()}
            ${Icons.calendarDays(13)}
          </button>
          ${CalState.pickerOpen ? `
            <div class="popover glass" role="menu">
              ${MESI.map((m,i) => `<button class="btn ${CalState.mode==='month' && CalState.month===i?'btn-primary':'btn-ghost'} btn-sm" role="menuitem" onclick="calGoMonth(${i})">${m}</button>`).join('')}
              <button class="btn btn-ghost btn-sm" role="menuitem" style="grid-column:span 4;" onclick="calGoAnnual()">Vista annuale ${CalState.year}</button>
            </div>` : ''}
        </div>
        <button class="btn-icon" onclick="calNav(1)" aria-label="${unit === 'settimana' ? 'Settimana successiva' : unit === 'mese' ? 'Mese successivo' : 'Anno successivo'}">${Icons.chevronRight()}</button>
        <button class="btn btn-secondary btn-sm" onclick="calToday()">Oggi</button>
      </div>
      <div class="segmented" role="tablist" aria-label="Vista calendario">
        ${modes.map(([id, label]) => `<button role="tab" aria-selected="${CalState.mode===id}" class="${CalState.mode===id?'active':''}" onclick="calSetMode('${id}')">${label}</button>`).join('')}
      </div>
    </div>`;

  const layersBar = `
    <div class="planner-layers" role="group" aria-label="Cosa mostrare">
      ${PLANNER_LAYERS.map(l => {
        const on = CalState.layers.includes(l.id);
        return `<button type="button" class="layer-toggle ${on ? 'on' : ''}" style="--layer:${l.color};" aria-pressed="${on}" onclick="togglePlannerLayer('${l.id}')">
          <span class="layer-check" aria-hidden="true">${on ? '✓' : ''}</span>${l.emoji} ${l.label}
        </button>`;
      }).join('')}
      ${CalState.layers.includes('scadenze') ? renderDeadlineSummary() : ''}
    </div>`;

  const slideCls = CalState.slide > 0 ? 'slide-next' : CalState.slide < 0 ? 'slide-prev' : '';
  let body;
  if (CalState.mode === 'year') {
    const months = Array.from({length:12}, (_,i) => renderMiniMonth(CalState.year, i));
    body = `<div class="cal-annual-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:0;padding:12px 16px;">
      ${months.join('')}
    </div>`;
  } else if (CalState.mode === 'month') {
    body = renderFullMonth(CalState.year, CalState.month);
  } else {
    body = renderWeek(CalState.weekStart);
  }
  return nav + layersBar + statsSection + `<div class="planner-body ${slideCls}">${body}</div>` + renderEventList();
}

function renderWeek(weekStart) {
  const GG    = ['Lun','Mar','Mer','Gio','Ven','Sab','Dom'];
  const today = localISODate(new Date());

  const cols = GG.map((g, i) => {
    const d       = new Date(weekStart); d.setDate(weekStart.getDate() + i);
    const dateStr = localISODate(d);
    const items   = plannerItemsForDate(dateStr);
    const isToday = dateStr === today;
    const isPast  = dateStr < today;

    return `
      <div class="week-col ${isToday ? 'today' : ''} ${i >= 5 ? 'weekend' : ''} ${isPast ? 'past' : ''}" ${plannerDropAttrs(dateStr)}>
        <div class="week-col-head">
          <span class="week-col-day">${g}</span>
          <span class="week-col-num">${d.getDate()}</span>
        </div>
        <div class="week-col-events">${items.map(it => renderPlannerChip(it, false, dateStr)).join('')}</div>
        <button type="button" class="week-add" onclick="openCalEventDialog(null,'${dateStr}')" aria-label="Aggiungi evento il ${d.toLocaleDateString('it-IT',{day:'numeric',month:'long'})}">${Icons.plus(13)}</button>
      </div>`;
  }).join('');

  return `<div class="cal-week">${cols}</div>`;
}

// ── Trascinamento nel Planner ──
// Su un altro giorno: l'ordine prende quella deadline, l'evento si sposta mantenendo la durata.
// Nello stesso giorno: cambia l'ordine degli elementi (condiviso tra tutti).

let _drag = null;   // { key, from }

function plannerDropAttrs(dateStr) {
  return `ondragover="plannerDragOver(event)" ondragleave="plannerDragLeave(event)" ondrop="plannerDrop(event,'${dateStr}')"`;
}

function plannerDragStart(e, key, fromDate) {
  _drag = { key, from: fromDate };
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', key);   // Firefox richiede dati per avviare il trascinamento
  document.body.classList.add('planner-dragging');
  const el = e.currentTarget;
  requestAnimationFrame(() => el.classList.add('dragging'));
}

function plannerClearIndicators() {
  document.querySelectorAll('.drop-target, .drop-before, .drop-after').forEach(el => el.classList.remove('drop-target', 'drop-before', 'drop-after'));
}

function plannerDragEnd() {
  _drag = null;
  document.body.classList.remove('planner-dragging');
  document.querySelectorAll('.pl-chip.dragging').forEach(el => el.classList.remove('dragging'));
  plannerClearIndicators();
}

// Elemento sotto il puntatore e se il rilascio va prima o dopo di lui
function plannerDropSlot(e) {
  const chip = e.target.closest?.('.pl-chip[data-key]');
  if (!chip || chip.dataset.key === _drag?.key) return null;
  const r = chip.getBoundingClientRect();
  return { chip, before: e.clientY < r.top + r.height / 2 };
}

function plannerDragOver(e) {
  if (!_drag) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  plannerClearIndicators();
  e.currentTarget.classList.add('drop-target');
  const slot = plannerDropSlot(e);
  if (slot) slot.chip.classList.add(slot.before ? 'drop-before' : 'drop-after');
}

function plannerDragLeave(e) {
  if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove('drop-target');
}

async function plannerDrop(e, dateStr) {
  e.preventDefault();
  if (!_drag) return;
  const { key, from } = _drag;
  const slot = plannerDropSlot(e);
  const cell = e.currentTarget;
  plannerDragEnd();

  // Nuova sequenza del giorno di destinazione, come appare a schermo
  const keys = [...cell.querySelectorAll('.pl-chip[data-key]')].map(c => c.dataset.key).filter(k => k !== key);
  let at = keys.length;
  if (slot) at = keys.indexOf(slot.chip.dataset.key) + (slot.before ? 0 : 1);
  keys.splice(at, 0, key);

  try {
    if (dateStr !== from) await plannerMoveItem(key, from, dateStr);
    await TCFactory.savePlannerDay(dateStr, keys, dateStr !== from ? from : null);
  } catch (err) {
    console.error('[planner]', err);
    showToast('Impossibile spostare l\'elemento', 'error');
  }
  renderCalendarSection();
  renderOrderList();
}

async function plannerMoveItem(key, from, to) {
  const kind = key.slice(0, 1), id = key.slice(2);
  const label = TCFactory.formatDate(to, { day: 'numeric', month: 'long' });

  if (kind === 'o') {
    const o = TCFactory.getOrderById(id);
    await TCFactory.updateOrder(id, { deadline: to });
    TCFactory._log('Scadenza spostata', id, o?.nome, { da: o?.deadline || null, a: to });
    showToast(`"${o?.nome}" → scadenza ${label}`);
    return;
  }

  // Evento: sposta tutto l'intervallo della stessa distanza
  const ev = TCFactory.getCalendarEvents().find(x => x.id === id);
  if (!ev) return;
  const days = Math.round((new Date(to + 'T00:00:00') - new Date(from + 'T00:00:00')) / 86400000);
  const shift = (d) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + days); return localISODate(x); };
  await TCFactory.moveCalendarEvent(id, shift(ev.date_from), shift(ev.date_to));
  showToast(`"${ev.title}" spostato${ev.date_from !== ev.date_to ? ' (stessa durata)' : ''} → ${label}`);
}

// Riepilogo scadenze: in ritardo + prossimi 7 giorni (cliccabili)
function renderDeadlineSummary() {
  const today = localISODate(new Date());
  const in7   = localISODate(new Date(Date.now() + 7 * 86400000));
  let late = 0, soon = 0;
  Object.entries(_deadlineIndex).forEach(([date, list]) => {
    if (date < today) late += list.length;
    else if (date <= in7) soon += list.length;
  });
  return `<div class="deadline-summary">
    <button type="button" class="summary-pill late" ${late ? '' : 'disabled'} onclick="openDeadlineList('late')">${late} in ritardo</button>
    <button type="button" class="summary-pill soon" ${soon ? '' : 'disabled'} onclick="openDeadlineList('soon')">${soon} nei prossimi 7 giorni</button>
  </div>`;
}

function openDeadlineList(which) {
  const today = localISODate(new Date());
  const in7   = localISODate(new Date(Date.now() + 7 * 86400000));
  const rows = Object.entries(_deadlineIndex)
    .filter(([date]) => which === 'late' ? date < today : date >= today && date <= in7)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .flatMap(([date, list]) => list.map(x => ({ date, ...x })));

  const modal = document.getElementById('day-modal');
  modal.innerHTML = `
    <div class="modal" style="max-width:520px;">
      <div class="modal-header">
        <h2 style="font-size:1rem;">${which === 'late' ? 'Ordini in ritardo' : 'Scadenze nei prossimi 7 giorni'}</h2>
        <button class="btn-icon" onclick="closeModal('day-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <div class="modal-body" style="gap:8px;">
        ${rows.map(({ date, order: o, auto }) => {
          const p = TCFactory.getPriority(o.priorityId);
          const client = TCFactory.getClient(o.clientId);
          return `<button type="button" class="day-order-row" onclick="closeModal('day-modal');openOrderDetail('${o.id}')">
            <span class="day-order-bar" style="background:${p?.color || '#64748b'};"></span>
            <span style="flex:1;min-width:0;">
              <strong style="display:block;font-size:0.88rem;">${escapeHtml(o.nome)}</strong>
              <span style="font-size:0.75rem;color:var(--text-muted);">${client ? escapeHtml(TCFactory.clientName(client)) + ' · ' : ''}${TCFactory.formatDate(date)}</span>
            </span>
            ${renderPriorityChip(p)}
          </button>`;
        }).join('')}
      </div>
    </div>`;
  modal.classList.add('active');
  modal.onclick = e => { if (e.target === modal) closeModal('day-modal'); };
}

function getEventChipText(ev) {
  const users = ev.user_ids || [];
  if (ev.event_type === 'ferie') {
    // Mostra direttamente i nomi di chi è in ferie
    return '🏖 ' + (users.length > 0 ? users.join(', ') : ev.title);
  }
  if (ev.event_type === 'chiusura') return '🔒 ' + ev.title;
  // Impegno / Scadenza: titolo + coinvolti in piccolo
  const icon = ev.event_type === 'scadenza' ? '⚠ ' : '';
  const userStr = users.length > 0
    ? ' · ' + users.slice(0, 2).join(', ') + (users.length > 2 ? ` +${users.length-2}` : '')
    : '';
  return icon + ev.title + userStr;
}

function renderMiniMonth(year, month) {
  const MESI = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];
  const GG   = ['L','M','M','G','V','S','D'];
  const firstDay = new Date(year, month, 1).getDay();
  const offset   = firstDay === 0 ? 6 : firstDay - 1;
  const lastDate = new Date(year, month + 1, 0).getDate();
  const today    = localISODate(new Date());

  const cells = [];
  for (let i = 0; i < offset; i++) cells.push('<div></div>');
  for (let d = 1; d <= lastDate; d++) {
    const dateStr = `${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const items   = plannerItemsForDate(dateStr);
    const isToday = dateStr === today;
    const dots = items.slice(0,3).map(e => `<div style="width:5px;height:5px;border-radius:50%;background:${e.color};"></div>`).join('');
    cells.push(`<div onclick="${items.length ? `openDayPopup('${dateStr}')` : `openCalEventDialog(null,'${dateStr}')`}" style="text-align:center;font-size:0.7rem;cursor:pointer;padding:2px;border-radius:4px;${isToday?'background:var(--brand-gold);color:#fff;font-weight:700;':''}">
      <div>${d}</div>
      <div style="display:flex;gap:1px;justify-content:center;min-height:6px;">${dots}</div>
    </div>`);
  }

  return `<div style="padding:8px;border:1px solid var(--border-light);border-radius:var(--radius-md);margin:4px;">
    <div style="font-size:0.75rem;font-weight:700;color:var(--text-muted);text-align:center;margin-bottom:6px;cursor:pointer;" onclick="calGoMonth(${month})">${MESI[month]}</div>
    <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:1px;">
      ${GG.map(g => `<div style="text-align:center;font-size:0.6rem;color:var(--text-muted);font-weight:700;">${g}</div>`).join('')}
      ${cells.join('')}
    </div>
  </div>`;
}

function renderFullMonth(year, month) {
  const GG   = ['Lun','Mar','Mer','Gio','Ven','Sab','Dom'];
  const firstDay = new Date(year, month, 1).getDay();
  const offset   = firstDay === 0 ? 6 : firstDay - 1;
  const lastDate = new Date(year, month + 1, 0).getDate();
  const today    = localISODate(new Date());
  const MAX_VISIBLE = 3;

  const cells = [];
  for (let i = 0; i < offset; i++) cells.push('<div class="month-cell empty"></div>');

  for (let d = 1; d <= lastDate; d++) {
    const dateStr = `${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const items   = plannerItemsForDate(dateStr);
    const isToday = dateStr === today;
    const hidden  = items.length - MAX_VISIBLE;

    cells.push(`
      <div class="month-cell ${isToday ? 'today' : ''}" ${plannerDropAttrs(dateStr)} onclick="${items.length > 0 ? `openDayPopup('${dateStr}')` : `openCalEventDialog(null,'${dateStr}')`}">
        <div class="month-cell-num">${d}</div>
        ${items.slice(0, MAX_VISIBLE).map(it => renderPlannerChip(it, true, dateStr)).join('')}
        ${hidden > 0 ? `<button type="button" class="month-more" onclick="event.stopPropagation();openDayPopup('${dateStr}')">+ altri ${hidden}</button>` : ''}
      </div>`);
  }

  return `<div class="month-wrap">
    <div class="month-grid">
      ${GG.map(g => `<div class="month-head">${g}</div>`).join('')}
      ${cells.join('')}
    </div>
  </div>`;
}

function openDayPopup(dateStr) {
  buildDeadlineIndex();
  const items  = plannerItemsForDate(dateStr);
  const modal  = document.getElementById('day-modal');
  const label  = new Date(dateStr + 'T00:00:00').toLocaleDateString('it-IT', {weekday:'long', day:'numeric', month:'long', year:'numeric'});

  modal.innerHTML = `
    <div class="modal" style="max-width:480px;">
      <div class="modal-header">
        <h2 style="font-size:1rem;text-transform:capitalize;">${label}</h2>
        <button class="btn-icon" onclick="closeModal('day-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <div class="modal-body" style="gap:6px;">
        ${items.length === 0 ? `<p style="color:var(--text-muted);font-size:0.85rem;">Niente in programma.</p>` :
          items.map(it => renderPlannerChip({ ...it, open: `closeModal('day-modal');${it.open}` })).join('')}
        <button class="btn btn-primary btn-sm" style="align-self:flex-start;margin-top:6px;" onclick="closeModal('day-modal');openCalEventDialog(null,'${dateStr}')">+ Aggiungi evento</button>
      </div>
    </div>`;
  modal.classList.add('active');
  modal.onclick = e => { if (e.target === modal) closeModal('day-modal'); };
}

// ── Riepilogo ferie / eventi per persona, diviso per mese ──

const StaffReport = { type: 'ferie', user: '', year: new Date().getFullYear() };

function openStaffReport(type, user = '') {
  Object.assign(StaffReport, { type, user, year: CalState.year });
  renderStaffReport();
  const modal = document.getElementById('day-modal');
  modal.classList.add('active');
  modal.onclick = e => { if (e.target === modal) closeModal('day-modal'); };
}

function setStaffReport(key, value) { StaffReport[key] = value; renderStaffReport(); }

// { persona: { mese(0-11): [{ day, ev }] } } per l'anno e il tipo scelti
function buildStaffReport() {
  const year = StaffReport.year;
  const isFerie = StaffReport.type === 'ferie';
  const data = {};
  TCFactory.getCalendarEvents()
    .filter(ev => (ev.event_type === 'ferie') === isFerie)
    .forEach(ev => {
      const users = (ev.user_ids && ev.user_ids.length) ? ev.user_ids : ['(nessuno)'];
      const d = new Date(ev.date_from + 'T00:00:00');
      const end = new Date(ev.date_to + 'T00:00:00');
      for (; d <= end; d.setDate(d.getDate() + 1)) {
        if (d.getFullYear() !== year) continue;
        users.forEach(u => {
          const m = d.getMonth();
          ((data[u] = data[u] || {})[m] = data[u][m] || []).push({ day: d.getDate(), ev });
        });
      }
    });
  return data;
}

function renderStaffReport() {
  const MESI = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];
  const isFerie = StaffReport.type === 'ferie';
  const data  = buildStaffReport();
  const users = Object.keys(data).sort((a, b) => a.localeCompare(b, 'it'));
  const shown = StaffReport.user ? users.filter(u => u === StaffReport.user) : users;

  const monthBlock = (m, entries) => {
    entries.sort((a, b) => a.day - b.day);
    const giorni = new Set(entries.map(e => e.day)).size;
    let body;
    if (isFerie) {
      // Giorni consecutivi raggruppati: 8–10, 14, 20–24
      const days = [...new Set(entries.map(e => e.day))];
      const parts = [];
      for (let i = 0; i < days.length; i++) {
        let j = i;
        while (j + 1 < days.length && days[j + 1] === days[j] + 1) j++;
        parts.push(i === j ? `${days[i]}` : `${days[i]}–${days[j]}`);
        i = j;
      }
      body = `<div class="report-days">${parts.map(p => `<span class="report-day">${p}</span>`).join('')}</div>`;
    } else {
      // Un evento per riga, con i suoi giorni nel mese
      const byEvent = new Map();
      entries.forEach(({ day, ev }) => { if (!byEvent.has(ev.id)) byEvent.set(ev.id, { ev, days: [] }); byEvent.get(ev.id).days.push(day); });
      body = [...byEvent.values()].map(({ ev, days }) => {
        const label = days.length > 1 ? `${days[0]}–${days[days.length - 1]}` : `${days[0]}`;
        const type  = EVENT_TYPES.find(t => t.id === ev.event_type) || EVENT_TYPES[0];
        return `<button type="button" class="report-event" style="--ev:${ev.color};" onclick="closeModal('day-modal');openCalEventDialog('${ev.id}',null)">
          <span class="report-event-days">${label}</span>
          <span class="report-event-title">${escapeHtml(ev.title)}</span>
          <span class="report-event-type">${type.label}</span>
        </button>`;
      }).join('');
    }
    return `<div class="report-month">
      <div class="report-month-head"><strong>${MESI[m]}</strong><span>${giorni} ${giorni === 1 ? 'giorno' : 'giorni'}</span></div>
      ${body}
    </div>`;
  };

  const personBlock = (u) => {
    const months = Object.keys(data[u]).map(Number).sort((a, b) => a - b);
    const tot = months.reduce((s, m) => s + new Set(data[u][m].map(e => e.day)).size, 0);
    return `<section class="report-person">
      <div class="report-person-head">
        <span class="user-avatar" aria-hidden="true">${escapeHtml(u.charAt(0).toUpperCase())}</span>
        <strong>${escapeHtml(u)}</strong>
        <span class="report-total">${tot} ${tot === 1 ? 'giorno' : 'giorni'} nel ${StaffReport.year}</span>
      </div>
      ${months.map(m => monthBlock(m, data[u][m])).join('')}
    </section>`;
  };

  document.getElementById('day-modal').innerHTML = `
    <div class="modal" style="max-width:640px;" role="dialog" aria-modal="true" aria-labelledby="sr-title">
      <div class="modal-header">
        <h2 id="sr-title">${isFerie ? '🏖 Ferie' : '📅 Eventi'} per persona</h2>
        <button class="btn-icon" onclick="closeModal('day-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <div class="report-controls">
        <div class="segmented" role="tablist" aria-label="Tipo">
          <button role="tab" aria-selected="${isFerie}" class="${isFerie ? 'active' : ''}" onclick="setStaffReport('type','ferie')">Ferie</button>
          <button role="tab" aria-selected="${!isFerie}" class="${!isFerie ? 'active' : ''}" onclick="setStaffReport('type','eventi')">Eventi</button>
        </div>
        <div class="report-year">
          <button class="btn-icon" onclick="setStaffReport('year', StaffReport.year - 1)" aria-label="Anno precedente">${Icons.chevronLeft()}</button>
          <strong>${StaffReport.year}</strong>
          <button class="btn-icon" onclick="setStaffReport('year', StaffReport.year + 1)" aria-label="Anno successivo">${Icons.chevronRight()}</button>
        </div>
        <select class="form-select filter-select" aria-label="Persona" onchange="setStaffReport('user', this.value)">
          <option value="">Tutto lo staff</option>
          ${users.map(u => `<option value="${escapeHtml(u)}" ${u === StaffReport.user ? 'selected' : ''}>${escapeHtml(u)}</option>`).join('')}
          ${StaffReport.user && !users.includes(StaffReport.user) ? `<option selected>${escapeHtml(StaffReport.user)}</option>` : ''}
        </select>
      </div>
      <div class="modal-body report-body">
        ${shown.length === 0
          ? `<p style="color:var(--text-muted);font-size:0.88rem;text-align:center;padding:20px 0;">Nessun${isFerie ? 'a ferie' : ' evento'} nel ${StaffReport.year}${StaffReport.user ? ' per ' + escapeHtml(StaffReport.user) : ''}.</p>`
          : shown.map(personBlock).join('')}
      </div>
    </div>`;
}

// Lista eventi collassabile
function renderEventList() {
  const showFerie  = CalState.layers.includes('ferie');
  const showEventi = CalState.layers.includes('eventi');
  if (!showFerie && !showEventi) return '';
  const all    = [...TCFactory.getCalendarEvents()]
    .filter(e => e.event_type === 'ferie' ? showFerie : showEventi)
    .sort((a,b) => a.date_from.localeCompare(b.date_from));
  const today  = localISODate(new Date());
  const nextIdx = all.findIndex(e => e.date_to >= today);

  const itemsHtml = all.map((e, i) => {
    const typeInfo = EVENT_TYPES.find(t => t.id === e.event_type) || EVENT_TYPES[0];
    const users    = e.user_ids || [];
    const isPast   = e.date_to < today;
    const isNext   = i === nextIdx;
    const isMulti  = e.date_from !== e.date_to;
    const dfrom = new Date(e.date_from+'T00:00:00').toLocaleDateString('it-IT',{day:'2-digit',month:'short',year:'2-digit'});
    const dto   = new Date(e.date_to+'T00:00:00').toLocaleDateString('it-IT',{day:'2-digit',month:'short',year:'2-digit'});
    const dateStr = isMulti ? `${dfrom} → ${dto}` : dfrom;

    return `<div id="${isNext ? 'next-event-item' : ''}"
      onclick="openCalEventDialog('${e.id}',null)"
      style="display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:var(--radius-md);cursor:pointer;
             border:1px solid var(--border-light);
             ${isNext ? 'border-color:var(--brand-gold);box-shadow:0 0 0 2px color-mix(in srgb,var(--brand-gold) 20%,transparent);' : ''}
             ${isPast ? 'opacity:0.45;' : ''}
             background:var(--bg-card);">
      <div style="width:4px;border-radius:2px;background:${typeInfo.color};align-self:stretch;flex-shrink:0;"></div>
      <div style="flex:1;min-width:0;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span style="font-size:0.82rem;font-weight:700;">${escapeHtml(getEventChipText(e))}</span>
          <span style="font-size:0.67rem;background:${typeInfo.color}22;color:${typeInfo.color};border-radius:4px;padding:1px 6px;">${typeInfo.label}</span>
          ${isNext ? '<span style="font-size:0.67rem;background:var(--brand-gold)22;color:var(--brand-gold);border-radius:4px;padding:1px 6px;font-weight:700;">prossimo</span>' : ''}
        </div>
        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">📅 ${dateStr}</div>
        ${users.length && e.event_type !== 'ferie' ? `<div style="font-size:0.72rem;color:var(--text-muted);">👥 ${users.join(' · ')}</div>` : ''}
        ${e.notes ? `<div style="font-size:0.7rem;color:var(--text-muted);font-style:italic;margin-top:2px;">${escapeHtml(e.notes.slice(0,60))}${e.notes.length>60?'…':''}</div>` : ''}
      </div>
    </div>`;
  }).join('');

  return `
    <div style="border-top:1px solid var(--border);">
      <div onclick="toggleEventList()" style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;cursor:pointer;background:var(--bg-secondary);">
        <span style="font-weight:700;font-size:0.88rem;">📋 ${showFerie && showEventi ? 'Tutti gli eventi e le ferie' : showFerie ? 'Tutte le ferie' : 'Tutti gli eventi'} (${all.length})</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" style="transform:rotate(${CalState.eventListOpen?180:0}deg);transition:transform 0.2s;"><polyline points="6 9 12 15 18 9"/></svg>
      </div>
      ${CalState.eventListOpen ? `
        <div style="max-height:380px;overflow-y:auto;padding:10px 16px;display:flex;flex-direction:column;gap:8px;" id="event-list-scroll">
          ${all.length === 0 ? '<p style="color:var(--text-muted);font-size:0.82rem;text-align:center;">Nessun evento.</p>' : itemsHtml}
        </div>` : ''}
    </div>`;
}

function toggleEventList() {
  CalState.eventListOpen = !CalState.eventListOpen;
  renderCalendarSection();
  if (CalState.eventListOpen) {
    setTimeout(() => {
      const el = document.getElementById('next-event-item');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120);
  }
}

function toggleCalPicker()   { CalState.pickerOpen = !CalState.pickerOpen; renderCalendarSection(); }

function calNav(delta) {
  if (CalState.mode === 'year') {
    CalState.year += delta;
  } else if (CalState.mode === 'month') {
    let m = CalState.month + delta;
    if (m < 0)  { m = 11; CalState.year--; }
    if (m > 11) { m = 0;  CalState.year++; }
    CalState.month = m;
  } else {
    const ws = new Date(CalState.weekStart);
    ws.setDate(ws.getDate() + 7 * delta);
    CalState.weekStart = ws;
    CalState.year  = ws.getFullYear();
    CalState.month = ws.getMonth();
  }
  CalState.pickerOpen = false;
  CalState.slide = delta;
  renderCalendarSection();
}

function calSetMode(mode) {
  if (mode === 'week' && CalState.mode !== 'week') {
    // Entrando nella vista settimana resta nel mese che si stava guardando
    const now = new Date();
    const inView = now.getFullYear() === CalState.year && (CalState.mode === 'year' || now.getMonth() === CalState.month);
    CalState.weekStart = startOfWeek(inView ? now : new Date(CalState.year, CalState.mode === 'year' ? 0 : CalState.month, 1));
  }
  if (mode === 'month' && CalState.mode === 'week') {
    CalState.year  = CalState.weekStart.getFullYear();
    CalState.month = CalState.weekStart.getMonth();
  }
  CalState.mode = mode;
  CalState.pickerOpen = false;
  try { localStorage.setItem(CAL_MODE_KEY, mode); } catch {}
  renderCalendarSection();
}

function calToday() {
  const now = new Date();
  CalState.year = now.getFullYear();
  CalState.month = now.getMonth();
  CalState.weekStart = startOfWeek(now);
  CalState.pickerOpen = false;
  renderCalendarSection();
}

function calGoMonth(m)  { CalState.month = m; CalState.mode = 'month'; CalState.pickerOpen = false; renderCalendarSection(); }
function calGoAnnual()  { CalState.mode = 'year'; CalState.pickerOpen = false; renderCalendarSection(); }

// ── Dialog eventi ─────────────────────────────

let _calSelectedType = 'impegno';

async function openCalEventDialog(eventId, dateStr) {
  const ev = eventId ? TCFactory.getCalendarEvents().find(e => e.id == eventId) : null;
  _calSelectedType = ev?.event_type || 'impegno';
  const users = await TCAuth.listUsers().catch(() => []);
  const modal = document.getElementById('cal-event-modal');
  const defaultDate = dateStr || TCFactory.getDefaultDate();
  const isFerie = _calSelectedType === 'ferie';
  const isChiusura = _calSelectedType === 'chiusura';

  modal.innerHTML = `
    <div class="modal">
      <div class="modal-header">
        <h2>${ev ? 'Modifica evento' : 'Nuovo evento'}</h2>
        <button class="btn-icon" onclick="closeModal('cal-event-modal')">${Icons.x()}</button>
      </div>
      <div class="modal-body">

        <div class="form-group">
          <label class="form-label">Tipo</label>
          <div style="display:flex;gap:8px;">
            ${EVENT_TYPES.map(t => {
              const active = _calSelectedType === t.id;
              return `<button type="button" class="chip chip-btn" id="cal-type-${t.id}"
                style="background:${active?t.color:`color-mix(in srgb, ${t.color} 12%, transparent)`};color:${active?'#fff':t.color};"
                onclick="selectCalType('${t.id}')">${t.label}</button>`;
            }).join('')}
          </div>
        </div>

        <div id="cal-title-group" class="form-group" style="display:${isFerie?'none':'block'}">
          <label class="form-label" id="cal-title-label">${isChiusura ? 'Motivo' : 'Titolo *'}</label>
          <input id="cal-title" class="form-input" value="${escapeHtml(ev?.title||'')}" placeholder="${isChiusura ? 'Es. Ferie di agosto' : 'Es. Fiera del tessile'}">
        </div>

        <div class="form-row">
          <div class="form-group">
            <label class="form-label">Dal</label>
            <input id="cal-from" type="date" class="form-input" value="${ev?.date_from || defaultDate}">
          </div>
          <div class="form-group">
            <label class="form-label">Al</label>
            <input id="cal-to" type="date" class="form-input" value="${ev?.date_to || defaultDate}">
          </div>
        </div>

        <p id="cal-closed-hint" class="settings-section-hint" style="display:${isChiusura?'block':'none'};margin:0;">In questi giorni si fermano le automazioni: si riprende tutto al rientro.</p>

        <div id="cal-users-group" class="form-group" style="display:${isChiusura?'none':'block'}">
          <label class="form-label">${isFerie ? 'Chi è in ferie' : 'Coinvolti'}</label>
          <div class="cal-utenti" style="display:flex;flex-wrap:wrap;gap:10px;">
            ${users.map(u => {
              const sel = (ev?.user_ids || []).includes(u.nickname);
              return `<label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:0.85rem;">
                <input type="checkbox" id="cal-user-${escapeHtml(u.nickname)}" ${sel?'checked':''} value="${escapeHtml(u.nickname)}">
                ${escapeHtml(u.nickname)}${u.is_admin?' 👑':''}
              </label>`;
            }).join('')}
          </div>
        </div>

        <div id="cal-notes-group" class="form-group" style="display:${isFerie?'none':'block'}">
          <label class="form-label">Note</label>
          <textarea id="cal-notes" class="form-textarea" style="height:70px;" placeholder="Dettagli aggiuntivi…">${escapeHtml(ev?.notes||'')}</textarea>
        </div>

      </div>
      <div class="modal-footer">
        ${ev ? `<button class="btn btn-ghost" style="color:var(--priority-urgent);margin-right:auto;" onclick="deleteCalEvent(${ev.id})">Elimina</button>` : ''}
        <button class="btn btn-secondary" onclick="closeModal('cal-event-modal')">Annulla</button>
        <button class="btn btn-primary" onclick="saveCalEvent(${ev ? ev.id : 'null'})">Salva</button>
      </div>
    </div>
  `;
  modal.classList.add('active');
  modal.onclick = e => { if (e.target === modal) closeModal('cal-event-modal'); };
  document.getElementById('cal-from')?.addEventListener('change', function() {
    const to = document.getElementById('cal-to');
    if (to && to.value < this.value) to.value = this.value;
  });
}

function selectCalType(id) {
  _calSelectedType = id;
  EVENT_TYPES.forEach(t => {
    const btn = document.getElementById(`cal-type-${t.id}`);
    if (!btn) return;
    const active = t.id === id;
    btn.style.background = active ? t.color : `color-mix(in srgb, ${t.color} 12%, transparent)`;
    btn.style.color = active ? '#fff' : t.color;
  });
  const isFerie = id === 'ferie';
  const tg = document.getElementById('cal-title-group');
  const ng = document.getElementById('cal-notes-group');
  if (tg) tg.style.display = isFerie ? 'none' : 'block';
  if (ng) ng.style.display = isFerie ? 'none' : 'block';
  const isChiusura = id === 'chiusura';
  const ug = document.getElementById('cal-users-group');
  const hint = document.getElementById('cal-closed-hint');
  const tl = document.getElementById('cal-title-label');
  if (ug) ug.style.display = isChiusura ? 'none' : 'block';
  if (hint) hint.style.display = isChiusura ? 'block' : 'none';
  if (tl) tl.textContent = isChiusura ? 'Motivo' : 'Titolo *';
  const ti = document.getElementById('cal-title');
  if (ti) ti.placeholder = isChiusura ? 'Es. Ferie di agosto' : 'Es. Fiera del tessile';
  // Aggiorna label coinvolti
  const lbl = document.querySelector('[for="cal-coinvolti"], .form-label');
}

async function saveCalEvent(existingId) {
  const rawTitle = document.getElementById('cal-title')?.value?.trim() || '';
  const from   = document.getElementById('cal-from')?.value;
  const to     = document.getElementById('cal-to')?.value;
  const notes  = document.getElementById('cal-notes')?.value || '';
  if (!from || !to) { showToast('Inserisci le date', 'error'); return; }

  const evType  = EVENT_TYPES.find(t => t.id === _calSelectedType) || EVENT_TYPES[0];
  // Una chiusura riguarda tutti: nessuna persona selezionata
  const userIds = evType.id === 'chiusura' ? [] : Array.from(document.querySelectorAll('[id^="cal-user-"]:checked')).map(el => el.value);

  // Per le ferie il titolo è generato dai nomi; per gli altri è obbligatorio
  let title = rawTitle;
  if (evType.id === 'ferie') {
    title = userIds.length > 0 ? userIds.join(', ') : 'Ferie';
  } else if (evType.id === 'chiusura') {
    title = title || 'Chiusura';
  } else if (!title) {
    showToast('Inserisci un titolo', 'error'); return;
  }

  if (userIds.length === 0 && evType.id === 'ferie') {
    showToast('Seleziona almeno una persona in ferie', 'error'); return;
  }

  const payload = {
    title,
    date_from:  from,
    date_to:    to,
    event_type: evType.id,
    user_ids:   userIds,
    color:      evType.color,
    notes,
    created_by: TCAuth.getNickname?.() || 'sistema',
  };

  try {
    let error;
    if (existingId) {
      ({ error } = await supabaseClient.from('calendar_events').update(payload).eq('id', existingId));
    } else {
      ({ error } = await supabaseClient.from('calendar_events').insert(payload));
    }
    if (error) throw error;

    await TCFactory.loadCalendarEvents();
    closeModal('cal-event-modal');
    renderCalendarSection();
    showToast('Evento salvato ✓');
  } catch(e) {
    console.error('[calendario] ERRORE COMPLETO:', e);
    await uiAlert(e?.message || JSON.stringify(e), { title: 'Errore calendario' });
    showToast('Errore salvataggio evento', 'error');
  }
}

async function deleteCalEvent(id) {
  if (!(await uiConfirm('Eliminare questo evento?', { ok: 'Elimina', danger: true }))) return;
  try {
    await TCFactory.deleteCalendarEvent(id);
    closeModal('cal-event-modal');
    renderCalendarSection();
    showToast('Evento eliminato');
  } catch(e) { showToast('Errore eliminazione', 'error'); }
}
