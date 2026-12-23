// ─────────────────────────────────────────────
// CENTRO DI CONTROLLO → MAIL: tutte le mail che partono da sole, quando partono e il loro testo
// (richiesta di Riccardo 2026-12-12). Testi in mail_testi (sql/mail-testi.sql): le funzioni li leggono a ogni giro.
// Modelli: {variabile}; riga tolta se la variabile è vuota (tranne nome, cliente, ordine, dettagli, consegna);
// {se:condizione} a inizio riga = riga solo se vale. Stesse regole di _shared/testi-mail.ts e tc_mail_componi.
// Istruzioni: le regole che guidano le risposte scritte da Claude (prompt del cervello).
// ─────────────────────────────────────────────

const MailAuto = { righe: null, modi: {}, error: null, aperta: null, bozza: null, salvando: false, errore: '', campo: 'testo' };

const MAIL_AUTO_GRUPPI = [
  ['clienti', 'Partono da sole verso i clienti'],
  ['risposte', 'Partono quando il cliente scrive o risponde'],
  ['istruzioni', 'Risposte scritte da Claude: le istruzioni'],
  ['gls', 'Partono da sole verso GLS'],
];
const MAIL_AUTO_IN_LINEA = new Set(['nome', 'cliente', 'ordine', 'dettagli', 'consegna']);

