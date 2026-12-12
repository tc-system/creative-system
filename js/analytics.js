/**
 * T&C Factory — Brand → Analytics (negozi Shopify)
 *
 * Vendite ed evasione del negozio mese per mese e nel totale dell'anno, a confronto con l'anno prima
 * (sql/analytics-brand.sql, tc_brand_analytics). Le vendite sono come «Vendite totali» di Shopify e come
 * i Corrispettivi: ogni movimento (vendita, modifica, rimborso) nel suo giorno.
 * Anno in corso: il confronto è con lo stesso periodo dell'anno prima (fino allo stesso giorno).
 * Grafici in SVG disegnati qui, alla larghezza del riquadro; si ridisegnano quando cambia la finestra.
 *  #/comunicazione/<negozio>/analytics   (solo chi ha la gestione economica)
 */

const AN_COLORI = { ciucciamilcalzino: '#ec4899', bienjugado: '#f59e0b', boxfactorylab: '#6366f1', asteroidi: '#0d9488' };
const AN_MESI = ['Gen', 'Feb', 'Mar', 'Apr', 'Mag', 'Giu', 'Lug', 'Ago', 'Set', 'Ott', 'Nov', 'Dic'];
const AN_MESI_LUNGHI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const AN_GIORNI = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];
const AN_GIORNI_LUNGHI = ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'];
// Evasione: scala di un solo colore, più scuro = più veloce (validata per chi distingue male i colori)
const AN_EVASIONE = [
  { k: 'ev0', label: 'In giornata' },
  { k: 'ev1', label: 'Il giorno dopo' },
  { k: 'ev2', label: 'In 2 giorni' },
  { k: 'ev3', label: '3 giorni o più' },
  { k: 'non_spediti', label: 'Non ancora spediti' },
];
const AN_PAGAMENTI = { shopify_payments: 'Carta (Shopify Payments)', paypal: 'PayPal', 'Bank Deposit': 'Bonifico', manual: 'Manuale', shop_cash: 'Shop Cash', gift_card: 'Carta regalo', Altro: 'Altro' };

const Analytics = { anno: {}, dati: {}, errore: {}, inCorso: {} };

const anChiave = (negozio, anno) => `${negozio}|${anno}`;
const anEuro = (v, dec = 0) => (v ?? 0).toLocaleString('it-IT', { style: 'currency', currency: 'EUR', minimumFractionDigits: dec, maximumFractionDigits: dec });
const anNum = (v, dec = 0) => (v ?? 0).toLocaleString('it-IT', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const anPct = (n, tot, dec = 0) => tot ? `${anNum(n * 100 / tot, dec)}%` : '—';
const anEuroBreve = (v) => Math.abs(v) >= 1000 ? `${anNum(v / 1000, Math.abs(v) >= 10000 ? 0 : 1)}k €` : `${anNum(v)} €`;
const anSomma = (arr, k) => arr.reduce((s, x) => s + (Number(typeof k === 'function' ? k(x) : x[k]) || 0), 0);
const anAnnoOggi = () => Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }).slice(0, 4));

async function anCarica(negozio, anno) {
  const chiave = anChiave(negozio, anno);
  if (Analytics.inCorso[chiave]) return;
  Analytics.inCorso[chiave] = true;
  delete Analytics.errore[chiave];
  try {
    const { data, error } = await supabaseClient.rpc('tc_brand_analytics', { p_store: negozio, p_anno: anno });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Dati non disponibili');
    Analytics.dati[chiave] = data;
  } catch (e) {
    Analytics.errore[chiave] = /function .* does not exist|Could not find the function/i.test(e.message || '')
      ? 'Esegui lo script sql/analytics-brand.sql su Supabase.' : (e.message || String(e));
  }
  Analytics.inCorso[chiave] = false;
  if (Nav.current === 'comunicazione' && Comun.canale === 'analytics' && Comun.negozio === negozio) renderComunicazionePage();
}

function anScegliAnno(negozio, anno) {
  Analytics.anno[negozio] = anno;
  renderComunicazionePage();
}
function anAggiorna(negozio) {
  delete Analytics.dati[anChiave(negozio, Analytics.anno[negozio])];
  renderComunicazionePage();
}

