/**
 * T&C Factory — Anteprime nella scheda dell'ordine (clic su una riga degli Ordini).
 *
 * Bozze dal NAS (tabella ordini_bozze: pagine già in immagini), bozze caricate a mano e foglio del modulo
 * d'ordine: si vedono subito, senza aprire i file. Dei PDF si disegna la prima pagina.
 * La scheda si ridisegna a ogni clic su una fase: le anteprime già pronte restano in memoria.
 */

const OdAnteprime = {
  _pronte: new Map(),   // chiave → { chiesta, src: Promise<{ src, pagine }> }
  DURATA_MS: 50 * 60 * 1000,   // i link firmati valgono un'ora
  MAX: 60,
  _attesa: [],

  // Riquadro cliccabile con l'anteprima; `azione` è il codice dell'onclick, già pronto per l'attributo
  html(chiave, nome, azione, carica) {
    const n = this._attesa.push({ chiave, carica }) - 1;
    return `<button type="button" class="od-ante" onclick="${azione}" title="${escapeHtml(nome)}">
      <span class="od-ante-img" data-ante="${n}"><span class="od-muted">Carico…</span></span>
      <span class="od-ante-nome">${escapeHtml(nome)}</span></button>`;
  },

  diFile(f, azione) {
    return this.html(`file:${f.path || f.url}`, f.name || 'File', azione, () => this._file(f));
  },
  diNas(orderId, b, azione) {
    const nome = String(b.nome || '').split('/').pop().replace(/\.pdf$/i, '');
    return this.html(`nas:${b.percorso}:${b.mtime || ''}`, nome, azione, () => this._nas(orderId, b));
  },

  // Dopo aver messo l'HTML nella pagina: riempie i riquadri
  riempi(radice) {
    const lista = this._attesa;
    this._attesa = [];
    radice.querySelectorAll('[data-ante]').forEach(async (el) => {
      const voce = lista[+el.dataset.ante];
      if (!voce) return;
      try {
        const { src, pagine } = await this._prendi(voce);
        if (!el.isConnected) return;
        const img = new Image();
        img.alt = '';
        img.onload = () => el.replaceChildren(img, ...(pagine > 1 ? [Object.assign(document.createElement('span'), { className: 'od-ante-pag', textContent: `${pagine} pagine` })] : []));
        img.onerror = () => this._senza(el);
        img.src = src;
      } catch (e) { console.warn('[anteprima]', e?.message || e); this._senza(el); }
    });
  },
  _senza(el) { el.innerHTML = '<span class="od-muted">Anteprima non disponibile: clic per aprire</span>'; },

  _prendi({ chiave, carica }) {
    const c = this._pronte.get(chiave);
    if (c && Date.now() - c.chiesta < this.DURATA_MS) return c.src;
    const src = carica();
    this._pronte.set(chiave, { chiesta: Date.now(), src });
    src.catch(() => this._pronte.delete(chiave));
    if (this._pronte.size > this.MAX) this._pronte.delete(this._pronte.keys().next().value);
    return src;
  },

  async _file(f) {
    const url = await TCFactory.getFileUrl(f);
    if (ofFileKind({ name: f.name || '', type: f.type || '' }) !== 'pdf') return { src: url, pagine: 1 };
    return this._pdf(url);
  },

  async _nas(orderId, b) {
    const { data, error } = await supabaseClient.from('ordini_bozze').select('pagine').eq('order_id', orderId).eq('percorso', b.percorso).maybeSingle();
    if (error) throw error;
    const pagine = data?.pagine || [];
    const firma = await supabaseClient.storage.from('bozze').createSignedUrl(pagine[0] || b.percorso, 3600);
    if (firma.error) throw firma.error;
    return pagine.length ? { src: firma.data.signedUrl, pagine: pagine.length } : this._pdf(firma.data.signedUrl);
  },

  async _pdf(url) {
    const lib = await DtfMisure._loadPdfJs();
    const lavoro = lib.getDocument({ url });
    try {
      const doc = await lavoro.promise;
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 1700 / Math.max(base.width, base.height) });
      const c = document.createElement('canvas');
      c.width = Math.round(viewport.width); c.height = Math.round(viewport.height);
      await page.render({ canvasContext: c.getContext('2d'), viewport }).promise;
      return { src: c.toDataURL('image/jpeg', 0.85), pagine: doc.numPages };
    } finally { lavoro.destroy(); }
  },
};
