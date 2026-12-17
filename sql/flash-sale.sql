-- ════════════════════════════════════════════════════════
-- Flash Sale: i calzini già stampati del foglio «Tutti i calzini» (sql/fogli-quantita.sql) in vendita su
-- Ciucciami a prezzo fisso, con le scorte uguali nei due sensi (richiesta utente 2026-12-17).
--
-- Ogni minuto la funzione flash-sale:
--   • crea su Shopify il prodotto di ogni calzino con almeno un pezzo (mai quelli a zero);
--   • toglie dal foglio i pezzi venduti su Shopify (e rimette quelli degli ordini annullati);
--   • porta su Shopify i numeri cambiati nel foglio.
-- base = quantità su cui foglio e Shopify erano d'accordo l'ultima volta: da lì si capisce chi dei due è cambiato.
-- invio = scrittura su Shopify partita e non ancora confermata: si ripete con la stessa chiave, mai due volte.
-- flash_sale_negozi.attivo = false ferma tutto. Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists flash_sale_negozi (
  store_id      text primary key references shopify_stores(id),
  attivo        boolean not null default false,
  prezzo        numeric(10, 2) not null,
  occupato_fino timestamptz not null default 'epoch',   -- un giro alla volta
  sconti_at     timestamptz,                             -- ultima volta che i codici sono stati controllati
  ultimo_ok_at  timestamptz,
  ultimo_errore text,
  avvisato_at   timestamptz
);
insert into flash_sale_negozi (store_id, prezzo) values ('ciucciamilcalzino', 9.90) on conflict (store_id) do nothing;

create table if not exists flash_sale_prodotti (
  store_id   text not null references flash_sale_negozi(store_id),
  handle     text not null,                -- calzino originale (h del foglio)
  product_id text not null,                -- prodotto Flash Sale
  pronto     boolean not null default false,
  nascosto   boolean not null default false,   -- messo in bozza da noi perché finito
  creato_at  timestamptz not null default now(),
  primary key (store_id, handle)
);

create table if not exists flash_sale_varianti (
  store_id          text not null,
  handle            text not null,
  taglia            text not null,
  inventory_item_id text not null unique,
  base              int not null,
  invio             jsonb,                  -- {chiave, da, a}
  primary key (store_id, handle, taglia),
  foreign key (store_id, handle) references flash_sale_prodotti(store_id, handle) on delete cascade
);

-- Com'erano i codici sconto prima di toglierli dalla Flash Sale, per poter tornare indietro
create table if not exists flash_sale_sconti (
  discount_id text primary key,
  store_id    text not null,
  titolo      text,
  prima       jsonb not null,
  at          timestamptz not null default now()
);

alter table flash_sale_negozi enable row level security;      -- nessuna policy: solo la funzione
alter table flash_sale_prodotti enable row level security;
alter table flash_sale_varianti enable row level security;
alter table flash_sale_sconti enable row level security;
revoke all on flash_sale_negozi, flash_sale_prodotti, flash_sale_varianti, flash_sale_sconti from anon, authenticated;

-- Prende il turno; false se un altro giro è ancora in corso o se è spento
create or replace function _tc_flash_turno(p_store text) returns boolean
language sql security definer set search_path = public as $$
  with t as (update flash_sale_negozi set occupato_fino = now() + interval '160 seconds'
              where store_id = p_store and attivo and occupato_fino < now() returning 1)
  select exists (select 1 from t);
$$;

-- Riporta nel foglio quello che è cambiato su Shopify dall'ultimo accordo. Foglio e base cambiano insieme.
-- Torna la quantità del foglio, da portare su Shopify se è diversa da p_letto.
create or replace function _tc_flash_letto(p_store text, p_handle text, p_taglia text, p_letto int) returns int
language plpgsql security definer set search_path = public as $$
declare f fogli_quantita; v_base int; v_q int;
begin
  select * into f from fogli_quantita where negozio = p_store and attivo order by creato_at limit 1 for update;
  if not found then return null; end if;
  select base into v_base from flash_sale_varianti
   where store_id = p_store and handle = p_handle and taglia = p_taglia for update;
  if not found then return null; end if;
  v_q := coalesce((f.quantita->p_handle->>p_taglia)::int, 0);
  if p_letto <> v_base then
    v_q := greatest(0, v_q + p_letto - v_base);
    update fogli_quantita
       set quantita = jsonb_set(quantita, array[p_handle], coalesce(quantita->p_handle, '{}'::jsonb) || jsonb_build_object(p_taglia, v_q)),
           aggiornato_at = now()
     where id = f.id;
    update flash_sale_varianti set base = p_letto where store_id = p_store and handle = p_handle and taglia = p_taglia;
  end if;
  return v_q;
end; $$;

-- Fine giro: libera il turno; se non va da 15 minuti avvisa gli admin (una volta ogni 12 ore)
create or replace function _tc_flash_fine(p_store text, p_errore text) returns void
language plpgsql security definer set search_path = public as $$
declare n flash_sale_negozi;
begin
  update flash_sale_negozi
     set occupato_fino = 'epoch', ultimo_errore = left(p_errore, 1000),
         ultimo_ok_at = case when p_errore is null then now() else coalesce(ultimo_ok_at, now()) end
   where store_id = p_store returning * into n;
  if p_errore is not null and n.ultimo_ok_at < now() - interval '15 minutes'
     and coalesce(n.avvisato_at, 'epoch') < now() - interval '12 hours' then
    update flash_sale_negozi set avvisato_at = now() where store_id = p_store;
    insert into messages (mittente, destinatario, testo)
    select 'claude', u.nickname, 'Flash Sale: le scorte tra il foglio e Shopify non si aggiornano da almeno 15 minuti.' || E'\n' || left(p_errore, 400)
      from app_users u where u.is_admin and u.nickname <> 'claude'
       and exists (select 1 from app_users c where c.nickname = 'claude');
  end if;
end; $$;

create or replace function _tc_flash_sale_call() returns void
language plpgsql security definer set search_path = public as $$
declare v_key text;
begin
  if not exists (select 1 from flash_sale_negozi where attivo) then return; end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'shopify_sync_key';
  if v_key is null then return; end if;
  perform net.http_post(
    url     := 'https://gdtlpyowpbwetnovxget.supabase.co/functions/v1/flash-sale',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-key', v_key),
    body    := '{}'::jsonb, timeout_milliseconds := 150000);
end; $$;

revoke all on function _tc_flash_turno(text), _tc_flash_letto(text, text, text, int), _tc_flash_fine(text, text), _tc_flash_sale_call()
  from public, anon, authenticated;
grant execute on function _tc_flash_turno(text), _tc_flash_letto(text, text, text, int), _tc_flash_fine(text, text) to service_role;

select cron.schedule('flash-sale', '* * * * *', 'select _tc_flash_sale_call()');
