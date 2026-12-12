/**
 * T&C Factory — Brand → Report: azioni dal report (richiesta utente 2026-12-12)
 *
 *  · Pulizia catalogo: dalla lista «Fermi» i prodotti scelti vanno in bozza su Shopify (edge function
 *    shopify-catalogo); «Rimetti attivi» annulla. Solo admin.
 *  · Clienti da far tornare: chi ha comprato una volta sola 30-60 giorni fa riceve un codice sconto personale
 *    e una mail dal negozio (edge function clienti-ritorno); si contano gli ordini fatti col codice. Solo admin.
 *  · Concorrenti: le inserzioni attive dei concorrenti e gli spunti di Claude, ogni lunedì (edge function concorrenti).
 * Tabelle e funzioni in sql/brand-crescita.sql.
 */

const RP_MAX_RITORNO = 300;   // come MAX_CAMPAGNA di clienti-ritorno: i più recenti
const RpAz = {
  scelti: {},          // negozio → Set di shopify_id fermi scelti
  bozze: {},           // negozio → azioni del catalogo (ultime 30)
  inCorso: {},
  ritorno: {},         // negozio → { candidati, campagne }
  form: {},            // negozio → campi della mail
  invio: {},           // negozio → testo di avanzamento
  conc: {},            // negozio → { report, lista }
  concTutte: {},
};

const RP_TESTO_RITORNO = `Ciao {nome},

grazie ancora per il tuo ordine di qualche settimana fa! Per il prossimo ti abbiamo riservato uno sconto del {sconto} su tutto il negozio.

Usa il codice {codice} entro il {scadenza}: è personale e vale per un ordine.

A presto!`;

// ── Pulizia catalogo ──

async function rpBozzeCarica(negozio) {
  if (RpAz.inCorso[`b|${negozio}`]) return;
  RpAz.inCorso[`b|${negozio}`] = true;
  const { data } = await supabaseClient.from('catalogo_azioni').select('*').eq('store_id', negozio).order('at', { ascending: false }).limit(30);
  RpAz.bozze[negozio] = data || [];
  RpAz.inCorso[`b|${negozio}`] = false;
  rpRidisegna(negozio, 'report');
}

function rpFermoScegli(negozio, id, on) {
  const s = (RpAz.scelti[negozio] ||= new Set());
  if (on) s.add(id); else s.delete(id);
  renderComunicazionePage();
}
function rpFermiTutti(negozio, ids, on) {
  const s = (RpAz.scelti[negozio] ||= new Set());
  for (const id of ids) if (on) s.add(id); else s.delete(id);
  renderComunicazionePage();
}

async function rpCatalogo(negozio, azione, lista) {
  const n = lista.length;
  if (!n || RpAz.inCorso[`c|${negozio}`]) return;
  const ok = await uiConfirm(azione === 'bozza'
    ? `${n} ${n === 1 ? 'prodotto va' : 'prodotti vanno'} in bozza su Shopify: spariscono dal negozio ma restano nel pannello con foto e varianti. Si possono rimettere attivi da qui.`
    : `${n} ${n === 1 ? 'prodotto torna attivo' : 'prodotti tornano attivi'} sul negozio.`,
  { title: azione === 'bozza' ? 'Metti in bozza' : 'Rimetti attivi', ok: azione === 'bozza' ? 'Metti in bozza' : 'Rimetti attivi' });
  if (!ok) return;
  RpAz.inCorso[`c|${negozio}`] = true;
  renderComunicazionePage();
  try {
    const { data, error } = await supabaseClient.functions.invoke('shopify-catalogo', {
      body: azione === 'bozza' ? { negozio, azione, prodotti: lista } : { negozio, azione, azioni: lista } });
    const msg = data?.error || (error && await rpErroreFunzione(error));
    if (msg) throw new Error(msg);
    if (data.errori?.length) showToast(`${data.fatti} fatti, ${data.errori.length} non riusciti: ${data.errori[0]}`, 'error');
    else showToast(azione === 'bozza' ? `${data.fatti} in bozza su Shopify` : `${data.fatti} di nuovo attivi`);
    if (azione === 'bozza') RpAz.scelti[negozio] = new Set();
  } catch (e) {
    uiAlert(e.message || String(e), { title: 'Shopify' });
  }
  RpAz.inCorso[`c|${negozio}`] = false;
  delete RpAz.bozze[negozio];
  renderComunicazionePage();
}

// Messaggio d'errore di una edge function (il corpo JSON ha { error })
async function rpErroreFunzione(error) {
  try { const j = await error.context?.json?.(); if (j?.error) return j.error; } catch { /* sotto */ }
  return error.message || String(error);
}

