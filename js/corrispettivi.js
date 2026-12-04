/**
 * T&C Factory — Corrispettivi
 * Incassi giornalieri di ogni brand, con totale del mese.
 * Negozi Shopify come «Vendite totali» di Shopify (movimenti di vendita); Live Printing dai pagamenti Stripe.
 */

const CORR_BRAND = [
  { id: 'ciucciamilcalzino', label: 'Ciucciami il Calzino' },
  { id: 'bienjugado',        label: 'BienJugado' },
  { id: 'liveprinting',      label: 'Live Printing', stripe: true },
  { id: 'boxfactorylab',     label: 'Box Factory Lab' },
  { id: 'asteroidi',         label: 'Asteroidi Store' },
];

const Corrispettivi = {
  mese: localISODate(new Date()).slice(0, 7) + '-01',
  dati: {},          // { brand: { 'AAAA-MM-GG': { importo, ordini } } }
  caricato: null,    // mese dei dati in memoria
  errore: '',
  erroreStripe: '',
};

async function corrCarica() {
  const mese = Corrispettivi.mese;
  const [db, st] = await Promise.all([
    supabaseClient.rpc('tc_corrispettivi', { p_mese: mese }),
    supabaseClient.functions.invoke('corrispettivi-stripe', { body: { mese } }),
  ]);
  if (mese !== Corrispettivi.mese) return;       // nel frattempo si è cambiato mese
  Corrispettivi.dati = {};
  Corrispettivi.errore = db.error ? db.error.message : (db.data?.success ? '' : (db.data?.error || 'Errore'));
  Corrispettivi.erroreStripe = st.error ? 'Stripe non raggiungibile' : (st.data?.success ? '' : (st.data?.error || 'Errore Stripe'));
  const aggiungi = (brand, r) => {
    const g = ((Corrispettivi.dati[brand] ||= {})[r.giorno] ||= { importo: 0, ordini: 0 });
    g.importo += Number(r.importo) || 0;
    g.ordini  += Number(r.ordini) || 0;
  };
  (db.data?.righe || []).forEach(r => aggiungi(r.brand, r));
  (st.data?.success ? st.data.righe : []).forEach(r => aggiungi('liveprinting', r));
  Corrispettivi.caricato = mese;
  renderCorrispettiviPage();
}

function corrCambiaMese(delta) {
  const [a, m] = Corrispettivi.mese.split('-').map(Number);
  Corrispettivi.mese = localISODate(new Date(a, m - 1 + delta, 1));
  renderCorrispettiviPage();
}

function renderCorrispettiviPage() {
  const root = document.getElementById('corrispettivi-root');
  if (!root) return;
  if (!TCAuth.canViewCorrispettivi()) { root.innerHTML = ''; return; }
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
    <div class="corr-testa">
      <div class="corr-mese">
        <button type="button" class="btn btn-ghost btn-sm" onclick="corrCambiaMese(-1)" aria-label="Mese precedente">‹</button>
        <h2>${titolo}</h2>
        <button type="button" class="btn btn-ghost btn-sm" onclick="corrCambiaMese(1)" aria-label="Mese successivo">›</button>
      </div>
      <span class="corr-nota">Shopify: vendite totali come nei report Shopify · Live Printing: pagamenti Stripe</span>
    </div>

    <div class="corr-totali">
      ${CORR_BRAND.map(b => `
        <div class="glass-card stat-card corr-card">
          <div class="stat-card-label">${b.label}</div>
          <div class="stat-card-value">${pronto ? euro(totBrand(b.id)) : '…'}</div>
          ${b.stripe && pronto && Corrispettivi.erroreStripe ? `<div class="corr-avviso">${escapeHtml(Corrispettivi.erroreStripe)}</div>` : ''}
          <button type="button" class="btn btn-secondary btn-sm" onclick="corrPdf('${b.id}')" ${pronto ? '' : 'disabled'}>PDF</button>
        </div>`).join('')}
      <div class="glass-card stat-card corr-card corr-card-tot">
        <div class="stat-card-label">Totale mese</div>
        <div class="stat-card-value">${pronto ? euro(totMese) : '…'}</div>
      </div>
    </div>

    <div class="glass-card page-card list-shell">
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
                  const o = Corrispettivi.dati[b.id]?.[g];
                  return `<td class="num" ${o ? `title="${o.ordini} ${o.ordini === 1 ? 'ordine' : 'ordini'}"` : ''}>${fmt(val(b.id, g))}</td>`;
                }).join('')}
                <td class="num corr-tot">${fmt(totGiorno(g))}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`}
    </div>`;
}

