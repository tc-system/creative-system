/**
 * T&C Factory — Brand → Non pagati: riscontro dei pagamenti degli ordini Shopify di tutti i negozi
 *
 *  Ultimo bottone a destra nella fila dei brand (admin, o permesso «Ordini non pagati» dell'account: sql/permesso-pagamenti.sql): #/comunicazione/non-pagati
 *  Ordini non annullati ancora da pagare, anche già spediti. La spunta segna l'ordine pagato su Shopify
 *  (funzione ordini-dati, azione 'segna-pagato') e poi nel gestionale: da lì non si torna indietro, quindi chiede conferma.
 */

const NonPagati = { lista: null, errore: null, invio: new Set() };
const NON_PAGATI_ID = 'non-pagati';
const nonPagatiAperto = () => Nav.current === 'comunicazione' && Comun.canale === NON_PAGATI_ID;

async function nonPagatiCarica() {
  if (!TCAuth.canViewPagamenti()) return;
  const { data, error } = await supabaseClient.rpc('tc_ordini_non_pagati');
  NonPagati.errore = error?.message || (data?.success ? null : data?.error || 'Errore');
  if (!NonPagati.errore) NonPagati.lista = data.ordini || [];
}

function renderNonPagatiBottone() {
  if (!TCAuth.canViewPagamenti()) return '';
  const n = NonPagati.lista?.length || 0, on = Comun.canale === NON_PAGATI_ID;
  return `
    <button type="button" class="glass-card com-negozio-btn com-nonpagati-btn ${on ? 'is-on' : ''}" role="tab" aria-selected="${on}"
      title="Ordini non pagati" aria-label="Non pagati${n ? `, ${n} ordini` : ''}" onclick="Nav.go('comunicazione', '${NON_PAGATI_ID}')">
      <span aria-hidden="true">€</span>
      ${n ? `<span class="com-badge" aria-hidden="true">${n > 99 ? '99+' : n}</span>` : ''}
    </button>`;
}

const NON_PAGATI_METODI = { 'Bank Deposit': 'Bonifico', shopify_payments_bank_deposit: 'Bonifico', manual: 'Manuale', paypal: 'PayPal', shopify_payments: 'Carta', 'Cash on Delivery (COD)': 'Contrassegno' };