// Lista dei fermi con le spunte (admin) e le ultime messe in bozza
function rpFermiHtml(negozio, P) {
  const admin = TCAuth.isAdmin();
  if (admin && !RpAz.bozze[negozio]) rpBozzeCarica(negozio);
  const inBozza = new Set((RpAz.bozze[negozio] || []).filter(a => !a.annullata_at && a.a === 'DRAFT').map(a => a.shopify_id));
  const fermi = P.fermi.filter(p => !inBozza.has(p.id));
  const vedi = Report.tuttiFermi ? fermi : fermi.slice(0, 12);
  const scelti = RpAz.scelti[negozio] || new Set();
  const lavora = RpAz.inCorso[`c|${negozio}`];
  const lista = !vedi.length ? '<div class="empty-list">Tutti i prodotti attivi hanno venduto almeno un pezzo.</div>' : `<ol class="rp-prodotti ${admin ? 'is-scelta' : ''}">${vedi.map(p => `
    <li>
      ${admin && p.id ? `<input type="checkbox" class="rp-scelta" aria-label="Scegli ${escapeHtml(p.titolo)}" ${scelti.has(p.id) ? 'checked' : ''} onchange="rpFermoScegli('${negozio}', '${escapeHtml(p.id)}', this.checked)">` : ''}
      ${p.immagine ? `<img src="${escapeHtml(p.immagine + (p.immagine.includes('?') ? '&' : '?') + 'width=96')}" alt="" loading="lazy">` : '<span class="rp-noimg" aria-hidden="true"></span>'}
      <span class="rp-prod-nome" title="${escapeHtml(p.titolo)}">${escapeHtml(p.titolo)}</span>
      <span class="rp-prod-v">${p.venduti_prima ? `${anNum(p.venduti_prima)} pz prima` : 'nessuna vendita'}</span>
      <span class="rp-prod-sotto">${p.creato ? `online dal ${rpGiornoBreve(p.creato)}${p.prezzo ? ` · ${anEuro(p.prezzo, 2)}` : ''}` : ''}</span>
    </li>`).join('')}</ol>`;
  const ultime = (RpAz.bozze[negozio] || []).filter(a => !a.annullata_at && a.a === 'DRAFT');
  return `
    ${admin && fermi.length ? `<div class="rp-barra">
      <button type="button" class="an-link" onclick="rpFermiTutti('${negozio}', ${escapeHtml(JSON.stringify(vedi.map(p => p.id).filter(Boolean)))}, ${vedi.every(p => scelti.has(p.id)) ? 'false' : 'true'})">${vedi.every(p => scelti.has(p.id)) ? 'Togli le spunte' : 'Scegli quelli mostrati'}</button>
      <button type="button" class="btn btn-primary" ${scelti.size && !lavora ? '' : 'disabled'} onclick="rpCatalogo('${negozio}', 'bozza', [...(RpAz.scelti['${negozio}'] || [])])">${lavora ? 'Aggiorno Shopify…' : `Metti in bozza su Shopify${scelti.size ? ` (${scelti.size})` : ''}`}</button>
    </div>` : ''}
    ${lista}
    ${fermi.length > 12 ? `<p class="an-nota"><button type="button" class="an-link" onclick="Report.tuttiFermi = !Report.tuttiFermi; renderComunicazionePage()">${Report.tuttiFermi ? 'Mostra meno' : `Mostra tutti i ${fermi.length}`}</button></p>` : ''}
    ${admin && ultime.length ? `<div class="rp-bozze">
      <p><b>${ultime.length} in bozza</b> dal report: ${ultime.slice(0, 6).map(a => escapeHtml(a.titolo)).join(', ')}${ultime.length > 6 ? '…' : ''}</p>
      <button type="button" class="an-link" ${lavora ? 'disabled' : ''} onclick="rpCatalogo('${negozio}', 'ripristina', ${escapeHtml(JSON.stringify(ultime.map(a => a.id)))})">Rimetti attivi</button>
    </div>` : ''}`;
}

// ── Clienti da far tornare ──

async function rpRitornoCarica(negozio) {
  if (RpAz.inCorso[`r|${negozio}`]) return;
  RpAz.inCorso[`r|${negozio}`] = true;
  const [c, l] = await Promise.all([
    supabaseClient.rpc('tc_clienti_ritorno_candidati', { p_store: negozio, p_da: 30, p_a: 60 }),
    supabaseClient.rpc('tc_clienti_ritorno_lista', { p_store: negozio }),
  ]);
  RpAz.ritorno[negozio] = { candidati: c.data?.success ? c.data.clienti : [], campagne: l.data?.success ? l.data.campagne : [],
    errore: c.error?.message || c.data?.error || null };
  RpAz.inCorso[`r|${negozio}`] = false;
  rpRidisegna(negozio, 'report');
}

