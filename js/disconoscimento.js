/**
 * Pagina pubblica del disconoscimento firma GLS: cs.pngs.it/<negozio>/modulodisconoscimentofirma/<numero ordine>-<codice>
 * (o disconoscimento.html?t=<token della pratica>, i link mandati prima).
 * Il cliente scrive i suoi dati e firma col dito sul telefono (oppure scarica il modulo, lo firma a penna e lo
 * carica), poi carica il documento d'identità.
 * Tutto passa dalla funzione disconoscimento (supabase/functions/disconoscimento), che verifica il token.
 * Il cliente non vede mai il nome T&C Factory: solo il negozio.
 */

const DC_URL = 'https://gdtlpyowpbwetnovxget.supabase.co/functions/v1/disconoscimento';
const DC_KEY = 'sb_publishable_bKoXOKF4Pe6yLe1dDHEsRA_U4HUnfTW';
// cs.pngs.it/<negozio>/modulodisconoscimentofirma/<numero ordine>-<codice> (sito/Caddyfile) o disconoscimento.html?t=<token>
const DC_BREVE = location.pathname.match(/^\/([a-z]+)\/modulodisconoscimentofirma\/([A-Za-z0-9-]+-[0-9a-f]{6})\/?$/);
const DC = { t: DC_BREVE ? `${DC_BREVE[1]}:${DC_BREVE[2]}` : (new URLSearchParams(location.search).get('t') || ''), info: null, file: { modulo: [], documento: [] }, invio: false, modo: 'telefono', tratti: [] };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const box = () => document.getElementById('dc');
const chiama = (body, isForm) => fetch(DC_URL, {
  method: 'POST',
  headers: isForm ? { apikey: DC_KEY } : { apikey: DC_KEY, 'Content-Type': 'application/json' },
  body: isForm ? body : JSON.stringify(body),
});

const CAMPI = [
  ['nome', 'Nome e cognome', 'name', 60],
  ['cf', 'Codice fiscale', 'off', 16],
  ['nato_a', 'Nato/a a', 'off', 50],
  ['nato_il', 'Il (gg/mm/aaaa)', 'bday', 12],
  ['via', 'Residente in via', 'street-address', 70],
  ['citta', 'Città', 'address-level2', 50],
  ['cap', 'CAP', 'postal-code', 5],
  ['prov', 'Provincia (sigla)', 'off', 2],
];

function messaggio(titolo, testo) {
  box().innerHTML = `<div class="dc-card"><h1>${esc(titolo)}</h1><p>${esc(testo)}</p></div>`;
}

async function avvia() {
  if (!DC.t) return messaggio('Link non valido', 'Controlla di aver aperto il link completo che ti abbiamo mandato per mail.');
  try {
    const r = await chiama({ azione: 'leggi', t: DC.t });
    const d = await r.json();
    if (!d.success) return messaggio('Link non valido', d.error && d.error !== 'Link non valido' ? d.error : 'Controlla di aver aperto il link completo che ti abbiamo mandato per mail.');
    DC.info = d;
    if (d.negozio) document.title = `${d.negozio} · Spedizione non ricevuta`;
    if (d.chiusa) return messaggio('Pratica chiusa', 'Per qualsiasi cosa rispondi alla nostra mail.');
    if (d.caricato) return fatto(true);
    disegna();
  } catch {
    messaggio('Pagina non disponibile', 'Riprova tra qualche minuto.');
  }
}

