// T&C Factory — Qapla' (la piattaforma che segue le spedizioni dei negozi): lettura di una spedizione
//
// Una chiave API privata per canale, nei secret QAPLA_KEY_CIC/BJ/BFL/AS. Si cerca per numero di
// tracking (per riferimento alcuni ordini vecchi non si trovano). Qapla' segue anche le rietichettature
// di GLS: hasNewTrackingNumber / newTrackingNumber. Limite: 150 richieste al minuto per chiave.
// API 1.3, deprecate dal 30/04/2027: da passare alla v2 prima.

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const CHIAVI: Record<string, string> = { ciucciamilcalzino: 'CIC', bienjugado: 'BJ', boxfactorylab: 'BFL', asteroidi: 'AS' };
const chiave = (storeId: string) => CHIAVI[storeId] ? Deno.env.get(`QAPLA_KEY_${CHIAVI[storeId]}`) || '' : '';

export type EventoQapla = { at: string; luogo: string; stato: string; nota: string };
export type Qapla = {
  tracking: string; nuovo_tracking: string | null; stato: string | null; stato_qapla: string | null;
  quando: string | null; consegnata: boolean; eventi: EventoQapla[]; letto_at: string;
};

// "11/12/26 16:03" (ora italiana) → ISO
function dataIso(d: unknown, iso?: unknown): string {
  if (iso && !isNaN(Date.parse(String(iso)))) return new Date(String(iso)).toISOString();
  const m = String(d || '').match(/^(\d{2})\/(\d{2})\/(\d{2,4}) (\d{2}):(\d{2})/);
  if (!m) return '';
  const anno = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${anno}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00+01:00`;
}

// null se il negozio non ha la chiave o Qapla' non ha la spedizione
export async function leggiQapla(storeId: string, tracking: string): Promise<Qapla | null> {
  const key = chiave(storeId);
  if (!key || !tracking) return null;
  const url = `https://api.qapla.it/1.3/getShipment/?apiKey=${encodeURIComponent(key)}&trackingNumber=${encodeURIComponent(tracking)}&data=history`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  const g = (await res.json())?.getShipment;
  const sh: Row | undefined = (g?.shipments || []).find((x: Row) => !x.isDeleted) || g?.shipments?.[0];
  if (!sh) return null;
  const nuovo = [sh.newTrackingNumber, sh.hasNewTrackingNumber ? sh.trueTrackingNumber : null]
    .map(x => String(x || '').trim()).find(x => x && x !== tracking) || null;
  return {
    tracking: sh.trackingNumber || tracking,
    nuovo_tracking: nuovo,
    stato: sh.status?.status || null,
    stato_qapla: sh.status?.qaplaStatus?.status || null,
    quando: dataIso(sh.status?.date, sh.status?.dateISO) || null,
    consegnata: !!sh.isDelivered,
    // Dal più recente, come lo storico GLS
    eventi: (sh.trackingHistory || []).map((h: Row) => ({ at: dataIso(h.date, h.dateISO), luogo: h.place || '', stato: String(h.status || '').replace(/\.$/, ''), nota: '' }))
      .filter((e: EventoQapla) => e.at && e.stato).sort((a: EventoQapla, b: EventoQapla) => b.at.localeCompare(a.at)),
    letto_at: new Date().toISOString(),
  };
}

// Riassunto per il task e per il cervello (senza lo storico intero)
export const qaplaBreve = (q: Qapla | Row | null) => q ? {
  stato: q.stato, stato_qapla: q.stato_qapla, quando: q.quando, consegnata: q.consegnata,
  ...(q.nuovo_tracking ? { nuovo_tracking: q.nuovo_tracking } : {}), letto_at: q.letto_at,
} : null;
