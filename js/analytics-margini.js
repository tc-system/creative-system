/**
 * T&C Factory — Analisi → Analytics: margine e contatti dei clienti
 *
 * Margine (sql/analytics-margini-contatti.sql, tc_brand_margini): per ogni ordine del periodo il ricavo senza IVA
 * meno i costi del margine degli ordini (come Centro di controllo → Costi vivi): prodotti, lavorazione, imballaggio,
 * spedizione, commissioni. Il costo dei prodotti si scrive qui, a pezzo per gruppo (il nome prima di « - »).
 * Contatti (tc_brand_contatti): conversazioni dei clienti per argomento, dalle mail lette dal cervello.
 * Si caricano a parte rispetto a vendite ed evasione, così la pagina non aspetta.
 */

const AN_ARGOMENTI = {
  stato_ordine: 'Dov\'è il mio ordine', modifica_ordine: 'Modifiche all\'ordine', problema_ordine: 'Problemi con l\'ordine',
  reso_cambio: 'Resi e cambi', info_prodotto: 'Domande sui prodotti', preventivo: 'Preventivi', pagamenti: 'Pagamenti',
  bonifico: 'Bonifici', sviluppo: 'Sviluppo', altro: 'Altro',
};
const AN_COSTI = [
  { k: 'prodotti', label: 'Prodotti' },
  { k: 'operatore', label: 'Lavorazione' },
  { k: 'dtf', label: 'Stampa DTF' },
  { k: 'imballaggio', label: 'Imballaggio' },
  { k: 'spedizione', label: 'Spedizione' },
  { k: 'commissioni', label: 'Commissioni' },
];

const AnExtra = { dati: {}, errore: {}, inCorso: {}, tuttiGruppi: {} };

async function anCaricaExtra(tipo, negozio, anno, mese) {
  const chiave = `${tipo}|${anChiave(negozio, anno, mese)}`;
  if (AnExtra.inCorso[chiave]) return;
  AnExtra.inCorso[chiave] = true;
  delete AnExtra.errore[chiave];
  try {
    const { data, error } = await supabaseClient.rpc(tipo === 'margini' ? 'tc_brand_margini' : 'tc_brand_contatti',
      { p_store: negozio, p_anno: anno, ...(mese ? { p_mese: mese } : {}) });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Dati non disponibili');
    AnExtra.dati[chiave] = data;
  } catch (e) {
    AnExtra.errore[chiave] = /function .* does not exist|Could not find the function/i.test(e.message || '')
      ? 'Esegui lo script sql/analytics-margini-contatti.sql su Supabase.' : (e.message || String(e));
  }
  AnExtra.inCorso[chiave] = false;
  if (Nav.current === 'analisi' && Analisi.canale === 'analytics' && Analisi.negozio === negozio) renderAnalisiPage();
}

function anExtra(tipo, negozio, d) {
  const chiave = `${tipo}|${anChiave(negozio, d.anno, d.mese)}`;
  const x = AnExtra.dati[chiave], err = AnExtra.errore[chiave];
  if (!x && !err) anCaricaExtra(tipo, negozio, d.anno, d.mese);
  return { x, err };
}

const anAttesa = (testo) => `<div class="an-attesa is-piccola"><div class="an-spinner" aria-hidden="true"></div><p>${testo}</p></div>`;

// ── Margine ──