function disegna() {
  const d = DC.info;
  const tel = DC.modo === 'telefono';
  box().innerHTML = `
    ${d.negozio ? `<p class="dc-negozio">${esc(d.negozio)}</p>` : ''}
    <div class="dc-card">
      <h1>Spedizione non ricevuta</h1>
      <p>Ci dispiace: GLS risulta averla consegnata, ma tu non l'hai ricevuta. Per aprire la verifica con GLS ci serve la tua dichiarazione firmata.</p>
      <dl class="dc-sped">
        ${d.numero ? `<div><dt>Ordine</dt><dd>${esc(d.numero)}</dd></div>` : ''}
        <div><dt>Spedizione</dt><dd>${esc(d.tracking)}</dd></div>
        ${d.consegnata_il ? `<div><dt>Consegna per GLS</dt><dd>${esc(d.consegnata_il)}</dd></div>` : ''}
        ${d.firma ? `<div><dt>Firma registrata</dt><dd>${esc(d.firma)}</dd></div>` : ''}
      </dl>
    </div>

    <section class="dc-card">
      <h2><span class="dc-n">1</span> I tuoi dati</h2>
      <p class="dc-muto">Servono per la dichiarazione a GLS.</p>
      <form id="dc-dati" class="dc-campi" onsubmit="event.preventDefault()">
        ${CAMPI.map(([id, label, ac, max]) => `
          <label class="dc-campo dc-campo-${id}"><span>${label}</span>
            <input name="${id}" value="${esc(d.dati[id] || '')}" maxlength="${max}" autocomplete="${ac}" ${id === 'cf' || id === 'prov' ? 'style="text-transform:uppercase"' : ''}></label>`).join('')}
      </form>
    </section>

    <section class="dc-card">
      <h2><span class="dc-n">2</span> Firma la dichiarazione</h2>
      <div class="dc-modi" role="radiogroup" aria-label="Come firmi">
        <button type="button" role="radio" aria-checked="${tel}" class="${tel ? 'is-on' : ''}" onclick="cambiaModo('telefono')">Firmo qui col dito</button>
        <button type="button" role="radio" aria-checked="${!tel}" class="${!tel ? 'is-on' : ''}" onclick="cambiaModo('carta')">Firmo su carta</button>
      </div>
      ${tel ? `
        <p class="dc-muto">Firma nel riquadro con il dito, come sulla carta.</p>
        <div class="dc-firma"><canvas id="dc-firma" aria-label="Riquadro per la firma"></canvas><span class="dc-firma-riga">Firma</span></div>
        <button type="button" class="dc-link" onclick="cancellaFirma()">Cancella e rifai</button>`
      : `
        <p class="dc-muto">Scarica il modulo con i tuoi dati, stampalo, firmalo a penna con la data e caricalo qui: va bene una foto nitida o una scansione.</p>
        <button type="button" class="dc-btn dc-btn-2" id="dc-scarica" onclick="scarica()">Scarica il modulo compilato</button>
        <div id="dc-zona-modulo">${zona('modulo', 'Modulo firmato')}</div>`}
    </section>

    <section class="dc-card">
      <h2><span class="dc-n">3</span> Documento d'identità</h2>
      <p class="dc-muto">Una foto di fronte e retro della carta d'identità, della patente o del passaporto.</p>
      <div id="dc-zona-documento">${zona('documento', 'Documento d\'identità')}</div>
      <p class="dc-errore" id="dc-errore" role="alert"></p>
      <button type="button" class="dc-btn" id="dc-invia" onclick="invia()">Invia la dichiarazione</button>
    </section>`;
  if (tel) preparaFirma();
}

// ── Firma col dito: tratti sul canvas, ritagliati sull'inchiostro quando si invia ──
function preparaFirma() {
  const c = document.getElementById('dc-firma');
  const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
  const ctx = c.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 2.6; ctx.strokeStyle = '#0d1b4d';
  const tratto = (pts) => { ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); if (pts.length === 1) ctx.lineTo(pts[0][0] + .1, pts[0][1]); ctx.stroke(); };
  DC.tratti.forEach(tratto);
  let ora = null;
  const pos = (e) => { const b = c.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  c.onpointerdown = (e) => { e.preventDefault(); c.setPointerCapture(e.pointerId); ora = [pos(e)]; DC.tratti.push(ora); tratto(ora); };
  c.onpointermove = (e) => {
    if (!ora) return;
    const p = pos(e), q = ora[ora.length - 1];
    ora.push(p);
    ctx.beginPath(); ctx.moveTo(q[0], q[1]); ctx.lineTo(p[0], p[1]); ctx.stroke();
  };
  c.onpointerup = c.onpointercancel = () => { ora = null; };
}
function cancellaFirma() { DC.tratti = []; preparaFirma(); }
const firmaFatta = () => DC.tratti.reduce((n, t) => n + t.length, 0) > 8;

// PNG della sola firma, con un piccolo margine, su fondo trasparente
function firmaPng() {
  const xs = DC.tratti.flat().map(p => p[0]), ys = DC.tratti.flat().map(p => p[1]);
  const m = 8, x0 = Math.min(...xs) - m, y0 = Math.min(...ys) - m, w = Math.max(...xs) - x0 + m, h = Math.max(...ys) - y0 + m;
  const k = 3, c = document.createElement('canvas');
  c.width = Math.ceil(w * k); c.height = Math.ceil(h * k);
  const ctx = c.getContext('2d');
  ctx.scale(k, k); ctx.translate(-x0, -y0);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 2.6; ctx.strokeStyle = '#0d1b4d';
  DC.tratti.forEach(pts => { ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); if (pts.length === 1) ctx.lineTo(pts[0][0] + .1, pts[0][1]); ctx.stroke(); });
  return new Promise(ok => c.toBlob(ok, 'image/png'));
}

