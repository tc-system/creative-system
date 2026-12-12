// T&C Factory — Brand → Report: dal consiglio «Prodotto nuovo» alla bozza sul mockup (richiesta utente 2026-12-12)
//
// Il tasto «Prova» di un consiglio chiama questa funzione: Claude (Sonnet) legge il consiglio, i numeri del
// report e il Brand Kit del negozio e disegna la grafica in SVG:
//   · calzini: le due facce davanti del foglio di stampa (riquadri 11,5×21,5 cm, SX e DX), sfondo pieno
//   · t-shirt: la stampa sul petto (proporzione 1:1,3, sfondo trasparente) su maglia bianca o nera
// La pagina mette la grafica sul mockup (js/report-idee.js) e salva l'immagine nel bucket idee-prodotto.
// Riga in brand_idee (sql/brand-crescita.sql); consumo in claude_consumi («Idee prodotto»).
// Chi la può chiamare: chi ha la gestione economica. Va pubblicata con --no-verify-jwt.

import { createClient } from 'npm:@supabase/supabase-js@2';
import Anthropic from 'npm:@anthropic-ai/sdk';
import { consumoChiamata } from '../_shared/prezzi.ts';
import { leggiBrandKit, contestoBrandKit } from '../_shared/brand-kit.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const MODELLO = 'claude-sonnet-5-5';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

const FONT = "Impact, 'Arial Black', Arial, Helvetica, Georgia, 'Courier New', Verdana, 'Trebuchet MS'";

const SYSTEM = `Sei il grafico di un negozio online italiano di calzini e t-shirt con frasi e disegni spiritosi.
Ti arriva un'idea di prodotto nuovo, nata dai numeri di vendita del negozio. Trasformala in UNA proposta concreta e disegna la grafica di stampa in SVG.

Regole per l'SVG (vengono controllate, rispettale alla lettera):
- Solo elementi SVG di base: svg, g, rect, circle, ellipse, line, polyline, polygon, path, text, tspan, defs, linearGradient, radialGradient, stop, clipPath. Niente image, foreignObject, script, style, filter, use, link esterni, font esterni.
- Font SOLO tra questi (font-family): ${FONT}. Testo leggibile: niente testi sotto i 40 px.
- Colori pieni e decisi, adatti alla stampa. Niente contorni sottili sotto i 4 px.
- Disegni semplici e riconoscibili con forme e path (sagome, icone, cuori, fulmini, racchette, palline, stelle…): meglio pochi elementi chiari che tanti dettagli.
- Le parole della frase vanno scritte giuste in italiano (accenti e apostrofi compresi) e devono stare dentro il riquadro: calcola la larghezza (una lettera di Impact è larga circa 0,5 volte la dimensione del font, di Arial Black circa 0,7) e vai a capo con più <text> se serve.

CALZINI (prodotto "calzini"): disegni due facce, sinistra (svg_sx) e destra (svg_dx), ognuna viewBox="0 0 1150 2150" (11,5×21,5 cm, 100 px per cm).
- È il davanti della calza: in alto il polsino (bordo alto), in basso verso la caviglia. La parte che si vede meglio è tra y=150 e y=1600.
- Sfondo pieno: un rect a tutta pagina col colore di fondo della calza.
- Margine di 70 px ai lati. Le scritte orizzontali, grandi (font-size 140-260), una o due parole per riga.
- Se l'idea è una coppia (es. "DX/SX", "lui/lei", domanda e risposta) le due facce sono diverse e si completano; altrimenti possono essere uguali o speculari.

T-SHIRT (prodotto "tshirt"): disegni la stampa sul petto, svg_fronte con viewBox="0 0 1000 1300", sfondo TRASPARENTE (niente rect a tutta pagina).
- Scegli la maglia: "bianca" o "nera"; i colori della grafica devono stare bene sul colore scelto (sul nero niente testi neri, sul bianco niente testi bianchi).
- Composizione centrata, larghezza utile 900 px.

Scegli tu il prodotto se l'idea non lo dice; usa quello che il negozio vende di più per quel tema.
Nome del prodotto come lo scriverebbe il negozio nel catalogo (es. «Calzini Padel Fun - È colpa sua»), descrizione di 1-2 frasi per la scheda prodotto del sito, con il tono del negozio: niente emoji, hashtag, «link in bio» o frasi da post social.
Non citare mai «T&C Factory».`;

