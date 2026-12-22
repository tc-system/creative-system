/**
 * T&C Factory — Cassa
 * Movimenti da riscuotere e riscossi (un movimento = un ordine con importo),
 * filtrabili e collegati ai clienti.
 */

const CassaState = {
  stato: 'tutti',      // 'tutti' | 'da-fatturare' | 'fatturati' | 'da-riscuotere' | 'riscossi'
  societa: '',         // '' = tutte, '__none__' = senza società (js/fatturazione.js)
  clientId: '',        // '' = tutti, '__none__' = senza cliente
  tag: '',             // '' = tutte le tipologie
  periodo: 'tutto',    // 'tutto' | 'mese' | 'mese-scorso' | 'anno' | 'custom'
  from: '',
  to: '',
  search: '',
  soloEvasi: false,
};

// Data del movimento: incasso per i riscossi, data ordine per quelli da riscuotere
function movementDate(o) {
  return o.paymentDone ? (o.paymentDate || o.dataOrdine) : o.dataOrdine;
}

function cassaPeriodRange() {
  const now = new Date();
  const iso = (d) => localISODate(d);
  switch (CassaState.periodo) {
    case 'mese':        return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), iso(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
    case 'mese-scorso': return [iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), iso(new Date(now.getFullYear(), now.getMonth(), 0))];
    case 'anno':        return [`${now.getFullYear()}-01-01`, `${now.getFullYear()}-12-31`];
    case 'custom':      return [CassaState.from || '0000-01-01', CassaState.to || '9999-12-31'];
    default:            return ['0000-01-01', '9999-12-31'];
  }
}

function getCassaMovements() {
  const [from, to] = cassaPeriodRange();
  const q = CassaState.search.trim().toLowerCase();

  return TCFactory.getOrders()
    .filter(o => !o.deletedAt && Fatt.totale(o) > 0)
    .filter(o => cassaStatoOk(o, CassaState.stato))
    .filter(o => !CassaState.societa || (CassaState.societa === '__none__' ? !o.fattSocietaId : o.fattSocietaId === CassaState.societa))
    .filter(o => !CassaState.soloEvasi || o.paymentDone || o.archived || Pulsanti.isEvaso(o))
    .filter(o => !CassaState.tag || (o.tags || []).includes(CassaState.tag))
    .filter(o => !CassaState.clientId || (CassaState.clientId === '__none__' ? !o.clientId : o.clientId === CassaState.clientId))
    .filter(o => { const d = movementDate(o) || ''; return d >= from && d <= to; })
    .filter(o => {
      if (!q) return true;
      const c = TCFactory.getClient(o.clientId);
      return o.nome.toLowerCase().includes(q) || TCFactory.orderCode(o).includes(q) || (c && TCFactory.clientName(c).toLowerCase().includes(q));
    })
    .sort((a, b) => (movementDate(b) || '').localeCompare(movementDate(a) || ''));
}

function cassaStatoOk(o, stato) {
  switch (stato) {
    case 'da-fatturare':  return !Fatt.fatturato(o);
    case 'fatturati':     return Fatt.fatturato(o);
    case 'da-riscuotere': return !o.paymentDone;
    case 'riscossi':      return o.paymentDone;
    default:              return true;
  }
}

// Totali di una lista di ordini: da fatturare, fatturato, riscosso (anche acconti), da riscuotere
function cassaTotali(list) {
  const t = { daFatt: 0, nDaFatt: 0, fatt: 0, nFatt: 0, risc: 0, nRisc: 0, daRisc: 0, nDaRisc: 0 };
  for (const o of list) {
    const tot = Fatt.totale(o);
    if (Fatt.fatturato(o)) { t.fatt += tot; t.nFatt++; } else { t.daFatt += tot; t.nDaFatt++; }
    const inc = Fatt.incassato(o), resto = Fatt.daRiscuotere(o);
    if (inc > 0) { t.risc += inc; t.nRisc++; }
    if (resto > 0) { t.daRisc += resto; t.nDaRisc++; }
  }
  return t;
}