// ── Numeri dell'anno e del periodo di confronto ──
function anRiepilogo(d) {
  const anno = d.anno, oggi = d.oggi, annoOggi = Number(oggi.slice(0, 4));
  const inCorso = anno === annoOggi;
  const meseFine = inCorso ? Number(oggi.slice(5, 7)) : 12;
  const finePrima = inCorso ? `${anno - 1}${oggi.slice(4)}` : `${anno - 1}-12-31`;
  const mesi = d.mesi.filter(m => m.anno === anno);
  const mesiPrima = d.mesi.filter(m => m.anno === anno - 1);
  const fino = (arr) => arr.filter(m => m.mese <= meseFine);
  const giorniAnno = (a, fine) => d.giorni.filter(([g]) => g.startsWith(`${a}-`) && (!fine || g <= fine));
  const ordiniAnno = (a, fine) => d.giorni_ordini.filter(([g]) => g.startsWith(`${a}-`) && (!fine || g <= fine));
  const blocco = (ms, giorni, ordini) => {
    const netto = anSomma(giorni, x => x[1]);
    const nOrd = anSomma(ordini, x => x[1]);
    const lordo = anSomma(ms, 'lordo'), rimborsi = anSomma(ms, 'rimborsi');
    const spediti = anSomma(ms, 'spediti');
    const pesata = (k, peso) => { const p = anSomma(ms, peso); return p ? anSomma(ms, m => (m[k] || 0) * (m[peso] || 0)) / p : null; };
    return {
      netto, ordini: nOrd, scontrino: nOrd ? netto / nOrd : null,
      articoli: anSomma(ms, 'articoli'), lordo, rimborsi,
      art_ordine: nOrd ? anSomma(ms, 'articoli') / nOrd : null,
      rimborsi_pct: lordo ? rimborsi * 100 / lordo : null,
      spediti, veloci: spediti ? (anSomma(ms, 'ev0') + anSomma(ms, 'ev1')) * 100 / spediti : null,
      evasione: pesata('media_evasione', 'spediti'), consegna: pesata('media_consegna', 'consegnati'),
      consegnati: anSomma(ms, 'consegnati'), giacenze: anSomma(ms, 'giacenze'), annullati: anSomma(ms, 'annullati'),
      nuovi: anSomma(ms, 'nuovi'), clienti_mese: anSomma(ms, 'clienti'),
    };
  };
  const cur = blocco(mesi, giorniAnno(anno), ordiniAnno(anno));
  const prima = blocco(fino(mesiPrima), giorniAnno(anno - 1, finePrima), ordiniAnno(anno - 1, finePrima));
  // L'anno prima si confronta solo se nel gestionale c'è tutto (dati da prima del 1° gennaio) e non è quasi vuoto;
  // altrimenti i numeri si confrontano con il mese prima: l'ultimo mese chiuso contro quello prima
  const annoPrimaCompleto = !!d.dal && d.dal <= `${anno - 1}-01-01` && prima.ordini >= cur.ordini * 0.2;
  let mese = null;
  if (!annoPrimaCompleto) {
    const ultimo = inCorso ? meseFine - 1 : 12;
    const mA = mesi.find(m => m.mese === ultimo), mB = ultimo > 1 ? mesi.find(m => m.mese === ultimo - 1) : mesiPrima.find(m => m.mese === 12);
    const solo = (mm, a, mn) => mm ? blocco([mm], d.giorni.filter(([g]) => g.startsWith(`${a}-${String(mn).padStart(2, '0')}`)), d.giorni_ordini.filter(([g]) => g.startsWith(`${a}-${String(mn).padStart(2, '0')}`))) : null;
    if (mA && mB && (mB.ordini || mB.netto)) {
      mese = {
        cur: solo(mA, anno, ultimo), prima: solo(mB, ultimo > 1 ? anno : anno - 1, ultimo > 1 ? ultimo - 1 : 12),
        nome: `${AN_MESI[ultimo - 1].toLowerCase()} su ${AN_MESI[(ultimo + 10) % 12].toLowerCase()}`,
      };
    }
  }
  return { inCorso, meseFine, finePrima, mesi, mesiPrima, cur, prima, annoPrimaCompleto, mese };
}

// Differenza con l'anno prima: freccia e segno, il colore non è da solo; «meglio» dipende dal numero
function anDelta(cur, prima, { meglioGiu = false, punti = false } = {}) {
  if (cur == null || prima == null || (!punti && !prima)) return '<span class="an-delta is-nuovo">nessun confronto</span>';
  const diff = punti ? cur - prima : (cur - prima) * 100 / Math.abs(prima);
  if (Math.abs(diff) < 0.5) return `<span class="an-delta is-pari">= uguale</span>`;
  const su = diff > 0, buono = meglioGiu ? !su : su;
  const testo = `${su ? '+' : '−'}${anNum(Math.abs(diff), Math.abs(diff) < 10 ? 1 : 0)}${punti ? ' punti' : '%'}`;
  return `<span class="an-delta ${buono ? 'is-buono' : 'is-male'}"><span aria-hidden="true">${su ? '▲' : '▼'}</span> ${testo}</span>`;
}