function nonPagatiRiga(o) {
  ctrlOrdiniVisti.set(o.id, o);
  const eta = ctrlGiorniDa(o.creato_at);
  const evasione = o.stato_evasione === 'FULFILLED' ? ['Spedito', '#16a34a']
    : o.stato_evasione === 'UNFULFILLED' ? ['Da spedire', '#d97706'] : [SHOP_EVASIONE[o.stato_evasione] || o.stato_evasione || '—', '#d97706'];
  const invio = NonPagati.invio.has(o.id);
  const anno = ctrlGiornoDi(o.creato_at).slice(0, 4) !== ctrlOggi().slice(0, 4);
  const data = anno ? new Date(o.creato_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Rome' }) : ctrlQuandoBreve(o.creato_at);
  const cliente = escapeHtml(o.cliente || 'Cliente senza nome');
  return `
    <article class="ctrl-trow ctrl-ord np-riga ${invio ? 'is-invio' : ''}">
      <div class="ctrl-cell np-check"><input type="checkbox" ${invio ? 'checked disabled' : ''} onchange="nonPagatiSegna('${o.id}', this)" aria-label="Segna pagato l'ordine ${escapeHtml(o.numero)}" title="Segna pagato"></div>
      <div class="ctrl-cell"><strong class="ctrl-num">${escapeHtml(o.numero)}</strong></div>
      <div class="ctrl-cell"><strong class="ctrl-ell" style="color:color-mix(in srgb, ${coloreNegozio(o.store_id) || '#64748b'} 70%, var(--text-primary))">${escapeHtml(comNegozio(o.store_id)?.label || o.store_id)}</strong></div>
      <div class="ctrl-cell"><span title="Da ${escapeHtml(ctrlTestoGiorni(eta))}">${data}</span></div>
      <div class="ctrl-cell">${TCAuth.isAdmin() && (o.email || o.telefono) ? `<button type="button" class="ctrl-click ctrl-ell is-strong" onclick="apriStoricoCliente('${o.id}')" title="Storico ordini del cliente">${cliente}</button>` : `<strong class="ctrl-ell">${cliente}</strong>`}</div>
      <div class="ctrl-cell">${o.email ? `<button type="button" class="ctrl-click ctrl-ell" onclick="ordineScriviMail('${o.id}')" title="Scrivi a ${escapeHtml(o.email)}">${escapeHtml(o.email)}</button>` : '<small>—</small>'}</div>
      <div class="ctrl-cell"><span class="ctrl-ell" title="${escapeHtml(o.pagamento || '')}">${escapeHtml(NON_PAGATI_METODI[o.pagamento] || o.pagamento || '—')}</span></div>
      <div class="ctrl-cell"><span class="td-tag" style="--c:${evasione[1]};">${escapeHtml(evasione[0])}</span></div>
      <div class="ctrl-cell is-num"><strong>${ctrlSoldi(o.totale, o.valuta)}</strong>${o.stato_pagamento === 'PENDING' ? '' : `<span class="td-tag" style="--c:#dc2626;">${escapeHtml(SHOP_PAGAMENTO[o.stato_pagamento] || o.stato_pagamento)}</span>`}</div>
    </article>`;
}

function renderNonPagati() {
  const l = NonPagati.lista;
  const vuoto = (t) => `<section class="glass-card page-card ctrl-group"><div class="empty-list">${t}</div></section>`;
  if (NonPagati.errore) return vuoto(`Ordini non caricati: ${escapeHtml(NonPagati.errore)}`);
  if (!l) return vuoto('Caricamento…');
  if (!l.length) return vuoto('Nessun ordine da pagare.');
  return `
    <section class="glass-card page-card ctrl-group ctrl-ord-card">
      <div class="page-card-head"><h2>Ordini non pagati</h2><span class="table-count">${l.length}</span>
        <strong class="np-totale">${ctrlSoldi(l.reduce((t, o) => t + (Number(o.totale) || 0), 0))}</strong></div>
      <div class="ctrl-table">
        <div class="ctrl-thead ctrl-ord np-riga" aria-hidden="true"><span>Pagato</span><span>Ordine</span><span>Negozio</span><span>Data</span><span>Cliente</span><span>Mail</span><span>Metodo</span><span>Spedizione</span><span class="is-num">Totale</span></div>
        ${l.map(nonPagatiRiga).join('')}
      </div>
    </section>`;
}

function nonPagatiAggiorna() {
  if (Nav.current !== 'comunicazione') return;
  if (!Comun.trascina) renderComNegozi();
  if (nonPagatiAperto()) renderComBody();
}

async function nonPagatiSegna(id, casella) {
  const o = NonPagati.lista?.find(x => x.id === id);
  if (!o || NonPagati.invio.has(id)) return;
  const ok = await uiConfirm(`${o.numero} di ${o.cliente || 'cliente senza nome'}, ${ctrlSoldi(o.totale, o.valuta)}: lo segno pagato anche su Shopify? Poi non si può annullare da qui.`, { ok: 'Segna pagato' });
  if (!ok) { casella.checked = false; return; }
  NonPagati.invio.add(id);
  nonPagatiAggiorna();
  try {
    const { data, error } = await supabaseClient.functions.invoke('ordini-dati', { body: { azione: 'segna-pagato', ordine_id: id } });
    if (error) {
      const dett = await error.context?.json?.().catch(() => null);
      throw new Error(dett?.error || error.message || 'Non riuscito');
    }
    if (!data?.success) throw new Error(data?.error || 'Non riuscito');
    NonPagati.lista = NonPagati.lista.filter(x => x.id !== id);
    // Stesso ordine nella scheda Shopify del brand
    const inArrivo = ShopLinks.arrivo?.find(x => x.id === id);
    if (inArrivo) inArrivo.stato_pagamento = data.stato;
    showToast(`${o.numero} segnato pagato su Shopify`);
  } catch (e) { showToast(`${o.numero} non segnato: ${e.message}`, 'error'); }
  NonPagati.invio.delete(id);
  nonPagatiAggiorna();
}