function cambiaModo(m) {
  if (DC.modo === m) return;
  Object.assign(DC.info.dati, valori());
  DC.modo = m;
  disegna();
}

function zona(cosa, label) {
  const f = DC.file[cosa];
  return `
    <div class="dc-zona ${f.length ? 'is-piena' : ''}">
      <label class="dc-zona-btn">
        <input type="file" accept="application/pdf,image/*" multiple onchange="aggiungi('${cosa}', this)">
        <strong>${label}</strong>
        <span>${f.length ? 'Aggiungi un altro file' : 'Tocca per scegliere il file o fare una foto'}</span>
      </label>
      ${f.length ? `<ul>${f.map((x, i) => `<li><span>${esc(x.name)}</span><button type="button" onclick="togli('${cosa}', ${i})" aria-label="Togli ${esc(x.name)}">Togli</button></li>`).join('')}</ul>` : ''}
    </div>`;
}
const ZONE = { modulo: 'Modulo firmato', documento: 'Documento d\'identità' };
function aggiornaZona(cosa) {
  const el = document.getElementById(`dc-zona-${cosa}`);
  if (el) el.innerHTML = zona(cosa, ZONE[cosa]);
}

function valori() {
  const form = document.getElementById('dc-dati');
  return Object.fromEntries(CAMPI.map(([id]) => [id, form?.elements[id]?.value.trim() || '']));
}
function aggiungi(cosa, input) {
  DC.file[cosa].push(...Array.from(input.files || []));
  aggiornaZona(cosa);
}
function togli(cosa, i) { DC.file[cosa].splice(i, 1); aggiornaZona(cosa); }

async function scarica() {
  const btn = document.getElementById('dc-scarica');
  btn.disabled = true; btn.textContent = 'Preparo il modulo…';
  try {
    const r = await chiama({ azione: 'pdf', t: DC.t, dati: valori() });
    if (!r.ok) throw new Error();
    if (!(r.headers.get('content-type') || '').includes('pdf')) throw new Error();
    const url = URL.createObjectURL(await r.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `Disconoscimento firma ${DC.info.tracking}.pdf` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch {
    document.getElementById('dc-errore').textContent = 'Il modulo non si è scaricato: riprova.';
  } finally {
    btn.disabled = false; btn.textContent = 'Scarica il modulo compilato';
  }
}

async function invia() {
  const err = document.getElementById('dc-errore');
  const tel = DC.modo === 'telefono';
  const v = valori();
  if (tel) {
    const manca = CAMPI.filter(([id]) => !v[id]).map(([, l]) => l.replace(/ \(.*\)$/, '').toLowerCase());
    if (manca.length) { err.textContent = `Compila: ${manca.join(', ')}.`; return; }
    if (!/^[A-Za-z0-9]{16}$/.test(v.cf)) { err.textContent = 'Il codice fiscale deve avere 16 caratteri.'; return; }
    if (!firmaFatta()) { err.textContent = 'Firma nel riquadro.'; return; }
  } else if (!DC.file.modulo.length) { err.textContent = 'Carica il modulo firmato.'; return; }
  if (!DC.file.documento.length) { err.textContent = 'Carica il documento d\'identità.'; return; }
  if (DC.invio) return;
  DC.invio = true;
  const btn = document.getElementById('dc-invia');
  btn.disabled = true; btn.textContent = 'Invio in corso…'; err.textContent = '';
  const fd = new FormData();
  fd.append('t', DC.t);
  fd.append('dati', JSON.stringify(v));
  if (tel) fd.append('firma', await firmaPng(), 'firma.png');
  else DC.file.modulo.forEach(f => fd.append('modulo', f));
  DC.file.documento.forEach(f => fd.append('documento', f));
  try {
    const r = await chiama(fd, true);
    const d = await r.json();
    if (!d.success) throw new Error(d.error);
    fatto(false);
  } catch (e) {
    err.textContent = e?.message || 'Invio non riuscito: riprova.';
    btn.disabled = false; btn.textContent = 'Invia la dichiarazione';
  } finally {
    DC.invio = false;
  }
}

function fatto(prima) {
  const d = DC.info;
  box().innerHTML = `
    ${d.negozio ? `<p class="dc-negozio">${esc(d.negozio)}</p>` : ''}
    <div class="dc-card dc-ok">
      <h1>${prima ? 'Modulo già ricevuto' : 'Grazie, abbiamo ricevuto il modulo'}</h1>
      <p>L'abbiamo inviato a GLS per la verifica sulla spedizione ${esc(d.tracking)}. Intanto prepariamo di nuovo il tuo ordine: ti scriviamo il nuovo tracking appena parte.</p>
    </div>`;
}

avvia();
