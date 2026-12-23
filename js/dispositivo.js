// ─────────────────────────────────────────────
// DISPOSITIVO: telefono, tablet o computer
// ─────────────────────────────────────────────
// Un solo gestionale che si adatta allo schermo (niente versione separata da tenere allineata).
//   telefono  ≤ 640px                → barra in basso, schede a una colonna
//   tablet    641–1180px             → in verticale (≤ 860) barra in basso, in orizzontale navbar a icone
//   computer  > 1180px               → tutto come prima
// Ordini a schede (compatto): fino a 1024px, sui tablet touch fino a 1366px, e sul computer quando lo spazio
// accanto alla barra laterale è sotto SPAZIO_TABELLA (finestra stretta o barra laterale aperta su schermo medio)
// Sul <html> mette le classi dev-telefono / dev-tablet / dev-computer e tocco (schermo touch),
// così il CSS (css/mobile.css) e il codice sanno sempre dove sono. Girando il tablet o
// allargando la finestra la pagina si ridisegna da sola.

const Disp = {
  Q_TELEFONO: '(max-width: 640px)',
  Q_TABLET:   '(min-width: 641px) and (max-width: 1180px)',
  // Ordini a schede invece che a tabella: schermi fino a 1024px e tablet touch fino a 1366px (iPad Pro in orizzontale)
  Q_COMPATTO: '(max-width: 1024px), (pointer: coarse) and (max-width: 1366px)',
  // Larghezza dell'area principale sotto cui la tabella degli ordini non ci sta (colonne che si coprono)
  SPAZIO_TABELLA: 1060,
  SPAZIO_OROLOGIO: 1400,
  Q_TOCCO:    '(pointer: coarse)',

  _mq(q) { return !!window.matchMedia?.(q).matches; },
  telefono() { return this._mq(this.Q_TELEFONO); },
  tablet()   { return this._mq(this.Q_TABLET); },
  computer() { return !this.telefono() && !this.tablet(); },
  compatto() { return this._mq(this.Q_COMPATTO) || this.spazioStretto(); },
  larghezzaMain() {
    const m = document.querySelector('.app-main');
    return m ? m.getBoundingClientRect().width : window.innerWidth;
  },
  spazioStretto() { return this.larghezzaMain() < this.SPAZIO_TABELLA; },
  tocco()    { return this._mq(this.Q_TOCCO); },
  // Barra in basso: telefono e tablet in verticale
  barraInBasso() { return this._mq('(max-width: 860px)'); },

  tipo() { return this.telefono() ? 'telefono' : this.tablet() ? 'tablet' : 'computer'; },

  applica() {
    const h = document.documentElement, t = this.tipo();
    h.classList.toggle('dev-telefono', t === 'telefono');
    h.classList.toggle('dev-tablet', t === 'tablet');
    h.classList.toggle('dev-computer', t === 'computer');
    h.classList.toggle('tocco', this.tocco());
    h.classList.toggle('compatto', this.compatto());
    // Barra in alto di Ordini: sotto SPAZIO_OROLOGIO l'orologio coprirebbe ricerca e tendine
    h.classList.toggle('spazio-stretto', this.larghezzaMain() < this.SPAZIO_OROLOGIO);
    this.filtriOrdini();
  },
  // Filtri in cima a Ordini (Tutti, Interne, Esterne, DTF, Archivio): su una riga se ci stanno davvero,
  // altrimenti su due (Tutti + Interne sopra, Esterne + DTF + Archivio sotto). Si misura lo spazio vero,
  // non la larghezza dello schermo: sul MacBook 13 con la barra aperta si coprivano (2026-12-23)
  filtriOrdini() {
    const b = document.querySelector('.lav-boxes.ord-lav');
    if (!b) return;
    b.classList.remove('due-righe');
    if (this.telefono() || !b.getClientRects().length) return;
    const figli = [...b.children].filter(c => c.getClientRects().length);
    const gap = parseFloat(getComputedStyle(b).columnGap) || 0;
    const serve = figli.reduce((a, c) => a + Math.max(c.scrollWidth, c.getBoundingClientRect().width), 0) + gap * Math.max(0, figli.length - 1);
    b.classList.toggle('due-righe', serve > b.clientWidth + 1);
  },

  init() {
    this.applica();
    // Al cambio di fascia (rotazione del tablet, finestra ridimensionata) si ridisegna la pagina
    let prima = this._firma();
    const cambio = () => {
      this.applica();
      const ora = this._firma();
      if (ora === prima) return;
      prima = ora;
      if (typeof TCAuth !== 'undefined' && TCAuth.isLoggedIn?.() && typeof renderApp === 'function') {
        renderApp();
        if (typeof renderCurrentView === 'function') renderCurrentView();
      }
    };
    [this.Q_TELEFONO, this.Q_TABLET, this.Q_COMPATTO, this.Q_TOCCO, '(max-width: 860px)']
      .forEach(q => window.matchMedia?.(q).addEventListener?.('change', cambio));
    // Finestra ridimensionata o barra laterale aperta/chiusa: lo spazio della lista cambia (si misura a movimento finito)
    let attesa = null;
    const dopo = () => { clearTimeout(attesa); attesa = setTimeout(cambio, 320); };
    window.addEventListener('resize', dopo);
    // …e al primo disegno della pagina, quando l'area principale c'è davvero
    if (window.ResizeObserver) new ResizeObserver(dopo).observe(document.body || document.documentElement);
    new MutationObserver(dopo).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  },
  _firma() { return [this.tipo(), this.compatto(), this.tocco(), this.barraInBasso()].join('|'); },
};