function componiMailAuto(modello, v) {
  const righe = [];
  for (const riga of String(modello || '').replace(/\r\n/g, '\n').split('\n')) {
    let r = riga;
    const se = r.match(/^\{se:(\w+)\}\s?/);
    if (se) {
      if (!v[se[1]]) continue;
      r = r.slice(se[0].length);
    }
    let salta = false;
    r = r.replace(/ ?\{(\w+)\}/g, (tutto, k) => {
      const x = v[k];
      if (x === null || x === undefined || x === '' || x === false) {
        if (!MAIL_AUTO_IN_LINEA.has(k)) salta = true;
        return '';
      }
      return (tutto.startsWith(' ') ? ' ' : '') + String(x);
    });
    if (!salta) righe.push(r.replace(/[ \t]+$/, ''));
  }
  return righe.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function loadMailAutomatiche() {
  const [testi, modi] = await Promise.all([
    supabaseClient.from('mail_testi').select('*').order('ordine'),
    supabaseClient.from('automazioni_impostazioni').select('nome, modo'),
  ]);
  MailAuto.error = testi.error ? Ctrl._fail(testi.error) : null;
  MailAuto.righe = testi.data || [];
  MailAuto.modi = Object.fromEntries((modi.data || []).map(r => [r.nome, r.modo]));
  if (!MailAuto.aperta && MailAuto.righe.length) apriMailAuto(MailAuto.righe[0].id, false);
  if (Nav.current === 'controllo' && Ctrl.view === 'mail') refreshControlPage();
}

// Testo di una mail automatica col suo modello (per la richiesta dati col clic, js/controllo.js)
async function mailAutoModello(id) {
  if (!MailAuto.righe) await loadMailAutomatiche();
  return (MailAuto.righe || []).find(r => r.id === id) || null;
}

function mailAutoStato(r) {
  if (r.tipo === 'istruzioni') return ['Claude', '#7c3aed'];
  if (!r.modo) return ['Sempre attiva', '#22c55e'];
  const m = MailAuto.modi[r.modo] || 'prova';
  return m === 'automatica' ? ['Automatica', '#22c55e'] : m === 'spenta' ? ['Spenta', '#94a3b8'] : ['In prova: non parte', '#6366f1'];
}

function apriMailAuto(id, render = true) {
  const r = (MailAuto.righe || []).find(x => x.id === id);
  if (!r) return;
  MailAuto.aperta = id;
  MailAuto.bozza = { oggetto: r.oggetto || '', testo: r.testo || '' };
  MailAuto.errore = '';
  if (render) refreshControlPage();
}

function renderMailAutomatiche() {
  if (MailAuto.error) return `<div class="glass-card page-card"><div class="empty-list">${escapeHtml(MailAuto.error.message)}</div></div>`;
  if (!MailAuto.righe) return `<div class="glass-card page-card"><div class="empty-list">Caricamento…</div></div>`;
  if (!MailAuto.righe.length) return `<div class="glass-card page-card"><div class="empty-list">Esegui sql/mail-testi.sql su Supabase.</div></div>`;
  const elenco = MAIL_AUTO_GRUPPI.map(([g, titolo]) => {
    const voci = MailAuto.righe.filter(r => r.gruppo === g);
    if (!voci.length) return '';
    return `<section class="mauto-gruppo">
      <h3>${titolo}</h3>
      ${voci.map(r => {
        const [stato, colore] = mailAutoStato(r);
        const cambiato = r.testo !== r.testo_originale || r.oggetto !== r.oggetto_originale;
        return `<button type="button" class="mauto-voce ${MailAuto.aperta === r.id ? 'is-on' : ''}" onclick="apriMailAuto('${r.id}')" ${MailAuto.aperta === r.id ? 'aria-current="true"' : ''}>
          <strong>${escapeHtml(r.nome)}</strong>
          <span class="ctrl-status" style="--st:${colore};">${stato}</span>${cambiato ? '<span class="mauto-cambiato">testo cambiato</span>' : ''}
        </button>`;
      }).join('')}
    </section>`;
  }).join('');
  return `<div class="mauto">
    <nav class="glass-card mauto-elenco" aria-label="Mail automatiche">${elenco}</nav>
    <div class="glass-card mauto-scheda">${renderMailAutoScheda()}</div>
  </div>`;
}

function renderMailAutoScheda() {
  const r = MailAuto.righe.find(x => x.id === MailAuto.aperta);
  if (!r) return '<div class="empty-list">Scegli una mail.</div>';
  const b = MailAuto.bozza;
  const istr = r.tipo === 'istruzioni';
  const [stato, colore] = mailAutoStato(r);
  const cambiato = b.testo !== r.testo || b.oggetto !== (r.oggetto || '');
  const originale = b.testo === r.testo_originale && b.oggetto === (r.oggetto_originale || '');
  // Pulsanti per inserire i dati dove c'è il cursore: nome leggibile, il codice tra graffe lo scrive la pagina
  const dati = (r.variabili || []).filter(v => !v.nome.startsWith('se:'));
  const casi = (r.variabili || []).filter(v => v.nome.startsWith('se:'));
  const chip = (v) => `<button type="button" class="mauto-chip ${v.nome.startsWith('se:') ? 'is-se' : ''}" title="${escapeHtml(`{${v.nome}} · ${v.descrizione}`)}"
    onmousedown="event.preventDefault()" onclick="inserisciMailAuto('${escapeHtml(v.nome)}')">${escapeHtml(mailAutoEtichetta(v))}</button>`;
  return `
    <header class="mauto-testa">
      <h2>${escapeHtml(r.nome)}</h2>
      <span class="ctrl-status" style="--st:${colore};">${stato}</span>
    </header>
    <dl class="mauto-info">
      <div><dt>Quando parte</dt><dd>${escapeHtml(r.quando)}</dd></div>
      <div><dt>A chi</dt><dd>${escapeHtml(r.a_chi)}</dd></div>
      ${r.modo ? `<div><dt>Accesa o spenta</dt><dd>Da Centro di controllo → <button type="button" class="mauto-link" onclick="setControlView('automazioni')">Automazioni</button></dd></div>` : ''}
    </dl>
    ${istr ? '<p class="mauto-aiuto">Claude scrive ogni risposta da sé seguendo queste istruzioni: cambiale con parole semplici, come le spiegheresti a una persona.</p>' : ''}
    ${!istr && r.oggetto_originale ? `<label class="mauto-campo"><span>Oggetto</span>
      <input class="form-input" id="mauto-oggetto" value="${escapeHtml(b.oggetto)}" onfocus="MailAuto.campo = 'oggetto'" oninput="MailAuto.bozza.oggetto = this.value; mailAutoAggiornaPulsanti()" ${TCAuth.isAdmin() ? '' : 'readonly'}></label>` : ''}
    <label class="mauto-campo"><span>${istr ? 'Istruzioni' : 'Testo'}</span>
      <textarea class="form-input mauto-testo" id="mauto-testo" onfocus="MailAuto.campo = 'testo'" rows="${Math.min(30, Math.max(8, b.testo.split('\n').reduce((n, r) => n + Math.max(1, Math.ceil(r.length / 105)), 0) + 1))}" oninput="MailAuto.bozza.testo = this.value; mailAutoAggiornaPulsanti()" ${TCAuth.isAdmin() ? '' : 'readonly'}>${escapeHtml(b.testo)}</textarea></label>
    ${TCAuth.isAdmin() && dati.length ? `<div class="mauto-chips" role="group" aria-label="Dati da inserire">
      <span>Inserisci</span>${dati.map(chip).join('')}</div>` : ''}
    ${TCAuth.isAdmin() && casi.length ? `<div class="mauto-chips" role="group" aria-label="Righe solo in certi casi">
      <span>Riga solo se</span>${casi.map(chip).join('')}</div>` : ''}
    ${dati.length || casi.length ? `<p class="mauto-aiuto">Clicca un dato per metterlo dove c'è il cursore (passa sopra col mouse per vedere cosa contiene). Se un dato manca, la sua riga non compare nella mail${casi.length ? '; «Riga solo se» si mette all\'inizio della riga che deve comparire solo in quel caso' : ''}.</p>` : ''}
    ${MailAuto.errore ? `<p class="mauto-errore" role="alert">${escapeHtml(MailAuto.errore)}</p>` : ''}
    ${TCAuth.isAdmin() ? `<div class="mauto-azioni">
      <button type="button" class="btn btn-primary" id="mauto-salva" onclick="salvaMailAuto()" ${cambiato && !MailAuto.salvando ? '' : 'disabled'}>${MailAuto.salvando ? 'Salvataggio…' : 'Salva'}</button>
      <button type="button" class="btn btn-secondary" id="mauto-ripristina" onclick="ripristinaMailAuto()" style="${originale ? 'display:none' : ''}">Ripristina il testo originale</button>
      ${r.aggiornato_at ? `<small class="ctrl-cell-sub">Cambiato ${ctrlFmtQuando(r.aggiornato_at)}${r.aggiornato_da ? ` da ${escapeHtml(r.aggiornato_da)}` : ''}</small>` : ''}
    </div>` : ''}`;
}

