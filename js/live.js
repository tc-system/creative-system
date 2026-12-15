/**
 * T&C Factory — Analisi → Live: gli ordini di oggi del negozio, animati sulla mappa dell'Italia
 *
 * All'apertura la giornata si «riavvolge»: da mezzanotte a adesso in pochi secondi, gli ordini si accendono
 * sulla loro provincia nell'ordine in cui sono arrivati e i numeri salgono. Poi resta in diretta: rilegge
 * tc_live_oggi (sql/live-oggi.sql) ogni minuto e i nuovi ordini arrivano uno alla volta.
 * Gli ordini entrano in CS da shopify-sync ogni 5 minuti: la diretta ha quel ritardo.
 * Mappa: js/live-mappa.js (puntini per provincia). Stili: css/live.css.
 *  #/analisi/<negozio>/live   (solo chi ha la gestione economica)
 */

const Live = { dati: {}, errore: {}, inCorso: {} };
const LIVE_OGNI = 60_000;
const LIVE_RIAVVOLGI_MS = 12_000;

// Province di Shopify scritte diverse dai confini (e le vecchie/nuove province sarde)
const LIVE_ALIAS = {
  'bolzano': 'Bolzano/Bozen', 'bozen': 'Bolzano/Bozen', 'aosta': "Valle d'Aosta/Vallée d'Aoste", "valle d'aosta": "Valle d'Aosta/Vallée d'Aoste",
  'monza e brianza': 'Monza e della Brianza', 'reggio emilia': "Reggio nell'Emilia", 'olbia-tempio': 'Gallura Nord-Est Sardegna',
  'carbonia-iglesias': 'Sulcis Iglesiente', 'sud sardegna': 'Sulcis Iglesiente', 'forli-cesena': 'Forlì-Cesena', 'pesaro-urbino': 'Pesaro e Urbino',
};
const liveNorm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
let liveIndiceProv = null;
function liveProvincia(nome) {
  if (!liveIndiceProv) {
    liveIndiceProv = new Map();
    LIVE_MAPPA.prov.forEach((p, i) => { liveIndiceProv.set(liveNorm(p), i); liveIndiceProv.set(liveNorm(LIVE_MAPPA.acr[i]), i); });
    for (const [k, v] of Object.entries(LIVE_ALIAS)) liveIndiceProv.set(liveNorm(k), liveIndiceProv.get(liveNorm(v)));
  }
  const n = liveNorm(nome);
  return liveIndiceProv.get(n) ?? liveIndiceProv.get(n.replace(/\s+/g, '-')) ?? -1;
}

// Ora italiana e mezzanotte di oggi
const liveOraRoma = (t) => {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t));
  const g = (k) => Number(p.find(x => x.type === k).value);
  return g('hour') * 3600 + g('minute') * 60 + g('second');
};
const liveMezzanotte = (t = Date.now()) => t - liveOraRoma(t) * 1000 - (t % 1000);
const liveHHMM = (t) => new Date(t).toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });

async function liveCarica(negozio) {
  if (Live.inCorso[negozio]) return;
  Live.inCorso[negozio] = true;
  try {
    const { data, error } = await supabaseClient.rpc('tc_live_oggi', { p_store: negozio });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Ordini di oggi non disponibili');
    const ordini = data.ordini.map(o => ({ ...o, t: Date.parse(o.at), totale: Number(o.totale) || 0, p: o.paese && o.paese !== 'IT' ? -1 : liveProvincia(o.provincia) }));
    const prima = Live.dati[negozio];
    Live.dati[negozio] = { ...data, ordini, letto: Date.now() };
    delete Live.errore[negozio];
    if (!prima) liveRidisegna(negozio);
    else if (LiveAnim.negozio === negozio) liveAccoda(ordini);
  } catch (e) {
    Live.errore[negozio] = /function .* does not exist|Could not find the function/i.test(e.message || '')
      ? 'Esegui lo script sql/live-oggi.sql su Supabase.' : (e.message || String(e));
    if (!Live.dati[negozio]) liveRidisegna(negozio);
  }
  Live.inCorso[negozio] = false;
}