const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['nome', 'descrizione', 'prodotto', 'colore', 'svg_sx', 'svg_dx', 'svg_fronte'],
  properties: {
    nome: { type: 'string' },
    descrizione: { type: 'string' },
    prodotto: { type: 'string', enum: ['calzini', 'tshirt'] },
    colore: { type: 'string', description: 'tshirt: bianca o nera; calzini: nome del colore di fondo' },
    svg_sx: { type: 'string', description: 'calzini: faccia sinistra; tshirt: stringa vuota' },
    svg_dx: { type: 'string', description: 'calzini: faccia destra; tshirt: stringa vuota' },
    svg_fronte: { type: 'string', description: 'tshirt: stampa sul petto; calzini: stringa vuota' },
  },
};

// SVG ammesso: solo elementi di base, niente script, link, immagini o stili esterni
const AMMESSI = new Set(['svg', 'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan', 'defs',
  'lineargradient', 'radialgradient', 'stop', 'clippath', 'title', 'desc']);
function svgPulito(svg: string, viewBox: string): string {
  let s = String(svg || '').trim();
  const i = s.search(/<svg[\s>]/i);
  if (i < 0) throw new Error('SVG mancante');
  s = s.slice(i, s.toLowerCase().lastIndexOf('</svg>') + 6);
  for (const m of s.matchAll(/<\/?\s*([a-zA-Z][\w:-]*)/g)) {
    if (!AMMESSI.has(m[1].toLowerCase())) throw new Error(`Elemento non ammesso nella grafica: ${m[1]}`);
  }
  if (/\son\w+\s*=|javascript:|href\s*=|url\(\s*['"]?(?!#)|@import|<!ENTITY|<!DOCTYPE/i.test(s)) throw new Error('Grafica con riferimenti esterni');
  // viewBox e misure fisse: la pagina la disegna a misura
  s = s.replace(/<svg\b[^>]*>/i, (tag) => {
    const resto = tag.replace(/\s(viewBox|width|height|xmlns(:\w+)?)\s*=\s*("[^"]*"|'[^']*')/gi, '').replace(/^<svg/i, '').replace(/\/?>$/, '');
    const [, , w, h] = viewBox.split(' ');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${w}" height="${h}"${resto}>`;
  });
  return s;
}

function riassunto(d: Row) {
  const P = d?.prodotti || {};
  const nomi = (l: Row[] = [], k = 'm28') => l.slice(0, 10).map(p => `${p.titolo} (${p[k]} pz)`).join('; ');
  return [
    `Più venduti 28 giorni: ${nomi(P.top_28)}`,
    `In crescita: ${nomi(P.crescita, 's7')}`,
    `Gruppi: ${(d?.gruppi || []).slice(0, 8).map((g: Row) => `${g.gruppo} ${g.m28} pz`).join('; ')}`,
    `Colori/modelli: ${(d?.varianti?.altre || []).slice(0, 8).map((x: unknown[]) => `${x[0]} ${x[1]}`).join('; ')}`,
    `Clienti: donne ${d?.clienti?.sesso?.f ?? '?'}, uomini ${d?.clienti?.sesso?.m ?? '?'}`,
  ].join('\n');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);
  const url = Deno.env.get('SUPABASE_URL')!;
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return fail('Non autorizzato', 401);
  const utente = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false } });
  const { data: caller } = await db.auth.getUser(jwt);
  if (!caller?.user) return fail('Non autorizzato', 401);
  const { data: puo } = await utente.rpc('app_can_view_economics');
  if (!puo) return fail('Serve la gestione economica', 403);
  const { data: me } = await db.from('app_users').select('nickname').eq('auth_id', caller.user.id).maybeSingle();

  let body: Row;
  try { body = await req.json(); } catch { return fail('Richiesta non valida'); }
  const negozio = String(body.negozio || '');
  const c = body.consiglio || {};
  if (!negozio || !c.titolo) return fail('Manca il consiglio');
  const { data: store } = await db.from('shopify_stores').select('id, nome').eq('id', negozio).maybeSingle();
  if (!store) return fail('Negozio non trovato');
  const key = Deno.env.get('ANTHROPIC_API_KEY');
  if (!key) return fail('Manca ANTHROPIC_API_KEY');

  const { data: rep } = await db.from('brand_report').select('dati').eq('store_id', negozio)
    .order('giorno', { ascending: false }).limit(1).maybeSingle();
  let kit = '';
  try { const k = await leggiBrandKit(db, negozio); if (k) kit = contestoBrandKit(k); } catch { /* senza Brand Kit va bene lo stesso */ }
  const prodotto = ['calzini', 'tshirt'].includes(body.prodotto) ? body.prodotto : null;
  const testo = [
    `Negozio: ${store.nome}`,
    kit ? `\n${kit}\n` : '',
    `IDEA DAL REPORT: ${c.titolo}\n${c.testo || ''}${c.numeri ? `\nNumeri: ${c.numeri}` : ''}`,
    prodotto ? `\nProdotto richiesto: ${prodotto}` : '',
    body.nota ? `\nIndicazioni di chi chiede: ${String(body.nota).slice(0, 500)}` : '',
    `\nCosa vende il negozio:\n${riassunto(rep?.dati)}`,
  ].join('\n');

  const client = new Anthropic({ apiKey: key });
  let out: Row;
  try {
    const res = await client.beta.messages.create({
      model: MODELLO, max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content: testo }],
    } as Anthropic.Beta.MessageCreateParamsNonStreaming);
    const uso = consumoChiamata(res.model || MODELLO, res.usage, MODELLO);
    await db.from('claude_consumi').insert({ ...uso, categoria: 'Idee prodotto', utente: me?.nickname || 'gestionale', dettaglio: `${store.nome}: ${c.titolo}`.slice(0, 200) });
    if (res.stop_reason === 'refusal') return fail('Il modello ha rifiutato');
    if (res.stop_reason === 'max_tokens') return fail('Grafica troppo lunga, riprova');
    out = JSON.parse(res.content.flatMap(b => b.type === 'text' ? [b.text] : []).join(''));
  } catch (e) {
    return fail(`Claude: ${e instanceof Error ? e.message : String(e)}`, 502);
  }

  let svg: Row;
  try {
    svg = out.prodotto === 'tshirt'
      ? { fronte: svgPulito(out.svg_fronte, '0 0 1000 1300') }
      : { sx: svgPulito(out.svg_sx, '0 0 1150 2150'), dx: svgPulito(out.svg_dx || out.svg_sx, '0 0 1150 2150') };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  const pulito = (s: string) => String(s || '').replace(/T&C Factory|TC Factory/gi, '').trim();
  const colore = out.prodotto === 'tshirt' ? (/ner/i.test(out.colore) ? 'nera' : 'bianca') : pulito(out.colore).slice(0, 40);
  const { data: idea, error } = await db.from('brand_idee').insert({
    store_id: negozio, giorno: body.giorno || null, consiglio: String(c.titolo).slice(0, 300),
    nome: pulito(out.nome).slice(0, 200), descrizione: pulito(out.descrizione).slice(0, 1000),
    prodotto: out.prodotto, colore, svg, creato_da: me?.nickname || null,
  }).select('*').single();
  if (error) return fail(error.message, 500);
  return reply({ success: true, idea });
});

