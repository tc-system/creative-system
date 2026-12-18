/**
 * T&C Factory — Brand → Resi e reclami (pratiche post-vendita)
 *
 * Una scheda di lavorazione per ordine: reso o cambio, rimborso, pacco consegnato per GLS ma non ricevuto.
 * Nascono da sole dalle mail dei clienti (sql/pratiche-post-vendita.sql, trigger sui task del cervello);
 * si possono aprire anche a mano dal numero d'ordine.
 * Nella scheda: situazione, ordine, spedizione GLS col tracking, mail col cliente e con GLS (lette dalle
 * caselle del negozio, si scrive da qui con la Nuova mail già compilata), diario, stato.
 *  #/comunicazione/<negozio>/pratiche
 */

const PRATICA_TIPI = {
  reso:         { label: 'Reso o cambio',   colore: '#3D66C7' },
  rimborso:     { label: 'Rimborso',        colore: '#D97706' },
  non_ricevuto: { label: 'Non ricevuto',    colore: '#DC2626', lungo: 'Consegnato ma non ricevuto' },
};
const PRATICA_STATI = [
  { id: 'aperta',         label: 'Da lavorare' },
  { id: 'attesa_cliente', label: 'Aspetta il cliente' },
  { id: 'attesa_gls',     label: 'Aspetta GLS' },
  { id: 'chiusa',         label: 'Chiusa' },
];
// Consegnato ma non ricevuto → disconoscimento firma GLS (supabase/functions/disconoscimento, disconoscimento.html)
const PRATICA_FASI = [
  { id: 'verifica',       label: 'Controllo vicini' },
  { id: 'modulo_inviato', label: 'Modulo mandato' },
  { id: 'modulo_firmato', label: 'Modulo firmato' },
  { id: 'inviato_gls',    label: 'Inviato a GLS · da rispedire' },
  { id: 'rispedito',      label: 'Rispedito' },
];
const praticaFase = (f) => PRATICA_FASI.find(x => x.id === f)?.label || '';
// Modulo di disconoscimento firma: cs.pngs.it/<negozio>/modulodisconoscimentofirma/<numero ordine>-<codice> (sito/Caddyfile).
// Il codice (primi 6 caratteri del token) impedisce di aprire le pratiche altrui cambiando il numero.
// Senza ordine collegato resta il link col token intero.
const praticaLinkModulo = (p) => {
  const n = String(p.numero || '').split(/\s+/)[0].replace(/^#/, '');
  return p.ordine_id && /^[A-Za-z0-9-]+$/.test(n)
    ? `https://cs.pngs.it/${p.negozio}/modulodisconoscimentofirma/${n}-${String(p.token).slice(0, 6)}`
    : `https://cs.pngs.it/disconoscimento.html?t=${p.token}`;
};
const PRATICA_PAGAMENTO = { PAID: 'Pagato', REFUNDED: 'Rimborsato', PARTIALLY_REFUNDED: 'Rimborsato in parte', PENDING: 'Da pagare', VOIDED: 'Annullato' };
// Sede GLS a cui si scrive per le spedizioni (le mail con GLS sono passate da qui)
const PRATICA_GLS_MAIL = 'lucca@gls-italy.com';
const PRATICA_GLS_CASELLA = 'tcfactory';   // a GLS si scrive sempre da riccardo@tcfactory.it

const Pratiche = {
  aperte: {},       // negozio → numero di pratiche aperte (bollino del canale)
  negozio: null,
  lista: null,
  filtro: 'tutte',
  aperta: null,     // id della pratica mostrata
  scheda: null,     // risposta di tc_pratica
  mostraChiuse: false,
};

const praticaTipo = (t) => PRATICA_TIPI[t] || { label: t, colore: '#64748b' };
const praticaStato = (s) => PRATICA_STATI.find(x => x.id === s)?.label || s;
const praticaGiorno = (iso) => iso ? new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }) : '';

async function praticheCaricaAperte() {
  const { data, error } = await supabaseClient.rpc('tc_pratiche_aperte');
  if (!error && data) Pratiche.aperte = data;
}

