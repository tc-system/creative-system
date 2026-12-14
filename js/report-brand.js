/**
 * T&C Factory — Brand → Report e ADV (negozi Shopify)
 *
 * Report: il report giornaliero del negozio, scritto alle 00:05 sul giorno appena chiuso dall'edge function
 * brand-report (sql/brand-report.sql): sintesi e consigli di Claude, chi compra (profilo dei clienti),
 * prodotti che vanno e che non vanno, da dove arrivano i clienti. Si sfogliano i giorni passati.
 * ADV: le campagne Meta del negozio (edge function meta-ads, ogni ora): spesa, acquisti, ROAS, pubblico.
 *   In cima «Oggi in tempo reale»: meta-ads { oggi } letto al momento da Meta, si rilegge da solo ogni minuto.
 * Usa gli stili e i suggerimenti (data-tip) di Analytics (.an-page, js/analytics.js).
 *  #/analisi/<negozio>/report   #/analisi/<negozio>/adv   (solo chi ha la gestione economica)
 */

const Report = { dati: {}, errore: {}, inCorso: {}, giorno: {}, rifai: {} };
const Adv = { dati: {}, errore: {}, inCorso: {}, giorni: {}, aggiorna: false, oggi: {} };

const RP_TIPI = {
  nuovo_prodotto: 'Prodotto nuovo', prodotto: 'Prodotto', catalogo: 'Catalogo', adv: 'ADV', clienti: 'Clienti', prezzo: 'Prezzo',
};
const RP_PRIORITA = { alta: 'Da fare subito', media: 'Questa settimana', bassa: 'Quando c\'è tempo' };
const RP_ETA_SESSO = { female: 'Donne', male: 'Uomini', unknown: 'Non indicato' };

