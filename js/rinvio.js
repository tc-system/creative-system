/**
 * T&C Factory — Rinvio per errore nostro (o cambio): tasto «Exchange» accanto al DDT nella mail (Riccardo 2026-12-21).
 *
 * Apre l'anteprima dell'ordine con segnato l'articolo da rinviare e in alto «EXCHANGE - INVIO ERRATO»
 * (o difetto, articolo mancante, cambio taglia…). Motivo e articolo si ricavano dai titoli dei task e dalle mail
 * del cliente; nell'anteprima si correggono prima di stampare. Non salva niente e non tocca l'ordine su Shopify.
 */
const RINVIO_MOTIVI = ['INVIO ERRATO', 'DIFETTO', 'ARTICOLO MANCANTE', 'CAMBIO TAGLIA', 'PERSONALIZZAZIONE ERRATA', 'CAMBIO ARTICOLO'];

// L'ordine conta: «taglia L invece di M» è un invio errato, «cambio taglia da L a M» no
const RINVIO_REGOLE = [
  ['PERSONALIZZAZIONE ERRATA', /\b(senza|manca\w*|sbagliat\w*|errat\w*)\s+(?:\S+\s+){0,3}?(personalizzazion\w*|scritt[ae]|nome|logo)\b|\b(personalizzazion\w*|scritt[ae]|nome|logo)\s+(?:\S+\s+){0,2}?(sbagliat\w*|errat\w*|mancante)/i],
  ['DIFETTO', /\bdifett\w*|\bmacchiat\w*|\bbucat\w*|\bscucit\w*|\bstrappat\w*|\brovinat\w*|\bdanneggiat\w*|\bscolorit\w*|\breclamo qualit/i],
  ['CAMBIO TAGLIA', /\bcambi\w*\s+(?:\S+\s+){0,4}?tagli[ae]\b|\btagli[ae]\s+(?:\S+\s+){0,3}?(piccol\w*|grand\w*|strett\w*|largh\w*)|\brisultat\w+ (piccol|grand)\w*/i],
  ['INVIO ERRATO', /\b(ricevut\w*|arrivat\w*|inviat\w*|spedit\w*|mandat\w*|trovat\w*)\b[^.!?\n]{0,90}\b(invece|al posto|anzich[eé])\b|\b(invece|al posto)\b[^.!?\n]{0,60}\b(ricevut\w*|arrivat\w*|inviat\w*|spedit\w*|mandat\w*)\b|\b(articol\w*|prodott\w*|calzin\w*|pai[ao]|pezz\w*|uno|modell\w*)\s+(?:\S+\s+){0,2}?(sbagliat\w*|errat\w*)|\b(sbagliat\w*|errat\w*)\s+(articol\w*|prodott\w*|calzin\w*|modell\w*)/i],
  ['ARTICOLO MANCANTE', /\bmanca(?:no|va|vano)?\s+(?:\S+\s+){0,2}?(pai[ao]|calzin\w*|pezz\w*|articol\w*|prodott\w*|t-?shirt|magli\w*|patch|\d)\b|\b(calzin\w*|pai[ao]|pezz\w*|articol\w*|prodott\w*|t-?shirt\s\S*|magliett\w*|patch)\s+(?:\S+\s+){0,3}?mancant\w*/i],
  ['CAMBIO TAGLIA', /\btagli[ae]\s+(sbagliat|errat)\w*/i],
  ['CAMBIO ARTICOLO', /\bcambi(?:o|are)\s+(?:\S+\s+){0,2}?(calzin\w*|articol\w*|prodott\w*|t-?shirt|magli\w*|modell\w*|colore)/i],
];
// Frasi sul trasporto («pacco inviato all'indirizzo X invece di Y»): non parlano della merce
const RINVIO_TRASPORTO = /\b(gls|corriere|giacenza|indirizzo|consegna|sede|domicilio|tracking)\b/i;

function rinvioMotivo(testi) {
  for (const t of testi) {
    const merce = String(t || '').split(/(?<=[.!?])\s+|\n+/).filter(x => !RINVIO_TRASPORTO.test(x)).join('\n');
    for (const [m, re] of RINVIO_REGOLE) if (re.test(merce)) return m;
  }
  return '';
}

