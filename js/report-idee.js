/**
 * T&C Factory — Brand → Report: idee prodotto sul mockup (richiesta utente 2026-12-12)
 *
 * Dal consiglio «Prodotto nuovo» del report: il tasto «Prova sul mockup» chiede a Claude la grafica
 * (edge function brand-idee, SVG) e qui la si mette sul mockup:
 *  · calzini: la mappa del mockup «01-mockup-front» dello studio mockup calzini (calzini-uv.png: per ogni pixel
 *    il punto della grafica da prendere, con le maschere e i livelli di luce e ombra sopra, come mockup.py)
 *  · t-shirt: maglia Regent Uomo bianca o nera scontornata, stampa sul petto
 * Le basi sono nel bucket idee-prodotto/base, i mockup fatti in idee-prodotto/mockup/<negozio>/<id>.png.
 */

const Idee = { lista: {}, inCorso: {}, prova: {}, url: {}, basi: null, basiInCorso: null };

const IDEA_BUCKET = 'idee-prodotto';
// Area di stampa sul petto, in proporzione alla foto della maglia (1:1,3 come la grafica)
const IDEA_PETTO = { x0: 0.345, x1: 0.68, y0: 0.25 };

async function ideeCarica(negozio) {
  if (Idee.inCorso[negozio]) return;
  Idee.inCorso[negozio] = true;
  const { data, error } = await supabaseClient.from('brand_idee').select('*').eq('store_id', negozio)
    .neq('stato', 'scartata').order('creato_at', { ascending: false }).limit(12);
  Idee.inCorso[negozio] = false;
  Idee.lista[negozio] = error ? [] : data;
  for (const i of Idee.lista[negozio]) if (i.mockup && !Idee.url[i.id]) ideaUrl(i);
  for (const i of Idee.lista[negozio]) if (!i.mockup) ideaFaiMockup(i);
  rpRidisegna(negozio, 'report');
}

async function ideaUrl(idea) {
  const { data } = await supabaseClient.storage.from(IDEA_BUCKET).createSignedUrl(idea.mockup, 3600);
  if (data?.signedUrl) { Idee.url[idea.id] = data.signedUrl; rpRidisegna(idea.store_id, 'report'); }
}

// ── Basi del mockup (una volta per sessione) ──
async function ideaImmagine(path) {
  const { data, error } = await supabaseClient.storage.from(IDEA_BUCKET).download(`base/${path}`);
  if (error) throw new Error(`Base del mockup mancante: ${path}`);
  return createImageBitmap(data);
}
function ideaPixel(img) {
  const c = new OffscreenCanvas(img.width, img.height);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(img, 0, 0);
  return x.getImageData(0, 0, img.width, img.height);
}
async function ideaBasi() {
  if (Idee.basi) return Idee.basi;
  if (!Idee.basiInCorso) Idee.basiInCorso = (async () => {
    const { data: j } = await supabaseClient.storage.from(IDEA_BUCKET).download('base/calzini.json');
    const conf = JSON.parse(await j.text());
    const [uv, sotto, mDX, mSX, ...sopra] = await Promise.all(['calzini-uv.png', 'calzini-sotto.png', 'calzini-maschera_DX.png', 'calzini-maschera_SX.png',
      ...conf.sopra.filter(s => s.tipo === 'livello').map(s => `calzini-${s.file}`)].map(ideaImmagine));
    Idee.basi = { conf, uv: ideaPixel(uv), sotto, maschere: [ideaPixel(mDX), ideaPixel(mSX)], sopra, tshirt: {} };
    return Idee.basi;
  })();
  return Idee.basiInCorso;
}
async function ideaMaglia(colore) {
  const b = await ideaBasi();
  if (!b.tshirt[colore]) b.tshirt[colore] = await ideaImmagine(`tshirt-${colore}.png`);
  return b.tshirt[colore];
}

// SVG → immagine della misura data
async function ideaSvg(svg, w, h) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'sync';
    await new Promise((ok, ko) => { img.onload = ok; img.onerror = () => ko(new Error('Grafica non leggibile')); img.src = url; });
    const c = new OffscreenCanvas(w, h);
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