async function praticheCarica(negozio) {
  if (Pratiche.negozio !== negozio) Object.assign(Pratiche, { negozio, lista: null, aperta: null, scheda: null, filtro: 'tutte', mostraChiuse: false });
  const { data, error } = await supabaseClient.rpc('tc_pratiche', { p_negozio: negozio });
  if (Pratiche.negozio !== negozio) return;
  if (error || !data?.success) { showToast(data?.error || error?.message || 'Pratiche non caricate', 'error'); Pratiche.lista = []; }
  else Pratiche.lista = data.pratiche || [];
  Pratiche.aperte[negozio] = Pratiche.lista.filter(p => p.stato !== 'chiusa').length;
  renderPraticheIn();
}

const praticheAperto = () => Nav.current === 'comunicazione' && Comun.canale === 'pratiche';
function renderPraticheIn() {
  if (!praticheAperto()) return;
  const body = document.getElementById('com-body');
  if (body) body.innerHTML = renderPratiche(comNegozio(Comun.negozio));
  renderComCanali();
}

function renderPratiche(negozio) {
  if (Pratiche.negozio !== negozio.id || !Pratiche.lista) {
    if (Pratiche.negozio !== negozio.id || !Pratiche._carica) { Pratiche._carica = true; praticheCarica(negozio.id).finally(() => { Pratiche._carica = false; }); }
    return `<div class="glass-card page-card"><div class="empty-list">Caricamento…</div></div>`;
  }
  const tutte = Pratiche.lista;
  const delTipo = (p) => Pratiche.filtro === 'tutte' || p.tipo === Pratiche.filtro;
  const aperte = tutte.filter(p => p.stato !== 'chiusa' && delTipo(p));
  const chiuse = tutte.filter(p => p.stato === 'chiusa' && delTipo(p));
  const conta = (t) => tutte.filter(p => p.stato !== 'chiusa' && (t === 'tutte' || p.tipo === t)).length;
  const filtri = [['tutte', 'Tutte', 'var(--accent)'], ...Object.entries(PRATICA_TIPI).map(([id, t]) => [id, t.label, t.colore])];

  return `
    <div class="pr-page ${Pratiche.aperta ? 'has-open' : ''}">
      <div class="pr-top">
        <div class="pr-filtri" role="radiogroup" aria-label="Tipo">
          ${filtri.map(([id, label, c]) => `<button type="button" role="radio" aria-checked="${Pratiche.filtro === id}" class="ctrl-filter ${Pratiche.filtro === id ? 'is-on' : ''}"
            style="--m:${c};" onclick="praticheFiltro('${id}')"><span>${label}</span>${conta(id) ? `<b>${conta(id)}</b>` : ''}</button>`).join('')}
        </div>
        <button type="button" class="btn btn-primary" onclick="praticaNuova()">${Icons.plus()} Nuova</button>
      </div>
      <div class="pr-split">
        <div class="pr-lista">
          ${aperte.length ? aperte.map(renderPraticaRiga).join('') : `<div class="glass-card pr-vuoto">Nessuna pratica aperta${Pratiche.filtro === 'tutte' ? '' : ` di tipo ${escapeHtml(praticaTipo(Pratiche.filtro).label.toLowerCase())}`}.</div>`}
          ${chiuse.length ? `
            <button type="button" class="pr-chiuse-btn" onclick="Pratiche.mostraChiuse = !Pratiche.mostraChiuse; renderPraticheIn()" aria-expanded="${Pratiche.mostraChiuse}">
              ${Pratiche.mostraChiuse ? 'Nascondi' : 'Mostra'} le chiuse negli ultimi 60 giorni · ${chiuse.length}</button>
            ${Pratiche.mostraChiuse ? chiuse.map(renderPraticaRiga).join('') : ''}` : ''}
        </div>
        <div class="pr-scheda" id="pr-scheda">${Pratiche.aperta ? renderPraticaScheda() : ''}</div>
      </div>
    </div>`;
}

