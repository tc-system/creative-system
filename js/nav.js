/**
 * T&C Factory — Navigazione laterale
 * Navbar, routing tra sezioni (via #hash) e pagine non ancora implementate.
 */

// ─────────────────────────────────────────────
// VOCI DELLA NAVBAR
// Ogni voce (anche quelle in fondo) compare da sola in Impostazioni → Account,
// dove l'admin sceglie quali schede vede ogni account:
// una sezione nuova va aggiunta qui, mai mostrata fuori da questa lista.
// ─────────────────────────────────────────────

// Ordine chiesto da Riccardo il 2026-12-14; Corrispettivi è una scheda dentro Cassa
const NAV_ITEMS = [
  // Solo admin: non compare agli altri e non è tra le schede da dare negli account
  { id: 'controllo',    label: 'Centro di controllo', breve: 'Controllo', subtitle: 'Cervello, collegamenti, automazioni e team', icon: () => Icons.zap(19), allowed: () => TCAuth.isAdmin(), soloAdmin: true },
  { id: 'file',         label: 'Stampe del giorno', breve: 'Stampe', subtitle: 'DDT, file di stampa e fogli DTF di ogni mattina', icon: () => Icons.download(19) },
  { id: 'ordini',       label: 'Ordini',        subtitle: 'Lista e avanzamento ordini',    icon: () => Icons.package(19) },
  { id: 'comunicazione', label: 'Brand', subtitle: 'Mail, social, WhatsApp, Shopify e spedizioni di ogni brand', icon: () => Icons.messageCircle(19) },
  { id: 'analisi',      label: 'Analisi',       subtitle: 'Analytics, report e ADV dei negozi', icon: () => Icons.grafico(19), allowed: () => TCAuth.canViewEconomics(), note: 'Serve anche la gestione economica' },
  { id: 'scorte',       label: 'Scorte',        subtitle: 'Materiali di stampa, calzini e stampe pronte, con i DDT', icon: () => Icons.pacco(19) },
  { id: 'prodotti',     label: 'Prodotti',      subtitle: 'Anagrafica articoli e prezzi',  icon: () => Icons.shirt(19) },
  { id: 'fornitori',    label: 'Fornitori',     subtitle: 'Anagrafica, dati societari e spese dai DDT', icon: () => Icons.truck(19) },
  { id: 'clienti',      label: 'Clienti',       subtitle: 'Anagrafica clienti',            icon: () => Icons.users(19) },
  { id: 'contenuti',    label: 'Content Studio', breve: 'Contenuti', subtitle: 'Brand kit e contenuti social dei brand', icon: () => Icons.magic(19) },
  { id: 'planner',      label: 'Planner',       subtitle: 'Calendario aziendale',          icon: () => Icons.calendarDays(19) },
  { id: 'cassa',        label: 'Cassa',         subtitle: 'Incassi, pagamenti e corrispettivi', icon: () => Icons.wallet(19), allowed: () => TCAuth.canViewEconomics() || TCAuth.canViewCorrispettivi(), note: 'Serve anche la gestione economica o il permesso Corrispettivi' },
  { id: 'impostazioni', label: 'Impostazioni',  subtitle: 'Preferenze, priorità, tag e staff', icon: () => Icons.settings(19) },
];

// Voci in fondo alla navbar, una a fianco all'altra
const NAV_FOOTER_ITEMS = [
  { id: 'cestino',  label: 'Cestino',  subtitle: 'Ordini eliminati negli ultimi 7 giorni', icon: () => Icons.trash(17) },
];

const DEFAULT_VIEW = 'ordini';

// Tutte le schede, nell'ordine della navbar (elenco dei permessi degli account)
const ALL_SECTIONS = () => [...NAV_ITEMS, ...NAV_FOOTER_ITEMS];

