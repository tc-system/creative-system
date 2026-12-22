/**
 * T&C Factory — Questionario anonimo (2026-12-22)
 * Si apre SOLO dai Messaggi: l'admin lo manda a tutti (Centro di controllo → Questionario → Invia a tutti)
 * e ognuno lo compila dal tasto nel messaggio. Serve a capire cosa conviene sviluppare. Sul database non resta chi l'ha mandato
 * né quando (solo il mese); i risultati li vede l'admin nel Centro di controllo → Questionario,
 * domanda per domanda e in ordine sparso, così le risposte di una persona non stanno in fila.
 */

// Domande corte e precise: si risponde in una riga (massimo 120 caratteri), senza esempi per non suggerire le risposte
const QUESTIONARIO = [
  { id: 'tempo',        tipo: 'testo', domanda: 'Quale lavoro ti porta via più tempo ogni giorno?' },
  { id: 'uguale',       tipo: 'testo', domanda: 'Quale lavoro fai ogni giorno sempre uguale?' },
  { id: 'mano',         tipo: 'testo', domanda: 'Quale dato copi a mano da un programma all\'altro?' },
  { id: 'fuori',        tipo: 'testo', domanda: 'Cosa segni fuori dal gestionale (carta, Excel, WhatsApp)?' },
  { id: 'errori',       tipo: 'testo', domanda: 'Quale errore ti capita più spesso?' },
  { id: 'ricontrolli',  tipo: 'testo', domanda: 'Cosa ricontrolli due volte perché non ti fidi?' },
  { id: 'peggio',       tipo: 'testo', domanda: 'Quale passaggio del gestionale è il più scomodo?' },
  { id: 'non_trovi',    tipo: 'testo', domanda: 'Cosa cerchi nel gestionale e non trovi?' },
  { id: 'chiedere',     tipo: 'testo', domanda: 'Quale informazione chiedi più spesso a un collega?' },
  { id: 'attesa',       tipo: 'testo', domanda: 'Per cosa resti fermo ad aspettare qualcun altro?' },
  { id: 'interruzioni', tipo: 'testo', domanda: 'Cosa ti interrompe più spesso mentre lavori?' },
  { id: 'avviso',       tipo: 'testo', domanda: 'Quale avviso ti servirebbe e oggi non arriva?' },
  { id: 'basta',        tipo: 'testo', domanda: 'Quale lavoro non vorresti fare mai più?' },
  { id: 'sezione',      tipo: 'scelta', domanda: 'Quale sezione del gestionale ti rallenta di più?',
    scelte: ['Ordini', 'Stampe del giorno', 'Brand (mail, spedizioni)', 'Scorte', 'Prodotti', 'Clienti', 'Planner', 'Cassa', 'Nessuna'] },
  { id: 'telefono',     tipo: 'scelta', domanda: 'Usi il gestionale dal telefono?', scelte: ['Spesso', 'A volte', 'Mai'] },
  { id: 'aiuto',        tipo: 'scala', domanda: 'Da 1 a 5, quanto ti semplifica il lavoro il gestionale?', min: 'Per niente', max: 'Moltissimo' },
  { id: 'bene',         tipo: 'testo', domanda: 'Cosa funziona bene e non va toccato?' },
  { id: 'una_cosa',     tipo: 'testo', domanda: 'Quale funzione nuova vorresti nel gestionale?' },
  { id: 'altro',        tipo: 'testo', domanda: 'Altro da segnalare?' },
];

const Questionario = {
  KEY: 'tcf_questionario_inviato',   // solo in questo browser, per dire «l'hai già compilato»
  risposte: {},
  inviato() { try { return !!localStorage.getItem(this.KEY); } catch { return false; } },
};