// Calzini: come mockup.py (grafiche_da_foglio + applica) con la mappa dei pixel al posto della mesh
async function ideaMockupCalzini(idea) {
  const b = await ideaBasi();
  const [W, H] = b.conf.size;
  const facce = [];
  for (const [k, o] of b.conf.oggetti.entries()) {
    const w = Math.round(o.w), h = Math.round(o.h);
    const fh = Math.round(2150 * w / 1150);
    const faccia = await ideaSvg(k === 0 ? idea.svg.dx : idea.svg.sx, w, fh);
    // allineata in alto; sotto (zona del piede, coperta) prosegue specchiata
    const g = new OffscreenCanvas(w, h), x = g.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
    for (let y = 0, giu = false; y < h; y += fh, giu = !giu) {
      if (giu) { x.save(); x.translate(0, y + fh); x.scale(1, -1); x.drawImage(faccia, 0, 0); x.restore(); } else x.drawImage(faccia, 0, y);
    }
    facce.push({ w, h, px: x.getImageData(0, 0, w, h).data });
  }
  const out = new OffscreenCanvas(W, H), ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(b.sotto, 0, 0, W, H);
  const img = ctx.getImageData(0, 0, W, H), d = img.data, uv = b.uv.data;
  for (let i = 0, p = 0; i < W * H; i++, p += 4) {
    const v24 = (uv[p] << 16) | (uv[p + 1] << 8) | uv[p + 2];
    if (!(v24 & 0x800000)) continue;
    const k = (v24 >> 22) & 1, f = facce[k];
    const a = b.maschere[k].data[p] / 255;
    if (!a) continue;
    const u = Math.min((v24 >> 11) & 1023, f.w - 1), v = Math.min(v24 & 2047, f.h - 1), q = (v * f.w + u) * 4;
    d[p] = d[p] * (1 - a) + f.px[q] * a;
    d[p + 1] = d[p + 1] * (1 - a) + f.px[q + 1] * a;
    d[p + 2] = d[p + 2] * (1 - a) + f.px[q + 2] * a;
  }
  ctx.putImageData(img, 0, 0);
  let n = 0;
  for (const s of b.conf.sopra) {
    if (s.tipo !== 'livello') continue;
    ctx.globalCompositeOperation = { multiply: 'multiply', screen: 'screen', overlay: 'overlay' }[s.fusione] || 'source-over';
    ctx.globalAlpha = s.opacita;
    ctx.drawImage(b.sopra[n++], 0, 0, W, H);
  }
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  const t = b.conf.sopra.find(s => s.tipo === 'tonalita');
  if (!t) return out;
  const fin = new OffscreenCanvas(W, H), fx = fin.getContext('2d');
  fx.filter = `saturate(${1 + t.s / 100}) brightness(${1 + t.l / 100})`;
  fx.drawImage(out, 0, 0);
  return fin;
}

// T-shirt: grafica sul petto; sulla bianca le pieghe della maglia restano sopra (moltiplica)
async function ideaMockupTshirt(idea) {
  const maglia = await ideaMaglia(idea.colore === 'nera' ? 'nera' : 'bianca');
  const W = maglia.width, H = maglia.height;
  const out = new OffscreenCanvas(W, H), ctx = out.getContext('2d');
  ctx.fillStyle = '#f3f4f6'; ctx.fillRect(0, 0, W, H);
  ctx.drawImage(maglia, 0, 0);
  const x0 = IDEA_PETTO.x0 * W, w = (IDEA_PETTO.x1 - IDEA_PETTO.x0) * W, h = w * 1.3, y0 = IDEA_PETTO.y0 * H;
  const grafica = await ideaSvg(idea.svg.fronte, Math.round(w), Math.round(h));
  ctx.globalAlpha = 0.96;
  ctx.drawImage(grafica, x0, y0, w, h);
  ctx.globalAlpha = 1;
  if (idea.colore !== 'nera') {
    ctx.globalCompositeOperation = 'multiply'; ctx.globalAlpha = 0.55;
    ctx.drawImage(maglia, 0, 0);
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  }
  return out;
}

// Fa il mockup, lo salva nel bucket e nella riga dell'idea
async function ideaFaiMockup(idea) {
  if (Idee.prova[idea.id]) return;
  Idee.prova[idea.id] = true;
  try {
    const canvas = idea.prodotto === 'tshirt' ? await ideaMockupTshirt(idea) : await ideaMockupCalzini(idea);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    Idee.url[idea.id] = URL.createObjectURL(blob);
    const path = `mockup/${idea.store_id}/${idea.id}.jpg`;
    const { error } = await supabaseClient.storage.from(IDEA_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: true });
    if (!error) { await supabaseClient.from('brand_idee').update({ mockup: path }).eq('id', idea.id); idea.mockup = path; }
  } catch (e) {
    Idee.url[idea.id] = null;
    idea.errore = e.message || String(e);
  }
  Idee.prova[idea.id] = false;
  rpRidisegna(idea.store_id, 'report');
}

// Tasto «Prova sul mockup» di un consiglio
async function ideaProva(negozio, giorno, indice) {
  const r = Report.dati[rpChiave(negozio, Report.giorno[negozio] || null)]?.report;
  const c = r?.consigli?.[indice];
  if (!c || Idee.inCorso[`p|${negozio}|${indice}`]) return;
  const nota = await uiPrompt(`«${c.titolo}». Vuoi dare indicazioni al grafico? Facoltativo: colori, frase, calzini o t-shirt.`,
    { title: 'Prova sul mockup', placeholder: 'Es. calzini neri con la scritta gialla', ok: 'Disegna' });
  if (nota === null) return;
  Idee.inCorso[`p|${negozio}|${indice}`] = true;
  rpRidisegna(negozio, 'report');
  try {
    const { data, error } = await supabaseClient.functions.invoke('brand-idee', { body: { negozio, giorno, consiglio: c, nota: nota || null } });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'Grafica non fatta');
    (Idee.lista[negozio] ||= []).unshift(data.idea);
    ideaFaiMockup(data.idea);
    showToast('Grafica pronta: la trovi in «Idee prodotto»');
  } catch (e) {
    showToast(`Grafica non fatta: ${e.message || e}`, 'error');
  }
  Idee.inCorso[`p|${negozio}|${indice}`] = false;
  rpRidisegna(negozio, 'report');
}