// Vecchi indirizzi → nuova posizione (Staff ora è dentro Impostazioni)
// Task (tolta il 2026-12-06): #/tasks/task/<id> → Brand, Mail del negozio del task col task aperto (comApriTask)
// Interne ed Esterne (tolte il 2026-12-13): tutto in Ordini; #/dtf/interno e #/dtf/terzi → Ordini → DTF-FILE
const vecchiaDtf = (p) => { if (['interno', 'terzi'].includes(p)) { DtfFile.parte = p === 'interno' ? 'coda' : 'terzi'; AppState.view = 'dtffile'; } return null; };
const NAV_ALIASES = { dtf: ['ordini', vecchiaDtf], esterne: ['ordini', null], staff: ['impostazioni', null], mail: ['comunicazione', null], negozi: ['comunicazione', null], brand: ['comunicazione', null],
  tasks: ['comunicazione', (p) => /^task\//.test(p || '') ? p : null],
  corrispettivi: ['cassa', () => 'corrispettivi'] };   // Corrispettivi dentro Cassa dal 2026-12-14

// Navbar ridotta a sole icone (solo computer); la scelta resta salvata nel browser
const SidebarCollapse = {
  KEY: 'tcf_sidebar_collapsed',
  // Senza una scelta salvata: ridotta sul tablet in orizzontale (più spazio alle pagine), intera sul computer
  get() {
    let v = null; try { v = localStorage.getItem(this.KEY); } catch {}
    return v === null ? (typeof Disp !== 'undefined' && Disp.tablet()) : v === '1';
  },
  apply() { document.documentElement.classList.toggle('sidebar-collapsed', this.get()); },
  toggle() {
    try { localStorage.setItem(this.KEY, this.get() ? '0' : '1'); } catch {}
    this.apply();
    renderSidebar();
    document.querySelector('.sidebar-collapse-btn')?.focus();
  },
};
SidebarCollapse.apply();

// ─────────────────────────────────────────────
// ROUTER
// ─────────────────────────────────────────────

const Nav = {
  current: null,
  param: null,          // sotto-pagina, es. l'id del cliente in #/clienti/<id>
  _focusTitle: false,

  init() {
    if (this._initialized) return;
    this._initialized = true;
    window.addEventListener('hashchange', () => this.show(this._fromHash(), this._paramFromHash()));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('drawer-open')) this.closeDrawer();
    });
    this.show(this._fromHash(), this._paramFromHash());
  },

  _hashParts()     { return location.hash.replace(/^#\/?/, '').split('/'); },
  _fromHash()      { return this._hashParts()[0] || this.home(); },
  _paramFromHash() { return this._hashParts().slice(1).join('/') || null; },

  _item(id) { return ALL_SECTIONS().find(i => i.id === id); },

  isAllowed(id) {
    const item = this._item(id);
    // Cassa: anche chi aveva solo la scheda Corrispettivi (ora è dentro Cassa)
    const scheda = TCAuth.canSeeSection(id) || (id === 'cassa' && TCAuth.canSeeSection('corrispettivi'));
    return !!item && scheda && (!item.allowed || item.allowed());
  },

  // Prima scheda consentita: Ordini, o la prima della navbar se l'account non la vede
  home() {
    return this.isAllowed(DEFAULT_VIEW) ? DEFAULT_VIEW : (ALL_SECTIONS().find(i => this.isAllowed(i.id))?.id || DEFAULT_VIEW);
  },

  go(id, param = null) {
    this._focusTitle = true;
    const hash = '#/' + id + (param ? '/' + param : '');
    if (location.hash === hash) this.show(id, param);
    else location.hash = hash;
  },

  show(id, param = null) {
    // Link del questionario anonimo (#/questionario): si apre la finestra sopra la prima scheda
    if (id === 'questionario') {
      id = this.home(); param = null;
      history.replaceState(null, '', '#/' + id);
      setTimeout(openQuestionario);
    }
    if (NAV_ALIASES[id]) { const [nuovo, p] = NAV_ALIASES[id]; id = nuovo; param = typeof p === 'function' ? p(param) : p; }
    if (!this.isAllowed(id)) { id = this.home(); param = null; }
    if (id === 'impostazioni') param = null;
    const changed = this.current !== id || this.param !== param;
    this.current = id;
    this.param = param;

    document.querySelectorAll('.view').forEach(v => { v.hidden = v.dataset.view !== id; });
    renderSidebar();
    renderHeader();
    if (changed) renderCurrentView();
    this.closeDrawer();

    if (this._focusTitle) {
      this._focusTitle = false;
      document.getElementById('toolbar-title')?.focus({ preventScroll: true });
    }
    if (changed) { window.scrollTo({ top: 0 }); document.getElementById('main-content')?.scrollTo({ top: 0 }); }
  },

  // Navbar a scomparsa su schermi piccoli
  openDrawer() {
    document.body.classList.add('drawer-open');
    document.querySelector('.sidebar .nav-item[aria-current="page"]')?.focus();
  },
  closeDrawer() { document.body.classList.remove('drawer-open'); },
};

window.Nav = Nav;

// Rende le sezioni che caricano dati propri solo quando vengono aperte
function renderCurrentView() {
  dtfFlushSaves();   // lasciando la pagina DTF non si perde quello che si stava scrivendo
  switch (Nav.current) {
    case 'ordini':       Pulsanti.adattaColonne(document.getElementById('orderlist-root')); break;
    case 'planner':      renderCalendarSection(); break;
    case 'prodotti':     renderProductsPage(); break;
    case 'clienti':      renderClientsPage(); break;
    case 'cassa':        openCassaPage(); break;
    case 'scorte':       renderScortePage(); break;
    case 'fornitori':    renderFornitoriPage(); break;
    case 'impostazioni': renderSettingsPage(); break;
    case 'cestino':      renderCestinoPage(); break;
    case 'controllo':    openControlPage(); break;
    case 'mail':         comRestituisciMail(); openMailPage(); break;
    case 'comunicazione': openComunicazionePage(); break;
    case 'analisi':      openAnalisiPage(); break;
    case 'contenuti':    openContenutiPage(); break;
    case 'file':         openFileMattinoPage(); break;
  }
}

// ─────────────────────────────────────────────
// NAVBAR
// ─────────────────────────────────────────────

function navBadges() {
  return {
    ordini:  TCFactory.getOrders().filter(o => !o.deletedAt && !o.archived && !isEvasoOrdine(o)).length,   // ancora da evadere
    cestino: TCFactory.getTrashedOrders().length,
    comunicazione: Comun.badge,                              // mail e messaggi social da leggere dei negozi
  };
}

function renderSidebar() {
  renderBottomNav();
  const root = document.getElementById('sidebar-root');
  if (!root) return;

  const badges = navBadges();

  const navLink = (item) => {
    const active = Nav.current === item.id;
    const badge  = badges[item.id];
    return `
      <a href="#/${item.id}" class="nav-item ${active ? 'active' : ''}" ${active ? 'aria-current="page"' : ''}
         ${collapsed ? `title="${item.label}${badge ? ` (${badge})` : ''}" aria-label="${item.label}"` : ''}
         onclick="event.preventDefault();Nav.go('${item.id}')">
        <span class="nav-item-icon">${item.icon()}</span>
        <span class="nav-item-label">${item.label}</span>
        ${badge ? `<span class="nav-item-badge" aria-label="${badge} elementi">${badge}</span>` : ''}
      </a>`;
  };

  const visible = NAV_ITEMS.filter(i => Nav.isAllowed(i.id));
  const collapsed = SidebarCollapse.get();

  root.innerHTML = `
    <div class="sidebar-brand">
      <span class="cs-logo" role="img" aria-label="Creative System">
        <img class="cs-logo-full cs-on-light" src="img/brand/cs-testo-nero.png" alt="" width="784" height="273">
        <img class="cs-logo-full cs-on-dark" src="img/brand/cs-testo-bianco.png" alt="" width="784" height="273">
      </span>
      <button class="btn-icon sidebar-close" onclick="Nav.closeDrawer()" aria-label="Chiudi menu">${Icons.x()}</button>
      <button class="btn-icon sidebar-theme-btn" onclick="Theme.toggle()"
        aria-label="${Theme.get() === 'dark' ? 'Passa al tema chiaro' : 'Passa al tema scuro'}"
        title="${Theme.get() === 'dark' ? 'Tema chiaro' : 'Tema scuro'}">${Theme.get() === 'dark' ? Icons.sun(18) : Icons.moon(18)}</button>
      <button class="btn-icon sidebar-collapse-btn" onclick="SidebarCollapse.toggle()"
        aria-label="${collapsed ? 'Espandi la navbar' : 'Riduci la navbar'}" aria-expanded="${!collapsed}"
        title="${collapsed ? 'Espandi' : 'Riduci'}">${collapsed ? Icons.panelOpen(18) : Icons.panelClose(18)}</button>
    </div>

    <nav class="sidebar-nav">
      ${visible.map(navLink).join('')}
    </nav>

    <div class="sidebar-footer">
      <div class="sidebar-profile-row">
      <div class="sidebar-profile-wrap">
        <button type="button" class="sidebar-profile" id="profile-btn" onclick="toggleProfileMenu(event)"
          aria-haspopup="menu" aria-expanded="false" ${collapsed ? `title="${escapeHtml(TCAuth.getNickname())}"` : ''}>
          <span class="user-avatar" aria-hidden="true">${escapeHtml(TCAuth.getNickname().charAt(0).toUpperCase())}</span>
          <span class="user-text"><strong>${escapeHtml(TCAuth.getNickname())}</strong><span>${TCAuth.isAdmin() ? 'Admin' : 'Staff'}</span></span>
          <svg class="profile-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>
        </button>
      </div>
      ${messagesButton()}
      ${assistantButton()}
      </div>
      <div class="sidebar-footer-pair">
        ${NAV_FOOTER_ITEMS.filter(i => Nav.isAllowed(i.id)).map(navLink).join('')}
      </div>
    </div>
  `;
}

// ─────────────────────────────────────────────
// SMARTPHONE: barra in basso + pannello "Altro"
// ─────────────────────────────────────────────

// Le 4 sezioni della barra in basso: si scelgono da Altro → Personalizza (salvate nel browser)
const BarraBasso = {
  KEY: 'cs_barra_basso',
  MAX: 4,
  PREDEFINITE: ['ordini', 'comunicazione', 'file', 'scorte', 'planner', 'clienti', 'cassa'],
  scelte() { try { return JSON.parse(localStorage.getItem(this.KEY)) || null; } catch { return null; } },
  ids() {
    const ok = (id) => Nav.isAllowed(id);
    const scelte = (this.scelte() || []).filter(ok);
    // Se ne ha scelte meno di 4 (o alcune non le vede più) si completa con le predefinite
    const resto = [...this.PREDEFINITE, ...ALL_SECTIONS().map(i => i.id)].filter(id => ok(id) && !scelte.includes(id));
    return [...scelte, ...resto].slice(0, this.MAX);
  },
  toggle(id) {
    let ids = this.ids();
    if (ids.includes(id)) { if (ids.length <= 1) return; ids = ids.filter(x => x !== id); }
    else ids = [...ids.slice(0, this.MAX - 1), id];
    try { localStorage.setItem(this.KEY, JSON.stringify(ids)); } catch {}
    renderBottomNav();
    openMoreSheet(true);
  },
};
window.BarraBasso = BarraBasso;

function renderBottomNav() {
  const root = document.getElementById('bottomnav-root');
  if (!root) return;
  if (!TCAuth.isLoggedIn()) { root.innerHTML = ''; return; }

  const BOTTOM_PRIMARY = BarraBasso.ids();
  const badges  = navBadges();
  const primary = BOTTOM_PRIMARY.map(id => Nav._item(id));
  const moreIds = ALL_SECTIONS().filter(i => !BOTTOM_PRIMARY.includes(i.id) && Nav.isAllowed(i.id)).map(i => i.id);
  const moreActive = moreIds.includes(Nav.current);
  const moreBadge  = moreIds.reduce((n, id) => n + (id === 'comunicazione' ? (badges[id] || 0) : 0), 0) + Messages.unreadCount();

  const tab = (id, label, icon, active, badge, onclick) => `
    <a href="${id ? '#/' + id : '#'}" class="bn-item ${active ? 'active' : ''}" ${active ? 'aria-current="page"' : ''}
       onclick="event.preventDefault();${onclick}">
      <span class="bn-icon">${icon}${badge ? `<span class="bn-badge">${badge > 99 ? '99+' : badge}</span>` : ''}</span>
      <span class="bn-label">${label}</span>
    </a>`;

  root.innerHTML =
    primary.map(i => tab(i.id, i.breve || i.label, i.icon(), Nav.current === i.id, i.id === 'ordini' ? 0 : badges[i.id], `Nav.go('${i.id}')`)).join('') +
    tab('', 'Altro', Icons.menu(21), moreActive, moreBadge, 'openMoreSheet()');
}

function openMoreSheet(personalizza = false) {
  const sheet = document.getElementById('more-sheet');
  const badges = navBadges();
  const nellaBarra = BarraBasso.ids();
  // Personalizza: tutte le sezioni con la spunta su quelle della barra; altrimenti solo le altre
  const items = ALL_SECTIONS().filter(i => Nav.isAllowed(i.id) && (personalizza || !nellaBarra.includes(i.id)));
  const isDark = Theme.get() === 'dark';
  const voce = (i) => personalizza
    ? `<button type="button" class="more-item more-item-pin ${nellaBarra.includes(i.id) ? 'pinned' : ''}" aria-pressed="${nellaBarra.includes(i.id)}" onclick="BarraBasso.toggle('${i.id}')">
            <span class="nav-item-icon">${i.icon()}</span>
            <span class="more-item-text"><strong>${i.label}</strong><small>${nellaBarra.includes(i.id) ? 'Nella barra in basso' : 'Tocca per metterla nella barra'}</small></span>
            <span class="more-pin" aria-hidden="true">${nellaBarra.includes(i.id) ? Icons.check(16) : Icons.plus(16)}</span>
          </button>`
    : `<a href="#/${i.id}" class="more-item ${Nav.current === i.id ? 'active' : ''}" onclick="event.preventDefault();closeModal('more-sheet');Nav.go('${i.id}')">
            <span class="nav-item-icon">${i.icon()}</span>
            <span class="more-item-text"><strong>${i.label}</strong><small>${i.subtitle}</small></span>
            ${badges[i.id] ? `<span class="nav-item-badge">${badges[i.id]}</span>` : ''}
          </a>`;

  sheet.innerHTML = `
    <div class="modal more-sheet" role="dialog" aria-modal="true" aria-label="Altre sezioni">
      <div class="sheet-handle" aria-hidden="true"></div>
      <div class="sidebar-user more-user">
        <span class="user-avatar" aria-hidden="true">${escapeHtml(TCAuth.getNickname().charAt(0).toUpperCase())}</span>
        <div class="user-text"><strong>${escapeHtml(TCAuth.getNickname())}</strong><span>${TCAuth.isAdmin() ? 'Admin' : 'Staff'}</span></div>
        ${messagesButton('btn-icon more-msg-btn')}
        ${assistantButton('btn-icon more-msg-btn')}
        <button class="btn-icon" onclick="Theme.toggle();openMoreSheet()" aria-label="${isDark ? 'Passa al tema chiaro' : 'Passa al tema scuro'}">${isDark ? Icons.sun(18) : Icons.moon(18)}</button>
        <button class="btn-icon" onclick="closeModal('more-sheet');openQuestionario()" aria-label="Questionario anonimo">${Icons.messageCircle(18)}</button>
        <button class="btn-icon" onclick="closeModal('more-sheet');openPasswordDialog()" aria-label="Cambia password">${Icons.lock(18)}</button>
        <button class="btn-icon" onclick="closeModal('more-sheet');doLogout()" aria-label="Esci">${Icons.logOut(18)}</button>
      </div>
      <div class="more-testa">
        <strong>${personalizza ? `Barra in basso · ${nellaBarra.length} di ${BarraBasso.MAX}` : 'Altre sezioni'}</strong>
        <button type="button" class="more-personalizza" onclick="openMoreSheet(${!personalizza})">${personalizza ? 'Fatto' : 'Personalizza'}</button>
      </div>
      <nav class="more-list">
        ${items.map(voce).join('')}
      </nav>
    </div>`;
  sheet.classList.add('active');
  sheet.onclick = (e) => { if (e.target === sheet) closeModal('more-sheet'); };
}

// Lavorazioni interne: la pagina Interne (#/dtf) è una dashboard a blocchi,
// ogni blocco apre la sua scheda (#/dtf/<id>). "lav": lavorazione interna (Impostazioni → Lavorazioni)
// scelta nell'ordine o nella colonna INTERNA del modulo d'ordine: quegli ordini finiscono nella scheda.
// Oltre ai due DTF, c'è una scheda per ogni lavorazione interna delle Impostazioni:
// UV / Laser / Stampa tengono id e icona storici, le nuove usano l'id della lavorazione.
const INTERNE_FISSE = [
  { id: 'interno', label: 'DTF interno',     subtitle: 'Ordini da stampare: file, metri, tempo e costo', icon: () => Icons.printer(22), ready: true, lav: { id: 'li-dtf', nome: 'DTF' } },
  { id: 'terzi',   label: 'DTF Conto terzi', subtitle: 'Stampe per clienti esterni',                   icon: () => Icons.users(22),   ready: true },
];
const INTERNE_STORICHE = [
  { id: 'uv',     icon: () => Icons.sun(22),   lav: { id: 'li-uv',     nome: 'UV' } },
  { id: 'laser',  icon: () => Icons.zap(22),   lav: { id: 'li-laser',  nome: 'LASER' } },
  { id: 'stampa', icon: () => Icons.image(22), lav: { id: 'li-stampa', nome: 'STAMPA' } },
];
const sameLav = (l, ref) => l.id === ref.id || l.nome.toLowerCase() === ref.nome.toLowerCase();
function interneSections() {
  const dtf = INTERNE_FISSE[0].lav;
  return [...INTERNE_FISSE, ...getLavInterne().filter(l => !sameLav(l, dtf)).map(l => {
    const old = INTERNE_STORICHE.find(s => sameLav(l, s.lav));
    return { id: old?.id || l.id, label: l.nome, subtitle: `Ordini con lavorazione interna ${l.nome}`,
      icon: old?.icon || (() => Icons.tag(22)), ready: true, lav: { id: l.id, nome: l.nome } };
  })];
}
const dtfSection = () => interneSections().find(s => s.id === Nav.param)?.id || null;   // null = dashboard

// Orologio della barra in alto: un solo timer, che riscrive i tasselli ogni secondo
function tickToolbarClock() {
  const box = document.querySelector('.toolbar-clock');
  if (!box) return;
  const now = new Date();
  box.querySelector('.toolbar-clock-date').textContent = now.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'short' });
  [now.getHours(), now.getMinutes(), now.getSeconds()].forEach((n, i) => {
    box.querySelectorAll('b')[i].textContent = String(n).padStart(2, '0');
  });
}
setInterval(tickToolbarClock, 1000);

