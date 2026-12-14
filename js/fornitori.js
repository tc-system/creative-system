/* Fornitori (sezione della navbar, 2026-12-13)
 * - Anagrafica completa dei fornitori (suppliers): dati societari, contatti, categoria.
 * - Spese per mese e per anno di ogni fornitore, spedizioni comprese, dai DDT confermati (dtf_acquisti).
 * - Carica DDT (lo stesso di Scorte, DtfAcq): ogni DDT, anche di abbigliamento; il fornitore nuovo si salva da solo
 *   con i dati societari letti sul documento, a quello già in anagrafica si completano i campi vuoti. */

const FORNITORI_CATEGORIE = { '': '—', abbigliamento: 'Abbigliamento', materiali: 'Materiali di stampa', altro: 'Altro' };
const MESI_BREVI = ['Gen', 'Feb', 'Mar', 'Apr', 'Mag', 'Giu', 'Lug', 'Ago', 'Set', 'Ott', 'Nov', 'Dic'];

const FornState = { categoria: 'tutti', cerca: '', anno: null, dettaglio: null };

// Importi di un DDT: merce (righe, o totale meno spedizione se le righe non hanno importi) e spedizione
function fornImporti(a) {
  const sped = Number(a.spedizione) || 0;
  let merce = (a.righe || []).reduce((t, r) => t + (Number(r.totale) || (Number(r.prezzo) || 0) * (Number(r.quantita) || 0)), 0);
  if (!merce && Number(a.totale) > 0) merce = Math.max(0, Number(a.totale) - sped);
  return { merce, sped, tot: merce + sped };
}

// DDT confermati di un fornitore: per collegamento o per nome
function fornDdt(f) {
  const n = String(f.nome || '').trim().toLowerCase();
  return DtfAcq.confermati().filter(a => a.supplier_id === f.id || (!a.supplier_id && String(a.fornitore || '').trim().toLowerCase() === n));
}

// Spese di un fornitore: mese corrente, anno scelto, totale e per mese dell'anno scelto
function fornSpese(f, anno) {
  const oggi = localISODate(new Date()), mese = oggi.slice(0, 7);
  const out = { mese: 0, anno: 0, spedAnno: 0, tot: 0, ddt: 0, mesi: Array.from({ length: 12 }, () => ({ merce: 0, sped: 0 })), ultimo: '' };
  for (const a of fornDdt(f)) {
    const d = String(a.data || a.creato || '').slice(0, 10), im = fornImporti(a);
    out.tot += im.tot; out.ddt++;
    if (d > out.ultimo) out.ultimo = d;
    if (d.startsWith(mese)) out.mese += im.tot;
    if (d.startsWith(String(anno))) {
      out.anno += im.tot; out.spedAnno += im.sped;
      const m = out.mesi[Number(d.slice(5, 7)) - 1]; if (m) { m.merce += im.merce; m.sped += im.sped; }
    }
  }
  return out;
}

function fornEur(n) { return n ? DtfAcq.eur(n) : '<span class="muted">—</span>'; }

