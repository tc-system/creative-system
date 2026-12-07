-- DTF e bozze caricati dal gestionale (richiesta Riccardo 2026-12-07). Si può rieseguire.
-- Tasto DTF rosso nella lista ordini (ordine col DTF ma senza file) → scheda "Carica DTF" (js/dtf-carica.js):
-- i file col nome giusto (cliente-descrizione-<N>pz) vanno nel bucket privato dtf-caricati e qui una riga per file.
-- Il Mac mini (automazioni/dtf-cartella/dtf_cartella.py, ogni minuto) li scarica in
-- DATI/DTF/1. Stampa/1. Stampare/<cartella> (cartella = cliente-descrizione) tramite la funzione file-mattino,
-- segna l'esito e toglie il file dal bucket. I metri sono già sull'ordine (dtf_items) dal gestionale.

create table if not exists public.dtf_caricamenti (
  id          uuid primary key default gen_random_uuid(),
  order_id    text not null,
  cartella    text not null,
  file        text not null,
  percorso    text not null,        -- nel bucket dtf-caricati
  peso        bigint,
  esito       text not null default 'attesa' check (esito in ('attesa', 'copiato', 'errore')),
  errore      text,
  dest        text,                 -- percorso in 1. Stampare dopo la copia
  created_by  text,
  created_at  timestamptz not null default now(),
  copiato_at  timestamptz
);
create index if not exists dtf_caricamenti_order on public.dtf_caricamenti (order_id);
create index if not exists dtf_caricamenti_attesa on public.dtf_caricamenti (created_at) where esito = 'attesa';

alter table public.dtf_caricamenti enable row level security;
drop policy if exists dtf_caricamenti_legge on public.dtf_caricamenti;
create policy dtf_caricamenti_legge on public.dtf_caricamenti for select to authenticated using (app_is_staff());
drop policy if exists dtf_caricamenti_scrive on public.dtf_caricamenti;
create policy dtf_caricamenti_scrive on public.dtf_caricamenti for insert to authenticated with check (app_is_staff() and esito = 'attesa');
grant select, insert on public.dtf_caricamenti to authenticated;

-- Bozze caricate dal popup «Cosa manca» della lista ordini (js/ordine-manca.js, 2026-12-07)
-- Stessa coda dei DTF caricati (sql/dtf-caricati.sql) con tipo = 'bozza': cartella = percorso dentro DATI
-- suggerito dal giro delle bozze (ordini_bozze_stato.cartella o .suggerito, es. "Clienti/N/Nets Service/2026"),
-- file = nome da dare al PDF (ordini_bozze_stato.nome_file, es. "NETS SERVICE bozza.pdf").
-- Il Mac mini (dtf_cartella.py) lo copia lì; bozze_nas.py lo trova al giro dopo e l'ordine ha la bozza.
alter table public.dtf_caricamenti add column if not exists tipo text not null default 'dtf';
alter table public.dtf_caricamenti drop constraint if exists dtf_caricamenti_tipo_check;
alter table public.dtf_caricamenti add constraint dtf_caricamenti_tipo_check check (tipo in ('dtf', 'bozza'));
-- Le cartelle delle bozze non sono cartelle di 1. Stampare: fuori dalla mappa cartella → ordine del Mac mini
create or replace function public._tc_dtf_caricati_mappa()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(c.cartella, c.order_id), '{}'::jsonb) from (
    select distinct on (cartella) cartella, order_id from dtf_caricamenti where tipo = 'dtf' order by cartella, created_at desc) c;
$$;

-- Bucket privato, senza limite di peso (i TIF dei DTF pesano anche centinaia di MB)
insert into storage.buckets (id, name, public, file_size_limit)
values ('dtf-caricati', 'dtf-caricati', false, null)
on conflict (id) do update set public = false, file_size_limit = null;

drop policy if exists "DTF caricati: lo staff carica" on storage.objects;
create policy "DTF caricati: lo staff carica" on storage.objects for insert to authenticated
  with check (bucket_id = 'dtf-caricati' and app_is_staff());
drop policy if exists "DTF caricati: lo staff legge" on storage.objects;
create policy "DTF caricati: lo staff legge" on storage.objects for select to authenticated
  using (bucket_id = 'dtf-caricati' and app_is_staff());
drop policy if exists "DTF caricati: lo staff toglie" on storage.objects;
create policy "DTF caricati: lo staff toglie" on storage.objects for delete to authenticated
  using (bucket_id = 'dtf-caricati' and app_is_staff());

-- Per il Mac mini: le cartelle create dai caricamenti sono dell'ordine che le ha caricate
-- (servono quando due ordini hanno lo stesso nome: vedi proprietario() in dtf_cartella.py)
create or replace function public.tc_dtf_cartella_dati(p_chiave text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare v_lista jsonb := _tc_dtf_lista();
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  return jsonb_build_object('success', true,
    'lista', v_lista,
    'richiesta', (select value from app_settings where key = 'dtf_numera_richiesta'),
    'roll_cm', (select value from app_settings where key = 'dtf_roll_cm'),
    'margin_cm', (select value from app_settings where key = 'dtf_margin_cm'),
    'ct_clienti', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.nome))
       from dtf_clients c where coalesce(c.drive_url, '') <> ''), '[]'::jsonb),
    'prepara_modo', coalesce((select value #>> '{}' from app_settings where key = 'dtf_prepara_modo'), 'prova'),
    'da_preparare', _tc_dtf_da_preparare(),
    'preparati', coalesce((select jsonb_object_agg(regexp_replace(p.cartella, '^.*/', ''), p.order_id)
       from dtf_preparati p where p.esito = 'copiato' and p.cartella is not null), '{}'::jsonb)
      || _tc_dtf_caricati_mappa(),
    'approvati', coalesce((select jsonb_agg(jsonb_build_object('id', p.order_id, 'nome', o.nome, 'files', p.approvati))
       from dtf_preparati p join orders o on o.id = p.order_id where p.esito = 'approvato' and o.deleted_at is null), '[]'::jsonb),
    'items', coalesce((select jsonb_object_agg(o.id, coalesce(o.dtf_items, '[]'::jsonb))
       from orders o where o.deleted_at is null
        and o.id in (select x->>'id' from jsonb_array_elements(v_lista) x)), '{}'::jsonb),
    'tiff_richieste', coalesce((select value from app_settings where key = 'dtf_tiff_richieste'), '{}'::jsonb),
    -- Fatto dalla coda DTF-STAMPA: cartelle da spostare in 00-Stampato (o <cliente>/stampato per il conto terzi)
    'stampato_richieste', coalesce((select value from app_settings where key = 'dtf_stampato_richieste'), '{}'::jsonb),
    -- per il percorso dove salvare i file pronti: cliente dell'ordine e cartella da cui l'automazione ha preso i file
    'clienti', coalesce((select jsonb_object_agg(o.id, nullif(trim(concat_ws(' ', nullif(c.ragione_sociale, ''),
         case when coalesce(c.ragione_sociale, '') = '' then concat_ws(' ', c.nome, c.cognome) end)), ''))
       from orders o join clients c on c.id = o.client_id where o.deleted_at is null
        and o.id in (select x->>'id' from jsonb_array_elements(v_lista) x)), '{}'::jsonb),
    'sorgenti', coalesce((select jsonb_object_agg(p.order_id, p.sorgente) from dtf_preparati p
       where p.sorgente is not null and p.order_id in (select x->>'id' from jsonb_array_elements(v_lista) x)), '{}'::jsonb));
end;
$function$;