// Mentre si scrive non si ridisegna la pagina (si perderebbe il cursore): solo i pulsanti
function mailAutoAggiornaPulsanti() {
  const r = MailAuto.righe.find(x => x.id === MailAuto.aperta);
  if (!r) return;
  const b = MailAuto.bozza;
  const salva = document.getElementById('mauto-salva');
  const rip = document.getElementById('mauto-ripristina');
  if (salva) salva.disabled = MailAuto.salvando || (b.testo === r.testo && b.oggetto === (r.oggetto || ''));
  if (rip) rip.style.display = b.testo === r.testo_originale && b.oggetto === (r.oggetto_originale || '') ? 'none' : '';
}

function ripristinaMailAuto() {
  const r = MailAuto.righe.find(x => x.id === MailAuto.aperta);
  if (!r) return;
  MailAuto.bozza = { oggetto: r.oggetto_originale || '', testo: r.testo_originale || '' };
  MailAuto.errore = '';
  refreshControlPage();
}

async function salvaMailAuto() {
  const r = MailAuto.righe.find(x => x.id === MailAuto.aperta);
  if (!r) return;
  const b = { oggetto: MailAuto.bozza.oggetto.trim(), testo: MailAuto.bozza.testo.replace(/\s+$/, '') };
  // Controlli: testo non vuoto e solo variabili che quella mail conosce (una sbagliata toglierebbe la riga)
  MailAuto.errore = '';
  if (!b.testo.trim()) MailAuto.errore = 'Il testo non può essere vuoto.';
  if (!MailAuto.errore && r.tipo === 'modello') {
    const note = new Set((r.variabili || []).map(v => v.nome.replace(/^se:/, '')));
    const usate = [...`${b.oggetto}\n${b.testo}`.matchAll(/\{(?:se:)?(\w+)\}/g)].map(m => m[1]);
    const ignote = [...new Set(usate.filter(k => !note.has(k)))];
    if (ignote.length) MailAuto.errore = `Queste parole tra graffe non le conosce: ${ignote.map(k => `{${k}}`).join(', ')}. Usa quelle dell'elenco «Cosa si può usare nel testo».`;
  }
  if (MailAuto.errore) { refreshControlPage(); return; }
  MailAuto.salvando = true;
  mailAutoAggiornaPulsanti();
  const { error } = await supabaseClient.from('mail_testi')
    .update({ oggetto: b.oggetto, testo: b.testo, aggiornato_at: new Date().toISOString(), aggiornato_da: TCAuth.getNickname() || null })
    .eq('id', r.id);
  MailAuto.salvando = false;
  if (error) { MailAuto.errore = `Non salvato: ${error.message}`; refreshControlPage(); return; }
  Object.assign(r, b, { aggiornato_at: new Date().toISOString() });
  MailAuto.bozza = { ...b };
  showToast('Testo salvato: vale dalla prossima mail');
  refreshControlPage();
}