// Gesto dell'icona nel titolo, per pagina (css/creative-system.css → ico-*); le lavorazioni nuove usano "tag"
const TITLE_ICON_ANIM = {
  controllo: 'zap', mail: 'book', ordini: 'package', planner: 'calendar', dtf: 'printer', esterne: 'truck', prodotti: 'shirt',
  clienti: 'users', cassa: 'wallet', scorte: 'package', corrispettivi: 'wallet', impostazioni: 'gear', cestino: 'trash',
  interno: 'printer', terzi: 'users', uv: 'sun', laser: 'zap', stampa: 'image', fornitori: 'truck', 'da-inserire': 'plus',
};

// Barra in alto: titolo della sezione + azioni contestuali
function renderHeader() {
  const root = document.getElementById('header-root');
  if (!root) return;
  const item = Nav._item(Nav.current) || Nav._item(Nav.home());

  const actions = ctrlAperto() && TCAuth.isAdmin() && Ctrl.view === 'cervello'
    ? (CtrlBrain.sez === 'tipi' ? `<button class="btn btn-primary" onclick="openTaskTypeForm()">${Icons.plus()} <span class="new-order-btn-text">Nuovo tipo</span></button>` : '')
    : ctrlAperto() && TCAuth.isAdmin() && ['giorno', 'squadra'].includes(Ctrl.view)
    ? `${Ctrl.view === 'giorno' ? `<button class="btn btn-secondary" ${Ctrl.operatori.some(o => o.attivo) ? '' : 'disabled title="Nessuna persona nel piano del giorno"'} onclick="distributeQueue()"><span class="new-order-btn-text">Distribuisci coda</span></button>` : ''}
       <button class="btn btn-primary" onclick="openTaskForm()">${Icons.plus()} <span class="new-order-btn-text">Nuovo task</span></button>`
    : mailVisibile()
    ? `<button class="btn btn-secondary" onclick="openMailFirme()">${Icons.edit(15)} <span class="new-order-btn-text">Firme</span></button>
       ${TCAuth.isAdmin() ? `<button class="btn btn-secondary" onclick="openMailTags()">${Icons.tag(15)} <span class="new-order-btn-text">Tag</span></button>
       <button class="btn btn-secondary" onclick="openMailTemplates()">${Icons.copy(15)} <span class="new-order-btn-text">Modelli</span></button>` : ''}
       <button class="btn btn-primary" onclick="openMailCompose()">${Icons.plus()} <span class="new-order-btn-text">Nuova mail</span></button>`
    : Nav.current === 'ordini'
    ? `<button class="btn btn-secondary ordini-bozze-btn ${AppState.view === 'bozze' ? 'active' : ''}" aria-pressed="${AppState.view === 'bozze'}" onclick="setOrdiniBozze()"
         title="${AppState.view === 'bozze' ? 'Torna agli ordini' : 'Ordini salvati come bozza'}">${Icons.edit(15)} <span class="new-order-btn-text">Bozze</span> <b class="ordini-bozze-n">${ordiniBozze().length}</b></button>
       <button class="btn btn-primary" onclick="openOrderForm()">${Icons.plus()} <span class="new-order-btn-text">Nuovo ordine</span></button>`
    : Nav.current === 'planner'
    ? `<button class="btn btn-primary" onclick="openCalEventDialog(null,null)">${Icons.plus()} <span class="new-order-btn-text">Nuovo evento</span></button>`
    : Nav.current === 'dtf' && dtfSection()
    ? `<button class="btn btn-ghost btn-sm" onclick="Nav.go('dtf')">${Icons.chevronLeft(14)} <span class="new-order-btn-text">Tutte le interne</span></button>`
    : Nav.current === 'fornitori'
    ? `<button class="btn btn-primary" onclick="openSupplierForm()">${Icons.plus()} <span class="new-order-btn-text">Nuovo fornitore</span></button>`
    : Nav.current === 'clienti' && !Nav.param && TCFactory.isClientsAvailable()
    ? `<button class="btn btn-primary" onclick="openClientForm()">${Icons.plus()} <span class="new-order-btn-text">Nuovo cliente</span></button>`
    : Nav.current === 'prodotti' && Nav.param === 'fornitori' && TCFactory.isProductsAvailable()
    ? `<button class="btn btn-ghost btn-sm" onclick="Nav.go('prodotti')">${Icons.chevronLeft(14)} <span class="new-order-btn-text">Prodotti</span></button>
       <button class="btn btn-primary" onclick="openSupplierForm()">${Icons.plus()} <span class="new-order-btn-text">Nuovo fornitore</span></button>`
    : Nav.current === 'prodotti' && Nav.param === 'da-inserire' && TCFactory.isProductsAvailable()
    ? `<button class="btn btn-ghost btn-sm" onclick="Nav.go('prodotti')">${Icons.chevronLeft(14)} <span class="new-order-btn-text">Prodotti</span></button>`
    : Nav.current === 'prodotti' && TCFactory.isProductsAvailable()
    ? `${TCFactory.getProductsPending().length ? `<button class="btn btn-secondary" onclick="Nav.go('prodotti','da-inserire')">${Icons.plus(15)} <span class="new-order-btn-text">Da inserire (${TCFactory.getProductsPending().length})</span></button>` : ''}
       <button class="btn btn-secondary" onclick="openProductExcel()">${Icons.archive(15)} <span class="new-order-btn-text">Excel</span></button>
       <button class="btn btn-secondary" onclick="openProductCategories()">${Icons.tag(15)} <span class="new-order-btn-text">Categorie</span></button>
       <button class="btn btn-secondary" onclick="openProductImport()">${Icons.link(15)} <span class="new-order-btn-text">Importa da link</span></button>
       <button class="btn btn-primary" onclick="openProductForm()">${Icons.plus()} <span class="new-order-btn-text">Nuovo prodotto</span></button>`
    : '';

  const sub = Nav.current === 'dtf' ? interneSections().find(x => x.id === dtfSection()) : null;
  const fornitoriPage = Nav.current === 'prodotti' && Nav.param === 'fornitori';
  const daInserirePage = Nav.current === 'prodotti' && Nav.param === 'da-inserire';
  const title = sub ? sub.label : fornitoriPage ? 'Fornitori' : daInserirePage ? 'Prodotti da inserire' : item.label;
  const icon = sub ? sub.icon() : fornitoriPage ? Icons.truck(20) : daInserirePage ? Icons.plus(20) : item.icon();
  const anim = TITLE_ICON_ANIM[sub ? sub.id : fornitoriPage ? 'fornitori' : daInserirePage ? 'da-inserire' : item.id] || 'tag';

  // Stessa pagina (aggiornamento in tempo reale): cambiano solo le azioni, così l'animazione del titolo non si interrompe
  if (root.querySelector('#toolbar-title')?.textContent === title) {
    root.querySelector('.app-header-actions').innerHTML = actions;
    if (!root.querySelector('#ordini-tb')?.contains(document.activeElement)) root.querySelector('.toolbar-center').innerHTML = controlDayNav() + ordiniToolbarHtml();
    return;
  }
  root.innerHTML = `
    <button class="btn-icon menu-toggle" onclick="Nav.openDrawer()" aria-label="Apri menu">${Icons.menu()}</button>
    <div class="toolbar-title">
      <div class="toolbar-title-box is-entering">
        <span class="toolbar-title-icon" data-anim="${anim}" aria-hidden="true">${icon}</span>
        <h1 id="toolbar-title" tabindex="-1">${title}</h1>
      </div>
    </div>
    <div class="toolbar-center">${controlDayNav()}${ordiniToolbarHtml()}</div>
    <div class="toolbar-clock" aria-hidden="true">
      <span class="toolbar-clock-date"></span><b></b>:<b></b>:<b></b>
    </div>
    <div class="app-header-actions">
      ${actions}
    </div>
  `;
  tickToolbarClock();

  // Tracciato dell'icona: ogni forma si disegna dopo la precedente
  root.querySelectorAll('.toolbar-title-icon svg > *').forEach((el, i) => {
    el.style.setProperty('--len', el.getTotalLength());
    el.style.setProperty('--i', i);
  });
  clearTimeout(titleIconTimer);
  titleIconTimer = setTimeout(playTitleIcon, TITLE_ICON_EVERY + 750);   // 750 ms: attesa del primo gesto, vedi --ico-wait
}