const rpChiave = (negozio, giorno) => `${negozio}|${giorno || 'ultimo'}`;
const rpGiornoLungo = (g) => new Date(`${g}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const rpGiornoBreve = (g) => new Date(`${g}T12:00:00`).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
const rpRidisegna = (negozio, canale) => {
  if (Nav.current === 'analisi' && Analisi.canale === canale && Analisi.negozio === negozio) renderAnalisiPage();
};

async function rpCarica(negozio, giorno = null) {
  const chiave = rpChiave(negozio, giorno);
  if (Report.inCorso[chiave]) return;
  Report.inCorso[chiave] = true;
  delete Report.errore[chiave];
  try {
    const { data, error } = await supabaseClient.rpc('tc_brand_report', { p_store: negozio, ...(giorno ? { p_giorno: giorno } : {}) });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Report non disponibile');
    Report.dati[chiave] = data;
  } catch (e) {
    Report.errore[chiave] = /function .* does not exist|Could not find the function/i.test(e.message || '')
      ? 'Esegui lo script sql/brand-report.sql su Supabase.' : (e.message || String(e));
  }
  Report.inCorso[chiave] = false;
  rpRidisegna(negozio, 'report');
}

function rpScegliGiorno(negozio, giorno) {
  Report.giorno[negozio] = giorno || null;
  renderAnalisiPage();
}

// Solo admin: rifà il report del giorno mostrato (o di ieri se non ce n'è ancora uno)
async function rpRifai(negozio, giorno) {
  if (Report.rifai[negozio]) return;
  Report.rifai[negozio] = true;
  renderAnalisiPage();
  try {
    const { data, error } = await supabaseClient.functions.invoke('brand-report', { body: { negozio, ...(giorno ? { giorno } : {}) } });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Report non scritto');
    const e = data.esiti?.[0];
    if (e?.errore) showToast(e.errore, e.consigli ? 'success' : 'error');
    else showToast('Report aggiornato');
  } catch (e) {
    showToast(`Report non scritto: ${e.message || e}`, 'error');
  }
  Report.rifai[negozio] = false;
  for (const k of Object.keys(Report.dati)) if (k.startsWith(`${negozio}|`)) delete Report.dati[k];
  renderAnalisiPage();
}

// ── Pezzi di pagina ──

function rpTesta(negozio, titolo, sotto, destra = '') {
  return `
    <div class="an-testa">
      <div class="an-titolo">
        <img src="${negozio.logo}" alt="" class="an-logo">
        <div><h2>${titolo}</h2><p>${sotto}</p></div>
      </div>
      ${destra ? `<div class="an-scelta">${destra}</div>` : ''}
    </div>`;
}

function rpAttesa(colore, testa, testo) {
  return `<div class="an-page" style="--an-c:${colore}">${testa}<div class="glass-card an-card an-attesa"><div class="an-spinner" aria-hidden="true"></div><p>${testo}</p></div></div>`;
}

function rpKpi(label, valore, delta = '', sotto = '', grande = false) {
  return `
    <div class="an-kpi ${grande ? 'is-grande' : ''}">
      <span class="an-kpi-label">${label}</span>
      <strong class="an-kpi-val">${valore}</strong>
      <span class="an-kpi-sotto">${delta}${sotto ? `<span>${sotto}</span>` : ''}</span>
    </div>`;
}

// Barre verticali (HTML) di una serie di giorni; evidenziato il giorno scelto
function rpColonne(serie, evidenzia, fmt, altezza = 150) {
  const max = Math.max(...serie.map(s => s.v), 0) || 1;
  return `<div class="rp-colonne" style="height:${altezza}px">${serie.map(s => `
    <div class="rp-col ${s.k === evidenzia ? 'is-on' : ''}" tabindex="0" data-tip="${escapeHtml(`<b>${escapeHtml(s.nome)}</b><br>${s.tip || fmt(s.v)}`)}">
      <i style="height:${Math.max(s.v ? 3 : 0, s.v * 100 / max)}%"></i>
      ${s.etichetta ? `<span>${escapeHtml(s.etichetta)}</span>` : ''}
    </div>`).join('')}</div>`;
}

// Prodotto con miniatura: nome, numeri, variazione
function rpProdotti(lista, valore, sotto, vuoto = 'Niente da mostrare.') {
  if (!lista.length) return `<div class="empty-list">${vuoto}</div>`;
  return `<ol class="rp-prodotti">${lista.map(p => `
    <li>
      ${p.immagine ? `<img src="${escapeHtml(p.immagine + (p.immagine.includes('?') ? '&' : '?') + 'width=96')}" alt="" loading="lazy">` : '<span class="rp-noimg" aria-hidden="true"></span>'}
      <span class="rp-prod-nome" title="${escapeHtml(p.titolo)}">${escapeHtml(p.titolo)}</span>
      <span class="rp-prod-v">${valore(p)}</span>
      <span class="rp-prod-sotto">${sotto(p)}</span>
    </li>`).join('')}</ol>`;
}

function rpConsigli(r, negozio) {
  if (!r.consigli?.length) return '';
  const ord = { alta: 0, media: 1, bassa: 2 };
  const lista = r.consigli.map((c, i) => ({ ...c, i })).sort((a, b) => (ord[a.priorita] ?? 3) - (ord[b.priorita] ?? 3));
  const economia = TCAuth.canViewEconomics();
  return `
    <section class="rp-consigli" aria-label="Consigli">
      ${lista.map(c => `
        <article class="rp-consiglio is-${escapeHtml(c.priorita)} is-${escapeHtml(c.tipo)}">
          <div class="rp-consiglio-tag"><span class="rp-tipo">${escapeHtml(RP_TIPI[c.tipo] || c.tipo)}</span><span class="rp-prio">${escapeHtml(RP_PRIORITA[c.priorita] || '')}</span></div>
          <h4>${escapeHtml(c.titolo)}</h4>
          <p>${escapeHtml(c.testo)}</p>
          ${c.numeri ? `<p class="rp-numeri">${escapeHtml(c.numeri)}</p>` : ''}
          ${c.tipo === 'nuovo_prodotto' && economia ? ideaBottone(negozio, r.giorno, c.i) : ''}
        </article>`).join('')}
    </section>`;
}

// ── Report ──

function renderReport(negozio) {
  const colore = AN_COLORI[negozio.id] || 'var(--accent)';
  const giornoSel = Report.giorno[negozio.id] || null;
  const chiave = rpChiave(negozio.id, giornoSel);
  const ris = Report.dati[chiave], err = Report.errore[chiave];
  if (!ris && !err) rpCarica(negozio.id, giornoSel);
  const r = ris?.report, d = r?.dati;
  const giorni = ris?.giorni || [];
  const i = r ? giorni.indexOf(r.giorno) : -1;
  const prima = i >= 0 ? giorni[i + 1] : null, dopo = i > 0 ? giorni[i - 1] : null;
  const admin = TCAuth.isAdmin();
  const destra = r ? `
    <div class="an-anni" role="group" aria-label="Giorno del report">
      <button type="button" class="an-anno" ${prima ? '' : 'disabled'} onclick="rpScegliGiorno('${negozio.id}', '${prima}')" aria-label="Giorno prima">‹</button>
      <span class="an-anno is-on rp-giorno">${rpGiornoBreve(r.giorno)}</span>
      <button type="button" class="an-anno" ${dopo ? '' : 'disabled'} onclick="rpScegliGiorno('${negozio.id}', '${dopo}')" aria-label="Giorno dopo">›</button>
    </div>` : '';
  const testa = rpTesta(negozio, 'Report', `${escapeHtml(negozio.label)} · ${r ? `<b>${rpGiornoLungo(r.giorno)}</b>` : 'ogni notte alle 00:05 sul giorno appena chiuso'}`, destra);

  if (err) return `<div class="an-page" style="--an-c:${colore}">${testa}<div class="glass-card an-card"><div class="empty-list">${escapeHtml(err)}</div></div></div>`;
  if (!ris) return rpAttesa(colore, testa, 'Carico il report…');
  if (Report.rifai[negozio.id]) return rpAttesa(colore, testa, 'Sto scrivendo il report: numeri e consigli di Claude, ci vuole circa un minuto…');
  if (!r) return `<div class="an-page" style="--an-c:${colore}">${testa}
    <div class="glass-card empty-state"><h2>Ancora nessun report</h2><p>Il primo arriva stanotte alle 00:05, sulle vendite di oggi.</p>
    ${admin ? `<button type="button" class="btn btn-primary" onclick="rpRifai('${negozio.id}')">Scrivi ora quello di ieri</button>` : ''}</div></div>`;

  const k = d.kpi, cli = d.clienti, P = d.prodotti;
  const pz = (n) => `${anNum(n)} pz`;
  const serie = d.serie.map(([g, o, inc]) => ({ k: g, v: inc, nome: rpGiornoLungo(g), tip: `${anEuro(inc)} · ${anNum(o)} ordini`, etichetta: g === r.giorno || g.endsWith('-01') ? rpGiornoBreve(g) : '' }));
  const pctNuovi = cli.nuovi + cli.ritorno ? cli.nuovi * 100 / (cli.nuovi + cli.ritorno) : 0;
  const adv = d.adv;
  // I canali sotto il 2% (oltre i primi 5) insieme in «Altro»: la barra ha 6 colori
  const totCanali = anSomma(d.canali, 1);
  const canaliMix = [];
  for (const [nome, n] of d.canali) {
    if (canaliMix.length < 5 || n >= totCanali * 0.02) canaliMix.push({ nome: nome === 'Sconosciuto' ? 'Non tracciato' : nome, n });
    else { const a = canaliMix.find(x => x.nome === 'Altro') || canaliMix[canaliMix.push({ nome: 'Altro', n: 0 }) - 1]; a.n += n; }
  }

  const html = `
  <div class="an-page rp-page" style="--an-c:${colore}">
    ${testa}
    <div class="an-periodo">
      <span>Scritto ${new Date(r.creato_at).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${r.modello ? ' · consigli di Claude' : ''}</span>
      <span>I prodotti si giudicano sulle settimane: ultimi 7 giorni contro i 7 prima, ultimi 28 contro i 28 prima</span>
      ${admin ? `<button type="button" class="an-link" onclick="rpRifai('${negozio.id}', '${r.giorno}')">Rifai il report</button>` : ''}
    </div>

    ${r.errore ? `<div class="an-avvisi">${escapeHtml(r.errore)}</div>` : ''}

    ${r.sintesi ? `<section class="glass-card an-card rp-sintesi"><h3>Il giorno in breve</h3><p>${escapeHtml(r.sintesi)}</p></section>` : ''}
    ${rpConsigli(r, negozio.id)}
    ${ideeSezione(negozio.id)}

    <section class="an-kpis" aria-label="Numeri del giorno">
      ${rpKpi('Incasso del giorno', anEuro(k.g.incasso), anDelta(k.g.incasso, d.stesso_giorno_4sett.incasso), `media dello stesso giorno: ${anEuro(d.stesso_giorno_4sett.incasso)}`, true)}
      ${rpKpi('Ordini del giorno', anNum(k.g.ordini), anDelta(k.g.ordini, d.stesso_giorno_4sett.ordini), `media 28 giorni: ${anNum(d.media_giorno_28.ordini, 1)} al giorno`, true)}
      ${rpKpi('Ultimi 7 giorni', anEuro(k.s7.incasso), anDelta(k.s7.incasso, k.p7.incasso), `${anNum(k.s7.ordini)} ordini · 7 prima ${anEuro(k.p7.incasso)}`)}
      ${rpKpi('Ultimi 28 giorni', anEuro(k.m28.incasso), anDelta(k.m28.incasso, k.p28.incasso), `${anNum(k.m28.ordini)} ordini · 28 prima ${anEuro(k.p28.incasso)}`)}
      ${rpKpi('Ordine medio · 28 giorni', anEuro(k.m28.medio, 2), anDelta(k.m28.medio, k.p28.medio), `${anNum(k.m28.ordini ? k.m28.articoli / k.m28.ordini : 0, 1)} articoli per ordine`)}
      ${rpKpi('Clienti nuovi · 28 giorni', `${anNum(pctNuovi, 0)}%`, '', `${anNum(cli.nuovi)} nuovi · ${anNum(cli.ritorno)} ordini di chi era già cliente`)}
      ${rpKpi('Catalogo', `${anNum(P.venduti_28)} / ${anNum(P.catalogo_attivi)}`, '', `prodotti attivi venduti in 28 giorni · ${anNum(P.fermi_tot)} fermi`)}
      ${adv ? rpKpi('ADV Meta · 7 giorni', adv.s7.roas == null ? '—' : `ROAS ${anNum(adv.s7.roas, 2)}`, '', `${anEuro(adv.s7.spesa)} spesi · ${anNum(adv.s7.acquisti)} acquisti`)
            : rpKpi('Ordini da ADV Meta · 28 giorni', anNum(d.ordini_adv_28.ordini), '', `${anEuro(d.ordini_adv_28.incasso)} · dai link delle inserzioni`)}
    </section>

    <section class="glass-card an-card an-span-2">
      <header class="an-card-head"><div><h3>Ultimi 28 giorni</h3><p>Incasso giorno per giorno · in colore pieno il giorno del report</p></div></header>
      ${rpColonne(serie, r.giorno, v => anEuro(v))}
    </section>

    <h3 class="rp-sezione">Prodotti</h3>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>In crescita</h3><p>Ultimi 7 giorni contro i 7 prima (almeno 3 pezzi)</p></div></header>
        ${rpProdotti(P.crescita, p => pz(p.s7), p => `erano ${anNum(p.p7)} · ${anDelta(p.s7, p.p7)}`, 'Nessun prodotto in crescita netta questa settimana.')}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>In calo</h3><p>Ultimi 7 giorni contro i 7 prima</p></div></header>
        ${rpProdotti(P.calo, p => pz(p.s7), p => `erano ${anNum(p.p7)} · ${anDelta(p.s7, p.p7)}`, 'Nessun prodotto in calo netto questa settimana.')}
      </section>
    </div>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>I più venduti · 28 giorni</h3><p>Pezzi venduti e incasso · a confronto coi 28 giorni prima</p></div></header>
        ${rpProdotti(P.top_28, p => pz(p.m28), p => `${anEuro(p.incasso28)} · ${anDelta(p.m28, p.p28)}`)}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Venduti il ${rpGiornoBreve(r.giorno)}</h3><p>Pezzi del giorno · tra parentesi la media al giorno degli ultimi 28</p></div></header>
        ${rpProdotti(P.top_giorno, p => pz(p.g), p => `(${anNum(p.m28 / 28, 1)} al giorno)`, 'Nessun prodotto venduto.')}
      </section>
    </div>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Fermi</h3><p>${anNum(P.fermi_tot)} prodotti attivi senza vendite negli ultimi 28 giorni · prima quelli che vendevano nei 28 giorni prima${TCAuth.isAdmin() ? ' · spunta quelli da togliere dal negozio' : ''}</p></div></header>
        ${rpFermiHtml(negozio.id, P)}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Nuovi</h3><p>Messi online negli ultimi 28 giorni e quanto hanno venduto</p></div></header>
        ${rpProdotti(P.nuovi, p => pz(p.m28), p => `online dal ${rpGiornoBreve(p.creato)}`, 'Nessun prodotto nuovo nelle ultime 4 settimane.')}
      </section>
    </div>
    <section class="glass-card an-card an-span-2">
      <header class="an-card-head"><div><h3>Per gruppo</h3><p>Pezzi venduti negli ultimi 28 giorni per gruppo di prodotto (la parte del titolo prima di « - »)</p></div></header>
      ${anBarre(d.gruppi.slice(0, 10).map(g => ({ nome: g.gruppo, v: g.m28, testo: pz(g.m28), sotto: `${anEuro(g.incasso28)} · prima ${anNum(g.p28)}` })))}
    </section>

    ${rpRitornoSezione(negozio)}

    <h3 class="rp-sezione">Chi compra · ultimi 28 giorni</h3>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Uomini e donne</h3><p>Stima dal nome di chi ordina${adv?.eta_sesso?.length ? ' · l\'età è nella scheda ADV' : ''}</p></div></header>
        ${anMix([{ nome: 'Donne', n: cli.sesso.f }, { nome: 'Uomini', n: cli.sesso.m }, { nome: 'Non si capisce dal nome', n: cli.sesso.nd }].filter(x => x.n))}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Quanto prendono</h3><p>Articoli per ordine · ${anNum(cli.piu_ordini)} clienti hanno ordinato più volte in 8 settimane</p></div></header>
        ${anMix([{ nome: '1 articolo', n: cli.articoli['1'] }, { nome: '2 articoli', n: cli.articoli['2'] }, { nome: '3 o più', n: cli.articoli['3+'] }].filter(x => x.n))}
      </section>
    </div>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Regioni</h3><p>Ordini per regione${cli.estero ? ` · ${anNum(cli.estero)} dall'estero` : ''}</p></div></header>
        ${anBarre(cli.regioni.slice(0, 10).map(([nome, n, inc]) => ({ nome, v: n, testo: anNum(n), sotto: `${anPct(n, k.m28.ordini, 1)} · ${anEuro(inc)}` })))}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Province</h3><p>Le province con più ordini</p></div></header>
        ${anBarre(cli.province.slice(0, 10).map(([nome, n, inc]) => ({ nome, v: n, testo: anNum(n), sotto: `${anPct(n, k.m28.ordini, 1)} · ${anEuro(inc)}` })))}
      </section>
    </div>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>A che ora</h3><p>Ordini per ora del giorno</p></div></header>
        ${rpColonne(cli.ore.map((n, h) => ({ k: h, v: n, nome: `Dalle ${h} alle ${h + 1}`, tip: `${anNum(n)} ordini`, etichetta: h % 3 === 0 ? String(h) : '' })), -1, v => `${anNum(v)} ordini`, 120)}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Che giorno</h3><p>Ordini per giorno della settimana</p></div></header>
        ${rpColonne(cli.settimana.map((n, g) => ({ k: g, v: n, nome: AN_GIORNI_LUNGHI[g], tip: `${anNum(n)} ordini`, etichetta: AN_GIORNI[g] })), -1, v => `${anNum(v)} ordini`, 120)}
      </section>
    </div>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Taglie</h3><p>Pezzi venduti per taglia</p></div></header>
        ${anBarre(d.varianti.taglie.slice(0, 8).map(([nome, n]) => ({ nome, v: n, testo: pz(n), sotto: anPct(n, anSomma(d.varianti.taglie, 1), 1) })))}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Colori e modelli</h3><p>Le altre scelte nelle varianti</p></div></header>
        ${anBarre(d.varianti.altre.slice(0, 8).map(([nome, n]) => ({ nome, v: n, testo: pz(n), sotto: anPct(n, anSomma(d.varianti.altre, 1), 1) })))}
      </section>
    </div>

    <h3 class="rp-sezione">Da dove arrivano · ultimi 28 giorni</h3>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Canali</h3><p>Prima visita al negozio prima dell'ordine (dati di Shopify)${d.provenienza_letti < k.m28.ordini ? ` · ${anNum(d.provenienza_letti)} ordini su ${anNum(k.m28.ordini)} già letti` : ''}</p></div></header>
        ${anMix(canaliMix)}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Pagina d'ingresso</h3><p>La pagina da cui sono entrati i clienti che poi hanno comprato</p></div></header>
        ${anBarre(d.pagine.slice(0, 8).map(([nome, n]) => ({ nome, v: n, testo: anNum(n), sotto: `${anPct(n, d.provenienza_letti, 1)} degli ordini` })))}
      </section>
    </div>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Prodotti spinti dalle ADV Meta</h3><p>Ordini arrivati da un'inserzione, per prodotto della pagina d'ingresso · ${anNum(d.ordini_adv_28.ordini)} ordini, ${anEuro(d.ordini_adv_28.incasso)}</p></div></header>
        ${anBarre(d.ordini_adv_28.prodotti.slice(0, 8).map(([nome, n, inc]) => ({ nome, v: n, testo: anNum(n), sotto: anEuro(inc) })))}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Codici sconto</h3><p>Ordini con un codice sconto</p></div></header>
        ${anBarre(d.sconti.slice(0, 8).map(([nome, n, inc]) => ({ nome, v: n, testo: anNum(n), sotto: `${anPct(n, k.m28.ordini, 1)} · ${anEuro(inc)}` })))}
      </section>
    </div>
    ${rpConcSezione(negozio)}
  </div>`;
  return html;
}

// ── ADV ──

async function advCarica(negozio, giorni) {
  const chiave = `${negozio}|${giorni}`;
  if (Adv.inCorso[chiave]) return;
  Adv.inCorso[chiave] = true;
  delete Adv.errore[chiave];
  try {
    const { data, error } = await supabaseClient.rpc('tc_brand_adv', { p_store: negozio, p_giorni: giorni });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Dati non disponibili');
    Adv.dati[chiave] = data;
  } catch (e) {
    Adv.errore[chiave] = /function .* does not exist|Could not find the function/i.test(e.message || '')
      ? 'Esegui lo script sql/brand-report.sql su Supabase.' : (e.message || String(e));
  }
  Adv.inCorso[chiave] = false;
  rpRidisegna(negozio, 'adv');
}

// ── ADV: oggi in tempo reale ──
const ADV_OGGI_OGNI = 60_000;
let advOggiTimer = null;

async function advOggiCarica(negozio) {
  const st = Adv.oggi[negozio] || (Adv.oggi[negozio] = {});
  if (st.inCorso) return;
  st.inCorso = true;
  advOggiDisegna(negozio);
  try {
    const { data, error } = await supabaseClient.functions.invoke('meta-ads', { body: { oggi: negozio } });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Meta non risponde');
    st.d = data; st.err = null;
  } catch (e) {
    st.err = e.message || String(e);
  }
  st.inCorso = false; st.at = Date.now();
  advOggiDisegna(negozio);
}

const advOggiVisibile = (negozio) => Nav.current === 'analisi' && Analisi.canale === 'adv' && Analisi.negozio === negozio;

// Ridisegna solo il riquadro, senza toccare il resto della pagina
function advOggiDisegna(negozio) {
  const el = document.getElementById('adv-oggi');
  if (el && advOggiVisibile(negozio)) el.outerHTML = advOggiHtml(negozio);
}

function advOggiAvvia(negozio) {
  const st = Adv.oggi[negozio];
  if (!st || (!st.inCorso && (!st.at || Date.now() - st.at > ADV_OGGI_OGNI))) advOggiCarica(negozio);
  if (advOggiTimer) clearInterval(advOggiTimer);
  advOggiTimer = setInterval(() => {
    if (!advOggiVisibile(negozio)) { clearInterval(advOggiTimer); advOggiTimer = null; return; }
    if (!document.hidden) advOggiCarica(negozio);
  }, ADV_OGGI_OGNI);
}

function advOggiHtml(negozio) {
  const st = Adv.oggi[negozio] || {};
  const d = st.d;
  const roas = (v, s) => s ? v / s : null;
  const fRoas = (x) => x == null ? '—' : anNum(x, 2);
  const roasCls = (x) => x == null ? '' : x >= 3 ? 'is-buono' : x < 1.5 ? 'is-male' : 'is-pari';
  const stato = st.inCorso ? 'Leggo da Meta…'
    : d ? `Letto alle ${new Date(d.letto_at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })} · si rilegge ogni minuto` : '';
  const testa = `<header class="an-card-head"><div><h3><span class="adv-live" aria-hidden="true"></span>Oggi in tempo reale</h3>
      <p>${escapeHtml(stato)}</p></div>
      <button type="button" class="an-link" onclick="advOggiCarica('${negozio}')" ${st.inCorso ? 'disabled' : ''}>Rileggi</button></header>`;
  if (!d) return `<section id="adv-oggi" class="glass-card an-card an-span-2 adv-oggi">${testa}
    <div class="empty-list">${st.err ? escapeHtml(st.err) : 'Leggo i numeri di oggi da Meta…'}</div></section>`;

  const t = d.totale, sh = d.shopify;
  const rMeta = roas(t.valore, t.spesa), rShop = roas(sh.incasso, t.spesa), rAdv = roas(sh.incasso_adv, t.spesa);
  // Ora per ora: spesa (colonne) con valore Meta e incasso Shopify nel suggerimento
  const oraAdesso = Number(new Date().toLocaleString('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23' }));
  const perOra = new Map(d.ore.map(o => [o.ora, o]));
  let spesaCum = 0, incCum = 0;
  const ore = Array.from({ length: oraAdesso + 1 }, (_, h) => {
    const o = perOra.get(h) || { spesa: 0, acquisti: 0, valore: 0 };
    spesaCum += o.spesa; incCum += sh.ore[h] || 0;
    return { k: h, v: Number(o.spesa), nome: `Dalle ${String(h).padStart(2, '0')}:00`, etichetta: h % 3 === 0 ? `${h}` : '',
      tip: `Spesa ${anEuro(o.spesa, 2)} · ${anNum(o.acquisti)} acq. Meta · ${anEuro(o.valore)}<br>Incasso Shopify ${anEuro(sh.ore[h] || 0)}<br>Da inizio giornata: ROAS sugli incassi ${fRoas(roas(incCum, spesaCum))}` };
  });

  return `<section id="adv-oggi" class="glass-card an-card an-span-2 adv-oggi">${testa}
    ${d.errori?.length ? `<div class="an-avvisi">${d.errori.map(escapeHtml).join('<br>')}</div>` : ''}
    <div class="an-kpis adv-oggi-kpis">
      ${rpKpi('ROAS Meta oggi', fRoas(rMeta), '', `${anEuro(t.valore)} di acquisti su ${anEuro(t.spesa, 2)} spesi`, true)}
      ${rpKpi('ROAS sugli incassi', fRoas(rShop), '', `tutti gli ordini Shopify di oggi: ${anNum(sh.ordini)} · ${anEuro(sh.incasso)}`)}
      ${rpKpi('ROAS ordini da ADV', fRoas(rAdv), '', `${anNum(sh.ordini_adv)} ordini col link di una campagna · ${anEuro(sh.incasso_adv)}`)}
      ${rpKpi('Spesa oggi', anEuro(t.spesa, 2), '', `${anNum(t.acquisti)} ${t.acquisti === 1 ? 'acquisto' : 'acquisti'} Meta · ${t.acquisti ? `${anEuro(t.spesa / t.acquisti, 2)} ad acquisto` : 'nessun acquisto'} · ${anNum(t.clic)} clic`)}
    </div>
    ${ore.some(o => o.v) ? `<p class="adv-oggi-nota">Spesa ora per ora (passa sopra una colonna)</p>${rpColonne(ore, oraAdesso, v => anEuro(v, 2), 110)}` : ''}
    ${d.campagne.length ? `<div class="an-tabella-wrap"><table class="an-tabella rp-tabella">
      <thead><tr><th>Campagna</th><th>Budget al giorno</th><th>Spesa oggi</th><th>Acquisti</th><th>Valore</th><th>ROAS</th><th>Ordini Shopify</th></tr></thead>
      <tbody>${d.campagne.map(c => { const x = roas(c.valore, c.spesa); return `<tr>
        <td class="rp-nome">${escapeHtml(c.nome || c.id)}</td>
        <td>${c.budget_giorno ? `${anEuro(c.budget_giorno)} · ${anPct(c.spesa, c.budget_giorno, 0)} usato` : '—'}</td>
        <td>${anEuro(c.spesa, 2)}</td><td>${anNum(c.acquisti)}</td><td>${anEuro(c.valore)}</td>
        <td><span class="an-delta ${roasCls(x)}">${fRoas(x)}</span></td>
        <td>${c.ordini_shopify ? `${anNum(c.ordini_shopify)} · ${anEuro(c.incasso_shopify)}` : '—'}</td></tr>`; }).join('')}</tbody>
    </table></div>` : '<div class="empty-list">Oggi nessuna spesa sulle campagne.</div>'}
    <p class="adv-oggi-nota">Meta dà spesa e acquisti con un po' di ritardo (le ore anche di qualche ora) e li assesta nei giorni dopo; gli ordini Shopify arrivano ogni 5 minuti.</p>
  </section>`;
}

function advScegli(negozio, giorni) { Adv.giorni[negozio] = giorni; renderAnalisiPage(); }

async function advAggiorna(negozio) {
  if (Adv.aggiorna) return;
  Adv.aggiorna = true;
  renderAnalisiPage();
  try {
    const { data, error } = await supabaseClient.functions.invoke('meta-ads', { body: {} });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Meta non risponde');
    const ko = (data.esiti || []).filter(e => e.errore);
    showToast(ko.length ? `ADV: ${ko.map(e => `${e.account}: ${e.errore}`).join(' · ')}` : 'ADV aggiornate', ko.length ? 'error' : 'success');
  } catch (e) {
    showToast(`ADV non aggiornate: ${e.message || e}`, 'error');
  }
  Adv.aggiorna = false;
  for (const k of Object.keys(Adv.dati)) delete Adv.dati[k];
  renderAnalisiPage();
}

async function advCollega(account, negozio) {
  const { data, error } = await supabaseClient.rpc('tc_meta_ads_negozio', { p_account: account, p_negozio: negozio });
  if (error || !data?.success) return showToast(error?.message || data?.error || 'Non collegato', 'error');
  for (const k of Object.keys(Adv.dati)) delete Adv.dati[k];
  showToast('Account collegato: leggo i numeri da Meta');
  advAggiorna(negozio);
}

function renderAdv(negozio) {
  const colore = AN_COLORI[negozio.id] || 'var(--accent)';
  const giorni = Adv.giorni[negozio.id] || 7;
  const chiave = `${negozio.id}|${giorni}`;
  const d = Adv.dati[chiave], err = Adv.errore[chiave];
  if (!d && !err) advCarica(negozio.id, giorni);
  const admin = TCAuth.isAdmin();
  const destra = `
    <div class="an-anni" role="group" aria-label="Periodo">
      ${[7, 14, 30].map(g => `<button type="button" class="an-anno ${g === giorni ? 'is-on' : ''}" aria-pressed="${g === giorni}" onclick="advScegli('${negozio.id}', ${g})">${g} giorni</button>`).join('')}
    </div>`;
  const testa = rpTesta(negozio, 'ADV', `${escapeHtml(negozio.label)} · pubblicità Meta (Facebook e Instagram)${d?.account?.length ? ` · <b>${rpGiornoBreve(d.da)} – ${rpGiornoBreve(d.a)}</b>` : ''}`, destra);

  if (err) return `<div class="an-page" style="--an-c:${colore}">${testa}<div class="glass-card an-card"><div class="empty-list">${escapeHtml(err)}</div></div></div>`;
  if (!d) return rpAttesa(colore, testa, 'Carico le ADV…');
  if (Adv.aggiorna) return rpAttesa(colore, testa, 'Leggo i numeri da Meta…');

  // Meta non ancora collegato
  if (!d.collegato) return `<div class="an-page" style="--an-c:${colore}">${testa}
    <div class="glass-card empty-state rp-collega"><h2>ADV non ancora collegate</h2>
      ${admin ? `<p>Serve un token di Meta che legga gli account pubblicitari:</p>
      <ol>
        <li>Meta Business Suite → Impostazioni dell'azienda → <b>Utenti di sistema</b>: aggiungi un utente di sistema (amministratore).</li>
        <li>Assegnagli gli <b>account pubblicitari</b> dei negozi (anche solo «Visualizza rendimento»).</li>
        <li><b>Genera token</b> per l'app CS Chat Connect, con il permesso <b>ads_read</b> e senza scadenza.</li>
        <li>Il token va salvato nel server come secret <b>META_ADS_TOKEN</b> (lo fa Claude Code): poi gli account compaiono qui da soli.</li>
      </ol>
      <button type="button" class="btn btn-secondary" onclick="advAggiorna('${negozio.id}')">Prova a leggere da Meta</button>`
      : '<p>Un amministratore deve collegare gli account pubblicitari di Meta.</p>'}
    </div></div>`;

  // Nessun account per questo negozio
  if (!d.account.length) return `<div class="an-page" style="--an-c:${colore}">${testa}
    <div class="glass-card empty-state rp-collega"><h2>Nessun account pubblicitario per ${escapeHtml(negozio.label)}</h2>
      ${admin && d.liberi.length ? `<p>Account di Meta non ancora assegnati a un negozio:</p>
        <div class="rp-liberi">${d.liberi.map(a => `<button type="button" class="btn btn-secondary" onclick="advCollega('${escapeHtml(a.id)}', '${negozio.id}')">Collega «${escapeHtml(a.nome)}»</button>`).join('')}</div>`
      : `<p>${admin ? 'Il token di Meta non vede altri account pubblicitari: assegna quello del negozio all\'utente di sistema.' : 'Un amministratore deve collegare l\'account pubblicitario del negozio.'}</p>`}
    </div></div>`;

  const t = d.totale, p = d.prima;
  const roas = (v, s) => s ? v / s : null;
  const fRoas = (x) => x == null ? '—' : anNum(x, 2);
  const errori = d.account.filter(a => a.ultimo_errore);
  const ultimo = d.account.map(a => a.ultimo_sync_at).filter(Boolean).sort().pop();
  const perGiorno = d.per_giorno.map(([g, s, a, v]) => ({ k: g, v: Number(s), nome: rpGiornoLungo(g), tip: `Spesa ${anEuro(s, 2)}<br>${anNum(a)} acquisti · ${anEuro(v)}<br>ROAS ${fRoas(roas(v, s))}`, etichetta: rpGiornoBreve(g) }));
  const etaSesso = d.pubblico.filter(x => x.tipo === 'eta_sesso');
  const eta = [...new Set(etaSesso.map(x => x.chiave.split('|')[0]))].filter(e => e !== 'Unknown').sort();
  const cella = (e, s) => etaSesso.find(x => x.chiave === `${e}|${s}`) || {};
  const regioni = d.pubblico.filter(x => x.tipo === 'regione').sort((a, b) => b.spesa - a.spesa).slice(0, 10);
  const piatt = d.pubblico.filter(x => x.tipo === 'piattaforma').sort((a, b) => b.spesa - a.spesa).slice(0, 8);
  const STATI = { ACTIVE: 'Attiva', PAUSED: 'In pausa', CAMPAIGN_PAUSED: 'In pausa', ARCHIVED: 'Archiviata', DELETED: 'Eliminata', WITH_ISSUES: 'Con problemi', IN_PROCESS: 'In revisione' };
  const roasCls = (x) => x == null ? '' : x >= 3 ? 'is-buono' : x < 1.5 ? 'is-male' : 'is-pari';
  setTimeout(() => advOggiAvvia(negozio.id), 0);

  return `
  <div class="an-page rp-page" style="--an-c:${colore}">
    ${testa}
    ${advOggiHtml(negozio.id)}
    <div class="an-periodo">
      <span>${d.account.map(a => escapeHtml(a.nome)).join(', ')}</span>
      <span>${ultimo ? `Letto da Meta ${new Date(ultimo).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Non ancora letto da Meta'} · si aggiorna ogni ora</span>
      <span>Acquisti e valore come li conta Meta; «ordini Shopify» = ordini arrivati con il link della campagna</span>
      ${admin ? `<button type="button" class="an-link" onclick="advAggiorna('${negozio.id}')">Aggiorna ora</button>` : ''}
    </div>
    ${errori.length ? `<div class="an-avvisi">${errori.map(a => `${escapeHtml(a.nome)}: ${escapeHtml(a.ultimo_errore)}`).join('<br>')}</div>` : ''}

    <section class="an-kpis" aria-label="Numeri delle ADV">
      ${rpKpi('Spesa', anEuro(t.spesa, 2), anDelta(t.spesa, p.spesa), `${giorni} giorni prima: ${anEuro(p.spesa)}`, true)}
      ${rpKpi('ROAS', fRoas(roas(t.valore, t.spesa)), anDelta(roas(t.valore, t.spesa), roas(p.valore, p.spesa)), `valore acquisti / spesa · prima ${fRoas(roas(p.valore, p.spesa))}`, true)}
      ${rpKpi('Acquisti (Meta)', anNum(t.acquisti), anDelta(t.acquisti, p.acquisti), `${anEuro(t.valore)} di valore`)}
      ${rpKpi('Costo per acquisto', t.acquisti ? anEuro(t.spesa / t.acquisti, 2) : '—', anDelta(t.acquisti ? t.spesa / t.acquisti : null, p.acquisti ? p.spesa / p.acquisti : null, { meglioGiu: true }))}
      ${rpKpi('Clic sul link', anNum(t.clic), anDelta(t.clic, p.clic), `${t.impressioni ? anNum(t.clic * 100 / t.impressioni, 2) : '0'}% delle visualizzazioni · ${t.clic ? anEuro(t.spesa / t.clic, 2) : '—'} a clic`)}
      ${rpKpi('Aggiunte al carrello', anNum(t.carrello), '', t.clic ? `${anNum(t.carrello * 100 / t.clic, 1)}% dei clic` : '')}
      ${rpKpi('Ordini Shopify da ADV', anNum(d.ordini_meta), '', `${anPct(d.ordini_meta, d.ordini_tot, 1)} dei ${anNum(d.ordini_tot)} ordini del periodo`)}
      ${rpKpi('Visualizzazioni', anNum(t.impressioni), '', t.impressioni ? `${anEuro(t.spesa * 1000 / t.impressioni, 2)} ogni 1000` : '')}
    </section>

    <section class="glass-card an-card an-span-2">
      <header class="an-card-head"><div><h3>Spesa giorno per giorno</h3><p>Passa sopra una colonna per acquisti e ROAS del giorno</p></div></header>
      ${perGiorno.length ? rpColonne(perGiorno, null, v => anEuro(v, 2)) : '<div class="empty-list">Nessuna spesa nel periodo.</div>'}
    </section>

    <section class="glass-card an-card an-span-2">
      <header class="an-card-head"><div><h3>Campagne</h3><p>ROAS: verde da 3 in su, rosso sotto 1,5</p></div></header>
      ${d.campagne.length ? `<div class="an-tabella-wrap"><table class="an-tabella rp-tabella">
        <thead><tr><th>Campagna</th><th>Stato</th><th>Budget al giorno</th><th>Spesa</th><th>Clic</th><th>Acquisti</th><th>Valore</th><th>ROAS</th><th>Ordini Shopify</th></tr></thead>
        <tbody>${d.campagne.map(c => { const x = roas(c.valore, c.spesa); return `<tr>
          <td class="rp-nome">${escapeHtml(c.nome || c.id)}</td>
          <td>${escapeHtml(STATI[c.stato] || c.stato || '—')}</td>
          <td>${c.budget_giorno ? anEuro(c.budget_giorno) : '—'}</td>
          <td>${anEuro(c.spesa, 2)}</td><td>${anNum(c.clic)}</td><td>${anNum(c.acquisti)}</td><td>${anEuro(c.valore)}</td>
          <td><span class="an-delta ${roasCls(x)}">${fRoas(x)}</span></td>
          <td>${c.ordini_shopify ? `${anNum(c.ordini_shopify)} · ${anEuro(c.incasso_shopify)}` : '—'}</td></tr>`; }).join('')}</tbody>
      </table></div>` : '<div class="empty-list">Nessuna campagna con spesa nel periodo.</div>'}
    </section>

    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Età e sesso</h3><p>Acquisti e ROAS per fascia d'età (Meta)</p></div></header>
        ${eta.length ? `<div class="an-tabella-wrap"><table class="an-tabella rp-tabella">
          <thead><tr><th>Età</th><th>Donne</th><th>Uomini</th></tr></thead>
          <tbody>${eta.map(e => `<tr><td class="rp-nome">${escapeHtml(e)}</td>${['female', 'male'].map(s => { const c = cella(e, s); const x = roas(c.valore, c.spesa); return `<td data-tip="${escapeHtml(`<b>${RP_ETA_SESSO[s]} ${escapeHtml(e)}</b><br>Spesa ${anEuro(c.spesa || 0, 2)}<br>${anNum(c.acquisti || 0)} acquisti · ${anEuro(c.valore || 0)}`)}">${anNum(c.acquisti || 0)} acq. <span class="an-delta ${roasCls(x)}">${fRoas(x)}</span></td>`; }).join('')}</tr>`).join('')}</tbody>
        </table></div>` : '<div class="empty-list">Niente da mostrare.</div>'}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Regioni</h3><p>Spesa per regione, con acquisti e ROAS</p></div></header>
        ${anBarre(regioni.map(x => ({ nome: x.chiave, v: Number(x.spesa), testo: anEuro(x.spesa), sotto: `${anNum(x.acquisti)} acq. · ROAS ${fRoas(roas(x.valore, x.spesa))}` })))}
      </section>
    </div>
    <div class="an-griglia">
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Inserzioni</h3><p>Le inserzioni con più spesa</p></div></header>
        ${anBarre(d.inserzioni.slice(0, 10).map(x => ({ nome: x.nome || x.id, v: Number(x.spesa), testo: anEuro(x.spesa), sotto: `${anNum(x.acquisti)} acq. · ROAS ${fRoas(roas(x.valore, x.spesa))}` })))}
      </section>
      <section class="glass-card an-card">
        <header class="an-card-head"><div><h3>Dove girano</h3><p>Piattaforma e posizionamento</p></div></header>
        ${anBarre(piatt.map(x => ({ nome: x.chiave.replace('|', ' · ').replace(/_/g, ' '), v: Number(x.spesa), testo: anEuro(x.spesa), sotto: `${anNum(x.acquisti)} acq. · ROAS ${fRoas(roas(x.valore, x.spesa))}` })))}
      </section>
    </div>
  </div>`;
}
