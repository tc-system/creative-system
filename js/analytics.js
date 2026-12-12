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

const Analytics = { anno: {}, mese: {}, dati: {}, errore: {}, inCorso: {} };

const anChiave = (negozio, anno, mese = null) => `${negozio}|${anno}|${mese || 0}`;
const anEuro = (v, dec = 0) => (v ?? 0).toLocaleString('it-IT', { style: 'currency', currency: 'EUR', minimumFractionDigits: dec, maximumFractionDigits: dec });
const anNum = (v, dec = 0) => (v ?? 0).toLocaleString('it-IT', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const anPct = (n, tot, dec = 0) => tot ? `${anNum(n * 100 / tot, dec)}%` : '—';
const anEuroBreve = (v) => Math.abs(v) >= 1000 ? `${anNum(v / 1000, Math.abs(v) >= 10000 ? 0 : 1)}k €` : `${anNum(v)} €`;
const anSomma = (arr, k) => arr.reduce((s, x) => s + (Number(typeof k === 'function' ? k(x) : x[k]) || 0), 0);
const anAnnoOggi = () => Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }).slice(0, 4));

async function anCarica(negozio, anno, mese = null) {
  const chiave = anChiave(negozio, anno, mese);
  if (Analytics.inCorso[chiave]) return;
  Analytics.inCorso[chiave] = true;
  delete Analytics.errore[chiave];
  try {
    const { data, error } = await supabaseClient.rpc('tc_brand_analytics', { p_store: negozio, p_anno: anno, ...(mese ? { p_mese: mese } : {}) });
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

// Clic sull'anno: tutto l'anno; clic su un mese: solo quel mese (di nuovo sullo stesso mese: tutto l'anno)
function anScegliAnno(negozio, anno) {
  Analytics.anno[negozio] = anno;
  Analytics.mese[negozio] = null;
  renderComunicazionePage();
}
function anScegliMese(negozio, mese) {
  Analytics.mese[negozio] = Analytics.mese[negozio] === mese ? null : mese;
  renderComunicazionePage();
}
function anAggiorna(negozio) {
  const k = anChiave(negozio, Analytics.anno[negozio], Analytics.mese[negozio]);
  delete Analytics.dati[k];
  delete AnExtra.dati[`margini|${k}`]; delete AnExtra.dati[`contatti|${k}`];
  renderComunicazionePage();
}

// ── Numeri dell'anno e del periodo di confronto ──
function anRiepilogo(d, dPrima = null) {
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
  const out = { inCorso, meseFine, finePrima, mesi, mesiPrima, cur, prima, annoPrimaCompleto, mese };
  const pad = (n) => String(n).padStart(2, '0');
  const oggiMs = Date.parse(`${oggi}T12:00:00Z`);

  if (!d.mese) {
    // Anno: 12 mesi, confronto con l'anno prima se completo, se no ultimo mese chiuso su quello prima
    out.serie = mesi.map(m => ({ ...m, label: AN_MESI[m.mese - 1], lungo: `${AN_MESI_LUNGHI[m.mese - 1]} ${anno}`, futuro: inCorso && m.mese > meseFine }));
    out.seriePrima = annoPrimaCompleto ? mesiPrima.map(m => ({ ...m, lungo: `${AN_MESI_LUNGHI[m.mese - 1]} ${anno - 1}` })) : null;
    out.conf = annoPrimaCompleto ? { cur, prima, nome: '' } : mese ? { cur: mese.cur, prima: mese.prima, nome: mese.nome } : null;
    out.nomeCur = String(anno); out.nomePrima = String(anno - 1);
    // Andamento: giorno per giorno dell'anno
    const giorniA = (a) => (((a % 4 === 0 && a % 100 !== 0) || a % 400 === 0) ? 366 : 365);
    const idx = g => Math.round((Date.parse(`${g}T12:00:00Z`) - Date.parse(`${g.slice(0, 4)}-01-01T12:00:00Z`)) / 864e5);
    const cumula = (a, n) => { const arr = Array(n).fill(0); for (const [g, v] of d.giorni) if (g.startsWith(`${a}-`)) { const i = idx(g); if (i < n) arr[i] += Number(v); } let t = 0; return arr.map(v => (t += v)); };
    out.cum = {
      n: giorniA(anno), cur: cumula(anno, inCorso ? idx(oggi) + 1 : giorniA(anno)), prima: annoPrimaCompleto ? cumula(anno - 1, giorniA(anno - 1)) : [],
      etichette: AN_MESI.map((t, i) => ({ i: idx(`${anno}-${pad(i + 1)}-15`), t })),
      data: (i) => new Date(Date.UTC(anno, 0, 1 + i)).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', timeZone: 'UTC' }),
    };
    return out;
  }

  // Mese: un punto per giorno; confronto con lo stesso mese dell'anno prima se completo, se no col mese prima
  const mm = d.mese, nGiorni = new Date(Date.UTC(anno, mm, 0)).getUTCDate();
  const [aP, mP] = annoPrimaCompleto ? [anno - 1, mm] : mm > 1 ? [anno, mm - 1] : [anno - 1, 12];
  const daMese = (a, m) => (a === anno ? mesi : mesiPrima).find(x => x.mese === m);
  const filtro = (arr, a, m) => arr.filter(([g]) => g.startsWith(`${a}-${pad(m)}-`));
  const curM = blocco(daMese(anno, mm) ? [daMese(anno, mm)] : [], filtro(d.giorni, anno, mm), filtro(d.giorni_ordini, anno, mm));
  const rigaP = daMese(aP, mP);
  // Mese in corso: si confronta coi soli stessi giorni del mese prima (1–oggi), dai suoi numeri giorno per giorno
  const meseInCorso = inCorso && mm === meseFine, oggiN = Number(oggi.slice(8, 10));
  const finoG = (arr) => meseInCorso ? arr.filter(([g]) => Number(g.slice(8, 10)) <= oggiN) : arr;
  let primaM = null;
  if (rigaP && (rigaP.ordini || rigaP.netto)) {
    if (!meseInCorso) primaM = blocco([rigaP], filtro(d.giorni, aP, mP), filtro(d.giorni_ordini, aP, mP));
    else if (dPrima?.giorni_dett) primaM = blocco(dPrima.giorni_dett.filter(g => g.giorno <= oggiN), finoG(filtro(d.giorni, aP, mP)), finoG(filtro(d.giorni_ordini, aP, mP)));
  }
  out.mesePrima = { anno: aP, mese: mP, serve: meseInCorso && !!rigaP && !dPrima };
  out.cur = curM; out.prima = primaM || blocco([], [], []);
  const nomeP = `${AN_MESI_LUNGHI[mP - 1]}${aP !== anno ? ` ${aP}` : ''}`;
  out.conf = primaM ? { cur: curM, prima: primaM, nome: `su ${meseInCorso ? `1–${oggiN} ` : ''}${AN_MESI[mP - 1].toLowerCase()}${aP !== anno ? ` ${aP}` : ''}` } : null;
  out.nomeCur = `${AN_MESI_LUNGHI[mm - 1]} ${anno}`; out.nomePrima = `${nomeP}${meseInCorso ? ` (1–${oggiN})` : ''}`;
  out.serie = (d.giorni_dett || []).map(g => {
    const ms = Date.UTC(anno, mm - 1, g.giorno, 12);
    return { ...g, label: String(g.giorno), lungo: new Date(ms).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }), futuro: ms > oggiMs };
  });
  out.seriePrima = null;
  const cumulaM = (a, m, n) => { const arr = Array(n).fill(0); for (const [g, v] of filtro(d.giorni, a, m)) arr[Number(g.slice(8, 10)) - 1] += Number(v); let t = 0; return arr.map(v => (t += v)); };
  const nP = new Date(Date.UTC(aP, mP, 0)).getUTCDate();
  const finoOggi = inCorso && mm === meseFine ? Number(oggi.slice(8, 10)) : nGiorni;
  out.cum = {
    n: nGiorni, cur: cumulaM(anno, mm, finoOggi), prima: primaM ? cumulaM(aP, mP, nP).slice(0, nGiorni) : [],
    etichette: Array.from({ length: nGiorni }, (_, i) => ({ i, t: String(i + 1) })).filter(e => e.i === 0 || (e.i + 1) % 5 === 0),
    data: (i) => `${i + 1} ${AN_MESI_LUNGHI[mm - 1]}`,
  };
  return out;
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
  const meseSel = Analytics.mese[negozio.id] || null;
  const chiave = anChiave(negozio.id, anno, meseSel);
  const d = Analytics.dati[chiave], err = Analytics.errore[chiave];
  if (!d && !err) anCarica(negozio.id, anno, meseSel);
  // Mesi con dati (dai numeri dell'anno già caricati, anche di un mese): gli altri non si scelgono
  const base = d || Analytics.dati[anChiave(negozio.id, anno)] || Object.entries(Analytics.dati).find(([k]) => k.startsWith(`${negozio.id}|${anno}|`))?.[1];
  const conDati = new Set((base?.mesi || []).filter(m => m.anno === anno && (m.ordini || m.netto)).map(m => m.mese));
  const colore = AN_COLORI[negozio.id] || 'var(--accent)';
  const anni = [...new Set([...(d?.anni || Analytics.dati[anChiave(negozio.id, anAnnoOggi())]?.anni || []), anAnnoOggi()])].sort((a, b) => b - a);
  const testa = `
    <div class="an-testa">
      <div class="an-titolo">
        <img src="${negozio.logo}" alt="" class="an-logo">
        <div><h2>Analytics</h2><p>${escapeHtml(negozio.label)} · vendite ed evasione · <b>${meseSel ? `${AN_MESI_LUNGHI[meseSel - 1]} ${anno}` : `tutto il ${anno}`}</b></p></div>
      </div>
      <div class="an-scelta">
        <div class="an-anni" role="group" aria-label="Anno (tutto l'anno)">
          ${anni.map(a => `<button type="button" class="an-anno ${a === anno && !meseSel ? 'is-on' : a === anno ? 'is-anno' : ''}" aria-pressed="${a === anno && !meseSel}" title="Tutto il ${a}" onclick="anScegliAnno('${negozio.id}', ${a})">${a}</button>`).join('')}
        </div>
        <div class="an-anni an-mesi" role="group" aria-label="Mese">
          ${AN_MESI.map((t, i) => { const ok = conDati.has(i + 1); return `<button type="button" class="an-anno ${meseSel === i + 1 ? 'is-on' : ''}" aria-pressed="${meseSel === i + 1}" ${ok ? '' : 'disabled'} title="${ok ? `Solo ${AN_MESI_LUNGHI[i]} ${anno}` : `Nessun ordine a ${AN_MESI_LUNGHI[i]}`}" onclick="anScegliMese('${negozio.id}', ${i + 1})">${t}</button>`; }).join('')}
        </div>
      </div>
    </div>`;
  if (err) return `<div class="an-page" style="--an-c:${colore}">${testa}<div class="glass-card an-card"><div class="empty-list">${escapeHtml(err)}</div></div></div>`;
  if (!d) return `<div class="an-page" style="--an-c:${colore}">${testa}<div class="glass-card an-card an-attesa"><div class="an-spinner" aria-hidden="true"></div><p>Sto calcolando vendite ed evasione ${meseSel ? `di ${AN_MESI_LUNGHI[meseSel - 1]} ${anno}` : `del ${anno}`}…</p></div></div>`;

  // Mese in corso: servono anche i giorni del mese con cui si confronta
  let dPrima = null;
  if (d.mese) {
    const r0 = anRiepilogo(d);
    const k = anChiave(negozio.id, r0.mesePrima.anno, r0.mesePrima.mese);
    dPrima = Analytics.dati[k] || null;
    if (r0.mesePrima.serve && !dPrima && !Analytics.errore[k]) anCarica(negozio.id, r0.mesePrima.anno, r0.mesePrima.mese);
  }
  const r = anRiepilogo(d, dPrima);
  const c = r.cur, p = r.prima;
  // Differenza: con l'anno prima se completo, se no l'ultimo mese chiuso contro quello prima (scritto accanto)
  const dl = (k, opz) => {
    if (!r.conf) return '<span class="an-delta is-nuovo">nessun confronto</span>';
    return `${anDelta(r.conf.cur[k], r.conf.prima[k], opz)}${r.conf.nome ? `<span class="an-kpi-conf">${r.conf.nome}</span>` : ''}`;
  };
  const prec = (testo) => !d.mese && r.annoPrimaCompleto ? testo : '';
  const oggiG = d.oggi.slice(8, 10).replace(/^0/, '');
  const periodo = d.mese
    ? (r.inCorso && d.mese === r.meseFine ? `1–${oggiG} ${AN_MESI_LUNGHI[d.mese - 1]}` : `tutto ${AN_MESI_LUNGHI[d.mese - 1]}`)
    : r.inCorso ? `${AN_MESI_LUNGHI[0]}–${oggiG} ${AN_MESI_LUNGHI[r.meseFine - 1]}` : 'tutto l\'anno';
  const confronto = d.mese
    ? (r.conf ? `Confronti con ${r.nomePrima}` : 'Nessun mese prima da confrontare')
    : r.annoPrimaCompleto ? `Confronti con lo ${r.inCorso ? `stesso periodo del ${anno - 1}` : anno - 1}`
      : `Il ${anno - 1} nel gestionale è incompleto: le frecce confrontano l'ultimo mese chiuso con quello prima`;
  const perMese = !d.mese;   // grafici per mese (anno) o per giorno (mese)
  const unita = perMese ? 'mese' : 'giorno';
  const primoGiorno = d.dal ? new Date(`${d.dal}T12:00:00`).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }) : null;
  if (!c.ordini && !c.netto) return `<div class="an-page" style="--an-c:${colore}">${testa}
    <div class="glass-card empty-state"><h2>Nessun ordine ${d.mese ? `a ${AN_MESI_LUNGHI[d.mese - 1]} ${anno}` : `nel ${anno}`}</h2><p>${primoGiorno ? `Il primo ordine nel gestionale è del ${primoGiorno}.` : 'Non ci sono ancora ordini nel gestionale.'}</p></div></div>`;

  const kpi = (label, valore, delta, sotto = '', grande = false) => `
    <div class="an-kpi ${grande ? 'is-grande' : ''}">
      <span class="an-kpi-label">${label}</span>
      <strong class="an-kpi-val">${valore}</strong>
      <span class="an-kpi-sotto">${delta}${sotto ? `<span>${sotto}</span>` : ''}</span>
    </div>`;
  const cli = d.clienti || {};
  // Due serie (anno e anno prima): legenda; una sola serie: niente legenda
  const legAnni = r.seriePrima ? `<div class="an-legenda"><span><i class="an-sw" style="background:var(--an-c)"></i>${r.nomeCur}</span><span><i class="an-sw is-linea"></i>${r.nomePrima}</span></div>` : '';
  const legCum = r.cum.prima.length ? `<div class="an-legenda"><span><i class="an-sw" style="background:var(--an-c)"></i>${r.nomeCur}</span><span><i class="an-sw is-linea"></i>${r.nomePrima}</span></div>` : '';
  const attivi = r.serie.filter(m => m.ordini || m.netto);
  const migliore = attivi.reduce((b, m) => (!b || m.netto > b.netto ? m : b), null);

  const html = `
  <div class="an-page" style="--an-c:${colore}">
    ${testa}
    <div class="an-periodo">
      <span><b>${d.mese ? `${AN_MESI_LUNGHI[d.mese - 1]} ${anno}` : anno}</b> · ${periodo}</span>
      <span>${confronto}</span>
      ${primoGiorno ? `<span>Dati dal ${primoGiorno}</span>` : ''}
      <button type="button" class="an-link" onclick="anAggiorna('${negozio.id}')">Aggiorna</button>
    </div>

    <section class="an-kpis" aria-label="Numeri del periodo">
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
        <div><h3>Vendite per ${unita}</h3><p>Vendite nette di ogni ${unita}${migliore ? ` · ${unita} migliore <b>${migliore.lungo}</b> con ${anEuro(migliore.netto)}` : ''}</p></div>
        ${legAnni}
      </header>
      <div class="an-chart" data-an="vendite" style="height:280px"></div>
    </section>

    <section class="glass-card an-card an-span-2">
      <header class="an-card-head">
        <div><h3>Andamento ${perMese ? 'dell\'anno' : 'del mese'}</h3><p>Vendite nette sommate giorno per giorno · passa sopra per vedere un giorno</p></div>
        ${legCum}
      </header>
      <div class="an-chart" data-an="cumulato" style="height:260px"></div>
    </section>

    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Ordini per ${unita}</h3><p>Ordini arrivati, annullati esclusi</p></div>
          ${legAnni}</header>
        <div class="an-chart" data-an="ordini" style="height:220px"></div>
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Ordine medio</h3><p>Valore medio di un ordine (vendite nette diviso ordini), ${unita} per ${unita}</p></div>
          ${legAnni}</header>
        <div class="an-chart" data-an="scontrino" style="height:220px"></div>
      </section>
    </div>

    ${anSezioneMargine(negozio.id, d, r)}

    <section class="glass-card an-card an-span-2">
      <header class="an-card-head">
        <div><h3>Velocità di evasione</h3><p>Giorni lavorativi dall'ordine alla spedizione · ${c.spediti ? `<b>${anPct(anSomma(r.serie, 'ev0') + anSomma(r.serie, 'ev1'), c.spediti)}</b> partiti entro il giorno dopo${perMese ? '' : ' · per giorno dell\'ordine'}` : 'nessuna spedizione'}</p></div>
        <div class="an-legenda">${AN_EVASIONE.map((e, i) => `<span><i class="an-sw an-ev-${i}"></i>${e.label}</span>`).join('')}</div>
      </header>
      <div class="an-chart" data-an="evasione" style="height:240px"></div>
    </section>

    ${anSezioneContatti(negozio.id, d, r)}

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
        <header class="an-card-head"><div><h3>Prodotti più venduti</h3><p>Pezzi venduti ${d.mese ? `a ${AN_MESI_LUNGHI[d.mese - 1]}` : `nel ${anno}`} · quota sul totale</p></div></header>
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
      <header class="an-card-head"><div><h3>${perMese ? 'Mese per mese' : 'Giorno per giorno'}</h3><p>Tutti i numeri ${d.mese ? `di ${AN_MESI_LUNGHI[d.mese - 1]} ${anno}` : `del ${anno}`} · giorni lavorativi (sabato, domenica e festivi esclusi)</p></div></header>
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
  if (d.mese) {
    // Giorno per giorno del mese scelto
    const giorni = r.serie.filter(g => !g.futuro);
    const tot = somma(giorni);
    const cols = '<th>Giorno</th><th>Ordini</th><th>Vendite nette</th><th></th><th>Ordine medio</th><th>Articoli</th><th>Clienti</th><th>Nuovi</th><th>Rimborsi</th><th>Annullati</th><th>Spediti</th><th>Entro il giorno dopo</th><th>Evasione media (gg lav.)</th><th>Metà entro</th><th>Consegna GLS</th><th>Giacenze</th>';
    const nomeG = g => new Date(Date.UTC(d.anno, d.mese - 1, g.giorno)).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
    return `<div class="an-tabella-wrap"><table class="an-tabella">
      <thead><tr>${cols}</tr></thead>
      <tbody>${giorni.map(g => riga(nomeG(g), g, null, g.ordini || g.netto ? '' : 'is-vuoto')).join('')}</tbody>
      <tfoot>${riga(`Totale ${r.nomeCur}`, tot, r.conf ? r.conf.prima : null, 'is-tot')}</tfoot>
    </table></div>`;
  }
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
// Asse x: 12 mesi tutti; giorni del mese solo 1, 5, 10, 15…
const anEtic = (i, n) => n <= 12 || i === 0 || (i + 1) % 5 === 0;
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
    const f = { vendite: anGrMesi, cumulato: anGrCumulato, ordini: anGrMesi, scontrino: anGrLinea, evasione: anGrEvasione, ore: anGrOre, clienti: anGrClienti, margine: anGrMargine, contatti: anGrContatti }[tipo];
    el.innerHTML = f ? f(d, r, w, h, tipo, el) : '';
  });
}

// Barre dei mesi dell'anno + linea con punti dell'anno prima (stesso asse)
function anGrMesi(d, r, W, H, tipo) {
  const val = tipo === 'vendite' ? (m => m.netto) : (m => m.ordini - m.annullati);
  const fmt = tipo === 'vendite' ? (v => anEuro(v)) : (v => `${anNum(v)} ordini`);
  const fmtAsse = tipo === 'vendite' ? anEuroBreve : (v => anNum(v));
  const S = r.serie, P = r.seriePrima, n = S.length;
  const cur = S.map(val), prima = P ? P.map(val) : S.map(() => 0);
  const s = anScala(Math.max(...cur, ...prima));
  const m = { l: 48, r: 8, t: 22, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const bw = iw / n, barW = Math.min(44, bw * (n > 12 ? 0.7 : 0.58));
  const y = v => m.t + ih - (v / s.max) * ih;
  const maxI = cur.indexOf(Math.max(...cur));
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${fmtAsse(v)}</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  cur.forEach((v, i) => {
    const x = m.l + i * bw + (bw - barW) / 2, futuro = S[i].futuro;
    out += `<path class="an-barra ${futuro ? 'is-futuro' : ''}" d="${anBarraPath(x, y(v), barW, y(0) - y(v))}"/>`;
    if (anEtic(i, n)) out += `<text class="an-asse" x="${m.l + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${S[i].label}</text>`;
    if (i === maxI && v > 0) out += `<text class="an-valore" x="${m.l + i * bw + bw / 2}" y="${y(v) - 7}" text-anchor="middle">${fmtAsse(v)}</text>`;
  });
  const punti = prima.map((v, i) => [m.l + i * bw + bw / 2, y(v)]);
  if (prima.some(v => v > 0)) {
    out += `<polyline class="an-linea-prima" points="${punti.map(p => p.join(',')).join(' ')}"/>`;
    out += punti.map(([px, py], i) => prima[i] > 0 ? `<circle class="an-punto-prima" cx="${px}" cy="${py}" r="4"/>` : '').join('');
  }
  // zone sensibili: tutta la colonna del mese
  out += cur.map((v, i) => {
    const mm = S[i];
    const diff = prima[i] ? `<br>${anDelta(v, prima[i])} sul ${d.anno - 1}` : '';
    const extra = tipo === 'vendite' && mm.ordini ? `<br>${anNum(mm.ordini - mm.annullati)} ordini · ordine medio ${anEuro(mm.netto / Math.max(1, mm.ordini - mm.annullati), 2)}${mm.rimborsi ? `<br>rimborsi ${anEuro(mm.rimborsi)}` : ''}` : '';
    const tip = `<b>${mm.lungo}</b><br>${fmt(v)}${extra}${P ? `<br><span class="an-tip-sub">${P[i].lungo}: ${fmt(prima[i] || 0)}</span>${diff}` : ''}`;
    return `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${mm.lungo}: ${fmt(v)}"/>`;
  }).join('');
  return `<svg width="${W}" height="${H}" role="img" aria-label="${tipo === 'vendite' ? 'Vendite' : 'Ordini'} per ${n > 12 ? 'giorno' : 'mese'}">${out}</svg>`;
}