// Gesto dell'icona del titolo a ciclo continuo; fermo con la scheda in secondo piano
const TITLE_ICON_EVERY = 3000;
let titleIconTimer = null;
function playTitleIcon() {
  const box = document.querySelector('.toolbar-title-box');
  if (box && !document.hidden) {
    box.classList.remove('is-entering', 'is-playing');
    void box.offsetWidth;   // senza questo il browser non riavvia l'animazione
    box.classList.add('is-playing');
  }
  titleIconTimer = setTimeout(playTitleIcon, TITLE_ICON_EVERY);
}

// Menu del profilo (in fondo alla navbar): cambio password ed esci
function toggleProfileMenu(e) {
  e?.stopPropagation();
  const wrap = document.querySelector('.sidebar-profile-wrap');
  const btn  = document.getElementById('profile-btn');
  const open = wrap.querySelector('.profile-menu');
  if (open) { open.remove(); btn.setAttribute('aria-expanded', 'false'); return; }

  const menu = document.createElement('div');
  menu.className = 'profile-menu popover glass';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <button type="button" role="menuitem" onclick="openQuestionario()">${Icons.messageCircle(16)} Questionario anonimo</button>
    <button type="button" role="menuitem" onclick="openPasswordDialog()">${Icons.lock(16)} Cambia password</button>
    <button type="button" role="menuitem" class="danger" onclick="doLogout()">${Icons.logOut(16)} Esci</button>`;
  wrap.appendChild(menu);
  // Posizione fissa: la navbar (che scorre) non lo taglia, anche quando è ridotta a icone
  const r = btn.getBoundingClientRect();
  const collapsed = SidebarCollapse.get() && window.innerWidth > 860;
  Object.assign(menu.style, {
    position: 'fixed',
    bottom: `${window.innerHeight - (collapsed ? r.bottom : r.top - 8)}px`,
    left: `${collapsed ? r.right + 10 : r.left}px`,
    width: collapsed ? '210px' : `${r.width}px`,
    right: 'auto', top: 'auto',
  });
  btn.setAttribute('aria-expanded', 'true');
  menu.querySelector('button')?.focus();

  const close = (ev) => {
    if (ev.type === 'keydown' && ev.key !== 'Escape') return;
    if (ev.type === 'click' && menu.contains(ev.target)) return;
    menu.remove(); btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('click', close); document.removeEventListener('keydown', close);
    if (ev.type === 'keydown') btn.focus();
  };
  setTimeout(() => { document.addEventListener('click', close); document.addEventListener('keydown', close); });
}

// Finestra "Cambia password"
function openPasswordDialog() {
  document.querySelector('.profile-menu')?.remove();
  const modal = document.getElementById('pwd-modal');
  modal.innerHTML = `
    <div class="modal" style="max-width:440px;" role="dialog" aria-modal="true" aria-labelledby="pm-title">
      <div class="modal-header">
        <h2 id="pm-title">Cambia password</h2>
        <button class="btn-icon" onclick="closeModal('pwd-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <form class="modal-body" style="gap:12px;" onsubmit="event.preventDefault();submitPasswordDialog()">
        <div class="form-group"><label class="form-label" for="pm-old">Password attuale</label>
          <input id="pm-old" type="password" class="form-input" autocomplete="current-password" required></div>
        <div class="form-group"><label class="form-label" for="pm-new1">Nuova password</label>
          <input id="pm-new1" type="password" class="form-input" autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" required
            placeholder="Almeno ${MIN_PASSWORD_LENGTH} caratteri"></div>
        <div class="form-group"><label class="form-label" for="pm-new2">Ripeti nuova password</label>
          <input id="pm-new2" type="password" class="form-input" autocomplete="new-password" required></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
          <button type="button" class="btn btn-secondary" onclick="closeModal('pwd-modal')">Annulla</button>
          <button type="submit" class="btn btn-primary" id="pm-save">Aggiorna password</button>
        </div>
      </form>
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('pwd-modal'); };
  setTimeout(() => document.getElementById('pm-old')?.focus(), 50);
}

