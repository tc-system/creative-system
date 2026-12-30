// T&C Factory — Regole mirate del cervello (2026-12-30)
//
// Le istruzioni del cervello sono lunghe e si pagano a ogni mail. Qui si dividono in due:
//   • base: sempre uguale per tutte le mail, resta nella cache di Claude per un'ora
//   • regole per questa mail: solo quelle che servono, scelte dai dati degli ordini o dalle parole della mail
// Una regola si riconosce dal suo inizio, come in ISTRUZIONI. Se non si trova (testo cambiato dal Centro di
// controllo) resta nella base: nel dubbio una regola si manda sempre.

// ordini: il JSON degli ordini dato a Claude (perClaude); testo: oggetto, mail, testo citato e mail precedenti
export type Fatti = { ordini: string; testo: string; nuovo: string };
type Regola = { inizio: string; quando: (f: Fatti) => boolean };

const dato = (re: RegExp) => (f: Fatti) => re.test(f.ordini);
const DA_SPEDIRE = /"oltre_i_tempi":/;      // aggiungiTempi lo mette solo sugli ordini ancora da spedire
const SPEDITO = /"evasione": "(?:PARTIALLY_)?FULFILLED"/;
const FERMO = /"problema": "(?:Giacenza in deposito GLS|Indirizzo errato)"/;

// Parole in italiano, inglese, spagnolo, francese e tedesco: larghe apposta, una regola in più costa poco
const SCONTO = /(?<!ri)scont|coupon|promo|voucher|discount|welcome|newsletter|rabatt|gutschein|descuento|rebaja|r[ée]duction|remise|codice|\bcode\b|c[óo]digo/i;
const PREVENTIVO = /preventiv|presupuesto|\bquot|devis|angebot|personali[zs]|custom|grafic|gr[áa]fic|design|\blogh?[io]\b|squadr|\bteam\b|equipo|[ée]quipe|mannschaft|aziend|azienda|company|empresa|entreprise|firma\b|evento|\bevent|gadget|quantit|cantidad|\bpaia\b|\bpairs?\b|\bpares\b|\bpaires?\b|\bpaar\b|\bpezzi\b|stock|ingrosso|wholesale|rivend|fornitur|\bprezz|\bprices?\b|\bprecio|\bprix\b|\bpreis|\biva\b/i;
const TAGLIE = /\btagli[ae]\b|\bmisur|\btallas?\b|\bsizes?\b|\bsizing\b|\btailles?\b|\bpointure|gr(?:ö|oe)(?:ß|ss)e|\bscarp|\bshoes?\b|\bzapat|\bchauss|\bschuh|\b(?:xs|s|m|l|xl|xxl)\b|\bnumero (?:di )?(?:3|4)\d\b|\b(?:3[2-9]|4[0-8])\b/i;
const EXPRESS = /expr[eé]s|veloc|rapid|r[áa]pid|priorit|urgent|\bfast\b|schnell|24\s*[\/\-h]\s*48|24 ?h|un giorno/i;
const ORDINARE = /ordin(?:o\b|are|assi|iamo|ando|erei|er[òo])|acquist(?:o\b|are|assi|ando|erei)|compr(?:o\b|are|assi|ando|erei)|if i (?:order|buy)|to (?:order|buy)|place an order|pedir|comprar|commander|acheter|bestellen|kaufen/i;

