// ─────────────────────────────────────────────
// Tracking automatico degli ordini (colonna EVASIONE della lista Ordini)
//
// Ogni giorno tracking-check scarica tutte le spedizioni del conto GLS (spedizioni_esterne).
// Qui si leggono quelle recenti (sql/tracking-ordini.sql) e si abbinano agli ordini non evasi e
// senza tracking: il destinatario deve contenere tutte le parole del nome dell'ordine o del suo
// cliente (o viceversa), con almeno una parola non generica (non basta "CROSSFIT"). Si abbina solo
// quando è sicuro: una spedizione per l'ordine e un ordine per la spedizione, spedita non prima
// della data dell'ordine. Allora si salva il numero ed l'ordine diventa evaso.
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

  // Abbinamenti sicuri: [{ ordine, spedizione }]. Funzione pura (si prova anche fuori dalla pagina).
  abbina(ordini, spedizioni, nomeCliente = () => '') {
    const usati = new Set(ordini.map(o => this.numeroDi(o)).filter(Boolean));
    const libere = spedizioni.filter(s => s.numero && !usati.has(s.numero));
    const candidati = ordini
      .filter(o => !o.deletedAt && !o.archived && !this.numeroDi(o) && !Pulsanti.isEvaso(o))
      .map(o => {
        const nomi = [o.nome, nomeCliente(o)].filter(Boolean);
        const dal = o.dataOrdine || '0000-00-00';
        const trovate = libere.filter(s => String(s.spedita_at || '').slice(0, 10) >= dal && this.corrisponde(nomi, s.destinatario));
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