function renderAnalytics(negozio) {
  const anno = Analytics.anno[negozio.id] || anAnnoOggi();
  Analytics.anno[negozio.id] = anno;
  const chiave = anChiave(negozio.id, anno);
  const d = Analytics.dati[chiave], err = Analytics.errore[chiave];
  if (!d && !err) anCarica(negozio.id, anno);
  const colore = AN_COLORI[negozio.id] || 'var(--accent)';
  const anni = [...new Set([...(d?.anni || Analytics.dati[anChiave(negozio.id, anAnnoOggi())]?.anni || []), anAnnoOggi()])].sort((a, b) => b - a);
  const testa = `
    <div class="an-testa">
      <div class="an-titolo">
        <img src="${negozio.logo}" alt="" class="an-logo">
        <div><h2>Analytics</h2><p>${escapeHtml(negozio.label)} · vendite ed evasione</p></div>
      </div>
      <div class="an-anni" role="group" aria-label="Anno">
        ${anni.map(a => `<button type="button" class="an-anno ${a === anno ? 'is-on' : ''}" aria-pressed="${a === anno}" onclick="anScegliAnno('${negozio.id}', ${a})">${a}</button>`).join('')}
      </div>
    </div>`;
  if (err) return `<div class="an-page" style="--an-c:${colore}">${testa}<div class="glass-card an-card"><div class="empty-list">${escapeHtml(err)}</div></div></div>`;
  if (!d) return `<div class="an-page" style="--an-c:${colore}">${testa}<div class="glass-card an-card an-attesa"><div class="an-spinner" aria-hidden="true"></div><p>Sto calcolando vendite ed evasione del ${anno}…</p></div></div>`;

  const r = anRiepilogo(d);
  const c = r.cur, p = r.prima;
  // Differenza: con l'anno prima se completo, se no l'ultimo mese chiuso contro quello prima (scritto accanto)
  const dl = (k, opz) => {
    if (r.annoPrimaCompleto) return anDelta(c[k], p[k], opz);
    if (!r.mese) return '<span class="an-delta is-nuovo">nessun confronto</span>';
    return `${anDelta(r.mese.cur[k], r.mese.prima[k], opz)}<span class="an-kpi-conf">${r.mese.nome}</span>`;
  };
  const prec = (testo) => r.annoPrimaCompleto ? testo : '';
  const periodo = r.inCorso ? `${AN_MESI_LUNGHI[0]}–${d.oggi.slice(8, 10).replace(/^0/, '')} ${AN_MESI_LUNGHI[r.meseFine - 1]}` : 'tutto l\'anno';
  const confronto = r.annoPrimaCompleto ? `Confronti con lo ${r.inCorso ? `stesso periodo del ${anno - 1}` : anno - 1}`
    : `Il ${anno - 1} nel gestionale è incompleto: le frecce confrontano l'ultimo mese chiuso con quello prima`;
  const primoGiorno = d.dal ? new Date(`${d.dal}T12:00:00`).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }) : null;
  if (!c.ordini && !c.netto) return `<div class="an-page" style="--an-c:${colore}">${testa}
    <div class="glass-card empty-state"><h2>Nessun ordine nel ${anno}</h2><p>${primoGiorno ? `Il primo ordine nel gestionale è del ${primoGiorno}.` : 'Non ci sono ancora ordini nel gestionale.'}</p></div></div>`;

  const kpi = (label, valore, delta, sotto = '', grande = false) => `
    <div class="an-kpi ${grande ? 'is-grande' : ''}">
      <span class="an-kpi-label">${label}</span>
      <strong class="an-kpi-val">${valore}</strong>
      <span class="an-kpi-sotto">${delta}${sotto ? `<span>${sotto}</span>` : ''}</span>
    </div>`;
  const cli = d.clienti || {};
  // Due serie (anno e anno prima): legenda; una sola serie: niente legenda
  const legAnni = r.annoPrimaCompleto ? `<div class="an-legenda"><span><i class="an-sw" style="background:var(--an-c)"></i>${anno}</span><span><i class="an-sw is-linea"></i>${anno - 1}</span></div>` : '';
  const mesiAttivi = r.mesi.filter(m => m.ordini || m.netto);
  const migliore = mesiAttivi.reduce((b, m) => (!b || m.netto > b.netto ? m : b), null);

  const html = `
  <div class="an-page" style="--an-c:${colore}">
    ${testa}
    <div class="an-periodo">
      <span><b>${anno}</b> · ${periodo}</span>
      <span>${confronto}</span>
      ${primoGiorno ? `<span>Dati dal ${primoGiorno}</span>` : ''}
      <button type="button" class="an-link" onclick="anAggiorna('${negozio.id}')">Aggiorna</button>
    </div>

    <section class="an-kpis" aria-label="Numeri dell'anno">
      ${kpi('Vendite nette', anEuro(c.netto), dl('netto'), prec(`${anEuro(p.netto)} nel ${anno - 1}`), true)}
      ${kpi('Ordini', anNum(c.ordini), dl('ordini'), prec(`${anNum(p.ordini)} nel ${anno - 1}`), true)}
      ${kpi('Ordine medio', anEuro(c.scontrino, 2), dl('scontrino'), `${anNum(c.art_ordine || 0, 1)} articoli per ordine`)}
      ${kpi('Articoli venduti', anNum(c.articoli), dl('articoli'))}
      ${kpi('Clienti', anNum(cli.totali), `<span class="an-delta is-pari">${anPct(cli.ritorno, cli.totali, 1)} tornati</span>`, `${anNum(cli.piu_ordini)} con più ordini`)}
      ${kpi('Rimborsi', anEuro(c.rimborsi), dl('rimborsi_pct', { meglioGiu: true, punti: true }), `${anNum(c.rimborsi_pct || 0, 1)}% del venduto`)}
      ${kpi('Evasione media · giorni lavorativi', c.evasione == null ? '—' : `${anNum(c.evasione, 2)} gg`, dl('evasione', { meglioGiu: true }), c.veloci == null ? '' : `${anNum(c.veloci, 1)}% spediti entro 1 giorno`)}
      ${kpi('Consegna GLS', c.consegna == null ? '—' : `${anNum(c.consegna, 1)} gg`, dl('consegna', { meglioGiu: true }), `${anNum(c.consegnati)} consegnati · ${anNum(c.giacenze)} giacenze`)}
    </section>

    <section class="glass-card an-card an-span-2">
      <header class="an-card-head">
        <div><h3>Vendite per mese</h3><p>Vendite nette di ogni mese${migliore ? ` · mese migliore <b>${AN_MESI_LUNGHI[migliore.mese - 1]}</b> con ${anEuro(migliore.netto)}` : ''}</p></div>
        ${legAnni}
      </header>
      <div class="an-chart" data-an="vendite" style="height:280px"></div>
    </section>

    <section class="glass-card an-card an-span-2">
      <header class="an-card-head">
        <div><h3>Andamento dell'anno</h3><p>Vendite nette sommate giorno per giorno · passa sopra per vedere un giorno</p></div>
        ${legAnni}
      </header>
      <div class="an-chart" data-an="cumulato" style="height:260px"></div>
    </section>

    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Ordini per mese</h3><p>Ordini arrivati, annullati esclusi</p></div>
          ${legAnni}</header>
        <div class="an-chart" data-an="ordini" style="height:220px"></div>
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Ordine medio</h3><p>Valore medio di un ordine (vendite nette diviso ordini), mese per mese</p></div>
          ${legAnni}</header>
        <div class="an-chart" data-an="scontrino" style="height:220px"></div>
      </section>
    </div>

    <section class="glass-card an-card an-span-2">
      <header class="an-card-head">
        <div><h3>Velocità di evasione</h3><p>Giorni lavorativi dall'ordine alla spedizione · ${c.spediti ? `<b>${anPct(anSomma(r.mesi, 'ev0') + anSomma(r.mesi, 'ev1'), c.spediti)}</b> partiti entro il giorno dopo` : 'nessuna spedizione'}</p></div>
        <div class="an-legenda">${AN_EVASIONE.map((e, i) => `<span><i class="an-sw an-ev-${i}"></i>${e.label}</span>`).join('')}</div>
      </header>
      <div class="an-chart" data-an="evasione" style="height:240px"></div>
    </section>

    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Quando arrivano gli ordini</h3><p>${anPicco(d)}</p></div></header>
        <div class="an-chart" data-an="ore" style="height:236px"></div>
        <div class="an-scala"><span>meno</span><i></i><span>più ordini</span></div>
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Clienti nuovi e di ritorno</h3><p>Nuovi: al primo ordine nel negozio</p></div>
          <div class="an-legenda"><span><i class="an-sw" style="background:var(--an-c)"></i>Nuovi</span><span><i class="an-sw an-sw-ink"></i>Di ritorno</span></div></header>
        <div class="an-chart" data-an="clienti" style="height:236px"></div>
      </section>
    </div>

    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Prodotti più venduti</h3><p>Pezzi venduti nel ${anno} · quota sul totale</p></div></header>
        ${anBarre(d.prodotti.slice(0, 10).map(x => ({ nome: x.titolo, v: x.qnt, testo: `${anNum(x.qnt)} pz`, sotto: `${anPct(x.qnt, c.articoli, 1)} · ${anNum(x.ordini)} ordini` })))}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Dove spediamo</h3><p>Province italiane per numero di ordini · ${anNum(d.regioni_tot)} province raggiunte</p></div></header>
        ${anBarre(d.province.filter(x => x.nome !== '?').slice(0, 10).map(x => ({ nome: x.nome.toLowerCase(), v: x.ordini, testo: `${anNum(x.ordini)}`, sotto: `${anPct(x.ordini, c.ordini, 1)} · ${anEuro(x.vendite)}` })), true)}
        ${d.paesi.length > 1 ? `<div class="an-paesi">${d.paesi.map(x => `<span><b>${escapeHtml(x.nome)}</b> ${anNum(x.ordini)}</span>`).join('')}</div>` : ''}
      </section>
    </div>

    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Pagamenti</h3><p>Come pagano i clienti</p></div></header>
        ${anMix(d.pagamento.map(x => ({ nome: x.nome.split(/,\s*/).map(p => AN_PAGAMENTI[p] || p.replace(/_/g, ' ')).join(' + '), n: x.ordini })))}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Spedizione scelta</h3><p>Tariffa di spedizione degli ordini</p></div></header>
        ${anMix(d.spedizione.map(x => ({ nome: x.nome, n: x.ordini })))}
      </section>
    </div>

    <section class="glass-card an-card an-span-2">
      <header class="an-card-head"><div><h3>Mese per mese</h3><p>Tutti i numeri del ${anno} · giorni lavorativi (sabato, domenica e festivi esclusi)</p></div></header>
      ${anTabella(d, r)}
    </section>
  </div>`;
  requestAnimationFrame(() => anDisegna(d, r));
  return html;
}

