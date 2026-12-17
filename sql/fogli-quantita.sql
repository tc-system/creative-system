-- ════════════════════════════════════════════════════════
-- Fogli quantità: elenco di grafiche con le quantità per taglia (XS, S, M, L, XL),
-- da compilare anche da chi non ha un account, con un link personale:
--   https://cs.pngs.it/quantita#<codice>
--
-- • Tabella non leggibile da nessuno: si passa solo dalle due funzioni qui sotto,
--   che rispondono solo a chi ha il codice giusto.
-- • Chi ha il link può leggere e cambiare SOLO le quantità di quel foglio.
-- • attivo = false spegne il link.
-- Elenco delle grafiche e codice stanno solo nel database (il repository è pubblico).
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists fogli_quantita (
  id            uuid primary key default gen_random_uuid(),
  codice        text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
  nome          text not null,
  grafiche      jsonb not null default '[]',   -- [{h: codice prodotto, n: nome, i: immagine}] in ordine
  quantita      jsonb not null default '{}',   -- {h: {S: 1, XL: 3}}
  attivo        boolean not null default true,
  creato_at     timestamptz not null default now(),
  aggiornato_at timestamptz not null default now()
);

alter table fogli_quantita enable row level security;   -- nessuna policy: accesso diretto negato
revoke all on fogli_quantita from anon, authenticated;

create or replace function tc_quantita_leggi(p_codice text, p_solo_quantita boolean default false)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare f fogli_quantita;
begin
  select * into f from fogli_quantita where codice = p_codice and attivo;
  if not found then return jsonb_build_object('ok', false); end if;
  if p_solo_quantita then return jsonb_build_object('ok', true, 'quantita', f.quantita); end if;
  return jsonb_build_object('ok', true, 'nome', f.nome, 'grafiche', f.grafiche, 'quantita', f.quantita);
end; $$;

-- p_modifiche: solo le caselle cambiate, {h: {S: 5, M: 0}}; così due persone insieme non si cancellano i numeri
create or replace function tc_quantita_salva(p_codice text, p_modifiche jsonb)
returns jsonb security definer set search_path = public language plpgsql as $$
declare
  f fogli_quantita;
  q jsonb;
  r record;
begin
  select * into f from fogli_quantita where codice = p_codice and attivo for update;
  if not found then return jsonb_build_object('ok', false); end if;
  if jsonb_typeof(p_modifiche) is distinct from 'object' or length(p_modifiche::text) > 60000 then
    raise exception 'Modifiche non valide';
  end if;
  q := f.quantita;
  for r in
    select m.key as h, t.key as taglia, t.value as v
      from jsonb_each(p_modifiche) m
      cross join lateral jsonb_each(case when jsonb_typeof(m.value) = 'object' then m.value else '{}'::jsonb end) t
     where t.key in ('XS', 'S', 'M', 'L', 'XL')
       and t.value::text ~ '^[0-9]{1,5}$'
       and exists (select 1 from jsonb_array_elements(f.grafiche) g where g->>'h' = m.key)
  loop
    q := jsonb_set(q, array[r.h], coalesce(q->r.h, '{}'::jsonb) || jsonb_build_object(r.taglia, r.v));
  end loop;
  update fogli_quantita set quantita = q, aggiornato_at = now() where id = f.id;
  return jsonb_build_object('ok', true, 'quantita', q);
end; $$;

revoke all on function tc_quantita_leggi(text, boolean), tc_quantita_salva(text, jsonb) from public;
grant execute on function tc_quantita_leggi(text, boolean), tc_quantita_salva(text, jsonb) to anon, authenticated;

-- Gestionale (Scorte → Tutti i calzini): il codice del foglio, solo a chi ha un account
create or replace function tc_quantita_codice()
returns text security definer set search_path = public language sql stable as $$
  select codice from fogli_quantita where attivo and app_is_staff() order by creato_at limit 1;
$$;
revoke all on function tc_quantita_codice() from public, anon;
grant execute on function tc_quantita_codice() to authenticated;
