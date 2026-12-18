// ─────────────────────────────────────────────
// Bozze nella lista Ordini (colonna ORDINE, icona della maglietta)
//
// Le bozze sono i PDF «<nome ordine> [- lavorazione] bozza.pdf» che il Mac mini trova sul NAS e carica
// nel bucket "bozze" (tabella ordini_bozze, sql/bozze-pdf-task.sql). Qui si legge solo quali ordini ne
// hanno (ogni 10 minuti, come il giro del Mac mini); il clic apre la scheda dell'ordine con la bozza in grande.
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

// Clic sulla maglietta: la scheda dell'ordine con la bozza in grande, le fasi in colonna accanto e il
// modulo d'ordine sotto (js/scheda-ordine.js). Senza la scheda caricata, il PDF della prima bozza.
async function apriBozzeOrdine(orderId) {
  const bozze = BozzeOrdini.di(orderId);
  if (!bozze.length) return;
  if (typeof SchedaOrdine !== 'undefined') { SchedaOrdine.apri(orderId); return; }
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
