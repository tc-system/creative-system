/**
 * Pagina pubblica del disconoscimento firma GLS (disconoscimento.html?t=<token della pratica>).
 * Il cliente scarica il modulo già compilato, lo firma a mano e lo carica con il documento d'identità.
 * Tutto passa dalla funzione disconoscimento (supabase/functions/disconoscimento), che verifica il token.
 * Il cliente non vede mai il nome T&C Factory: solo il negozio.
 */

const DC_URL = 'https://gdtlpyowpbwetnovxget.supabase.co/functions/v1/disconoscimento';
const DC_KEY = 'sb_publishable_bKoXOKF4Pe6yLe1dDHEsRA_U4HUnfTW';
const DC = { t: new URLSearchParams(location.search).get('t') || '', info: null, file: { modulo: [], documento: [] }, invio: false };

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
  if (!DC.t) return messaggio('Link non valido', 'Apri il link che ti abbiamo mandato per mail.');
  try {
    const r = await chiama({ azione: 'leggi', t: DC.t });
    const d = await r.json();
    if (!d.success) return messaggio('Link non valido', d.error || 'Apri il link che ti abbiamo mandato per mail.');
    DC.info = d;
    if (d.negozio) document.title = `${d.negozio} · Spedizione non ricevuta`;
    if (d.caricato) return fatto(true);
    if (d.chiusa) return messaggio('Pratica chiusa', 'Per qualsiasi cosa rispondi alla nostra mail.');
    disegna();
  } catch {
    messaggio('Pagina non disponibile', 'Riprova tra qualche minuto.');
  }
}

function disegna() {
  const d = DC.info;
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
      <h2><span class="dc-n">1</span> Scarica il modulo</h2>
      <p class="dc-muto">Compila i tuoi dati: li troverai già scritti nel modulo. Se preferisci, lasciali vuoti e scrivili a mano.</p>
      <form id="dc-dati" class="dc-campi" onsubmit="event.preventDefault(); scarica()">
        ${CAMPI.map(([id, label, ac, max]) => `
          <label class="dc-campo dc-campo-${id}"><span>${label}</span>
            <input name="${id}" value="${esc(d.dati[id] || '')}" maxlength="${max}" autocomplete="${ac}" ${id === 'cf' || id === 'prov' ? 'style="text-transform:uppercase"' : ''}></label>`).join('')}
        <button type="submit" class="dc-btn" id="dc-scarica">Scarica il modulo compilato</button>
      </form>
    </section>

    <section class="dc-card">
      <h2><span class="dc-n">2</span> Stampalo e firmalo a mano</h2>
      <p class="dc-muto">Firma a penna e scrivi la data: è una dichiarazione autografa, la firma deve essere tua e scritta a mano.</p>
    </section>

    <section class="dc-card">
      <h2><span class="dc-n">3</span> Caricalo qui</h2>
      <p class="dc-muto">Va bene una foto nitida o una scansione (PDF, JPG, PNG).</p>
      ${zona('modulo', 'Modulo firmato')}
      ${zona('documento', 'Documento d\'identità (fronte e retro)')}
      <p class="dc-errore" id="dc-errore" role="alert"></p>
      <button type="button" class="dc-btn" id="dc-invia" onclick="invia()">Invia</button>
    </section>`;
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

function valori() {
  const form = document.getElementById('dc-dati');
  return Object.fromEntries(CAMPI.map(([id]) => [id, form?.elements[id]?.value.trim() || '']));
}
function ridisegna() {
  const v = valori();
  Object.assign(DC.info.dati, v);
  disegna();
}

function aggiungi(cosa, input) {
  DC.file[cosa].push(...Array.from(input.files || []));
  ridisegna();
}
function togli(cosa, i) { DC.file[cosa].splice(i, 1); ridisegna(); }

async function scarica() {
  const btn = document.getElementById('dc-scarica');
  btn.disabled = true; btn.textContent = 'Preparo il modulo…';
  try {
    const r = await chiama({ azione: 'pdf', t: DC.t, dati: valori() });
    if (!r.ok) throw new Error();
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
  if (!DC.file.modulo.length) { err.textContent = 'Carica il modulo firmato.'; return; }
  if (!DC.file.documento.length) { err.textContent = 'Carica il documento d\'identità.'; return; }
  if (DC.invio) return;
  DC.invio = true;
  const btn = document.getElementById('dc-invia');
  btn.disabled = true; btn.textContent = 'Invio in corso…'; err.textContent = '';
  const fd = new FormData();
  fd.append('t', DC.t);
  fd.append('dati', JSON.stringify(valori()));
  DC.file.modulo.forEach(f => fd.append('modulo', f));
  DC.file.documento.forEach(f => fd.append('documento', f));
  try {
    const r = await chiama(fd, true);
    const d = await r.json();
    if (!d.success) throw new Error(d.error);
    fatto(false);
  } catch (e) {
    err.textContent = e?.message || 'Invio non riuscito: riprova.';
    btn.disabled = false; btn.textContent = 'Invia';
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
