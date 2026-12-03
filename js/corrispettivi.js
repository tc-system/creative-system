/**
 * T&C Factory — Corrispettivi
 * Incassi giornalieri di ogni brand, con totale del mese.
 * I negozi Shopify si calcolano dagli ordini pagati; Live Printing si scrive a mano.
 */

const CORR_BRAND = [
  { id: 'ciucciamilcalzino', label: 'Ciucciami il Calzino' },
  { id: 'bienjugado',        label: 'BienJugado' },
  { id: 'liveprinting',      label: 'Live Printing', manuale: true },
  { id: 'boxfactorylab',     label: 'Box Factory Lab' },
  { id: 'asteroidi',         label: 'Asteroidi Store' },
];

const Corrispettivi = {
  mese: localISODate(new Date()).slice(0, 7) + '-01',
  dati: {},          // { brand: { 'AAAA-MM-GG': { importo, ordini } } }
  caricato: null,    // mese dei dati in memoria
  errore: '',
};

async function corrCarica() {
  const mese = Corrispettivi.mese;
  const { data, error } = await supabaseClient.rpc('tc_corrispettivi', { p_mese: mese });
  if (mese !== Corrispettivi.mese) return;       // nel frattempo si è cambiato mese
  Corrispettivi.dati = {};
  Corrispettivi.errore = error ? error.message : (data?.success ? '' : (data?.error || 'Errore'));
  (data?.righe || []).forEach(r => {
    const b = (Corrispettivi.dati[r.brand] ||= {});
    const g = (b[r.giorno] ||= { importo: 0, ordini: 0 });
    g.importo += Number(r.importo) || 0;
    g.ordini  += Number(r.ordini) || 0;
  });
  Corrispettivi.caricato = mese;
  renderCorrispettiviPage();
}

function corrCambiaMese(delta) {
  const [a, m] = Corrispettivi.mese.split('-').map(Number);
  Corrispettivi.mese = localISODate(new Date(a, m - 1 + delta, 1));
  renderCorrispettiviPage();
}

async function corrSalva(input, giorno) {
  const testo = input.value.trim().replace(/[€\s.]/g, '').replace(',', '.');
  const importo = testo === '' ? null : Number(testo);
  if (importo !== null && (!isFinite(importo) || importo < 0)) { showToast('Importo non valido', 'error'); input.focus(); return; }
  const { data, error } = await supabaseClient.rpc('tc_corrispettivo_salva', { p_brand: 'liveprinting', p_giorno: giorno, p_importo: importo });
  if (error || !data?.success) { showToast(error?.message || data?.error || 'Non salvato', 'error'); return; }
  const b = (Corrispettivi.dati.liveprinting ||= {});
  if (importo === null) delete b[giorno]; else b[giorno] = { importo, ordini: 0 };
  renderCorrispettiviPage();
}

function renderCorrispettiviPage() {
  const root = document.getElementById('corrispettivi-root');
  if (!root) return;
  if (!TCAuth.canViewEconomics()) { root.innerHTML = ''; return; }
  if (Corrispettivi.caricato !== Corrispettivi.mese) corrCarica();

  const [anno, mese] = Corrispettivi.mese.split('-').map(Number);
  const nGiorni = new Date(anno, mese, 0).getDate();
  const oggi = localISODate(new Date());
  const titolo = new Date(anno, mese - 1, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
  const pronto = Corrispettivi.caricato === Corrispettivi.mese;
  const giorni = Array.from({ length: nGiorni }, (_, i) => `${Corrispettivi.mese.slice(0, 8)}${String(i + 1).padStart(2, '0')}`);

  const val = (b, g) => Corrispettivi.dati[b]?.[g]?.importo || 0;
  const totBrand = (b) => giorni.reduce((s, g) => s + val(b, g), 0);
  const totGiorno = (g) => CORR_BRAND.reduce((s, b) => s + val(b.id, g), 0);
  const totMese = CORR_BRAND.reduce((s, b) => s + totBrand(b.id), 0);
  const fmt = (n) => n ? euro(n) : '<span class="corr-zero">—</span>';

  root.innerHTML = `
    <div class="glass-card page-card list-shell">
      <div class="table-toolbar corr-testa">
        <div class="corr-mese">
          <button type="button" class="btn btn-ghost btn-sm" onclick="corrCambiaMese(-1)" aria-label="Mese precedente">‹</button>
          <h2>${titolo}</h2>
          <button type="button" class="btn btn-ghost btn-sm" onclick="corrCambiaMese(1)" aria-label="Mese successivo">›</button>
        </div>
        <span class="corr-nota">Shopify: ordini pagati del giorno · Live Printing: da scrivere a mano</span>
      </div>
      ${Corrispettivi.errore ? `<div class="empty-list">${escapeHtml(Corrispettivi.errore)}</div>` : !pronto ? `<div class="empty-list">Caricamento…</div>` : `
      <div class="table-scroll">
        <table class="data-table corr-tabella">
          <thead><tr>
            <th>Giorno</th>
            ${CORR_BRAND.map(b => `<th class="num">${b.label}</th>`).join('')}
            <th class="num">Totale</th>
          </tr></thead>
          <tbody>
            ${giorni.map(g => {
              const d = new Date(g + 'T12:00:00');
              const festivo = d.getDay() === 0 || d.getDay() === 6;
              return `<tr class="${g === oggi ? 'corr-oggi' : ''} ${festivo ? 'corr-weekend' : ''}">
                <td class="cell-date">${d.toLocaleDateString('it-IT', { weekday: 'short', day: '2-digit' })}</td>
                ${CORR_BRAND.map(b => {
                  if (b.manuale) {
                    const v = Corrispettivi.dati[b.id]?.[g];
                    return `<td class="num"><input class="form-input corr-input" inputmode="decimal" aria-label="${b.label} ${g}"
                      value="${v ? v.importo.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''}"
                      placeholder="—" onchange="corrSalva(this, '${g}')" onkeydown="if(event.key==='Enter')this.blur()"></td>`;
                  }
                  const o = Corrispettivi.dati[b.id]?.[g];
                  return `<td class="num" ${o ? `title="${o.ordini} ${o.ordini === 1 ? 'ordine' : 'ordini'}"` : ''}>${fmt(val(b.id, g))}</td>`;
                }).join('')}
                <td class="num corr-tot">${fmt(totGiorno(g))}</td>
              </tr>`;
            }).join('')}
          </tbody>
          <tfoot><tr>
            <td>Totale mese</td>
            ${CORR_BRAND.map(b => `<td class="num">${euro(totBrand(b.id))}</td>`).join('')}
            <td class="num">${euro(totMese)}</td>
          </tr></tfoot>
        </table>
      </div>`}
    </div>`;
}
