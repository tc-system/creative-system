// T&C Factory — Brand → Report: il report giornaliero di ogni negozio Shopify (richiesta utente 2026-12-12)
//
// Alle 00:05 di Roma (cron di sql/brand-report.sql) sul giorno appena chiuso, per ogni negozio attivo:
//   1. numeri dagli ordini delle ultime 8 settimane: il giorno, gli ultimi 7 giorni contro i 7 prima,
//      gli ultimi 28 contro i 28 prima (un giorno da solo dice poco: i prodotti si giudicano sulle settimane)
//   2. profilo dei clienti (28 giorni): zone, nuovi o di ritorno, sesso stimato dal nome, orari, canali di
//      provenienza, pagine d'ingresso, codici sconto, taglie e colori
//   3. prodotti: i più venduti, in crescita, in calo, fermi (attivi nel catalogo e mai venduti in 28 giorni), nuovi
//   4. ADV Meta del negozio (meta_ads_*, se c'è l'account): spesa, acquisti, ROAS, campagne, età/sesso e regioni,
//      ordini di Shopify arrivati dalle campagne (utm_campaign = ID della campagna)
//   5. Claude (Sonnet) legge i numeri e scrive la sintesi e i consigli; consumo in claude_consumi («Report brand»)
// Salva in brand_report (una riga per negozio e giorno: rifarlo lo sovrascrive).
//
// Chi la può chiamare: il cron del database (x-sync-key) oppure un admin collegato, anche per un solo
// negozio e un giorno scelto: { negozio, giorno: 'AAAA-MM-GG' }.
// Va pubblicata con --no-verify-jwt: il controllo di chi chiama lo fa lei.

import { consumoChiamata } from '../_shared/prezzi.ts';
import { regioneDi, regioneMeta } from '../_shared/regioni.ts';
import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import Anthropic from 'npm:@anthropic-ai/sdk';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const MODELLO = 'claude-sonnet-5-5';
const TZ = 'Europe/Rome';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string, status = 400) => reply({ success: false, error }, status);