function rpRitornoCampo(negozio, k, v) { (RpAz.form[negozio] ||= {})[k] = v; }

async function rpRitornoInvia(negozio, nomeNegozio) {
  const R = RpAz.ritorno[negozio], f = rpRitornoForm(negozio, nomeNegozio);
  if (!R?.candidati?.length || RpAz.invio[negozio]) return;
  const lista = R.candidati.slice(0, RP_MAX_RITORNO), n = lista.length;
  const ok = await uiConfirm(`Per ognuno dei ${n} clienti si crea su Shopify un codice personale del ${f.sconto}% valido ${f.giorni} giorni e parte la mail da ${nomeNegozio}. Chi non ha accettato le mail promozionali viene saltato.`,
    { title: 'Clienti da far tornare', ok: `Invia a ${n} clienti` });
  if (!ok) return;
  RpAz.invio[negozio] = 'Preparo i codici…';
  renderComunicazionePage();
  let inviati = 0, saltati = 0, errori = 0;
  try {
    const { data, error } = await supabaseClient.functions.invoke('clienti-ritorno', { body: {
      negozio, azione: 'crea', sconto: +f.sconto, giorni: +f.giorni, oggetto: f.oggetto, testo: f.testo, email: lista.map(c => c.email) } });
    const msg = data?.error || (error && await rpErroreFunzione(error));
    if (msg) throw new Error(msg);
    for (let giro = 0; giro < 40; giro++) {
      const { data: g, error: e2 } = await supabaseClient.functions.invoke('clienti-ritorno', { body: { negozio, azione: 'invia', campagna: data.campagna } });
      const m2 = g?.error || (e2 && await rpErroreFunzione(e2));
      if (m2) throw new Error(m2);
      inviati += g.inviati; saltati += g.saltati; errori += g.errori.length;
      RpAz.invio[negozio] = `Inviate ${inviati}${saltati ? ` · ${saltati} senza consenso` : ''}${g.restanti ? ` · ne mancano ${g.restanti}` : ''}…`;
      renderComunicazionePage();
      if (!g.restanti) break;
    }
    showToast(`Mail inviate: ${inviati}${saltati ? ` · ${saltati} saltati (senza consenso alle mail promozionali)` : ''}${errori ? ` · ${errori} non riuscite` : ''}`, errori ? 'error' : 'success');
  } catch (e) {
    uiAlert(e.message || String(e), { title: 'Clienti da far tornare' });
  }
  RpAz.invio[negozio] = null;
  delete RpAz.ritorno[negozio];
  renderComunicazionePage();
}

function rpRitornoForm(negozio, nomeNegozio) {
  return (RpAz.form[negozio] ||= { sconto: 15, giorni: 14, oggetto: `${nomeNegozio}: un regalo per il tuo prossimo ordine`, testo: RP_TESTO_RITORNO });
}

