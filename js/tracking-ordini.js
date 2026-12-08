// ─────────────────────────────────────────────
// Tracking automatico degli ordini (colonna EVASIONE della lista Ordini)
//
// Ogni giorno tracking-check scarica tutte le spedizioni del conto GLS (spedizioni_esterne).
// Qui si leggono quelle recenti (sql/tracking-ordini.sql) e si abbinano agli ordini non evasi e
// senza tracking: il destinatario deve contenere tutte le parole del nome dell'ordine o del suo
// cliente (o viceversa), con almeno una parola non generica (non basta "CROSSFIT"). Si abbina solo
// quando è sicuro: una spedizione per l'ordine e un ordine per la spedizione, spedita non prima
// della data dell'ordine. Allora si salva il numero ed l'ordine diventa evaso (se non lo era).
// ─────────────────────────────────────────────

const TrackingOrdini = {
  // Parole che da sole non bastano a riconoscere un ordine
  GENERICHE: new Set(['CROSSFIT', 'CROSS', 'FIT', 'BOX', 'GYM', 'PALESTRA', 'CLUB', 'ASD', 'SSD', 'SRL', 'SRLS', 'SNC', 'SAS', 'SPA',
    'CO', 'DI', 'DA', 'DEL', 'DELLA', 'E', 'IL', 'LA', 'LO', 'LE', 'THE', 'AND', 'TEAM', 'SPORT', 'ACADEMY', 'STUDIO', 'NEGOZIO']),
  _inCorso: null,
  _ultimo: 0,
  OGNI_MS: 10 * 60 * 1000,

  parole(s) {
    return String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/\bC\s*[\/-]\s*O\b.*$/, '')              // "Mario Rossi c/o Ditta": conta solo il destinatario
      .split(/[^A-Z0-9]+/).filter(w => w.length >= 2);
  },
  // Tutte le parole di a sono in b, e almeno una non è generica
  _dentro(a, b) {
    if (!a.length) return false;
    const set = new Set(b);
    return a.every(w => set.has(w)) && a.some(w => !this.GENERICHE.has(w) && w.length >= 3);
  },
  corrisponde(nomi, destinatario) {
    const d = this.parole(destinatario);
    return nomi.some(n => { const p = this.parole(n); return this._dentro(p, d) || this._dentro(d, p); });
  },

  numeroDi(o) { return o?.stages?.tracking?.numero || ''; },

  // Pagina di tracciamento: GLS (sede + numero, es. LU660890522), altrimenti una ricerca del numero
  url(numero) {
    const n = String(numero || '').trim().toUpperCase();
    return /^[A-Z]{2}\d{6,}$/.test(n)
      ? `https://www.gls-italy.com/?option=com_gls&view=track_e_trace&mode=search&diretto=yes&numsped=${encodeURIComponent(n.slice(2))}&locpartenza=${encodeURIComponent(n.slice(0, 2))}`
      : `https://www.google.com/search?q=${encodeURIComponent('tracking ' + n)}`;
  },

  // Stato delle spedizioni (sql/tracking-ordini.sql → tc_spedizioni_stato), letto ogni 10 minuti:
  // partita (giallo), problema o ritardo (rosso), consegnata (verde)
  stati: new Map(),
  _statiAt: 0,
  _statiInCorso: null,
  colore(numero) {
    const s = this.stati.get(numero)?.stato;
    return s === 'consegnata' ? 'consegnata' : (s === 'problema' || s === 'ritardo') ? 'problema' : 'partita';
  },
  testoStato(numero) {
    const s = this.stati.get(numero);
    if (!s) return 'Partita';
    if (s.stato === 'consegnata') return 'Consegnata';
    if (s.stato === 'problema' || s.stato === 'ritardo') return s.problema || 'Problema';
    return s.ultimo_evento ? `Partita · ${s.ultimo_evento}` : 'Partita';
  },
  caricaStati() {
    if (this._statiInCorso || Date.now() - this._statiAt < this.OGNI_MS) return;
    const numeri = [...new Set(TCFactory.getOrders().map(o => this.numeroDi(o)).filter(Boolean))];
    if (!numeri.length) return;
    this._statiAt = Date.now();
    this._statiInCorso = (async () => {
      try {
        const { data, error } = await supabaseClient.rpc('tc_spedizioni_stato', { p_numeri: numeri });
        if (error) throw error;
        this.stati = new Map((data || []).map(r => [r.numero, r]));
        if (AppState.view === 'archived' || AppState.searchQuery.trim()) renderApp();
      } catch (e) { console.warn('Stato spedizioni:', e?.message || e); }
      finally { this._statiInCorso = null; }
    })();
  },

  // Giorno in cui l'ordine è stato segnato evaso (pulsanti "evade"), '' se non lo è
  dataEvaso(o) {
    if (!Pulsanti.isEvaso(o)) return '';
    const date = Pulsanti._ruolo(o, 'evade').map(p => String(o.stages?.[Pulsanti.stageId(p)]?.date || '')).filter(d => /^\d{4}-\d{2}-\d{2}/.test(d));
    return date.sort().pop()?.slice(0, 10) || '';
  },
  _piuGiorni(iso, n) { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); },

  // Abbinamenti sicuri: [{ ordine, spedizione }]. Funzione pura (si prova anche fuori dalla pagina).
  // Si guarda il destinatario e anche il riferimento della spedizione (es. "BITONTO-THROWDOWN" con
  // destinatario "DISTRETTO 70032"). Anche gli ordini già evasi o archiviati a mano senza tracking
  // (2026-12-08): solo se la spedizione è partita tra 7 giorni prima e 1 giorno dopo l'evasione.
  // Mai quelli a cui qualcuno ha tolto il tracking.
  abbina(ordini, spedizioni, nomeCliente = () => '') {
    const usati = new Set(ordini.map(o => this.numeroDi(o)).filter(Boolean));
    const libere = spedizioni.filter(s => s.numero && !usati.has(s.numero));
    const candidati = ordini
      .filter(o => !o.deletedAt && !this.numeroDi(o) && !o.stages?.tracking?.manuale)
      .map(o => {
        const nomi = [o.nome, nomeCliente(o)].filter(Boolean);
        const dal = o.dataOrdine || '0000-00-00';
        const evaso = this.dataEvaso(o);
        if (!evaso && (o.archived || Pulsanti.isEvaso(o))) return { ordine: o, trovate: [] };
        const finestra = evaso ? [this._piuGiorni(evaso, -7), this._piuGiorni(evaso, 1)] : null;
        const trovate = libere.filter(s => {
          const g = String(s.spedita_at || '').slice(0, 10);
          if (g < dal || (finestra && (g < finestra[0] || g > finestra[1]))) return false;
          return this.corrisponde(nomi, s.destinatario) || this.corrisponde(nomi, s.riferimento);
        });
        return { ordine: o, trovate };
      })
      .filter(c => c.trovate.length === 1);
    // Una spedizione che va bene per più ordini non si assegna a nessuno
    const quanti = new Map();
    candidati.forEach(c => quanti.set(c.trovate[0].numero, (quanti.get(c.trovate[0].numero) || 0) + 1));
    return candidati.filter(c => quanti.get(c.trovate[0].numero) === 1).map(c => ({ ordine: c.ordine, spedizione: c.trovate[0] }));
  },

  // Dalla pagina Ordini: al massimo ogni 10 minuti, uno alla volta
  async controlla(forza = false) {
    if (this._inCorso || (!forza && Date.now() - this._ultimo < this.OGNI_MS)) return;
    this._ultimo = Date.now();
    this._inCorso = (async () => {
      try {
        const { data, error } = await supabaseClient.rpc('tc_spedizioni_recenti', { p_giorni: 30 });
        if (error) throw error;
        const nomeCliente = (o) => TCFactory.clientName(TCFactory.getClient(o.clientId)) || '';
        const trovati = this.abbina(TCFactory.getOrders(), data || [], nomeCliente);
        for (const { ordine, spedizione } of trovati) {
          await setTrackingOrdine(ordine.id, spedizione.numero, { auto: true, spedita: String(spedizione.spedita_at || '').slice(0, 10), destinatario: spedizione.destinatario });
        }
        if (trovati.length) {
          showToast(trovati.length === 1 ? `Tracking trovato: ${trovati[0].ordine.nome}` : `Tracking trovato per ${trovati.length} ordini`);
          renderApp();
        }
      } catch (e) { console.warn('Tracking automatico:', e?.message || e); }
      finally { this._inCorso = null; }
    })();
    return this._inCorso;
  },
};
