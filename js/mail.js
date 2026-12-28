/**
 * T&C Factory — Mail
 * Le mail di tutte le caselle dei negozi (lette da mail-sync ogni 5 minuti), divise in conversazioni.
 * Dal 2026-12-19 una riga per conversazione, a tutta larghezza: data, nome, email e telefono, ordine (link Shopify),
 * Leggi (la conversazione con la risposta si apre in una finestra), contesto corto e Risolto
 * (telefono, ordine e contesto li calcola tc_mail_lista, sql/mail-righe-archiviati.sql).
 *
 *  • Schede: Tutte, Da rispondere, Da risolvere (messe a mano), In attesa (del cliente), Archiviati (risolte), Inviate, Bozze (mail_bozze: salvate a mano, mai la risposta suggerita), Archivio, Cestino. Spostare una conversazione la sposta anche sulla casella
 *    Aruba (edge function mail-azioni); in automatico lo spam va nel Cestino e le mail automatiche in Archivio.
 *  • Da rispondere / In attesa / Risolte: ogni conversazione è letta e giudicata dalla edge function mail-giudizio
 *    (sql/mail-da-rispondere.sql); si corregge dalla conversazione e vale fino al messaggio dopo.
 *  • Da risolvere: ci finisce solo ciò che una persona manda col tasto, e ci resta finché una persona non la toglie.
 *  • Allegati: si scaricano al momento dalla casella (mail-azioni, azione 'allegato').
 *  • Firme: una per persona e per casella (mail_firme); senza firma salvata vale quella automatica.
 *  • Modelli: mail di richiesta pronte (mail_modelli), riempite con i dati dell'ordine.
 *
 * Dati: funzioni tc_mail_* (sql/mail-sezione.sql, sql/mail-archivio-firme-modelli.sql).
 * Invio: edge function mail-send (mail_id per le risposte, nuova per le mail nuove), con eventuali allegati.
 * Lo stato "letta" è condiviso dal team: aprire una conversazione la segna letta per tutti.
 */

const MAIL_POLL_MS = 60000;
const MAIL_PAGINA = 50;
// Schede ridotte a quattro (2026-12-19). Tutte = le conversazioni ancora aperte (da rispondere, da risolvere, in attesa);
// Archivio = le risolte (tasto Risolto o azione fatta) e le mail automatiche archiviate. Lo spam va sempre nel cestino da solo.
const MAIL_VISTE = [
  ['attive', 'Tutte'],
  ['bozze', 'Bozze'],
  ['inviate', 'Inviate'],
  ['archiviati', 'Archivio'],
];

const MailBox = {
  caselle: [],
  fili: [],
  casella: null,          // null = tutte
  gruppo: null,           // pagina Negozi: le caselle del negozio (null = sezione Mail, tutte le caselle)
  vista: 'attive',
  cerca: '',
  tag: null,              // filtro per tag
  altre: false,           // ci sono altre conversazioni da caricare
  aperto: null,           // { casella_id, filo }
  conversazione: null,    // { messaggi, tasks }
  bozza: '',
  bozzaDi: null,          // chiave della conversazione a cui appartiene la bozza
  bozzaId: null,          // bozza salvata (mail_bozze) della risposta aperta
  ordini: [],             // ordini del cliente della conversazione aperta (per i modelli)
  ordine: null,           // ordine scelto per riempire i modelli
  ordiniCitati: [],       // ordini il cui numero compare nell'oggetto o nel testo della conversazione (tasto DDT)
  invio: false,
  caricamento: false,
  errore: null,
  badge: 0,
  _timer: null,
  _cercaTimer: null,
  _gen: 0,                // scarta le risposte arrivate dopo un cambio di filtro

  async _rpc(fn, args = {}) {
    const { data, error } = await supabaseClient.rpc(fn, args);
    if (error) {
      if (error.code === 'PGRST202' || /Could not find the function/i.test(error.message)) {
        throw Object.assign(new Error('Sezione Mail da aggiornare: esegui gli script sql/mail-*.sql'), { notInstalled: true });
      }
      throw new Error('Errore di connessione');
    }
    if (data && data.success === false) throw new Error(data.error || 'Operazione non riuscita');
    return data;
  },

  chiave(f) { return f ? `${f.casella_id}|${f.filo}` : ''; },

  async loadCaselle() {
    const r = await this._rpc('tc_mail_caselle');
    this.caselle = r.caselle || [];
  },

  async loadLista({ altre = false } = {}) {
    const gen = ++this._gen;
    if (!altre) this.pronta = false;   // finché l'elenco non arriva davvero la pagina non dice «Hai risposto a tutto»
    if (this.vista === 'bozze' && !this.cerca) {   // le bozze salvate non sono conversazioni: si leggono da mail_bozze
      await MailBozze.load();
      if (gen !== this._gen) return false;
      this.fili = []; this.altre = false; this.pronta = true; this.errore = null;
      return true;
    }
    const prima = altre && this.fili.length ? this.fili[this.fili.length - 1].ultima_at : null;
    const r = await this._conTempo(() => this._rpc('tc_mail_lista', {
      p_casella: this.casella || this.gruppo?.join(',') || null, p_vista: this.cerca ? 'tutto' : this.vista, p_cerca: this.cerca || null,   // con la ricerca: tutte le schede (Tutte, Inviate, Archivio…)
      p_prima: prima, p_limite: MAIL_PAGINA, p_tag: this.tag,
    })).catch(e => { if (gen === this._gen) throw e; return null; });   // di un filtro già cambiato non importa l'errore
    if (gen !== this._gen) return false;
    const nuovi = r.fili || [];
    this.fili = altre ? [...this.fili, ...nuovi] : nuovi;
    this.altre = nuovi.length === MAIL_PAGINA;
    this.pronta = true;
    this.errore = null;
    return true;
  },

  // Richiesta rimasta appesa (rete caduta, Mac appena riacceso): dopo 8 secondi si rifà, fino a 3 volte
  async _conTempo(chiedi, tentativi = 3) {
    for (let i = 1; ; i++) {
      let timer;
      try {
        return await Promise.race([chiedi(), new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('Le mail non arrivano: controlla la connessione'), { scaduta: true })), 8000); })]);
      } catch (e) {
        if (i >= tentativi || e.notInstalled) throw e;
      } finally { clearTimeout(timer); }
    }
  },

  // L'elenco si mostra appena arriva: firme, modelli, tag, bozze e numeri si aggiungono dopo e, se uno si blocca, non lo fermano
  async load() {
    this.caricamento = true;
    for (const [chiedi, mostra] of [
      [() => this.loadCaselle(), () => { renderMailBoxes(); renderMailList(); }], [() => MailTag.load(), () => { renderMailBoxes(); renderMailList(); }],
      [() => MailFirme.load(), null], [() => MailModelli.load(), null], [() => MailBozze.load(), null],
    ]) Promise.resolve().then(chiedi).then(mostra).catch(e => console.error('Mail', e));
    try { await this.loadLista(); } catch (e) { this.errore = e; }
    this.caricamento = false;
  },

  // Il numero nella navbar ora è quello di Comunicazione: mail e messaggi social dei negozi
  async loadBadge() {
    await comLoadBadge();
  },

  start() {
    MailFirme.load();   // le firme servono anche alle risposte del Centro di controllo
    if (!Nav.isAllowed('comunicazione')) return;
    this.loadBadge();
    clearInterval(this._timer);
    this._timer = setInterval(() => this.poll(), MAIL_POLL_MS);
  },

  stop() {
    clearInterval(this._timer);
    Object.assign(this, { caselle: [], fili: [], aperto: null, conversazione: null, bozza: '', bozzaDi: null, ordini: [], ordine: null, ordiniCitati: [], badge: 0, errore: null });
    Object.assign(MailFirme, { firme: {}, caricate: false });
  },

  // Ogni minuto: il numero nella navbar sempre, l'elenco solo con la pagina aperta (senza toccare la risposta in scrittura)
  async poll() {
    if (document.hidden) return;
    await this.loadBadge();
    if (!mailVisibile() || this.caricamento || this.invio) return;
    try {
      const prima = JSON.stringify(this.fili), errore = this.errore;
      await this.loadCaselle();
      if (await this.loadLista() && (errore || !this.fili.length || JSON.stringify(this.fili) !== prima)) renderMailList();
      renderMailBoxes();
    } catch { /* riprova al giro dopo */ }
  },

  // Dopo uno spostamento: mail-azioni lo porta subito su Aruba (se non riesce, ci riprova il cron)
  spostaSuAruba(casellaId) {
    supabaseClient.functions.invoke('mail-azioni', { body: { azione: 'sposta', casella: casellaId } }).catch(() => {});
  },
};

window.MailBox = MailBox;

const mailCasella = (id) => MailBox.caselle.find(c => c.id === id) || MailFirme.caselle.find(c => c.id === id);
const mailBrand = (id) => mailCasella(id)?.brand || id;
const mailColore = (id) => regoleBrand(mailBrand(id))?.color || '#94a3b8';
const mailNomeCasella = (id) => taskMacro(mailBrand(id))?.label || mailCasella(id)?.nome || id;
// Nei filtri e nel "Da": l'indirizzo quando il brand ha più caselle, altrimenti il nome del brand
const mailEtichetta = (id) => MailBox.caselle.filter(c => c.brand === mailBrand(id)).length > 1 ? (mailCasella(id)?.indirizzo || id) : mailNomeCasella(id);

// Data breve nell'elenco: ora se oggi, "ieri", altrimenti giorno e mese
function mailFmtData(iso) {
  const g = ctrlGiornoDi(iso), oggi = ctrlOggi();
  if (g === oggi) return ctrlFmtOra(iso);
  if (g === ctrlAddDays(oggi, -1)) return 'Ieri';
  return new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', ...(g.slice(0, 4) !== oggi.slice(0, 4) ? { year: 'numeric' } : {}) });
}

const mailFmtSize = (b) => !b ? '' : b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1).replace('.', ',')} MB`;

// ─────────────────────────────────────────────
// FIRME
// Personale: una per persona e per casella, per le mail scritte a mano. Senza firma salvata vale quella
// automatica (nome, negozio, sito). Nelle bozze del cervello prende il posto della riga col nome del negozio.
// Del negozio: neutra, per le mail che partono da sole; la mette il server (_shared/mail.ts), la modifica l'admin.
// Tutte e due possono avere un'immagine (logo o firma già fatta): la mail parte in HTML con l'immagine incorporata.
// ─────────────────────────────────────────────

const MAIL_FIRMA_MISURE = [[120, 'Piccola'], [160, 'Media'], [220, 'Grande'], [320, 'Molto grande']];

const MailFirme = {
  firme: {},          // casella_id → { testo, immagine, larghezza } della persona
  negozio: {},        // casella_id → { testo, immagine, larghezza } del negozio
  caselle: [],        // per le firme automatiche anche fuori dalla pagina Mail
  anteprime: {},      // percorso → URL firmato per vedere l'immagine
  caricate: false,

  async load() {
    if (!TCAuth.isLoggedIn()) return;
    const [f, n, c] = await Promise.all([
      supabaseClient.from('mail_firme').select('casella_id, testo, immagine, larghezza'),
      supabaseClient.from('mail_firme_negozio').select('casella_id, testo, immagine, larghezza'),
      this.caselle.length ? null : supabaseClient.rpc('tc_mail_caselle'),
    ]);
    if (!f.error) this.firme = Object.fromEntries((f.data || []).map(r => [r.casella_id, r]));
    if (!n.error) this.negozio = Object.fromEntries((n.data || []).map(r => [r.casella_id, r]));
    if (c?.data?.caselle) this.caselle = c.data.caselle;
    this.caricate = true;
  },

  casella(id) { return this.caselle.find(x => x.id === id) || MailBox.caselle.find(x => x.id === id); },
  sito(id) { const c = this.casella(id); return c?.indirizzo ? `www.${c.indirizzo.split('@')[1]}` : ''; },

  automatica(casellaId) {
    const nick = TCAuth.getNickname();
    // Account condivisi (tcfactory, claude): nessun nome di persona, ai clienti va solo il negozio
    const nome = /factory|^claude$/i.test(nick) ? '' : nick.charAt(0).toUpperCase() + nick.slice(1);
    return [nome, this.casella(casellaId)?.nome || taskMacro(casellaId)?.label || '', this.sito(casellaId)].filter(Boolean).join('\n');
  },
  // Firma neutra predefinita: come quella del server (_shared/mail.ts)
  automaticaNegozio(casellaId) {
    return [this.casella(casellaId)?.nome || taskMacro(casellaId)?.label || '', this.sito(casellaId)].filter(Boolean).join('\n');
  },

  di(casellaId) { const f = this.firme[casellaId]; return (f ? f.testo || '' : this.automatica(casellaId)).trim(); },
  // Senza un'immagine sua, la persona ha il logo del negozio (come fa il server in _shared/mail.ts)
  immagine(casellaId) { return this.firme[casellaId]?.immagine || this.negozio[casellaId]?.immagine || null; },
  larghezza(casellaId) { const f = this.firme[casellaId]; return (f?.immagine ? f.larghezza : this.negozio[casellaId]?.larghezza) || 160; },

  // Testo con la firma in fondo: sostituisce il nome del negozio messo dal cervello, non la ripete se c'è già
  applica(testo, casellaId) {
    const firma = casellaId ? this.di(casellaId) : '';
    let t = (testo || '').replace(/\s+$/, '');
    if (!firma) return t;
    if (t.endsWith(firma)) return t;
    if (!t) return `\n\n${firma}`;
    const negozi = [this.casella(casellaId)?.nome, taskMacro(casellaId)?.label].filter(Boolean).map(s => s.toLowerCase());
    const righe = t.split('\n');
    if (negozi.includes(righe[righe.length - 1].trim().toLowerCase())) {
      righe[righe.length - 1] = firma;
      return righe.join('\n');
    }
    return t + (/[,:]$/.test(t) ? '\n' : '\n\n') + firma;
  },

  async anteprima(percorso) {
    if (!percorso) return null;
    if (this.anteprime[percorso]) return this.anteprime[percorso];
    const { data } = await supabaseClient.storage.from('mail-firme').createSignedUrl(percorso, 3600);
    return (this.anteprime[percorso] = data?.signedUrl || null);
  },
};
window.MailFirme = MailFirme;

// Sotto la risposta: l'immagine che andrà in fondo alla mail
function mailFirmaImmagineNota(casellaId) {
  const p = MailFirme.immagine(casellaId);
  if (!p) return '';
  const url = MailFirme.anteprime[p];
  if (!url) MailFirme.anteprima(p).then(u => { const img = document.querySelector(`.mail-firma-nota[data-p="${CSS.escape(p)}"] img`); if (u && img) img.src = u; });
  return `<div class="mail-firma-nota" data-p="${escapeHtml(p)}"><span>Accanto alla firma va questa immagine:</span><img alt="Immagine della firma" ${url ? `src="${url}"` : ''}></div>`;
}

// Finestra delle firme: stato di lavoro, salvato solo con "Salva"
const MailFirmeEdit = { scheda: 'mie', voci: {}, caricate: [] };

function openMailFirme(scheda = 'mie') {
  const caselle = MailBox.caselle.length ? MailBox.caselle : MailFirme.caselle;
  const negozio = scheda === 'negozio' && TCAuth.isAdmin();
  MailFirmeEdit.scheda = negozio ? 'negozio' : 'mie';
  MailFirmeEdit.voci = Object.fromEntries(caselle.map(c => {
    const f = negozio ? MailFirme.negozio[c.id] : MailFirme.firme[c.id];
    return [c.id, {
      testo: negozio ? (f ? f.testo : MailFirme.automaticaNegozio(c.id)) : MailFirme.di(c.id),
      immagine: f?.immagine || null, larghezza: f?.larghezza || 160, anteprima: null,
    }];
  }));
  MailFirmeEdit.caricate = [];
  const modal = document.getElementById('mail-modal');
  modal.innerHTML = `
    <div class="modal mail-dialog" role="dialog" aria-modal="true" aria-labelledby="mf-title">
      <div class="modal-header">
        <h2 id="mf-title">${negozio ? 'Firma dei negozi' : 'La mia firma'}</h2>
        <button class="btn-icon" onclick="closeMailFirme()" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <form class="modal-body mail-form" onsubmit="event.preventDefault();saveMailFirme()">
        ${TCAuth.isAdmin() ? `<div class="segmented" role="tablist" aria-label="Quale firma">
          <button type="button" role="tab" aria-selected="${!negozio}" class="${negozio ? '' : 'active'}" onclick="openMailFirme('mie')">La mia firma</button>
          <button type="button" role="tab" aria-selected="${negozio}" class="${negozio ? 'active' : ''}" onclick="openMailFirme('negozio')">Firma del negozio</button>
        </div>` : ''}
        <p class="mail-form-hint">${negozio
          ? 'Neutra, con il nome del negozio: va in fondo alle mail che il gestionale manda da solo (risposte automatiche, avvisi di giacenza, svincoli automatici). La frase «Questa mail è stata generata automaticamente.» la aggiunge il gestionale.'
          : 'Va in fondo a ogni mail che scrivi da quella casella, anche nelle risposte del Centro di controllo.'}
          ${negozio ? 'Ogni negozio ha già il suo logo.' : 'Senza un\'immagine tua, accanto alla firma va il logo del negozio; puoi metterne una tua (anche una firma già fatta, PNG, JPG o GIF).'}
          Niente numeri di telefono.</p>
        ${caselle.map(c => `
          <section class="mail-firma-box">
            <label class="form-label mail-firma-label" for="mf-${c.id}"><i class="ctrl-dot" style="--m:${mailColore(c.id)};" aria-hidden="true"></i>${escapeHtml(mailNomeCasella(c.id))} <span>${escapeHtml(c.indirizzo)}</span></label>
            <textarea id="mf-${c.id}" class="form-textarea" rows="3" maxlength="2000" data-casella="${c.id}"
              oninput="MailFirmeEdit.voci['${c.id}'].testo=this.value;renderMailFirmaAnteprima('${c.id}')"
              placeholder="${negozio ? 'Solo immagine' : 'Solo immagine, senza testo'}">${escapeHtml(MailFirmeEdit.voci[c.id].testo)}</textarea>
            <div class="mail-firma-img" id="mfi-${c.id}"></div>
            <div class="mail-firma-anteprima" id="mfa-${c.id}" aria-label="Anteprima della firma"></div>
          </section>`).join('')}
        <div class="mail-form-actions">
          <button type="button" class="btn btn-secondary" onclick="closeMailFirme()">Annulla</button>
          <button type="submit" class="btn btn-primary" id="mf-save">Salva</button>
        </div>
      </form>
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeMailFirme(); };
  caselle.forEach(c => renderMailFirmaImg(c.id));
}