function renderFornitoriPage() {
  const root = document.getElementById('fornitori-page-root');
  if (!root) return;
  if (!DtfAcq.lista && !DtfAcq.errore && Date.now() - DtfAcq.at > 5000) DtfAcq.carica();
  const anno = FornState.anno || new Date().getFullYear();
  const tutti = TCFactory.getSuppliers().map(f => ({ f, s: fornSpese(f, anno) }));
  const q = FornState.cerca.trim().toLowerCase();
  const lista = tutti
    .filter(x => FornState.categoria === 'tutti' || (x.f.categoria || '') === FornState.categoria)
    .filter(x => !q || [x.f.nome, x.f.ragione_sociale, x.f.piva, x.f.citta, x.f.email].some(v => String(v || '').toLowerCase().includes(q)))
    .sort((a, b) => b.s.anno - a.s.anno || a.f.nome.localeCompare(b.f.nome, 'it'));
  const somma = (k) => tutti.reduce((t, x) => t + x.s[k], 0);
  const anni = [...new Set([...DtfAcq.confermati().map(a => Number(String(a.data || a.creato || '').slice(0, 4))).filter(Boolean), new Date().getFullYear()])].sort();
  const arrivi = DtfAcq.arrivi();

  const meseNome = new Date().toLocaleDateString('it-IT', { month: 'long' });
  const cifra = (l, v, cls = '') => `<div class="forn-cifra ${cls} ${v ? '' : 'is-zero'}"><small>${l}</small><b>${v ? DtfAcq.eur(v) : '—'}</b></div>`;

  // Lista: solo nome e categoria più le tre spese; i dati societari si vedono aprendo il fornitore
  const righe = lista.map(({ f, s }) => `
    <button type="button" class="forn-riga ${f.categoria ? 'is-' + f.categoria : ''}" onclick="apriFornitore('${f.id}')">
      <span class="forn-riga-nome"><b>${escapeHtml(f.nome)}</b>${f.categoria ? `<span class="forn-cat is-${f.categoria}">${FORNITORI_CATEGORIE[f.categoria]}</span>` : ''}</span>
      ${cifra(meseNome, s.mese)}${cifra('Anno ' + anno, s.anno, 'is-anno')}${cifra('Spedizioni ' + anno, s.spedAnno)}
    </button>`).join('');

  root.innerHTML = `
    <div class="glass-card list-shell">
      <div class="scorte-testa">
        <div class="lav-boxes scorte-negozi ctrl-schede" role="group" aria-label="Categorie">
          ${[['tutti', 'Tutti'], ['abbigliamento', 'Abbigliamento'], ['materiali', 'Materiali di stampa'], ['altro', 'Altro']].map(([k, n]) => {
            const on = FornState.categoria === k;
            return `<button type="button" class="lav-box lav-box-riga ${on ? 'active' : ''}" aria-pressed="${on}" onclick="FornState.categoria='${k}';renderFornitoriPage()"><span class="lav-box-nome">${n}</span></button>`;
          }).join('')}
        </div>
        <div class="dff-barra">
          ${arrivi.map(a => `<button type="button" class="dff-arrivo" onclick="DtfAcq.apriArrivo('${a.id}')" title="DDT letto, da controllare e confermare">${Icons.package(16)}<span><b>Da confermare</b> ${escapeHtml(a.fornitore || 'DDT')}</span></button>`).join('')}
          <button type="button" class="btn btn-primary dff-ddt-btn" onclick="DtfAcq.apri()">${Icons.paperclip(15)} Carica DDT</button>
        </div>
      </div>
      <div class="forn-totali">
        ${cifra('Spesa di ' + meseNome, somma('mese'))}${cifra('Totale ' + anno, somma('anno'), 'is-anno')}${cifra('Spedizioni ' + anno, somma('spedAnno'))}
      </div>
      <div class="forn-toolbar">
        <div class="forn-anni">${anni.length < 2 ? '' : anni.map(y => `<button type="button" class="forn-filtro ${y === anno ? 'is-on' : ''}" onclick="FornState.anno=${y};renderFornitoriPage()">${y}</button>`).join('')}</div>
        <input class="form-input forn-cerca" type="search" placeholder="Cerca fornitore…" value="${escapeHtml(FornState.cerca)}"
          oninput="FornState.cerca=this.value;clearTimeout(window._fornT);window._fornT=setTimeout(()=>{renderFornitoriPage();const i=document.querySelector('.forn-cerca');if(i){i.focus();i.setSelectionRange(i.value.length,i.value.length);}},250)">
      </div>
      ${DtfAcq.errore ? `<p class="dff-consiglio is-rosso">Spese non caricate: ${escapeHtml(DtfAcq.errore)}</p>` : ''}
      ${lista.length ? `<div class="forn-lista">${righe}</div>` : '<div class="empty-list">Nessun fornitore.</div>'}
    </div>`;
}

