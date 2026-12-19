-- ════════════════════════════════════════════════════════
-- Giro del mattino e scorte dei calzini (richiesta utente 2026-12-19).
--
-- Il giro delle 5 riscontra i calzini degli ordini col foglio «Tutti i calzini» (sql/fogli-quantita.sql):
-- quelli che ci sono già stampati non vanno nei file di stampa, si prendono dalla scorta e si tolgono dal foglio.
-- Gli ordini con calzini dalla scorta o della Flash Sale hanno un DDT a parte («Ciucciami - Flash Sale e scorte DDT.pdf»),
-- con accanto il PDF dei soli calzini da stampare di quegli ordini.
--
-- mattino_scorte_prese: cosa il giro ha preso dalla scorta, ordine per ordine. Un ordine si scala UNA volta sola:
-- se ripassa (tag non messo, rigenerazione) si riusano le stesse righe e il foglio non si tocca.
-- La tabella non è leggibile da nessuno: solo dalle funzioni con la chiave del giro. Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists mattino_scorte_prese (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  giorno  date not null,
  negozio text not null,
  ordine  text not null,      -- nome Shopify, es. CIC-9245
  handle  text not null,      -- h del foglio
  taglia  text not null,      -- XS, S, M, L, XL
  pezzi   int not null check (pezzi > 0)
);
create index if not exists mattino_scorte_prese_ordine on mattino_scorte_prese (negozio, ordine);
alter table mattino_scorte_prese enable row level security;   -- nessuna policy
revoke all on mattino_scorte_prese from anon, authenticated;

-- Quantità del foglio del negozio e quello che è già stato preso per questi ordini
create or replace function tc_mattino_scorte(p_chiave text, p_negozio text, p_ordini text[])
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare f fogli_quantita;
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  select * into f from fogli_quantita where negozio = p_negozio and attivo order by creato_at limit 1;
  if not found then return jsonb_build_object('success', true, 'quantita', null, 'prese', '[]'::jsonb); end if;
  return jsonb_build_object('success', true, 'quantita', f.quantita,
    'prese', coalesce((select jsonb_agg(jsonb_build_object('ordine', ordine, 'h', handle, 't', taglia, 'n', pezzi) order by id)
                         from mattino_scorte_prese where negozio = p_negozio and ordine = any(p_ordini)), '[]'::jsonb));
end; $$;

-- Toglie dal foglio i pezzi presi: p_prese = [{ordine, h, t, n}]. Gli ordini già scalati in passato si saltano.
-- Il foglio non va mai sotto zero. Torna quanti pezzi ha tolto.
create or replace function tc_mattino_scorte_scala(p_chiave text, p_negozio text, p_giorno date, p_prese jsonb)
returns jsonb security definer set search_path = public language plpgsql as $$
declare
  f fogli_quantita;
  q jsonb;
  r record;
  v_tolti int := 0;
  v_ordini text[];
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  if jsonb_typeof(p_prese) is distinct from 'array' then raise exception 'Prese non valide'; end if;
  select * into f from fogli_quantita where negozio = p_negozio and attivo order by creato_at limit 1 for update;
  if not found then return jsonb_build_object('success', false, 'error', 'Foglio dei calzini non trovato'); end if;
  select array_agg(distinct ordine) into v_ordini from mattino_scorte_prese where negozio = p_negozio
     and ordine in (select x->>'ordine' from jsonb_array_elements(p_prese) x);
  q := f.quantita;
  for r in
    select x->>'ordine' as ordine, x->>'h' as h, x->>'t' as t, (x->>'n')::int as n
      from jsonb_array_elements(p_prese) x
     where x->>'t' in ('XS', 'S', 'M', 'L', 'XL') and (x->>'n') ~ '^[0-9]{1,4}$' and (x->>'n')::int > 0
       and not (x->>'ordine' = any(coalesce(v_ordini, '{}')))
  loop
    q := jsonb_set(q, array[r.h], coalesce(q->r.h, '{}'::jsonb)
           || jsonb_build_object(r.t, greatest(0, coalesce((q->r.h->>r.t)::int, 0) - r.n)));
    insert into mattino_scorte_prese (giorno, negozio, ordine, handle, taglia, pezzi) values (p_giorno, p_negozio, r.ordine, r.h, r.t, r.n);
    v_tolti := v_tolti + r.n;
  end loop;
  if q is distinct from f.quantita then
    update fogli_quantita set quantita = q, aggiornato_at = now() where id = f.id;   -- lo storico lo scrive il trigger
  end if;
  return jsonb_build_object('success', true, 'tolti', v_tolti);
end; $$;

revoke all on function tc_mattino_scorte(text, text, text[]), tc_mattino_scorte_scala(text, text, date, jsonb) from public;
grant execute on function tc_mattino_scorte(text, text, text[]), tc_mattino_scorte_scala(text, text, date, jsonb) to anon, authenticated;