window.Disp = Disp;
Disp.init();

// ── Telefono: i fogli (finestre dal basso) si chiudono trascinandoli giù dalla parte alta ──
// Si prende il foglio dalla testata (primi 90px) quando è in cima; oltre 110px (o con uno scatto veloce)
// si chiude come col tasto ✕ della testata, così valgono gli stessi controlli (es. modifiche non salvate).
(() => {
  let foglio = null, y0 = 0, t0 = 0, dy = 0;
  const reset = (m) => { m.style.transition = 'transform 220ms cubic-bezier(.2,.8,.2,1)'; m.style.transform = ''; setTimeout(() => { m.style.transition = ''; }, 240); };
  document.addEventListener('touchstart', (e) => {
    if (!Disp.telefono() || e.touches.length !== 1) return;
    const m = e.target.closest?.('.modal-overlay.active > .modal');
    if (!m || m.scrollTop > 0) return;
    const y = e.touches[0].clientY;
    if (y - m.getBoundingClientRect().top > 90) return;
    if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    foglio = m; y0 = y; t0 = Date.now(); dy = 0;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!foglio) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    foglio.style.transition = 'none';
    foglio.style.transform = dy ? `translateY(${dy}px)` : '';
  }, { passive: true });
  const fine = () => {
    if (!foglio) return;
    const m = foglio; foglio = null;
    const veloce = dy > 40 && dy / Math.max(1, Date.now() - t0) > 0.6;
    if (dy < 110 && !veloce) { reset(m); return; }
    const overlay = m.parentElement;
    const chiudi = m.querySelector('.modal-header [aria-label="Chiudi"], .modal-header .btn-icon:last-child, [aria-label="Chiudi"]');
    m.style.transition = 'transform 180ms ease-out'; m.style.transform = 'translateY(100%)';
    setTimeout(() => {
      if (chiudi) chiudi.click();
      else if (overlay?.id && typeof closeModal === 'function') closeModal(overlay.id);
      else overlay?.classList.remove('active');
      // Se il foglio è rimasto aperto (es. c'erano modifiche da confermare) torna al suo posto
      setTimeout(() => { if (overlay?.classList.contains('active')) reset(m); else { m.style.transform = ''; m.style.transition = ''; } }, 60);
    }, 170);
  };
  document.addEventListener('touchend', fine, { passive: true });
  document.addEventListener('touchcancel', fine, { passive: true });
})();