async function submitPasswordDialog() {
  const oldPwd = document.getElementById('pm-old').value;
  const newPwd = document.getElementById('pm-new1').value;
  const repPwd = document.getElementById('pm-new2').value;
  if (newPwd.length < MIN_PASSWORD_LENGTH) { showToast(`Minimo ${MIN_PASSWORD_LENGTH} caratteri`, 'error'); return; }
  if (newPwd !== repPwd) { showToast('Le nuove password non coincidono', 'error'); document.getElementById('pm-new2').focus(); return; }
  const btn = document.getElementById('pm-save');
  btn.disabled = true; btn.textContent = 'Aggiornamento…';
  try {
    await TCAuth.changePassword(oldPwd, newPwd);
    closeModal('pwd-modal');
    showToast('Password aggiornata ✓');
  } catch (e) {
    showToast(e.message, 'error');
    btn.disabled = false; btn.textContent = 'Aggiorna password';
  }
}


// ─────────────────────────────────────────────
// PAGINE
// ─────────────────────────────────────────────

function renderSettingsPage() {
  SettingsOpen.clear();   // ogni volta che si apre Impostazioni le sezioni partono chiuse
  renderSettingsDialog();
}

function renderCestinoPage() {
  const root = document.getElementById('cestino-root');
  if (!root) return;
  if (!document.getElementById('cestino-body')) {
    root.innerHTML = `
      <div class="glass-card page-card page-narrow">
        <div id="cestino-body" class="page-card-body"></div>
      </div>`;
  }
  renderCestinoSection(document.getElementById('cestino-body'));
}
