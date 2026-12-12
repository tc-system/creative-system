// T&C Factory — Chiamata GraphQL Admin a un negozio, con un secondo tentativo a token nuovo se Shopify
// nega il permesso (dopo aver aggiunto un permesso all'app il token salvato ha ancora quelli vecchi).

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { API_VERSION, getToken, type Store } from './shopify.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export class PermessoMancante extends Error {}

export async function gqlNegozio(db: SupabaseClient, store: Store, query: string, variables: Row = {}, permesso = ''): Promise<Row> {
  for (let tentativo = 0; tentativo < 2; tentativo++) {
    const token = await getToken(db, store);
    const res = await fetch(`https://${store.dominio}/admin/api/${API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
    });
    const text = await res.text();
    let json: Row = {};
    try { json = JSON.parse(text); } catch { /* sotto */ }
    const negato = res.status === 403 || (json.errors || []).some((e: Row) => e?.extensions?.code === 'ACCESS_DENIED');
    if (negato) {
      if (tentativo === 0) { await db.from('shopify_tokens').delete().eq('store_id', store.id); continue; }
      throw new PermessoMancante(`L'app del gestionale su ${store.nome} non ha il permesso${permesso ? ` ${permesso}` : ''}: va aggiunto nella configurazione dell'app su Shopify`);
    }
    if (!res.ok) throw new Error(`Shopify ${res.status}: ${text.slice(0, 200)}`);
    if (json.errors?.length) throw new Error(`Shopify: ${json.errors.map((e: Row) => e.message).join('; ').slice(0, 300)}`);
    return json.data;
  }
  throw new Error('Shopify non risponde');
}
