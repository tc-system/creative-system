// T&C Factory — Corrispettivi di Live Printing da Stripe
//
// { mese: 'AAAA-MM-01' } → { success, righe: [{ giorno, importo, ordini }] }
// Somma i pagamenti riusciti del giorno (ora italiana); restano fuori quelli rimborsati del tutto,
// come per i negozi Shopify. Solo euro.
// Chiave nel secret STRIPE_SECRET_KEY_LIVEPRINTING (meglio una chiave limitata: Charges in sola lettura).
// La chiama chi vede i Corrispettivi: il permesso lo controlla tc_corrispettivi col token di chi chiama.
// Va pubblicata con --no-verify-jwt.

import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

// Mezzanotte italiana di un giorno, in secondi Unix
function mezzanotteRoma(anno: number, mese: number, giorno: number) {
  const utc = Date.UTC(anno, mese - 1, giorno);
  const ora = Number(new Date(utc).toLocaleString('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hour12: false }));
  return utc / 1000 - ora * 3600;
}
const giornoRoma = (sec: number) => new Date(sec * 1000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { mese } = await req.json().catch(() => ({}));
    if (!/^\d{4}-\d{2}-01$/.test(mese || '')) return reply({ success: false, error: 'Mese non valido' }, 400);

    const utente = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') || '' } } });
    const { data: perm } = await utente.rpc('tc_corrispettivi', { p_mese: mese });
    if (!perm?.success) return reply({ success: false, error: 'Non autorizzato' }, 403);

    const chiave = Deno.env.get('STRIPE_SECRET_KEY_LIVEPRINTING') || Deno.env.get('STRIPE_SECRET_KEY_LIVEPRINTIN');  // il secret è stato salvato anche senza la G
    if (!chiave) return reply({ success: false, error: 'Stripe non collegato' });

    const [a, m] = mese.split('-').map(Number);
    const da = mezzanotteRoma(a, m, 1);
    const a2 = m === 12 ? a + 1 : a, m2 = m === 12 ? 1 : m + 1;
    const fino = mezzanotteRoma(a2, m2, 1);

    const giorni: Record<string, { importo: number; ordini: number }> = {};
    let dopo = '';
    for (let pagina = 0; pagina < 100; pagina++) {
      const q = new URLSearchParams({ limit: '100', 'created[gte]': String(da), 'created[lt]': String(fino) });
      if (dopo) q.set('starting_after', dopo);
      const res = await fetch(`https://api.stripe.com/v1/charges?${q}`, { headers: { Authorization: `Bearer ${chiave}` } });
      const j = await res.json();
      if (!res.ok) return reply({ success: false, error: `Stripe: ${j?.error?.message || res.status}` });
      for (const c of j.data || []) {
        if (c.status !== 'succeeded' || c.refunded || c.currency !== 'eur') continue;
        const g = (giorni[giornoRoma(c.created)] ||= { importo: 0, ordini: 0 });
        g.importo += c.amount / 100;
        g.ordini += 1;
      }
      if (!j.has_more || !j.data?.length) break;
      dopo = j.data[j.data.length - 1].id;
    }
    return reply({ success: true, righe: Object.entries(giorni).map(([giorno, v]) => ({ giorno, importo: Math.round(v.importo * 100) / 100, ordini: v.ordini })) });
  } catch (e) {
    return reply({ success: false, error: String((e as Error)?.message || e) }, 500);
  }
});