function anPicco(d) {
  if (!d.ore.length) return 'Giorno della settimana e ora';
  const max = d.ore.reduce((b, x) => (x[2] > b[2] ? x : b));
  const perGiorno = Array(7).fill(0);
  for (const [g, , n] of d.ore) perGiorno[g - 1] += n;
  const g = perGiorno.indexOf(Math.max(...perGiorno));
  return `Picco il <b>${AN_GIORNI_LUNGHI[max[0] - 1]} alle ${max[1]}</b> · il giorno con più ordini è il <b>${AN_GIORNI_LUNGHI[g]}</b>`;
}

// Barre orizzontali (HTML): nome, barra, numero, sotto la quota
function anBarre(righe, capitalizza = false) {
  if (!righe.length) return '<div class="empty-list">Niente da mostrare.</div>';
  const max = Math.max(...righe.map(x => x.v)) || 1;
  return `<ol class="an-barre">${righe.map((x, i) => `
    <li data-tip="${escapeHtml(`<b>${escapeHtml(x.nome)}</b><br>${x.testo} · ${x.sotto}`)}" tabindex="0">
      <span class="an-barre-n">${i + 1}</span>
      <span class="an-barre-nome ${capitalizza ? 'is-cap' : ''}">${escapeHtml(x.nome)}</span>
      <span class="an-barre-v"><b>${x.testo}</b><small>${x.sotto}</small></span>
      <span class="an-barre-traccia"><i style="width:${Math.max(2, x.v * 100 / max)}%"></i></span>
    </li>`).join('')}</ol>`;
}

// Composizione al 100% (barra divisa) con legenda e percentuali
function anMix(righe) {
  const tot = anSomma(righe, 'n');
  if (!tot) return '<div class="empty-list">Niente da mostrare.</div>';
  return `<div class="an-mix">
    <div class="an-mix-barra">${righe.map((x, i) => `<i class="an-cat-${i}" style="flex:${x.n}" data-tip="${escapeHtml(`<b>${escapeHtml(x.nome)}</b><br>${anNum(x.n)} ordini · ${anPct(x.n, tot, 1)}`)}"></i>`).join('')}</div>
    <ul class="an-mix-leg">${righe.map((x, i) => `<li><i class="an-sw an-cat-${i}"></i><span>${escapeHtml(x.nome)}</span><b>${anPct(x.n, tot, 1)}</b><small>${anNum(x.n)}</small></li>`).join('')}</ul>
  </div>`;
}