async function ideaStato(id, stato) {
  const { error } = await supabaseClient.from('brand_idee').update({ stato }).eq('id', id);
  if (error) return showToast(error.message, 'error');
  for (const l of Object.values(Idee.lista)) {
    const i = l.find(x => x.id === id);
    if (!i) continue;
    i.stato = stato;
    if (stato === 'scartata') l.splice(l.indexOf(i), 1);
    rpRidisegna(i.store_id, 'report');
  }
}

// Scarica la grafica: calzini = foglio di stampa 23×43 cm (davanti in alto, retro in basso vuoto), t-shirt = SVG del petto
function ideaScaricaGrafica(id) {
  const i = Object.values(Idee.lista).flat().find(x => x.id === id);
  if (!i) return;
  let svg;
  if (i.prodotto === 'tshirt') svg = i.svg.fronte;
  else {
    const dentro = (s) => s.replace(/^[\s\S]*?<svg\b[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="23cm" height="43cm" viewBox="0 0 2300 4300">
<rect width="2300" height="4300" fill="#fff"/>
<svg x="0" y="0" width="1150" height="2150" viewBox="0 0 1150 2150">${dentro(i.svg.sx)}</svg>
<svg x="1150" y="0" width="1150" height="2150" viewBox="0 0 1150 2150">${dentro(i.svg.dx)}</svg>
</svg>`;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  a.download = `${i.nome.replace(/[\\/:*?"<>|]+/g, ' ').trim()}${i.prodotto === 'calzini' ? ' - foglio 23x43' : ''}.svg`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function ideaScaricaMockup(id) {
  const i = Object.values(Idee.lista).flat().find(x => x.id === id);
  if (!i || !Idee.url[id]) return;
  const a = document.createElement('a');
  a.href = Idee.url[id];
  a.download = `${i.nome.replace(/[\\/:*?"<>|]+/g, ' ').trim()} - mockup.jpg`;
  a.click();
}

// Bottone sotto un consiglio «Prodotto nuovo»
function ideaBottone(negozio, giorno, indice) {
  const lavora = Idee.inCorso[`p|${negozio}|${indice}`];
  return `<button type="button" class="btn btn-secondary rp-prova" ${lavora ? 'disabled' : ''} onclick="ideaProva('${negozio}', '${giorno}', ${indice})">${lavora ? 'Claude sta disegnando…' : 'Prova sul mockup'}</button>`;
}

// Sezione «Idee prodotto» del report
function ideeSezione(negozio) {
  if (!Idee.lista[negozio]) { ideeCarica(negozio); return ''; }
  const lista = Idee.lista[negozio];
  if (!lista.length) return '';
  return `
    <h3 class="rp-sezione">Idee prodotto</h3>
    <div class="rp-idee">${lista.map(i => `
      <article class="glass-card rp-idea ${i.stato === 'piace' ? 'is-piace' : ''}">
        <div class="rp-idea-img">${Idee.url[i.id] ? `<img src="${escapeHtml(Idee.url[i.id])}" alt="Mockup: ${escapeHtml(i.nome)}" loading="lazy">`
          : i.errore ? `<span class="rp-idea-err">${escapeHtml(i.errore)}</span>` : '<div class="an-spinner" aria-hidden="true"></div>'}</div>
        <div class="rp-idea-testo">
          <span class="rp-tipo">${i.prodotto === 'tshirt' ? `T-shirt ${escapeHtml(i.colore || '')}` : 'Calzini'}</span>
          <h4>${escapeHtml(i.nome)}</h4>
          <p>${escapeHtml(i.descrizione || '')}</p>
          <p class="rp-numeri">Dal consiglio: ${escapeHtml(i.consiglio || '')} · ${new Date(i.creato_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}</p>
          <div class="rp-idea-azioni">
            <button type="button" class="btn ${i.stato === 'piace' ? 'btn-primary' : 'btn-secondary'}" onclick="ideaStato('${i.id}', '${i.stato === 'piace' ? 'bozza' : 'piace'}')">${i.stato === 'piace' ? 'Ti piace' : 'Mi piace'}</button>
            <button type="button" class="btn btn-secondary" onclick="ideaScaricaGrafica('${i.id}')">Grafica SVG</button>
            <button type="button" class="btn btn-secondary" ${Idee.url[i.id] ? '' : 'disabled'} onclick="ideaScaricaMockup('${i.id}')">Mockup</button>
            <button type="button" class="an-link" onclick="ideaStato('${i.id}', 'scartata')">Scarta</button>
          </div>
        </div>
      </article>`).join('')}
    </div>`;
}