const liveVisibile = (negozio) => Nav.current === 'analisi' && Analisi.canale === 'live' && Analisi.negozio === negozio;
const liveRidisegna = (negozio) => { if (liveVisibile(negozio)) renderAnalisiPage(); };

// ── Pagina ──
function renderLive(negozio) {
  const colore = AN_COLORI[negozio.id] || 'var(--accent)';
  const d = Live.dati[negozio.id], err = Live.errore[negozio.id];
  if (!d && !err) liveCarica(negozio.id);
  const oggi = new Date().toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', weekday: 'long', day: 'numeric', month: 'long' });
  const destra = d ? `<button type="button" class="an-anno" onclick="liveRiavvolgi()">Rivedi la giornata</button>` : '';
  const testa = rpTesta(negozio, `<span class="adv-live" aria-hidden="true"></span> Live`, `${escapeHtml(negozio.label)} · ordini di ${oggi}, da mezzanotte`, destra);
  if (err && !d) return `<div class="an-page" style="--an-c:${colore}">${testa}<div class="glass-card an-card"><div class="empty-list">${escapeHtml(err)}</div></div></div>`;
  if (!d) return rpAttesa(colore, testa, 'Carico gli ordini di oggi…');

  // Dopo il disegno parte l'animazione
  setTimeout(() => liveAvvia(negozio.id), 0);
  const M = LIVE_MAPPA;
  const gruppi = Array.from({ length: M.prov.length }, () => []);
  for (let i = 0; i < M.punti.length; i += 3) gruppi[M.punti[i + 2]].push(`<circle cx="${M.punti[i]}" cy="${M.punti[i + 1]}" r="${M.r}"/>`);
  const kpi = (id, label) => `<div class="live-kpi"><span class="an-kpi-label">${label}</span>
      <strong class="an-kpi-val" id="live-${id}">0</strong><span class="live-delta" id="live-${id}-d"></span></div>`;

  return `<div class="an-page live-page" style="--an-c:${colore}">${testa}
    <div class="live-griglia">
      <div class="live-sx">
      <section class="glass-card an-card live-numeri">
        <div class="live-orologio"><span class="an-kpi-label">Ore</span><strong id="live-ora">00:00</strong></div>
        <div class="live-kpis">
          ${kpi('ordini', 'Ordini')}
          ${kpi('vendite', 'Vendite totali')}
          ${kpi('medio', 'Ordine medio')}
          ${kpi('pezzi', 'Articoli')}
        </div>
        <div class="live-curva-box">
          <span class="an-kpi-label">Ordini da mezzanotte <i class="live-leg-oggi">oggi</i> <i class="live-leg-ieri">ieri</i></span>
          <svg id="live-curva" class="live-curva" viewBox="0 0 240 70" preserveAspectRatio="none" aria-hidden="true">
            <path id="live-curva-ieri" class="live-curva-ieri"/><path id="live-curva-area" class="live-curva-area"/><path id="live-curva-oggi" class="live-curva-oggi"/>
          </svg>
        </div>
        <div class="live-clienti">
          <div><span class="an-kpi-label">Clienti nuovi</span><strong id="live-nuovi">0</strong></div>
          <div><span class="an-kpi-label">Tornati</span><strong id="live-tornati">0</strong></div>
          <div><span class="an-kpi-label">Estero</span><strong id="live-estero">0</strong></div>
        </div>
      </section>

      <section class="glass-card an-card live-province">
        <header class="an-card-head"><div><h3>Province</h3><p>Dove vanno gli ordini di oggi</p></div></header>
        <ol id="live-province" class="live-prov-lista"></ol>
      </section>
      </div>

      <section class="glass-card an-card live-mappa-card">
        <svg class="live-mappa" viewBox="-20 -20 ${M.w + 40} ${M.h + 40}" role="img" aria-label="Mappa degli ordini di oggi per provincia">
          <g id="live-punti">${gruppi.map((g, i) => `<g data-p="${i}">${g.join('')}</g>`).join('')}</g>
          <g id="live-ping"></g>
        </svg>
        <div class="live-avviso" id="live-avviso" aria-live="polite"></div>
        <div class="live-barra" aria-hidden="true"><i id="live-barra"></i></div>
      </section>

      <section class="glass-card an-card live-feed-card">
        <header class="an-card-head"><div><h3>Ultimi ordini</h3><p id="live-stato">Gli ordini entrano ogni 5 minuti da Shopify</p></div></header>
        <ol id="live-feed" class="live-feed"></ol>
      </section>
    </div>
  </div>`;
}