async function renderMailFirmaImg(id) {
  const box = document.getElementById(`mfi-${id}`);
  const v = MailFirmeEdit.voci[id];
  if (!box || !v) return;
  if (v.immagine && !v.anteprima) v.anteprima = await MailFirme.anteprima(v.immagine);
  renderMailFirmaAnteprima(id);
  const logoNegozio = MailFirmeEdit.scheda === 'mie' && !v.immagine && MailFirme.negozio[id]?.immagine;
  box.innerHTML = logoNegozio ? `
    <div class="mail-firma-tools">
      <span class="mail-form-opt">Immagine: logo del negozio</span>
      <label class="btn btn-ghost btn-sm">${Icons.image(14)} Usa un'immagine tua<input type="file" accept="image/png,image/jpeg,image/gif" hidden onchange="uploadMailFirmaImg('${id}', this)"></label>
    </div>` : v.immagine ? `
    <div class="mail-firma-tools">
      <div class="segmented" role="radiogroup" aria-label="Larghezza dell'immagine">
        ${MAIL_FIRMA_MISURE.map(([w, l]) => `<button type="button" role="radio" aria-checked="${v.larghezza === w}" class="${v.larghezza === w ? 'active' : ''}" onclick="setMailFirmaSize('${id}', ${w})">${l}</button>`).join('')}
      </div>
      <label class="btn btn-ghost btn-sm">Cambia<input type="file" accept="image/png,image/jpeg,image/gif" hidden onchange="uploadMailFirmaImg('${id}', this)"></label>
      <button type="button" class="btn btn-ghost btn-sm mail-danger" onclick="removeMailFirmaImg('${id}')">${MailFirmeEdit.scheda === 'mie' && MailFirme.negozio[id]?.immagine ? 'Torna al logo del negozio' : 'Togli'}</button>
    </div>` : `
    <label class="btn btn-secondary btn-sm mail-firma-add">${Icons.image(14)} Aggiungi logo o firma<input type="file" accept="image/png,image/jpeg,image/gif" hidden onchange="uploadMailFirmaImg('${id}', this)"></label>`;
}

// Anteprima come la vedrà il cliente: logo, riga sottile, nome in grassetto, negozio e sito (come _shared/mail.ts)
const MAIL_TELEFONO = /(\+|\b00)?\d[\d\s./()-]{6,}\d|\b(tel|telefono|cell|cellulare|whats\s?app|phone|fax)\b/i;
async function renderMailFirmaAnteprima(id) {
  const box = document.getElementById(`mfa-${id}`);
  const v = MailFirmeEdit.voci[id];
  if (!box || !v) return;
  const negozioLogo = MailFirmeEdit.scheda === 'mie' && !v.immagine ? MailFirme.negozio[id] : null;
  const percorso = v.immagine || negozioLogo?.immagine || null;
  const larg = v.immagine ? v.larghezza : negozioLogo?.larghezza || v.larghezza;
  const url = v.immagine ? v.anteprima : percorso ? await MailFirme.anteprima(percorso) : null;
  const righe = (v.testo || '').split('\n').map(r => r.trim()).filter(r => r && !MAIL_TELEFONO.test(r));
  // Nelle mail automatiche, dove una persona avrebbe il suo nome (FRASE_AUTOMATICA in _shared/mail.ts)
  const frase = MailFirmeEdit.scheda === 'negozio' ? 'Questa mail è stata generata automaticamente.' : '';
  const riga = (r, i) => /^(https?:\/\/|www\.)\S+$/i.test(r) ? `<span class="mfa-link">${escapeHtml(r.replace(/^https?:\/\//i, ''))}</span>` : i === 0 ? `<b>${escapeHtml(r)}</b>` : escapeHtml(r);
  box.innerHTML = (url || righe.length || frase) ? `
    <small>Come la vede il cliente</small>
    <div class="mfa-card">
      ${url ? `<img src="${url}" alt="" style="width:${larg}px">` : ''}
      ${righe.length || frase ? `<div class="mfa-testo ${url ? 'con-logo' : ''}">${frase ? `${frase}${righe.length ? '<br>' : ''}` : ''}${righe.map(riga).join('<br>')}</div>` : ''}
    </div>` : '';
}

function setMailFirmaSize(id, w) { MailFirmeEdit.voci[id].larghezza = w; renderMailFirmaImg(id); }
function removeMailFirmaImg(id) { Object.assign(MailFirmeEdit.voci[id], { immagine: null, anteprima: null }); renderMailFirmaImg(id); }

// Immagini grandi: ridotte a 1200 px di larghezza (le GIF restano com'erano, per non perdere l'animazione)
async function mailFirmaPrepara(file) {
  if (file.type === 'image/gif') return file;
  const img = await createImageBitmap(file);
  if (img.width <= 1200 && file.size <= 900_000) return file;
  const k = Math.min(1, 1200 / img.width);
  const cv = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  const tipo = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  return await new Promise(ok => cv.toBlob(b => ok(new File([b], file.name, { type: tipo })), tipo, 0.9));
}

async function uploadMailFirmaImg(id, input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!/^image\/(png|jpeg|gif)$/.test(file.type)) { showToast('Usa un\'immagine PNG, JPG o GIF', 'error'); return; }
  try {
    const pronta = await mailFirmaPrepara(file);
    if (pronta.size > 1048576) { showToast('Immagine troppo pesante: massimo 1 MB', 'error'); return; }
    const ext = pronta.type === 'image/jpeg' ? 'jpg' : pronta.type === 'image/gif' ? 'gif' : 'png';
    const base = MailFirmeEdit.scheda === 'negozio' ? `negozi/${id}` : `persone/${TCAuth.getNickname()}/${id}`;
    const percorso = `${base}-${Date.now()}.${ext}`;
    const { error } = await supabaseClient.storage.from('mail-firme').upload(percorso, pronta, { contentType: pronta.type });
    if (error) throw error;
    MailFirmeEdit.caricate.push(percorso);
    const v = MailFirmeEdit.voci[id];
    Object.assign(v, { immagine: percorso, anteprima: URL.createObjectURL(pronta) });
    // Una firma già fatta di solito è più larga di un logo
    if (!v.testo?.trim() && v.larghezza === 160) v.larghezza = 320;
    renderMailFirmaImg(id);
  } catch {
    showToast('Immagine non caricata', 'error');
  }
}

// Chiusa senza salvare: le immagini appena caricate non servono più
function closeMailFirme() {
  if (MailFirmeEdit.caricate.length) supabaseClient.storage.from('mail-firme').remove(MailFirmeEdit.caricate);
  MailFirmeEdit.caricate = [];
  closeModal('mail-modal');
}

async function saveMailFirme() {
  const btn = document.getElementById('mf-save');
  btn.disabled = true;
  const negozio = MailFirmeEdit.scheda === 'negozio';
  const me = TCAuth.getNickname();
  const ora = new Date().toISOString();
  const salva = [], togli = [];
  // Nelle firme non vanno numeri di telefono (il server li toglierebbe comunque)
  const conTelefono = [...document.querySelectorAll('#mail-modal textarea[data-casella]')].find(t => MAIL_TELEFONO.test(t.value));
  if (conTelefono) {
    showToast('Nelle firme non si mettono numeri di telefono', 'error');
    conTelefono.focus();
    btn.disabled = false;
    return;
  }
  document.querySelectorAll('#mail-modal textarea[data-casella]').forEach(t => {
    const id = t.dataset.casella, v = MailFirmeEdit.voci[id];
    v.testo = t.value.trim();
    const predefinita = negozio ? MailFirme.automaticaNegozio(id) : MailFirme.automatica(id);
    // Uguale a quella automatica e senza immagine: non si salva, così segue il nome se cambia
    if (!v.immagine && (v.testo === predefinita || (!negozio && !v.testo))) togli.push(id);
    else salva.push({ ...(negozio ? { aggiornato_da: me } : { nickname: me }), casella_id: id, testo: v.testo, immagine: v.immagine, larghezza: v.larghezza, aggiornato_at: ora });
  });
  const tabella = negozio ? 'mail_firme_negozio' : 'mail_firme';
  const prima = negozio ? MailFirme.negozio : MailFirme.firme;
  const inUso = new Set(salva.map(r => r.immagine).filter(Boolean));
  const vecchie = Object.values(prima).map(r => r.immagine).filter(p => p && !inUso.has(p));
  try {
    if (salva.length) { const { error } = await supabaseClient.from(tabella).upsert(salva); if (error) throw error; }
    if (togli.length) {
      let q = supabaseClient.from(tabella).delete().in('casella_id', togli);
      if (!negozio) q = q.eq('nickname', me);
      const { error } = await q; if (error) throw error;
    }
    const scartate = [...vecchie, ...MailFirmeEdit.caricate.filter(p => !inUso.has(p))];
    if (scartate.length) supabaseClient.storage.from('mail-firme').remove(scartate);
    MailFirmeEdit.caricate = [];
    await MailFirme.load();
    closeModal('mail-modal');
    showToast(negozio ? 'Firme dei negozi salvate' : 'Firme salvate');
    if (MailBox.aperto) renderMailReaderKeepText();
  } catch {
    showToast('Firme non salvate: errore di connessione', 'error');
    btn.disabled = false;
  }
}

// ─────────────────────────────────────────────
// MODELLI
// Dati tra graffe; una riga con un dato che manca non si scrive, senza nome resta "Ciao,".
// ─────────────────────────────────────────────

const MAIL_DATI = {
  nome: 'Nome del cliente', ordine: 'Numero d\'ordine', data_ordine: 'Data dell\'ordine', prodotti: 'Prodotti dell\'ordine',
  indirizzo: 'Indirizzo di spedizione', telefono: 'Telefono', totale: 'Totale dell\'ordine', negozio: 'Nome del negozio',
};

const MailModelli = {
  lista: [],
  async load() {
    const { data, error } = await supabaseClient.from('mail_modelli').select('*').order('ordine').order('titolo');
    if (!error) this.lista = data || [];
  },
  attivi() { return this.lista.filter(m => m.attivo); },
  get(id) { return this.lista.find(m => m.id === id); },
};

// Dati dell'ordine (e del cliente) per i modelli
function mailDati(o, casellaId, nomeCliente) {
  const nomePieno = (o?.indirizzo?.nome || o?.cliente || nomeCliente || '').trim();
  const nome = nomePieno && !/@/.test(nomePieno) ? nomePieno.split(/\s+/)[0] : '';
  const ind = o?.indirizzo;
  const indirizzo = ind?.via ? `${ind.via}${ind.cap || ind.citta ? `, ${[ind.cap, ind.citta].filter(Boolean).join(' ')}` : ''}${ind.provincia ? ` (${ind.provincia})` : ''}` : '';
  const prodotti = (o?.righe || []).map(r => `${r.titolo}${r.variante ? ` (${r.variante})` : ''}${r.qnt > 1 ? ` × ${r.qnt}` : ''}`).join(', ');
  const totale = o?.totale != null ? Number(o.totale).toLocaleString('it-IT', { style: 'currency', currency: o.valuta || 'EUR' }) : '';
  return {
    nome: nome ? nome.charAt(0).toUpperCase() + nome.slice(1).toLowerCase() : '',
    ordine: o?.numero || '',
    data_ordine: o?.creato_at ? new Date(o.creato_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'long' }) : '',
    prodotti, indirizzo, telefono: o?.telefono || '', totale,
    negozio: mailNomeCasella(casellaId),
  };
}

function mailRiempi(testo, dati) {
  const righe = (testo || '').split('\n').flatMap(riga => {
    const mancanti = [...riga.matchAll(/\{([a-z_]+)\}/g)].map(m => m[1]).filter(k => !dati[k]);
    if (mancanti.some(k => k !== 'nome')) return [];
    return [riga.replace(/ ?\{nome\}/g, (m) => dati.nome ? m.replace('{nome}', dati.nome) : '').replace(/\{([a-z_]+)\}/g, (_, k) => dati[k] || '')];
  });
  return righe.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function mailRiempiOggetto(oggetto, dati, riserva) {
  const pezzi = (oggetto || '').split(' – ').filter(p => [...p.matchAll(/\{([a-z_]+)\}/g)].every(m => dati[m[1]]));
  return pezzi.map(p => p.replace(/\{([a-z_]+)\}/g, (_, k) => dati[k])).join(' – ') || riserva || '';
}

function mailModelliChips(onclick) {
  const m = MailModelli.attivi();
  if (!m.length) return '';
  return `<div class="mail-modelli" role="group" aria-label="Modelli">
    <span>Modelli</span>
    ${m.map(x => `<button type="button" class="mail-chip" onclick="${onclick}('${x.id}')">${escapeHtml(x.titolo)}</button>`).join('')}
  </div>`;
}

// Elenco ordini da scegliere (risposta e mail nuova)
function mailOrdineOpzione(o, scelto, onclick) {
  const pag = o.stato_pagamento && o.stato_pagamento !== 'PAID' ? ` · ${o.stato_pagamento === 'PENDING' ? 'da pagare' : o.stato_pagamento.toLowerCase()}` : '';
  // Il numero apre l'ordine su Shopify in una nuova scheda; il resto del riquadro lo sceglie per i modelli
  const numero = o.shopify_url
    ? `<a href="${escapeHtml(o.shopify_url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="Apri l'ordine ${escapeHtml(o.numero)} su Shopify">${escapeHtml(o.numero)}<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg></a>`
    : escapeHtml(o.numero);
  return `<div role="button" tabindex="0" class="mail-ordine ${scelto ? 'is-on' : ''}" aria-pressed="${scelto}" onclick="${onclick}('${o.id}')"
    onkeydown="if((event.key==='Enter'||event.key===' ')&&event.target===this){event.preventDefault();${onclick}('${o.id}')}">
    <strong>${numero}</strong>
    <span>${escapeHtml(o.cliente || o.email || '')} · ${new Date(o.creato_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}${pag}</span>
  </div>`;
}

// ─────────────────────────────────────────────
// PAGINA
// ─────────────────────────────────────────────

async function openMailPage() {
  MailBox.pronta = false;
  MailBox.errore = null;
  renderMailPage();
  await MailBox.load();
  renderMailPage();
  renderHeader();
  MailBox.loadBadge();
}

function renderMailPage() {
  const root = document.getElementById('mail-root');
  if (!root) return;
  if (MailBox.errore?.notInstalled) {
    root.innerHTML = `
      <div class="glass-card empty-state">
        <div class="empty-state-icon" aria-hidden="true">${Icons.mail(28)}</div>
        <h2>Sezione Mail da aggiornare</h2>
        <p>Esegui gli script <strong>sql/mail-sezione.sql</strong> e <strong>sql/mail-archivio-firme-modelli.sql</strong> su Supabase, poi ricarica la pagina.</p>
      </div>`;
    return;
  }
  if (!root.querySelector('.mail-page')) {
    root.innerHTML = `
      <div class="mail-page">
        <div class="mail-list-head">
          <div class="search-box mail-search">
            ${Icons.search()}
            <input type="search" id="mail-cerca" placeholder="Cerca mittente, oggetto o testo…" aria-label="Cerca nelle mail"
              value="${escapeHtml(MailBox.cerca)}" oninput="setMailCerca(this.value)">
          </div>
          <div class="mail-boxes" id="mail-boxes"></div>
          <div class="segmented" role="tablist" aria-label="Cartella">
            ${MAIL_VISTE.map(([id, label]) => `<button type="button" role="tab" data-vista="${id}" onclick="setMailVista('${id}')">${label}${id === 'bozze' ? ' <b class="mail-bozze-n" hidden></b>' : id === 'attive' ? ' <b class="mail-rispondere-n" hidden></b>' : ''}</button>`).join('')}
          </div>
          <div class="mail-tag-bar" id="mail-tag-bar" role="group" aria-label="Filtra per tag"></div>
        </div>
        <section class="glass-card mail-rows-pane" aria-label="Conversazioni">
          <div class="mail-list" id="mail-list" aria-live="polite"></div>
        </section>
      </div>`;
  }
  renderMailBoxes();
  renderMailList();
  renderMailReader();
}

// Finestra «Leggi»: la conversazione con la risposta, sopra l'elenco (le altre finestre, come task e modelli, le stanno sopra)
function mailReadModal() {
  const modal = document.getElementById('mail-read-modal');
  if (modal && !modal.querySelector('#mail-read')) {
    modal.innerHTML = `<div class="modal mail-read-dialog" role="dialog" aria-modal="true" aria-label="Conversazione">
      <section class="mail-read-pane" id="mail-read"></section></div>`;
    modal.onclick = (e) => { if (e.target === modal) closeMailThread(); };
    // Uscendo dalla Mail (altra sezione o altro canale) la finestra si chiude
    window.addEventListener('hashchange', () => setTimeout(() => { if (MailBox.aperto && !mailVisibile()) closeMailThread(); }, 0));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal.classList.contains('active') && !document.querySelector('.modal-overlay.active:not(#mail-read-modal)')) closeMailThread();
    });
  }
  return modal;
}