function openQuestionario() {
  document.querySelector('.profile-menu')?.remove();
  Questionario.risposte = {};
  const modal = document.getElementById('questionario-modal');
  const campo = (q, i) => {
    const n = `<span class="qz-num">${i + 1}</span>`;
    if (q.tipo === 'testo') return `
      <div class="qz-domanda"><label class="form-label" for="qz-${q.id}">${n}${escapeHtml(q.domanda)}</label>
        <input id="qz-${q.id}" type="text" class="form-input" maxlength="120" autocomplete="off"></div>`;
    if (q.tipo === 'scala') return `
      <div class="qz-domanda" role="group" aria-labelledby="qz-l-${q.id}"><span class="form-label" id="qz-l-${q.id}">${n}${escapeHtml(q.domanda)}</span>
        <div class="qz-scala">
          <span>${escapeHtml(q.min)}</span>
          <div class="segmented" role="radiogroup">${[1, 2, 3, 4, 5].map(v => `<button type="button" role="radio" aria-checked="false"
            data-q="${q.id}" data-v="${v}" onclick="qzScegli(this)">${v}</button>`).join('')}</div>
          <span>${escapeHtml(q.max)}</span>
        </div></div>`;
    return `
      <div class="qz-domanda" role="group" aria-labelledby="qz-l-${q.id}"><span class="form-label" id="qz-l-${q.id}">${n}${escapeHtml(q.domanda)}</span>
        <div class="qz-scelte" role="radiogroup">${q.scelte.map(s => `<button type="button" role="radio" aria-checked="false" class="qz-scelta"
          data-q="${q.id}" data-v="${escapeHtml(s)}" onclick="qzScegli(this)">${escapeHtml(s)}</button>`).join('')}</div></div>`;
  };
  modal.innerHTML = `
    <div class="modal qz-modal" role="dialog" aria-modal="true" aria-labelledby="qz-title">
      <div class="modal-header">
        <h2 id="qz-title">Questionario anonimo</h2>
        <button class="btn-icon" onclick="closeModal('questionario-modal')" aria-label="Chiudi">${Icons.x()}</button>
      </div>
      <form class="modal-body" onsubmit="event.preventDefault();inviaQuestionario()">
        <div class="qz-intro">
          <p>Serve a decidere cosa sviluppare per primo nel gestionale. <strong>È anonimo</strong>: non si salva chi lo manda né il giorno.</p>
          <p><strong>Rispondi in poche parole</strong>, una riga per domanda. Salta quelle su cui non hai niente da dire.</p>
          ${Questionario.inviato() ? `<p class="qz-gia">L'hai già compilato da questo computer: se ti viene in mente altro puoi mandarne un altro.</p>` : ''}
        </div>
        ${QUESTIONARIO.map(campo).join('')}
        <div class="qz-azioni">
          <button type="button" class="btn btn-secondary" onclick="closeModal('questionario-modal')">Annulla</button>
          <button type="submit" class="btn btn-primary" id="qz-invia">Invia in anonimo</button>
        </div>
      </form>
    </div>`;
  modal.classList.add('active');
  modal.onclick = (e) => { if (e.target === modal) closeModal('questionario-modal'); };
  setTimeout(() => document.getElementById(`qz-${QUESTIONARIO[0].id}`)?.focus(), 50);
}

// Scala e scelta: un clic sceglie, un secondo clic sulla stessa toglie la risposta
function qzScegli(btn) {
  const { q, v } = btn.dataset;
  const gia = Questionario.risposte[q] === v;
  if (gia) delete Questionario.risposte[q]; else Questionario.risposte[q] = v;
  btn.parentElement.querySelectorAll('button').forEach(b => {
    const on = !gia && b === btn;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on);
  });
}

async function inviaQuestionario() {
  const risposte = {};
  for (const q of QUESTIONARIO) {
    if (q.tipo === 'testo') {
      const t = document.getElementById(`qz-${q.id}`)?.value.trim();
      if (t) risposte[q.id] = t;
    } else if (Questionario.risposte[q.id] != null) {
      risposte[q.id] = q.tipo === 'scala' ? Number(Questionario.risposte[q.id]) : Questionario.risposte[q.id];
    }
  }
  if (!Object.keys(risposte).length) { uiAlert('Rispondi almeno a una domanda.'); return; }
  const btn = document.getElementById('qz-invia');
  btn.disabled = true; btn.textContent = 'Invio…';
  const { data, error } = await supabaseClient.rpc('tc_questionario_invia', { p_risposte: risposte });
  if (error || !data?.success) {
    btn.disabled = false; btn.textContent = 'Invia in anonimo';
    uiAlert(data?.error || 'Invio non riuscito, riprova tra poco.');
    return;
  }
  try { localStorage.setItem(Questionario.KEY, '1'); } catch {}
  closeModal('questionario-modal');
  showToast('Grazie! Questionario inviato in anonimo');
}

// ─────────────────────────────────────────────
// RISULTATI (Centro di controllo → Questionario, solo admin)
// ─────────────────────────────────────────────

const CtrlQuest = { righe: null, error: null };

async function loadQuestionarioRisultati() {
  const { data, error } = await supabaseClient.from('questionario_risposte').select('mese, risposte').limit(1000);
  CtrlQuest.error = error || null;
  // Ordine sparso: le risposte non escono nell'ordine in cui sono arrivate
  CtrlQuest.righe = (data || []).map(r => [Math.random(), r]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  refreshControlPage();
}

// Account che non sono persone: non ricevono il questionario
const QZ_ESCLUSI = ['claude', 'tcfactory'];
const QZ_TESTO = 'Ti chiedo qualche minuto per un questionario ANONIMO: serve a decidere cosa migliorare nel gestionale. '
  + 'Si risponde in poche parole, una riga per domanda. Aprilo dal tasto qui sotto.';

// Invii già fatti, dai messaggi mandati da questo account
function qzInvii() {
  const inv = Messages.sent().filter(m => m.riferimento?.tipo === 'questionario');
  const ultimo = inv[0];
  return { ultimo, persone: ultimo ? inv.filter(m => m.created_at.slice(0, 16) === ultimo.created_at.slice(0, 16)).length : 0 };
}

async function qzInviaATutti() {
  const me = TCAuth.getNickname();
  const utenti = (await TCAuth.listUsers().catch(() => [])).map(u => u.nickname).filter(n => n !== me && !QZ_ESCLUSI.includes(n));
  if (!utenti.length) { uiAlert('Non ho trovato gli account a cui mandarlo.'); return; }
  const gia = !!qzInvii().ultimo;
  if (!(await uiConfirm(`Arriva nei Messaggi a ${utenti.length} persone: ${utenti.join(', ')}.`,
    { title: gia ? 'Reinviare il questionario?' : 'Inviare il questionario?', ok: gia ? 'Reinvia' : 'Invia' }))) return;
  try {
    await Messages.send(utenti, QZ_TESTO, { tipo: 'questionario', id: null, label: 'Questionario anonimo' });
    showToast(`Questionario mandato a ${utenti.length} persone`);
    refreshControlPage();
  } catch (e) { uiAlert(e.message); }
}

function renderQuestionarioRisultati() {
  const inv = qzInvii();
  const inviato = inv.ultimo
    ? `l'ultimo invio è del ${new Date(inv.ultimo.created_at).toLocaleString('it-IT', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })} a ${inv.persone} ${inv.persone === 1 ? 'persona' : 'persone'}`
    : 'non l\'hai ancora mandato';
  const testa = (n) => `
    <section class="glass-card page-card qz-testa">
      <div>
        <h2>${n == null ? 'Questionario anonimo' : n === 1 ? '1 questionario ricevuto' : `${n} questionari ricevuti`}</h2>
        <p>Si apre solo dal messaggio che arriva a tutti: ${inviato}. Non si salva chi risponde né il giorno: le risposte qui sono mescolate, una domanda alla volta.</p>
      </div>
      <button type="button" class="btn btn-primary" onclick="qzInviaATutti()">${Icons.messageCircle(15)} ${inv.ultimo ? 'Reinvia a tutti' : 'Invia a tutti'}</button>
    </section>`;
  if (CtrlQuest.error) return `${testa(null)}<div class="glass-card page-card"><div class="empty-list">${escapeHtml(CtrlQuest.error.message)}</div></div>`;
  if (!CtrlQuest.righe) return `${testa(null)}<div class="glass-card page-card"><div class="empty-list">Caricamento…</div></div>`;
  const righe = CtrlQuest.righe;
  if (!righe.length) return `${testa(0)}<div class="glass-card page-card"><div class="empty-list">Ancora nessuna risposta.</div></div>`;

  const blocco = (q, i) => {
    const valori = righe.map(r => r.risposte?.[q.id]).filter(v => v != null && v !== '');
    const titolo = `<div class="page-card-head"><h2><span class="qz-num">${i + 1}</span>${escapeHtml(q.domanda)}</h2>
      <span class="ctrl-group-hint">${valori.length} ${valori.length === 1 ? 'risposta' : 'risposte'}</span></div>`;
    if (!valori.length) return `<section class="glass-card page-card qz-ris">${titolo}<div class="page-card-body qz-vuoto">Nessuna risposta.</div></section>`;
    if (q.tipo === 'testo') return `<section class="glass-card page-card qz-ris">${titolo}
      <ul class="page-card-body qz-testi">${valori.map(v => `<li>${escapeHtml(v)}</li>`).join('')}</ul></section>`;
    const voci = q.tipo === 'scala' ? ['1', '2', '3', '4', '5'] : q.scelte;
    const conta = Object.fromEntries(voci.map(v => [v, 0]));
    valori.forEach(v => { conta[String(v)] = (conta[String(v)] || 0) + 1; });
    const max = Math.max(...Object.values(conta), 1);
    const media = q.tipo === 'scala' ? (valori.reduce((s, v) => s + Number(v), 0) / valori.length).toFixed(1).replace('.', ',') : null;
    const ordine = q.tipo === 'scala' ? Object.keys(conta) : Object.keys(conta).sort((a, b) => conta[b] - conta[a]);
    return `<section class="glass-card page-card qz-ris">${titolo}<div class="page-card-body">
      ${media ? `<p class="qz-media">Media <strong>${media}</strong> su 5 <span>(1 = ${escapeHtml(q.min)}, 5 = ${escapeHtml(q.max)})</span></p>` : ''}
      <div class="qz-barre">${ordine.map(v => `
        <div class="qz-barra"><span>${escapeHtml(v)}</span>
          <div class="qz-barra-fondo"><i style="width:${conta[v] / max * 100}%"></i></div><strong>${conta[v]}</strong></div>`).join('')}
      </div></div></section>`;
  };
  return `${testa(righe.length)}${QUESTIONARIO.map(blocco).join('')}`;
}