// Nome breve dei dati nei pulsanti; il codice vero resta nel tooltip
const MAIL_AUTO_ETICHETTE = {
  nome: 'Nome', cliente: 'Nome e cognome', ordine: 'Numero ordine', negozio: 'Negozio', tracking: 'Tracking', link: 'Link tracking',
  motivo: 'Cosa manca', indirizzo: 'Indirizzo', cosa_chiediamo: 'Cosa chiediamo', indirizzo_etichetta: 'Indirizzo sull\'etichetta',
  indirizzo_corretto: 'Indirizzo corretto', punto: 'GLS Point', ultimo_aggiornamento: 'Ultimo aggiornamento', data_consegna: 'Giorno consegna',
  problema: 'Cosa non va', storico: 'Storico tracking', codice_cliente: 'Codice cliente GLS', sede_destinazione: 'Sede di destinazione', spedita_il: 'Giorno spedizione',
  firma: 'Chi ha firmato', saluto: 'Saluto', telefono: 'Telefono', dettagli: 'Dettagli spedizione', consegna: 'Consegna e firma',
  'se:indirizzo_diverso': 'etichetta diversa', 'se:senza_telefono': 'manca il telefono', 'se:da_prenotare': 'cliente assente',
  'se:chiuso': 'trovato chiuso', 'se:altro_motivo': 'altro motivo', 'se:punto_ritiro': 'al punto di ritiro', 'se:firmato_da_altri': 'firmato da altri',
  'se:tu': 'cliente dà del tu', 'se:lei': 'cliente dà del lei',
};
const mailAutoEtichetta = (v) => MAIL_AUTO_ETICHETTE[v.nome] || v.nome.replace(/^se:/, '').replace(/_/g, ' ');

// Inserisce {dato} dove c'è il cursore; {se:…} va all'inizio della riga del cursore (solo nel testo)
function inserisciMailAuto(nome) {
  const se = nome.startsWith('se:');
  const campo = !se && MailAuto.campo === 'oggetto' ? 'oggetto' : 'testo';
  const el = document.getElementById(`mauto-${campo}`);
  if (!el) return;
  const codice = `{${nome}}`;
  const val = el.value;
  let da = el.selectionStart ?? val.length, a = el.selectionEnd ?? val.length;
  if (se) {
    da = a = val.lastIndexOf('\n', da - 1) + 1;
    const giaSe = val.slice(da).match(/^\{se:\w+\}\s?/);   // al posto di un'altra condizione già messa
    if (giaSe) a = da + giaSe[0].length;
  }
  el.value = val.slice(0, da) + codice + val.slice(a);
  const cursore = da + codice.length;
  el.focus();
  el.setSelectionRange(cursore, cursore);
  MailAuto.bozza[campo] = el.value;
  MailAuto.campo = campo;
  mailAutoAggiornaPulsanti();
}