function anTabella(d, r) {
  const cel = (v, f = anNum) => v == null || v === 0 ? '<span class="an-zero">—</span>' : f(v);
  const riga = (nome, m, prima, cls = '') => {
    const scontrino = m.ordini - m.annullati ? m.netto / (m.ordini - m.annullati) : null;
    const veloci = m.spediti ? (m.ev0 + m.ev1) * 100 / m.spediti : null;
    return `<tr class="${cls}">
      <td class="an-t-mese">${nome}</td>
      <td>${cel(m.ordini)}</td>
      <td><b>${cel(m.netto, v => anEuro(v))}</b></td>
      <td>${prima ? (prima.netto ? anDelta(m.netto, prima.netto) : '<span class="an-zero">—</span>') : ''}</td>
      <td>${cel(scontrino, v => anEuro(v, 2))}</td>
      <td>${cel(m.articoli)}</td>
      <td>${cel(m.clienti)}</td>
      <td>${m.clienti ? anPct(m.nuovi, m.clienti) : '<span class="an-zero">—</span>'}</td>
      <td>${cel(m.rimborsi, v => anEuro(v))}</td>
      <td>${cel(m.annullati)}</td>
      <td>${cel(m.spediti)}</td>
      <td>${veloci == null ? '<span class="an-zero">—</span>' : `${anNum(veloci, 0)}%`}</td>
      <td>${m.media_evasione == null ? '<span class="an-zero">—</span>' : `${anNum(m.media_evasione, 2)} gg`}</td>
      <td>${m.mediana_ore == null ? '<span class="an-zero">—</span>' : `${anNum(m.mediana_ore, 0)} h`}</td>
      <td>${m.media_consegna == null ? '<span class="an-zero">—</span>' : `${anNum(m.media_consegna, 1)} gg`}</td>
      <td>${cel(m.giacenze)}</td>
    </tr>`;
  };
  const somma = (ms) => {
    const t = {};
    for (const k of ['ordini', 'annullati', 'netto', 'lordo', 'rimborsi', 'articoli', 'clienti', 'nuovi', 'spediti', 'ev0', 'ev1', 'ev2', 'ev3', 'consegnati', 'giacenze']) t[k] = anSomma(ms, k);
    const pes = (k, w) => { const p = anSomma(ms, w); return p ? anSomma(ms, m => (m[k] || 0) * (m[w] || 0)) / p : null; };
    t.media_evasione = pes('media_evasione', 'spediti'); t.mediana_ore = null; t.media_consegna = pes('media_consegna', 'consegnati');
    t.clienti = d.clienti?.totali ?? t.clienti;
    return t;
  };
  const tot = somma(r.mesi), totPrima = somma(r.mesiPrima);
  totPrima.clienti = anSomma(r.mesiPrima, 'clienti');
  const mesi = r.mesi.filter(m => !(r.inCorso && m.mese > r.meseFine));
  return `<div class="an-tabella-wrap"><table class="an-tabella">
    <thead><tr><th>Mese</th><th>Ordini</th><th>Vendite nette</th><th>${r.annoPrimaCompleto ? `vs ${d.anno - 1}` : 'vs mese prima'}</th><th>Ordine medio</th><th>Articoli</th><th>Clienti</th><th>Nuovi</th><th>Rimborsi</th><th>Annullati</th><th>Spediti</th><th>Entro il giorno dopo</th><th>Evasione media (gg lav.)</th><th>Metà entro</th><th>Consegna GLS</th><th>Giacenze</th></tr></thead>
    <tbody>${mesi.map(m => riga(AN_MESI_LUNGHI[m.mese - 1], m, r.annoPrimaCompleto ? r.mesiPrima.find(x => x.mese === m.mese) : (m.mese > 1 ? r.mesi.find(x => x.mese === m.mese - 1) : r.mesiPrima.find(x => x.mese === 12)), m.ordini || m.netto ? '' : 'is-vuoto')).join('')}</tbody>
    <tfoot>
      ${riga(`Totale ${d.anno}`, tot, r.inCorso || !r.annoPrimaCompleto ? null : totPrima, 'is-tot')}
      ${r.annoPrimaCompleto && anSomma(r.mesiPrima, 'ordini') ? riga(`Totale ${d.anno - 1}`, totPrima, null, 'is-prima') : ''}
    </tfoot>
  </table></div>`;
}

// ── Grafici SVG ──
const AnCross = {};

function anScala(max) {
  if (!max || max <= 0) return { max: 1, passi: [0, 1] };
  const grezzo = max / 4, pot = 10 ** Math.floor(Math.log10(grezzo));
  const passo = [1, 2, 2.5, 5, 10].map(x => x * pot).find(x => x >= grezzo);
  const top = Math.ceil(max / passo) * passo;
  const passi = [];
  for (let v = 0; v <= top + passo / 2; v += passo) passi.push(v);
  return { max: top, passi };
}