// ── Touch: trascinamento degli elementi «draggable» (coda DTF, Planner, pulsanti, team…) ──
// Col dito il trascinamento HTML del computer non parte (o parte male a seconda del telefono).
// Qui: si tiene premuto ~450 ms, l'elemento si «stacca» (copia che segue il dito) e si inviano
// gli stessi eventi del mouse (dragstart, dragover, drop, dragend) agli stessi gestori:
// le sezioni funzionano senza codice a parte. Muovendo il dito prima, è un normale scorrimento.
(() => {
  const ATTESA = 450, TOLLERANZA = 10;
  let s = null;   // { el, x0, y0, timer, attivo, copia, dt, sopra, dx, dy }

  const evento = (tipo, bersaglio, x, y) => {
    let ev;
    try { ev = new DragEvent(tipo, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: s.dt }); }
    catch { ev = new Event(tipo, { bubbles: true, cancelable: true }); Object.assign(ev, { clientX: x, clientY: y, dataTransfer: s.dt }); }
    // Alcuni browser non accettano dataTransfer nel costruttore: lo si aggiunge a mano
    if (!ev.dataTransfer) Object.defineProperty(ev, 'dataTransfer', { value: s.dt });
    bersaglio.dispatchEvent(ev);
    return ev;
  };
  const sotto = (x, y) => {
    s.copia.style.display = 'none';
    const el = document.elementFromPoint(x, y);
    s.copia.style.display = '';
    return el;
  };
  const scorriBordo = (y) => {   // vicino ai bordi dello schermo la pagina scorre da sola
    const m = 70, h = window.innerHeight;
    const passo = y < m ? -(m - y) / 3 : y > h - m - 80 ? (y - (h - m - 80)) / 3 : 0;
    if (!passo) return;
    const main = document.getElementById('main-content');
    (main && main.scrollHeight > main.clientHeight + 5 ? main : document.scrollingElement)?.scrollBy(0, passo);
  };
  const avvia = () => {
    const r = s.el.getBoundingClientRect();
    try { s.dt = new DataTransfer(); } catch { const d = {}; s.dt = { setData: (k, v) => { d[k] = v; }, getData: (k) => d[k] || '', effectAllowed: 'all', dropEffect: 'move', types: [], items: [], files: [] }; }
    s.attivo = true;
    s.dx = s.x0 - r.left; s.dy = s.y0 - r.top;
    s.copia = s.el.cloneNode(true);
    Object.assign(s.copia.style, {
      position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: 0,
      zIndex: 5000, pointerEvents: 'none', opacity: 0.92, transform: 'scale(1.03)', transition: 'transform 120ms',
      boxShadow: '0 18px 40px -12px rgba(20, 24, 40, 0.45)', borderRadius: getComputedStyle(s.el).borderRadius,
    });
    s.copia.removeAttribute('id');
    document.body.appendChild(s.copia);
    navigator.vibrate?.(12);
    evento('dragstart', s.el, s.x0, s.y0);
  };
  const fine = (annulla) => {
    if (!s) return;
    clearTimeout(s.timer);
    if (s.attivo) {
      if (!annulla && s.sopra) evento('drop', s.sopra, s.xu, s.yu);
      evento('dragend', s.el, s.xu, s.yu);
      s.copia?.remove();
    }
    s = null;
  };

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || !Disp.tocco()) return;
    const el = e.target.closest?.('[draggable="true"]');
    if (!el || e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const t = e.touches[0];
    s = { el, x0: t.clientX, y0: t.clientY, xu: t.clientX, yu: t.clientY, attivo: false };
    s.timer = setTimeout(() => { if (s && !s.attivo) avvia(); }, ATTESA);
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!s) return;
    const t = e.touches[0];
    if (!s.attivo) {
      if (Math.hypot(t.clientX - s.x0, t.clientY - s.y0) > TOLLERANZA) fine(true);   // è uno scorrimento
      return;
    }
    e.preventDefault();   // trascinando la pagina non scorre
    s.xu = t.clientX; s.yu = t.clientY;
    s.copia.style.left = `${t.clientX - s.dx}px`;
    s.copia.style.top = `${t.clientY - s.dy}px`;
    const el = sotto(t.clientX, t.clientY);
    if (el && el !== s.sopra) {
      if (s.sopra) evento('dragleave', s.sopra, t.clientX, t.clientY);
      evento('dragenter', el, t.clientX, t.clientY);
    }
    s.sopra = el || null;
    if (el) evento('dragover', el, t.clientX, t.clientY);
    scorriBordo(t.clientY);
  }, { passive: false });

  document.addEventListener('touchend', () => fine(false), { passive: true });
  document.addEventListener('touchcancel', () => fine(true), { passive: true });
  // Durante l'attesa niente menu del tasto destro / anteprima del browser sugli elementi trascinabili
  document.addEventListener('contextmenu', (e) => { if (s && Disp.tocco()) e.preventDefault(); });
})();