function renderPraticaRiga(p) {
  const t = praticaTipo(p.tipo);
  const on = Pratiche.aperta === p.id;
  return `
    <button type="button" class="glass-card pr-riga ${on ? 'is-on' : ''} ${p.stato === 'chiusa' ? 'is-chiusa' : ''}" style="--t:${t.colore};" onclick="praticaApri('${p.id}')" aria-pressed="${on}">
      <span class="pr-riga-top">
        <span class="pr-tipo">${escapeHtml(t.label)}</span>
        <span class="pr-riga-stato">${escapeHtml(p.stato !== 'chiusa' && p.fase ? praticaFase(p.fase) : praticaStato(p.stato))}</span>
        ${p.nuove_mail ? `<b class="pr-nuove" title="Mail del cliente da leggere">${p.nuove_mail}</b>` : ''}
      </span>
      <strong>${escapeHtml([p.numero, p.cliente || p.email].filter(Boolean).join(' · ') || 'Cliente sconosciuto')}</strong>
      ${p.situazione ? `<span class="pr-riga-testo">${escapeHtml(p.situazione)}</span>` : ''}
      <small>${p.stato === 'chiusa' ? `Chiusa il ${praticaGiorno(p.chiusa_at)}${p.esito ? ` · ${escapeHtml(p.esito)}` : ''}` : `Aperta il ${praticaGiorno(p.created_at)}`}</small>
    </button>`;
}

function praticheFiltro(id) { Pratiche.filtro = id; renderPraticheIn(); }