// ── Date (ora di Roma) ──
const giornoRoma = (d: Date | string) => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ });
const oraRoma = (d: string) => Number(new Date(d).toLocaleString('it-IT', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }));
const piuGiorni = (g: string, n: number) => new Date(Date.parse(`${g}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const settimana = (g: string) => (new Date(`${g}T12:00:00Z`).getUTCDay() + 6) % 7;   // 0 = lunedì
const tondo = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

// ── Sesso stimato dal nome (solo per il profilo: è una stima e lo dice la pagina) ──
const MASCHI_A = new Set(['andrea', 'luca', 'nicola', 'mattia', 'elia', 'tobia', 'enea', 'battista', 'gianluca', 'joshua', 'isaia', 'geremia', 'zaccaria', 'mustafa', 'akira', 'sasha', 'ilya', 'nikita', 'kosta']);
const FEMMINE = new Set(['irene', 'beatrice', 'alice', 'adele', 'rachele', 'noemi', 'agnese', 'matilde', 'clarice', 'eleonore', 'ester', 'isabel', 'margherite', 'carmen', 'miriam', 'ruth', 'nicole', 'michelle', 'rebecca', 'desiree', 'chloe', 'zoe', 'lucrezia', 'ludovica', 'aurora', 'jennifer', 'sharon', 'karin', 'ingrid', 'astrid', 'yasmin', 'jasmine', 'naomi', 'suelen', 'ines', 'agnes', 'vivien', 'elisabeth', 'maribel', 'mabel', 'giuditta', 'consuelo', 'marilyn', 'kim', 'denise']);
const MASCHI = new Set(['daniele', 'michele', 'gabriele', 'simone', 'emanuele', 'raffaele', 'samuele', 'davide', 'giuseppe', 'salvatore', 'cesare', 'ettore', 'achille', 'ercole', 'oreste', 'dante', 'giovanni', 'luigi', 'gianni', 'dani', 'ivan', 'christian', 'cristian', 'kevin', 'thomas', 'tommaso', 'manuel', 'samuel', 'daniel', 'gabriel', 'michael', 'david', 'jacopo', 'filippo', 'federico', 'pietro', 'nathan', 'jonathan', 'ruben', 'ismaele', 'pasquale', 'natale', 'amedeo', 'fabien', 'yuri', 'omar', 'karim', 'ahmed', 'mohamed', 'ali', 'leon', 'noel', 'axel', 'alex', 'max', 'eric', 'erik', 'denis', 'dennis', 'joel', 'luis', 'jose', 'juan', 'carlos', 'marc', 'mark', 'jack', 'nick', 'patrick', 'kristian']);
function sessoNome(nome: string | null | undefined): 'f' | 'm' | null {
  const n = String(nome || '').trim().split(/\s+/)[0].toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
  if (n.length < 2) return null;
  if (FEMMINE.has(n)) return 'f';
  if (MASCHI.has(n) || MASCHI_A.has(n)) return 'm';
  if (n.endsWith('a')) return 'f';
  if (n.endsWith('o')) return 'm';
  return null;
}

// Taglia o altro (colore, modello) da una parte della variante: «Bianco / L» → Bianco, L
const TAGLIA = /^(xxs|xs|s|m|l|xl|xxl|xxxl|[2-5]xl|\d{2}([\/-]\d{2})?|\d{1,2}[-\/]\d{1,2}\s*(anni|mesi)?|taglia unica|unica|tu)$/i;

// Ordini senza visita al sito: l'app che li ha creati, con un nome chiaro
const CANALE_APP: Record<string, string> = { 'Draft Orders': 'Ordini creati a mano', 'Creative System': 'Ordini creati a mano', 'Shop': 'App Shop', 'Facebook & Instagram': 'Negozio Facebook e Instagram' };

// Somme per chiave
class Conta<K = string> {
  m = new Map<K, Row>();
  add(k: K, v: Row) { const x = this.m.get(k) || {}; for (const [c, n] of Object.entries(v)) x[c] = (x[c] || 0) + n; this.m.set(k, x); }
  get(k: K) { return this.m.get(k) || {}; }
  lista(per: string, n = 999) { return [...this.m].map(([k, v]) => ({ k, ...v })).sort((a, b) => (b[per] || 0) - (a[per] || 0)).slice(0, n); }
}

async function tutte(q: () => Row, pagina = 1000): Promise<Row[]> {
  const out: Row[] = [];
  for (let da = 0; ; da += pagina) {
    const { data, error } = await q().range(da, da + pagina - 1);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < pagina) return out;
  }
}

// ── I numeri di un negozio per un giorno ──
async function numeri(db: SupabaseClient, store: Row, giorno: string) {
  const g7 = piuGiorni(giorno, -6), p7 = piuGiorni(giorno, -13), g28 = piuGiorni(giorno, -27), p28 = piuGiorni(giorno, -55);
  const daIso = new Date(Date.parse(`${p28}T00:00:00Z`) - 3 * 3_600_000).toISOString();
  const aIso = new Date(Date.parse(`${piuGiorni(giorno, 1)}T00:00:00Z`)).toISOString();

  const ordini = (await tutte(() => db.from('shopify_orders')
    .select('creato_at, email, cliente, totale, righe, indirizzo, sconti, provenienza, provenienza_letta')
    .eq('store_id', store.id).is('annullato_at', null).gte('creato_at', daIso).lt('creato_at', aIso).order('creato_at')))
    .map(o => ({ ...o, g: giornoRoma(o.creato_at), email: String(o.email || '').trim().toLowerCase() }))
    .filter(o => o.g >= p28 && o.g <= giorno);

  const periodo = (g: string) => g === giorno ? 'g' : g >= g7 ? 's7' : g >= p7 ? 'p7' : g >= g28 ? 'm28' : 'p28';
  // m28 comprende anche s7 e g; s7 comprende g
  const nei = (g: string) => {
    const p = periodo(g);
    if (p === 'g') return ['g', 's7', 'm28'];
    if (p === 's7') return ['s7', 'm28'];
    if (p === 'p7') return ['p7', 'm28'];
    return [p];
  };

  // Clienti già visti prima delle 8 settimane (per «nuovo o di ritorno»)
  const emails = [...new Set(ordini.filter(o => o.g >= g28 && o.email).map(o => o.email))];
  const giaClienti = new Set<string>();
  for (let i = 0; i < emails.length; i += 150) {
    const { data } = await db.from('shopify_orders').select('email').eq('store_id', store.id).lt('creato_at', daIso)
      .in('email', emails.slice(i, i + 150));
    for (const r of data || []) giaClienti.add(String(r.email || '').trim().toLowerCase());
  }
  const primoOrdine = new Map<string, string>();
  for (const o of ordini) if (o.email && !primoOrdine.has(o.email)) primoOrdine.set(o.email, o.creato_at);
  const ritorno = (o: Row) => !!o.email && (giaClienti.has(o.email) || primoOrdine.get(o.email) !== o.creato_at);

  // KPI per periodo
  const kpi: Row = {};
  for (const k of ['g', 's7', 'p7', 'm28', 'p28']) kpi[k] = { ordini: 0, incasso: 0, articoli: 0, nuovi: 0, ritorno: 0 };
  const perGiorno = new Conta<string>();
  for (const o of ordini) {
    const art = (o.righe || []).reduce((s: number, r: Row) => s + (Number(r.qnt) || 1), 0);
    for (const k of nei(o.g)) {
      const x = kpi[k]; x.ordini++; x.incasso += Number(o.totale) || 0; x.articoli += art;
      if (k !== 'p28') ritorno(o) ? x.ritorno++ : x.nuovi++;
    }
    if (o.g >= g28) perGiorno.add(o.g, { ordini: 1, incasso: Number(o.totale) || 0 });
  }
  for (const x of Object.values(kpi) as Row[]) { x.incasso = tondo(x.incasso); x.medio = x.ordini ? tondo(x.incasso / x.ordini) : 0; }
  const serie = Array.from({ length: 28 }, (_, i) => { const d = piuGiorni(g28, i); const v = perGiorno.get(d); return [d, v.ordini || 0, tondo(v.incasso || 0)]; });
  const stessoGiorno = [7, 14, 21, 28].map(n => perGiorno.get(piuGiorni(giorno, -n)));
  const mediaStesso = { ordini: tondo(stessoGiorno.reduce((s, v) => s + (v.ordini || 0), 0) / 4, 1), incasso: tondo(stessoGiorno.reduce((s, v) => s + (v.incasso || 0), 0) / 4) };

  // Catalogo
  const catalogo = await tutte(() => db.from('shopify_prodotti').select('shopify_id, titolo, gruppo, tipo, handle, stato, creato_at, pubblicato_at, immagine, prezzo, scorte').eq('store_id', store.id));
  const perTitolo = new Map(catalogo.map(p => [p.titolo, p]));
  // Ordini vecchi col titolo di prima del cambio nome («Stai serena…» → «Calzini - Stai serena…»): stesso prodotto
  for (const p of catalogo) {
    const nome = String(p.titolo).split(' - ').slice(1).join(' - ').trim();
    if (nome && !perTitolo.has(nome)) perTitolo.set(nome, p);
  }
  const perHandle = new Map(catalogo.filter(p => p.handle).map(p => [p.handle, p]));

  // Prodotti
  const prod = new Conta<string>(), gruppi = new Conta<string>(), taglie = new Conta<string>(), altre = new Conta<string>();
  for (const o of ordini) for (const r of o.righe || []) {
    const q = Number(r.qnt) || 1, imp = Number(r.importo) || 0;
    const t0 = String(r.titolo || '').trim(); if (!t0) continue;
    const t = perTitolo.get(t0)?.titolo || t0;
    const v: Row = {};
    for (const k of nei(o.g)) v[k] = q;
    if (o.g >= g28) v.incasso28 = imp;
    prod.add(t, v);
    gruppi.add(perTitolo.get(t)?.gruppo || t.split(' - ')[0].trim(), v);
    if (o.g >= g28 && r.variante) for (const parte of String(r.variante).split(' / ').map(s => s.trim()).filter(Boolean)) {
      (TAGLIA.test(parte) ? taglie : altre).add(parte.length > 3 && parte === parte.toUpperCase() ? parte[0] + parte.slice(1).toLowerCase() : parte, { n: q });
    }
  }
  const scheda = (x: Row) => {
    const c = perTitolo.get(x.k);
    return { titolo: x.k, gruppo: c?.gruppo || null, immagine: c?.immagine || null, prezzo: c?.prezzo ?? null,
      g: x.g || 0, s7: x.s7 || 0, p7: x.p7 || 0, m28: x.m28 || 0, p28: x.p28 || 0, incasso28: tondo(x.incasso28 || 0) };
  };
  const tuttiProd = prod.lista('m28').map(scheda);
  const crescita = tuttiProd.filter(p => p.s7 >= 3 && p.s7 >= 1.5 * p.p7).sort((a, b) => (b.s7 - b.p7) - (a.s7 - a.p7)).slice(0, 10);
  const calo = tuttiProd.filter(p => p.p7 >= 3 && p.s7 <= 0.6 * p.p7).sort((a, b) => (b.p7 - b.s7) - (a.p7 - a.s7)).slice(0, 10);
  const venduti28 = new Set(tuttiProd.filter(p => p.m28 > 0).map(p => p.titolo));
  const attivi = catalogo.filter(p => p.stato === 'ACTIVE');
  const fermiTutti = attivi.filter(p => !venduti28.has(p.titolo) && (!p.creato_at || giornoRoma(p.creato_at) < g28))
    .map(p => ({ id: p.shopify_id, titolo: p.titolo, gruppo: p.gruppo, immagine: p.immagine, prezzo: p.prezzo, creato: p.creato_at ? giornoRoma(p.creato_at) : null,
                 venduti_prima: prod.get(p.titolo).p28 || 0 }))
    .sort((a, b) => (b.venduti_prima - a.venduti_prima) || String(a.creato).localeCompare(String(b.creato)));
  const nuovi = attivi.filter(p => p.creato_at && giornoRoma(p.creato_at) >= g28)
    .map(p => ({ ...scheda({ k: p.titolo, ...prod.get(p.titolo) }), creato: giornoRoma(p.creato_at) }))
    .sort((a, b) => b.m28 - a.m28);

  // Clienti (28 giorni)
  const o28 = ordini.filter(o => o.g >= g28);
  const prov = new Conta<string>(), reg = new Conta<string>(), canali = new Conta<string>(), canaliG = new Conta<string>(),
    pagine = new Conta<string>(), sconti = new Conta<string>(), prodAdv = new Conta<string>();
  const sesso = { f: 0, m: 0, nd: 0 }, ore = Array(24).fill(0), sett = Array(7).fill(0), art = { '1': 0, '2': 0, '3+': 0 };
  let estero = 0, conProvenienza = 0, ordiniAdv = 0, incassoAdv = 0;
  const perCliente = new Map<string, number>();
  for (const o of o28) {
    const tot = Number(o.totale) || 0;
    const paese = o.indirizzo?.paese;
    if (paese && paese !== 'IT') { estero++; reg.add(`Estero (${paese})`, { ordini: 1, incasso: tot }); }
    else if (o.indirizzo?.provincia) { prov.add(o.indirizzo.provincia, { ordini: 1, incasso: tot }); reg.add(regioneDi(o.indirizzo.provincia) || 'Altro', { ordini: 1, incasso: tot }); }
    const s = sessoNome(o.cliente || o.indirizzo?.nome); sesso[s || 'nd']++;
    ore[oraRoma(o.creato_at)]++; sett[settimana(o.g)]++;
    const n = (o.righe || []).reduce((t: number, r: Row) => t + (Number(r.qnt) || 1), 0);
    art[n >= 3 ? '3+' : n === 2 ? '2' : '1']++;
    if (o.email) perCliente.set(o.email, (perCliente.get(o.email) || 0) + 1);
    const pv = o.provenienza;
    if (o.provenienza_letta) {
      const c = CANALE_APP[pv?.canale] || pv?.canale || 'Non tracciato';
      canali.add(c, { ordini: 1, incasso: tot });
      if (o.g === giorno) canaliG.add(c, { ordini: 1, incasso: tot });
      if (pv?.canale) conProvenienza++;
      const pag = pv?.primo?.pagina || pv?.ultimo?.pagina;
      const handle = pag?.match(/\/products\/([^/?#]+)/)?.[1];
      if (pag) pagine.add(handle ? (perHandle.get(handle)?.titolo || `/products/${handle}`) : pag === '/' ? 'Home' : pag, { ordini: 1 });
      if (pv?.canale === 'ADV Meta' || pv?.canale_ultimo === 'ADV Meta') {
        ordiniAdv++; incassoAdv += tot;
        if (handle) prodAdv.add(perHandle.get(handle)?.titolo || handle, { ordini: 1, incasso: tot });
      }
    }
    for (const c of o.sconti || []) sconti.add(String(c).toUpperCase(), { ordini: 1, incasso: tot });
  }
  const clienti28 = perCliente.size;
  const piuVolte = [...perCliente.values()].filter(n => n >= 2).length;
  const lista2 = (c: Conta, n: number, per = 'ordini') => c.lista(per, n).map(x => [x.k, x.ordini || x.n || 0, tondo(x.incasso || 0)]);

  // ADV Meta
  let adv: Row | null = null;
  const { data: conti } = await db.from('meta_ads_account').select('id, nome, valuta').eq('negozio', store.id);
  if (conti?.length) {
    const ids = conti.map(c => c.id);
    const righe = await tutte(() => db.from('meta_ads_giorni').select('giorno, campagna_id, campagna_nome, ad_id, ad_nome, spesa, impressioni, clic, carrello, acquisti, valore')
      .in('account_id', ids).gte('giorno', g28).lte('giorno', giorno));
    const pub = await tutte(() => db.from('meta_ads_pubblico').select('tipo, chiave, spesa, impressioni, clic, acquisti, valore')
      .in('account_id', ids).gte('giorno', g28).lte('giorno', giorno));
    const { data: camp } = await db.from('meta_ads_campagne').select('id, nome, stato, budget_giorno').in('account_id', ids);
    const statoCamp = new Map((camp || []).map(c => [c.id, c]));
    const tot: Row = { g: {}, s7: {}, m28: {} };
    const perCamp = new Conta<string>(), perAd = new Conta<string>();
    const nomeCamp = new Map<string, string>(), nomeAd = new Map<string, string>();
    for (const r of righe) {
      const v = { spesa: Number(r.spesa) || 0, impressioni: r.impressioni || 0, clic: r.clic || 0, carrello: r.carrello || 0, acquisti: r.acquisti || 0, valore: Number(r.valore) || 0 };
      const pp = r.giorno === giorno ? ['g', 's7', 'm28'] : r.giorno >= g7 ? ['s7', 'm28'] : ['m28'];
      for (const p of pp) for (const [k, n] of Object.entries(v)) tot[p][k] = (tot[p][k] || 0) + n;
      if (r.giorno >= g7) { perCamp.add(r.campagna_id, v); perAd.add(r.ad_id, v); nomeCamp.set(r.campagna_id, r.campagna_nome); nomeAd.set(r.ad_id, r.ad_nome); }
    }
    for (const x of Object.values(tot) as Row[]) { for (const k of Object.keys(x)) x[k] = tondo(x[k]); x.roas = x.spesa ? tondo(x.valore / x.spesa) : null; x.costo_acquisto = x.acquisti ? tondo(x.spesa / x.acquisti) : null; }
    // Ordini di Shopify per campagna (utm_campaign = ID della campagna), 7 giorni
    const ordCamp = new Conta<string>();
    for (const o of ordini.filter(o => o.g >= g7)) {
      const id = o.provenienza?.ultimo?.utm?.campaign || o.provenienza?.primo?.utm?.campaign;
      if (id && /^\d{6,}$/.test(id)) ordCamp.add(id, { ordini: 1, incasso: Number(o.totale) || 0 });
    }
    const pubblico = (tipo: string) => {
      const c = new Conta<string>();
      for (const p of pub.filter(p => p.tipo === tipo)) c.add(tipo === 'regione' ? regioneMeta(p.chiave) : p.chiave,
        { spesa: Number(p.spesa) || 0, impressioni: p.impressioni || 0, clic: p.clic || 0, acquisti: p.acquisti || 0, valore: Number(p.valore) || 0 });
      return c.lista('spesa', 20).map(x => ({ chiave: x.k, spesa: tondo(x.spesa), clic: x.clic, acquisti: x.acquisti, valore: tondo(x.valore), roas: x.spesa ? tondo(x.valore / x.spesa) : null }));
    };
    adv = {
      account: conti.map(c => c.nome), ...tot,
      campagne7: perCamp.lista('spesa', 15).map(x => ({ nome: nomeCamp.get(x.k), stato: statoCamp.get(x.k)?.stato || null,
        budget_giorno: statoCamp.get(x.k)?.budget_giorno ?? null, spesa: tondo(x.spesa), clic: x.clic, acquisti: x.acquisti, valore: tondo(x.valore),
        roas: x.spesa ? tondo(x.valore / x.spesa) : null, ordini_shopify: ordCamp.get(x.k).ordini || 0, incasso_shopify: tondo(ordCamp.get(x.k).incasso || 0) })),
      inserzioni7: perAd.lista('spesa', 10).map(x => ({ nome: nomeAd.get(x.k), spesa: tondo(x.spesa), clic: x.clic, acquisti: x.acquisti, valore: tondo(x.valore), roas: x.spesa ? tondo(x.valore / x.spesa) : null })),
      campagne_attive: (camp || []).filter(c => c.stato === 'ACTIVE').map(c => c.nome),
      eta_sesso: pubblico('eta_sesso'), regioni: pubblico('regione'), piattaforme: pubblico('piattaforma'),
    };
  }

  return {
    giorno, negozio: store.nome,
    periodi: { g: [giorno, giorno], s7: [g7, giorno], p7: [p7, piuGiorni(g7, -1)], m28: [g28, giorno], p28: [p28, piuGiorni(g28, -1)] },
    kpi, media_giorno_28: { ordini: tondo(kpi.m28.ordini / 28, 1), incasso: tondo(kpi.m28.incasso / 28) }, stesso_giorno_4sett: mediaStesso,
    serie,
    prodotti: { top_giorno: tuttiProd.filter(p => p.g).sort((a, b) => b.g - a.g).slice(0, 10), top_28: tuttiProd.slice(0, 15),
      crescita, calo, fermi: fermiTutti.slice(0, 300), fermi_tot: fermiTutti.length, nuovi: nuovi.slice(0, 15),
      catalogo_attivi: attivi.length, venduti_28: venduti28.size },
    gruppi: gruppi.lista('m28', 15).map(x => ({ gruppo: x.k, g: x.g || 0, s7: x.s7 || 0, p7: x.p7 || 0, m28: x.m28 || 0, p28: x.p28 || 0, incasso28: tondo(x.incasso28 || 0) })),
    varianti: { taglie: taglie.lista('n', 12).map(x => [x.k, x.n]), altre: altre.lista('n', 15).map(x => [x.k, x.n]) },
    clienti: { totali: clienti28, nuovi: kpi.m28.nuovi, ritorno: kpi.m28.ritorno, piu_ordini: piuVolte, sesso,
      province: lista2(prov, 15), regioni: lista2(reg, 21), estero, ore, settimana: sett, articoli: art },
    canali: lista2(canali, 12), canali_giorno: lista2(canaliG, 12), con_provenienza: conProvenienza, provenienza_letti: o28.filter(o => o.provenienza_letta).length,
    pagine: lista2(pagine, 12), sconti: lista2(sconti, 10),
    ordini_adv_28: { ordini: ordiniAdv, incasso: tondo(incassoAdv), prodotti: lista2(prodAdv, 10) },
    adv,
  };
}

// ── I consigli di Claude ──

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['sintesi', 'consigli'],
  properties: {
    sintesi: { type: 'string' },
    consigli: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['tipo', 'priorita', 'titolo', 'testo', 'numeri'],
      properties: {
        tipo: { type: 'string', enum: ['nuovo_prodotto', 'prodotto', 'catalogo', 'adv', 'clienti', 'prezzo'] },
        priorita: { type: 'string', enum: ['alta', 'media', 'bassa'] },
        titolo: { type: 'string' },
        testo: { type: 'string' },
        numeri: { type: 'string' },
      } } },
  },
};

const SYSTEM = `Sei l'analista e-commerce di un brand italiano che vende online con Shopify (prodotti stampati e personalizzati: calzini, t-shirt, abbigliamento sportivo, gadget). Ogni notte ricevi i numeri del giorno appena chiuso, delle ultime settimane e, se ci sono, delle pubblicità Meta (Facebook/Instagram). Scrivi per il titolare: vuole capire chi compra e quali prodotti vanno, e creare prodotti nuovi che abbiano buone probabilità di vendere.

Cosa scrivere:
- sintesi: 2-3 frasi sul giorno, confrontato con la media degli ultimi 28 giorni e con lo stesso giorno delle 4 settimane prima. Cosa è cambiato davvero.
- consigli: da 3 a 6, i più utili prima. Ognuno è un'azione concreta che si può fare questa settimana (cosa fare, su quale prodotto, campagna o pubblico). Almeno uno di tipo "nuovo_prodotto": un'idea di prodotto nuovo ricavata da quello che vende (temi, gruppi, taglie, colori, chi compra, da dove arriva). Se ci sono le ADV, almeno uno di tipo "adv" (dove spostare il budget, cosa spegnere, quale prodotto spingere e a quale pubblico).
- numeri: per ogni consiglio, in una riga, i numeri su cui si basa (es. «7 gg: 42 pezzi contro 18 della settimana prima»).

Regole:
- Solo quello che dicono i numeri. Niente consigli generici da manuale ("cura i social", "migliora la SEO") e niente dati inventati.
- Un giorno da solo dice poco: giudica i prodotti sulle settimane (s7 contro p7, m28 contro p28). Se i volumi sono troppo piccoli per concludere, dillo invece di forzare.
- Il sesso dei clienti è stimato dal nome; l'età c'è solo nei dati delle ADV.
- Se "adv" è null le ADV non sono ancora collegate al gestionale: non parlarne e non chiedere di controllare il collegamento; per le pubblicità usa solo "ordini_adv_28" (ordini arrivati dai link delle inserzioni Meta).
- ROAS = valore acquisti / spesa. Sotto 1,5 una campagna di solito perde soldi coi nostri margini; sopra 3 va bene.
- "fermi" sono prodotti attivi nel catalogo senza vendite in 28 giorni: suggerisci cosa farne (rilanciarli, cambiarli, toglierli) solo se ha senso.
- Non ripetere i consigli dei giorni scorsi se nel frattempo non è cambiato niente: se uno resta valido, aggiornalo coi numeri nuovi.
- Si dice "ordine medio" (mai "scontrino medio"). "Stampa Nome" e simili sono aggiunte a un prodotto, non prodotti da spingere da soli.
- Italiano semplice, frasi brevi. Prezzi in euro. Mai citare "T&C Factory".`;

// Numeri senza immagini e campi inutili per Claude (meno token)
// A Claude bastano i primi 40 fermi (la lista intera serve alla pagina per la pulizia del catalogo)
function perClaude(d: Row) {
  const corto = { ...d, prodotti: { ...d.prodotti, fermi: (d.prodotti?.fermi || []).slice(0, 40) } };
  return JSON.stringify(corto, (k, v) => (k === 'immagine' || k === 'id' ? undefined : v));
}

async function consigli(db: SupabaseClient, client: Anthropic, store: Row, d: Row) {
  const { data: prima } = await db.from('brand_report').select('giorno, consigli').eq('store_id', store.id).lt('giorno', d.giorno)
    .order('giorno', { ascending: false }).limit(3);
  const vecchi = (prima || []).map(p => `${p.giorno}: ${(p.consigli || []).map((c: Row) => c.titolo).join(' · ')}`).join('\n');
  const testo = `Negozio: ${store.nome}\nGiorno: ${d.giorno}\n\nConsigli dati nei giorni scorsi:\n${vecchi || '(nessuno)'}\n\nNumeri (g = il giorno, s7 = ultimi 7 giorni, p7 = i 7 prima, m28 = ultimi 28, p28 = i 28 prima; incasso in euro IVA compresa):\n${perClaude(d)}`;
  const res = await client.beta.messages.create({
    model: MODELLO,
    max_tokens: 8000,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: testo }],
  } as Anthropic.Beta.MessageCreateParamsNonStreaming);
  const uso = consumoChiamata(res.model || MODELLO, res.usage, MODELLO);
  await db.from('claude_consumi').insert({ ...uso, categoria: 'Report brand', utente: 'automatico', dettaglio: `${store.nome} ${d.giorno}` });
  if (res.stop_reason === 'refusal') throw new Error('Il modello ha rifiutato');
  if (res.stop_reason === 'max_tokens') throw new Error('Risposta del modello troncata');
  const out = JSON.parse(res.content.flatMap(b => b.type === 'text' ? [b.text] : []).join(''));
  const pulito = (s: string) => String(s || '').replace(/T&C Factory|TC Factory/gi, '').trim();
  return {
    sintesi: pulito(out.sintesi),
    consigli: (out.consigli || []).map((c: Row) => ({ ...c, titolo: pulito(c.titolo), testo: pulito(c.testo), numeri: pulito(c.numeri) })),
  };
}

async function unNegozio(db: SupabaseClient, client: Anthropic | null, store: Row, giorno: string) {
  const d = await numeri(db, store, giorno);
  let c: Row = { sintesi: null, consigli: [] }, errore: string | null = null;
  if (!d.kpi.m28.ordini) errore = 'Nessun ordine nelle ultime 4 settimane: niente consigli';
  else if (!client) errore = 'Manca ANTHROPIC_API_KEY: niente consigli';
  else {
    try { c = await consigli(db, client, store, d); }
    catch (e) { errore = `Consigli non scritti: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500); }
  }
  const { error } = await db.from('brand_report').upsert({
    store_id: store.id, giorno, dati: d, consigli: c.consigli, sintesi: c.sintesi, modello: c.consigli.length ? MODELLO : null,
    errore, creato_at: new Date().toISOString(),
  }, { onConflict: 'store_id,giorno' });
  if (error) throw new Error(`Salvataggio: ${error.message}`);
  return { negozio: store.nome, ordini: d.kpi.g.ordini, consigli: c.consigli.length, errore };
}