function setCassa(key, value) {
  CassaState[key] = value;
  renderCassaPage();
}

function setCassaSearch(v) {
  CassaState.search = v;
  renderCassaPage();
  const el = document.getElementById('cassa-search');
  if (el) { el.focus(); el.setSelectionRange(v.length, v.length); }
}

function resetCassaFilters() {
  Object.assign(CassaState, { stato: 'tutti', societa: '', clientId: '', tag: '', periodo: 'tutto', from: '', to: '', search: '', soloEvasi: false });
  renderCassaPage();
}

// Cassa con dentro i Corrispettivi (dal 2026-12-14): due schede come i box di Ordini.
//  #/cassa → Cassa (o Corrispettivi per chi ha solo quel permesso)   #/cassa/corrispettivi → Corrispettivi
function openCassaPage() {
  const schede = [TCAuth.canViewEconomics() && ['cassa', 'Cassa'], TCAuth.canViewCorrispettivi() && ['corrispettivi', 'Corrispettivi']].filter(Boolean);
  const attiva = schede.some(([id]) => id === Nav.param) ? Nav.param : schede[0]?.[0];
  const bar = document.getElementById('cassa-schede');
  if (bar) bar.innerHTML = schede.length > 1 ? `<div class="lav-boxes-wrap ctrl-schede"><div class="lav-boxes" role="tablist" aria-label="Scheda">
    ${schede.map(([id, label]) => `<button type="button" role="tab" aria-selected="${attiva === id}" class="lav-box lav-box-riga ${attiva === id ? 'active' : ''}"
      onclick="Nav.go('cassa', '${id}')"><span class="lav-box-nome">${label}</span></button>`).join('')}</div></div>` : '';
  const corr = attiva === 'corrispettivi';
  document.getElementById('economic-root').hidden = corr;
  document.getElementById('corrispettivi-root').hidden = !corr;
  if (corr) renderCorrispettiviPage(); else renderCassaPage();
}

