// ─────────────────────────────────────────────
// Bozze nella lista Ordini (colonna ORDINE, icona della maglietta)
//
// Le bozze sono i PDF «<nome ordine> [- lavorazione] bozza.pdf» che il Mac mini trova sul NAS e carica
// nel bucket "bozze" (tabella ordini_bozze, sql/bozze-pdf-task.sql). Qui si legge solo quali ordini ne
// hanno (ogni 5 minuti, come il giro del Mac mini); il clic apre il PDF, con più bozze la scheda dell'ordine.
// ─────────────────────────────────────────────

const BozzeOrdini = {
  _perOrdine: new Map(),   // order_id → [{ nome, percorso }]
  _ultimo: 0,
  _inCorso: null,
  OGNI_MS: 5 * 60 * 1000,

  di(orderId) { return this._perOrdine.get(orderId) || []; },

  async carica(forza = false) {
    if (this._inCorso || (!forza && Date.now() - this._ultimo < this.OGNI_MS)) return;
    this._ultimo = Date.now();
    this._inCorso = (async () => {
      try {
        const { data, error } = await supabaseClient.from('ordini_bozze').select('order_id, nome, percorso, mtime').order('mtime', { ascending: false });
        if (error) throw error;
        const prima = JSON.stringify([...this._perOrdine]);
        const m = new Map();
        for (const r of data || []) { if (!m.has(r.order_id)) m.set(r.order_id, []); m.get(r.order_id).push({ nome: r.nome, percorso: r.percorso }); }
        this._perOrdine = m;
        if (JSON.stringify([...m]) !== prima && typeof renderOrderList === 'function') renderOrderList();
      } catch (e) { console.warn('Bozze:', e?.message || e); }
      finally { this._inCorso = null; }
    })();
    return this._inCorso;
  },
};

// Una bozza: si apre il PDF. Più bozze (es. una per lavorazione): la scheda dell'ordine, che le mostra
// tutte con le anteprime delle pagine.
async function apriBozzeOrdine(orderId) {
  const bozze = BozzeOrdini.di(orderId);
  if (!bozze.length) return;
  if (bozze.length > 1 && typeof SchedaOrdine !== 'undefined') { SchedaOrdine.apri(orderId); return; }
  // La finestra si apre subito (dentro il clic), poi le si dà il link firmato: così il browser non la blocca
  const w = window.open('', '_blank');
  try {
    const { data, error } = await supabaseClient.storage.from('bozze').createSignedUrl(bozze[0].percorso, 3600);
    if (error) throw error;
    if (w) w.location.href = data.signedUrl; else window.open(data.signedUrl, '_blank', 'noopener');
  } catch (e) {
    w?.close();
    showToast('Bozza non disponibile — riprova', 'error');
    console.error(e);
  }
}