// ── Animazione ──
const LiveAnim = { negozio: null, raf: null, passo: null, timer: null, t: 0, mostrati: 0, vis: [], coda: [], visti: new Set(), prov: [], mostra: {} };

function liveAvvia(negozio) {
  if (!document.getElementById('live-punti')) return;
  liveFerma();
  LiveAnim.negozio = negozio;
  LiveAnim.mostra = { ordini: 0, vendite: 0, medio: 0, pezzi: 0 };
  liveRiavvolgi();
  LiveAnim.timer = setInterval(() => {
    if (!liveVisibile(negozio)) return liveFerma();
    if (!document.hidden) liveCarica(negozio);
  }, LIVE_OGNI);
}

function liveFerma() {
  if (LiveAnim.raf) cancelAnimationFrame(LiveAnim.raf);
  if (LiveAnim.passo) clearTimeout(LiveAnim.passo);
  if (LiveAnim.timer) clearInterval(LiveAnim.timer);
  LiveAnim.raf = LiveAnim.passo = LiveAnim.timer = null;
}

// Da mezzanotte a adesso in LIVE_RIAVVOLGI_MS, poi diretta
function liveRiavvolgi() {
  const d = Live.dati[LiveAnim.negozio];
  if (!d || !document.getElementById('live-punti')) return;
  if (LiveAnim.raf) cancelAnimationFrame(LiveAnim.raf);
  if (LiveAnim.passo) clearTimeout(LiveAnim.passo);
  LiveAnim.raf = LiveAnim.passo = null;
  LiveAnim.mostrati = 0; LiveAnim.vis = []; LiveAnim.coda = [];
  LiveAnim.visti = new Set(d.ordini.map(o => o.numero));
  LiveAnim.prov = new Array(LIVE_MAPPA.prov.length).fill(0);
  document.getElementById('live-feed').innerHTML = '';
  document.getElementById('live-ping').innerHTML = '';
  document.querySelectorAll('#live-punti > g').forEach(g => { g.style.fill = ''; g.classList.remove('is-on'); });
  const da = liveMezzanotte(), a = Date.now();
  const ridotto = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const inizio = performance.now();
  const passo = (ora) => {
    const k = ridotto ? 1 : Math.min(1, (ora - inizio) / LIVE_RIAVVOLGI_MS);
    const e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;   // lento all'inizio e alla fine
    LiveAnim.t = da + (a - da) * e;
    liveFino(LiveAnim.t, !ridotto);
    if (k < 1) LiveAnim.raf = requestAnimationFrame(passo);
    else { LiveAnim.raf = null; liveDiretta(); }
  };
  LiveAnim.raf = requestAnimationFrame(passo);
}

// Mostra gli ordini arrivati fino al tempo t
function liveFino(t, anima) {
  const d = Live.dati[LiveAnim.negozio];
  if (!d) return;
  const lista = d.ordini;
  while (LiveAnim.mostrati < lista.length && lista[LiveAnim.mostrati].t <= t) liveArriva(lista[LiveAnim.mostrati++], anima);
  liveNumeri(t, false);
}

// Diretta: l'orologio va avanti, i nuovi ordini escono uno alla volta
function liveDiretta() {
  const tick = () => {
    if (!document.getElementById('live-punti')) { LiveAnim.passo = null; return; }
    LiveAnim.t = Date.now();
    const o = LiveAnim.coda.shift();
    if (o) liveArriva(o, true, true);
    liveNumeri(LiveAnim.t, true);
    LiveAnim.passo = setTimeout(tick, o ? 1400 : 250);
  };
  tick();
}