// ── Ingresso ──

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Metodo non consentito', 405);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });

  const syncKey = Deno.env.get('SHOPIFY_SYNC_KEY');
  const fromCron = !!syncKey && req.headers.get('x-sync-key') === syncKey;
  if (!fromCron) {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!jwt) return fail('Non autorizzato', 401);
    const { data: caller } = await db.auth.getUser(jwt);
    if (!caller?.user) return fail('Non autorizzato', 401);
    const { data: me } = await db.from('app_users').select('is_admin').eq('auth_id', caller.user.id).maybeSingle();
    if (!me?.is_admin) return fail('Solo gli admin', 403);
  }

  const body = await req.json().catch(() => ({}));
  const ieri = piuGiorni(giornoRoma(new Date()), -1);
  const giorno = /^\d{4}-\d{2}-\d{2}$/.test(body.giorno || '') ? body.giorno : ieri;
  if (giorno > ieri) return fail('Il report si fa solo su un giorno già chiuso');

  let q = db.from('shopify_stores').select('id, nome').eq('attivo', true);
  if (body.negozio) q = q.eq('id', body.negozio);
  const { data: negozi, error } = await q;
  if (error) return fail(error.message, 500);
  if (!negozi?.length) return fail('Nessun negozio');

  const key = Deno.env.get('ANTHROPIC_API_KEY');
  const client = key ? new Anthropic({ apiKey: key }) : null;
  const inizio = new Date().toISOString();
  const esiti = await Promise.all(negozi.map(s => unNegozio(db, client, s, giorno)
    .catch(e => ({ negozio: s.nome, errore: e instanceof Error ? e.message : String(e) }))));
  const ko = esiti.filter((e: Row) => e.errore && !('consigli' in e));
  await db.from('automazione_esecuzioni').insert({
    nome: 'brand-report', at: inizio, giorno, fine: new Date().toISOString(), stato: ko.length ? 'errore' : 'ok',
    riepilogo: { giorno, esiti }, output: JSON.stringify(esiti).slice(0, 5000),
  }).then(() => {}, () => {});
  return reply({ success: true, giorno, esiti });
});
