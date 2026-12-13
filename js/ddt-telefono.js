/* Telefono: fotografa il DDT e lo manda al gestionale (ddt.html?t=<token>, QR di Scorte → Carica DDT).
 * Le foto si rimpiccioliscono qui (lato lungo 2200 px, JPEG) e vanno alla funzione dtf-ddt col token:
 * Claude legge il DDT e nel gestionale si apre «DDT arrivato: controlla e conferma». */

const Tel = {
  token: new URLSearchParams(location.search).get('t') || '',
  pagine: [],     // { tipo, data, nome, url }
  stato: 'pronto',   // pronto | invio | fatto | errore | scaduto
  esito: null, errore: '',

  esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); },

  async chiama(body) {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/dtf-ddt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
      body: JSON.stringify({ token: this.token, ...body }),
    });
    let j = {};
    try { j = await res.json(); } catch { /* niente */ }
    if (!res.ok || !j.success) throw new Error(j.error || `Errore ${res.status}`);
    return j;
  },

  async avvia() {
    if (!this.token) { this.stato = 'scaduto'; this.errore = 'Apri questa pagina inquadrando il QR in Scorte → Carica DDT.'; return this.render(); }
    try { await this.chiama({ azione: 'verifica' }); }
    catch (e) { this.stato = 'scaduto'; this.errore = e.message; }
    this.render();
  },

  // Foto → JPEG rimpicciolito (base64); PDF così com'è
  leggi(file) {
    return new Promise((ok, ko) => {
      const r = new FileReader();
      r.onerror = ko;
      if (file.type === 'application/pdf') {
        r.onload = () => ok({ tipo: 'application/pdf', data: String(r.result).split(',')[1], nome: file.name, url: '' });
        return r.readAsDataURL(file);
      }
      r.onload = () => {
        const img = new Image();
        img.onerror = ko;
        img.onload = () => {
          const k = Math.min(1, 2200 / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          const url = c.toDataURL('image/jpeg', 0.85);
          ok({ tipo: 'image/jpeg', data: url.split(',')[1], nome: `pagina-${this.pagine.length + 1}.jpg`, url });
        };
        img.src = String(r.result);
      };
      r.readAsDataURL(file);
    });
  },

  async aggiungi(input) {
    const files = [...(input.files || [])];
    input.value = '';
    for (const f of files) {
      if (this.pagine.length >= 6) break;
      try { this.pagine.push(await this.leggi(f)); } catch { alertBox('Foto non leggibile, riprova'); }
    }
    this.render();
  },
  togli(i) { this.pagine.splice(i, 1); this.render(); },

  async invia() {
    if (!this.pagine.length || this.stato === 'invio') return;
    this.stato = 'invio'; this.render();
    try {
      const j = await this.chiama({ files: this.pagine.map(({ tipo, data, nome }) => ({ tipo, data, nome })) });
      this.esito = j.acquisto; this.stato = 'fatto'; this.pagine = [];
    } catch (e) { this.stato = 'errore'; this.errore = e.message; }
    this.render();
  },
  ancora() { this.stato = 'pronto'; this.esito = null; this.errore = ''; this.render(); },

  render() {
    const root = document.getElementById('tel-root');
    const logo = '<div class="tel-logo">CREATIVE<br>SYSTEM</div>';
    if (this.stato === 'scaduto') {
      root.innerHTML = `${logo}<section class="tel-card"><h1>QR non valido</h1><p>${this.esc(this.errore)}</p></section>`;
      return;
    }
    if (this.stato === 'invio') {
      root.innerHTML = `${logo}<section class="tel-card"><div class="tel-gira" aria-hidden="true"></div><h1>Sto leggendo il DDT…</h1><p>Ci vogliono pochi secondi. Non chiudere la pagina.</p></section>`;
      return;
    }
    if (this.stato === 'fatto') {
      const a = this.esito || {};
      root.innerHTML = `${logo}<section class="tel-card">
        <div class="tel-esito is-ok">DDT ricevuto${a.fornitore ? ` da ${this.esc(a.fornitore)}` : ''}${a.numero ? ` n. ${this.esc(a.numero)}` : ''}.<br>Controllalo e confermalo sul computer: si è aperto da solo.</div>
        <div class="tel-righe">${(a.righe || []).map(r => `<span>${r.quantita ?? '?'} × ${this.esc(r.descrizione || r.materiale || 'articolo')}</span>`).join('')}</div>
        <button type="button" class="tel-btn is-secondario" onclick="Tel.ancora()">Fotografa un altro DDT</button>
      </section>`;
      return;
    }
    root.innerHTML = `${logo}<section class="tel-card">
      <h1>Fotografa il DDT</h1>
      <p>Una foto per pagina, dritta e con tutto il foglio. Poi premi Invia: il gestionale legge cosa è arrivato.</p>
      ${this.stato === 'errore' ? `<div class="tel-esito is-ko">${this.esc(this.errore)}</div>` : ''}
      ${this.pagine.length ? `<div class="tel-pagine">${this.pagine.map((p, i) => `<div class="tel-pagina">${p.url ? `<img src="${p.url}" alt="">` : ''}<span>${p.url ? `Pagina ${i + 1}` : this.esc(p.nome)}</span><button type="button" onclick="Tel.togli(${i})" aria-label="Togli">×</button></div>`).join('')}</div>` : ''}
      <label class="tel-btn ${this.pagine.length ? 'is-secondario' : ''}">📷 ${this.pagine.length ? 'Aggiungi pagina' : 'Scatta la foto'}
        <input type="file" accept="image/*" capture="environment" hidden onchange="Tel.aggiungi(this)"></label>
      <label class="tel-btn is-secondario">Scegli dalla galleria o un PDF
        <input type="file" accept="image/*,application/pdf" multiple hidden onchange="Tel.aggiungi(this)"></label>
      ${this.pagine.length ? `<button type="button" class="tel-btn" onclick="Tel.invia()">Invia ${this.pagine.length === 1 ? 'il DDT' : `${this.pagine.length} pagine`}</button>` : ''}
    </section>`;
  },
};

function alertBox(msg) { Tel.stato = 'errore'; Tel.errore = msg; Tel.render(); }

Tel.avvia();