function liveAccoda(ordini) {
  for (const o of ordini) if (!LiveAnim.visti.has(o.numero)) { LiveAnim.visti.add(o.numero); LiveAnim.coda.push(o); }
  const s = document.getElementById('live-stato');
  if (s) s.textContent = `Riletto alle ${liveHHMM(Date.now())} · gli ordini entrano ogni 5 minuti da Shopify`;
}

function liveArriva(o, anima, inDiretta = false) {
  const M = LIVE_MAPPA;
  LiveAnim.vis.push(o);
  // Provincia: si accende di più a ogni ordine
  if (o.p >= 0) {
    ++LiveAnim.prov[o.p];
    // Più ordini = più colore, rispetto alla provincia che ne ha di più
    const max = Math.max(4, ...LiveAnim.prov);
    document.querySelectorAll('#live-punti > g.is-on').forEach(g => g.style.setProperty('--k', (.3 + .7 * Math.sqrt(LiveAnim.prov[g.dataset.p] / max)).toFixed(2)));
    const g = document.querySelector(`#live-punti > g[data-p="${o.p}"]`);
    if (g) { g.classList.add('is-on'); g.style.setProperty('--k', (.3 + .7 * Math.sqrt(LiveAnim.prov[o.p] / max)).toFixed(2)); }
    if (anima) {
      const [x, y] = M.centri[o.p];
      const ns = 'http://www.w3.org/2000/svg', ping = document.getElementById('live-ping');
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', 6); c.setAttribute('class', inDiretta ? 'live-onda is-grande' : 'live-onda');
      ping.appendChild(c);
      setTimeout(() => c.remove(), inDiretta ? 2600 : 1500);
    }
  }
  // Riga in cima agli ultimi ordini (ne restano 8)
  const feed = document.getElementById('live-feed');
  if (feed) {
    const li = document.createElement('li');
    li.className = anima ? 'is-nuovo' : '';
    const citta = o.citta ? o.citta.trim().replace(/^\p{Ll}/u, c => c.toUpperCase()) : '';
    const dove = o.paese && o.paese !== 'IT' ? `${citta} · ${o.paese}` : [citta, o.provincia].filter(Boolean).join(' · ');
    li.innerHTML = `<span class="live-feed-ora">${liveHHMM(o.t)}</span>
      <span class="live-feed-dove"><b>${escapeHtml(dove || 'Senza indirizzo')}</b><small>${escapeHtml(o.numero)}${o.prodotto ? ` · ${escapeHtml(o.prodotto)}` : ''}${o.pezzi > 1 ? ` · ${o.pezzi} pezzi` : ''}</small></span>
      <span class="live-feed-tot">${anEuro(o.totale, 2)}${o.nuovo ? '<i>nuovo</i>' : ''}</span>`;
    feed.prepend(li);
    while (feed.children.length > 8) feed.lastChild.remove();
  }
  if (inDiretta) {
    const av = document.getElementById('live-avviso');
    if (av) {
      av.innerHTML = `<b>Nuovo ordine</b> ${anEuro(o.totale, 2)} · ${escapeHtml(o.citta || o.provincia || o.paese || '')}`;
      av.classList.remove('is-on'); void av.offsetWidth; av.classList.add('is-on');
    }
  }
}

