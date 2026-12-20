// Cambia indirizzo: un'unica finestra, a sinistra l'indirizzo com'è ora su Shopify (letto al momento),
// a destra il nuovo già compilato. Si correggono i campi e un tasto aggiorna tutto su Shopify.
// La usano la sezione Mail (indirizzo dato dal cliente) e la scheda Shop (via suggerita dalle mappe).
//
//   apriCambiaIndirizzo({ ordineId, numero, nuovo: (attuale) => ({ ...attuale, via: '…' }), fonte, onFatto: (data) => … })
const CAMBIA_IND_CAMPI = [
  ['via', 'Via e civico'], ['presso', 'Presso, scala, interno'], ['cap', 'CAP'],
  ['citta', 'Città'], ['provincia', 'Provincia'], ['telefono', 'Telefono'],
];
let cambiaIndOpzioni = null;

// Scala, interno, piano… scritti dopo il civico nella via vanno nella riga «Presso, scala, interno»
// (stessa regola di separaExtra in supabase/functions/_shared/ordini-dati.ts)
const CAMBIA_IND_EXTRA = /^(.*?(?:\d+\s*[a-z]?(?:\s*[\/-]\s*[a-z0-9]+)?|\bs\.?\s?n\.?\s?c\.?))[\s,;-]+((?:scala|sc|interno|int|piano|palazzina|pal|edificio|ed|lotto|isolato|torre|appartamento|app|apt|citofono)\b\.?.*)$/i;
function cambiaIndSepara(n) {
  const m = String(n.via || '').trim().match(CAMBIA_IND_EXTRA);
  if (!m || /^(scala|sc|interno|int|piano|palazzina|pal|edificio|ed|lotto|isolato|torre|appartamento|app|apt|citofono)\b/i.test(m[1])) return n;
  const extra = m[2].trim().replace(/[\s,]+$/, ''), presso = String(n.presso || '').trim();
  return { ...n, via: m[1].trim(), presso: presso.toLowerCase().includes(extra.toLowerCase()) ? presso : [extra, presso].filter(Boolean).join(', ') };
}

function cambiaIndChiudi() {
  const el = document.getElementById('cambia-ind-dialog');
  if (!el) return;
  el.classList.remove('active');
  document.removeEventListener('keydown', cambiaIndTasti, true);
  setTimeout(() => el.remove(), 180);
}
function cambiaIndTasti(e) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cambiaIndChiudi(); }
  else if (e.key === 'Enter' && e.target?.tagName === 'INPUT') { e.preventDefault(); e.stopPropagation(); cambiaIndSalva(); }
}

// Campo cambiato: si colora, così si vede subito cosa cambia su Shopify
function cambiaIndSegna(inp) {
  const prima = inp.dataset.prima || '';
  inp.closest('.cambia-ind-riga')?.classList.toggle('is-cambiato', inp.value.trim() !== prima.trim());
}