export const REGOLE: Record<string, Regola> = {
  // ordini ancora da spedire
  'risposta-in-preparazione': { inizio: '- Per un ordine pagato, non spedito ed entro i tempi', quando: dato(DA_SPEDIRE) },
  'risposta-partenza-precisa': { inizio: '- Partenza precisa:', quando: dato(DA_SPEDIRE) },
  'risposta-anticipo': { inizio: '- Anticipo della spedizione:', quando: dato(DA_SPEDIRE) },
  'risposta-ritardo': { inizio: '- Ordine in ritardo (pagato, non spedito', quando: dato(/"in_ritardo": true/) },
  'dati-mancanti': { inizio: '- Se un ordine da spedire ha "dati_mancanti"', quando: dato(/"dati_mancanti":/) },
  'risposta-scadenza-natale': { inizio: '- Scadenza di Natale:', quando: f => /"(?:natale_entro_scadenza|dopo_scadenza_natale)"/.test(f.ordini + f.nuovo) },
  // come è stato trovato l'ordine
  'trovato-nome': { inizio: '- Gli ordini con "trovato_con": "nome" ', quando: dato(/"trovato_con": "nome"/) },
  'trovato-telefono': { inizio: '- Gli ordini con "trovato_con": "telefono" ', quando: dato(/"trovato_con": "telefono"/) },
  'trovato-numero-nome': { inizio: '- Gli ordini con "trovato_con": "numero_e_nome" ', quando: dato(/"trovato_con": "numero_e_nome"/) },
  'trovato-nome-luogo': { inizio: '- Gli ordini con "trovato_con": "nome_e_luogo" ', quando: dato(/"trovato_con": "nome_e_luogo"/) },
  'trovato-telefono-nome': { inizio: '- Gli ordini con "trovato_con": "telefono_e_nome" ', quando: dato(/"trovato_con": "telefono_e_nome"/) },
  // ordini spediti
  'risposta-in-viaggio': { inizio: "- Se il cliente chiede dov'è l'ordine (o quando arriva)", quando: dato(SPEDITO) },
  'risposta-tempi-consegna': { inizio: '- Tempi di consegna per provincia:', quando: dato(/"consegna_tipica":/) },
  'indirizzo-in-viaggio': { inizio: "- Se il cliente corregge l'indirizzo di un ordine già spedito", quando: dato(SPEDITO) },
  'sollecito-gls': { inizio: '- Pacco in ritardo o fermo da giorni senza giacenza', quando: dato(SPEDITO) },
  'svincolata': { inizio: '- Se la spedizione ha stato "svincolata"', quando: dato(/"stato": "svincolata"/) },
  'ferma-dopo-svincolo': { inizio: '- Se la spedizione ha stato "ferma_dopo_svincolo"', quando: dato(/"stato": "ferma_dopo_svincolo"/) },
  'campo-svincolo': { inizio: '  scelta: "riconsegna_preavviso"', quando: dato(FERMO) },
  'risposta-svincolo': { inizio: '- Se compili "svincolo", la bozza è la conferma', quando: dato(FERMO) },
  'ritiro-sede': { inizio: '- Ritiro in sede GLS:', quando: dato(SPEDITO) },
  'risposta-non-ricevuto': { inizio: '- Pacco consegnato per GLS ma non ricevuto dal cliente, prima volta', quando: dato(/"consegnata_il": "|"stato": "consegnata"/) },
  'risposta-disconoscimento': { inizio: '- Pacco consegnato ma non ricevuto, seconda volta:', quando: dato(/"pratica_non_ricevuto":/) },
  'risposta-rietichettata': { inizio: '- Se la spedizione ha "forse_rietichettata"', quando: dato(/"forse_rietichettata":/) },
  'qapla': { inizio: '- Se la spedizione ha "qapla"', quando: dato(/"qapla":/) },
  // argomento della mail
  'risposta-prima-di-ordinare': { inizio: '- Tempi per chi deve ancora ordinare:', quando: f => !/"numero":/.test(f.ordini) || ORDINARE.test(f.testo) },
  'risposta-taglie': { inizio: '- Taglie dei calzini:', quando: f => TAGLIE.test(f.testo) },
  'risposta-express': { inizio: '- Spedizione "Express":', quando: f => EXPRESS.test(f.testo) },
  'risposta-codice-sconto': { inizio: '- Codice sconto:', quando: f => SCONTO.test(f.testo) },
  'risposta-preventivo-calzini': { inizio: '- Preventivo calzini standard', quando: f => PREVENTIVO.test(f.testo) },
};

const AVVISO = `

Regole mandate solo quando servono:
- Alcune regole nominate qui sopra ("Partenza precisa", "Ordine in ritardo", "Codice sconto"…) ci sono solo se riguardano la mail: le trovi sotto, in "Regole per questa mail", e valgono come tutte le altre. Se una regola non c'è, di solito quel caso non riguarda la mail.
- Se invece la mail chiede proprio quella cosa (uno sconto, un preventivo, una taglia, i tempi per ordinare) e la regola non c'è, non dare codici, prezzi, misure o date: scrivi in "dubbi" quale regola manca.`;

// Divide le istruzioni: la base (sempre identica a parità di istruzioni, così la cache vale per tutte le mail) e le regole a parte
export function dividi(sistema: string): { base: string; regole: Map<string, string> } {
  let base = sistema;
  const regole = new Map<string, string>();
  for (const [id, r] of Object.entries(REGOLE)) {
    const da = base.indexOf(`\n${r.inizio}`);
    if (da < 0) continue;
    const fine = [base.indexOf('\n- ', da + 1), base.indexOf('\n\n', da + 1)].filter(x => x >= 0);
    const a = fine.length ? Math.min(...fine) : base.length;
    regole.set(id, base.slice(da + 1, a));
    base = base.slice(0, da) + base.slice(a);
  }
  return { base: regole.size ? base + AVVISO : base, regole };
}

export const scegli = (f: Fatti): string[] => Object.entries(REGOLE).filter(([, r]) => r.quando(f)).map(([id]) => id);

export function testoRegole(regole: Map<string, string>, ids: string[]): string {
  const scelte = ids.flatMap(id => {
    const t = regole.get(id);
    return t ? [id === 'campo-svincolo' ? `- Campo "svincolo", come si compila:\n${t}` : t] : [];
  });
  return scelte.length ? `Regole per questa mail:\n${scelte.join('\n')}` : '';
}