function anSezioneMargine(negozio, d, r) {
  const { x, err } = anExtra('margini', negozio, d);
  const unita = d.mese ? 'giorno' : 'mese';
  const testa = `<header class="an-card-head"><div><h3>Margine</h3>
    <p>Ricavo senza IVA meno i costi · ordini per data dell'ordine, annullati esclusi · stessi costi di Centro di controllo → Costi vivi</p></div></header>`;
  if (err) return `<section class="glass-card an-card an-span-2">${testa}<div class="empty-list">${escapeHtml(err)}</div></section>`;
  if (!x) return `<section class="glass-card an-card an-span-2">${testa}${anAttesa('Sto calcolando il margine di ogni ordine…')}</section>`;

  const t = {};
  for (const k of ['ordini', 'incompleti', 'ricavo', 'iva', 'costo', 'margine', ...AN_COSTI.map(c => c.k)]) t[k] = anSomma(x.unita, k);
  if (!t.ordini) return `<section class="glass-card an-card an-span-2">${testa}<div class="empty-list">Nessun ordine nel periodo.</div></section>`;
  const pct = t.ricavo > 0 ? t.margine * 100 / t.ricavo : null;

  // Cosa manca nei costi: il margine è più alto del vero finché non c'è
  const manca = (voce) => x.mancano.find(m => m.voce === voce)?.ordini || 0;
  const senzaCosto = manca('Shopify: prodotti senza costo'), senzaFasce = manca('Imballaggio e spedizione: fasce');
  const gruppiSenza = x.gruppi.filter(g => g.costo == null);
  const avvisi = [];
  if (senzaCosto) avvisi.push(`<li><b>Costo dei prodotti mancante</b> in ${anNum(senzaCosto)} ordini su ${anNum(t.ordini)}: ${anNum(gruppiSenza.length)} gruppi senza costo, scrivilo nella tabella qui sotto.</li>`);
  if (senzaFasce || !x.fasce) avvisi.push(`<li><b>Imballaggio e spedizione</b>: le fasce per numero di pezzi sono vuote. Si impostano in Centro di controllo → Costi vivi.</li>`);
  const altri = x.mancano.filter(m => !/^Shopify: prodotti senza costo$|^Imballaggio e spedizione: fasce$/.test(m.voce));
  for (const m of altri.slice(0, 3)) avvisi.push(`<li>${escapeHtml(m.voce)}: ${anNum(m.ordini)} ordini</li>`);

  const mix = [...AN_COSTI.map((c, i) => ({ ...c, v: t[c.k], cls: `an-cat-${i}` })), { k: 'margine', label: 'Margine', v: Math.max(0, t.margine), cls: 'an-mix-margine' }];
  const mixTot = anSomma(mix, 'v') || 1;

  return `<section class="glass-card an-card an-span-2">${testa}
    <div class="an-mini">
      <div class="an-mini-n"><span>Ricavo senza IVA</span><b>${anEuro(t.ricavo)}</b><small>IVA ${anEuro(t.iva)} · ${anNum(t.ordini)} ordini</small></div>
      <div class="an-mini-n"><span>Costi</span><b>${anEuro(t.costo)}</b><small>${anEuro(t.ordini ? t.costo / t.ordini : 0, 2)} a ordine</small></div>
      <div class="an-mini-n is-forte"><span>Margine</span><b>${anEuro(t.margine)}</b><small>${anEuro(t.ordini ? t.margine / t.ordini : 0, 2)} a ordine</small></div>
      <div class="an-mini-n is-forte"><span>Margine sul ricavo</span><b>${pct == null ? '—' : `${anNum(pct, 1)}%`}</b><small>${avvisi.length ? 'costi ancora incompleti' : 'costi completi'}</small></div>
    </div>
    ${avvisi.length ? `<ul class="an-avvisi" role="note">${avvisi.join('')}</ul>` : ''}
    <h4 class="an-sotto-titolo">Dove va il ricavo</h4>
    <div class="an-mix">
      <div class="an-mix-barra">${mix.filter(m => m.v > 0).map(m => `<i class="${m.cls}" style="flex:${m.v}" data-tip="${escapeHtml(`<b>${m.label}</b><br>${anEuro(m.v)} · ${anPct(m.v, mixTot, 1)} del ricavo`)}"></i>`).join('')}</div>
      <ul class="an-mix-leg">${mix.map(m => `<li><i class="an-sw ${m.cls}"></i><span>${m.label}</span><b>${anPct(m.v, mixTot, 1)}</b><small>${anEuro(m.v)}</small></li>`).join('')}</ul>
    </div>
    <h4 class="an-sotto-titolo">Margine per ${unita}</h4>
    <div class="an-chart" data-an="margine" style="height:230px"></div>
    <h4 class="an-sotto-titolo">Costo dei prodotti <small>a pezzo, senza la stampa · ${anNum(x.gruppi_tot)} gruppi venduti${x.gruppi_tot > x.gruppi.length ? `, qui i ${x.gruppi.length} più venduti` : ''}</small></h4>
    ${anTabellaGruppi(negozio, x)}
  </section>`;
}