function renderMailBoxes() {
  const box = document.getElementById('mail-boxes');
  if (!box) return;
  const caselle = MailBox.gruppo ? MailBox.caselle.filter(c => MailBox.gruppo.includes(c.id)) : MailBox.caselle;
  const tot = caselle.reduce((n, c) => n + (c.da_rispondere || 0), 0);
  const chip = (id, label, n, color) => {
    const on = MailBox.casella === id;
    return `<button type="button" class="ctrl-filter ${on ? 'is-on' : ''}" aria-pressed="${on}" style="--m:${color || 'var(--text-primary)'};"
      onclick="setMailCasella(${id ? `'${id}'` : 'null'})" ${n ? `title="${n} mail da rispondere"` : ''}>
      ${color ? '<i aria-hidden="true"></i>' : ''}<span>${escapeHtml(label)}</span>${n ? `<b>${n}</b>` : ''}</button>`;
  };
  const errori = caselle.filter(c => c.ultimo_errore);
  box.innerHTML = `
    ${caselle.length > 1 ? `<div class="ctrl-macro-bar" role="group" aria-label="Casella">
      ${chip(null, MailBox.gruppo ? 'Tutte' : 'Tutte le caselle', tot)}
      ${caselle.map(c => chip(c.id, MailBox.gruppo ? c.indirizzo : mailEtichetta(c.id), c.da_rispondere, mailColore(c.id))).join('')}
    </div>` : ''}
    ${errori.length ? `<div class="mail-warn" role="status">${errori.map(c => `${escapeHtml(c.indirizzo)}: ultima lettura non riuscita (${escapeHtml(c.ultimo_errore.slice(0, 120))})`).join('<br>')}</div>` : ''}`;
  const barra = document.getElementById('mail-tag-bar');
  if (barra) {
    const attivi = MailTag.attivi();
    barra.innerHTML = attivi.length ? [
      `<button type="button" class="mail-tag-filtro ${MailBox.tag ? '' : 'is-on'}" aria-pressed="${!MailBox.tag}" onclick="setMailTag(null)">Tutti i tag</button>`,
      ...attivi.map(t => `<button type="button" class="mail-tag-filtro ${MailBox.tag === t.id ? 'is-on' : ''}" aria-pressed="${MailBox.tag === t.id}" style="--t:${t.colore};" onclick="setMailTag('${t.id}')"><i aria-hidden="true"></i>${escapeHtml(t.nome)}</button>`),
    ].join('') : '';
  }
  document.querySelectorAll('.mail-list-head [data-vista]').forEach(b => {
    const on = b.dataset.vista === MailBox.vista;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on);
  });
  // Su Tutte: quante aspettano noi (da rispondere e da risolvere)
  const nTutte = document.querySelector('.mail-list-head [data-vista="attive"] .mail-rispondere-n');
  if (nTutte) {
    const n = caselle.filter(c => !MailBox.casella || c.id === MailBox.casella).reduce((s, c) => s + (c.da_rispondere || 0) + (c.da_risolvere || 0), 0);
    nTutte.textContent = n;
    nTutte.hidden = !n;
  }
  renderMailBozzeN();
}

// Schede in cui la conversazione ha uno stato (le mail in arrivo): lì c'è il tasto Risolto
const mailConStato = () => ['attive', 'archiviati'].includes(MailBox.vista);

// Data di arrivo nella riga: oggi e ieri con l'ora, poi giorno e mese con l'ora
function mailFmtDataRiga(iso) {
  const g = ctrlGiornoDi(iso), oggi = ctrlOggi();
  const ora = ctrlFmtOra(iso);
  if (g === oggi) return `Oggi ${ora}`;
  if (g === ctrlAddDays(oggi, -1)) return `Ieri ${ora}`;
  return `${new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', timeZone: 'Europe/Rome', ...(g.slice(0, 4) !== oggi.slice(0, 4) ? { year: '2-digit' } : {}) })} ${ora}`;
}

// Numero d'ordine che apre l'ordine su Shopify (anche nella conversazione aperta, accanto al DDT)
const MAIL_ICONA_LINK = `<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>`;
function mailLinkOrdine(o) {
  return o.shopify_url
    ? `<a class="mail-track" href="${escapeHtml(o.shopify_url)}" target="_blank" rel="noopener" title="Apri l'ordine ${escapeHtml(o.numero)} su Shopify">${escapeHtml(o.numero)}${MAIL_ICONA_LINK}</a>`
    : `<span class="mail-track">${escapeHtml(o.numero)}</span>`;
}