async function praticaApri(id) {
  if (Pratiche.aperta === id && Pratiche.scheda) { Pratiche.aperta = null; Pratiche.scheda = null; renderPraticheIn(); return; }
  Pratiche.aperta = id;
  Pratiche.scheda = null;
  renderPraticheIn();
  await praticaRicarica();
  document.getElementById('pr-scheda')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function praticaRicarica() {
  const id = Pratiche.aperta;
  if (!id) return;
  const { data, error } = await supabaseClient.rpc('tc_pratica', { p_id: id });
  if (Pratiche.aperta !== id) return;
  if (error || !data?.success) { showToast(data?.error || error?.message || 'Pratica non caricata', 'error'); Pratiche.aperta = null; renderPraticheIn(); return; }
  Pratiche.scheda = data;
  const box = document.getElementById('pr-scheda');
  if (box && praticheAperto()) box.innerHTML = renderPraticaScheda();
}

function renderPraticaScheda() {
  const d = Pratiche.scheda;
  if (!d) return `<div class="glass-card page-card"><div class="empty-list">Caricamento…</div></div>`;
  const p = d.pratica, t = praticaTipo(p.tipo), o = d.ordine, s = d.spedizione;
  const chiusa = p.stato === 'chiusa';
  const tracking = p.tracking || s?.numero || '';

  const righe = (o?.righe || []).map(r => `<li>${r.qnt || 1} × ${escapeHtml(r.titolo || '')}${r.variante ? ` <span>${escapeHtml(r.variante)}</span>` : ''}</li>`).join('');
  const eventi = Array.isArray(s?.eventi) ? s.eventi : [];

  return `
    <article class="glass-card pr-card" style="--t:${t.colore};">
      <header class="pr-head">
        <div>
          <span class="pr-tipo">${escapeHtml(t.lungo || t.label)}</span>
          <h2>${escapeHtml([p.numero, p.cliente].filter(Boolean).join(' · ') || p.email || 'Pratica')}</h2>
          <p>${[p.email, p.telefono].filter(Boolean).map(escapeHtml).join(' · ')}</p>
        </div>
        <button type="button" class="btn-icon" onclick="praticaApri('${p.id}')" aria-label="Chiudi la scheda">${Icons.x()}</button>
      </header>

      <div class="pr-stati" role="radiogroup" aria-label="Stato">
        ${PRATICA_STATI.map(x => `<button type="button" role="radio" aria-checked="${p.stato === x.id}" class="pr-stato ${p.stato === x.id ? 'is-on' : ''}"
          onclick="praticaStatoSet('${x.id}')">${x.id === 'chiusa' && !chiusa ? 'Chiudi' : x.label}</button>`).join('')}
      </div>
      ${chiusa && p.esito ? `<p class="pr-esito"><strong>Esito:</strong> ${escapeHtml(p.esito)}</p>` : ''}

      <section class="pr-box">
        <h3>Situazione</h3>
        <textarea class="form-textarea" id="pr-situazione" rows="5" maxlength="4000" placeholder="Cosa è successo e cosa chiede il cliente"
          onchange="praticaSalva({ situazione: this.value })">${escapeHtml(p.situazione || '')}</textarea>
        ${d.tasks.length ? `<div class="pr-task">${d.tasks.map(x => `<a href="${mailLinkTask(x.id)}" class="pr-task-link ${['completato', 'non_completato'].includes(x.stato) ? 'is-fatto' : ''}">${Icons.mail(13)} ${escapeHtml(x.titolo)}</a>`).join('')}</div>` : ''}
      </section>

      ${p.tipo === 'non_ricevuto' ? renderPraticaDisconoscimento(p, s) : ''}

      <div class="pr-due">
        <section class="pr-box">
          <h3>Ordine</h3>
          ${o ? `
            <p class="pr-dato">${escapeHtml(o.numero)} del ${praticaGiorno(o.creato_at)} · ${Number(o.totale || 0).toLocaleString('it-IT', { style: 'currency', currency: o.valuta || 'EUR' })}</p>
            <p class="pr-dato"><span class="pr-pag pr-pag-${String(o.pagamento || '').toLowerCase()}">${escapeHtml(PRATICA_PAGAMENTO[o.pagamento] || o.pagamento || '')}</span>${o.annullato_at ? ' · annullato' : ''}</p>
            ${righe ? `<ul class="pr-righe">${righe}</ul>` : ''}`
          : `<p class="pr-dato pr-muto">Nessun ordine collegato: la pratica segue le mail del cliente.</p>`}
        </section>
        <section class="pr-box">
          <h3>Spedizione GLS</h3>
          <div class="pr-track">
            <input class="form-input" id="pr-tracking" value="${escapeHtml(tracking)}" placeholder="Numero di spedizione" maxlength="40"
              onchange="praticaSalva({ tracking: this.value })" aria-label="Numero di spedizione">
            ${tracking ? `<a class="btn btn-secondary btn-sm" href="${TrackingOrdini.url(tracking)}" target="_blank" rel="noopener">${Icons.truck(14)} Tracking</a>` : ''}
          </div>
          ${s ? `
            <p class="pr-dato"><strong>${escapeHtml(s.stato === 'consegnata' ? `Consegnata il ${ctrlFmtQuando(s.consegnata_at)}` : (s.problema || s.ultimo_evento || s.stato || ''))}</strong></p>
            ${s.svincolata_at ? `<p class="pr-dato">Svincolo mandato a GLS il ${ctrlFmtQuando(s.svincolata_at)}${s.svincolo_tipo ? ` (${escapeHtml(s.svincolo_tipo.replace(/_/g, ' '))})` : ''}</p>` : ''}
            ${eventi.length ? `<details class="pr-eventi"><summary>Passaggi GLS · ${eventi.length}</summary><ol>${eventi.map(e => `
              <li><time>${ctrlFmtQuando(e.at)}</time> ${escapeHtml(e.stato || '')}${e.luogo ? ` · ${escapeHtml(e.luogo)}` : ''}${e.nota ? ` · ${escapeHtml(e.nota)}` : ''}</li>`).join('')}</ol></details>` : ''}`
          : tracking ? '' : `<p class="pr-dato pr-muto">Nessuna spedizione collegata.</p>`}
        </section>
      </div>

      <section class="pr-box">
        <div class="pr-box-head"><h3>Col cliente · ${d.mail_cliente.length}</h3><small class="pr-muto">${d.mail_cliente.length > 1 ? 'la più recente in alto' : ''}</small>
          ${p.email ? `<button type="button" class="btn btn-secondary btn-sm" onclick="praticaScrivi('cliente')">${Icons.reply(14)} Scrivi al cliente</button>` : ''}</div>
        <div class="pr-mail">${d.mail_cliente.length ? [...d.mail_cliente].reverse().map(m => renderMailMessage(m, false)).join('') : '<p class="pr-dato pr-muto">Nessuna mail.</p>'}</div>
      </section>

      <section class="pr-box">
        <div class="pr-box-head"><h3>Con GLS · ${d.mail_gls.length}</h3>
          <button type="button" class="btn btn-secondary btn-sm" onclick="praticaScrivi('gls')">${Icons.truck(14)} Scrivi a GLS</button></div>
        <div class="pr-mail">${d.mail_gls.length ? [...d.mail_gls].reverse().map(m => renderMailMessage(m, false)).join('') : `<p class="pr-dato pr-muto">Nessuna mail con GLS${tracking ? ` che citi ${escapeHtml(tracking)}` : ''}.</p>`}</div>
      </section>

      <section class="pr-box">
        <h3>Diario</h3>
        <ol class="pr-diario">${d.note.map(n => `<li><time>${ctrlFmtQuando(n.created_at)}</time> <span>${n.autore ? `<strong>${escapeHtml(n.autore)}</strong> ` : ''}${escapeHtml(n.testo)}</span></li>`).join('')}</ol>
        <form class="pr-nota" onsubmit="event.preventDefault(); praticaNota()">
          <input class="form-input" id="pr-nota" maxlength="4000" placeholder="Telefonata, decisione, cosa si aspetta…" aria-label="Nuova nota" autocomplete="off">
          <button type="submit" class="btn btn-secondary">Aggiungi</button>
        </form>
      </section>
    </article>`;
}

async function praticaSalva(dati, msg) {
  const id = Pratiche.aperta;
  const { data, error } = await supabaseClient.rpc('tc_pratica_salva', { p_id: id, p_dati: dati });
  if (error || !data?.success) { showToast(data?.error || error?.message || 'Non salvato', 'error'); return false; }
  if (msg) showToast(msg);
  await Promise.all([praticaRicarica(), praticheCarica(Pratiche.negozio)]);
  return true;
}

async function praticaStatoSet(stato) {
  const p = Pratiche.scheda?.pratica;
  if (!p || p.stato === stato) return;
  if (stato === 'chiusa') {
    const esito = await uiPrompt('Come si è chiusa?', { title: 'Chiudi la pratica', placeholder: 'Es. rimborsati 19,89 € su Shopify, rispedito con LU…', ok: 'Chiudi', value: p.esito || '' });
    if (esito === null) return;
    if (!esito.trim()) { showToast('Scrivi come si è chiusa', 'error'); return; }
    return praticaSalva({ stato, esito }, 'Pratica chiusa');
  }
  return praticaSalva({ stato });
}

async function praticaNota() {
  const input = document.getElementById('pr-nota');
  const testo = input?.value.trim();
  if (!testo) return;
  const { data, error } = await supabaseClient.rpc('tc_pratica_nota', { p_id: Pratiche.aperta, p_testo: testo });
  if (error || !data?.success) { showToast(data?.error || error?.message || 'Nota non salvata', 'error'); return; }
  await praticaRicarica();
}

// Nuova mail già compilata: al cliente dalla casella del negozio, a GLS da riccardo@tcfactory.it col tracking nell'oggetto
// (le risposte di GLS che lo citano finiscono da sole in questa scheda)
function praticaScrivi(chi) {
  const p = Pratiche.scheda?.pratica;
  if (!p) return;
  const casella = chi === 'gls' ? mailCasella(PRATICA_GLS_CASELLA) : comCaselle(comNegozio(p.negozio))[0];
  if (!casella) { showToast(chi === 'gls' ? 'Casella riccardo@tcfactory.it non trovata' : 'Questo negozio non ha una casella mail collegata', 'error'); return; }
  const tracking = p.tracking || Pratiche.scheda.spedizione?.numero || '';
  const bozza = chi === 'gls'
    ? { casella_id: casella.id, a: PRATICA_GLS_MAIL, a_nome: 'GLS',
        oggetto: [tracking ? `Spedizione ${tracking}` : '', p.numero ? `ordine ${p.numero}` : '', p.cliente || ''].filter(Boolean).join(' - '),
        testo: tracking ? `Buongiorno,\nper la spedizione ${tracking} destinata a ${p.cliente || ''}\n\n` : 'Buongiorno,\n\n' }
    : { casella_id: casella.id, a: p.email, a_nome: p.cliente || '', oggetto: p.numero ? `Il tuo ordine ${p.numero}` : '', testo: '' };
  MailBox.dopoInvio = () => { if (Pratiche.aperta === p.id) praticaRicarica(); };
  openMailCompose(bozza);
}

// Disconoscimento: la mail a GLS preparata in Bozze coi file allegati; se non c'è, una nuova già compilata
async function praticaApriBozzaGls() {
  const p = Pratiche.scheda?.pratica;
  if (!p) return;
  try {
    if (!MailBox.caselle.length) await MailBox.loadCaselle();
    if (!MailFirme.caricate) await MailFirme.load();
    await MailBozze.load();
  } catch { /* si apre la mail nuova */ }
  const b = MailBozze.lista.find(x => x.pratica === p.id);
  if (!b) { showToast('Bozza per GLS non trovata: allega tu i file della pratica', 'error'); return praticaScrivi('gls'); }
  openMailBozza(b.id);
  MailBox.dopoInvioPronto = () => { if (Pratiche.aperta === p.id) praticaRicarica(); };   // dopo l'apertura: la bozza lo azzera
}

async function praticaNuova() {
  const negozio = comNegozio(Comun.negozio);
  const tipo = await uiScegli('Che pratica apri?', Object.entries(PRATICA_TIPI).map(([value, t]) => ({ value, label: t.lungo || t.label })), { title: `Nuova pratica · ${negozio.label}` });
  if (!tipo) return;
  const numero = await uiPrompt('Numero d\'ordine', { title: praticaTipo(tipo).lungo || praticaTipo(tipo).label, placeholder: '#1234', ok: 'Apri' });
  if (!numero?.trim()) return;
  const { data, error } = await supabaseClient.rpc('tc_pratica_nuova', { p_negozio: negozio.id, p_numero: numero, p_tipo: tipo, p_situazione: null });
  if (error || !data?.success) { showToast(data?.error || error?.message || 'Pratica non aperta', 'error'); return; }
  if (data.esisteva) showToast('Questo ordine ha già una pratica aperta');
  Pratiche.filtro = 'tutte';
  await praticheCarica(negozio.id);
  Pratiche.aperta = null;
  praticaApri(data.id);
}

// ── Disconoscimento firma: passaggi, chi ha firmato per GLS, modulo caricato dal cliente ──
function renderPraticaDisconoscimento(p, s) {
  const fase = p.fase || 'verifica';
  const i = PRATICA_FASI.findIndex(x => x.id === fase);
  const consegna = Array.isArray(s?.eventi) ? s.eventi.find(e => String(e.codice) === '906') : null;
  const file = p.modulo?.file || [];
  const chiusa = p.stato === 'chiusa';
  let azioni = '';
  if (!chiusa && (fase === 'verifica' || fase === 'modulo_inviato')) azioni = `
    <button type="button" class="btn btn-primary btn-sm" onclick="praticaMandaModulo()">${Icons.mail(14)} ${fase === 'verifica' ? 'Manda il modulo al cliente' : 'Rimanda il modulo'}</button>
    <button type="button" class="btn btn-secondary btn-sm" onclick="praticaCopiaLink()">Copia il link</button>`;
  else if (!chiusa && fase === 'modulo_firmato') azioni = `
    <p class="pr-dato pr-avviso">Mail a GLS col modulo e il documento pronta in Bozze: mandala tu, poi parte la conferma al cliente.</p>
    <button type="button" class="btn btn-primary btn-sm" onclick="praticaApriBozzaGls()">${Icons.mail(14)} Apri la mail a GLS</button>`;
  else if (!chiusa && fase === 'inviato_gls') azioni = `
    <p class="pr-dato pr-avviso">Modulo mandato a GLS il ${ctrlFmtQuando(p.gls_inviata_at)}: ora va rispedito l'ordine.</p>
    <button type="button" class="btn btn-primary btn-sm" onclick="praticaRispedito()">${Icons.truck(14)} Segna rispedito</button>`;
  else if (fase === 'rispedito' && p.rispedito_tracking) azioni = `
    <p class="pr-dato">Rispedito con <a href="${TrackingOrdini.url(p.rispedito_tracking)}" target="_blank" rel="noopener">${escapeHtml(p.rispedito_tracking)}</a>: si aspetta l'esito di GLS.</p>`;

  return `
    <section class="pr-box pr-disc">
      <h3>Disconoscimento firma GLS</h3>
      <ol class="pr-fasi">${PRATICA_FASI.map((x, k) => `<li class="${k < i ? 'is-fatta' : k === i ? 'is-ora' : ''}">${escapeHtml(x.label)}</li>`).join('')}</ol>
      ${consegna ? `<p class="pr-dato">Consegnata per GLS il ${ctrlFmtQuando(consegna.at)}${consegna.nota ? ` · firma <strong>${escapeHtml(consegna.nota)}</strong>` : ' · nessuna firma registrata'}</p>` : ''}
      ${file.length ? `<div class="pr-file">${file.map((f, k) => `<button type="button" class="btn btn-secondary btn-sm" onclick="praticaApriFile(${k})">${escapeHtml(f.nome)}</button>`).join('')}</div>` : ''}
      ${azioni ? `<div class="pr-disc-azioni">${azioni}</div>` : ''}
    </section>`;
}

async function praticaFaseSet(fase, tracking) {
  const { data, error } = await supabaseClient.rpc('tc_pratica_fase', { p_id: Pratiche.aperta, p_fase: fase, p_tracking: tracking || null });
  if (error || !data?.success) { showToast(data?.error || error?.message || 'Non salvato', 'error'); return false; }
  await Promise.all([praticaRicarica(), praticheCarica(Pratiche.negozio)]);
  return true;
}

// Mail al cliente già scritta col link al modulo; inviata, la pratica passa a "Modulo mandato"
function praticaMandaModulo() {
  const p = Pratiche.scheda?.pratica;
  const casella = p && comCaselle(comNegozio(p.negozio))[0];
  if (!casella) { showToast('Questo negozio non ha una casella mail collegata', 'error'); return; }
  if (!p.email) { showToast('La pratica non ha la mail del cliente', 'error'); return; }
  const tracking = p.tracking || Pratiche.scheda.spedizione?.numero || '';
  const nome = String(p.cliente || '').trim().split(/\s+/)[0];
  const testo = [
    `Ciao${nome ? ` ${nome.charAt(0).toUpperCase()}${nome.slice(1).toLowerCase()}` : ''},`,
    `ci dispiace che il pacco${tracking ? ` della spedizione ${tracking}` : ''} non si trovi. Per aprire la verifica con GLS ci serve una tua dichiarazione firmata:`,
    praticaLinkModulo(p),
    'Dalla pagina scrivi i tuoi dati e firmi direttamente dal telefono, col dito (se preferisci puoi anche stamparlo e firmarlo a penna), poi aggiungi una foto del documento d\'identità. Appena lo riceviamo lo mandiamo a GLS e prepariamo di nuovo il tuo ordine.',
    '',
    'A presto,',
  ].join('\n');
  MailBox.dopoInvio = () => { if (Pratiche.aperta === p.id) praticaFaseSet('modulo_inviato'); };
  openMailCompose({ casella_id: casella.id, a: p.email, a_nome: p.cliente || '', oggetto: p.numero ? `Il tuo ordine ${p.numero}` : 'La tua spedizione', testo });
}

async function praticaCopiaLink() {
  const p = Pratiche.scheda?.pratica;
  if (!p) return;
  try { await navigator.clipboard.writeText(praticaLinkModulo(p)); showToast('Link copiato'); }
  catch { uiAlert(praticaLinkModulo(p), { title: 'Link del modulo' }); }
}

async function praticaApriFile(k) {
  const f = Pratiche.scheda?.pratica?.modulo?.file?.[k];
  if (!f) return;
  const { data, error } = await supabaseClient.storage.from('disconoscimenti').createSignedUrl(f.percorso, 600);
  if (error || !data?.signedUrl) { showToast('File non disponibile', 'error'); return; }
  window.open(data.signedUrl, '_blank', 'noopener');
}

// Nuovo pacco partito: si segna il tracking e si apre la mail al cliente già scritta
async function praticaRispedito() {
  const p = Pratiche.scheda?.pratica;
  if (!p) return;
  const tracking = await uiPrompt('Tracking del nuovo pacco', { title: 'Ordine rispedito', placeholder: 'LU…', ok: 'Salva' });
  if (!tracking?.trim()) return;
  if (!await praticaFaseSet('rispedito', tracking)) return;
  const casella = comCaselle(comNegozio(p.negozio))[0];
  if (!casella || !p.email) return;
  const t = tracking.trim().toUpperCase();
  const nome = String(p.cliente || '').trim().split(/\s+/)[0];
  openMailCompose({
    casella_id: casella.id, a: p.email, a_nome: p.cliente || '', oggetto: p.numero ? `Il tuo ordine ${p.numero}` : 'La tua spedizione',
    testo: [`Ciao${nome ? ` ${nome.charAt(0).toUpperCase()}${nome.slice(1).toLowerCase()}` : ''},`,
      'il tuo ordine è ripartito, puoi seguire la spedizione qua:', t, TrackingOrdini.url(t), '', 'A presto,'].join('\n'),
  });
}