function rpRitornoSezione(negozio) {
  if (!TCAuth.isAdmin()) return '';
  const id = negozio.id;
  if (!RpAz.ritorno[id]) { rpRitornoCarica(id); return ''; }
  const R = RpAz.ritorno[id], f = rpRitornoForm(id, negozio.label);
  const n = R.candidati.length, invio = RpAz.invio[id];
  const campagne = R.campagne.length ? `<div class="rp-campagne">${R.campagne.map(c => `
    <div class="rp-campagna">
      <b>${new Date(c.creata_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })} · ${c.sconto}% per ${c.giorni} giorni</b>
      <span>${anNum(c.inviati)} mail${c.in_coda ? ` · ${anNum(c.in_coda)} in coda` : ''}${c.errori ? ` · ${anNum(c.errori)} saltati` : ''}</span>
      <span class="rp-tornati"><b>${anNum(c.tornati)}</b> tornati${c.inviati ? ` (${anPct(c.tornati, c.inviati, 0)})` : ''} · ${anEuro(c.incasso)}</span>
    </div>`).join('')}</div>` : '';
  return `
    <section class="glass-card an-card an-span-2 rp-ritorno">
      <header class="an-card-head"><div><h3>Clienti da far tornare</h3>
        <p>${n ? `<b>${anNum(n)} clienti</b> hanno comprato una volta sola tra 30 e 60 giorni fa` : 'Nessun cliente da ricontattare adesso: hanno tutti già ricomprato o ricevuto la mail negli ultimi 90 giorni'} · ogni cliente riceve un codice sconto personale, valido per un ordine</p></div></header>
      ${n ? `<div class="rp-form">
        <label>Sconto %<input class="form-input" type="number" min="5" max="50" step="1" value="${escapeHtml(String(f.sconto))}" oninput="rpRitornoCampo('${id}', 'sconto', this.value)"></label>
        <label>Valido per giorni<input class="form-input" type="number" min="3" max="60" step="1" value="${escapeHtml(String(f.giorni))}" oninput="rpRitornoCampo('${id}', 'giorni', this.value)"></label>
        <label class="is-largo">Oggetto<input class="form-input" type="text" value="${escapeHtml(f.oggetto)}" oninput="rpRitornoCampo('${id}', 'oggetto', this.value)"></label>
        <label class="is-largo">Testo della mail <small>{nome}, {codice}, {sconto} e {scadenza} si riempiono da soli; la firma è quella del negozio</small>
          <textarea class="form-input" rows="9" oninput="rpRitornoCampo('${id}', 'testo', this.value)">${escapeHtml(f.testo)}</textarea></label>
      </div>
      <div class="rp-barra">
        <span class="an-nota">Parte solo a chi su Shopify ha accettato le mail promozionali: gli altri vengono saltati.${n > RP_MAX_RITORNO ? ` Al massimo ${RP_MAX_RITORNO} per volta: gli altri restano per il giro dopo.` : ''}</span>
        <button type="button" class="btn btn-primary" ${invio ? 'disabled' : ''} onclick="rpRitornoInvia('${id}', ${escapeHtml(JSON.stringify(negozio.label))})">${invio ? escapeHtml(invio) : n > RP_MAX_RITORNO ? `Crea i codici e invia ai ${RP_MAX_RITORNO} più recenti` : `Crea i codici e invia a ${anNum(n)} clienti`}</button>
      </div>` : ''}
      ${campagne}
    </section>`;
}

// ── Concorrenti ──

async function rpConcCarica(negozio) {
  if (RpAz.inCorso[`k|${negozio}`]) return;
  RpAz.inCorso[`k|${negozio}`] = true;
  const [r, l] = await Promise.all([
    supabaseClient.from('brand_concorrenti_report').select('*').eq('store_id', negozio).order('settimana', { ascending: false }).limit(1).maybeSingle(),
    supabaseClient.from('brand_concorrenti').select('*').eq('store_id', negozio).order('creato_at'),
  ]);
  RpAz.conc[negozio] = { report: r.data || null, lista: l.data || [] };
  RpAz.inCorso[`k|${negozio}`] = false;
  rpRidisegna(negozio, 'report');
}

async function rpConcAggiorna(negozio) {
  if (RpAz.inCorso[`ka|${negozio}`]) return;
  RpAz.inCorso[`ka|${negozio}`] = true;
  renderComunicazionePage();
  try {
    const { data, error } = await supabaseClient.functions.invoke('concorrenti', { body: { negozio } });
    const msg = data?.error || (error && await rpErroreFunzione(error));
    if (msg) throw new Error(msg);
    const e = data.esiti?.[0];
    showToast(e?.errore ? e.errore : `${e?.inserzioni || 0} inserzioni lette`, e?.errore ? 'error' : 'success');
  } catch (e) {
    uiAlert(e.message || String(e), { title: 'Concorrenti' });
  }
  RpAz.inCorso[`ka|${negozio}`] = false;
  delete RpAz.conc[negozio];
  renderComunicazionePage();
}

async function rpConcAggiungi(negozio) {
  const nome = await uiPrompt('Come si chiama il concorrente?', { title: 'Aggiungi concorrente', placeholder: 'Es. Socks Italia', ok: 'Avanti' });
  if (!nome?.trim()) return;
  const pagina = await uiPrompt('ID della sua Pagina Facebook (lo trovi nella Libreria inserzioni, nell\'indirizzo della pagina dopo view_all_page_id=). Se non lo sai lascia vuoto: si cerca per nome.',
    { title: nome.trim(), placeholder: 'Es. 102938475610293', ok: 'Salva' });
  if (pagina === null) return;
  const { data, error } = await supabaseClient.rpc('tc_concorrente_salva', { p_store: negozio, p_id: null, p_campi: { nome: nome.trim(), pagina_id: pagina, ricerca: pagina.trim() ? null : nome.trim() } });
  if (error || !data?.success) return showToast(error?.message || data?.error, 'error');
  delete RpAz.conc[negozio];
  renderComunicazionePage();
}

