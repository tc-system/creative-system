/**
 * T&C Factory — Data Store v5.0
 * Ordini + Priorità + Tag, tutti sincronizzati in tempo reale su Supabase.
 */

// LAVORAZIONE (avanzamento produzione)
const LAVORAZIONE_DEFS = [
  { id: 'merceCompleta',  label: 'Merce completa', shortLabel: 'Merce' },
  { id: 'dtfPronti',      label: 'DTF pronti',      shortLabel: 'DTF' },
  { id: 'ordineStampato', label: 'Pronto',           shortLabel: 'Pronto' },
];

// EVASIONE (spedizione)
const EVASIONE_DEFS = [
  { id: 'speditoParzialmente', label: 'Spedito parzialmente', shortLabel: 'Parziale' },
  { id: 'spedito',             label: 'Evaso',                shortLabel: 'Evaso' },
];

// Colori dei negozi: sempre gli stessi in tutto il gestionale (tag di Ordini, Centro di controllo,
// Brand, Analytics, Report). Per id del negozio o per nome del tag. Chiesto da Riccardo il 2026-12-14.
// Se cambi un colore qui, cambialo anche in js/intro.js (si carica prima di questo file).
const NEGOZI_COLORI = {
  boxfactorylab:     '#ff0000',   // rosso
  salvatore:         '#009100',   // verde
  tcfactory:         '#1d4ed8',   // blu scuro
  bienjugado:        '#ff9600',   // arancione
  ciucciamilcalzino: '#38bdf8',   // celeste chiaro
  asteroidi:         '#14b8a6',   // verde acqua
  liveprinting:      '#8b5cf6',   // viola
};
const NEGOZI_ALIAS = { ciucciamiilcalzino: 'ciucciamilcalzino', ciucciami: 'ciucciamilcalzino', asteroidistore: 'asteroidi', bienjugado: 'bienjugado' };
function coloreNegozio(idONome) {
  const k = String(idONome || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return NEGOZI_COLORI[NEGOZI_ALIAS[k] || k] || null;
}

// Compatibilità con vecchio codice
const STAGE_DEFS = [...LAVORAZIONE_DEFS, ...EVASIONE_DEFS];

const TCFactory = {

  _orders: [],
  _priorities: [],
  _tags: [],
  _clients: [],
  _clientsAvailable: false,   // false finché non è stato eseguito sql/clienti-setup.sql
  _products: [],
  _productCategories: [],
  _suppliers: [],
  _productsPending: [],       // articoli trovati negli ordini e non in anagrafica (sql/prodotti-da-inserire.sql)
  _productsAvailable: false,  // false finché non è stato eseguito sql/prodotti-setup.sql
  _settings: {},
  _listeners: [],
  _channel: null,
  _isOnline: false,

  // ─────────────────────────────────────────────
  // INIT & REALTIME
  // ─────────────────────────────────────────────

  async init() {
    try {
      const [ordersRes, prioritiesRes, tagsRes] = await Promise.all([
        supabaseClient.from('orders').select('*').order('data_ordine', { ascending: true }),
        supabaseClient.from('priorities').select('*').order('sort_order', { ascending: true }),
        supabaseClient.from('tags').select('*'),
      ]);

      if (ordersRes.error) throw ordersRes.error;
      if (prioritiesRes.error) throw prioritiesRes.error;
      if (tagsRes.error) throw tagsRes.error;

      this._orders = (ordersRes.data || []).map(this._fromDb);
      this._db = {};
      this._orders.forEach(o => this._ricorda(o));
      this._priorities = prioritiesRes.data || [];
      this._tags = tagsRes.data || [];

      // Tabelle aggiunte dopo (clienti, prodotti, impostazioni): se mancano l'app funziona lo stesso
      await Promise.all([this.loadClients(), this.loadProducts(), this.loadSettings()]);

      this._isOnline = true;
      this._updateStatusBadge(true);
      this._subscribeRealtime();
      return true;
    } catch (e) {
      console.error('[TCFactory] Errore connessione a Supabase:', e.message);
      this._isOnline = false;
      this._updateStatusBadge(false);
      return false;
    }
  },

  _subscribeRealtime() {
    if (this._channel) { try { supabaseClient.removeChannel(this._channel); } catch {} }

    this._channel = supabaseClient
      .channel('gestionale-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' },     (p) => this._handleRealtimeOrders(p))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'priorities' }, (p) => this._handleRealtimeSimple(p, '_priorities', 'id'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tags' },       (p) => this._handleRealtimeSimple(p, '_tags', 'name'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clients' },    (p) => this._handleRealtimeSimple(p, '_clients', 'id'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' },   (p) => this._handleRealtimeSimple(p, '_products', 'id'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'product_categories' }, (p) => this._handleRealtimeSimple(p, '_productCategories', 'id'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'suppliers' }, (p) => this._handleRealtimeSimple(p, '_suppliers', 'id'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products_pending' }, (p) => this._handleRealtimeSimple(p, '_productsPending', 'id'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, (p) => {
        if (p.new?.key) this._settings[p.new.key] = p.new.value;
        this._notify();
      })
      .subscribe((status) => {
        this._isOnline = (status === 'SUBSCRIBED');
        this._updateStatusBadge(this._isOnline);
      });
  },

  _handleRealtimeOrders(payload) {
    if (payload.eventType === 'INSERT') {
      const o = this._fromDb(payload.new);
      if (!this._orders.find(x => x.id === o.id)) this._orders.push(o);
      this._ricorda(o);
    } else if (payload.eventType === 'UPDATE') {
      // Il realtime NON manda le colonne grandi rimaste uguali (modulo d'ordine, file…): se cambia solo
      // dtf_items, order_module manca. Si parte dalla riga già in memoria e si sovrappone solo ciò che arriva,
      // altrimenti il modulo diventa vuoto e il primo salvataggio lo cancellerebbe dal database.
      const idx = this._orders.findIndex(x => x.id === payload.new.id);
      const prev = idx >= 0 ? this._orders[idx] : null;
      const nuovi = Object.fromEntries(Object.entries(payload.new).filter(([, v]) => v !== undefined));
      const o = this._fromDb(prev ? { ...this._toDb(prev), created_by: prev.createdBy, created_at: prev.created_at, updated_at: prev.updated_at, ...nuovi } : payload.new);
      if (idx >= 0) this._orders[idx] = o; else this._orders.push(o);
      this._ricorda(o);
    } else if (payload.eventType === 'DELETE') {
      this._orders = this._orders.filter(x => x.id !== payload.old.id);
      delete this._db[payload.old.id];
    }
    this._notify();
  },

  _handleRealtimeSimple(payload, listKey, idField) {
    const list = this[listKey];
    if (payload.eventType === 'INSERT') {
      if (!list.find(x => x[idField] === payload.new[idField])) list.push(payload.new);
    } else if (payload.eventType === 'UPDATE') {
      const idx = list.findIndex(x => x[idField] === payload.new[idField]);
      if (idx >= 0) list[idx] = payload.new; else list.push(payload.new);
    } else if (payload.eventType === 'DELETE') {
      this[listKey] = list.filter(x => x[idField] !== payload.old[idField]);
    }
    this._notify();
  },

  // Logout: svuota i dati in memoria e chiude il canale realtime
  reset() {
    if (this._channel) { try { supabaseClient.removeChannel(this._channel); } catch {} this._channel = null; }
    Object.assign(this, { _orders: [], _priorities: [], _tags: [], _clients: [], _products: [], _productCategories: [], _suppliers: [], _productsPending: [], _calEvents: [], _settings: {}, _clientsAvailable: false, _productsAvailable: false });
  },

  onUpdate(fn) { this._listeners.push(fn); },
  _notify() { this._listeners.forEach(fn => { try { fn(); } catch {} }); },

  _updateStatusBadge(online) {
    const badge = document.getElementById('connection-badge');
    if (!badge) return;
    badge.textContent = online ? '🟢 Online' : '🔴 Offline';
    badge.title = online ? 'Connesso a Supabase — sync in tempo reale' : 'Connessione a Supabase non disponibile';
  },

  // ─────────────────────────────────────────────
  // MAPPING DB ↔ APP
  // ─────────────────────────────────────────────

  _fromDb(row) {
    return {
      id: row.id,
      nome: row.nome,
      dataOrdine: row.data_ordine,
      deadline: row.deadline || null,
      notes: row.notes || '',
      priorityId: row.priority_id,
      tags: row.tags || [],
      files: row.files || [],
      invoiceFiles: row.invoice_files || [],
      paymentDone: !!row.payment_done,
      paymentDate: row.payment_date || null,
      invoiceConfirmed: !!row.invoice_confirmed,
      lavorazioneEsterna: !!row.lavorazione_esterna,
      importo: parseFloat(row.importo) || 0,
      orderModule: row.order_module || { rows: [], acconto: '' },
      dtfItems: row.dtf_items || [],
      stages: row.stages || { merceCompleta: { done: false }, dtfPronti: { done: false }, ordineStampato: { done: false } },
      deletedAt: row.deleted_at || null,
      clientId: row.client_id || null,
      fattSocietaId: row.fatt_societa_id || null,
      fattNumero: row.fatt_numero || '',
      fattData: row.fatt_data || null,
      fattTotale: row.fatt_totale == null ? null : parseFloat(row.fatt_totale),
      incassi: Array.isArray(row.incassi) ? row.incassi : [],
      archived: row.archived,
      createdBy: row.created_by || null,   // scritto dal database alla creazione, non modificabile
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  },

  _toDb(order) {
    return {
      id: order.id,
      nome: order.nome,
      data_ordine: order.dataOrdine,
      deadline: order.deadline || null,
      notes: order.notes || '',
      priority_id: order.priorityId,
      tags: order.tags || [],
      files: order.files || [],
      invoice_files: order.invoiceFiles || [],
      payment_done: !!order.paymentDone,
      payment_date: order.paymentDate || null,
      invoice_confirmed: !!order.invoiceConfirmed,
      lavorazione_esterna: !!order.lavorazioneEsterna,
      importo: parseFloat(order.importo) || 0,
      order_module: order.orderModule || { rows: [], acconto: '' },
      dtf_items: order.dtfItems || [],
      stages: order.stages,
      archived: !!order.archived,
      deleted_at: order.deletedAt || null,
      client_id: order.clientId || null,
      fatt_societa_id: order.fattSocietaId || null,
      fatt_numero: order.fattNumero || '',
      fatt_data: order.fattData || null,
      fatt_totale: order.fattTotale == null || order.fattTotale === '' ? null : parseFloat(order.fattTotale),
      incassi: order.incassi || [],
    };
  },

  // ─────────────────────────────────────────────
  // ALLEGATI (Supabase Storage)
  // ─────────────────────────────────────────────

  MAX_FILE_BYTES: 2 * 1024 * 1024,

  async uploadFile(file) {
    if (file.size > this.MAX_FILE_BYTES) {
      throw new Error(`${file.name} supera 2MB`);
    }
    const safeName = Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '-' + file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
    const { error } = await supabaseClient.storage.from('allegati').upload(safeName, file);
    if (error) throw error;
    // Il bucket è privato: si salva il percorso, il link si genera all'apertura
    return { name: file.name, type: file.type, size: file.size, path: safeName };
  },

  // Link temporaneo (1 ora) per aprire un allegato; serve essere autenticati
  async getFileUrl(file) {
    const path = file.path || decodeURIComponent((file.url || '').split('/object/public/allegati/')[1] || '');
    if (!path) throw new Error('Percorso file mancante');
    const { data, error } = await supabaseClient.storage.from('allegati').createSignedUrl(path, 3600);
    if (error) throw error;
    return data.signedUrl;
  },

  // ─────────────────────────────────────────────
  // ORDINI
  // ─────────────────────────────────────────────

  getOrders() { return this._orders || []; },
  getOrderById(id) { return this._orders.find(o => o.id === id) || null; },

  // Ultima versione di ogni ordine arrivata dal database (formato colonne): updateOrder confronta con questa,
  // non con la copia in memoria, che alcune schermate cambiano subito per mostrare la modifica prima del salvataggio
  _db: {},
  _ricorda(o) { if (o) this._db[o.id] = this._toDb(o); return o; },

  // Attivi: non archiviati e non spediti parzialmente
  // Attivi: non archiviati e non ancora stampati
  // Ordine NEUTRO (nessuna lavorazione): niente Attivi, va direttamente in Evasione
  isNeutro(o)               { return !!o?.orderModule?.neutro; },
  // Bozza: ordine salvato incompleto dal form («Salva come bozza»); non va in lavorazione finché non si crea
  isBozza(o)                { return !!o?.orderModule?.bozza; },
  // Le schede dipendono dal ruolo dei pulsanti (Impostazioni → Pulsanti, js/pulsanti.js):
  // "Chiude la lavorazione" (Pronto), "Obbligatorio per l'evasione" (Merce), "Evade l'ordine" (Evaso)
  // Attivi: lavorazione non chiusa, oppure chiusa ma manca un pulsante obbligatorio (es. Pronto senza Merce)
  getActiveOrders()         { return this.getOrders().filter(o => !o.deletedAt && !o.archived && !this.isNeutro(o) && !this.isBozza(o) && !Pulsanti.isEvaso(o)
                                && (!Pulsanti.chiusa(o) || !Pulsanti.obbligatoriOk(o))); },
  // Evasione: lavorazione chiusa con tutti gli obbligatori, non ancora evasi
  getEvasioneOrders()       { return this.getOrders().filter(o => !o.deletedAt && !o.archived && !this.isBozza(o) && !Pulsanti.isEvaso(o)
                                && (this.isNeutro(o) || (Pulsanti.chiusa(o) && Pulsanti.obbligatoriOk(o)))); },
  // Da riscuotere: in archivio (evasi o archiviati col tasto Archivia) ma NON ancora pagati
  getDaRiscuotereOrders()   { return this.getOrders().filter(o => !o.deletedAt && (o.archived || Pulsanti.isEvaso(o)) && !o.paymentDone); },
  // Archivio: solo quando ENTRAMBI evaso E pagato
  getArchivedOrders()       { return this.getOrders().filter(o => !o.deletedAt && o.archived); },
  getTrashedOrders()        { return this.getOrders().filter(o => !!o.deletedAt); },

  // Codici ordine: 5 numeri in sequenza (00001, 00002…). Gli ordini vecchi hanno l'id "ORD-0001":
  // l'id nel database resta quello, ma si mostra sempre come codice a 5 cifre (orderCode).
  orderNumber(id) { const m = String(id || '').match(/^(?:ORD-)?(\d+)$/); return m ? parseInt(m[1], 10) : 0; },
  orderCode(o) {
    const id = typeof o === 'string' ? o : o?.id;
    const n = this.orderNumber(id);
    return n ? String(n).padStart(5, '0') : String(id || '');
  },
  generateId() {
    const next = Math.max(0, ...this._orders.map(o => this.orderNumber(o.id))) + 1;
    return String(next).padStart(5, '0');
  },
  // Codice libero per un ordine nuovo: il più alto tra quelli in memoria e quelli nel database.
  // Gli ordini creati da un collega, da Kamon o dall'app clienti possono non essere ancora arrivati
  // in tempo reale: contando solo la memoria si riusava un codice già preso e il salvataggio falliva.
  async _nextFreeId() {
    let dbMax = 0;
    const { data } = await supabaseClient.from('orders').select('id')
      .not('id', 'like', 'ORD-%').order('id', { ascending: false }).limit(1);
    if (data?.[0]) dbMax = this.orderNumber(data[0].id);
    const localMax = Math.max(0, ...this._orders.map(o => this.orderNumber(o.id)));
    return String(Math.max(dbMax, localMax) + 1).padStart(5, '0');
  },
  _isDuplicateId(error) { return error?.code === '23505'; },

  emptyStages() {
    return {
      merceCompleta:       { done: false },
      dtfPronti:           { done: false },
      ordineStampato:      { done: false },
      speditoParzialmente: { done: false },
      spedito:             { done: false },
    };
  },

  async addOrder(data) {
    const order = {
      id: this.generateId(),
      nome: data.nome,
      dataOrdine: data.dataOrdine,
      deadline: data.deadline || null,
      notes: data.notes || '',
      clientId: data.clientId || null,
      fattSocietaId: data.fattSocietaId !== undefined ? data.fattSocietaId : (typeof Fatt !== 'undefined' ? Fatt.predefinitaId() : null),
      fattNumero: '', fattData: null, fattTotale: null, incassi: [],
      priorityId: data.priorityId,
      tags: data.tags || [],
      files: data.files || [],
      invoiceFiles: data.invoiceFiles || [],
      paymentDone: false,
      paymentDate: null,
      invoiceConfirmed: false,
      lavorazioneEsterna: !!data.lavorazioneEsterna,
      importo: parseFloat(data.importo) || 0,
      orderModule: data.orderModule || { rows: [], acconto: '' },
      dtfItems: [],
      stages: this.emptyStages(),
      archived: false,
    };
    let row, error;
    for (let tentativo = 0; tentativo < 6; tentativo++) {
      ({ data: row, error } = await supabaseClient.from('orders').insert(this._toDb(order)).select().single());
      if (!error) break;
      if (this._isDuplicateId(error)) {
        // Codice già preso: si prende il primo libero dal database e si riprova
        const preso = this.orderNumber(order.id);
        const libero = this.orderNumber(await this._nextFreeId());
        order.id = String(Math.max(libero, preso + 1)).padStart(5, '0');
      } else break;
    }
    if (error) throw error;
    const created = this._fromDb(row);
    // Aggiorna subito il cache locale senza aspettare realtime
    this._orders = [...this._orders.filter(o => o.id !== created.id), this._ricorda(created)];
    this._log('Ordine creato', created.id, created.nome, { priorityId: created.priorityId, deadline: created.deadline });
    return created;
  },

  // opts.baseModule: il modulo d'ordine com'era quando è stato aperto il form; se nel database ora è diverso
  // l'ha cambiato qualcun altro e il salvataggio si ferma invece di cancellare il suo lavoro
  async updateOrder(id, patch, opts = {}) {
    const current = this.getOrderById(id);
    if (!current) throw new Error('Ordine non trovato');
    const merged = { ...current, ...patch };
    // Si scrivono solo le colonne cambiate rispetto al database: riscrivere tutta la riga dalla memoria del browser
    // sovrascriveva con dati vecchi (o vuoti) ciò che altri avevano salvato nel frattempo, come il modulo d'ordine.
    const prima = this._db[id] || this._toDb(current), dopo = this._toDb(merged);
    const cambi = Object.fromEntries(Object.entries(dopo).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(prima[k])));
    if (!Object.keys(cambi).length) return current;

    // Modulo d'ordine dal form: se nel frattempo l'ha cambiato qualcun altro, non si sovrascrive il suo lavoro
    if (cambi.order_module && opts.baseModule) {
      const { data: ora, error: e } = await supabaseClient.from('orders').select('*').eq('id', id).single();
      if (e) throw e;
      const base = this._toDb({ ...current, orderModule: opts.baseModule }).order_module;
      if (JSON.stringify(this._toDb(this._fromDb(ora)).order_module) !== JSON.stringify(base)) {
        this._orders = this._orders.map(o => o.id === id ? this._ricorda(this._fromDb(ora)) : o);
        this._notify();
        throw new Error('Il modulo d\'ordine è stato cambiato da un\'altra persona mentre lo modificavi: riapri l\'ordine e rifai la modifica');
      }
    }

    let row = null;
    // Fasi: si mandano solo quelle cambiate e il database le unisce alle sue (sql/ordini-fasi-unione.sql),
    // così due persone che spuntano fasi diverse insieme non si cancellano a vicenda
    if (cambi.stages) {
      const vecchie = prima.stages || {}, nuove = dopo.stages || {};
      const fasi = Object.fromEntries(Object.entries(nuove).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(vecchie[k])));
      const tolte = Object.keys(vecchie).filter(k => !(k in nuove));
      delete cambi.stages;
      const { data, error } = await supabaseClient.rpc('tc_ordine_fasi', { p_id: id, p_fasi: fasi, p_tolte: tolte });
      if (error) throw error;
      row = Array.isArray(data) ? data[0] : data;
      if (!row) throw new Error('Ordine non trovato o non modificabile');
    }
    if (Object.keys(cambi).length) {
      const { data, error } = await supabaseClient.from('orders').update(cambi).eq('id', id).select().single();
      if (error) throw error;
      row = data;
    }
    const updated = this._ricorda(this._fromDb(row));
    // Aggiorna subito il cache locale senza aspettare realtime
    this._orders = this._orders.map(o => o.id === id ? updated : o);
    return updated;
  },

  async setStage(id, stageId, done, label = null) {
    const current = this.getOrderById(id);
    if (!current) return;
    const today = this.getDefaultDate();
    const stages = { ...current.stages, [stageId]: done ? { done: true, date: today } : { done: false } };
    const updated = await this.updateOrder(id, { stages });
    const stageLbl = label || [...LAVORAZIONE_DEFS, ...EVASIONE_DEFS].find(s => s.id === stageId)?.label || stageId;
    this._log(done ? `✓ ${stageLbl}` : `☐ ${stageLbl}`, id, current.nome, { stage: stageId, done });
    return updated;
  },

  async setArchived(id, archived) {
    const current = this.getOrderById(id);
    const updated = await this.updateOrder(id, { archived });
    this._log(archived ? 'Archiviato' : 'Ripristinato', id, current?.nome || id);
    return updated;
  },

  async deleteOrder(id) {
    const nome = this.getOrderById(id)?.nome || '';
    const now  = new Date().toISOString();
    const { error } = await supabaseClient.from('orders').update({ deleted_at: now }).eq('id', id);
    if (error) throw error;
    this._orders = this._orders.map(o => o.id === id ? { ...o, deletedAt: now } : o);
    if (this._db[id]) this._db[id].deleted_at = now;
    this._log('Ordine nel cestino', id, nome);
  },

  async restoreOrder(id) {
    const { error } = await supabaseClient.from('orders').update({ deleted_at: null }).eq('id', id);
    if (error) throw error;
    this._orders = this._orders.map(o => o.id === id ? { ...o, deletedAt: null } : o);
    if (this._db[id]) this._db[id].deleted_at = null;
  },

  async permanentDeleteOrder(id) {
    // Se il database rifiuta (non admin) non dà errore: elimina 0 righe
    const { error, count } = await supabaseClient.from('orders').delete({ count: 'exact' }).eq('id', id);
    if (error) throw error;
    if (!count) throw new Error('Solo un admin può eliminare definitivamente');
    this._orders = this._orders.filter(o => o.id !== id);
    delete this._db[id];
  },

  // ── Registro attività ──────────────────────────
  async _log(action, orderId, orderName, details = {}) {
    try {
      const nick = window.TCAuth?.getNickname() || 'sistema';
      await supabaseClient.from('activity_log').insert({
        user_nickname: nick,
        action,
        order_id:   orderId   || null,
        order_name: orderName || null,
        details,
      });
    } catch(e) { /* non bloccare le operazioni se il log fallisce */ }
  },

  async getActivityLog({ filterUser = '', searchQuery = '', offset = 0, pageSize = 100 } = {}) {
    let query = supabaseClient
      .from('activity_log')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false });
    if (filterUser)   query = query.eq('user_nickname', filterUser);
    if (searchQuery)  query = query.or(`action.ilike.%${searchQuery}%,order_name.ilike.%${searchQuery}%`);
    query = query.range(offset, offset + pageSize - 1);
    const { data, error, count } = await query;
    if (error) throw error;
    return { entries: data || [], total: count || 0 };
  },

  async getLogUsers() {
    const { data, error } = await supabaseClient
      .from('activity_log')
      .select('user_nickname')
      .order('user_nickname');
    if (error) return [];
    const unique = [...new Set((data||[]).map(r => r.user_nickname))];
    return unique;
  },

  // ─────────────────────────────────────────────
  // PRIORITÀ
  // ─────────────────────────────────────────────

  getPriorities() { return [...this._priorities].sort((a, b) => a.sort_order - b.sort_order); },
  getPriority(id) { return this._priorities.find(p => p.id === id); },

  getPriorityRank(id) {
    const p = this.getPriority(id);
    return p ? p.sort_order : 999;
  },

  // Urgente e Normale le usa il codice per nome (ordini urgenti, priorità predefinita): non si eliminano
  PRIORITA_FISSE: ['urgente', 'normale'],
  isPriorityFixed(id) { return this.PRIORITA_FISSE.includes(id); },

  async addPriority(label, color) {
    const trimmed = (label || '').trim();
    if (!trimmed) return null;
    if (this._priorities.some(p => p.label.trim().toLowerCase() === trimmed.toLowerCase())) throw new Error(`La priorità "${trimmed}" esiste già`);
    const base = trimmed.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'priorita';
    const id = this._priorities.some(p => p.id === base) ? `${base}-${Math.random().toString(36).slice(2, 6)}` : base;
    const { data, error } = await supabaseClient.from('priorities')
      .insert({ id, label: trimmed, color, sort_order: this._priorities.length }).select().single();
    if (error) throw error;
    this._priorities = [...this._priorities.filter(p => p.id !== data.id), data];
    return data;
  },

  async updatePriority(id, patch) {
    const { error } = await supabaseClient.from('priorities').update(patch).eq('id', id);
    if (error) throw error;
    this._priorities = this._priorities.map(p => p.id === id ? { ...p, ...patch } : p);
  },

  // Gli ordini con questa priorità passano a Normale, poi la priorità si elimina
  async deletePriority(id) {
    if (this.isPriorityFixed(id)) throw new Error('Urgente e Normale non si possono eliminare');
    const { error: e1 } = await supabaseClient.from('orders').update({ priority_id: 'normale' }).eq('priority_id', id);
    if (e1) throw e1;
    this._orders = this._orders.map(o => {
      if (o.priorityId !== id) return o;
      if (this._db[o.id]) this._db[o.id].priority_id = 'normale';
      return { ...o, priorityId: 'normale' };
    });
    const { error } = await supabaseClient.from('priorities').delete().eq('id', id);
    if (error) throw error;
    this._priorities = this._priorities.filter(p => p.id !== id);
  },

  async reorderPriority(id, direction) {
    const sorted = this.getPriorities();
    const idx = sorted.findIndex(p => p.id === id);
    const target = direction === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || target < 0 || target >= sorted.length) return;
    [sorted[idx], sorted[target]] = [sorted[target], sorted[idx]];
    const esiti = await Promise.all(sorted.map((p, i) =>
      supabaseClient.from('priorities').update({ sort_order: i }).eq('id', p.id)));
    const errore = esiti.find(r => r.error)?.error;
    if (errore) throw errore;
    this._priorities = sorted.map((p, i) => ({ ...p, sort_order: i }));
  },

  // ─────────────────────────────────────────────
  // TAG
  // ─────────────────────────────────────────────

  // I tag dei negozi hanno sempre il colore del negozio (NEGOZI_COLORI), qualunque sia quello salvato
  getTags() { return this._tags.map(t => coloreNegozio(t.name) ? { ...t, color: coloreNegozio(t.name), fisso: true } : t); },
  getTagColor(name) { return coloreNegozio(name) || this._tags.find(t => t.name === name)?.color || '#64748b'; },

  async addTag(name, color) {
    const trimmed = (name || '').trim();
    if (!trimmed) return null;
    if (this._tags.some(t => t.name.toLowerCase() === trimmed.toLowerCase())) throw new Error(`Il tag "${trimmed}" esiste già`);
    const palette = ['#8b5cf6', '#06b6d4', '#10b981', '#f59e0b', '#ec4899', '#6366f1'];
    const finalColor = color || palette[this._tags.length % palette.length];
    const { data, error } = await supabaseClient.from('tags').insert({ name: trimmed, color: finalColor }).select().single();
    if (error) throw error;
    this._tags = [...this._tags.filter(t => t.name !== data.name), data];
    return data;
  },

  async updateTagColor(name, color) {
    const { error } = await supabaseClient.from('tags').update({ color }).eq('name', name);
    if (error) throw error;
    this._tags = this._tags.map(t => t.name === name ? { ...t, color } : t);
  },

  // Il tag si toglie anche da tutti gli ordini che lo usano
  async deleteTag(name) {
    const affected = this._orders.filter(o => (o.tags || []).includes(name));
    for (const o of affected) {
      await this.updateOrder(o.id, { tags: o.tags.filter(t => t !== name) });
    }
    const { error } = await supabaseClient.from('tags').delete().eq('name', name);
    if (error) throw error;
    this._tags = this._tags.filter(t => t.name !== name);
  },

  // ─────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────

  stageProgress(order) {
    const stages = order.stages || {};
    const lavDone  = LAVORAZIONE_DEFS.filter(s => stages[s.id]?.done).length;
    const lavTotal = LAVORAZIONE_DEFS.length;
    const evaDone  = EVASIONE_DEFS.filter(s => stages[s.id]?.done).length;
    const evaTotal = EVASIONE_DEFS.length;
    return {
      lavDone,
      lavTotal,
      evaDone,
      evaTotal,
      allLavDone:   Pulsanti.chiusa(order) && Pulsanti.obbligatoriOk(order),
      isSpeditoP:   !!stages.speditoParzialmente?.done,
      isSpedito:    !!stages.spedito?.done,
      // compat
      done: lavDone,
      total: lavTotal,
      allDone: lavDone === lavTotal,
    };
  },


  // Scadenza effettiva: deadline manuale, altrimenti data ordine + N giorni (Impostazioni)
  getEffectiveDeadline(order) {
    if (order.deadline) return { date: order.deadline, auto: false };
    if (!order.dataOrdine) return null;
    const d = new Date(order.dataOrdine + 'T00:00:00');
    d.setDate(d.getDate() + this.getAutoDeadlineDays());
    const iso = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    return { date: iso, auto: true };
  },

  // Ordini ancora da evadere: sono quelli che hanno senso nel Planner
  getOrdersToDeliver() {
    return this.getOrders().filter(o => !o.deletedAt && !o.archived && !Pulsanti.isEvaso(o));
  },

  isDeadlinePast(order) {
    if (!order.deadline) return false;
    const today = this.getDefaultDate();
    return order.deadline < today;
  },

  // ── Priorità default ─────────────────────────
  getDefaultPriorityId() {
    const normal = this._priorities.find(p =>
      p.id === 'normale' || p.label.toLowerCase() === 'normale' || p.label.toLowerCase() === 'normal'
    );
    return normal?.id || this._priorities[this._priorities.length - 1]?.id || null;
  },

  // ─────────────────────────────────────────────
  // CLIENTI
  // ─────────────────────────────────────────────

  CLIENT_FIELDS: ['tipo','ragione_sociale','nome','cognome','partita_iva','codice_fiscale','codice_sdi','pec',
                  'email','telefono','indirizzo','cap','citta','provincia','nazione','referente','note'],

  // "Tabella mancante" solo se il database dice proprio quello: un errore di rete o di sessione
  // non deve far comparire "esegui lo script…" né svuotare i dati già caricati
  _tabellaMancante(error) {
    return !!error && (['42P01', 'PGRST205', 'PGRST202'].includes(error.code) || /does not exist|Could not find the table/i.test(error.message || ''));
  },
  _erroreCaricamento(cosa, errors) {
    const e = errors.find(x => x && !this._tabellaMancante(x));
    if (!e) return false;
    console.error(`[TCFactory] ${cosa} non caricati:`, e.message);
    if (typeof showToast === 'function') showToast(`${cosa} non caricati (${/fetch|network|load failed/i.test(e.message || '') ? 'connessione assente' : e.message}): ricarica la pagina`, 'error');
    return true;
  },

  async loadClients() {
    const { data, error } = await supabaseClient.from('clients').select('*');
    if (this._erroreCaricamento('Clienti', [error])) return this._clients;
    this._clientsAvailable = !error;
    this._clients = error ? [] : (data || []);
    return this._clients;
  },

  isClientsAvailable() { return this._clientsAvailable; },

  getClients() {
    return [...this._clients].sort((a, b) => this.clientName(a).localeCompare(this.clientName(b), 'it'));
  },

  getClient(id) { return this._clients.find(c => c.id === id) || null; },

  clientName(c) {
    if (!c) return '';
    const persona = `${c.nome || ''} ${c.cognome || ''}`.trim();
    return (c.tipo === 'privato' ? persona : c.ragione_sociale) || c.ragione_sociale || persona || 'Senza nome';
  },

  getOrdersForClient(clientId) {
    return this.getOrders().filter(o => o.clientId === clientId && !o.deletedAt);
  },

  async saveClient(id, fields) {
    const payload = {};
    this.CLIENT_FIELDS.forEach(k => { if (fields[k] !== undefined) payload[k] = String(fields[k] ?? '').trim(); });
    payload.updated_at = new Date().toISOString();

    let res;
    if (id) {
      res = await supabaseClient.from('clients').update(payload).eq('id', id).select().single();
    } else {
      payload.created_by = window.TCAuth?.getNickname() || 'sistema';
      res = await supabaseClient.from('clients').insert(payload).select().single();
    }
    if (res.error) throw res.error;
    const row = res.data;
    this._clients = [...this._clients.filter(c => c.id !== row.id), row];
    this._log(id ? 'Cliente modificato' : 'Cliente creato', null, this.clientName(row), { clientId: row.id });
    this._notify();
    return row;
  },

  async deleteClient(id) {
    const name = this.clientName(this.getClient(id));
    const { error } = await supabaseClient.from('clients').delete().eq('id', id);
    if (error) throw error;
    this._clients = this._clients.filter(c => c.id !== id);
    // Il database scollega gli ordini (on delete set null): allinea la cache locale
    this._orders = this._orders.map(o => {
      if (o.clientId !== id) return o;
      if (this._db[o.id]) this._db[o.id].client_id = null;
      return { ...o, clientId: null };
    });
    this._log('Cliente eliminato', null, name, { clientId: id });
    this._notify();
  },

  async setOrderClient(orderId, clientId) {
    const updated = await this.updateOrder(orderId, { clientId: clientId || null });
    this._notify();
    return updated;
  },

  // ─────────────────────────────────────────────
  // PRODOTTI
  // ─────────────────────────────────────────────

  PRODUCT_TEXT_FIELDS: ['codice','descrizione','colori','taglie'],

  async loadProducts() {
    const [prod, cats, sup, pend] = await Promise.all([
      supabaseClient.from('products').select('*'),
      supabaseClient.from('product_categories').select('*'),
      supabaseClient.from('suppliers').select('*'),
      supabaseClient.from('products_pending').select('*'),
    ]);
    if (this._erroreCaricamento('Prodotti', [prod.error, cats.error, sup.error, pend.error])) return this._products;
    this._productsAvailable = !prod.error && !cats.error && !sup.error;
    this._products = this._productsAvailable ? (prod.data || []) : [];
    this._productCategories = this._productsAvailable ? (cats.data || []) : [];
    this._suppliers = this._productsAvailable ? (sup.data || []) : [];
    this._productsPending = this._productsAvailable && !pend.error ? (pend.data || []) : [];
    return this._products;
  },

  isProductsAvailable() { return this._productsAvailable; },

  getProducts() {
    const key = (p) => `${this.supplierName(p.fornitore_id)}\u0000${p.codice || ''}\u0000${p.descrizione || ''}`;
    return [...this._products].sort((a, b) => key(a).localeCompare(key(b), 'it', { numeric: true }));
  },

  getProduct(id) { return this._products.find(p => p.id === id) || null; },

  productLabel(p) { return [this.supplierName(p?.fornitore_id), p?.codice, p?.descrizione].filter(Boolean).join(' · ') || 'Senza nome'; },

  async saveProduct(id, fields) {
    const payload = {};
    // Prodotti sempre in MAIUSCOLO (anche quelli importati da link)
    this.PRODUCT_TEXT_FIELDS.forEach(k => { if (fields[k] !== undefined) payload[k] = String(fields[k] ?? '').trim().toLocaleUpperCase('it-IT'); });
    ['costo', 'prezzo'].forEach(k => { if (fields[k] !== undefined) payload[k] = fields[k]; });
    if (fields.categoria_id !== undefined) payload.categoria_id = fields.categoria_id || null;
    if (fields.fornitore_id !== undefined) payload.fornitore_id = fields.fornitore_id || null;
    if (fields.attivo !== undefined) payload.attivo = !!fields.attivo;
    payload.updated_at = new Date().toISOString();

    let res;
    if (id) {
      res = await supabaseClient.from('products').update(payload).eq('id', id).select().single();
    } else {
      payload.created_by = window.TCAuth?.getNickname() || 'sistema';
      res = await supabaseClient.from('products').insert(payload).select().single();
    }
    if (res.error) throw res.error;
    const row = res.data;
    this._products = [...this._products.filter(p => p.id !== row.id), row];
    this._log(id ? 'Prodotto modificato' : 'Prodotto creato', null, this.productLabel(row), { productId: row.id });
    this._notify();
    return row;
  },

  // Prodotti da inserire: quelli il cui codice è già in anagrafica non contano più
  getProductsPending() {
    const codici = new Set(this._products.map(p => (p.codice || '').trim().toLowerCase()).filter(Boolean));
    return this._productsPending
      .filter(x => !codici.has((x.codice || '').trim().toLowerCase()))
      .sort((a, b) => `${a.fornitore}\u0000${a.codice}`.localeCompare(`${b.fornitore}\u0000${b.codice}`, 'it', { numeric: true }));
  },

  getProductPending(id) { return this._productsPending.find(x => x.id === id) || null; },

  // Articoli letti da un ordine e non in anagrafica: uno per codice, con colori, taglie e ordini uniti
  async addProductsPending(items, orderId) {
    const key = (c) => (c || '').trim().toLowerCase();
    const known = new Set(this._products.map(p => key(p.codice)).filter(Boolean));
    const merge = (list, v) => [...new Set([...String(list || '').split(',').map(s => s.trim()), String(v || '').trim()].filter(Boolean))].join(', ');
    const byCode = new Map();
    for (const it of items) {
      const k = key(it.codice);
      if (!k || known.has(k)) continue;
      const cur = byCode.get(k) || { fornitore: '', codice: it.codice.trim(), descrizione: '', colori: '', taglie: '' };
      cur.fornitore = cur.fornitore || (it.fornitore || '').trim();
      cur.descrizione = cur.descrizione || (it.descrizione || '').trim();
      cur.colori = merge(cur.colori, it.colore);
      cur.taglie = merge(cur.taglie, it.taglia);
      byCode.set(k, cur);
    }
    for (const [k, it] of byCode) {
      const old = this._productsPending.find(x => key(x.codice) === k);
      const row = old
        ? { fornitore: old.fornitore || it.fornitore, descrizione: old.descrizione || it.descrizione,
            colori: merge(old.colori, it.colori), taglie: merge(old.taglie, it.taglie),
            ordini: [...new Set([...(old.ordini || []), orderId].filter(Boolean))] }
        : { ...it, ordini: orderId ? [orderId] : [], created_by: window.TCAuth?.getNickname() || 'Compila da file' };
      const res = old
        ? await supabaseClient.from('products_pending').update(row).eq('id', old.id).select().single()
        : await supabaseClient.from('products_pending').insert(row).select().single();
      if (res.error) throw res.error;
      this._productsPending = [...this._productsPending.filter(x => x.id !== res.data.id), res.data];
    }
    if (byCode.size) this._notify();
  },

  async deleteProductPending(id) {
    const { error } = await supabaseClient.from('products_pending').delete().eq('id', id);
    if (error) throw error;
    this._productsPending = this._productsPending.filter(x => x.id !== id);
    this._notify();
  },

  async deleteProduct(id) {
    const name = this.productLabel(this.getProduct(id));
    const { error } = await supabaseClient.from('products').delete().eq('id', id);
    if (error) throw error;
    this._products = this._products.filter(p => p.id !== id);
    this._log('Prodotto eliminato', null, name, { productId: id });
    this._notify();
  },

  // Import da file: righe già pronte ({ id? , campi }), salvate in blocco
  // (nuovi con insert, esistenti con update per id) e una sola voce nel registro
  async importProducts(nuovi, aggiornati) {
    const now = new Date().toISOString();
    const by = window.TCAuth?.getNickname() || 'sistema';
    if (nuovi.length) {
      const { error } = await supabaseClient.from('products').insert(nuovi.map(r => ({ ...r, created_by: by, updated_at: now })));
      if (error) throw error;
    }
    for (const r of aggiornati) {
      const { id, ...fields } = r;
      const { error } = await supabaseClient.from('products').update({ ...fields, updated_at: now }).eq('id', id);
      if (error) throw error;
    }
    await this.loadProducts();
    this._log('Prodotti importati da file', null, `${nuovi.length} nuovi, ${aggiornati.length} aggiornati`);
    this._notify();
  },

  // Fornitori dei prodotti (Prodotti → Fornitori)
  SUPPLIER_FIELDS: ['nome','referente','email','telefono','sito','note','categoria',
    'ragione_sociale','piva','codice_fiscale','indirizzo','cap','citta','provincia','nazione','pec','sdi','iban'],

  getSuppliers() { return [...this._suppliers].sort((a, b) => a.nome.localeCompare(b.nome, 'it')); },
  getSupplier(id) { return this._suppliers.find(s => s.id === id) || null; },
  supplierName(id) { return this._suppliers.find(s => s.id === id)?.nome || ''; },
  findSupplierByName(nome) {
    const n = String(nome || '').trim().toLowerCase();
    return n ? this._suppliers.find(s => s.nome.toLowerCase() === n) || null : null;
  },

  async saveSupplier(id, fields) {
    const payload = {};
    this.SUPPLIER_FIELDS.forEach(k => { if (fields[k] !== undefined) payload[k] = String(fields[k] ?? '').trim(); });
    if (payload.nome !== undefined) payload.nome = payload.nome.toLocaleUpperCase('it-IT');
    if (payload.nome === '') throw new Error('Nome vuoto');
    if (payload.nome && this._suppliers.some(s => s.id !== id && s.nome.toLowerCase() === payload.nome.toLowerCase())) throw new Error('Esiste già');
    payload.updated_at = new Date().toISOString();
    if (!id) payload.created_by = window.TCAuth?.getNickname() || 'sistema';
    const res = id
      ? await supabaseClient.from('suppliers').update(payload).eq('id', id).select().single()
      : await supabaseClient.from('suppliers').insert(payload).select().single();
    if (res.error) throw res.error;
    this._suppliers = [...this._suppliers.filter(s => s.id !== res.data.id), res.data];
    this._log(id ? 'Fornitore modificato' : 'Fornitore creato', null, res.data.nome, { supplierId: res.data.id });
    this._notify();
    return res.data;
  },

  async deleteSupplier(id) {
    const name = this.supplierName(id);
    const { error } = await supabaseClient.from('suppliers').delete().eq('id', id);
    if (error) throw error;
    this._suppliers = this._suppliers.filter(s => s.id !== id);
    // Il database toglie il fornitore ai prodotti (on delete set null): allinea la cache locale
    this._products = this._products.map(p => p.fornitore_id === id ? { ...p, fornitore_id: null } : p);
    this._log('Fornitore eliminato', null, name, { supplierId: id });
    this._notify();
  },

  // Categorie dei prodotti (si gestiscono dalla pagina Prodotti)
  getProductCategories() {
    return [...this._productCategories].sort((a, b) => a.nome.localeCompare(b.nome, 'it'));
  },
  productCategoryName(id) { return this._productCategories.find(c => c.id === id)?.nome || ''; },

  async saveProductCategory(id, nome) {
    nome = String(nome || '').trim().toLocaleUpperCase('it-IT');
    if (!nome) throw new Error('Nome vuoto');
    if (this._productCategories.some(c => c.id !== id && c.nome.toLowerCase() === nome.toLowerCase())) throw new Error('Esiste già');
    const res = id
      ? await supabaseClient.from('product_categories').update({ nome }).eq('id', id).select().single()
      : await supabaseClient.from('product_categories').insert({ nome }).select().single();
    if (res.error) throw res.error;
    this._productCategories = [...this._productCategories.filter(c => c.id !== res.data.id), res.data];
    this._notify();
    return res.data;
  },

  async deleteProductCategory(id) {
    const { error } = await supabaseClient.from('product_categories').delete().eq('id', id);
    if (error) throw error;
    this._productCategories = this._productCategories.filter(c => c.id !== id);
    // Il database toglie la categoria ai prodotti (on delete set null): allinea la cache locale
    this._products = this._products.map(p => p.categoria_id === id ? { ...p, categoria_id: null } : p);
    this._notify();
  },

  // ─────────────────────────────────────────────
  // IMPOSTAZIONI CONDIVISE
  // ─────────────────────────────────────────────

  DEFAULT_AUTO_DEADLINE_DAYS: 14,

  async loadSettings() {
    const { data, error } = await supabaseClient.from('app_settings').select('*');
    if (!error) this._settings = Object.fromEntries((data || []).map(r => [r.key, r.value]));
    return this._settings;
  },

  getAutoDeadlineDays() {
    const v = parseInt(this._settings.auto_deadline_days, 10);
    return Number.isFinite(v) && v >= 0 ? v : this.DEFAULT_AUTO_DEADLINE_DAYS;
  },

  async setSetting(key, value) {
    const { error } = await supabaseClient.from('app_settings')
      .upsert({ key, value, updated_at: new Date().toISOString() });
    if (error) throw error;
    this._settings[key] = value;
    this._notify();
  },

  // ─────────────────────────────────────────────
  // CALENDARIO AZIENDALE
  // ─────────────────────────────────────────────

  _calEvents: [],

  async loadCalendarEvents() {
    const { data, error } = await supabaseClient
      .from('calendar_events')
      .select('*')
      .order('date_from');
    if (!error) this._calEvents = data || [];
    return this._calEvents;
  },

  getCalendarEvents()      { return this._calEvents; },


  // Sposta un evento mantenendo la durata (usato dal trascinamento nel Planner)
  async moveCalendarEvent(id, dateFrom, dateTo) {
    const { error } = await supabaseClient.from('calendar_events').update({ date_from: dateFrom, date_to: dateTo }).eq('id', id);
    if (error) throw error;
    this._calEvents = this._calEvents.map(e => e.id === id ? { ...e, date_from: dateFrom, date_to: dateTo } : e);
  },

  // Ordine manuale degli elementi del Planner, condiviso tra tutti: { 'YYYY-MM-DD': ['o:ORD-1', 'e:<id>', …] }
  getPlannerOrder() {
    const v = this._settings.planner_order;
    return v && typeof v === 'object' ? v : {};
  },

  async savePlannerDay(dateStr, keys, removeFrom = null) {
    const order = { ...this.getPlannerOrder(), [dateStr]: keys };
    if (removeFrom && order[removeFrom]) order[removeFrom] = order[removeFrom].filter(k => !keys.includes(k));
    // Tiene solo gli ultimi 90 giorni e quelli futuri: l'impostazione non cresce all'infinito
    const limit = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    Object.keys(order).forEach(d => { if (d < limit || !order[d]?.length) delete order[d]; });
    this._settings.planner_order = order;
    await this.setSetting('planner_order', order);
  },

  async deleteCalendarEvent(id) {
    const { error } = await supabaseClient.from('calendar_events').delete().eq('id', id);
    if (error) throw error;
    this._calEvents = this._calEvents.filter(e => e.id !== id);
  },


  getEventsForDate(dateStr) {
    return this._calEvents.filter(e => e.date_from <= dateStr && e.date_to >= dateStr);
  },

  formatDate(dateStr, opts) {
    if (!dateStr) return '—';
    const d = new Date(dateStr + 'T00:00:00');
    return d.toLocaleDateString('it-IT', opts || { day: '2-digit', month: 'short', year: 'numeric' });
  },

  // Oggi in ora italiana (toISOString darebbe la data di Londra: fino all'1-2 di notte sarebbe ancora ieri)
  getDefaultDate() {
    return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
  },
};

window.TCFactory = TCFactory;
window.STAGE_DEFS = STAGE_DEFS;