// Numeri, curva, province alla posizione dell'orologio
function liveNumeri(t, morbido) {
  const d = Live.dati[LiveAnim.negozio];
  if (!d || !document.getElementById('live-ora')) return;
  const vis = LiveAnim.vis;
  const tot = vis.reduce((s, o) => s + o.totale, 0);
  const pezzi = vis.reduce((s, o) => s + (o.pezzi || 0), 0);
  const nuovi = vis.filter(o => o.nuovo).length;
  const estero = vis.filter(o => o.paese && o.paese !== 'IT').length;
  const obiettivo = { ordini: vis.length, vendite: tot, medio: vis.length ? tot / vis.length : 0, pezzi };
  const fmt = { ordini: (v) => anNum(Math.round(v)), vendite: (v) => anEuro(v), medio: (v) => anEuro(v, 2), pezzi: (v) => anNum(Math.round(v)) };
  for (const k of Object.keys(obiettivo)) {
    const m = LiveAnim.mostra;
    m[k] = morbido ? m[k] + (obiettivo[k] - m[k]) * .35 : obiettivo[k];
    if (Math.abs(obiettivo[k] - m[k]) < .01) m[k] = obiettivo[k];
    document.getElementById(`live-${k}`).textContent = fmt[k](m[k]);
  }
  document.getElementById('live-ora').textContent = liveHHMM(t);
  document.getElementById('live-nuovi').textContent = anNum(nuovi);
  document.getElementById('live-tornati').textContent = anNum(vis.length - nuovi);
  document.getElementById('live-estero').textContent = anNum(estero);

  // Confronto con ieri alla stessa ora (fra ordini e vendite; a fine animazione coincide coi dati del server)
  const sec = liveOraRoma(t), h = Math.floor(sec / 3600);
  const ieriOre = d.ieri?.ore || [];
  const ieriN = ieriOre.slice(0, h).reduce((s, v) => s + v, 0) + (ieriOre[h] || 0) * ((sec % 3600) / 3600);
  const delta = (id, ora, prima) => {
    const el = document.getElementById(`live-${id}-d`);
    if (prima < 1) { el.textContent = ''; el.className = 'live-delta'; return; }
    const p = (ora - prima) / prima * 100;
    el.textContent = `${p >= 0 ? '+' : ''}${anNum(p, 0)}% su ieri`;
    el.className = `live-delta ${p >= 0 ? 'is-su' : 'is-giu'}`;
  };
  delta('ordini', vis.length, ieriN);
  const ieriTot = d.ieri?.ordini ? Number(d.ieri.totale) * (ieriN / d.ieri.ordini) : 0;
  delta('vendite', tot, ieriTot);

  // Curva cumulata: oggi fino all'orologio, ieri tutta la giornata
  const max = Math.max(d.ieri?.ordini || 0, d.ordini.length, 1) * 1.08;
  const X = (s) => (s / 86400) * 240, Y = (n) => 70 - (n / max) * 66;
  let cum = 0;
  const ieriPath = ['M0,70', ...ieriOre.map((v, i) => { cum += v; return `L${X((i + 1) * 3600).toFixed(1)},${Y(cum).toFixed(1)}`; })].join(' ');
  const mez = liveMezzanotte(t);
  const punti = ['M0,70', ...[...vis].sort((a, b) => a.t - b.t).map((o, i) => `L${X((o.t - mez) / 1000).toFixed(1)},${Y(i + 1).toFixed(1)}`), `L${X(sec).toFixed(1)},${Y(vis.length).toFixed(1)}`];
  document.getElementById('live-curva-ieri').setAttribute('d', ieriPath);
  document.getElementById('live-curva-oggi').setAttribute('d', punti.join(' '));
  document.getElementById('live-curva-area').setAttribute('d', `${punti.join(' ')} L${X(sec).toFixed(1)},70 Z`);
  document.getElementById('live-barra').style.width = `${(sec / 86400 * 100).toFixed(2)}%`;

  // Province: le prime 6
  const top = LiveAnim.prov.map((n, i) => ({ n, i })).filter(x => x.n).sort((a, b) => b.n - a.n).slice(0, 6);
  const lista = document.getElementById('live-province');
  const chiave = top.map(x => `${x.i}:${x.n}`).join(',');
  if (lista.dataset.k !== chiave) {
    lista.dataset.k = chiave;
    const primo = top[0]?.n || 1;
    lista.innerHTML = top.length ? top.map(x => `<li><span>${escapeHtml(LIVE_MAPPA.prov[x.i].split('/')[0])}</span><b>${x.n}</b>
      <i style="width:${(x.n / primo * 100).toFixed(1)}%"></i></li>`).join('') : '<li class="live-vuoto">Ancora nessun ordine</li>';
  }
}