// Barra con la cima arrotondata (4px) appoggiata alla base
function anBarraPath(x, y, w, h, r = 4) {
  if (h <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function anDisegna(d, r) {
  const page = document.querySelector('.an-page');
  if (!page) return;
  Analytics.ultimo = { d, r };
  page.querySelectorAll('.an-chart').forEach(el => {
    const w = el.clientWidth, h = el.clientHeight;
    if (!w) return;
    const tipo = el.dataset.an;
    const f = { vendite: anGrMesi, cumulato: anGrCumulato, ordini: anGrMesi, scontrino: anGrLinea, evasione: anGrEvasione, ore: anGrOre, clienti: anGrClienti }[tipo];
    el.innerHTML = f ? f(d, r, w, h, tipo, el) : '';
  });
}

// Barre dei mesi dell'anno + linea con punti dell'anno prima (stesso asse)
function anGrMesi(d, r, W, H, tipo) {
  const val = tipo === 'vendite' ? (m => m.netto) : (m => m.ordini - m.annullati);
  const fmt = tipo === 'vendite' ? (v => anEuro(v)) : (v => `${anNum(v)} ordini`);
  const fmtAsse = tipo === 'vendite' ? anEuroBreve : (v => anNum(v));
  const cur = r.mesi.map(val), prima = r.annoPrimaCompleto ? r.mesiPrima.map(val) : r.mesi.map(() => 0);
  const s = anScala(Math.max(...cur, ...prima));
  const m = { l: 48, r: 8, t: 22, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const bw = iw / 12, barW = Math.min(44, bw * 0.58);
  const y = v => m.t + ih - (v / s.max) * ih;
  const maxI = cur.indexOf(Math.max(...cur));
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${fmtAsse(v)}</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  cur.forEach((v, i) => {
    const x = m.l + i * bw + (bw - barW) / 2, futuro = r.inCorso && i + 1 > r.meseFine;
    out += `<path class="an-barra ${futuro ? 'is-futuro' : ''}" d="${anBarraPath(x, y(v), barW, y(0) - y(v))}"/>`;
    out += `<text class="an-asse" x="${m.l + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${AN_MESI[i]}</text>`;
    if (i === maxI && v > 0) out += `<text class="an-valore" x="${m.l + i * bw + bw / 2}" y="${y(v) - 7}" text-anchor="middle">${fmtAsse(v)}</text>`;
  });
  const punti = prima.map((v, i) => [m.l + i * bw + bw / 2, y(v)]);
  if (prima.some(v => v > 0)) {
    out += `<polyline class="an-linea-prima" points="${punti.map(p => p.join(',')).join(' ')}"/>`;
    out += punti.map(([px, py], i) => prima[i] > 0 ? `<circle class="an-punto-prima" cx="${px}" cy="${py}" r="4"/>` : '').join('');
  }
  // zone sensibili: tutta la colonna del mese
  out += cur.map((v, i) => {
    const mm = r.mesi[i], pp = r.mesiPrima[i];
    const diff = prima[i] ? `<br>${anDelta(v, prima[i])} sul ${d.anno - 1}` : '';
    const extra = tipo === 'vendite' && mm.ordini ? `<br>${anNum(mm.ordini - mm.annullati)} ordini · ordine medio ${anEuro(mm.netto / Math.max(1, mm.ordini - mm.annullati), 2)}${mm.rimborsi ? `<br>rimborsi ${anEuro(mm.rimborsi)}` : ''}` : '';
    const tip = `<b>${AN_MESI_LUNGHI[i]} ${d.anno}</b><br>${fmt(v)}${extra}${r.annoPrimaCompleto ? `<br><span class="an-tip-sub">${AN_MESI_LUNGHI[i]} ${d.anno - 1}: ${fmt(prima[i] || 0)}</span>${diff}` : ''}`;
    return `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${AN_MESI_LUNGHI[i]}: ${fmt(v)}"/>`;
  }).join('');
  return `<svg width="${W}" height="${H}" role="img" aria-label="${tipo === 'vendite' ? 'Vendite' : 'Ordini'} per mese">${out}</svg>`;
}

// Linea mese per mese (ordine medio), anno e anno prima
function anGrLinea(d, r, W, H) {
  const sc = m => (m.ordini - m.annullati) > 0 ? m.netto / (m.ordini - m.annullati) : null;
  const cur = r.mesi.map(sc), prima = r.annoPrimaCompleto ? r.mesiPrima.map(sc) : r.mesi.map(() => null);
  const tutti = [...cur, ...prima].filter(v => v != null);
  if (!tutti.length) return '<div class="empty-list">Niente da mostrare.</div>';
  const s = anScala(Math.max(...tutti) * 1.1);
  const m = { l: 48, r: 14, t: 18, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b, bw = iw / 12;
  const x = i => m.l + i * bw + bw / 2, y = v => m.t + ih - (v / s.max) * ih;
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${anNum(v)} €</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  out += AN_MESI.map((n, i) => `<text class="an-asse" x="${x(i)}" y="${H - 8}" text-anchor="middle">${n}</text>`).join('');
  const tratti = (arr) => {
    const segs = []; let seg = [];
    arr.forEach((v, i) => { if (v == null) { if (seg.length) segs.push(seg); seg = []; } else seg.push([x(i), y(v)]); });
    if (seg.length) segs.push(seg);
    return segs;
  };
  for (const seg of tratti(prima)) out += `<polyline class="an-linea-prima" points="${seg.map(p => p.join(',')).join(' ')}"/>`;
  prima.forEach((v, i) => { if (v != null) out += `<circle class="an-punto-prima" cx="${x(i)}" cy="${y(v)}" r="4"/>`; });
  for (const seg of tratti(cur)) out += `<polyline class="an-linea" points="${seg.map(p => p.join(',')).join(' ')}"/>`;
  cur.forEach((v, i) => { if (v != null) out += `<circle class="an-punto" cx="${x(i)}" cy="${y(v)}" r="4.5"/>`; });
  const ultimo = cur.reduce((b, v, i) => (v != null ? i : b), -1);
  if (ultimo >= 0) out += `<text class="an-valore" x="${Math.min(x(ultimo), W - m.r - 24)}" y="${y(cur[ultimo]) - 10}" text-anchor="middle">${anEuro(cur[ultimo], 2)}</text>`;
  out += cur.map((v, i) => `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0"
    data-tip="${escapeHtml(`<b>${AN_MESI_LUNGHI[i]}</b><br>${d.anno}: ${v == null ? '—' : anEuro(v, 2)}${r.annoPrimaCompleto ? `<br><span class="an-tip-sub">${d.anno - 1}: ${prima[i] == null ? '—' : anEuro(prima[i], 2)}</span>` : ''}${v != null && prima[i] ? `<br>${anDelta(v, prima[i])}` : ''}`)}"/>`).join('');
  return `<svg width="${W}" height="${H}" role="img" aria-label="Ordine medio per mese">${out}</svg>`;
}

// Vendite cumulate giorno per giorno, anno e anno prima, con linea che segue il mouse
function anGrCumulato(d, r, W, H, tipo, el) {
  const anno = d.anno;
  const bisestile = a => (a % 4 === 0 && a % 100 !== 0) || a % 400 === 0;
  const giorni = a => (bisestile(a) ? 366 : 365);
  const indice = g => Math.round((Date.UTC(+g.slice(0, 4), +g.slice(5, 7) - 1, +g.slice(8, 10)) - Date.UTC(+g.slice(0, 4), 0, 1)) / 864e5);
  const serie = (a, fino) => {
    const n = fino ?? giorni(a), arr = Array(n).fill(0);
    for (const [g, v] of d.giorni) if (g.startsWith(`${a}-`)) { const i = indice(g); if (i < n) arr[i] += Number(v); }
    let t = 0; return arr.map(v => (t += v));
  };
  const oggiI = indice(d.oggi);
  const cur = serie(anno, r.inCorso ? oggiI + 1 : undefined), prima = r.annoPrimaCompleto ? serie(anno - 1) : [];
  const s = anScala(Math.max(cur[cur.length - 1] || 0, prima[prima.length - 1] || 0));
  const m = { l: 52, r: 64, t: 16, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const n = giorni(anno);
  const x = i => m.l + (i / (n - 1)) * iw, y = v => m.t + ih - (v / s.max) * ih;
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${anEuroBreve(v)}</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${m.l + iw}" y1="${y(0)}" y2="${y(0)}"/>`;
  for (let mm = 0; mm < 12; mm++) {
    const i = indice(`${anno}-${String(mm + 1).padStart(2, '0')}-15`);
    out += `<text class="an-asse" x="${x(i)}" y="${H - 8}" text-anchor="middle">${AN_MESI[mm]}</text>`;
  }
  const pts = (arr) => arr.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  if (prima.some(v => v)) out += `<polyline class="an-linea-prima is-sottile" points="${pts(prima)}"/>`;
  // area leggera sotto la linea dell'anno
  out += `<path class="an-area" d="M${x(0)},${y(0)} L${pts(cur).split(' ').join(' L')} L${x(cur.length - 1)},${y(0)} Z"/>`;
  out += `<polyline class="an-linea" points="${pts(cur)}"/>`;
  const fineC = cur.length - 1, fineP = prima.length - 1;
  const lab = [];
  if (cur[fineC]) lab.push({ x: x(fineC), y: y(cur[fineC]), t: anEuroBreve(cur[fineC]), cls: 'an-valore' });
  if (prima[fineP]) lab.push({ x: x(fineP), y: y(prima[fineP]), t: anEuroBreve(prima[fineP]), cls: 'an-valore is-prima' });
  if (lab.length === 2 && Math.abs(lab[0].y - lab[1].y) < 16) lab[lab[0].y < lab[1].y ? 1 : 0].y += 16 - Math.abs(lab[0].y - lab[1].y);
  out += lab.map(l => `<circle class="${l.cls.includes('prima') ? 'an-punto-prima' : 'an-punto'}" cx="${l.x}" cy="${l.y}" r="4"/><text class="${l.cls}" x="${l.x + 8}" y="${l.y + 4}">${l.t}</text>`).join('');
  out += `<g class="an-cross" style="display:none"><line class="an-cross-linea" y1="${m.t}" y2="${m.t + ih}"/><circle class="an-punto" r="5"/><circle class="an-punto-prima" r="4"/></g>`;
  out += `<rect class="an-hit is-cross" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}" data-cross="cumulato"/>`;
  AnCross.cumulato = { m, n, x, y, cur, prima, anno, iw };
  return `<svg width="${W}" height="${H}" role="img" aria-label="Vendite cumulate dell'anno">${out}</svg>`;
}

function anCrossMuovi(ev, rect) {
  const c = AnCross[rect.dataset.cross];
  if (!c) return;
  const svg = rect.ownerSVGElement, box = svg.getBoundingClientRect();
  const px = ev.clientX - box.left;
  const i = Math.max(0, Math.min(c.n - 1, Math.round(((px - c.m.l) / c.iw) * (c.n - 1))));
  const g = svg.querySelector('.an-cross');
  g.style.display = '';
  const cx = c.x(i);
  g.querySelector('line').setAttribute('x1', cx); g.querySelector('line').setAttribute('x2', cx);
  const [pc, pp] = g.querySelectorAll('circle');
  const vc = c.cur[i], vp = c.prima[i];
  if (vc != null) { pc.style.display = ''; pc.setAttribute('cx', cx); pc.setAttribute('cy', c.y(vc)); } else pc.style.display = 'none';
  if (vp != null) { pp.style.display = ''; pp.setAttribute('cx', cx); pp.setAttribute('cy', c.y(vp)); } else pp.style.display = 'none';
  const data = new Date(Date.UTC(c.anno, 0, 1 + i)).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  anTipMostra(`<b>Fino al ${data}</b><br>${c.anno}: ${vc == null ? '—' : anEuro(vc)}${c.prima.length ? `<br><span class="an-tip-sub">${c.anno - 1}: ${vp == null ? '—' : anEuro(vp)}</span>` : ''}${vc != null && vp ? `<br>${anDelta(vc, vp)}` : ''}`, ev.clientX, ev.clientY);
}

// Evasione: barre al 100% per mese, divise per giorni lavorativi fino alla spedizione
function anGrEvasione(d, r, W, H) {
  const m = { l: 40, r: 8, t: 10, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const bw = iw / 12, barW = Math.min(44, bw * 0.58);
  const y = p => m.t + ih - p * ih;
  let out = [0, 0.25, 0.5, 0.75, 1].map(p => `<text class="an-asse" x="${m.l - 8}" y="${y(p) + 4}" text-anchor="end">${p * 100}%</text>`).join('');
  r.mesi.forEach((mm, i) => {
    out += `<text class="an-asse" x="${m.l + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${AN_MESI[i]}</text>`;
    const tot = anSomma(AN_EVASIONE, e => mm[e.k]);
    if (!tot) return;
    let acc = 0;
    const x = m.l + i * bw + (bw - barW) / 2;
    const parti = AN_EVASIONE.map((e, k) => ({ ...e, k, n: mm[e.k] || 0 })).filter(e => e.n);
    parti.forEach((e, j) => {
      const h0 = acc / tot, h1 = (acc + e.n) / tot; acc += e.n;
      const top = y(h1), alto = y(h0) - y(h1) - (j < parti.length - 1 ? 2 : 0);
      if (alto <= 0.5) return;
      const ultimo = j === parti.length - 1;
      out += ultimo ? `<path class="an-ev-${e.k}" d="${anBarraPath(x, top, barW, alto)}"/>` : `<rect class="an-ev-${e.k}" x="${x}" y="${top}" width="${barW}" height="${alto}"/>`;
    });
    const tip = `<b>${AN_MESI_LUNGHI[i]}</b> · ${anNum(tot)} ordini<br>${AN_EVASIONE.map(e => `${e.label}: <b>${anNum(mm[e.k] || 0)}</b> (${anPct(mm[e.k] || 0, tot)})`).join('<br>')}${mm.media_evasione != null ? `<br><span class="an-tip-sub">media ${anNum(mm.media_evasione, 2)} gg · metà entro ${anNum(mm.mediana_ore || 0)} ore</span>` : ''}`;
    out += `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0" data-tip="${escapeHtml(tip)}"/>`;
  });
  return `<svg width="${W}" height="${H}" role="img" aria-label="Velocità di evasione per mese">${out}</svg>`;
}

// Mappa di calore giorno × ora (ora italiana)
function anGrOre(d, r, W, H) {
  const griglia = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const [g, h, n] of d.ore) griglia[g - 1][h] = n;
  const max = Math.max(1, ...griglia.flat());
  const m = { l: 34, r: 4, t: 4, b: 20 }, cw = (W - m.l - m.r) / 24, ch = (H - m.t - m.b) / 7;
  let out = '';
  AN_GIORNI.forEach((g, gi) => {
    out += `<text class="an-asse" x="${m.l - 6}" y="${m.t + gi * ch + ch / 2 + 4}" text-anchor="end">${g}</text>`;
    for (let h = 0; h < 24; h++) {
      const n = griglia[gi][h], p = n / max;
      out += `<rect class="an-cella" x="${m.l + h * cw + 1}" y="${m.t + gi * ch + 1}" width="${Math.max(1, cw - 2)}" height="${Math.max(1, ch - 2)}" rx="3"
        style="fill:color-mix(in srgb, var(--an-seq) ${n ? Math.round(12 + p * 88) : 0}%, var(--an-vuoto))"
        data-tip="${escapeHtml(`<b>${AN_GIORNI_LUNGHI[gi]}, ${h}:00–${h}:59</b><br>${anNum(n)} ordini nel ${d.anno}`)}"/>`;
    }
  });
  for (let h = 0; h < 24; h += 3) out += `<text class="an-asse" x="${m.l + h * cw + cw / 2}" y="${H - 5}" text-anchor="middle">${h}</text>`;
  return `<svg width="${W}" height="${H}" role="img" aria-label="Ordini per giorno della settimana e ora">${out}</svg>`;
}

// Clienti nuovi e di ritorno, barre impilate per mese
function anGrClienti(d, r, W, H) {
  const m = { l: 40, r: 8, t: 14, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const bw = iw / 12, barW = Math.min(40, bw * 0.58);
  const s = anScala(Math.max(...r.mesi.map(x => x.clienti)));
  const y = v => m.t + ih - (v / s.max) * ih;
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${anNum(v)}</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  r.mesi.forEach((mm, i) => {
    out += `<text class="an-asse" x="${m.l + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${AN_MESI[i]}</text>`;
    if (!mm.clienti) return;
    const x = m.l + i * bw + (bw - barW) / 2, ritorno = mm.clienti - mm.nuovi;
    const yN = y(mm.nuovi);
    out += ritorno > 0
      ? `<rect class="an-barra" x="${x}" y="${yN}" width="${barW}" height="${Math.max(0, y(0) - yN)}"/><path class="an-barra-ink" d="${anBarraPath(x, y(mm.clienti), barW, Math.max(0, yN - y(mm.clienti) - 2))}"/>`
      : `<path class="an-barra" d="${anBarraPath(x, yN, barW, y(0) - yN)}"/>`;
    out += `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0"
      data-tip="${escapeHtml(`<b>${AN_MESI_LUNGHI[i]}</b> · ${anNum(mm.clienti)} clienti<br>Nuovi: <b>${anNum(mm.nuovi)}</b> (${anPct(mm.nuovi, mm.clienti)})<br>Di ritorno: <b>${anNum(ritorno)}</b> (${anPct(ritorno, mm.clienti)})`)}"/>`;
  });
  return `<svg width="${W}" height="${H}" role="img" aria-label="Clienti nuovi e di ritorno per mese">${out}</svg>`;
}

// ── Riquadro che segue il mouse (data-tip) ──
function anTipMostra(html, cx, cy) {
  let tip = document.getElementById('an-tip');
  if (!tip) { tip = document.createElement('div'); tip.id = 'an-tip'; tip.setAttribute('role', 'tooltip'); document.body.appendChild(tip); }
  tip.innerHTML = html;
  tip.style.display = 'block';
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let x = cx + 14, y = cy - h - 12;
  if (x + w > innerWidth - 8) x = cx - w - 14;
  if (y < 8) y = cy + 18;
  tip.style.left = `${x}px`; tip.style.top = `${y}px`;
}
function anTipNascondi() { const t = document.getElementById('an-tip'); if (t) t.style.display = 'none'; }

document.addEventListener('mousemove', (ev) => {
  const el = ev.target.closest?.('.an-page [data-tip], .an-page [data-cross]');
  if (!el) { anTipNascondi(); document.querySelectorAll('.an-cross').forEach(g => { g.style.display = 'none'; }); return; }
  if (el.dataset.cross) return anCrossMuovi(ev, el);
  anTipMostra(el.dataset.tip, ev.clientX, ev.clientY);
});
document.addEventListener('focusin', (ev) => {
  const el = ev.target.closest?.('.an-page [data-tip]');
  if (!el) return anTipNascondi();
  const b = el.getBoundingClientRect();
  anTipMostra(el.dataset.tip, b.left + b.width / 2, b.top);
});
let anResizeT;
window.addEventListener('resize', () => {
  clearTimeout(anResizeT);
  anResizeT = setTimeout(() => { if (document.querySelector('.an-page') && Analytics.ultimo) anDisegna(Analytics.ultimo.d, Analytics.ultimo.r); }, 120);
});