function renderCassaPage() {
  const root = document.getElementById('economic-root');
  if (!root) return;
  if (!TCAuth.canViewEconomics()) { root.innerHTML = ''; return; }

  if (!Fatt.caricato) Fatt.carica().then(() => renderCassaPage());
  const moves = getCassaMovements();
  const t = cassaTotali(moves);
  const sum = (list) => list.reduce((s, o) => s + Fatt.totale(o), 0);
  const hasClients = TCFactory.isClientsAvailable();
  const filtersActive = CassaState.stato !== 'tutti' || CassaState.societa || CassaState.clientId || CassaState.tag || CassaState.periodo !== 'tutto' || CassaState.search || CassaState.soloEvasi;
  const n = (k) => `${k} ${k === 1 ? 'ordine' : 'ordini'}`;
  const card = (stato, label, color, ink, val, k) => `
      <button type="button" class="glass-card stat-card stat-card-btn ${CassaState.stato === stato ? 'selected' : ''}" onclick="setCassa('stato', CassaState.stato === '${stato}' ? 'tutti' : '${stato}')" aria-pressed="${CassaState.stato === stato}">
        <div class="stat-card-glow" style="background:${color};"></div>
        <div class="stat-card-label" style="color:${ink};">${label}</div>
        <div class="stat-card-value" style="color:${ink};font-size:1.5rem;">${euro(val)}</div>
        <div style="font-size:0.75rem;color:var(--text-muted);">${n(k)}</div>
      </button>`;

  // Riepilogo per società: sugli ordini del periodo/filtri, senza il filtro società
  const perSoc = (() => {
    const soc = Fatt.societa;
    if (!soc.length) return '';
    const salva = CassaState.societa; CassaState.societa = '';
    const base = getCassaMovements(); CassaState.societa = salva;
    const gruppi = [...soc.map(s => ({ id: s.id, nome: s.nome, sotto: Fatt.programma(s.programma), list: base.filter(o => o.fattSocietaId === s.id) })),
      { id: '__none__', nome: 'Senza società', sotto: 'da scegliere sull\'ordine', list: base.filter(o => !o.fattSocietaId || !Fatt.get(o.fattSocietaId)) }]
      .filter(g => g.list.length || (g.id !== '__none__' && Fatt.get(g.id)?.attiva));
    const num = (l, v, c) => `<div class="cassa-soc-num" style="--c:${c};"><span>${l}</span><strong>${euro(v)}</strong></div>`;
    return `<div class="cassa-societa">${gruppi.map(g => { const x = cassaTotali(g.list); return `
      <button type="button" class="cassa-soc ${CassaState.societa === g.id ? 'on' : ''}" aria-pressed="${CassaState.societa === g.id}" onclick="setCassa('societa', CassaState.societa === '${g.id}' ? '' : '${g.id}')">
        <span class="cassa-soc-nome">${escapeHtml(g.nome)}<small>${escapeHtml(g.sotto)} · ${n(g.list.length)}</small></span>
        <span class="cassa-soc-numeri">
          ${num('Da fatturare', x.daFatt, '#B45309')}${num('Fatturato', x.fatt, '#4F46E5')}
          ${num('Riscosso', x.risc, '#15803D')}${num('Da riscuotere', x.daRisc, '#DC2626')}
        </span>
      </button>`; }).join('')}</div>`;
  })();

  root.innerHTML = `
    <div class="cassa-grid cassa-quattro">
      ${card('da-fatturare', 'Da fatturare', '#f59e0b', '#B45309', t.daFatt, t.nDaFatt)}
      ${card('fatturati', 'Fatturato', '#6366f1', '#4F46E5', t.fatt, t.nFatt)}
      ${card('riscossi', 'Riscosso', '#22c55e', '#16a34a', t.risc, t.nRisc)}
      ${card('da-riscuotere', 'Da riscuotere', '#ef4444', '#ef4444', t.daRisc, t.nDaRisc)}
    </div>
    ${perSoc}

    <div class="glass-card page-card list-shell">
      <div class="table-toolbar cassa-filters">
        <div class="segmented" role="tablist" aria-label="Stato pagamento">
          ${[['tutti','Tutti'],['da-fatturare','Da fatturare'],['fatturati','Fatturati'],['da-riscuotere','Da riscuotere'],['riscossi','Riscossi']].map(([id, l]) =>
            `<button role="tab" aria-selected="${CassaState.stato===id}" class="${CassaState.stato===id?'active':''}" onclick="setCassa('stato','${id}')">${l}</button>`).join('')}
        </div>

        <div class="search-box cassa-search">
          ${Icons.search()}
          <input id="cassa-search" type="text" placeholder="Cerca ordine o cliente…" value="${escapeHtml(CassaState.search)}" oninput="setCassaSearch(this.value)">
        </div>

        <div class="toolbar-end">
          ${filtersActive ? `<button class="btn btn-ghost btn-sm" onclick="resetCassaFilters()">Azzera filtri</button>` : ''}
          <button class="btn btn-secondary btn-sm" onclick="exportCassaCSV()" ${moves.length ? '' : 'disabled'}>Esporta CSV</button>
        </div>
      </div>

      <div class="cassa-subfilters">
        ${Fatt.societa.length ? `
        <select class="filter-pill ${CassaState.societa ? 'on' : ''}" aria-label="Società che fattura" onchange="setCassa('societa', this.value)">
          <option value="">Tutte le società</option>
          ${Fatt.societa.map(x => `<option value="${x.id}" ${CassaState.societa === x.id ? 'selected' : ''}>${escapeHtml(x.nome)}</option>`).join('')}
          <option value="__none__" ${CassaState.societa === '__none__' ? 'selected' : ''}>Senza società</option>
        </select>` : ''}
        ${hasClients ? `
        <select class="filter-pill ${CassaState.clientId ? 'on' : ''}" aria-label="Cliente" onchange="setCassa('clientId', this.value)">
          <option value="">Tutti i clienti</option>
          <option value="__none__" ${CassaState.clientId === '__none__' ? 'selected' : ''}>Senza cliente</option>
          ${TCFactory.getClients().map(c => `<option value="${c.id}" ${CassaState.clientId === c.id ? 'selected' : ''}>${escapeHtml(TCFactory.clientName(c))}</option>`).join('')}
        </select>` : ''}

        <select class="filter-pill ${CassaState.periodo !== 'tutto' ? 'on' : ''}" aria-label="Periodo" onchange="setCassa('periodo', this.value)">
          ${[['tutto','Tutto il periodo'],['mese','Questo mese'],['mese-scorso','Mese scorso'],['anno','Quest\'anno'],['custom','Date personalizzate…']].map(([id, l]) =>
            `<option value="${id}" ${CassaState.periodo === id ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
        ${CassaState.periodo === 'custom' ? `
          <input type="date" class="filter-pill filter-pill-date" aria-label="Dal" value="${CassaState.from}" onchange="setCassa('from', this.value)">
          <span class="cassa-dash">→</span>
          <input type="date" class="filter-pill filter-pill-date" aria-label="Al" value="${CassaState.to}" onchange="setCassa('to', this.value)">` : ''}

        <button type="button" class="filter-pill filter-pill-toggle ${CassaState.soloEvasi ? 'on' : ''}" aria-pressed="${CassaState.soloEvasi}"
          onclick="setCassa('soloEvasi', ${!CassaState.soloEvasi})" title="Da riscuotere: mostra solo gli ordini già evasi">
          ${CassaState.soloEvasi ? '✓ ' : ''}Solo evasi
        </button>
      </div>

      ${TCFactory.getTags().length ? `
      <div style="padding:8px 16px;border-bottom:1px solid var(--border);display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
        <span style="font-size:0.72rem;color:var(--text-muted);font-weight:600;flex-shrink:0;">Tag:</span>
        ${TCFactory.getTags().map(t => {
          const active = CassaState.tag === t.name;
          return `<button class="chip chip-btn" onclick="setCassa('tag', ${active ? "''" : `'${escapeHtml(t.name)}'`})"
            style="background:${active ? t.color : `color-mix(in srgb, ${t.color} 12%, transparent)`};color:${active ? '#fff' : t.color};cursor:pointer;">
            <span class="chip-dot" style="background:${active ? '#fff' : t.color};"></span>${escapeHtml(t.name)}
          </button>`;
        }).join('')}
        ${CassaState.tag ? `<button class="btn btn-ghost btn-sm" onclick="setCassa('tag', '')" style="font-size:0.72rem;">× rimuovi filtro</button>` : ''}
      </div>` : ''}

      ${moves.length === 0 ? `<div class="empty-list">Nessun movimento${filtersActive ? ' con questi filtri' : ''}.</div>` : `
      <div class="table-scroll">
        <table class="data-table cards-sm">
          <thead><tr>
            <th>Data</th>${hasClients ? '<th>Cliente</th>' : ''}<th>Ordine</th><th class="hide-sm">Stato ordine</th><th class="hide-sm">Fattura</th>
            <th class="num">Totale</th><th>Pagamento</th>
          </tr></thead>
          <tbody>
            ${moves.map(o => {
              const c  = TCFactory.getClient(o.clientId);
              const st = orderStatus(o);
              return `<tr class="data-row" tabindex="0" onclick="openOrderDetail('${o.id}')" onkeydown="if(event.key==='Enter')openOrderDetail('${o.id}')">
                <td class="cell-date">${TCFactory.formatDate(movementDate(o), { day: '2-digit', month: '2-digit', year: '2-digit' })}</td>
                ${hasClients ? `<td class="cell-client">${c
                  ? `<a href="#/clienti/${c.id}" onclick="event.stopPropagation()" class="client-link">${escapeHtml(TCFactory.clientName(c))}</a>`
                  : `<span style="color:var(--text-muted);">—</span>`}</td>` : ''}
                <td class="cell-main"><strong>${escapeHtml(o.nome)}</strong><small class="muted-id">${TCFactory.orderCode(o)}</small></td>
                <td class="hide-sm"><span class="status-dot" style="--st:${st.color};">${st.label}</span></td>
                <td class="hide-sm">${(() => { const so = Fatt.get(o.fattSocietaId);
                  return `<span class="cassa-fatt ${Fatt.fatturato(o) ? '' : 'da-fare'}">${o.fattNumero ? 'n. ' + escapeHtml(o.fattNumero) : Fatt.fatturato(o) ? 'Fatta' : 'Da fare'}${so ? ' · ' + escapeHtml(so.nome) : ''}</span>`; })()}</td>
                <td class="num cell-amount" style="font-weight:700;">${euro(Fatt.totale(o))}</td>
                <td class="cell-pay">
                  <button type="button" class="pay-badge ${o.paymentDone ? 'paid' : 'due'}" onclick="event.stopPropagation();cassaTogglePayment('${o.id}', ${!o.paymentDone})"
                    title="${o.paymentDone ? 'Segna come da riscuotere' : 'Segna come riscosso oggi'}">
                    ${o.paymentDone ? `✓ Riscosso${o.paymentDate ? ' ' + TCFactory.formatDate(o.paymentDate, { day: '2-digit', month: '2-digit' }) : ''}` : Fatt.incassato(o) > 0 ? `Da riscuotere ${euro(Fatt.daRiscuotere(o))}` : 'Da riscuotere'}
                  </button>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
          <tfoot><tr>
            <td colspan="${hasClients ? 3 : 2}" class="cell-main">Totale (${moves.length})</td><td class="hide-sm"></td><td class="hide-sm"></td>
            <td class="num">${euro(sum(moves))}</td><td></td>
          </tr></tfoot>
        </table>
      </div>`}
    </div>`;
}

async function cassaTogglePayment(orderId, done) {
  const o = TCFactory.getOrderById(orderId);
  const msg = done
    ? `Segnare "${o?.nome}" come riscosso oggi (${euro(o ? Fatt.daRiscuotere(o) : 0)})?`
    : `Riportare "${o?.nome}" tra i da riscuotere?`;
  if (!(await uiConfirm(msg, { ok: done ? 'Segna riscosso' : 'Riporta' }))) return;
  await togglePayment(orderId, done);
  showToast(done ? 'Segnato come riscosso' : 'Riportato tra i da riscuotere');
}

function exportCassaCSV() {
  const moves = getCassaMovements();
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    ['Data', 'Cliente', 'Ordine', 'Codice', 'Stato ordine', 'Società', 'Fattura n.', 'Data fattura', 'Totale', 'Incassato', 'Da riscuotere', 'Pagamento', 'Data incasso'].map(cell).join(';'),
    ...moves.map(o => [
      movementDate(o),
      TCFactory.clientName(TCFactory.getClient(o.clientId)),
      o.nome, TCFactory.orderCode(o), orderStatus(o).label,
      Fatt.get(o.fattSocietaId)?.nome || '', o.fattNumero || (Fatt.fatturato(o) ? 'fatta' : ''), o.fattData || '',
      ...[Fatt.totale(o), Fatt.incassato(o), Fatt.daRiscuotere(o)].map(v => v.toFixed(2).replace('.', ',')),
      o.paymentDone ? 'Riscosso' : 'Da riscuotere',
      o.paymentDate || '',
    ].map(cell).join(';')),
  ];
  // BOM iniziale: Excel apre correttamente accenti e simbolo €
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cassa-${localISODate(new Date())}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