// Linea mese per mese (ordine medio), anno e anno prima
function anGrLinea(d, r, W, H) {
  const sc = m => (m.ordini - m.annullati) > 0 ? m.netto / (m.ordini - m.annullati) : null;
  const S = r.serie, P = r.seriePrima, n = S.length;
  const cur = S.map(sc), prima = P ? P.map(sc) : S.map(() => null);
  const tutti = [...cur, ...prima].filter(v => v != null);
  if (!tutti.length) return '<div class="empty-list">Niente da mostrare.</div>';
  const s = anScala(Math.max(...tutti) * 1.1);
  const m = { l: 48, r: 14, t: 18, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b, bw = iw / n;
  const x = i => m.l + i * bw + bw / 2, y = v => m.t + ih - (v / s.max) * ih;
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${anNum(v)} €</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  out += S.map((u, i) => anEtic(i, n) ? `<text class="an-asse" x="${x(i)}" y="${H - 8}" text-anchor="middle">${u.label}</text>` : '').join('');
  const tratti = (arr) => {
    const segs = []; let seg = [];
    arr.forEach((v, i) => { if (v == null) { if (seg.length) segs.push(seg); seg = []; } else seg.push([x(i), y(v)]); });
    if (seg.length) segs.push(seg);
    return segs;
  };
  for (const seg of tratti(prima)) out += `<polyline class="an-linea-prima" points="${seg.map(p => p.join(',')).join(' ')}"/>`;
  prima.forEach((v, i) => { if (v != null) out += `<circle class="an-punto-prima" cx="${x(i)}" cy="${y(v)}" r="4"/>`; });
  for (const seg of tratti(cur)) out += `<polyline class="an-linea" points="${seg.map(p => p.join(',')).join(' ')}"/>`;
  cur.forEach((v, i) => { if (v != null) out += `<circle class="an-punto" cx="${x(i)}" cy="${y(v)}" r="${n > 12 ? 3.5 : 4.5}"/>`; });
  const ultimo = cur.reduce((b, v, i) => (v != null ? i : b), -1);
  if (ultimo >= 0) out += `<text class="an-valore" x="${Math.min(x(ultimo), W - m.r - 24)}" y="${y(cur[ultimo]) - 10}" text-anchor="middle">${anEuro(cur[ultimo], 2)}</text>`;
  out += cur.map((v, i) => `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0"
    data-tip="${escapeHtml(`<b>${S[i].lungo}</b><br>${v == null ? '—' : anEuro(v, 2)}${P ? `<br><span class="an-tip-sub">${P[i].lungo}: ${prima[i] == null ? '—' : anEuro(prima[i], 2)}</span>` : ''}${v != null && prima[i] ? `<br>${anDelta(v, prima[i])}` : ''}`)}"/>`).join('');
  return `<svg width="${W}" height="${H}" role="img" aria-label="Ordine medio per ${n > 12 ? 'giorno' : 'mese'}">${out}</svg>`;
}

// Vendite cumulate giorno per giorno, anno e anno prima, con linea che segue il mouse
function anGrCumulato(d, r, W, H, tipo, el) {
  const { cur, prima, n, etichette, data } = r.cum;
  const s = anScala(Math.max(cur[cur.length - 1] || 0, prima[prima.length - 1] || 0));
  const m = { l: 52, r: 64, t: 16, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const x = i => m.l + (i / (n - 1)) * iw, y = v => m.t + ih - (v / s.max) * ih;
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${anEuroBreve(v)}</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${m.l + iw}" y1="${y(0)}" y2="${y(0)}"/>`;
  for (const e of etichette) out += `<text class="an-asse" x="${x(e.i)}" y="${H - 8}" text-anchor="middle">${e.t}</text>`;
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
  AnCross.cumulato = { m, n, x, y, cur, prima, iw, data, nomeCur: r.nomeCur, nomePrima: r.nomePrima };
  return `<svg width="${W}" height="${H}" role="img" aria-label="Vendite cumulate del periodo">${out}</svg>`;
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
  anTipMostra(`<b>Fino al ${c.data(i)}</b><br>${c.nomeCur}: ${vc == null ? '—' : anEuro(vc)}${c.prima.length ? `<br><span class="an-tip-sub">${c.nomePrima}: ${vp == null ? '—' : anEuro(vp)}</span>` : ''}${vc != null && vp ? `<br>${anDelta(vc, vp)}` : ''}`, ev.clientX, ev.clientY);
}

// Evasione: barre al 100% per mese, divise per giorni lavorativi fino alla spedizione
function anGrEvasione(d, r, W, H) {
  const m = { l: 40, r: 8, t: 10, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const S = r.serie, n = S.length;
  const bw = iw / n, barW = Math.min(44, bw * (n > 12 ? 0.7 : 0.58));
  const y = p => m.t + ih - p * ih;
  let out = [0, 0.25, 0.5, 0.75, 1].map(p => `<text class="an-asse" x="${m.l - 8}" y="${y(p) + 4}" text-anchor="end">${p * 100}%</text>`).join('');
  S.forEach((mm, i) => {
    if (anEtic(i, n)) out += `<text class="an-asse" x="${m.l + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${mm.label}</text>`;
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
    const tip = `<b>${mm.lungo}</b> · ${anNum(tot)} ordini<br>${AN_EVASIONE.map(e => `${e.label}: <b>${anNum(mm[e.k] || 0)}</b> (${anPct(mm[e.k] || 0, tot)})`).join('<br>')}${mm.media_evasione != null ? `<br><span class="an-tip-sub">media ${anNum(mm.media_evasione, 2)} gg · metà entro ${anNum(mm.mediana_ore || 0)} ore</span>` : ''}`;
    out += `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0" data-tip="${escapeHtml(tip)}"/>`;
  });
  return `<svg width="${W}" height="${H}" role="img" aria-label="Velocità di evasione per ${n > 12 ? 'giorno' : 'mese'}">${out}</svg>`;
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
        data-tip="${escapeHtml(`<b>${AN_GIORNI_LUNGHI[gi]}, ${h}:00–${h}:59</b><br>${anNum(n)} ordini · ${r.nomeCur}`)}"/>`;
    }
  });
  for (let h = 0; h < 24; h += 3) out += `<text class="an-asse" x="${m.l + h * cw + cw / 2}" y="${H - 5}" text-anchor="middle">${h}</text>`;
  return `<svg width="${W}" height="${H}" role="img" aria-label="Ordini per giorno della settimana e ora">${out}</svg>`;
}

// Clienti nuovi e di ritorno, barre impilate per mese
function anGrClienti(d, r, W, H) {
  const m = { l: 40, r: 8, t: 14, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const S = r.serie, n = S.length;
  const bw = iw / n, barW = Math.min(40, bw * (n > 12 ? 0.7 : 0.58));
  const s = anScala(Math.max(...S.map(x => x.clienti || 0)));
  const y = v => m.t + ih - (v / s.max) * ih;
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${anNum(v)}</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  S.forEach((mm, i) => {
    if (anEtic(i, n)) out += `<text class="an-asse" x="${m.l + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${mm.label}</text>`;
    if (!mm.clienti) return;
    const x = m.l + i * bw + (bw - barW) / 2, ritorno = mm.clienti - mm.nuovi;
    const yN = y(mm.nuovi);
    out += ritorno > 0
      ? `<rect class="an-barra" x="${x}" y="${yN}" width="${barW}" height="${Math.max(0, y(0) - yN)}"/><path class="an-barra-ink" d="${anBarraPath(x, y(mm.clienti), barW, Math.max(0, yN - y(mm.clienti) - 2))}"/>`
      : `<path class="an-barra" d="${anBarraPath(x, yN, barW, y(0) - yN)}"/>`;
    out += `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0"
      data-tip="${escapeHtml(`<b>${mm.lungo}</b> · ${anNum(mm.clienti)} clienti<br>Nuovi: <b>${anNum(mm.nuovi)}</b> (${anPct(mm.nuovi, mm.clienti)})<br>Di ritorno: <b>${anNum(ritorno)}</b> (${anPct(ritorno, mm.clienti)})`)}"/>`;
  });
  return `<svg width="${W}" height="${H}" role="img" aria-label="Clienti nuovi e di ritorno per ${n > 12 ? 'giorno' : 'mese'}">${out}</svg>`;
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