// ── Scheda del fornitore: dati, spese mese per mese, DDT ──
function apriFornitore(id) {
  const f = TCFactory.getSupplier(id);
  if (!f) return;
  FornState.dettaglio = id;
  const anno = FornState.anno || new Date().getFullYear();
  const s = fornSpese(f, anno), ddt = fornDdt(f);
  const max = Math.max(1, ...s.mesi.map(m => m.merce + m.sped));
  const dato = (l, v) => `<div class="forn-dato"><small>${l}</small><span>${v ? escapeHtml(v) : '<span class="muted">—</span>'}</span></div>`;
  const sede = [f.indirizzo, [f.cap, f.citta, f.provincia && `(${f.provincia})`].filter(Boolean).join(' '), f.nazione].filter(Boolean).join(', ');
  const sito = f.sito ? `<a href="${escapeHtml(/^https?:\/\//i.test(f.sito) ? f.sito : 'https://' + f.sito)}" target="_blank" rel="noopener">${escapeHtml(f.sito.replace(/^https?:\/\//i, ''))}</a>` : '';
  const modal = document.getElementById('supplier-form-modal');
  modal.innerHTML = `
    <div class="modal forn-scheda" role="dialog" aria-modal="true" aria-labelledby="fs-title">
      <div class="modal-header">
        <h2 id="fs-title">${escapeHtml(f.nome)}${f.categoria ? ` <span class="forn-cat is-${f.categoria}">${FORNITORI_CATEGORIE[f.categoria]}</span>` : ''}</h2>
        <button class="btn-icon" onclick="closeModal('supplier-form-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <div class="modal-body">
        <div class="forn-dati">
          ${dato('Ragione sociale', f.ragione_sociale)}${dato('Partita IVA', f.piva)}${dato('Codice fiscale', f.codice_fiscale)}
          ${dato('Sede', sede)}${dato('PEC', f.pec)}${dato('Codice SDI', f.sdi)}
          ${dato('IBAN', f.iban)}${dato('Referente', f.referente)}${dato('Telefono', f.telefono)}
          ${dato('Email', f.email)}<div class="forn-dato"><small>Sito</small><span>${sito || '<span class="muted">—</span>'}</span></div>
        </div>
        ${f.note ? `<p class="forn-note">${escapeHtml(f.note)}</p>` : ''}
        <div class="forn-spese-testa">
          <div class="forn-kpi"><span>Questo mese</span><b>${DtfAcq.eur(s.mese)}</b></div>
          <div class="forn-kpi"><span>Anno ${anno}</span><b>${DtfAcq.eur(s.anno)}</b></div>
          <div class="forn-kpi"><span>Spedizioni ${anno}</span><b>${DtfAcq.eur(s.spedAnno)}</b></div>
          <div class="forn-kpi"><span>Totale</span><b>${DtfAcq.eur(s.tot)}</b></div>
        </div>
        <div class="forn-mesi">${s.mesi.map((m, i) => {
          const t = m.merce + m.sped;
          return `<div class="forn-mese ${t ? '' : 'is-vuoto'}" title="${MESI_BREVI[i]} ${anno}: merce ${DtfAcq.eur(m.merce)}, spedizioni ${DtfAcq.eur(m.sped)}">
            <div class="forn-barra"><i style="height:${Math.round(t / max * 100)}%"></i></div>
            <small>${MESI_BREVI[i]}</small><b>${t ? DtfAcq.eur(t).replace('€ ', '') : '—'}</b></div>`;
        }).join('')}</div>
        <div class="forn-ddt">
          <h3>DDT (${ddt.length})</h3>
          ${ddt.length ? ddt.map(a => {
            const im = fornImporti(a);
            return `<div class="forn-ddt-riga">
              <span>${DtfAcq.data(a.data)}</span><span>${a.numero ? `N. ${escapeHtml(a.numero)}` : '<span class="muted">senza numero</span>'}</span>
              <span>${(a.righe || []).length} ${(a.righe || []).length === 1 ? 'riga' : 'righe'}</span><span>merce ${DtfAcq.eur(im.merce)}</span><span>sped. ${DtfAcq.eur(im.sped)}</span><b>${DtfAcq.eur(im.tot)}</b>
              ${(a.allegati || []).length || a.file_path ? `<button type="button" class="btn btn-secondary btn-sm" onclick="DtfAcq.apriFile('${a.id}', 0)">Apri DDT</button>` : '<span></span>'}
            </div>`;
          }).join('') : '<p class="muted">Nessun DDT caricato per questo fornitore.</p>'}
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="closeModal('supplier-form-modal')">Chiudi</button>
        <button class="btn btn-primary" onclick="openSupplierForm('${f.id}')">${Icons.edit(14)} Modifica dati</button>
      </div>
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('supplier-form-modal'); };
}

window.renderFornitoriPage = renderFornitoriPage;
window.apriFornitore = apriFornitore;