// PDF del mese per un brand: un giorno per riga, con ordini e importo
function corrPdf(brandId) {
  if (!window.jspdf?.jsPDF) { showToast('PDF non disponibile: ricarica la pagina e riprova', 'error'); return; }
  const b = CORR_BRAND.find(x => x.id === brandId);
  const [anno, mese] = Corrispettivi.mese.split('-').map(Number);
  const nGiorni = new Date(anno, mese, 0).getDate();
  const titolo = new Date(anno, mese - 1, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
  const dati = Corrispettivi.dati[brandId] || {};
  const soldi = (n) => '€ ' + (Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  let totale = 0, ordini = 0;
  const body = Array.from({ length: nGiorni }, (_, i) => {
    const g = `${Corrispettivi.mese.slice(0, 8)}${String(i + 1).padStart(2, '0')}`;
    const v = dati[g];
    totale += v?.importo || 0; ordini += v?.ordini || 0;
    const giorno = new Date(g + 'T12:00:00').toLocaleDateString('it-IT', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    return [giorno, v?.ordini || '—', v ? soldi(v.importo) : '—'];
  });

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const M = 14, INK = [34, 38, 44], MUTED = [111, 118, 134], LIGHT = [244, 246, 252];
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...MUTED);
  doc.text('CORRISPETTIVI', M, 16);
  doc.setFontSize(20); doc.setTextColor(...INK);
  doc.text(b.label, M, 25);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(...MUTED);
  doc.text(titolo.charAt(0).toUpperCase() + titolo.slice(1), M, 32);

  const head = [['Giorno', b.stripe ? 'Pagamenti' : 'Ordini', 'Importo']];
  const foot = [['Totale mese', String(ordini), soldi(totale)]];
  const ultima = 2;
  doc.autoTable({
    startY: 38, margin: { left: M, right: M }, head, body, foot, showFoot: 'lastPage',
    styles: { font: 'helvetica', fontSize: 9, cellPadding: { top: 1.8, bottom: 1.8, left: 2, right: 2 },
      textColor: INK, lineColor: [226, 229, 238], lineWidth: { bottom: 0.2 } },
    headStyles: { fillColor: INK, textColor: 255, fontStyle: 'bold', fontSize: 8, lineWidth: 0 },
    footStyles: { fillColor: INK, textColor: 255, fontStyle: 'bold', fontSize: 10, lineWidth: 0 },
    alternateRowStyles: { fillColor: LIGHT },
    columnStyles: { 1: { halign: 'center', cellWidth: 24 }, 2: { halign: 'right', cellWidth: 40 } },
    didParseCell: (c) => {
      if (c.section !== 'body') c.cell.styles.halign = c.column.index === ultima ? 'right' : (c.column.index ? 'center' : 'left');
    },
  });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...MUTED);
  doc.text(b.stripe
    ? 'Pagamenti Stripe riusciti nel giorno (ora italiana), esclusi quelli rimborsati.'
    : 'Come «Vendite totali» di Shopify (ora italiana): ordini del giorno, più modifiche, meno rimborsi e annulli nel giorno in cui avvengono; carte regalo escluse.', M, doc.lastAutoTable.finalY + 6);
  doc.save(`corrispettivi-${brandId}-${Corrispettivi.mese.slice(0, 7)}.pdf`);
}