// Il motivo nel contesto senza il numero d'ordine, che sta già nella sua colonna
function mailMotivoSenzaOrdine(motivo, ordine) {
  const n = String(ordine?.numero || '').replace(/^(#|[A-Za-z]+-)/, '');
  if (!motivo || !/^\d+$/.test(n)) return motivo || '';
  const t = motivo
    .replace(new RegExp(`\\s*\\(?(?:n\\.?\\s*|nr\\.?\\s*|numero\\s+|n°\\s*)?(?:#|\\b[A-Za-z]{2,4}[- ]?)?0*${n}\\b\\)?`, 'g'), '')
    .replace(/\s+([,.;:])/g, '$1').replace(/^[\s,;:]+/, '').replace(/\s{2,}/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// Tasto accanto a Leggi: porta all'azione da fare per quella mail.
// Cambio d'indirizzo da scrivere → finestra Cambia indirizzo; svincolo → task con i bottoni GLS (grigio finché il task non c'è);
// risposta pronta del cervello → conversazione aperta sulla risposta; pacco partito e domanda sulla spedizione → tracking;
// altro task aperto → il task; altrimenti → Rispondi.
function mailTrackingUrl(o) {
  const t = (o?.tracking || []).find(x => x.url || x.numero);
  return t ? t.url || (/gls/i.test(t.corriere || '') && t.numero ? glsUrl(t.numero) : '') : '';
}
function mailAzioneRiga(f, i) {
  const a = f.azione;
  // Un colore per azione (css/mail.css): il rosso è solo dello svincolo
  const btn = (label, onclick, title, colore) => `<button type="button" class="btn btn-secondary btn-sm mail-azione is-${colore}" onclick="${onclick}" title="${escapeHtml(title)}">${label}</button>`;
  if (a?.tipo === 'indirizzo' && TCAuth.isAdmin()) return btn('Cambia indirizzo', `mailAzioneIndirizzo(${i})`, `Scrivi su Shopify il nuovo indirizzo dell'ordine ${a.indirizzo?.numero || ''}`, 'indirizzo');
  // Svincolo già mandato (o in coda da GLS): rosso tenue, per distinguerlo da quelli da fare
  if (a?.tipo === 'svincolo' && ['inviato', 'in_coda'].includes(a.svincolo)) return btn('Svincolo', `mailAzioneTask('${a.task_id}')`, a.svincolo === 'in_coda' ? 'Svincolo già mandato: parte da solo appena GLS apre la giacenza' : 'Svincolo già mandato a GLS', 'svincolo is-fatto');
  if (a?.tipo === 'svincolo') return btn('Svincolo', `mailAzioneTask('${a.task_id}')`, 'Apri il task con i bottoni dello svincolo GLS', 'svincolo');
  // Giacenza senza il task dello svincolo: tasto grigio, al clic spiega perché non si può ancora
  // Abbiamo risposto e aspettiamo il cliente: niente tasto, una pillola ambra
  if (f.stato === 'attesa') return mailAttesaPill(f);
  if (!a && (f.tag || []).includes('giacenza')) return `<button type="button" class="btn btn-secondary btn-sm mail-azione is-off" aria-disabled="true" onclick="mailSvincoloNonPronto()" title="Svincolo non ancora pronto">Svincolo</button>`;
  if (a?.tipo === 'risposta') return btn('Rispondi', `openMailThread(${i}, true)`, 'Risposta già pronta del cervello: controllala e inviala', 'rispondi');
  const tr = mailTrackingUrl(f.ordine);
  if (tr && ['Info spedizione', 'Stato ordine', 'Pacco non ricevuto'].includes(f.contesto)) return `<a class="btn btn-secondary btn-sm mail-azione is-tracking" href="${escapeHtml(tr)}" target="_blank" rel="noopener" title="Apri il tracking della spedizione">Tracking</a>`;
  if (a && a.tipo !== 'rispondi') return btn('Apri task', `mailAzioneTask('${a.task_id}')`, a.nome || 'Apri il task', 'task');
  return btn('Rispondi', `openMailThread(${i}, true)`, 'Apri la conversazione sulla risposta', 'rispondi');
}
function mailGiornoBreve(iso) {
  return iso ? new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }) : '';
}
function mailAttesaPill(f, lunga) {
  const dal = f.ultima_out ? mailGiornoBreve(f.ultima_at) : '';
  const testo = lunga ? `In attesa della risposta del cliente${dal ? ` · gli abbiamo scritto il ${dal}` : ''}` : 'In attesa';
  return `<span class="mail-attesa" title="${escapeHtml(f.motivo || 'Abbiamo risposto: aspettiamo che il cliente ci riscriva.')} Quando risponde torna da rispondere.">${Icons.clock(13)}<span>${testo}</span></span>`;
}
// Svincolo appena mandato dal task: la riga diventa tenue subito
function mailSvincoloMandato(taskId, stato) {
  const f = MailBox.fili.find(x => x.azione?.task_id === taskId);
  if (!f) return;
  f.azione.svincolo = stato;
  renderMailList();
}
function mailSvincoloNonPronto() {
  uiAlert('Lo svincolo non è ancora pronto: manca il suo task. Il task nasce da solo quando GLS dà il pacco fermo in giacenza e il cliente ci risponde dicendo cosa fare (riconsegna allo stesso indirizzo, altro indirizzo o ritiro in sede). Finché non risponde non c\'è niente da mandare a GLS: se serve, scrivigli da Leggi.');
}
function mailAzioneIndirizzo(i) {
  const f = MailBox.fili[i];
  if (f?.azione?.indirizzo) mailCambiaIndirizzo(f.azione.task_id, f);
}
function mailAzioneTask(id) {
  (async () => {
    if (!Ctrl.loaded) await Ctrl.load();
    if (await apriTaskDaLink(id)) openTaskDetail(id);
  })().catch(err => showToast(err.message, 'error'));
}

function renderMailList() {
  const list = document.getElementById('mail-list');
  if (!list) return;
  if (MailBox.vista === 'bozze' && !MailBox.cerca && !MailBox.errore) { renderMailBozzeList(list); return; }
  if (!MailBox.errore && !MailBox.pronta && !MailBox.fili.length) { list.innerHTML = `<div class="empty-list">Caricamento…</div>`; return; }
  if (MailBox.errore && !MailBox.pronta) { list.innerHTML = `<div class="empty-list">${escapeHtml(MailBox.errore.message)}<br><button type="button" class="btn btn-secondary btn-sm" style="margin-top:12px" onclick="MailBox.errore=null;reloadMailList()">Riprova</button></div>`; return; }
  if (!MailBox.fili.length) {
    const vuoti = { attive: 'Hai risposto a tutto.', archiviati: 'Archivio vuoto.', inviate: 'Nessuna mail inviata.' };
    list.innerHTML = `<div class="empty-list">${MailBox.cerca ? 'Nessuna mail trovata.' : vuoti[MailBox.vista] || 'Nessuna mail.'}</div>`;
    return;
  }
  const aperto = MailBox.chiave(MailBox.aperto);
  const tutte = !MailBox.casella && !MailBox.gruppo;
  const conStato = mailConStato();
  const nota = MailBox.cerca ? `<p class="mail-list-note">Risultati da tutte le schede: Tutte, Inviate e Archivio.</p>` : MailBox.vista === 'archiviati' ? `<p class="mail-list-note">Le mail risolte (col tasto Risolto o da sole, a lavoro fatto) e quelle automatiche. Clic sul Risolto verde per riportarne una in Tutte. Se il cliente riscrive per chiedere altro torna fuori da sola.</p>` : '';
  const testa = `
    <div class="mail-riga mail-riga-testa" aria-hidden="true">
      <span></span><span>Arrivo</span><span>Nome</span><span>Contatti</span><span>Ordine</span><span></span><span></span><span>Contesto</span><span></span>
    </div>`;
  list.innerHTML = nota + testa + MailBox.fili.map((f, i) => {
    const k = MailBox.chiave(f);
    const nonLetta = f.non_lette && MailBox.vista === 'attive';
    const risolta = f.stato === 'risolta';
    const tel = f.telefono ? `<a class="mail-riga-tel" href="tel:${escapeHtml(f.telefono.replace(/[^\d+]/g, ''))}">${escapeHtml(f.telefono)}</a>` : '';
    const contesto = f.contesto || '';
    return `
    <div class="mail-riga ${nonLetta ? 'is-unread' : ''} ${f.stato === 'attesa' ? 'is-attesa' : ''} ${k === aperto ? 'is-open' : ''}" data-k="${escapeHtml(k)}"
      onclick="if(window.Disp?.telefono() && !event.target.closest('a, button, input, select, label'))openMailThread(${i})">
      <span class="mail-riga-punto">${nonLetta ? '<i title="Da leggere" aria-label="Da leggere"></i>' : ''}</span>
      <span class="mail-riga-data"><time datetime="${f.ultima_at}">${mailFmtDataRiga(f.ultima_at)}</time></span>
      <span class="mail-riga-nome">
        ${tutte ? `<i class="ctrl-dot" style="--m:${mailColore(f.casella_id)};" title="${escapeHtml(mailNomeCasella(f.casella_id))}" aria-label="${escapeHtml(mailNomeCasella(f.casella_id))}"></i>` : ''}
        <strong title="${escapeHtml(f.persona || f.email || '')}">${escapeHtml(f.persona || f.email || 'Mittente sconosciuto')}</strong>
      </span>
      <span class="mail-riga-contatti">
        <span title="${escapeHtml(f.email || '')}">${escapeHtml(f.email || '')}</span>
        ${tel}
      </span>
      <span class="mail-riga-ordine">${f.ordine ? mailLinkOrdine(f.ordine) : ''}</span>
      <span class="mail-riga-leggi"><button type="button" class="btn btn-secondary btn-sm" onclick="openMailThread(${i})" aria-label="Leggi la mail di ${escapeHtml(f.persona || f.email || '')}">Leggi</button></span>
      <span class="mail-riga-azione">${mailConStato() && f.stato !== 'risolta' ? mailAzioneRiga(f, i) : ''}</span>
      <span class="mail-riga-contesto" title="${escapeHtml([contesto, f.motivo].filter(Boolean).join(': '))}">
        ${contesto ? `<strong>${escapeHtml(contesto)}</strong>` : ''}
        ${f.motivo ? `<span class="mail-riga-motivo">${escapeHtml(mailMotivoSenzaOrdine(f.motivo, f.ordine))}</span>` : ''}
      </span>
      <span class="mail-riga-risolto">${conStato && (MailBox.vista === 'attive' || risolta) ? `<button type="button" class="btn btn-sm mail-risolto ${risolta ? 'is-on' : ''}" aria-pressed="${risolta}"
        onclick="mailRisolto(${i}, this)" title="${risolta ? 'Riporta in Tutte' : 'Segna risolta: va in Archivio'}">${Icons.checkCircle('currentColor', 14)} <span>Risolto</span></button>` : ''}</span>
    </div>`;
  }).join('') + (MailBox.altre ? `<div class="mail-more"><button type="button" class="btn btn-secondary btn-sm" onclick="loadMoreMail(this)">Carica le precedenti</button></div>` : '');
}

// Tasto Risolto della riga: diventa verde subito e la mail va in Archiviati; di nuovo (da verde) la riporta in Da rispondere.
// Stesso salvataggio della correzione a mano (tc_mail_segna): vale finché il cliente non riscrive.
async function mailRisolto(i, btn) {
  const f = MailBox.fili[i];
  if (!f) return;
  const torna = f.stato === 'risolta';
  const stato = torna ? 'rispondere' : 'risolta';
  btn.disabled = true;
  btn.classList.toggle('is-on', !torna);
  btn.setAttribute('aria-pressed', String(!torna));
  try {
    await MailBox._rpc('tc_mail_segna', { p_casella: f.casella_id, p_filo: f.filo, p_stato: stato });
    f.stato = stato;
    showToast(torna ? 'Riportata in Tutte' : 'Archiviata');
    // Esce dalla scheda in cui non sta più, con un attimo per vedere il verde
    {
      btn.closest('.mail-riga')?.classList.add('is-leaving');
      await new Promise(r => setTimeout(r, 350));
    }
    if (MailBox.chiave(MailBox.aperto) === MailBox.chiave(f)) { MailBox.aperto.stato = stato; renderMailReaderKeepText(); }
    await Promise.all([MailBox.loadLista(), MailBox.loadCaselle()]).catch(() => {});
    renderMailBoxes();
    renderMailList();
    MailBox.loadBadge();
  } catch (e) {
    btn.classList.toggle('is-on', torna);
    btn.setAttribute('aria-pressed', String(torna));
    btn.disabled = false;
    showToast(e.message, 'error');
  }
}

// ─────────────────────────────────────────────
// CONVERSAZIONE APERTA
// ─────────────────────────────────────────────

const MAIL_STATI_TASK = { da_fare: 'Da fare', in_corso: 'In corso', in_pausa: 'In pausa', rimandato: 'Rimandato', completato: 'Completato', non_completato: 'Non completato' };
const MAIL_CARTELLE = { inbox: 'In arrivo', archivio: 'Archivio', cestino: 'Cestino' };

// Cartella della conversazione: quella delle mail ricevute più recenti
function mailCartellaFilo(c) {
  const ricevute = (c?.messaggi || []).filter(m => m.direzione === 'in');
  return ricevute.length ? ricevute[ricevute.length - 1].cartella : null;
}

function renderMailReader() {
  const modal = mailReadModal();
  const pane = document.getElementById('mail-read');
  if (!pane) return;
  if (!MailBox.aperto) {
    if (modal.classList.contains('active')) closeModal('mail-read-modal');
    return;
  }
  if (!modal.classList.contains('active')) { modal.classList.remove('closing'); modal.classList.add('active'); }
  const f = MailBox.fili.find(x => MailBox.chiave(x) === MailBox.chiave(MailBox.aperto)) || MailBox.aperto;
  const c = MailBox.conversazione;
  const casella = mailCasella(f.casella_id);
  const cartella = mailCartellaFilo(c);
  const azione = (dest, label, icon, cls = 'btn-ghost') => `<button type="button" class="btn ${cls} btn-sm" onclick="moveMailThread('${dest}')">${icon} <span>${label}</span></button>`;
  const azioni = !c ? '' : !cartella ? '' : `
    ${cartella !== 'inbox' ? azione('inbox', 'Sposta in arrivo', Icons.archiveRestore(14)) : ''}
    ${cartella !== 'archivio' ? azione('archivio', 'Archivia', Icons.archive(14)) : ''}
    ${cartella !== 'cestino' ? azione('cestino', 'Elimina', Icons.trash(14)) : ''}
    ${cartella !== 'cestino' ? `<button type="button" class="btn btn-ghost btn-sm" onclick="markMailSpam()">È spam</button>` : ''}
    ${cartella === 'inbox' ? `<button type="button" class="btn btn-ghost btn-sm" onclick="markMailUnread()">Da leggere</button>` : ''}
    ${cartella === 'inbox' && ['risolta', 'risolvere', 'attesa'].includes(f.stato) ? `<button type="button" class="btn btn-ghost btn-sm" onclick="segnaMail('rispondere')">Da rispondere</button>` : ''}
    ${cartella === 'inbox' && f.stato !== 'attesa' ? `<button type="button" class="btn btn-ghost btn-sm" onclick="segnaMail('attesa')" title="Hai chiesto qualcosa al cliente: resta in Tutte come In attesa finché non riscrive">${Icons.clock(14)} <span>In attesa</span></button>` : ''}
    ${cartella === 'inbox' && f.stato !== 'risolvere' ? `<button type="button" class="btn btn-ghost btn-sm" onclick="segnaMail('risolvere')">Da risolvere</button>` : ''}
    ${cartella !== 'inbox' || f.stato === 'risolta' ? '' : `<button type="button" class="btn btn-ghost btn-sm" onclick="segnaMail('risolta')">${Icons.checkCircle('currentColor', 14)} <span>Risolto</span></button>`}`;
  const head = `
    <div class="mail-read-head">
      <button type="button" class="btn-icon mail-chiudi" onclick="closeMailThread()" aria-label="Chiudi la conversazione">${Icons.x()}</button>
      <div class="mail-read-title">
        <div class="mail-read-h2"><h2>${escapeHtml(f.oggetto || '(senza oggetto)')}</h2>${renderMailDdt()}</div>
        <span><i class="ctrl-dot" style="--m:${mailColore(f.casella_id)};" aria-hidden="true"></i>${escapeHtml(casella?.indirizzo || mailNomeCasella(f.casella_id))}${cartella && cartella !== 'inbox' ? ` · ${MAIL_CARTELLE[cartella]}` : ''}</span>
        ${f.stato === 'attesa' ? mailAttesaPill(f, true) : ''}
        ${c ? renderMailReadTags(f) : ''}
        ${c ? renderMailSpedizione(c, f) : ''}
      </div>
      <div class="mail-read-actions">${azioni}</div>
    </div>`;
  if (!c) { pane.innerHTML = head + `<div class="empty-list">Caricamento…</div>`; return; }

  const errore = c.messaggi.find(m => m.sposta_errore)?.sposta_errore;
  const inCorso = c.messaggi.some(m => m.in_spostamento);
  const avviso = errore ? `<div class="mail-warn">${escapeHtml(errore)}${inCorso ? '. Il gestionale riprova da solo.' : ''}</div>`
    : inCorso ? `<div class="mail-info">Spostamento sulla casella Aruba in corso.</div>` : '';

  const daRispondere = [...c.messaggi].reverse().find(m => m.direzione === 'in' && m.da_email);
  const taskAperti = c.tasks.filter(t => !['completato', 'non_completato'].includes(t.stato));
  const tasks = c.tasks.length ? `
    <div class="mail-tasks">
      ${c.tasks.map(t => `
        <span class="mail-task">
          <span class="td-tag" style="--c:${['completato', 'non_completato'].includes(t.stato) ? '#16a34a' : '#f59e0b'};">${MAIL_STATI_TASK[t.stato] || t.stato}</span>
          <span>${escapeHtml(t.titolo || 'Task')}${t.assegnato_a ? ` · ${escapeHtml(t.assegnato_a)}` : ' · coda comune'}</span>
          ${Nav.isAllowed('comunicazione') ? `<a class="ctrl-btn" href="${mailLinkTask(t.id)}" onclick="return mailApriTask(event, '${t.id}')">Apri task</a>` : ''}
        </span>`).join('')}
    </div>` : '';

  const bozzaCervello = taskAperti.find(t => t.bozza_risposta && !t.risposta_inviata_at)?.bozza_risposta;
  const ordini = MailBox.ordini.length ? `
    <div class="mail-ordini" role="group" aria-label="Ordine per i modelli">
      <span>Ordine per i modelli</span>
      ${MailBox.ordini.map(o => mailOrdineOpzione(o, MailBox.ordine?.id === o.id, 'pickReplyOrder')).join('')}
    </div>` : '';
  const risposta = daRispondere ? `
    <form class="mail-reply" onsubmit="event.preventDefault();sendMailReply()">
      <label for="mail-bozza">Rispondi a <strong>${escapeHtml(daRispondere.da_nome || daRispondere.da_email)}</strong>
        <span>${escapeHtml(mailConGls(daRispondere.da_email))}</span></label>
      ${mailModelliChips('useReplyTemplate')}
      ${ordini}
      ${bozzaCervello && MailBox.bozza === MailFirme.applica(bozzaCervello, f.casella_id) ? `<small class="mail-reply-note">Risposta suggerita dal cervello: controllala prima di inviare.</small>` : ''}
      ${MailBox.bozzaId ? `<small class="mail-reply-note">Bozza salvata${MailBozze.get(MailBox.bozzaId)?.mia === false ? ` di ${escapeHtml(MailBozze.get(MailBox.bozzaId).per)}` : ''}.</small>` : ''}
      <textarea id="mail-bozza" class="form-textarea" maxlength="20000" rows="9" placeholder="Scrivi la risposta…"
        oninput="MailBox.bozza=this.value">${escapeHtml(MailBox.bozza)}</textarea>
      ${mailFirmaImmagineNota(f.casella_id)}
      ${mailAllegatiHtml('risposta')}
      <div class="mail-reply-actions">
        ${mailNotaTaskInvio(taskAperti) || '<small>Parte da ' + escapeHtml(casella?.indirizzo || 'la casella del negozio') + ', con copia nella cartella Inviata.</small>'}
        ${MailBox.bozzaId ? `<button type="button" class="btn btn-ghost btn-sm" onclick="scartaMailBozzaRisposta()">Scarta bozza</button>` : ''}
        ${MailBox.ordini.some(o => (o.tracking || []).some(t => t.numero)) ? `<button type="button" class="btn btn-secondary btn-sm" onclick="apriSollecito()" ${MailBox.invio ? 'disabled' : ''} title="Controlla il ritardo e prepara il sollecito a GLS con la risposta al cliente">${Icons.truck(14)} Sollecito</button>` : ''}
        <button type="button" class="btn btn-secondary btn-sm" onclick="saveMailBozzaRisposta(this)" ${MailBox.invio ? 'disabled' : ''}>Salva bozza</button>
        <button type="submit" class="btn btn-primary btn-sm" id="mail-send" ${MailBox.invio ? 'disabled' : ''}>${Icons.reply(14)} ${MailBox.invio ? 'Invio…' : 'Invia risposta'}</button>
      </div>
    </form>` : '';

  pane.innerHTML = head + `
    <div class="mail-thread">
      ${avviso}
      ${tasks}
      ${c.messaggi.map((m, i) => renderMailMessage(m, i === c.messaggi.length - 1)).join('')}
      ${risposta}
    </div>`;
}

// La risposta dice che abbiamo sollecitato GLS: mail-send manda prima il sollecito a GLS
// (stessa regola di diceSollecito in supabase/functions/_shared/sollecito-testo.ts)
function diceSollecitoGls(testo) {
  return String(testo || '').split(/[.!?\n]+/).some(f => /\b(gls|corriere)\b/i.test(f)
    && /\b(abbiamo|ho|stiamo|sto)\b.*\bsollecit|\bsollecit(iamo|eremo|erò)(?![a-zà-ù])/i.test(f)
    && !/\bnon\s+(abbiamo|ho|stiamo|sto|sollecit)|\b(tuo|suo|vostro)\s+(\S+\s+)?sollecito/i.test(f));
}

// Secondo sollecito: mai in automatico (stessa regola di diceSecondo, _shared/sollecito-testo.ts)
function diceSecondoSollecito(testo) {
  return String(testo || '').split(/[.!?\n]+/).some(f => /\b(gls|corriere)\b/i.test(f)
    && /\b(secondo|nuovo|altro|ulteriore)\s+sollecito\b|\b(di nuovo|nuovamente|ancora)\b.*\bsollecit|\bsollecit\S*\s+(di nuovo|nuovamente|ancora)\b/i.test(f)
    && !/\bnon\s+(abbiamo|ho|stiamo|sto|sollecit)|\b(tuo|suo|vostro)\s+(\S+\s+)?sollecito/i.test(f));
}

// Cosa succede con GLS inviando la risposta, per la conferma: la mail a GLS non parte mai da sola
function notaSollecitoGls(testo) {
  return diceSecondoSollecito(testo) ? ' Dopo si apre il secondo sollecito a GLS, da mandare a mano.'
    : diceSollecitoGls(testo) ? ' Dopo si apre il sollecito a GLS, da mandare a mano.' : '';
}

// Risposta partita: si apre la bozza del sollecito a GLS, pronta da controllare e inviare
async function apriSecondoSollecito(data) {
  const id = data.sollecito_gls?.bozze?.[0]?.bozza;
  if (!id) return;
  try {
    if (!MailBox.caselle.length) await MailBox.loadCaselle();
    if (!MailFirme.caricate) await MailFirme.load();
    await MailBozze.load();
    if (MailBozze.get(id)) return openMailBozza(id);
  } catch { /* resta in Bozze */ }
  showToast('Il sollecito a GLS è in Brand → T&C Factory → Mail → Bozze', 'error');
}

// Cosa succede ai task della conversazione inviando la risposta: si completano tutti,
// tranne i tipi in cui rispondere non basta (task_tipi.chiude_con_risposta), che restano aperti
function mailNotaTaskInvio(taskAperti) {
  const daFare = taskAperti.filter(t => !t.risposta_inviata_at);
  if (!daFare.length) return '';
  const chiusi = daFare.filter(t => t.chiude_con_risposta !== false);
  const aperti = daFare.filter(t => t.chiude_con_risposta === false);
  const parti = [];
  if (chiusi.length) parti.push(chiusi.length === 1 ? 'il task collegato viene completato' : `i ${chiusi.length} task collegati vengono completati`);
  if (aperti.length) parti.push(`${aperti.length === 1 ? 'resta aperto' : 'restano aperti'} ${[...new Set(aperti.map(t => t.tipo || 'task'))].map(n => `«${escapeHtml(n)}»`).join(', ')} finché il lavoro non è fatto`);
  return `<small>Inviando, ${parti.join('; ')}.</small>`;
}

// Link diretto al task in Brand → Da fare del suo negozio, già aperto (vedi openComunicazionePage)
const mailLinkTask = (id) => `#/comunicazione/task/${encodeURIComponent(id)}`;

// Dalla mail il task si apre nel suo popup, senza lasciare la conversazione (il link resta per aprirlo in un'altra scheda)
function mailApriTask(e, id) {
  if (e.metaKey || e.ctrlKey || e.shiftKey) return true;
  e.preventDefault();
  (async () => {
    if (!Ctrl.loaded) await Ctrl.load();
    if (await apriTaskDaLink(id)) openTaskDetail(id);
  })().catch(err => showToast(err.message, 'error'));
  return false;
}

// Task cambiato dal popup (svincolo mandato, completato…): la conversazione aperta si aggiorna sul posto,
// senza toccare la risposta che si sta scrivendo
async function mailAggiornaAperta() {
  const f = MailBox.aperto, c = MailBox.conversazione;
  if (!f || !c) return;
  const r = await MailBox._rpc('tc_mail_filo', { p_casella: f.casella_id, p_filo: f.filo }).catch(() => null);
  if (!r || MailBox.aperto !== f || MailBox.conversazione !== c) return;
  const nuova = { messaggi: r.messaggi || [], tasks: r.tasks || [] };
  if (JSON.stringify([nuova.messaggi, nuova.tasks]) === JSON.stringify([c.messaggi, c.tasks])) return;
  // Bozza del cervello già partita dal popup: non deve restare pronta per un secondo invio
  const daInviare = (t) => !['completato', 'non_completato'].includes(t.stato) && t.bozza_risposta && !t.risposta_inviata_at;
  const prima = c.tasks.find(daInviare)?.bozza_risposta;
  if (prima && !nuova.tasks.some(daInviare) && MailBox.bozza.trim() === MailFirme.applica(prima, f.casella_id).trim()) {
    MailBox.bozza = MailFirme.applica('', f.casella_id);
  }
  MailBox.conversazione = nuova;
  renderMailReaderKeepText();
  await MailBox.load();
  renderMailBoxes();
  renderMailList();
}

// Mail su una spedizione: in testa il link al task del pacco nel Centro di controllo.
// Prima il cliente da chiamare (fermo dopo uno svincolo), poi le istruzioni a GLS da mandare,
// poi un task aperto col tracking, poi l'ultimo.
// Con il solo tag Giacenza e nessun task, il link porta alla scheda Spedizioni.
function renderMailSpedizione(c, f) {
  if (!Nav.isAllowed('comunicazione')) return '';
  const aperto = (t) => !['completato', 'non_completato'].includes(t.stato);
  const sped = c.tasks.filter(t => t.tracking || t.svincolo || t.chiamare);
  const t = sped.find(t => aperto(t) && t.chiamare) || sped.find(t => aperto(t) && t.svincolo) || sped.find(aperto) || sped[sped.length - 1];
  if (!t) {
    const altro = renderMailTaskAperto(c);
    if (altro) return altro;
    if (!(f.tag || []).includes('giacenza') || !TCAuth.isAdmin()) return '';
    return `<a class="mail-sped" href="#/comunicazione/${mailBrand(f.casella_id)}/spedizioni">${Icons.truck(14)} Pacco in giacenza: apri le Spedizioni del negozio</a>`;
  }
  const cosa = !aperto(t) ? `Task ${(MAIL_STATI_TASK[t.stato] || t.stato).toLowerCase()}`
    : t.chiamare ? 'Chiamare il cliente: fermo di nuovo dopo lo svincolo, storico nel task'
    : t.svincolo ? 'Istruzioni GLS da mandare' : 'Spedizione da seguire';
  return `<a class="mail-sped${aperto(t) ? ' is-open' : ''}" href="${mailLinkTask(t.id)}" onclick="return mailApriTask(event, '${t.id}')">${Icons.truck(14)} ${cosa}${t.tracking ? ` · <span class="td-mono">${escapeHtml(t.tracking)}</span>` : ''}: apri il task</a>`;
}

// Task aperto che non riguarda una spedizione: link sempre in vista e, per il cambio
// d'indirizzo ancora da fare, il pulsante che lo scrive su Shopify
function renderMailTaskAperto(c) {
  const aperti = c.tasks.filter(t => !['completato', 'non_completato'].includes(t.stato));
  const t = aperti.find(t => t.indirizzo) || aperti[aperti.length - 1];
  if (!t) return '';
  const cambia = t.indirizzo && TCAuth.isAdmin()
    ? `<button type="button" class="mail-sped is-open" onclick="mailCambiaIndirizzo('${t.id}')">${Icons.edit(14)} Cambia indirizzo ${escapeHtml(t.indirizzo.numero)}</button>` : '';
  return `<span class="mail-task-azioni">${cambia}<a class="mail-sped" href="${mailLinkTask(t.id)}" onclick="return mailApriTask(event, '${t.id}')">Apri task</a></span>`;
}

// L'indirizzo dato dal cliente va nell'ordine su Shopify: finestra unica (js/cambia-indirizzo.js),
// a destra già compilato con quello che ha scritto il cliente
function mailIndNuovo(att, pro, tel) {
  const n = { ...att };
  const via = String(pro.via || '').trim();
  // Solo il civico: va in coda alla via che c'è già
  if (/^(\d+\s*[a-z]?(\/\s*\w+)?|snc)$/i.test(via)) n.via = `${String(att.via || '').replace(/[\s,]+\d+\s*[a-z]?(\/\s*\w+)?$/i, '').replace(/[\s,]+snc$/i, '')} ${via.toUpperCase()}`.trim();
  else if (via) n.via = via;
  if ((pro.presso || '').trim()) n.presso = pro.presso.trim();
  const altraCitta = (pro.cap && pro.cap !== att.cap) || (pro.citta && pro.citta.toLowerCase() !== String(att.citta || '').toLowerCase());
  if (altraCitta) { n.cap = pro.cap || ''; n.citta = pro.citta || ''; n.provincia = String(pro.provincia || '').toUpperCase(); }
  else if (pro.provincia && !att.provincia) n.provincia = pro.provincia.toUpperCase();   // stesso CAP e città: la provincia non cambia
  if (tel && String(tel).replace(/\D/g, '') !== String(att.telefono || '').replace(/\D/g, '')) n.telefono = tel;
  return n;
}

// Dalla conversazione aperta o dal tasto azione della riga (riga = la conversazione dell'elenco, con azione.indirizzo)
async function mailCambiaIndirizzo(taskId, riga = null) {
  const i = riga ? riga.azione?.indirizzo : MailBox.conversazione?.tasks.find(x => x.id === taskId)?.indirizzo;
  if (!i) return;
  const f = MailBox.aperto && (!riga || MailBox.chiave(MailBox.aperto) === MailBox.chiave(riga)) ? MailBox.aperto : null;
  // Se nella stessa mail chiede anche altro si vede nella finestra; la conferma dell'indirizzo parte da sola (cervello)
  const { data: tk } = await supabaseClient.from('tasks').select('analisi').eq('id', taskId).maybeSingle();
  apriCambiaIndirizzo({
    avviso: tk?.analisi?.altre_richieste ? `Il cliente chiede anche: ${tk.analisi.altre_richieste}` : '',
    fatto: `Indirizzo di ${i.numero} aggiornato: la conferma al cliente parte da sola entro 5 minuti`,
    ordineId: i.ordine_id, numero: i.numero, fonte: 'mail',
    nuovo: (att) => mailIndNuovo(att, i.proposto || {}, i.telefono),
    onFatto: async () => {
      // Indirizzo scritto su Shopify: il task lo sa e la mail si archivia da sola (trigger tasks_archivia_mail)
      await MailBox._rpc('tc_mail_indirizzo_applicato', { p_task: taskId }).catch(e => showToast(e.message, 'error'));
      if (f && MailBox.aperto === f) {
        const r = await MailBox._rpc('tc_mail_filo', { p_casella: f.casella_id, p_filo: f.filo });
        if (MailBox.aperto === f) { MailBox.conversazione.tasks = r.tasks || []; renderMailReader(); }
      }
      await Promise.all([MailBox.loadLista(), MailBox.loadCaselle()]).catch(() => {});
      renderMailBoxes();
      renderMailList();
      MailBox.loadBadge();
    },
  });
}

function renderMailMessage(m, ultimo) {
  const out = m.direzione === 'out';
  const chi = out ? (m.da_nome || m.da_email) : (m.da_nome || m.da_email || 'Mittente sconosciuto');
  const testo = m.testo
    ? escapeHtml(m.testo)
    : `<em class="mail-msg-none">${out ? 'Mail inviata dal programma di posta: il testo è nella cartella Inviata della casella.' : m.automatica ? 'Mail automatica: il testo non viene salvato.' : 'Mail senza testo.'}</em>`;
  const citato = (m.testo_citato || '').trim();
  return `
    <article class="mail-msg ${out ? 'is-out' : ''}" ${ultimo ? 'id="mail-last"' : ''}>
      <header class="mail-msg-head">
        <span class="user-avatar mail-msg-avatar" aria-hidden="true">${escapeHtml((chi || '?').trim().charAt(0).toUpperCase())}</span>
        <div>
          <strong>${escapeHtml(chi || '')}</strong>
          <span>${out ? `a ${escapeHtml(m.a || '')}` : escapeHtml(m.da_email || '')}</span>
        </div>
        <time datetime="${m.ricevuto_at}">${ctrlFmtQuando(m.ricevuto_at)}</time>
      </header>
      <div class="mail-msg-body">${testo}</div>
      ${citato ? `<details class="mail-msg-quote"><summary>Messaggio precedente citato</summary><div>${escapeHtml(citato)}</div></details>` : ''}
      ${(m.allegati || []).length ? `
        <div class="mail-msg-att">
          ${m.allegati.map((a, i) => `
            <span class="mail-att">
              <button type="button" class="mail-att-open" onclick="openMailAttachment('${m.id}', ${i}, false, this)" title="Apri">
                ${Icons.paperclip(12)} <span>${escapeHtml(a.nome || 'allegato')}</span>${a.dimensione ? ` <small>${mailFmtSize(a.dimensione)}</small>` : ''}
              </button>
              <button type="button" class="mail-att-dl" onclick="openMailAttachment('${m.id}', ${i}, true, this)" aria-label="Scarica ${escapeHtml(a.nome || 'allegato')}" title="Scarica">${Icons.download(13)}</button>
            </span>`).join('')}
        </div>` : ''}
    </article>`;
}

// rispondi: si apre già sulla risposta (tasto azione «Rispondi»)
async function openMailThread(i, rispondi = false) {
  const f = MailBox.fili[i];
  if (!f) return;
  await openMailFilo(f);
  if (!rispondi) return;
  const t = document.getElementById('mail-bozza');
  if (t) { t.scrollIntoView({ block: 'center' }); t.focus(); t.setSelectionRange(0, 0); }
}

async function openMailFilo(f) {
  const k = MailBox.chiave(f);
  MailBox.aperto = { casella_id: f.casella_id, filo: f.filo, oggetto: f.oggetto, tag: f.tag, stato: f.stato, motivo: f.motivo };
  MailBox.conversazione = null;
  MailBox.ordiniCitati = [];
  if (MailBox.bozzaDi !== k) {
    // Una bozza salvata della conversazione (la propria prima di quella di altri) riparte da dove era
    const salvata = MailBozze.diFilo(f.casella_id, f.filo);
    Object.assign(MailBox, { bozza: salvata?.testo || '', bozzaId: salvata?.id || null, bozzaDi: k, ordini: [], ordine: null });
    MailAllegati.risposta = [];
  }
  renderMailList();
  renderMailReader();
  try {
    const r = await MailBox._rpc('tc_mail_filo', { p_casella: f.casella_id, p_filo: f.filo });
    if (MailBox.chiave(MailBox.aperto) !== k) return;
    MailBox.conversazione = { messaggi: r.messaggi || [], tasks: r.tasks || [] };
    // La risposta parte dalla bozza del cervello (se c'è un task aperto) oppure dalla sola firma
    if (!MailBox.bozza.trim()) {
      const bozza = MailBox.conversazione.tasks.find(t => !['completato', 'non_completato'].includes(t.stato) && t.bozza_risposta && !t.risposta_inviata_at)?.bozza_risposta;
      MailBox.bozza = MailFirme.applica(bozza || '', f.casella_id);
    }
    if (f.non_lette) {
      f.non_lette = 0;
      const box = MailBox.caselle.find(c => c.id === f.casella_id);
      if (box) box.non_lette = Math.max(0, (box.non_lette || 0) - 1);
      Comun.badge = Math.max(0, Comun.badge - 1);
      renderSidebar();
      if (Nav.current === 'comunicazione') renderComNegozi();
      renderMailBoxes();
      renderMailList();
    }
    renderMailReader();
    document.getElementById('mail-last')?.scrollIntoView({ block: 'nearest' });
    loadReplyOrders(k);
    loadThreadOrders(k, f);
  } catch (e) {
    showToast(e.message, 'error');
    closeMailThread();
  }
}

// Ordini del cliente (per email) per riempire i modelli: si sceglie da solo il più recente
async function loadReplyOrders(k) {
  const c = MailBox.conversazione;
  const m = c && [...c.messaggi].reverse().find(x => x.direzione === 'in' && x.da_email);
  if (!m || MailBox.ordini.length) return;
  try {
    const r = await MailBox._rpc('tc_mail_ordini', { p_casella: MailBox.aperto.casella_id, p_cerca: m.da_email });
    if (MailBox.chiave(MailBox.aperto) !== k) return;
    MailBox.ordini = r.ordini || [];
    MailBox.ordine = MailBox.ordini[0] || null;
    if (MailBox.ordini.length) renderMailReaderKeepText();
  } catch { /* i modelli funzionano anche senza ordine */ }
}

// Numeri d'ordine citati nella conversazione: prima l'oggetto, poi i testi (dal più recente).
// Dal 2026-12-02 gli ordini hanno il prefisso del negozio (BJ-21188, CIC-7916): conta solo la parte numerica
function mailNumeriCitati(f, c) {
  const testi = [f.oggetto || '', ...[...(c?.messaggi || [])].reverse().map(m => m.testo || '')];
  const re = /(?:\bordin[ei]|\border|\bord\.)\s*(?:n\.?|nr\.?|numero|n°)?\s*#?\s*(\d{3,7})\b|#(\d{3,7})\b|\b[A-Z]{2,4}-(\d{3,7})\b/gi;
  const numeri = [];
  for (const t of testi) {
    for (const x of t.matchAll(re)) {
      const n = x[1] || x[2] || x[3];
      if (!numeri.includes(n)) numeri.push(n);
      if (numeri.length >= 3) return numeri;
    }
  }
  return numeri;
}

// Ordini del negozio della casella che corrispondono ai numeri citati: accanto al titolo compare il tasto DDT
async function loadThreadOrders(k, f) {
  const numeri = mailNumeriCitati(f, MailBox.conversazione);
  if (!numeri.length) return;
  try {
    const risultati = await Promise.all(numeri.map(n =>
      MailBox._rpc('tc_mail_ordini', { p_casella: f.casella_id, p_cerca: n }).catch(() => ({ ordini: [] }))));
    if (MailBox.chiave(MailBox.aperto) !== k) return;
    MailBox.ordiniCitati = numeri.map((n, i) => (risultati[i].ordini || []).find(o => String(o.numero || '').replace(/^(#|[A-Za-z]+-)/, '') === n)).filter(Boolean);
    if (MailBox.ordiniCitati.length) renderMailReaderKeepText();
  } catch { /* senza ordine niente tasto DDT */ }
}

// Per ogni ordine: DDT e, se è partito, i tracking cliccabili (pagina del corriere)
// Merce sbagliata, difettosa o da cambiare e pacco già partito: anche «Exchange» (js/rinvio.js).
// Se il cliente non cita il numero, vale l'ordine della riga dell'elenco
function renderMailDdt() {
  const rinvio = rinvioServe(MailBox.aperto, MailBox.conversazione);
  const ordini = MailBox.ordiniCitati.length || !rinvio || !MailBox.aperto?.ordine ? MailBox.ordiniCitati : [MailBox.aperto.ordine];
  return ordini.map(o => {
    const tracking = (o.tracking || []).filter(t => t.numero || t.url).map(t => {
      const url = t.url || (/gls/i.test(t.corriere || '') && t.numero ? glsUrl(t.numero) : '');
      const testo = `${Icons.truck(13)} <span class="td-mono">${escapeHtml(t.numero || 'Tracking')}</span>`;
      return url
        ? `<a class="mail-track" href="${escapeHtml(url)}" target="_blank" rel="noopener" title="Tracking ${escapeHtml(t.corriere || '')}">${testo}</a>`
        : `<span class="mail-track" title="${escapeHtml(t.corriere || '')}">${testo}</span>`;
    }).join('');
    const numero = mailLinkOrdine(o);
    return `<span class="mail-ddt-gruppo">
      ${numero}<button type="button" class="btn btn-primary btn-sm mail-ddt" onclick="apriDdt('${o.id}')" title="Apri il DDT dell'ordine ${escapeHtml(o.numero)}">DDT</button>${rinvio && (o.tracking || []).length ? `<button type="button" class="btn btn-primary btn-sm mail-ddt" onclick="apriRinvio('${o.id}')" title="Anteprima dell'ordine ${escapeHtml(o.numero)} con segnato l'articolo da rinviare">Exchange</button>` : ''}${tracking}
    </span>`;
  }).join('');
}

// Ridisegna la conversazione senza perdere il punto in cui si sta scrivendo
function renderMailReaderKeepText() {
  const t = document.getElementById('mail-bozza');
  const sel = t && document.activeElement === t ? [t.selectionStart, t.selectionEnd] : null;
  const scroll = document.querySelector('.mail-thread')?.scrollTop;
  renderMailReader();
  const th = document.querySelector('.mail-thread');
  if (th && scroll != null) th.scrollTop = scroll;
  if (sel) { const n = document.getElementById('mail-bozza'); n.focus(); n.setSelectionRange(...sel); }
}

function pickReplyOrder(id) {
  MailBox.ordine = MailBox.ordini.find(o => o.id === id) || null;
  renderMailReaderKeepText();
}

async function useReplyTemplate(id) {
  const mod = MailModelli.get(id);
  const c = MailBox.conversazione;
  if (!mod || !c) return;
  const m = [...c.messaggi].reverse().find(x => x.direzione === 'in' && x.da_email);
  const vecchia = (MailBox.bozza || '').trim();
  if (vecchia && vecchia !== MailFirme.di(MailBox.aperto.casella_id) && !(await uiConfirm('Sostituire il testo già scritto con il modello?', { ok: 'Sostituisci' }))) return;
  const dati = mailDati(MailBox.ordine, MailBox.aperto.casella_id, m?.da_nome);
  MailBox.bozza = MailFirme.applica(mailRiempi(mod.testo, dati), MailBox.aperto.casella_id);
  renderMailReaderKeepText();
  const t = document.getElementById('mail-bozza');
  if (t) { t.focus(); t.setSelectionRange(0, 0); t.scrollTop = 0; }
}

function closeMailThread() {
  MailBox.aperto = null;
  MailBox.conversazione = null;
  renderMailList();
  renderMailReader();
}

async function markMailUnread() {
  const a = MailBox.aperto;
  if (!a) return;
  try {
    await MailBox._rpc('tc_mail_da_leggere', { p_casella: a.casella_id, p_filo: a.filo });
    const f = MailBox.fili.find(x => MailBox.chiave(x) === MailBox.chiave(a));
    if (f) f.non_lette = Math.max(1, f.non_lette || 0);   // il pallino torna subito, anche se l'elenco arriva dopo
    closeMailThread();
    await MailBox.load();
    renderMailBoxes();
    renderMailList();
    MailBox.loadBadge();
  } catch (e) { showToast(e.message, 'error'); }
}

// Correzione a mano del giudizio: vale finché non arriva un messaggio nuovo («Da risolvere» finché non la toglie qualcuno)
async function segnaMail(stato) {
  const a = MailBox.aperto;
  if (!a) return;
  try {
    await MailBox._rpc('tc_mail_segna', { p_casella: a.casella_id, p_filo: a.filo, p_stato: stato });
    showToast({ risolta: 'Archiviata', risolvere: 'Spostata in Da risolvere', attesa: 'In attesa del cliente' }[stato] || 'Spostata in Da rispondere');
    a.stato = stato;
    if (stato === 'risolta' || MailBox.vista === 'archiviati') closeMailThread();
    await Promise.all([MailBox.loadLista(), MailBox.loadCaselle()]);
    renderMailBoxes();
    renderMailList();
    if (MailBox.aperto) renderMailReaderKeepText();
    MailBox.loadBadge();
  } catch (e) { showToast(e.message, 'error'); }
}

async function moveMailThread(dest) {
  const a = MailBox.aperto;
  if (!a) return;
  try {
    await MailBox._rpc('tc_mail_sposta', { p_casella: a.casella_id, p_filo: a.filo, p_dest: dest });
    MailBox.spostaSuAruba(a.casella_id);
    showToast(dest === 'inbox' ? 'Spostata in arrivo' : dest === 'archivio' ? 'Archiviata' : 'Spostata nel cestino');
    await afterMailMove();
  } catch (e) { showToast(e.message, 'error'); }
}

async function markMailSpam() {
  const a = MailBox.aperto;
  const m = MailBox.conversazione && [...MailBox.conversazione.messaggi].reverse().find(x => x.direzione === 'in' && x.da_email);
  if (!a) return;
  if (!(await uiConfirm(`Segnare come spam${m ? ` ${m.da_email}` : ''}? La conversazione va nel cestino, i task aperti spariscono e le prossime mail di questo mittente verranno scartate.`, { ok: 'Segna come spam' }))) return;
  try {
    await MailBox._rpc('tc_mail_spam', { p_casella: a.casella_id, p_filo: a.filo });
    MailBox.spostaSuAruba(a.casella_id);
    showToast('Segnata come spam');
    if (window.Ctrl?.loadBadge) Ctrl.loadBadge();
    await afterMailMove();
  } catch (e) { showToast(e.message, 'error'); }
}

async function afterMailMove() {
  closeMailThread();
  try { await Promise.all([MailBox.loadCaselle(), MailBox.loadLista()]); } catch { /* resta l'elenco di prima */ }
  renderMailBoxes();
  renderMailList();
  MailBox.loadBadge();
}

// Tipo vero del file: molti programmi mandano foto e PDF come «application/octet-stream», conta l'estensione
const MAIL_TIPI = { jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', pdf: 'application/pdf', txt: 'text/plain' };
function mailTipoAllegato(a) {
  const t = String(a.tipo || '').toLowerCase();
  return Object.values(MAIL_TIPI).includes(t) ? t : MAIL_TIPI[String(a.nome || '').split('.').pop().toLowerCase()] || t || 'application/octet-stream';
}

// Foto e PDF arrivati senza tipo né estensione: si riconoscono dai primi byte del file
async function mailTipoDaiByte(blob) {
  const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const t = String.fromCharCode(...b);
  return t.startsWith('\x89PNG') ? 'image/png' : t.startsWith('\xff\xd8\xff') ? 'image/jpeg' : t.startsWith('GIF8') ? 'image/gif'
    : t.startsWith('%PDF') ? 'application/pdf' : t.startsWith('RIFF') && t.slice(8) === 'WEBP' ? 'image/webp' : null;
}

// Allegato scaricato al momento dalla casella: si apre in una scheda nuova (immagini, PDF, testo) o si salva
async function openMailAttachment(mailId, indice, scarica, btn) {
  const m = MailBox.conversazione?.messaggi.find(x => x.id === mailId);
  const a = m?.allegati?.[indice];
  if (!a) return;
  let tipo = mailTipoAllegato(a);
  const ignoto = tipo === 'application/octet-stream' && !/\.[a-z0-9]{1,5}$/i.test(a.nome || '');
  const apribile = ignoto || Object.values(MAIL_TIPI).includes(tipo);   // il resto (HEIC, SVG, Word…) si scarica
  // La scheda si apre subito, prima dell'attesa: dopo, il browser la bloccherebbe come popup
  let scheda = !scarica && apribile ? window.open('', '_blank') : null;
  if (scheda) scheda.document.write(`<p style="font-family:sans-serif;padding:24px">Apertura di ${escapeHtml(a.nome || 'allegato')}…</p>`);
  const wrap = btn?.closest('.mail-att');
  wrap?.classList.add('is-loading');
  try {
    const { data, error } = await supabaseClient.functions.invoke('mail-azioni', { body: { azione: 'allegato', mail_id: mailId, indice, nome: a.nome || null } });
    if (error) {
      const dett = await error.context?.json?.().catch(() => null);
      throw new Error(dett?.error || 'Allegato non disponibile');
    }
    let nome = a.nome || 'allegato';
    if (ignoto) {
      const vero = await mailTipoDaiByte(new Blob([data]));
      if (vero) { tipo = vero; nome += `.${Object.keys(MAIL_TIPI).find(k => MAIL_TIPI[k] === vero)}`; }
      else { scheda?.close(); scheda = null; }   // non si può mostrare: si scarica
    }
    const blob = new Blob([data], { type: tipo });
    const url = URL.createObjectURL(blob);
    if (scheda) scheda.location.href = url;
    else {
      const link = Object.assign(document.createElement('a'), { href: url, download: nome });
      document.body.appendChild(link); link.click(); link.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    scheda?.close();
    showToast(e.message, 'error');
  } finally {
    wrap?.classList.remove('is-loading');
  }
}

// ── Allegati in uscita: 'risposta' (conversazione aperta) e 'nuova' (Nuova mail) ──
const MAIL_ALLEGATI_MAX = 10;
const MAIL_ALLEGATI_BYTE = 10 * 1024 * 1024;   // come mail-send
const MailAllegati = { risposta: [], nuova: [] };

function mailAllegatiHtml(dove) {
  const lista = MailAllegati[dove];
  const totale = lista.reduce((t, f) => t + f.size, 0);
  return `
    <div class="mail-allega" id="mail-allega-${dove}">
      ${lista.map((f, i) => `
        <span class="mail-att">
          <span class="mail-att-open">${Icons.paperclip(12)} <span>${escapeHtml(f.name)}</span> <small>${mailFmtSize(f.size)}</small></span>
          <button type="button" class="mail-att-dl" onclick="removeMailAllegato('${dove}', ${i})" aria-label="Togli ${escapeHtml(f.name)}" title="Togli">${Icons.x(12)}</button>
        </span>`).join('')}
      <input type="file" id="mail-allega-input-${dove}" multiple hidden onchange="addMailAllegati('${dove}', this)">
      <button type="button" class="btn btn-secondary btn-sm" onclick="document.getElementById('mail-allega-input-${dove}').click()" ${lista.length >= MAIL_ALLEGATI_MAX ? 'disabled' : ''}>${Icons.paperclip(14)} Allega file</button>
      ${lista.length ? `<small class="mail-form-opt">${mailFmtSize(totale)} di 10 MB</small>` : ''}
    </div>`;
}

function renderMailAllegati(dove) {
  const box = document.getElementById(`mail-allega-${dove}`);
  if (box) box.outerHTML = mailAllegatiHtml(dove);
}

function addMailAllegati(dove, input) {
  const lista = MailAllegati[dove];
  for (const f of input.files || []) {
    if (lista.length >= MAIL_ALLEGATI_MAX) { showToast(`Al massimo ${MAIL_ALLEGATI_MAX} allegati`, 'error'); break; }
    if (!f.size) { showToast(`Il file ${f.name} è vuoto`, 'error'); continue; }
    if (lista.reduce((t, x) => t + x.size, 0) + f.size > MAIL_ALLEGATI_BYTE) { showToast(`${f.name}: si supererebbero i 10 MB in tutto`, 'error'); continue; }
    if (!lista.some(x => x.name === f.name && x.size === f.size)) lista.push(f);
  }
  input.value = '';
  renderMailAllegati(dove);
}

function removeMailAllegato(dove, i) {
  MailAllegati[dove].splice(i, 1);
  renderMailAllegati(dove);
}

// Per mail-send: [{ nome, tipo, base64 }]
function mailAllegatiBase64(dove) {
  return Promise.all(MailAllegati[dove].map(f => new Promise((ok, ko) => {
    const r = new FileReader();
    r.onload = () => ok({ nome: f.name, tipo: f.type || '', base64: String(r.result).split(',')[1] || '' });
    r.onerror = () => ko(new Error(`File non leggibile: ${f.name}`));
    r.readAsDataURL(f);
  })));
}

async function sendMailReply() {
  const testo = (MailBox.bozza || '').trim();
  const c = MailBox.conversazione;
  const m = c && [...c.messaggi].reverse().find(x => x.direzione === 'in' && x.da_email);
  if (!m) return;
  if (!testo || testo === MailFirme.di(MailBox.aperto.casella_id)) { showToast('Scrivi la risposta', 'error'); document.getElementById('mail-bozza')?.focus(); return; }
  const casella = mailCasella(MailBox.aperto.casella_id);
  const nAll = MailAllegati.risposta.length;
  if (!(await uiConfirm(`Inviare la risposta a ${mailConGls(m.da_email).replace(', ', ' e a ')}${casella ? ` da ${casella.indirizzo}` : ''}${nAll ? ` con ${nAll === 1 ? '1 allegato' : `${nAll} allegati`}` : ''}?${notaSollecitoGls(testo)}`, { ok: 'Invia' }))) return;

  const k = MailBox.chiave(MailBox.aperto);
  MailBox.invio = true;
  renderMailReaderKeepText();
  try {
    const allegati = await mailAllegatiBase64('risposta');
    const { data, error } = await supabaseClient.functions.invoke('mail-send', { body: { mail_id: m.id, testo, allegati } });
    if (error) {
      const dett = await error.context?.json?.().catch(() => null);
      throw new Error(dett?.error || error.message || 'Invio non riuscito');
    }
    if (!data?.success) throw new Error(data?.error || 'Invio non riuscito');
    showToast(`Risposta inviata${data.copia_in_inviata !== false ? '' : ' (copia in Inviata non riuscita)'}`);
    await mailDopoRisposta(data, k);
  } catch (e) {
    MailBox.invio = false;
    renderMailReaderKeepText();
    showToast(e.message, 'error');
  }
}

// Risposta partita (dal riquadro o dal sollecito): bozza e allegati via, elenco e conversazione aggiornati
async function mailDopoRisposta(data, k) {
  if (MailBox.bozzaId) {
    await supabaseClient.rpc('tc_mail_bozza_scarta', { p_id: MailBox.bozzaId }).catch(() => {});
    MailBox.bozzaId = null;
    await MailBozze.load();
  }
  MailBox.bozza = '';
  MailAllegati.risposta = [];
  MailBox.invio = false;
  if (data.task_completati && window.Ctrl?.loadBadge) Ctrl.loadBadge();
  // La mail risposta passa da sola in «In attesa» o «Risolte»: elenco e numeri subito, senza aspettare il giro dopo
  await Promise.all([MailBox.loadLista(), MailBox.loadCaselle().catch(() => {})]);
  renderMailBoxes();
  renderMailList();
  MailBox.loadBadge();
  // Riapre la stessa conversazione, ora con la risposta
  const i = MailBox.fili.findIndex(f => MailBox.chiave(f) === k);
  if (i >= 0) openMailThread(i); else { MailBox.bozzaDi = null; closeMailThread(); }
  apriSecondoSollecito(data);
}

// ─────────────────────────────────────────────
// SOLLECITO A GLS (tasto «Sollecito» nella risposta)
// Il gestionale controlla se la consegna è in ritardo e prepara la mail a GLS e la risposta al cliente.
// Non parte niente da solo: con «Invia sollecito» parte prima GLS, poi la risposta (mail-send, fase 'invia').
// ─────────────────────────────────────────────

const MailSollecito = { dati: null, mailId: null, k: null, invio: false };

async function mailInvocaSend(body) {
  const { data, error } = await supabaseClient.functions.invoke('mail-send', { body });
  if (error) {
    const dett = await error.context?.json?.().catch(() => null);
    throw new Error(dett?.error || error.message || 'Richiesta non riuscita');
  }
  if (!data?.success) throw new Error(data?.error || 'Richiesta non riuscita');
  return data;
}

async function apriSollecito() {
  const c = MailBox.conversazione;
  const m = c && [...c.messaggi].reverse().find(x => x.direzione === 'in' && x.da_email);
  if (!m) return;
  const conTracking = MailBox.ordini.filter(o => (o.tracking || []).some(t => t.numero));
  const ordine = conTracking.find(o => o.id === MailBox.ordine?.id) || conTracking[0];
  const modal = document.getElementById('mail-modal');
  modal.innerHTML = `<div class="modal mail-dialog mail-sollecito" role="dialog" aria-modal="true" aria-labelledby="ms-title">
      <div class="modal-header"><h2 id="ms-title">Sollecito a GLS</h2>
        <button class="btn-icon" onclick="closeModal('mail-modal')" aria-label="Chiudi">${Icons.x()}</button></div>
      <div class="modal-body"><div class="empty-list">Controllo la spedizione${ordine ? ` di ${escapeHtml(ordine.numero)}` : ''}…</div></div></div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal && !MailSollecito.invio) closeModal('mail-modal'); };
  Object.assign(MailSollecito, { dati: null, mailId: m.id, k: MailBox.chiave(MailBox.aperto), invio: false });
  try {
    if (!MailFirme.caricate) await MailFirme.load().catch(() => {});
    const d = await mailInvocaSend({ sollecito: { fase: 'prepara', mail_id: m.id, ordine_id: ordine?.id || null } });
    if (MailSollecito.mailId !== m.id) return;
    MailSollecito.dati = d;
    renderSollecito(m);
  } catch (e) {
    modal.querySelector('.modal-body').innerHTML = `<div class="mail-warn">${escapeHtml(e.message)}</div>
      <div class="mail-form-actions"><button type="button" class="btn btn-secondary" onclick="closeModal('mail-modal')">Chiudi</button></div>`;
  }
}

function renderSollecito(m) {
  const d = MailSollecito.dati, v = d.verifica;
  const casella = MailBox.aperto?.casella_id;
  // Testo già scritto nel riquadro (oltre a saluto e firma): resta quello, altrimenti la risposta preparata
  const firma = MailFirme.di(casella);
  const scritto = (MailBox.bozza || '').replace(firma, '').trim();
  const cliente = scritto.length > 60 ? MailBox.bozza.trim() : MailFirme.applica(d.cliente.testo, casella);
  const stato = v.consegnata
    ? `<div class="mail-warn ms-verifica"><strong>Risulta consegnata.</strong> ${escapeHtml(v.riepilogo)}</div>`
    : v.ritardo
      ? `<div class="mail-warn ms-verifica"><strong>In ritardo</strong> · ${escapeHtml(d.tracking)}<ul>${v.motivi.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul><small>${escapeHtml(v.riepilogo)}</small></div>`
      : `<div class="mail-info ms-verifica"><strong>Non risulta in ritardo</strong> · ${escapeHtml(d.tracking)}<br>${escapeHtml(v.riepilogo)}</div>`;
  const precedente = d.secondo ? `<div class="mail-info">A GLS abbiamo già scritto il ${escapeHtml(d.scritto_il || '')}: questo è il <strong>secondo sollecito</strong>.${d.risposta_gls ? ` Ultima risposta di GLS (${escapeHtml(d.risposta_gls.il)}): «${escapeHtml(d.risposta_gls.testo)}»` : ' GLS non ha ancora risposto.'}</div>` : '';
  const pronto = v.ritardo && !v.consegnata;
  document.querySelector('#mail-modal .modal-body').outerHTML = `
    <form class="modal-body mail-form" onsubmit="event.preventDefault();inviaSollecito()">
      ${stato}
      ${precedente}
      <section class="ms-box">
        <h3>Mail a GLS <span>da riccardo@tcfactory.it a ${escapeHtml(mailConGls(d.gls.a))}</span></h3>
        <div class="form-group"><label class="form-label" for="ms-oggetto">Oggetto</label>
          <input id="ms-oggetto" type="text" class="form-input" required maxlength="200" value="${escapeHtml(d.gls.oggetto)}"></div>
        <div class="form-group"><label class="form-label" for="ms-gls">Testo</label>
          <textarea id="ms-gls" class="form-textarea" rows="12" maxlength="20000" required>${escapeHtml(MailFirme.applica(d.gls.testo, d.gls.casella))}</textarea></div>
      </section>
      <section class="ms-box">
        <h3>Risposta a ${escapeHtml(m.da_nome || m.da_email)} <span>parte subito dopo il sollecito, nella stessa conversazione</span></h3>
        <textarea id="ms-cliente" class="form-textarea" rows="9" maxlength="20000" required aria-label="Risposta al cliente">${escapeHtml(cliente)}</textarea>
      </section>
      <div class="mail-form-actions">
        <small>Non parte niente finché non premi il tasto. Prima GLS, poi il cliente.</small>
        <button type="button" class="btn btn-secondary" onclick="closeModal('mail-modal')">Annulla</button>
        <button type="submit" class="btn btn-primary" id="ms-invia">${Icons.reply(14)} ${pronto ? 'Invia sollecito e risposta' : 'Invia comunque'}</button>
      </div>
    </form>`;
}

async function inviaSollecito() {
  const d = MailSollecito.dati;
  if (!d || MailSollecito.invio) return;
  const oggetto = document.getElementById('ms-oggetto').value.trim();
  const testoGls = document.getElementById('ms-gls').value.trim();
  const testo = document.getElementById('ms-cliente').value.trim();
  if (!oggetto || !testoGls || !testo) { showToast('Compila la mail a GLS e la risposta al cliente', 'error'); return; }
  const btn = document.getElementById('ms-invia');
  MailSollecito.invio = true;
  btn.disabled = true; btn.textContent = 'Invio…';
  try {
    const data = await mailInvocaSend({ sollecito: { fase: 'invia', mail_id: MailSollecito.mailId, ordine_id: d.ordine.id, oggetto, testo_gls: testoGls }, testo });
    MailSollecito.invio = false;
    closeModal('mail-modal');
    showToast(`Sollecito inviato a GLS e risposta inviata al cliente${data.copia_in_inviata !== false ? '' : ' (copia in Inviata non riuscita)'}`);
    await mailDopoRisposta(data, MailSollecito.k).catch(() => {});
  } catch (e) {
    MailSollecito.invio = false;
    btn.disabled = false; btn.innerHTML = `${Icons.reply(14)} Riprova`;
    // GLS partita ma il cliente no: il testo resta nel riquadro della risposta, da rimandare con «Invia risposta»
    if (/^Sollecito a GLS inviato/.test(e.message)) {
      MailBox.bozza = testo;
      closeModal('mail-modal');
      renderMailReaderKeepText();
      uiAlert(`${e.message}. La risposta è nel riquadro: inviala con «Invia risposta».`);
    } else showToast(e.message, 'error');
  }
}

// ─────────────────────────────────────────────
// MAIL NUOVA
// ─────────────────────────────────────────────

const MailNuova = { casella: null, ordini: [], ordine: null, cerca: '', modello: null, richiesta: null, bozza: null, _timer: null };   // richiesta: ordine di cui si chiedono i dati mancanti; bozza: id in mail_bozze

// Ogni mail a GLS va anche a lei: la aggiunge mail-send (_shared/mail.ts). Qui si vedono sempre tutti e due gli
// indirizzi (elenco bozze, campo A, risposta, conferma); nel database e a mail-send va solo il primo
const GLS_SEMPRE = 'gessica.bartoli@gls-italy.com';
const mailSoloPrimo = (a) => {
  const tutti = (a || '').split(',').map(x => x.trim()).filter(Boolean);
  const altri = tutti.filter(x => x.toLowerCase() !== GLS_SEMPRE);
  return altri.length && altri.every(x => /@gls-italy\.com$/i.test(x)) ? altri.join(', ') : tutti.join(', ');
};
const mailConGls = (a) => {
  const primo = mailSoloPrimo(a);
  return /@gls-italy\.com$/i.test(primo) && primo.toLowerCase() !== GLS_SEMPRE ? `${primo}, ${GLS_SEMPRE}` : primo;
};
// Campo A della mail nuova: con GLS mostra i due indirizzi, su tutta la riga così si leggono interi
function mostraDestinatari() {
  const el = document.getElementById('mc-a');
  if (!el) return;
  el.value = mailConGls(el.value);
  el.closest('.form-group').classList.toggle('mc-a-largo', el.value.includes(','));
}

// ── Bozze preparate per la persona collegata (mail_bozze): si controllano e si inviano da "Nuova mail" ──
// Suggerimenti del campo A: indirizzi già usati (ricevute e inviate), si completa l'ultimo dopo la virgola
const MailRubrica = { lista: [], scelto: -1, _timer: null, _q: '' };
function suggerisciDestinatari(v) {
  const q = (v || '').split(',').pop().trim();
  MailRubrica._q = q;
  clearTimeout(MailRubrica._timer);
  if (q.length < 2) { chiudiDestinatari(); return; }
  MailRubrica._timer = setTimeout(async () => {
    try {
      const r = await MailBox._rpc('tc_mail_rubrica', { p_cerca: q });
      if (q !== MailRubrica._q) return;
      const gia = (document.getElementById('mc-a')?.value || '').toLowerCase().split(',').map(x => x.trim());
      MailRubrica.lista = (r.indirizzi || []).filter(x => !gia.slice(0, -1).includes(x.email));
      MailRubrica.scelto = MailRubrica.lista.length ? 0 : -1;
      renderDestinatari();
    } catch (e) { console.error('Rubrica', e); }
  }, 200);
}
function renderDestinatari() {
  const box = document.getElementById('mc-a-sugg'), inp = document.getElementById('mc-a');
  if (!box) return;
  const l = MailRubrica.lista;
  box.hidden = !l.length;
  inp?.setAttribute('aria-expanded', String(!!l.length));
  box.innerHTML = l.map((x, i) => `<button type="button" role="option" aria-selected="${i === MailRubrica.scelto}" class="mail-sugg-row ${i === MailRubrica.scelto ? 'is-on' : ''}"
      onmousedown="event.preventDefault();sceltaDestinatario(${i})">
      <strong>${escapeHtml(x.nome || x.email)}</strong>${x.nome ? `<span>${escapeHtml(x.email)}</span>` : ''}</button>`).join('');
}
function chiudiDestinatari() {
  MailRubrica.lista = []; MailRubrica.scelto = -1;
  renderDestinatari();
}
function tastiDestinatari(e) {
  const l = MailRubrica.lista;
  if (!l.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    MailRubrica.scelto = (MailRubrica.scelto + (e.key === 'ArrowDown' ? 1 : -1) + l.length) % l.length;
    renderDestinatari();
  } else if ((e.key === 'Enter' || e.key === 'Tab') && MailRubrica.scelto >= 0) {
    e.preventDefault();
    sceltaDestinatario(MailRubrica.scelto);
  } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); chiudiDestinatari(); }
}
function sceltaDestinatario(i) {
  const x = MailRubrica.lista[i], inp = document.getElementById('mc-a');
  if (!x || !inp) return;
  const prima = inp.value.split(',').slice(0, -1).map(s => s.trim()).filter(Boolean);
  inp.value = [...prima, x.email].join(', ');
  mostraDestinatari();
  const nome = document.getElementById('mc-a-nome');
  if (nome && !nome.value.trim() && !prima.length && x.nome && !/@gls-italy\.com$/i.test(x.email)) nome.value = x.nome;
  chiudiDestinatari();
  inp.focus();
}

const MailBozze = {
  lista: [],
  async load() {
    if (!Nav.isAllowed('comunicazione')) return;
    const { data, error } = await supabaseClient.rpc('tc_mail_bozze');
    this.lista = !error && data?.success ? data.bozze || [] : [];
    renderMailBozzeN();
  },
  get(id) { return this.lista.find(b => b.id === id); },
  diFilo(casella, filo) {
    const qui = this.lista.filter(b => b.filo === filo && b.casella_id === casella);
    return qui.find(b => b.mia) || qui[0] || null;
  },
};
window.MailBozze = MailBozze;

// Bozze delle caselle che si stanno guardando: il numero sulla scheda e l'elenco partono dalle stesse
function mailBozzeQui() {
  const caselle = MailBox.casella ? [MailBox.casella] : MailBox.gruppo;
  return MailBozze.lista.filter(b => !caselle || caselle.includes(b.casella_id));
}

// Numero di bozze sulla scheda Bozze
function renderMailBozzeN() {
  const n = document.querySelector('.mail-list-head [data-vista="bozze"] .mail-bozze-n');
  if (!n) return;
  const quante = mailBozzeQui().length;
  n.textContent = quante;
  n.hidden = !quante;
}

// Scheda Bozze: mail nuove e risposte salvate (e quelle preparate per te), filtrate per casella e ricerca
function renderMailBozzeList(list) {
  const q = MailBox.cerca.toLowerCase();
  const bozze = mailBozzeQui().filter(b => !q || [b.a, b.a_nome, b.oggetto, b.testo].some(x => (x || '').toLowerCase().includes(q)));
  if (!bozze.length) { list.innerHTML = `<div class="empty-list">${q ? 'Nessuna bozza trovata.' : 'Nessuna bozza.'}</div>`; return; }
  const aperto = MailBox.chiave(MailBox.aperto);
  const tutte = !MailBox.casella && !MailBox.gruppo;
  list.innerHTML = bozze.map(b => {
    const on = b.filo && `${b.casella_id}|${b.filo}` === aperto;
    const chi = mailConGls(b.a).includes(',') ? mailConGls(b.a) : (b.a_nome || b.a || 'Senza destinatario');
    const anteprima = (b.testo || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    return `
    <button type="button" class="mail-row ${on ? 'is-open' : ''}" onclick="openMailBozza('${b.id}')" ${on ? 'aria-current="true"' : ''}>
      <span class="mail-row-top">
        ${tutte ? `<i class="ctrl-dot" style="--m:${mailColore(b.casella_id)};" title="${escapeHtml(mailNomeCasella(b.casella_id))}" aria-label="${escapeHtml(mailNomeCasella(b.casella_id))}"></i>` : ''}
        <strong class="mail-row-who">${escapeHtml(chi)}</strong>
        <span class="mail-row-date">${mailFmtData(b.aggiornata_at || b.created_at)}</span>
      </span>
      <span class="mail-row-subj">${b.filo ? `<span class="mail-row-replied" title="Risposta">${Icons.reply(12)}</span>` : ''}${escapeHtml(b.oggetto || '(senza oggetto)')}</span>
      ${anteprima ? `<span class="mail-row-prev">${escapeHtml(anteprima)}</span>` : ''}
      ${b.creata_da === 'claude' ? `<small class="mail-row-prev">Preparata per ${b.mia ? 'te' : escapeHtml(b.per)}${b.nota ? `: ${escapeHtml(b.nota)}` : ''}</small>`
        : !b.mia ? `<small class="mail-row-prev">Di ${escapeHtml(b.per)}</small>` : ''}
    </button>`;
  }).join('');
}

function openMailBozza(id) {
  const b = MailBozze.get(id);
  if (!b) return;
  if (!MailBox.caselle.some(c => c.id === b.casella_id)) { showToast('La casella di questa bozza non è attiva', 'error'); return; }
  if (b.filo) {   // risposta: si apre la conversazione con la bozza nel riquadro della risposta
    MailBox.bozzaDi = null;
    openMailFilo({ casella_id: b.casella_id, filo: b.filo, oggetto: b.oggetto.replace(/^re:\s*/i, ''), tag: [] });
  } else openMailCompose(b);
}

async function scartaMailBozza(id, chiedi = true) {
  const b = MailBozze.get(id);
  if (!b) return false;
  if (chiedi && !(await uiConfirm(`Scartare la bozza "${b.oggetto || 'senza oggetto'}"${b.a ? ` per ${b.a}` : ''}? Non si recupera.`, { ok: 'Scarta', danger: true }))) return false;
  const { data, error } = await supabaseClient.rpc('tc_mail_bozza_scarta', { p_id: id });
  if (error || !data?.success) { showToast(data?.error || 'Bozza non scartata', 'error'); return false; }
  await MailBozze.load();
  if (MailBox.vista === 'bozze') renderMailList();
  return true;
}

// Salva la risposta scritta come bozza. La risposta suggerita dal cervello, non toccata, non si salva.
async function saveMailBozzaRisposta(btn) {
  const f = MailBox.aperto, c = MailBox.conversazione;
  if (!f || !c) return;
  const testo = (MailBox.bozza || '').trim();
  const suggerita = c.tasks.find(t => !['completato', 'non_completato'].includes(t.stato) && t.bozza_risposta && !t.risposta_inviata_at)?.bozza_risposta;
  if (!testo || testo === MailFirme.di(f.casella_id).trim()) { showToast('Scrivi la risposta prima di salvarla', 'error'); return; }
  if (suggerita && testo === MailFirme.applica(suggerita, f.casella_id).trim()) { showToast('È la risposta suggerita: si salva come bozza solo dopo averla modificata', 'error'); return; }
  const m = [...c.messaggi].reverse().find(x => x.direzione === 'in' && x.da_email);
  const ogg = (c.messaggi[0]?.oggetto || f.oggetto || '').trim();
  btn.disabled = true;
  const { data, error } = await supabaseClient.rpc('tc_mail_bozza_salva', {
    p_id: MailBozze.get(MailBox.bozzaId)?.mia ? MailBox.bozzaId : null, p_casella: f.casella_id, p_a: m?.da_email || '', p_a_nome: m?.da_nome || '',
    p_oggetto: /^re:/i.test(ogg) ? ogg : `Re: ${ogg}`, p_testo: MailBox.bozza, p_filo: f.filo,
  });
  btn.disabled = false;
  if (error || !data?.success) { showToast(data?.error || 'Bozza non salvata', 'error'); return; }
  MailBox.bozzaId = data.id;
  await MailBozze.load();
  showToast('Bozza salvata');
  if (MailBox.vista === 'bozze') renderMailList();
  renderMailReaderKeepText();
}

async function scartaMailBozzaRisposta() {
  if (!MailBox.bozzaId || !(await scartaMailBozza(MailBox.bozzaId))) return;
  MailBox.bozzaId = null;
  MailBox.bozza = MailFirme.applica('', MailBox.aperto.casella_id);
  renderMailReaderKeepText();
}

// Salva la mail nuova come bozza (aggiorna quella aperta, se è tua)
async function saveMailCompose(btn) {
  const testo = document.getElementById('mc-testo').value;
  if (!testo.trim() || testo.trim() === MailFirme.di(MailNuova.casella).trim()) { showToast('Scrivi il testo prima di salvarlo', 'error'); return; }
  btn.disabled = true;
  const { data, error } = await supabaseClient.rpc('tc_mail_bozza_salva', {
    p_id: MailNuova.bozza, p_casella: MailNuova.casella, p_a: mailSoloPrimo(document.getElementById('mc-a').value), p_a_nome: document.getElementById('mc-a-nome').value,
    p_oggetto: document.getElementById('mc-oggetto').value, p_testo: testo, p_filo: null,
  });
  btn.disabled = false;
  if (error || !data?.success) { showToast(data?.error || 'Bozza non salvata', 'error'); return; }
  MailNuova.bozza = data.id;
  await MailBozze.load();
  closeModal('mail-modal');
  showToast('Bozza salvata');
  if (MailBox.vista === 'bozze') renderMailList();
}

async function scartaMailCompose() {
  if (MailNuova.bozza && await scartaMailBozza(MailNuova.bozza)) closeModal('mail-modal');
}

function openMailCompose(bozza = null) {
  const caselle = MailBox.caselle;
  if (!caselle.length) { showToast('Caselle non ancora caricate', 'error'); return; }
  MailAllegati.nuova = [];
  Object.assign(MailNuova, { casella: bozza?.casella_id || MailBox.casella || MailBox.gruppo?.[0] || caselle[0].id, ordini: [], ordine: null, cerca: '', modello: null, richiesta: null, bozza: bozza?.id || null });
  const modal = document.getElementById('mail-modal');
  modal.innerHTML = `
    <div class="modal mail-dialog mail-compose" role="dialog" aria-modal="true" aria-labelledby="mc-title">
      <div class="modal-header">
        <h2 id="mc-title">${bozza?.id ? 'Bozza' : 'Nuova mail'}</h2>
        <button class="btn-icon" onclick="closeModal('mail-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <form class="modal-body mail-form" onsubmit="event.preventDefault();sendMailCompose()">
        <div class="form-group">
          <span class="form-label" id="mc-da-label">Da</span>
          <div class="ctrl-macro-bar" role="radiogroup" aria-labelledby="mc-da-label" id="mc-caselle"></div>
        </div>
        <div class="form-group">
          <label class="form-label" for="mc-ordine">Ordine <span class="mail-form-opt">facoltativo: riempie destinatario e modelli</span></label>
          <div class="search-box">${Icons.search()}<input type="search" id="mc-ordine" class="form-input" placeholder="Numero d'ordine, email o nome del cliente" oninput="searchComposeOrders(this.value)" autocomplete="off"></div>
          <div class="mail-ordini" id="mc-ordini" aria-live="polite"></div>
        </div>
        <div class="form-group">${mailModelliChips('useComposeTemplate')}</div>
        <div class="mail-form-row">
          <div class="form-group mail-sugg-box"><label class="form-label" for="mc-a">A</label>
            <input id="mc-a" type="email" multiple onchange="mostraDestinatari()" oninput="suggerisciDestinatari(this.value)" onkeydown="tastiDestinatari(event)" onblur="setTimeout(chiudiDestinatari, 150)"
              class="form-input" required placeholder="cliente@esempio.it" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="mc-a-sugg" aria-expanded="false">
            <div class="mail-sugg" id="mc-a-sugg" role="listbox" hidden></div></div>
          <div class="form-group"><label class="form-label" for="mc-a-nome">Nome <span class="mail-form-opt">facoltativo</span></label>
            <input id="mc-a-nome" type="text" class="form-input" maxlength="120" autocomplete="off"></div>
        </div>
        <div class="form-group"><label class="form-label" for="mc-oggetto">Oggetto</label>
          <input id="mc-oggetto" type="text" class="form-input" required maxlength="200"></div>
        <div class="form-group"><label class="form-label" for="mc-testo">Testo</label>
          <textarea id="mc-testo" class="form-textarea" rows="11" maxlength="20000" required></textarea>
          <div id="mc-firma-img">${mailFirmaImmagineNota(MailNuova.casella)}</div></div>
        ${mailAllegatiHtml('nuova')}
        <div class="mail-form-actions">
          ${bozza?.id ? `<button type="button" class="btn btn-ghost" onclick="scartaMailCompose()">Scarta bozza</button>` : ''}
          <button type="button" class="btn btn-secondary" onclick="closeModal('mail-modal')">Annulla</button>
          <button type="button" class="btn btn-secondary" onclick="saveMailCompose(this)">Salva bozza</button>
          <button type="submit" class="btn btn-primary" id="mc-send">${Icons.reply(14)} Invia</button>
        </div>
      </form>
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('mail-modal'); };
  renderComposeBoxes();
  document.getElementById('mc-testo').value = MailFirme.applica(bozza?.testo || '', MailNuova.casella);
  MailBox.dopoInvioPronto = bozza?.id ? null : (MailBox.dopoInvio || null);
  MailBox.dopoInvio = null;
  if (bozza) {
    document.getElementById('mc-a').value = bozza.a;
    mostraDestinatari();
    document.getElementById('mc-a-nome').value = bozza.a_nome || '';
    document.getElementById('mc-oggetto').value = bozza.oggetto;
    setTimeout(() => document.getElementById('mc-testo')?.focus(), 50);
    if (bozza.allegati?.length) caricaAllegatiBozza(bozza);
  } else setTimeout(() => document.getElementById('mc-ordine')?.focus(), 50);
}

// Bozza preparata coi file nello storage (es. modulo e documento del disconoscimento per GLS): si allegano da soli
async function caricaAllegatiBozza(bozza) {
  const send = document.getElementById('mc-send');
  if (send) send.disabled = true;
  const persi = [];
  for (const a of bozza.allegati) {
    const { data, error } = await supabaseClient.storage.from(a.bucket).download(a.percorso);
    if (error || !data) { persi.push(a.nome); continue; }
    if (MailNuova.bozza !== bozza.id) return;   // bozza chiusa nel frattempo
    if (!MailAllegati.nuova.some(f => f.name === a.nome)) MailAllegati.nuova.push(new File([data], a.nome, { type: a.tipo || data.type }));
  }
  if (MailNuova.bozza !== bozza.id) return;
  renderMailAllegati('nuova');
  if (send) send.disabled = false;
  if (persi.length) showToast(`Allegati non caricati: ${persi.join(', ')}. Prendili dalla pratica`, 'error');
}

function renderComposeBoxes() {
  const box = document.getElementById('mc-caselle');
  if (!box) return;
  box.innerHTML = MailBox.caselle.map(c => {
    const on = MailNuova.casella === c.id;
    return `<button type="button" role="radio" aria-checked="${on}" class="ctrl-filter ${on ? 'is-on' : ''}" style="--m:${mailColore(c.id)};" onclick="setComposeBox('${c.id}')" title="${escapeHtml(c.indirizzo)}">
      <i aria-hidden="true"></i><span>${escapeHtml(mailEtichetta(c.id))}</span></button>`;
  }).join('');
}

function setComposeBox(id) {
  if (id === MailNuova.casella) return;
  const t = document.getElementById('mc-testo');
  const firmaVecchia = MailFirme.di(MailNuova.casella);
  // Cambia anche la firma; l'ordine apparteneva all'altro negozio
  if (t && t.value.trimEnd().endsWith(firmaVecchia)) t.value = MailFirme.applica(t.value.trimEnd().slice(0, -firmaVecchia.length), id);
  MailNuova.casella = id;
  MailNuova.ordini = []; MailNuova.ordine = null;
  const fi = document.getElementById('mc-firma-img');
  if (fi) fi.innerHTML = mailFirmaImmagineNota(id);
  renderComposeBoxes();
  renderComposeOrders();
  if (MailNuova.cerca) searchComposeOrders(MailNuova.cerca);
}

function searchComposeOrders(v) {
  MailNuova.cerca = v.trim();
  clearTimeout(MailNuova._timer);
  MailNuova._timer = setTimeout(async () => {
    const q = MailNuova.cerca;
    if (q.length < 2) { MailNuova.ordini = []; renderComposeOrders(); return; }
    try {
      const r = await MailBox._rpc('tc_mail_ordini', { p_casella: MailNuova.casella, p_cerca: q });
      if (q !== MailNuova.cerca) return;
      MailNuova.ordini = r.ordini || [];
      renderComposeOrders();
    } catch (e) { showToast(e.message, 'error'); }
  }, 300);
}

function renderComposeOrders() {
  const box = document.getElementById('mc-ordini');
  if (!box) return;
  const lista = MailNuova.ordine && !MailNuova.ordini.some(o => o.id === MailNuova.ordine.id) ? [MailNuova.ordine, ...MailNuova.ordini] : MailNuova.ordini;
  box.innerHTML = lista.length ? lista.map(o => mailOrdineOpzione(o, MailNuova.ordine?.id === o.id, 'pickComposeOrder')).join('')
    : MailNuova.cerca.length >= 2 ? `<small class="mail-form-opt">Nessun ordine di ${escapeHtml(mailNomeCasella(MailNuova.casella))} trovato.</small>` : '';
}

function pickComposeOrder(id) {
  const o = [MailNuova.ordine, ...MailNuova.ordini].find(x => x?.id === id);
  MailNuova.ordine = MailNuova.ordine?.id === id ? null : o;
  if (MailNuova.ordine) {
    const a = document.getElementById('mc-a'), n = document.getElementById('mc-a-nome');
    if (o.email) { a.value = o.email; mostraDestinatari(); }
    n.value = o.indirizzo?.nome || o.cliente || '';
  }
  renderComposeOrders();
  if (MailNuova.modello) useComposeTemplate(MailNuova.modello, true);
}

async function useComposeTemplate(id, giaScelto = false) {
  const mod = MailModelli.get(id);
  if (!mod) return;
  const t = document.getElementById('mc-testo'), ogg = document.getElementById('mc-oggetto');
  const scritto = t.value.trim();
  const firma = MailFirme.di(MailNuova.casella);
  if (!giaScelto && scritto && scritto !== firma && MailNuova.modello === null
    && !(await uiConfirm('Sostituire il testo già scritto con il modello?', { ok: 'Sostituisci' }))) return;
  MailNuova.modello = id;
  const dati = mailDati(MailNuova.ordine, MailNuova.casella, document.getElementById('mc-a-nome').value);
  t.value = MailFirme.applica(mailRiempi(mod.testo, dati), MailNuova.casella);
  ogg.value = mailRiempiOggetto(mod.oggetto, dati, mod.titolo);
  document.querySelectorAll('.mail-compose .mail-chip').forEach(b => b.classList.toggle('is-on', b.getAttribute('onclick').includes(`'${id}'`)));
}

async function sendMailCompose() {
  const a = mailSoloPrimo(document.getElementById('mc-a').value);
  const aNome = document.getElementById('mc-a-nome').value.trim();
  const oggetto = document.getElementById('mc-oggetto').value.trim();
  const testo = document.getElementById('mc-testo').value.trim();
  const casella = mailCasella(MailNuova.casella);
  if (!testo || testo === MailFirme.di(MailNuova.casella)) { showToast('Scrivi il testo della mail', 'error'); return; }
  const nAll = MailAllegati.nuova.length;
  if (!(await uiConfirm(`Inviare la mail a ${mailConGls(a).replace(', ', ' e a ')} da ${casella?.indirizzo || 'la casella del negozio'}${nAll ? ` con ${nAll === 1 ? '1 allegato' : `${nAll} allegati`}` : ''}?`, { ok: 'Invia' }))) return;
  const btn = document.getElementById('mc-send');
  btn.disabled = true; btn.lastChild.textContent = ' Invio…';
  try {
    const allegati = await mailAllegatiBase64('nuova');
    const { data, error } = await supabaseClient.functions.invoke('mail-send', {
      body: { nuova: { casella: MailNuova.casella, a, a_nome: aNome, oggetto, richiesta_ordine: MailNuova.richiesta || undefined, bozza: MailNuova.bozza || undefined }, testo, allegati },
    });
    if (error) {
      const dett = await error.context?.json?.().catch(() => null);
      throw new Error(dett?.error || error.message || 'Invio non riuscito');
    }
    if (!data?.success) throw new Error(data?.error || 'Invio non riuscito');
    closeModal('mail-modal');
    showToast(data.copia_in_inviata !== false ? 'Mail inviata' : 'Mail inviata (copia in Inviata non riuscita)');
    if (mailVisibile()) { await MailBox.loadLista().catch(() => {}); renderMailList(); }
    if (MailNuova.richiesta && typeof loadRichiesteDati === 'function') loadRichiesteDati();
    if (MailNuova.bozza) { await MailBozze.load(); if (MailBox.vista === 'bozze') renderMailList(); }
    // Chi ha aperto la mail già compilata (es. una pratica di Resi e reclami) si aggiorna
    const dopo = MailBox.dopoInvioPronto;
    MailBox.dopoInvioPronto = null;
    if (dopo) dopo();
  } catch (e) {
    showToast(e.message, 'error');
    btn.disabled = false; btn.lastChild.textContent = ' Invia';
  }
}

// ─────────────────────────────────────────────
// MODELLI: gestione (admin)
// ─────────────────────────────────────────────

let _mailModelloAperto = null;

function openMailTemplates(id = null) {
  _mailModelloAperto = id;
  const lista = MailModelli.lista;
  const m = id === 'nuovo' ? { id: 'nuovo', titolo: '', oggetto: '', testo: 'Ciao {nome},\n\n\nGrazie,', attivo: true } : MailModelli.get(id);
  const modal = document.getElementById('mail-modal');
  modal.innerHTML = `
    <div class="modal mail-dialog mail-templates" role="dialog" aria-modal="true" aria-labelledby="mt-title">
      <div class="modal-header">
        <h2 id="mt-title">${m ? (id === 'nuovo' ? 'Nuovo modello' : 'Modifica modello') : 'Modelli di mail'}</h2>
        <button class="btn-icon" onclick="closeModal('mail-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      ${m ? `
      <form class="modal-body mail-form" onsubmit="event.preventDefault();saveMailTemplate()">
        <div class="form-group"><label class="form-label" for="mt-titolo">Nome del modello</label>
          <input id="mt-titolo" class="form-input" required maxlength="80" value="${escapeHtml(m.titolo)}"></div>
        <div class="form-group"><label class="form-label" for="mt-oggetto">Oggetto <span class="mail-form-opt">le parti separate da " – " con un dato mancante si tolgono</span></label>
          <input id="mt-oggetto" class="form-input" maxlength="200" value="${escapeHtml(m.oggetto)}"></div>
        <div class="form-group"><label class="form-label" for="mt-testo">Testo <span class="mail-form-opt">senza firma: la aggiunge il gestionale</span></label>
          <textarea id="mt-testo" class="form-textarea" rows="12" maxlength="10000" required>${escapeHtml(m.testo)}</textarea></div>
        <div class="mail-dati">
          <strong>Dati che si riempiono da soli</strong>
          ${Object.entries(MAIL_DATI).map(([k, l]) => `<button type="button" class="mail-chip" onclick="insertTemplateVar('${k}')" title="Inserisci nel testo">{${k}} <small>${l}</small></button>`).join('')}
          <small>Una riga con un dato che manca non viene scritta. Senza nome, "Ciao {nome}," diventa "Ciao,".</small>
        </div>
        <label class="mail-check"><input type="checkbox" id="mt-attivo" ${m.attivo ? 'checked' : ''}> Visibile tra i modelli</label>
        <div class="mail-form-actions">
          ${id !== 'nuovo' ? `<button type="button" class="btn btn-ghost mail-danger" onclick="deleteMailTemplate()">Elimina</button>` : ''}
          <button type="button" class="btn btn-secondary" onclick="openMailTemplates()">Indietro</button>
          <button type="submit" class="btn btn-primary" id="mt-save">Salva</button>
        </div>
      </form>` : `
      <div class="modal-body mail-form">
        <p class="mail-form-hint">Si usano da "Nuova mail" e nelle risposte: si riempiono con i dati dell'ordine scelto.</p>
        <div class="mail-tpl-list">
          ${lista.map(x => `
            <button type="button" class="mail-tpl-row" onclick="openMailTemplates('${x.id}')">
              <strong>${escapeHtml(x.titolo)}</strong>${x.attivo ? '' : ' <span class="td-tag" style="--c:#94a3b8;">nascosto</span>'}
              <span>${escapeHtml(x.oggetto || '')}</span>
            </button>`).join('') || '<div class="empty-list">Nessun modello.</div>'}
        </div>
        <div class="mail-form-actions">
          <button type="button" class="btn btn-primary" onclick="openMailTemplates('nuovo')">${Icons.plus()} Nuovo modello</button>
        </div>
      </div>`}
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('mail-modal'); };
}

function insertTemplateVar(k) {
  const t = document.getElementById('mt-testo');
  const [s, e] = [t.selectionStart, t.selectionEnd];
  t.setRangeText(`{${k}}`, s, e, 'end');
  t.focus();
}

async function saveMailTemplate() {
  const id = _mailModelloAperto;
  const riga = {
    titolo: document.getElementById('mt-titolo').value.trim(),
    oggetto: document.getElementById('mt-oggetto').value.trim(),
    testo: document.getElementById('mt-testo').value.trim(),
    attivo: document.getElementById('mt-attivo').checked,
    aggiornato_at: new Date().toISOString(),
    aggiornato_da: TCAuth.getNickname(),
  };
  const sconosciuti = [...`${riga.oggetto}\n${riga.testo}`.matchAll(/\{([a-z_]+)\}/g)].map(m => m[1]).filter(k => !MAIL_DATI[k]);
  if (sconosciuti.length) { showToast(`Dato sconosciuto: {${sconosciuti[0]}}`, 'error'); return; }
  document.getElementById('mt-save').disabled = true;
  const q = id === 'nuovo'
    ? supabaseClient.from('mail_modelli').insert({ ...riga, ordine: (Math.max(0, ...MailModelli.lista.map(x => x.ordine)) + 1) })
    : supabaseClient.from('mail_modelli').update(riga).eq('id', id);
  const { error } = await q;
  if (error) { showToast('Modello non salvato', 'error'); document.getElementById('mt-save').disabled = false; return; }
  await MailModelli.load();
  showToast('Modello salvato');
  openMailTemplates();
  if (MailBox.aperto) renderMailReaderKeepText();
}

async function deleteMailTemplate() {
  const m = MailModelli.get(_mailModelloAperto);
  if (!m || !(await uiConfirm(`Eliminare il modello "${m.titolo}"?`, { ok: 'Elimina', danger: true }))) return;
  const { error } = await supabaseClient.from('mail_modelli').delete().eq('id', m.id);
  if (error) { showToast('Modello non eliminato', 'error'); return; }
  await MailModelli.load();
  showToast('Modello eliminato');
  openMailTemplates();
}

// ─────────────────────────────────────────────
// FILTRI
// ─────────────────────────────────────────────

async function reloadMailList() {
  MailBox.caricamento = true;
  renderMailBoxes();
  renderMailList();
  try { await MailBox.loadLista(); MailBox.errore = null; } catch (e) { MailBox.errore = e; }
  MailBox.caricamento = false;
  renderMailList();
}

function setMailCasella(id) { MailBox.casella = id; closeMailThread(); reloadMailList(); }
function setMailTag(id) { MailBox.tag = id; closeMailThread(); reloadMailList(); renderMailBoxes(); }
function setMailVista(id) { MailBox.vista = id; closeMailThread(); reloadMailList(); }
function setMailCerca(v) {
  MailBox.cerca = v.trim();
  clearTimeout(MailBox._cercaTimer);
  MailBox._cercaTimer = setTimeout(reloadMailList, 300);
}

async function loadMoreMail(btn) {
  btn.disabled = true; btn.textContent = 'Caricamento…';
  try { await MailBox.loadLista({ altre: true }); } catch (e) { showToast(e.message, 'error'); }
  renderMailList();
}

// ─────────────────────────────────────────────
// TAG
// Automatici (calcolati dal database: argomento, giacenza, rimborso, tempi) e a mano.
// I tag di una conversazione arrivano con l'elenco (f.tag); quelli a mano si mettono dalla conversazione.
// ─────────────────────────────────────────────

const MailTag = {
  lista: [],
  async load() {
    const { data, error } = await supabaseClient.from('mail_tag').select('*').order('ordine').order('nome');
    if (!error) this.lista = data || [];
  },
  attivi() { return this.lista.filter(t => t.attivo); },
  manuali() { return this.attivi().filter(t => t.tipo === 'manuale'); },
  get(id) { return this.lista.find(t => t.id === id); },
};

const MAIL_TAG_COLORI = ['#dc2626', '#ef4444', '#e11d48', '#be123c', '#f97316', '#d97706', '#a16207', '#16a34a', '#0d9488', '#0ea5e9', '#3b82f6', '#8b5cf6', '#7c3aed', '#64748b'];

// «Risolta in automatico» (risposta automatica, niente da fare) ha la spunta verde al posto del pallino
function mailTagPill(t, rimuovi = null) {
  return `<span class="mail-tag ${t.id === 'risolta' ? 'mail-tag-risolta' : ''}" style="--t:${t.colore};" ${t.tipo === 'auto' ? 'title="Tag automatico"' : ''}>${t.id === 'risolta' ? Icons.checkCircle('currentColor', 12) : '<i aria-hidden="true"></i>'}${escapeHtml(t.nome)}${rimuovi ? `<button type="button" onclick="event.stopPropagation();${rimuovi}" aria-label="Togli il tag ${escapeHtml(t.nome)}">${Icons.x(11)}</button>` : ''}</span>`;
}

function mailTagPills(ids, max = 99) {
  const tags = (ids || []).filter(id => id !== 'risolta').map(id => MailTag.get(id)).filter(t => t?.attivo);   // la spunta è già in alto
  if (!tags.length) return '';
  return `<span class="mail-row-tags">${tags.slice(0, max).map(t => mailTagPill(t)).join('')}${tags.length > max ? `<span class="mail-tag mail-tag-more">+${tags.length - max}</span>` : ''}</span>`;
}

function renderMailReadTags(f) {
  const ids = f.tag || [];
  const tags = ids.map(id => MailTag.get(id)).filter(t => t?.attivo);
  const manuali = MailTag.manuali();
  return `<div class="mail-read-tags">
    ${tags.map(t => mailTagPill(t, t.tipo === 'manuale' ? `toggleMailTag('${t.id}', false)` : null)).join('')}
    ${manuali.length ? `<button type="button" class="mail-tag-add" onclick="openMailTagMenu(this)" aria-haspopup="menu">${Icons.plus(12)} Tag</button>` : ''}
  </div>`;
}

function openMailTagMenu(btn) {
  document.querySelector('.mail-tag-menu')?.remove();
  const f = MailBox.fili.find(x => MailBox.chiave(x) === MailBox.chiave(MailBox.aperto)) || MailBox.aperto;
  const ids = new Set(f.tag || []);
  const menu = document.createElement('div');
  menu.className = 'mail-tag-menu popover glass';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = MailTag.manuali().map(t => `
    <button type="button" role="menuitemcheckbox" aria-checked="${ids.has(t.id)}" style="--t:${t.colore};" onclick="toggleMailTag('${t.id}', ${!ids.has(t.id)})">
      <i aria-hidden="true"></i><span>${escapeHtml(t.nome)}</span>${ids.has(t.id) ? Icons.checkCircle('currentColor', 14) : ''}
    </button>`).join('');
  document.body.appendChild(menu);
  const r = btn.getBoundingClientRect();
  Object.assign(menu.style, { position: 'fixed', top: `${r.bottom + 6}px`, left: `${Math.min(r.left, window.innerWidth - 230)}px` });
  menu.querySelector('button')?.focus();
  const chiudi = (e) => {
    if (e.type === 'keydown' && e.key !== 'Escape') return;
    if (e.type === 'click' && (menu.contains(e.target) || e.target === btn)) return;
    menu.remove();
    document.removeEventListener('click', chiudi); document.removeEventListener('keydown', chiudi);
  };
  setTimeout(() => { document.addEventListener('click', chiudi); document.addEventListener('keydown', chiudi); });
}

async function toggleMailTag(id, on) {
  const a = MailBox.aperto;
  if (!a) return;
  document.querySelector('.mail-tag-menu')?.remove();
  try {
    await MailBox._rpc('tc_mail_tag_set', { p_casella: a.casella_id, p_filo: a.filo, p_tag: id, p_on: on });
    for (const f of [MailBox.fili.find(x => MailBox.chiave(x) === MailBox.chiave(a)), a].filter(Boolean)) {
      f.tag = on ? [...new Set([...(f.tag || []), id])] : (f.tag || []).filter(x => x !== id);
    }
    renderMailList();
    renderMailReaderKeepText();
  } catch (e) { showToast(e.message, 'error'); }
}

// Gestione dei tag (admin): nome, colore, acceso; i manuali si aggiungono e si eliminano
function openMailTags() {
  const riga = (t) => `
    <div class="mail-tagedit" data-id="${t.id}">
      <input class="form-input" maxlength="40" value="${escapeHtml(t.nome)}" aria-label="Nome del tag" data-campo="nome">
      <div class="mail-tag-colori" role="radiogroup" aria-label="Colore">
        ${MAIL_TAG_COLORI.map(c => `<button type="button" role="radio" aria-checked="${t.colore.toLowerCase() === c}" aria-label="Colore ${c}" style="--t:${c};" class="${t.colore.toLowerCase() === c ? 'is-on' : ''}" onclick="pickMailTagColor(this, '${c}')"></button>`).join('')}
      </div>
      <label class="mail-check"><input type="checkbox" data-campo="attivo" ${t.attivo ? 'checked' : ''}> Acceso</label>
      ${t.tipo === 'manuale' ? `<button type="button" class="btn-icon mail-danger" onclick="deleteMailTag('${t.id}')" aria-label="Elimina il tag ${escapeHtml(t.nome)}">${Icons.trash(15)}</button>` : '<span class="mail-tagedit-auto" title="Lo mette il gestionale">auto</span>'}
    </div>`;
  const modal = document.getElementById('mail-modal');
  modal.innerHTML = `
    <div class="modal mail-dialog" role="dialog" aria-modal="true" aria-labelledby="mtg-title">
      <div class="modal-header">
        <h2 id="mtg-title">Tag delle mail</h2>
        <button class="btn-icon" onclick="closeModal('mail-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <form class="modal-body mail-form" onsubmit="event.preventDefault();saveMailTags()">
        <h3 class="mail-form-sub">Automatici</h3>
        <p class="mail-form-hint">Li mette il gestionale: argomento (dal cervello), giacenza GLS, rimborso, incassi e pagamenti.</p>
        ${MailTag.lista.filter(t => t.tipo === 'auto').map(riga).join('')}
        <h3 class="mail-form-sub">A mano</h3>
        ${MailTag.lista.filter(t => t.tipo === 'manuale').map(riga).join('') || '<p class="mail-form-hint">Nessun tag a mano.</p>'}
        <div class="mail-tagnew">
          <input id="mtg-nuovo" class="form-input" maxlength="40" placeholder="Nuovo tag a mano, es. Reclamo" aria-label="Nome del nuovo tag">
          <button type="button" class="btn btn-secondary" onclick="addMailTag()">${Icons.plus()} Aggiungi</button>
        </div>
        <div class="mail-form-actions">
          <button type="button" class="btn btn-secondary" onclick="closeModal('mail-modal')">Annulla</button>
          <button type="submit" class="btn btn-primary" id="mtg-save">Salva</button>
        </div>
      </form>
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('mail-modal'); };
}

function pickMailTagColor(btn, c) {
  btn.parentElement.querySelectorAll('button').forEach(b => { const on = b === btn; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', on); });
  btn.closest('.mail-tagedit').dataset.colore = c;
}

async function saveMailTags() {
  const righe = [...document.querySelectorAll('#mail-modal .mail-tagedit')].map(r => {
    const t = MailTag.get(r.dataset.id);
    return { ...t, nome: r.querySelector('[data-campo="nome"]').value.trim() || t.nome, colore: r.dataset.colore || t.colore, attivo: r.querySelector('[data-campo="attivo"]').checked };
  });
  document.getElementById('mtg-save').disabled = true;
  const { error } = await supabaseClient.from('mail_tag').upsert(righe.map(({ id, nome, colore, tipo, attivo, ordine }) => ({ id, nome, colore, tipo, attivo, ordine })));
  if (error) { showToast('Tag non salvati', 'error'); document.getElementById('mtg-save').disabled = false; return; }
  await MailTag.load();
  closeModal('mail-modal');
  showToast('Tag salvati');
  renderMailBoxes();
  await reloadMailList();
}

async function addMailTag() {
  const nome = document.getElementById('mtg-nuovo').value.trim();
  if (!nome) { document.getElementById('mtg-nuovo').focus(); return; }
  const id = nome.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || `tag_${Date.now()}`;
  if (MailTag.get(id)) { showToast('Esiste già un tag con questo nome', 'error'); return; }
  const ordine = Math.max(30, ...MailTag.lista.map(t => t.ordine)) + 1;
  const colore = MAIL_TAG_COLORI[MailTag.lista.length % MAIL_TAG_COLORI.length];
  const { error } = await supabaseClient.from('mail_tag').insert({ id, nome, colore, tipo: 'manuale', ordine });
  if (error) { showToast('Tag non aggiunto', 'error'); return; }
  await MailTag.load();
  openMailTags();
  renderMailBoxes();
}

async function deleteMailTag(id) {
  const t = MailTag.get(id);
  if (!t || !(await uiConfirm(`Eliminare il tag "${t.nome}"? Sparisce da tutte le conversazioni.`, { ok: 'Elimina', danger: true }))) return;
  const { error } = await supabaseClient.from('mail_tag').delete().eq('id', id);
  if (error) { showToast('Tag non eliminato', 'error'); return; }
  await MailTag.load();
  if (MailBox.tag === id) MailBox.tag = null;
  openMailTags();
  renderMailBoxes();
  reloadMailList();
}