function anTabellaGruppi(negozio, x) {
  const admin = TCAuth.isAdmin();
  const chiaveTutti = negozio;
  const righe = AnExtra.tuttiGruppi[chiaveTutti] ? x.gruppi : x.gruppi.slice(0, 15);
  const riga = (g) => {
    const prezzo = g.pezzi_prezzo ? g.ricavo / g.pezzi_prezzo : null;
    const marg = prezzo != null && g.costo != null ? prezzo - g.costo - g.operatore_pezzo : null;
    const costo = admin
      ? `<input class="an-costo ${g.costo == null ? 'is-vuoto' : ''}" type="number" inputmode="decimal" min="0" step="0.01" value="${g.costo ?? ''}" placeholder="da scrivere"
          aria-label="Costo a pezzo di ${escapeHtml(g.gruppo)}" data-gruppo="${escapeHtml(g.gruppo)}" onchange="anSalvaCosto('${negozio}', this)">`
      : (g.costo == null ? '<span class="an-zero">—</span>' : anEuro(g.costo, 2));
    return `<tr>
      <td class="an-t-mese">${escapeHtml(g.gruppo)}${g.fonte === 'shopify' ? ' <span class="an-fonte" title="Costo per articolo di Shopify (media delle varianti)">da Shopify</span>' : ''}</td>
      <td>${anNum(g.pezzi)}</td>
      <td>${prezzo == null ? '<span class="an-zero" title="Prezzo delle righe non ancora letto da Shopify">—</span>' : anEuro(prezzo, 2)}</td>
      <td class="an-t-costo">${costo}</td>
      <td>${g.operatore_pezzo ? anEuro(g.operatore_pezzo, 2) : '<span class="an-zero">—</span>'}</td>
      <td><b>${marg == null ? '<span class="an-zero">—</span>' : anEuro(marg, 2)}</b></td>
      <td>${marg == null || !prezzo ? '<span class="an-zero">—</span>' : `${anNum(marg * 100 / prezzo, 0)}%`}</td>
      <td>${marg == null ? '<span class="an-zero">—</span>' : anEuro(marg * g.pezzi_prezzo)}</td>
    </tr>`;
  };
  return `<div class="an-tabella-wrap"><table class="an-tabella an-gruppi">
    <thead><tr><th>Gruppo</th><th>Pezzi</th><th>Prezzo medio (senza IVA)</th><th>Costo a pezzo</th><th>Lavorazione a pezzo</th><th>Margine a pezzo</th><th>Margine %</th><th>Margine totale</th></tr></thead>
    <tbody>${righe.map(riga).join('')}</tbody>
  </table></div>
  <p class="an-nota">Margine a pezzo = prezzo medio senza IVA − costo − lavorazione (stampa, imballaggio, spedizione e commissioni sono dell'ordine, non del pezzo).
  ${x.gruppi.length > 15 ? `<button type="button" class="an-link" onclick="AnExtra.tuttiGruppi['${chiaveTutti}'] = !AnExtra.tuttiGruppi['${chiaveTutti}']; renderAnalisiPage()">${AnExtra.tuttiGruppi[chiaveTutti] ? 'Mostra meno' : `Mostra tutti i ${x.gruppi.length}`}</button>` : ''}</p>`;
}

async function anSalvaCosto(negozio, input) {
  const gruppo = input.dataset.gruppo;
  const testo = String(input.value || '').trim().replace(',', '.');
  const costo = testo === '' ? null : Number(testo);
  if (costo != null && (!Number.isFinite(costo) || costo < 0)) { input.classList.add('is-errore'); return; }
  input.disabled = true;
  const { data, error } = await supabaseClient.rpc('tc_costo_gruppo', { p_store: negozio, p_gruppo: gruppo, p_costo: costo });
  input.disabled = false;
  if (error || !data?.success) { input.classList.add('is-errore'); if (typeof uiAlert === 'function') uiAlert(`Costo non salvato: ${error?.message || data?.error}`); return; }
  input.classList.remove('is-errore', 'is-vuoto');
  // Il margine di tutti i periodi del negozio va ricalcolato
  for (const k of Object.keys(AnExtra.dati)) if (k.startsWith(`margini|${negozio}|`)) delete AnExtra.dati[k];
  renderAnalisiPage();
}

