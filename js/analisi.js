/**
 * T&C Factory — Analisi (sezione della navbar, dal 2026-12-14)
 *
 * Analytics, Report e ADV dei negozi Shopify: prima erano schede di Brand. Stessa grafica di Brand
 * (loghi dei negozi in alto, schede come i box di Ordini). Solo chi ha la gestione economica.
 *  #/analisi                      → il primo negozio dell'ordine di Brand, su Analytics
 *  #/analisi/<negozio>/<scheda>   → quel negozio e quella scheda (analytics, report, adv, live)
 * I vecchi indirizzi #/comunicazione/<negozio>/analytics|report|adv arrivano qui.
 */

const ANALISI_SCHEDE = [
  { id: 'analytics', label: 'Analytics' },
  { id: 'report',    label: 'Report' },
  { id: 'adv',       label: 'ADV' },
  { id: 'live',      label: 'Live' },
];
const ANALISI_NEGOZI = ['ciucciamilcalzino', 'bienjugado', 'boxfactorylab', 'asteroidi'];

const Analisi = { negozio: null, canale: null };

// Negozi nell'ordine scelto in Brand (trascinando i loghi), solo quelli Shopify
const analisiNegozi = () => comOrdine().filter(n => ANALISI_NEGOZI.includes(n.id));

function openAnalisiPage() {
  const [neg, sch] = (Nav.param || '').split('/');
  Analisi.negozio = ANALISI_NEGOZI.includes(neg) ? neg : analisiNegozi()[0].id;
  Analisi.canale = ANALISI_SCHEDE.some(s => s.id === sch) ? sch : 'analytics';
  renderAnalisiPage();
}

function analisiScegli(negozio, scheda) { Nav.go('analisi', `${negozio}/${scheda}`); }

function renderAnalisiPage() {
  const root = document.getElementById('analisi-root');
  if (!root || Nav.current !== 'analisi') return;
  const negozio = comNegozio(Analisi.negozio);
  root.innerHTML = `<div class="com-page">
    <div class="com-negozi-bar" role="tablist" aria-label="Negozio">
      ${analisiNegozi().map(n => `<button type="button" class="glass-card com-negozio-btn analisi-negozio ${n.id === Analisi.negozio ? 'is-on' : ''}" role="tab"
        aria-selected="${n.id === Analisi.negozio}" aria-label="${escapeHtml(n.label)}" title="${escapeHtml(n.label)}"
        onclick="analisiScegli('${n.id}', '${Analisi.canale}')"><img src="${n.logo}" alt="" draggable="false"></button>`).join('')}
    </div>
    <div class="com-canali analisi-schede" role="tablist" aria-label="Scheda">
      ${ANALISI_SCHEDE.map(s => `<button type="button" class="com-canale ${s.id === Analisi.canale ? 'is-on' : ''}" role="tab" aria-selected="${s.id === Analisi.canale}"
        onclick="analisiScegli('${Analisi.negozio}', '${s.id}')">${COM_LOGHI[s.id]()}<span>${s.label}</span></button>`).join('')}
    </div>
    <div class="com-body">${Analisi.canale === 'report' ? renderReport(negozio) : Analisi.canale === 'adv' ? renderAdv(negozio) : Analisi.canale === 'live' ? renderLive(negozio) : renderAnalytics(negozio)}</div>
  </div>`;
}
