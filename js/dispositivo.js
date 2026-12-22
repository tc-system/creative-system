// ─────────────────────────────────────────────
// DISPOSITIVO: telefono, tablet o computer
// ─────────────────────────────────────────────
// Un solo gestionale che si adatta allo schermo (niente versione separata da tenere allineata).
//   telefono  ≤ 640px                → barra in basso, schede a una colonna
//   tablet    641–1180px             → in verticale (≤ 860) barra in basso, in orizzontale navbar a icone
//   computer  > 1180px               → tutto come prima
// Ordini e righe a schede (compatto): fino a 1024px, e sui tablet touch fino a 1366px
// Sul <html> mette le classi dev-telefono / dev-tablet / dev-computer e tocco (schermo touch),
// così il CSS (css/mobile.css) e il codice sanno sempre dove sono. Girando il tablet o
// allargando la finestra la pagina si ridisegna da sola.

const Disp = {
  Q_TELEFONO: '(max-width: 640px)',
  Q_TABLET:   '(min-width: 641px) and (max-width: 1180px)',
  // Ordini a schede invece che a tabella: schermi fino a 1024px e tablet touch fino a 1366px (iPad Pro in orizzontale)
  Q_COMPATTO: '(max-width: 1024px), (pointer: coarse) and (max-width: 1366px)',
  Q_TOCCO:    '(pointer: coarse)',

  _mq(q) { return !!window.matchMedia?.(q).matches; },
  telefono() { return this._mq(this.Q_TELEFONO); },
  tablet()   { return this._mq(this.Q_TABLET); },
  computer() { return !this.telefono() && !this.tablet(); },
  compatto() { return this._mq(this.Q_COMPATTO); },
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