// Barre: ricavo senza IVA (chiaro) e margine (pieno) per mese o giorno, sullo stesso asse
function anGrMargine(d, r, W, H) {
  const x = AnExtra.dati[`margini|${anChiave(Analisi.negozio, d.anno, d.mese)}`];
  if (!x) return '';
  const S = r.serie, n = S.length;
  const per = new Map(x.unita.map(u => [u.unita, u]));
  const val = S.map((u, i) => per.get(d.mese ? i + 1 : u.mese) || null);
  const s = anScala(Math.max(1, ...val.map(v => (v ? v.ricavo : 0))));
  const m = { l: 48, r: 8, t: 16, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const bw = iw / n, barW = Math.min(44, bw * (n > 12 ? 0.7 : 0.58));
  const y = v => m.t + ih - (Math.max(0, v) / s.max) * ih;
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${anEuroBreve(v)}</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  S.forEach((u, i) => {
    const v = val[i], cx = m.l + i * bw + (bw - barW) / 2;
    if (anEtic(i, n)) out += `<text class="an-asse" x="${m.l + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${u.label}</text>`;
    if (!v) return;
    out += `<path class="an-barra-ricavo" d="${anBarraPath(cx, y(v.ricavo), barW, y(0) - y(v.ricavo))}"/>`;
    if (v.margine > 0) out += `<path class="an-barra" d="${anBarraPath(cx, y(v.margine), barW, y(0) - y(v.margine))}"/>`;
    const tip = `<b>${u.lungo}</b> · ${anNum(v.ordini)} ordini<br>Ricavo senza IVA: <b>${anEuro(v.ricavo)}</b><br>${AN_COSTI.map(c => `${c.label}: ${anEuro(v[c.k])}`).join('<br>')}<br>Margine: <b>${anEuro(v.margine)}</b> (${v.ricavo > 0 ? `${anNum(v.margine * 100 / v.ricavo, 1)}%` : '—'})${v.incompleti ? `<br><span class="an-tip-sub">${anNum(v.incompleti)} ordini con costi incompleti</span>` : ''}`;
    out += `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0" data-tip="${escapeHtml(tip)}"/>`;
  });
  return `<svg width="${W}" height="${H}" role="img" aria-label="Margine per ${n > 12 ? 'giorno' : 'mese'}">${out}</svg>`;
}

// ── Contatti dei clienti ──

function anSezioneContatti(negozio, d, r) {
  const { x, err } = anExtra('contatti', negozio, d);
  const unita = d.mese ? 'giorno' : 'mese';
  const testa = (sotto) => `<header class="an-card-head"><div><h3>Cosa chiedono i clienti</h3><p>${sotto}</p></div></header>`;
  const base = 'Conversazioni via mail per argomento, come le ha lette il cervello';
  if (err) return `<section class="glass-card an-card an-span-2">${testa(base)}<div class="empty-list">${escapeHtml(err)}</div></section>`;
  if (!x) return `<section class="glass-card an-card an-span-2">${testa(base)}${anAttesa('Sto contando le conversazioni…')}</section>`;
  const dal = x.dal ? new Date(`${x.dal}T12:00:00Z`).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : null;
  const sotto = `${base}${dal ? ` · mail lette dal ${dal}` : ''}`;
  if (!x.totale) return `<section class="glass-card an-card an-span-2">${testa(sotto)}<div class="empty-list">Nessuna conversazione nel periodo.</div></section>`;

  // Ordini dello stesso tratto di tempo (dal giorno da cui si leggono le mail), per i contatti ogni 100 ordini
  const ordini = anSomma((d.giorni_ordini || []).filter(([g]) => (!x.dal || g >= x.dal) && g.startsWith(d.mese ? `${d.anno}-${String(d.mese).padStart(2, '0')}-` : `${d.anno}-`)), v => v[1]);
  const top = x.categorie.slice(0, 5).map(c => c.categoria);
  const nome = c => AN_ARGOMENTI[c] || c;
  const barre = x.categorie.map(c => ({ nome: nome(c.categoria), v: c.n, testo: anNum(c.n), sotto: anPct(c.n, x.totale, 1) }));
  const leg = [...top, 'altri'].filter((c, i) => i < top.length || x.categorie.length > top.length);

  return `<section class="glass-card an-card an-span-2">${testa(sotto)}
    <div class="an-mini">
      <div class="an-mini-n is-forte"><span>Conversazioni</span><b>${anNum(x.totale)}</b><small>${ordini ? `${anNum(x.totale * 100 / ordini, 1)} ogni 100 ordini` : ''}</small></div>
      <div class="an-mini-n"><span>Risposte automatiche</span><b>${anPct(x.automatiche, x.totale, 0)}</b><small>${anNum(x.automatiche)} senza mani</small></div>
      <div class="an-mini-n"><span>Tempo di risposta</span><b>${x.mediana_ore == null ? '—' : x.mediana_ore < 1 ? `${anNum(x.mediana_ore * 60)} min` : `${anNum(x.mediana_ore, 1)} h`}</b><small>metà delle risposte entro questo tempo</small></div>
      <div class="an-mini-n"><span>Dov'è il mio ordine</span><b>${anPct(x.categorie.find(c => c.categoria === 'stato_ordine')?.n || 0, x.totale, 0)}</b><small>delle conversazioni</small></div>
    </div>
    <div class="an-griglia">
      <div>${anBarre(barre)}</div>
      <div>
        <div class="an-legenda">${leg.map((c, i) => `<span><i class="an-sw an-cat-${i}"></i>${c === 'altri' ? 'Altri argomenti' : nome(c)}</span>`).join('')}</div>
        <div class="an-chart" data-an="contatti" style="height:240px"></div>
      </div>
    </div>
  </section>`;
}

// Barre impilate: conversazioni per argomento, mese per mese o giorno per giorno
function anGrContatti(d, r, W, H) {
  const x = AnExtra.dati[`contatti|${anChiave(Analisi.negozio, d.anno, d.mese)}`];
  if (!x) return '';
  const S = r.serie, n = S.length;
  const top = x.categorie.slice(0, 5).map(c => c.categoria);
  const per = S.map(() => Array(top.length + 1).fill(0));
  for (const u of x.unita) {
    const i = u.unita - 1; if (!per[i]) continue;
    const k = top.indexOf(u.categoria);
    per[i][k < 0 ? top.length : k] += u.n;
  }
  const tot = per.map(a => anSomma(a, v => v));
  const s = anScala(Math.max(1, ...tot));
  const m = { l: 34, r: 8, t: 12, b: 26 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const bw = iw / n, barW = Math.min(40, bw * (n > 12 ? 0.7 : 0.58));
  const y = v => m.t + ih - (v / s.max) * ih;
  let out = s.passi.map(v => `<text class="an-asse" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${anNum(v)}</text>`).join('');
  out += `<line class="an-base" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  S.forEach((u, i) => {
    if (anEtic(i, n)) out += `<text class="an-asse" x="${m.l + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${u.label}</text>`;
    if (!tot[i]) return;
    const cx = m.l + i * bw + (bw - barW) / 2;
    const parti = per[i].map((v, k) => ({ v, k })).filter(p => p.v);
    let acc = 0;
    parti.forEach((p, j) => {
      const top0 = y(acc + p.v), alto = y(acc) - y(acc + p.v) - (j < parti.length - 1 ? 2 : 0);
      acc += p.v;
      if (alto <= 0.5) return;
      out += j === parti.length - 1
        ? `<path style="fill:var(--an-cat-${p.k})" d="${anBarraPath(cx, top0, barW, alto)}"/>`
        : `<rect style="fill:var(--an-cat-${p.k})" x="${cx}" y="${top0}" width="${barW}" height="${alto}"/>`;
    });
    const ord = (u.ordini || 0) - (u.annullati || 0);
    const tip = `<b>${u.lungo}</b> · ${anNum(tot[i])} conversazioni${ord ? ` · ${anNum(tot[i] * 100 / ord, 1)} ogni 100 ordini` : ''}<br>${per[i].map((v, k) => v ? `${k < top.length ? (AN_ARGOMENTI[top[k]] || top[k]) : 'Altri argomenti'}: <b>${anNum(v)}</b>` : '').filter(Boolean).join('<br>')}`;
    out += `<rect class="an-hit" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" tabindex="0" data-tip="${escapeHtml(tip)}"/>`;
  });
  return `<svg width="${W}" height="${H}" role="img" aria-label="Conversazioni per ${n > 12 ? 'giorno' : 'mese'}">${out}</svg>`;
}