// Testi da cui si capisce il problema: prima i titoli dei task (già riassunti), poi le mail del cliente dalla più recente
function rinvioTesti(f, c) {
  const titoli = (c?.tasks || []).filter(t => !t.svincolo && !/svincol|giacenza/i.test(t.titolo || '')).map(t => t.titolo).reverse();
  const mail = [...(c?.messaggi || [])].reverse().filter(m => m.direzione === 'in' && !m.automatica).map(m => m.testo);
  return [...titoli, f?.motivo, ...mail].filter(Boolean);
}

// Solo dove c'è un problema con la merce: reclami e cambi, non le domande sulla spedizione
function rinvioServe(f, c) {
  const contesto = (f?.tag || []).includes('reclamo') || ['Reclamo', 'Problema ordine', 'Reso o cambio', 'Cambio taglia', 'Rimborso'].includes(f?.contesto);
  return contesto ? rinvioMotivo(rinvioTesti(f, c)) : '';
}

// ── Articolo da rinviare: quello nominato nei testi, poi la taglia o il colore ──
const rinvioPulito = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const RINVIO_GENERICHE = new Set(['calzini', 'calzino', 'shirt', 'tshirt', 'uomo', 'donna', 'unisex', 'maglia', 'maglietta', 'fun', 'patch', 'felpa', 'con', 'per', 'del', 'della', 'che', 'non']);
const RINVIO_GENERI = [['calz', /\bcalz|\bpai[ao]\b/], ['shirt', /\bshirt|\bmagli/], ['felpa', /\bfelp/], ['patch', /\bpatch/], ['gilet', /\bgilet/], ['giacca', /\bgiacc/], ['polsin', /\bpolsin/]];

// Cambio taglia «da M a L», «2XL→XL»: la vecchia e la nuova
function rinvioTaglie(testi) {
  const T = '(\\d?X{0,3}[SML]|\\d{2}\\s?-\\s?\\d{2})';
  for (const t of testi) {
    const m = String(t || '').match(new RegExp(`\\b${T}\\s*(?:→|->|>)\\s*${T}\\b`)) || String(t || '').match(new RegExp(`\\b[Dd]a(?:l|lla)?\\s+(?:taglia\\s+)?${T}\\s+a(?:l|lla)?\\s+(?:taglia\\s+)?${T}\\b`));
    if (m) return { da: m[1], a: m[2] };
  }
  return null;
}

function rinvioRighe(righe, testi) {
  if (righe.length < 2) return righe.map((_, i) => i);
  const taglie = rinvioTaglie(testi);
  for (const testo of testi) {
    const t = ` ${rinvioPulito(testo)} `;
    const nomi = righe.map(r => {
      const nome = rinvioPulito(String(r.title).split(' - ').slice(1).join(' ') || r.title);
      if (nome && t.includes(` ${nome} `)) return 2;
      const parole = rinvioPulito(r.title).split(' ').filter(p => p.length > 2 && !RINVIO_GENERICHE.has(p));
      const trovate = parole.filter(p => t.includes(` ${p} `)).length;
      return parole.length > 1 && trovate / parole.length >= 0.6 ? 1 : 0;
    });
    let scelte = righe.map((_, i) => i).filter(i => nomi[i] && nomi[i] === Math.max(...nomi));
    if (!scelte.length) {
      const genere = RINVIO_GENERI.find(([, re]) => re.test(t));
      if (genere) scelte = righe.map((_, i) => i).filter(i => rinvioPulito(righe[i].title).includes(genere[0]));
    }
    if (!scelte.length) continue;
    // Stesso articolo in più varianti: vince quella con più pezzi (taglia, colore) scritti nel testo
    const punti = (i) => String(righe[i].variantTitle || '').split(' / ').filter(v => v && (taglie ? v === taglie.da
      : v.length < 4 ? new RegExp(`(^|[^\\p{L}\\d'’])${v}(?![\\p{L}\\d'’])`, 'u').test(testo) : t.includes(` ${rinvioPulito(v)} `))).length;
    const max = Math.max(...scelte.map(punti));
    return scelte.filter(i => punti(i) === max);
  }
  return [];
}

// Dal tasto nella mail: le informazioni si prendono dalla conversazione aperta
function apriRinvio(ordineId) {
  const testi = rinvioTesti(MailBox.aperto, MailBox.conversazione);
  apriDdt(ordineId, { motivo: rinvioMotivo(testi), testi });
}
