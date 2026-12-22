/**
 * T&C Factory — Messaggi, notifiche e promemoria tra utenti
 * Pulsante chat accanto al profilo (navbar) e nel pannello "Altro" (smartphone).
 * Un messaggio può portarsi dietro un elemento della schermata, scelto con
 * "Seleziona dalla schermata": chi lo riceve lo apre con un clic.
 * Promemoria: un messaggio con ricorda_il arriva al destinatario solo da quell'ora.
 * Tabella messages (sql/messaggi.sql): ognuno legge solo i suoi messaggi.
 */

const MESSAGES_POLL_MS = 60000;   // controlla i promemoria in arrivo
const MESSAGES_LIMIT   = 300;

const MSG_TRILLO_TESTO = 'Trillo!';
const MSG_TRILLO_PAUSA_MS = 10000;   // come su MSN: niente raffiche di trilli
const msgTrilloIcon = (s = 16) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="${s}" height="${s}"><path d="m2 8 2 2-2 2 2 2-2 2"/><path d="m22 8-2 2 2 2-2 2 2 2"/><rect width="8" height="14" x="8" y="5" rx="1"/></svg>`;

const Messages = {
  _list: [],
  loaded: false,
  error: null,
  _timer: null,
  _channel: null,
  _seen: new Set(),   // messaggi già notificati in questa sessione

  _me() { return TCAuth.getNickname(); },
  _arrivo(m) { return m.ricorda_il || m.created_at; },
  _arrivato(m) { return !m.ricorda_il || new Date(m.ricorda_il) <= new Date(); },

  received() {
    return this._list.filter(m => m.destinatario === this._me() && this._arrivato(m))
      .sort((a, b) => this._arrivo(b).localeCompare(this._arrivo(a)));
  },
  sent() {
    return this._list.filter(m => m.mittente === this._me())
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  },
  unreadCount() { return this.received().filter(m => !m.letto_at).length; },

  // Messaggi e promemoria sono separati: promemoria = ha un giorno e un'ora (ricorda_il)
  _isPromemoria(m) { return !!m.ricorda_il; },
  messaggiRicevuti() { return this.received().filter(m => !this._isPromemoria(m)); },
  messaggiInviati()  { return this.sent().filter(m => !this._isPromemoria(m)); },
  // In programma: quelli che ho messo io e non sono ancora arrivati, dal più vicino
  promemoriaInProgramma() {
    return this._list.filter(m => this._isPromemoria(m) && m.mittente === this._me() && !this._arrivato(m))
      .sort((a, b) => a.ricorda_il.localeCompare(b.ricorda_il));
  },
  // Arrivati: per me o messi da me per altri, dal più recente
  promemoriaArrivati() {
    const me = this._me();
    return this._list.filter(m => this._isPromemoria(m) && this._arrivato(m) && (m.destinatario === me || m.mittente === me))
      .sort((a, b) => b.ricorda_il.localeCompare(a.ricorda_il));
  },
  unreadMessaggi()   { return this.messaggiRicevuti().filter(m => !m.letto_at).length; },
  unreadPromemoria() { return this.received().filter(m => this._isPromemoria(m) && !m.letto_at).length; },

  async load() {
    const { data, error } = await supabaseClient.from('messages').select('*')
      .order('created_at', { ascending: false }).limit(MESSAGES_LIMIT);
    if (error) {
      // Tabella assente: lo script SQL non è ancora stato eseguito
      this.error = /relation .* does not exist|Could not find the table/i.test(error.message) || error.code === '42P01' || error.code === 'PGRST205'
        ? Object.assign(new Error('Messaggi non ancora attivati sul database'), { notInstalled: true })
        : new Error('Errore di connessione');
    } else {
      const first = !this.loaded;
      this._list = data || [];
      this.error = null;
      // Al primo caricamento non si notifica lo storico, solo quello che arriva dopo
      this.received().forEach(m => { if (first || this._seen.has(m.id)) this._seen.add(m.id); else this._notify(m); });
    }
    this.loaded = true;
    refreshMessagesUi();
    return this._list;
  },

  start() {
    this.load();
    clearInterval(this._timer);
    this._timer = setInterval(() => this.load(), MESSAGES_POLL_MS);
    this._channel = supabaseClient.channel('messaggi')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `destinatario=eq.${this._me()}` }, (p) => {
        if (this._list.some(m => m.id === p.new.id)) return;
        this._list.unshift(p.new);
        if (this._arrivato(p.new)) this._notify(p.new);
        refreshMessagesUi();
      })
      .subscribe();
  },

  stop() {
    clearInterval(this._timer);
    this._timer = null;
    if (this._channel) supabaseClient.removeChannel(this._channel);
    this._channel = null;
    Object.assign(this, { _list: [], loaded: false, error: null, _seen: new Set() });
  },

  // Un messaggio per ogni destinatario
  async send(destinatari, testo, riferimento, ricordaIl, trillo = false) {
    const rows = destinatari.map(d => ({
      mittente: this._me(), destinatario: d, testo: testo.trim(),
      riferimento: riferimento || null, ricorda_il: ricordaIl || null,
      ...(trillo ? { trillo: true } : {}),
    }));
    const { data, error } = await supabaseClient.from('messages').insert(rows).select();
    if (error) throw new Error(this.error?.notInstalled ? this.error.message : 'Impossibile inviare il messaggio');
    // I messaggi a sé stessi arrivano anche dal canale: niente doppioni
    data.forEach(m => { if (!this._list.some(x => x.id === m.id)) this._list.unshift(m); });
    data.filter(m => m.destinatario === this._me() && this._arrivato(m)).forEach(m => this._seen.add(m.id));
    refreshMessagesUi();
  },

  // Trillo: fa vibrare lo schermo di chi lo riceve (uno ogni 10 secondi per persona)
  _ultimoTrillo: {},
  async trillo(destinatari) {
    const ora = Date.now();
    const a = destinatari.filter(d => d !== this._me());
    if (!a.length) throw new Error('Il trillo si manda a qualcun altro');
    const presto = a.filter(d => ora - (this._ultimoTrillo[d] || 0) < MSG_TRILLO_PAUSA_MS);
    if (presto.length) throw new Error(`Hai appena mandato un trillo a ${presto.join(', ')}: aspetta qualche secondo`);
    await this.send(a, MSG_TRILLO_TESTO, null, null, true);
    a.forEach(d => { this._ultimoTrillo[d] = ora; });
  },

  // Promemoria non ancora arrivato: il mittente può cambiare testo, ora, destinatario ed elemento
  async update(id, campi) {
    const { data, error } = await supabaseClient.from('messages').update(campi).eq('id', id).select();
    if (error || !data?.length) throw new Error('Impossibile modificare il promemoria (forse è già arrivato)');
    const i = this._list.findIndex(m => m.id === id);
    if (i >= 0) this._list[i] = data[0];
    refreshMessagesUi();
  },

  async markRead(ids) {
    if (!ids.length) return;
    const now = new Date().toISOString();
    this._list.forEach(m => { if (ids.includes(m.id)) m.letto_at = now; });
    refreshMessagesUi();
    await supabaseClient.from('messages').update({ letto_at: now }).in('id', ids);
  },

  async remove(id) { return this.removeMany([id]); },

  async removeMany(ids) {
    if (!ids.length) return;
    for (let i = 0; i < ids.length; i += 100) {
      const part = ids.slice(i, i + 100);
      const { error } = await supabaseClient.from('messages').delete().in('id', part);
      if (error) throw new Error(ids.length > 1 ? 'Impossibile eliminare i messaggi' : 'Impossibile eliminare il messaggio');
      this._list = this._list.filter(m => !part.includes(m.id));
    }
    refreshMessagesUi();
  },

  // Avviso dentro il gestionale + notifica del computer se la scheda non è in primo piano
  _notify(m) {
    if (this._seen.has(m.id)) return;
    this._seen.add(m.id);
    const da = m.mittente === this._me() ? 'Promemoria' : m.ricorda_il ? `Promemoria di ${m.mittente}` : m.mittente;
    showMessageToast(m, da);
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      try {
        const n = new Notification(`${da} — T&C Factory`, { body: m.trillo ? `${m.mittente} ti ha mandato un trillo` : m.testo, tag: m.id });
        n.onclick = () => { window.focus(); openMessagesPanel(); n.close(); };
      } catch {}
    }
  },
};

window.Messages = Messages;

// ─────────────────────────────────────────────
// ELEMENTI ALLEGATI
// { tipo: 'ordine'|'cliente'|'prodotto'|'evento'|'pagina', id, label, hash }
// ─────────────────────────────────────────────

const MSG_REF_TIPI = {
  ordine:   { label: 'Ordine',   icon: () => Icons.package(13),      sezioni: ['ordini', 'dtf', 'esterne', 'planner', 'clienti', 'cassa', 'cestino'] },
  cliente:  { label: 'Cliente',  icon: () => Icons.users(13),        sezioni: ['clienti'] },
  prodotto: { label: 'Prodotto', icon: () => Icons.shirt(13),        sezioni: ['prodotti'] },
  evento:   { label: 'Evento',   icon: () => Icons.calendarDays(13), sezioni: ['planner'] },
  pagina:   { label: 'Pagina',   icon: () => Icons.link(13),         sezioni: [] },
  // Questionario anonimo (2026-12-22): si apre solo da qui, lo manda l'admin a tutti
  questionario: { label: 'Da compilare', icon: () => Icons.edit(13), sezioni: [] },
};

// Gli elementi cliccabili si riconoscono da cosa aprono
const MSG_REF_PATTERNS = [
  [/openOrderDetail\('([^']+)'\)/,        'ordine'],
  [/Nav\.go\('clienti',\s*'([^']+)'\)/,   'cliente'],
  [/openProductForm\('([^']+)'\)/,        'prodotto'],
  [/openCalEventDialog\('([^']+)',/,      'evento'],
];

const MsgRef = {
  make(tipo, id) {
    const label =
      tipo === 'ordine'   ? (() => { const o = TCFactory.getOrderById(id); return o && `${TCFactory.orderCode(o)} · ${o.nome || ''}`.trim(); })() :
      tipo === 'cliente'  ? (() => { const c = TCFactory.getClient(id); return c && TCFactory.clientName(c); })() :
      tipo === 'prodotto' ? (() => { const p = TCFactory.getProduct(id); return p && TCFactory.productLabel(p); })() :
      tipo === 'evento'   ? TCFactory.getCalendarEvents().find(e => String(e.id) === String(id))?.title :
      null;
    return label ? { tipo, id: String(id), label } : null;
  },

  // Cosa c'è sotto il punto cliccato: un elemento riconosciuto, altrimenti la pagina
  fromElement(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const onclick = n.getAttribute?.('onclick') || '';
      for (const [re, tipo] of MSG_REF_PATTERNS) {
        const m = onclick.match(re);
        const ref = m && this.make(tipo, m[1]);
        if (ref) return { ref, node: n };
      }
      if (n.dataset?.product) { const ref = this.make('prodotto', n.dataset.product); if (ref) return { ref, node: n }; }
      if (n.id === 'order-detail-modal' && AppState.selectedOrder) {
        const ref = this.make('ordine', AppState.selectedOrder.id);
        if (ref) return { ref, node: n.querySelector('.modal') || n };
      }
    }
    if (Nav.current === 'clienti' && Nav.param) {
      const ref = this.make('cliente', Nav.param);
      if (ref) return { ref, node: document.querySelector('.view:not([hidden])') || el };
    }
    const node = el.closest('tr, li, button, a, .config-row, .glass-card, .modal') || el;
    const testo = (node.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const titolo = document.getElementById('toolbar-title')?.textContent?.trim() || 'Pagina';
    return { ref: { tipo: 'pagina', id: null, label: testo ? `${titolo} · ${testo}` : titolo, hash: location.hash || '#/' + Nav.current }, node };
  },

  sezione(ref) {
    return ref.tipo === 'pagina' ? (ref.hash || '').replace(/^#\/?/, '').split('/')[0] : null;
  },

  canOpen(ref) {
    if (ref.tipo === 'questionario') return true;
    const sezioni = ref.tipo === 'pagina' ? [this.sezione(ref)] : MSG_REF_TIPI[ref.tipo]?.sezioni || [];
    return sezioni.some(id => Nav.isAllowed(id));
  },

  open(ref) {
    if (!this.canOpen(ref)) { showToast('Non hai accesso a questa scheda', 'error'); return; }
    closeModal('msg-modal');
    if (ref.tipo === 'questionario') { openQuestionario(); return; }
    if (ref.tipo === 'ordine') {
      if (!TCFactory.getOrderById(ref.id)) { showToast('Ordine non trovato', 'error'); return; }
      openOrderDetail(ref.id);
    } else if (ref.tipo === 'cliente') Nav.go('clienti', ref.id);
    else if (ref.tipo === 'prodotto') { Nav.go('prodotti'); if (TCFactory.getProduct(ref.id)) openProductForm(ref.id); else showToast('Prodotto non trovato', 'error'); }
    else if (ref.tipo === 'evento') { Nav.go('planner'); openCalEventDialog(ref.id, null); }
    else if (ref.hash) location.hash = ref.hash;
  },

  chip(ref, onclick) {
    const t = MSG_REF_TIPI[ref.tipo] || MSG_REF_TIPI.pagina;
    return `<button type="button" class="msg-ref" ${onclick ? `onclick="${onclick}"` : 'disabled'} title="${t.label}: ${escapeHtml(ref.label)}">
      ${t.icon()}<span><small>${t.label}</small> ${escapeHtml(ref.label)}</span></button>`;
  },
};

// ─────────────────────────────────────────────
// SELEZIONE DALLA SCHERMATA
// ─────────────────────────────────────────────

const MsgPicker = {
  active: false,
  _onPick: null,
  _onCancel: null,

  start(onPick, onCancel) {
    this.active = true;
    this._onPick = onPick;
    this._onCancel = onCancel;
    document.querySelector('.profile-menu')?.remove();
    Nav.closeDrawer();
    document.body.insertAdjacentHTML('beforeend', `
      <div id="msg-pick-box" class="msg-pick-box" hidden><span></span></div>
      <div id="msg-pick-banner" class="msg-pick-banner" role="status">
        ${Icons.messageCircle(16)} <span>Tocca l'elemento da inviare</span>
        <button type="button" class="btn btn-secondary btn-sm" onclick="MsgPicker.cancel()">Annulla</button>
      </div>`);
    document.documentElement.classList.add('msg-picking');
    document.addEventListener('mousemove', this._move, true);
    document.addEventListener('mousedown', this._block, true);
    document.addEventListener('click', this._click, true);
    document.addEventListener('keydown', this._key, true);
  },

  _end() {
    this.active = false;
    document.documentElement.classList.remove('msg-picking');
    document.getElementById('msg-pick-box')?.remove();
    document.getElementById('msg-pick-banner')?.remove();
    document.removeEventListener('mousemove', this._move, true);
    document.removeEventListener('mousedown', this._block, true);
    document.removeEventListener('click', this._click, true);
    document.removeEventListener('keydown', this._key, true);
  },

  cancel() { this._end(); this._onCancel?.(); },

  _inBanner: (e) => !!e.target.closest?.('#msg-pick-banner'),

  _move(e) {
    if (MsgPicker._inBanner(e)) return;
    const box = document.getElementById('msg-pick-box');
    if (!box) return;
    const { ref, node } = MsgRef.fromElement(e.target);
    const r = node.getBoundingClientRect();
    Object.assign(box.style, { top: `${r.top - 3}px`, left: `${r.left - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` });
    box.querySelector('span').textContent = `${MSG_REF_TIPI[ref.tipo].label}: ${ref.label}`;
    box.hidden = false;
  },

  _block(e) { if (!MsgPicker._inBanner(e)) e.preventDefault(); },

  _click(e) {
    if (MsgPicker._inBanner(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const { ref } = MsgRef.fromElement(e.target);
    const onPick = MsgPicker._onPick;
    MsgPicker._end();
    onPick?.(ref);
  },

  _key(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    MsgPicker.cancel();
  },
};

window.MsgPicker = MsgPicker;

// ─────────────────────────────────────────────
// PANNELLO MESSAGGI
// ─────────────────────────────────────────────

// Due sezioni separate: Messaggi (ricevuti/inviati) e Promemoria (in programma/arrivati)
const MsgState = { sezione: 'messaggi', tab: 'ricevuti', ptab: 'programma' };

const msgWhen = (iso) => {
  const d = new Date(iso);
  const oggi = new Date().toDateString() === d.toDateString();
  return oggi ? d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

// Contatore sul pulsante chat e pannello aperto sempre aggiornati
function refreshMessagesUi() {
  if (!TCAuth.isLoggedIn()) return;
  renderSidebar();
  if (document.getElementById('msg-modal')?.classList.contains('active')) renderMessagesPanel();
}

function messagesButton(cls = 'sidebar-msg-btn') {
  const n = Messages.unreadCount();
  return `<button type="button" class="${cls}" onclick="closeModal('more-sheet');openMessagesPanel()"
      aria-label="Messaggi${n ? ` (${n} da leggere)` : ''}" title="Messaggi e promemoria">
    ${Icons.messageCircle(18)}${n ? `<span class="msg-badge">${n > 99 ? '99+' : n}</span>` : ''}
  </button>`;
}

// tab: 'ricevuti' | 'inviati' (messaggi) oppure 'promemoria'
function openMessagesPanel(tab) {
  if (tab === 'promemoria') MsgState.sezione = 'promemoria';
  else if (tab) { MsgState.sezione = 'messaggi'; MsgState.tab = tab; }
  // Senza indicazioni si apre dove c'è qualcosa da leggere
  else if (!Messages.unreadMessaggi() && Messages.unreadPromemoria()) { MsgState.sezione = 'promemoria'; MsgState.ptab = 'arrivati'; }
  const modal = document.getElementById('msg-modal');
  renderMessagesPanel();
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('msg-modal'); };
  if (!Messages.loaded) Messages.load();
}

function msgSegmented(label, tabs, attivo, onclick) {
  return `<div class="segmented" role="tablist" aria-label="${label}">
    ${tabs.map(([id, txt]) => `<button type="button" role="tab" aria-selected="${attivo === id}" class="${attivo === id ? 'active' : ''}"
      onclick="${onclick}='${id}';renderMessagesPanel()">${txt}</button>`).join('')}
  </div>`;
}

function renderMessagesPanel() {
  const modal = document.getElementById('msg-modal');
  const promemoria = MsgState.sezione === 'promemoria';
  const ricevuti = MsgState.tab === 'ricevuti';
  const programma = MsgState.ptab === 'programma';
  const list = promemoria
    ? (programma ? Messages.promemoriaInProgramma() : Messages.promemoriaArrivati())
    : (ricevuti ? Messages.messaggiRicevuti() : Messages.messaggiInviati());
  const me = TCAuth.getNickname();
  const unreadIds = list.filter(m => m.destinatario === me && Messages._arrivato(m) && !m.letto_at).map(m => m.id);
  const nMsg = Messages.unreadMessaggi(), nProm = Messages.unreadPromemoria();
  const askNotify = 'Notification' in window && Notification.permission === 'default';

  const itemMessaggio = (m) => `
      <li class="msg-item ${ricevuti && !m.letto_at ? 'unread' : ''}">
        <div class="msg-item-head">
          <strong>${ricevuti ? escapeHtml(m.mittente) : m.destinatario === me ? 'A te' : `A ${escapeHtml(m.destinatario)}`}</strong>
          <span>${msgWhen(m.created_at)}${!ricevuti && m.letto_at && m.destinatario !== me ? ' · letto' : ''}</span>
        </div>
        ${m.trillo ? `<div class="msg-item-text trillo">${msgTrilloIcon(15)} ${ricevuti ? 'Ti ha mandato un trillo' : 'Hai mandato un trillo'}</div>`
          : `<div class="msg-item-text">${escapeHtml(m.testo)}</div>`}
        ${m.riferimento ? MsgRef.chip(m.riferimento, `MsgRef.open(Messages._list.find(x=>x.id==='${m.id}').riferimento)`) : ''}
        <div class="msg-item-actions">
          ${ricevuti && m.mittente !== me ? `<button type="button" class="btn btn-ghost btn-sm" onclick="sendTrillo(['${escapeHtml(m.mittente)}'])">${msgTrilloIcon(13)} Trillo</button>
            <button type="button" class="btn btn-ghost btn-sm" onclick="replyToMessage('${m.id}')">Rispondi</button>` : ''}
          <button type="button" class="btn btn-ghost btn-sm" onclick="deleteMessageConfirm('${m.id}')">Elimina</button>
        </div>
      </li>`;

  const itemPromemoria = (m) => {
    const perMe = m.destinatario === me, mio = m.mittente === me;
    const chi = perMe && mio ? 'Per te' : perMe ? `Da ${escapeHtml(m.mittente)}` : `Per ${escapeHtml(m.destinatario)}`;
    return `
      <li class="msg-item ${perMe && !programma && !m.letto_at ? 'unread' : ''}">
        <div class="msg-item-head">
          <strong>${chi}</strong>
          <span>${Icons.clock(12)} ${programma ? 'arriva ' : ''}${msgWhen(m.ricorda_il)}${!programma && !perMe && m.letto_at ? ' · letto' : ''}</span>
        </div>
        <div class="msg-item-text">${escapeHtml(m.testo)}</div>
        ${m.riferimento ? MsgRef.chip(m.riferimento, `MsgRef.open(Messages._list.find(x=>x.id==='${m.id}').riferimento)`) : ''}
        <div class="msg-item-actions">
          ${!mio ? `<button type="button" class="btn btn-ghost btn-sm" onclick="replyToMessage('${m.id}')">Rispondi</button>` : ''}
          ${programma ? `<button type="button" class="btn btn-ghost btn-sm" onclick="editPromemoria('${m.id}')">Modifica</button>` : ''}
          <button type="button" class="btn btn-ghost btn-sm" onclick="deleteMessageConfirm('${m.id}')">${programma ? 'Annulla' : 'Elimina'}</button>
        </div>
      </li>`;
  };

  const vuoto = promemoria
    ? (programma ? 'Nessun promemoria in programma.' : 'Nessun promemoria arrivato.')
    : (ricevuti ? 'Nessun messaggio ricevuto.' : 'Non hai ancora mandato messaggi.');
  const tuttiLabel = promemoria
    ? (programma ? 'Annulla tutti i promemoria in programma' : 'Elimina tutti i promemoria arrivati')
    : `Elimina tutti i ${ricevuti ? 'ricevuti' : 'inviati'}`;

  modal.innerHTML = `
    <div class="modal msg-panel" style="max-width:520px;" role="dialog" aria-modal="true" aria-label="Messaggi e promemoria">
      <div class="modal-header msg-sezioni-head">
        <div class="msg-sezioni" role="tablist" aria-label="Messaggi e promemoria">
          ${[['messaggi', 'Messaggi', nMsg], ['promemoria', 'Promemoria', nProm]].map(([id, txt, n]) => `
            <button type="button" role="tab" aria-selected="${MsgState.sezione === id}"
              class="btn ${MsgState.sezione === id ? 'btn-primary' : 'btn-secondary'}"
              onclick="MsgState.sezione='${id}';renderMessagesPanel()">${txt}${n ? `<span class="msg-sezioni-n">${n}</span>` : ''}</button>`).join('')}
        </div>
        <button class="btn-icon" onclick="closeModal('msg-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <div class="modal-body" style="gap:12px;">
        <div class="msg-actions">
          ${promemoria
            ? `<button type="button" class="btn btn-secondary" onclick="openMessageComposer({ promemoria: true })">${Icons.clock(15)} Nuovo promemoria</button>`
            : `<button type="button" class="btn btn-secondary" onclick="startMessagePick()">${Icons.magic(15)} Seleziona dalla schermata</button>
               <button type="button" class="btn btn-secondary" onclick="openMessageComposer()">${Icons.edit(15)} Scrivi</button>`}
        </div>
        ${askNotify ? `<button type="button" class="btn btn-ghost btn-sm" style="align-self:flex-start;" onclick="enableMessageNotifications()">${Icons.zap(13)} Avvisami anche con le notifiche del computer</button>` : ''}
        ${promemoria
          ? msgSegmented('Promemoria', [['programma', 'In programma'], ['arrivati', `Arrivati${nProm ? ` (${nProm})` : ''}`]], MsgState.ptab, 'MsgState.ptab')
          : msgSegmented('Messaggi', [['ricevuti', `Ricevuti${nMsg ? ` (${nMsg})` : ''}`], ['inviati', 'Inviati']], MsgState.tab, 'MsgState.tab')}
        ${Messages.error ? `<div class="settings-section-hint" style="margin:0;">${escapeHtml(Messages.error.message)}${Messages.error.notInstalled ? ' (esegui sql/messaggi.sql su Supabase)' : ''}</div>`
          : !Messages.loaded ? `<div class="settings-section-hint" style="margin:0;">Caricamento…</div>`
          : list.length ? `<ul class="msg-list">${list.map(promemoria ? itemPromemoria : itemMessaggio).join('')}</ul>
            <button type="button" class="btn btn-ghost btn-sm" style="align-self:flex-start;color:var(--priority-urgent);" onclick="deleteAllMessagesConfirm()">${Icons.trash(13)} ${tuttiLabel}</button>`
          : `<div class="settings-section-hint" style="margin:0;">${vuoto}</div>`}
      </div>
    </div>`;
  // Restano evidenziati finché il pannello è aperto, ma risultano letti
  if (unreadIds.length) setTimeout(() => Messages.markRead(unreadIds).catch(() => {}), 1500);
}

async function enableMessageNotifications() {
  try { await Notification.requestPermission(); } catch {}
  renderMessagesPanel();
}

async function deleteMessageConfirm(id) {
  const m = Messages._list.find(x => x.id === id);
  if (!m) return;
  const domanda = !Messages._arrivato(m) ? 'Annullare il promemoria?'
    : m.ricorda_il ? (m.mittente === m.destinatario ? 'Eliminare il promemoria?' : 'Eliminare il promemoria anche per l\'altra persona?')
    : m.mittente === TCAuth.getNickname() ? 'Eliminare il messaggio anche per chi lo ha ricevuto?'
    : `Eliminare il messaggio di ${m.mittente}?\n\nSparisce anche dai suoi inviati.`;
  if (!(await uiConfirm(domanda, { ok: Messages._arrivato(m) ? 'Elimina' : 'Annulla promemoria', cancel: 'Indietro', danger: true }))) return;
  try { await Messages.remove(id); showToast(!Messages._arrivato(m) ? 'Promemoria annullato' : m.ricorda_il ? 'Promemoria eliminato' : 'Messaggio eliminato'); }
  catch (e) { showToast(e.message, 'error'); }
}

async function deleteAllMessagesConfirm() {
  const promemoria = MsgState.sezione === 'promemoria';
  const ricevuti = MsgState.tab === 'ricevuti', programma = MsgState.ptab === 'programma';
  const list = promemoria
    ? (programma ? Messages.promemoriaInProgramma() : Messages.promemoriaArrivati())
    : (ricevuti ? Messages.messaggiRicevuti() : Messages.messaggiInviati());
  if (!list.length) return;
  const n = list.length;
  let domanda, ok, fatto;
  if (promemoria && programma) {
    domanda = `Annullare ${n === 1 ? 'il promemoria in programma' : `tutti i ${n} promemoria in programma`}?`;
    ok = n === 1 ? 'Annulla promemoria' : 'Annulla tutti'; fatto = n === 1 ? 'Promemoria annullato' : `${n} promemoria annullati`;
  } else if (promemoria) {
    domanda = `Eliminare ${n === 1 ? 'il promemoria arrivato' : `tutti i ${n} promemoria arrivati`}?\n\nQuelli scambiati con altri spariscono anche per loro.`;
    ok = n === 1 ? 'Elimina' : 'Elimina tutti'; fatto = n === 1 ? 'Promemoria eliminato' : `${n} promemoria eliminati`;
  } else {
    const nota = ricevuti ? 'Spariscono anche dagli inviati di chi te li ha mandati.' : 'Spariscono anche per chi li ha ricevuti.';
    domanda = `Eliminare ${n === 1 ? 'il messaggio' : `tutti i ${n} messaggi`} ${ricevuti ? 'ricevuti' : 'inviati'}?\n\n${nota}`;
    ok = n === 1 ? 'Elimina' : 'Elimina tutti'; fatto = n === 1 ? 'Messaggio eliminato' : `${n} messaggi eliminati`;
  }
  if (!(await uiConfirm(domanda, { ok, cancel: 'Indietro', danger: true }))) return;
  try { await Messages.removeMany(list.map(m => m.id)); showToast(fatto); }
  catch (e) { showToast(e.message, 'error'); }
}

function replyToMessage(id) {
  const m = Messages._list.find(x => x.id === id);
  if (m) openMessageComposer({ destinatari: [m.mittente], riferimento: m.riferimento, promemoria: false });
}

// ─────────────────────────────────────────────
// AVVISO DI MESSAGGIO ARRIVATO
// Scheda grande in alto, con animazione e suono. Resta finché non la si
// chiude (o 20 secondi, che si fermano col mouse sopra).
// ─────────────────────────────────────────────

const MsgSound = {
  _ctx: null,
  // I browser fanno suonare solo dopo un primo clic o tasto sulla pagina
  unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!this._ctx) this._ctx = new AC();
    if (this._ctx.state === 'suspended') this._ctx.resume().catch(() => {});
  },
  // Trillo: ronzio basso che vibra, come un telefono sul tavolo
  playTrillo() {
    try {
      this.unlock();
      const ctx = this._ctx;
      if (!ctx || ctx.state !== 'running') return;
      const t0 = ctx.currentTime + 0.02;
      [0, 0.22, 0.44].forEach(delay => {
        const t = t0 + delay;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.22, t + 0.02);
        gain.gain.setValueAtTime(0.22, t + 0.14);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
        gain.connect(ctx.destination);
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = 140;
        // Tremolo veloce: il "brrr" della vibrazione
        const lfo = ctx.createOscillator(), lfoGain = ctx.createGain();
        lfo.frequency.value = 32; lfoGain.gain.value = 60;
        lfo.connect(lfoGain).connect(osc.frequency);
        osc.connect(gain);
        [osc, lfo].forEach(o => { o.start(t); o.stop(t + 0.2); });
      });
    } catch {}
  },
  // Due note di campanello (Mi6 → La6), morbide
  play() {
    try {
      this.unlock();
      const ctx = this._ctx;
      if (!ctx || ctx.state !== 'running') return;
      const t0 = ctx.currentTime + 0.02;
      [[1318.5, 0], [1760, 0.16]].forEach(([freq, delay]) => {
        const t = t0 + delay;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.28, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
        gain.connect(ctx.destination);
        [[freq, 'sine', 1], [freq * 2, 'sine', 0.25]].forEach(([f, type, vol]) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = type;
          osc.frequency.value = f;
          g.gain.value = vol;
          osc.connect(g).connect(gain);
          osc.start(t);
          osc.stop(t + 0.95);
        });
      });
    } catch {}
  },
};
['pointerdown', 'keydown', 'touchstart'].forEach(ev =>
  document.addEventListener(ev, () => MsgSound.unlock(), { capture: true, passive: true }));

// Titolo della scheda che lampeggia finché la pagina non torna in primo piano
const MsgTitleBlink = {
  _timer: null, _orig: null,
  start(da, trillo) {
    if (!document.hidden || this._timer) return;
    this._orig = document.title;
    let on = false;
    this._timer = setInterval(() => { on = !on; document.title = on ? (trillo ? `📳 Trillo da ${da}` : `💬 Messaggio da ${da}`) : this._orig; }, 1000);
    const stop = () => { if (document.hidden) return; this.stop(); document.removeEventListener('visibilitychange', stop); };
    document.addEventListener('visibilitychange', stop);
  },
  stop() { clearInterval(this._timer); this._timer = null; if (this._orig) document.title = this._orig; },
};

function showMessageToast(m, da) {
  let stack = document.getElementById('msg-alert-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'msg-alert-stack';
    stack.className = 'msg-alert-stack';
    stack.setAttribute('aria-live', 'assertive');
    document.body.appendChild(stack);
  }
  const toSelf = m.mittente === Messages._me();
  const iniziale = escapeHtml((da || '?').trim().charAt(0).toUpperCase());
  const testo = m.trillo ? 'Ti ha mandato un trillo!' : m.testo.length > 220 ? m.testo.slice(0, 220) + '…' : m.testo;
  const card = document.createElement('div');
  card.className = 'msg-alert';
  card.setAttribute('role', 'alertdialog');
  card.setAttribute('aria-label', `${m.ricorda_il ? da : 'Nuovo messaggio da ' + da}`);
  card.innerHTML = `
    <div class="msg-alert-ring" aria-hidden="true"></div>
    <div class="msg-alert-avatar" aria-hidden="true">${m.ricorda_il ? Icons.clock(22) : iniziale}<span class="msg-alert-bell">${m.trillo ? msgTrilloIcon(13) : Icons.messageCircle(13)}</span></div>
    <div class="msg-alert-body">
      <div class="msg-alert-kicker">${m.ricorda_il ? 'Promemoria' : m.trillo ? 'Trillo!' : 'Nuovo messaggio'}</div>
      <strong class="msg-alert-from">${escapeHtml(da)}</strong>
      <div class="msg-alert-text">${escapeHtml(testo)}</div>
      ${m.riferimento ? `<div class="msg-alert-ref">${MsgRef.chip(m.riferimento, 'void 0')}</div>` : ''}
      <div class="msg-alert-actions">
        <button type="button" class="btn btn-primary btn-sm" data-act="open">Apri</button>
        ${toSelf ? '' : '<button type="button" class="btn btn-secondary btn-sm" data-act="reply">Rispondi</button>'}
        ${m.trillo && !toSelf ? `<button type="button" class="btn btn-secondary btn-sm" data-act="trillo">${msgTrilloIcon(13)} Trillo</button>` : ''}
      </div>
    </div>
    <button type="button" class="msg-alert-close" data-act="close" aria-label="Chiudi">${Icons.x(16)}</button>
    <div class="msg-alert-timer" aria-hidden="true"></div>`;

  const close = () => {
    if (card.classList.contains('leaving')) return;
    card.classList.add('leaving');
    setTimeout(() => card.remove(), 320);
  };
  card.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act], .msg-ref');
    const act = el?.dataset.act || (el ? 'ref' : 'open');
    close();
    if (act === 'close') return;
    Messages.markRead([m.id]).catch(() => {});
    if (act === 'reply') replyToMessage(m.id);
    else if (act === 'trillo') sendTrillo([m.mittente]);
    else if (act === 'ref') MsgRef.open(m.riferimento);
    else openMessagesPanel(m.ricorda_il ? 'promemoria' : 'ricevuti');
  });
  // Timer di chiusura, fermo col mouse sopra
  const DURATA = 20000;
  let rimasto = DURATA, partito = Date.now(), timer = setTimeout(close, DURATA);
  card.addEventListener('mouseenter', () => { clearTimeout(timer); rimasto -= Date.now() - partito; card.classList.add('paused'); });
  card.addEventListener('mouseleave', () => { partito = Date.now(); timer = setTimeout(close, rimasto); card.classList.remove('paused'); });

  stack.prepend(card);
  // Al massimo tre avvisi insieme
  [...stack.children].slice(3).forEach(c => c.remove());

  if (m.trillo) msgTrilloShake();
  else MsgSound.play();
  MsgTitleBlink.start(da, m.trillo);
  if (navigator.vibrate) try { navigator.vibrate(m.trillo ? [200, 60, 200, 60, 200] : [120, 60, 120]); } catch {}
  // Il pulsante chat "suona" anche lui (dopo che la barra si è aggiornata col contatore)
  setTimeout(() => document.querySelectorAll('.sidebar-msg-btn, .more-msg-btn').forEach(b => {
    b.classList.add('msg-ringing');
    setTimeout(() => b.classList.remove('msg-ringing'), 2200);
  }), 60);
}

// Lo schermo vibra (se la scheda è in secondo piano, appena si torna)
function msgTrilloShake() {
  if (document.hidden) {
    const dopo = () => { if (document.hidden) return; document.removeEventListener('visibilitychange', dopo); msgTrilloShake(); };
    document.addEventListener('visibilitychange', dopo);
    return;
  }
  MsgSound.playTrillo();
  const el = document.querySelector('.app-shell') || document.body;
  el.classList.remove('msg-trillo-shake');
  void el.offsetWidth;
  el.classList.add('msg-trillo-shake');
  setTimeout(() => el.classList.remove('msg-trillo-shake'), 700);
}

async function sendTrillo(destinatari) {
  try {
    await Messages.trillo(destinatari);
    showToast(`Trillo mandato a ${destinatari.filter(d => d !== TCAuth.getNickname()).join(', ')}`);
  } catch (e) { showToast(e.message, 'error'); }
}

// ─────────────────────────────────────────────
// NUOVO MESSAGGIO
// ─────────────────────────────────────────────

let _msgDraft = null;   // { destinatari: Set, riferimento, testo, promemoria, ricordaIl }
let _msgUsers = [];

const msgLocalInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
// L'orario del promemoria va a passi di 10 minuti (arrotonda per eccesso)
const MSG_STEP_MS = 600000;
const msgRound10 = (d) => new Date(Math.ceil(d.getTime() / MSG_STEP_MS) * MSG_STEP_MS);
function msgSetWhen(input) {
  const t = new Date(input.value);
  if (isNaN(t)) return;
  input.value = msgLocalInput(msgRound10(t));
  _msgDraft.ricordaIl = input.value;
}

function startMessagePick() {
  closeModal('msg-modal');
  MsgPicker.start((ref) => openMessageComposer({ riferimento: ref }));
}

function editPromemoria(id) {
  const m = Messages._list.find(x => x.id === id);
  if (!m || Messages._arrivato(m)) { showToast('Il promemoria è già arrivato', 'error'); return; }
  openMessageComposer({ editId: id, promemoria: true, destinatari: [m.destinatario], riferimento: m.riferimento,
    testo: m.testo, ricordaIl: msgLocalInput(new Date(m.ricorda_il)) });
}

async function openMessageComposer(prefill = {}) {
  closeModal('msg-modal');
  _msgDraft = {
    editId: prefill.editId || null,
    destinatari: new Set(prefill.destinatari || (prefill.promemoria ? [TCAuth.getNickname()] : [])),
    riferimento: prefill.riferimento || null,
    testo: prefill.testo || '',
    // Il promemoria ha la sua finestra: di base è per sé stessi
    promemoria: !!prefill.promemoria,
    ricordaIl: prefill.ricordaIl || msgLocalInput(msgRound10(new Date(Date.now() + 3600000))),
  };
  _msgUsers = (await TCAuth.listUsers().catch(() => [])).map(u => u.nickname);
  renderMessageComposer();
  setTimeout(() => document.getElementById('mc-testo')?.focus(), 50);
}

// Riprende la bozza dopo aver scelto un elemento dalla schermata
function pickForComposer() {
  closeModal('msg-compose-modal');
  MsgPicker.start((ref) => { _msgDraft.riferimento = ref; renderMessageComposer(); },
                  () => renderMessageComposer());
}

function renderMessageComposer() {
  const d = _msgDraft;
  const me = TCAuth.getNickname();
  const modal = document.getElementById('msg-compose-modal');
  const people = [me, ..._msgUsers.filter(u => u !== me)];
  modal.innerHTML = `
    <div class="modal" style="max-width:500px;" role="dialog" aria-modal="true" aria-labelledby="mc-title">
      <div class="modal-header">
        <h2 id="mc-title">${d.editId ? 'Modifica promemoria' : d.promemoria ? 'Nuovo promemoria' : 'Nuovo messaggio'}</h2>
        <button class="btn-icon" onclick="closeModal('msg-compose-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <form class="modal-body" style="gap:14px;" onsubmit="event.preventDefault();submitMessageComposer()">
        <div class="form-group">
          <span class="form-label">${d.promemoria ? 'Per chi' : 'A chi'}</span>
          <div class="chip-picker" role="group" aria-label="Destinatari">
            ${people.map(u => `
              <button type="button" class="chip chip-btn msg-to ${d.destinatari.has(u) ? 'active' : ''}" aria-pressed="${d.destinatari.has(u)}"
                onclick="toggleMessageTo('${escapeHtml(u)}')">${u === me ? 'Me stesso' : escapeHtml(u)}</button>`).join('')}
          </div>
        </div>
        <div class="form-group">
          <span class="form-label">Elemento</span>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            ${d.riferimento ? `${MsgRef.chip(d.riferimento)}
              <button type="button" class="btn-icon" onclick="_msgDraft.riferimento=null;renderMessageComposer()" aria-label="Togli l'elemento">${Icons.x(14)}</button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" onclick="pickForComposer()">${Icons.magic(13)} ${d.riferimento ? 'Cambia' : 'Seleziona dalla schermata'}</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="mc-testo">${d.promemoria ? 'Cosa ricordare' : 'Messaggio'}</label>
          <textarea id="mc-testo" class="form-textarea" rows="4" maxlength="2000" required placeholder="${d.promemoria ? 'Es. richiamare il cliente…' : 'Scrivi qualcosa…'}"
            oninput="_msgDraft.testo=this.value">${escapeHtml(d.testo)}</textarea>
        </div>
        ${d.promemoria ? `<div class="form-group">
          <label class="form-label" for="mc-quando">Quando arriva</label>
          <input id="mc-quando" type="datetime-local" class="form-input" value="${d.ricordaIl}" step="600"
            min="${msgLocalInput(msgRound10(new Date()))}" onchange="msgSetWhen(this)">
        </div>` : ''}
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          ${d.promemoria ? '' : `<button type="button" class="btn btn-secondary" style="margin-right:auto;" onclick="trilloFromComposer()"
            title="Fa vibrare lo schermo dei destinatari">${msgTrilloIcon(15)} Trillo</button>`}
          <button type="button" class="btn btn-secondary" onclick="closeModal('msg-compose-modal')${d.editId ? ";openMessagesPanel('promemoria')" : ''}">Annulla</button>
          <button type="submit" class="btn btn-primary" id="mc-send">${d.editId ? 'Salva' : d.promemoria ? 'Programma' : 'Invia'}</button>
        </div>
      </form>
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('msg-compose-modal'); };
}

function toggleMessageTo(u) {
  // In modifica il promemoria è uno solo: un destinatario
  if (_msgDraft.editId) _msgDraft.destinatari = new Set([u]);
  else if (_msgDraft.destinatari.has(u)) _msgDraft.destinatari.delete(u); else _msgDraft.destinatari.add(u);
  renderMessageComposer();
}

// Il trillo non chiude la finestra: si può ancora scrivere il messaggio
async function trilloFromComposer() {
  const a = [..._msgDraft.destinatari].filter(u => u !== TCAuth.getNickname());
  if (!a.length) { showToast('Scegli a chi mandare il trillo', 'error'); return; }
  await sendTrillo(a);
}

async function submitMessageComposer() {
  const d = _msgDraft;
  if (!d.destinatari.size) { showToast('Scegli almeno un destinatario', 'error'); return; }
  if (!d.testo.trim()) { showToast(d.promemoria ? 'Scrivi cosa ricordare' : 'Scrivi il messaggio', 'error'); return; }
  let ricordaIl = null;
  if (d.promemoria) {
    const t = new Date(d.ricordaIl);
    if (isNaN(t) || t <= new Date()) { showToast('Scegli un momento futuro per il promemoria', 'error'); return; }
    ricordaIl = t.toISOString();
  }
  const btn = document.getElementById('mc-send');
  btn.disabled = true;
  if (d.editId) {
    try {
      await Messages.update(d.editId, { destinatario: [...d.destinatari][0], testo: d.testo.trim(), riferimento: d.riferimento || null, ricorda_il: ricordaIl });
      closeModal('msg-compose-modal');
      MsgState.sezione = 'promemoria'; MsgState.ptab = 'programma';
      openMessagesPanel('promemoria');
      showToast(`Promemoria aggiornato: arriva ${msgWhen(ricordaIl)}`);
    } catch (e) { showToast(e.message, 'error'); btn.disabled = false; }
    return;
  }
  try {
    await Messages.send([...d.destinatari], d.testo, d.riferimento, ricordaIl);
    closeModal('msg-compose-modal');
    // Si torna alla sezione giusta, così si vede quello appena creato
    if (ricordaIl) { MsgState.sezione = 'promemoria'; MsgState.ptab = 'programma'; }
    showToast(ricordaIl ? `Promemoria programmato per ${msgWhen(ricordaIl)}` : 'Messaggio inviato');
  } catch (e) { showToast(e.message, 'error'); btn.disabled = false; }
}