async function apriCambiaIndirizzo(opz) {
  cambiaIndOpzioni = opz;
  document.getElementById('cambia-ind-dialog')?.remove();
  const el = document.createElement('div');
  el.id = 'cambia-ind-dialog';
  el.className = 'modal-overlay ui-dialog-overlay';
  el.innerHTML = `<div class="modal ui-dialog cambia-ind" role="dialog" aria-modal="true" aria-labelledby="cambia-ind-titolo">
      <div class="ui-dialog-body"><h2 id="cambia-ind-titolo" class="ui-dialog-title">Cambia indirizzo · ${escapeHtml(opz.numero)}</h2>
      <p class="ui-dialog-note">Leggo l'indirizzo su Shopify…</p></div></div>`;
  el.onclick = (e) => { if (e.target === el) cambiaIndChiudi(); };
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('active'));
  document.addEventListener('keydown', cambiaIndTasti, true);

  let att;
  try {
    const { data, error } = await supabaseClient.functions.invoke('ordini-dati', { body: { azione: 'leggi-indirizzo', ordine_id: opz.ordineId } });
    if (error || !data?.success || !data.attuale) {
      const dett = error ? await error.context?.json?.().catch(() => null) : null;
      throw new Error(dett?.error || data?.error || 'Non riesco a leggere l\'indirizzo su Shopify');
    }
    if (data.annullato || data.evaso) throw new Error(`Ordine ${data.annullato ? 'annullato' : 'già evaso'}: l'indirizzo non si cambia più`);
    att = data.attuale;
  } catch (e) {
    if (!document.body.contains(el)) return;
    el.querySelector('.ui-dialog-note').textContent = e.message;
    el.querySelector('.modal').insertAdjacentHTML('beforeend', '<div class="ui-dialog-actions"><button type="button" class="btn btn-secondary" onclick="cambiaIndChiudi()">Chiudi</button></div>');
    return;
  }
  if (!document.body.contains(el)) return;
  const nuovo = cambiaIndSepara({ ...att, ...opz.nuovo(att) });
  el.querySelector('.modal').innerHTML = `
    <div class="ui-dialog-body">
      <h2 id="cambia-ind-titolo" class="ui-dialog-title">Cambia indirizzo · ${escapeHtml(opz.numero)}</h2>
      ${att.nome ? `<p class="ui-dialog-note">${escapeHtml(att.nome)}</p>` : ''}
      ${opz.avviso ? `<p class="td-todo is-advice"><strong>${escapeHtml(opz.avviso)}</strong></p>` : ''}
      <div class="cambia-ind-griglia">
        <span></span><strong class="cambia-ind-col">Ora su Shopify</strong><strong class="cambia-ind-col is-nuovo">Nuovo</strong>
        ${CAMBIA_IND_CAMPI.map(([k, label]) => `
          <div class="cambia-ind-riga${String(nuovo[k] || '').trim() !== String(att[k] || '').trim() ? ' is-cambiato' : ''}">
            <label for="cambia-ind-${k}">${label}</label>
            <span class="cambia-ind-prima">${escapeHtml(att[k] || '') || '<small>—</small>'}</span>
            <input id="cambia-ind-${k}" class="form-input" data-campo="${k}" data-prima="${escapeHtml(att[k] || '')}" value="${escapeHtml(nuovo[k] || '')}"
              autocomplete="off" oninput="cambiaIndSegna(this)"${k === 'provincia' ? ' maxlength="2"' : ''}>
          </div>`).join('')}
      </div>
      <p class="cambia-ind-errore" role="alert" hidden></p>
    </div>
    <div class="ui-dialog-actions">
      <button type="button" class="btn btn-secondary" onclick="cambiaIndChiudi()">Annulla</button>
      <button type="button" class="btn btn-primary" data-ind-ok onclick="cambiaIndSalva()">Aggiorna su Shopify</button>
    </div>`;
  el.querySelector('.is-cambiato input, #cambia-ind-via')?.focus();
}

async function cambiaIndSalva() {
  const el = document.getElementById('cambia-ind-dialog');
  const ok = el?.querySelector('[data-ind-ok]');
  if (!ok || ok.disabled) return;
  const opz = cambiaIndOpzioni;
  if (!opz) return;
  const v = Object.fromEntries([...el.querySelectorAll('[data-campo]')].map(x => [x.dataset.campo, x.value.trim()]));
  const errore = el.querySelector('.cambia-ind-errore');
  const mostra = (msg) => { errore.textContent = msg; errore.hidden = false; };
  if (![...el.querySelectorAll('.cambia-ind-riga')].some(r => r.classList.contains('is-cambiato'))) return mostra('Non è cambiato niente.');
  if (!v.via || !v.cap || !v.citta) return mostra('Servono via, CAP e città.');
  ok.disabled = true; ok.textContent = 'Aggiorno…'; errore.hidden = true;
  try {
    const { data, error } = await supabaseClient.functions.invoke('ordini-dati', { body: {
      azione: 'cambia-indirizzo', ordine_id: opz.ordineId, fonte: opz.fonte, via: v.via, presso: v.presso, cap: v.cap, citta: v.citta,
      provincia: v.provincia.toUpperCase(), telefono: v.telefono } });
    if (error) {
      const dett = await error.context?.json?.().catch(() => null);
      throw new Error(dett?.error || error.message || 'Cambio non riuscito');
    }
    if (!data?.success) throw new Error(data?.error || 'Cambio non riuscito');
    if (!data.dopo) throw new Error('Cambio non disponibile: va pubblicata la funzione ordini-dati');
    cambiaIndChiudi();
    showToast(opz.fatto || `Indirizzo di ${opz.numero} aggiornato su Shopify`);
    await opz.onFatto?.(data);
  } catch (e) {
    mostra(e.message);
    ok.disabled = false; ok.textContent = 'Aggiorna su Shopify';
  }
}