async function rpConcTogli(negozio, id) {
  const { data, error } = await supabaseClient.rpc('tc_concorrente_salva', { p_store: negozio, p_id: id, p_campi: { togli: true } });
  if (error || !data?.success) return showToast(error?.message || data?.error, 'error');
  delete RpAz.conc[negozio];
  renderComunicazionePage();
}

function rpConcSezione(negozio) {
  const id = negozio.id;
  if (!RpAz.conc[id]) { rpConcCarica(id); return ''; }
  const { report: k, lista } = RpAz.conc[id];
  const admin = TCAuth.isAdmin();
  const lavora = RpAz.inCorso[`ka|${id}`];
  const fonti = (k?.dati || []).filter(d => d.inserzioni?.length);
  const tutte = RpAz.concTutte[id];
  const elenco = fonti.map(d => `
    <div class="rp-conc-fonte">
      <h4>${escapeHtml(d.fonte)} <span class="an-nota">${d.inserzioni.length} inserzioni attive</span></h4>
      <ul class="rp-conc-ads">${(tutte ? d.inserzioni : d.inserzioni.slice(0, 4)).map(a => `
        <li>
          <b>${escapeHtml(a.pagina || '')}</b>${a.dal ? ` <span class="an-nota">dal ${rpGiornoBreve(String(a.dal).slice(0, 10))}</span>` : ''}${a.copertura ? ` <span class="an-nota">· ${anNum(a.copertura)} persone</span>` : ''}
          ${a.titolo ? `<span class="rp-conc-tit">${escapeHtml(a.titolo)}</span>` : ''}
          ${a.testo ? `<p>${escapeHtml(a.testo.length > 220 ? a.testo.slice(0, 220) + '…' : a.testo)}</p>` : ''}
          ${a.link ? `<a class="an-link" href="${escapeHtml(a.link)}" target="_blank" rel="noopener">Vedi l'inserzione</a>` : ''}
        </li>`).join('')}</ul>
    </div>`).join('');
  const quanti = fonti.reduce((t, d) => t + d.inserzioni.length, 0);
  return `
    <h3 class="rp-sezione">Concorrenti</h3>
    <section class="glass-card an-card an-span-2 rp-conc">
      <header class="an-card-head"><div><h3>Cosa fanno questa settimana</h3>
        <p>${k ? `Inserzioni attive in Italia lette il ${new Date(k.creato_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'long' })} dalla Libreria inserzioni di Meta · ogni lunedì` : 'Ogni lunedì le inserzioni attive dei concorrenti dalla Libreria inserzioni di Meta'}</p></div>
        ${admin ? `<button type="button" class="btn btn-secondary" ${lavora ? 'disabled' : ''} onclick="rpConcAggiorna('${id}')">${lavora ? 'Leggo le inserzioni…' : 'Aggiorna ora'}</button>` : ''}</header>
      ${k?.errore && !quanti ? `<div class="an-avvisi">${escapeHtml(k.errore)}</div>` : ''}
      ${k?.sintesi ? `<p class="rp-conc-sintesi">${escapeHtml(k.sintesi)}</p>` : ''}
      ${k?.spunti?.length ? `<div class="rp-consigli">${k.spunti.map(s => `
        <article class="rp-consiglio is-media"><div class="rp-consiglio-tag"><span class="rp-tipo">Spunto</span><span class="rp-prio">${escapeHtml(s.concorrente || '')}</span></div>
          <h4>${escapeHtml(s.titolo)}</h4><p>${escapeHtml(s.testo)}</p></article>`).join('')}</div>` : ''}
      ${elenco}
      ${fonti.some(d => d.inserzioni.length > 4) ? `<p class="an-nota"><button type="button" class="an-link" onclick="RpAz.concTutte['${id}'] = !RpAz.concTutte['${id}']; renderComunicazionePage()">${tutte ? 'Mostra meno' : `Mostra tutte le ${quanti} inserzioni`}</button></p>` : ''}
      ${!k ? `<div class="empty-list">Ancora nessuna lettura${admin ? ': premi «Aggiorna ora»' : ''}.</div>` : ''}
      ${admin ? `<div class="rp-conc-lista">
        <span>${lista.length ? 'Concorrenti seguiti:' : 'Nessun concorrente in lista: si cerca per parole del settore.'}</span>
        ${lista.map(c => `<span class="chip">${escapeHtml(c.nome)}${c.pagina_id ? '' : ' (per nome)'} <button type="button" class="rp-chip-x" aria-label="Togli ${escapeHtml(c.nome)}" onclick="rpConcTogli('${id}', '${c.id}')">×</button></span>`).join('')}
        <button type="button" class="an-link" onclick="rpConcAggiungi('${id}')">Aggiungi concorrente</button>
      </div>` : ''}
    </section>`;
}
