-- ════════════════════════════════════════════════════════
-- Fogli quantità → scheda «Stampe» (2026-12-23)
-- I file di stampa dei calzini (non i mockup) con una sola quantità, senza taglia.
-- • stampe   = [{h: chiave del file (handle[__colore]), c: handle del calzino, n: nome, i: anteprima}]
--   Anteprime nel bucket pubblico calzini-stampe/s/, fatte dalla libreria calzini del Mac mini
--   (Customily + copie dal NAS, a-mano vince).
-- • stampe_q = {h: pezzi}
-- Stesse regole dei calzini: si passa solo dalle funzioni col codice, si mandano solo le caselle cambiate.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

alter table fogli_quantita add column if not exists stampe   jsonb not null default '[]';
alter table fogli_quantita add column if not exists stampe_q jsonb not null default '{}';

create or replace function tc_quantita_leggi(p_codice text, p_solo_quantita boolean default false)
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare f fogli_quantita;
begin
  select * into f from fogli_quantita where codice = p_codice and attivo;
  if not found then return jsonb_build_object('ok', false); end if;
  if p_solo_quantita then return jsonb_build_object('ok', true, 'quantita', f.quantita, 'stampe_q', f.stampe_q); end if;
  return jsonb_build_object('ok', true, 'nome', f.nome, 'grafiche', f.grafiche, 'quantita', f.quantita,
                            'stampe', f.stampe, 'stampe_q', f.stampe_q);
end; $$;

-- p_modifiche: solo le stampe cambiate, {h: 5}
create or replace function tc_quantita_stampe_salva(p_codice text, p_modifiche jsonb)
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
  q := f.stampe_q;
  for r in
    select m.key as h, m.value as v from jsonb_each(p_modifiche) m
     where m.value::text ~ '^[0-9]{1,5}$'
       and exists (select 1 from jsonb_array_elements(f.stampe) g where g->>'h' = m.key)
  loop
    q := case when r.v::text = '0' then q - r.h else jsonb_set(q, array[r.h], r.v) end;
  end loop;
  update fogli_quantita set stampe_q = q, aggiornato_at = now() where id = f.id;
  return jsonb_build_object('ok', true, 'stampe_q', q);
end; $$;

revoke all on function tc_quantita_leggi(text, boolean), tc_quantita_stampe_salva(text, jsonb) from public;
grant execute on function tc_quantita_leggi(text, boolean), tc_quantita_stampe_salva(text, jsonb) to anon, authenticated;

-- Storico anche delle stampe (tipo = 'stampe'), 30 giorni come i calzini
alter table fogli_quantita_storico add column if not exists tipo text not null default 'calzini';

create or replace function _tc_quantita_storico_stampe() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into fogli_quantita_storico (foglio_id, prima, dopo, tipo) values (new.id, old.stampe_q, new.stampe_q, 'stampe');
  delete from fogli_quantita_storico where at < now() - interval '30 days';
  return null;
end; $$;
revoke all on function _tc_quantita_storico_stampe() from public, anon, authenticated;
drop trigger if exists fogli_quantita_storico_stampe on fogli_quantita;
create trigger fogli_quantita_storico_stampe after update of stampe_q on fogli_quantita
  for each row when (new.stampe_q is distinct from old.stampe_q) execute function _tc_quantita_storico_stampe();

-- ── Giro delle 5 (2026-12-23) ────────────────────────────
-- Il calzino da stampare la cui stampa è già in scorta (stampe_q) non va nel PDF: puntino verde sul DDT e un pezzo in meno.
-- Le prese stanno in mattino_scorte_prese con taglia = 'STAMPA' e handle = chiave della stampa (handle[__colore]):
-- un ordine si scala una volta sola, come i calzini.
create or replace function tc_mattino_scorte(p_chiave text, p_negozio text, p_ordini text[])
returns jsonb security definer set search_path = public language plpgsql stable as $$
declare f fogli_quantita;
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  select * into f from fogli_quantita where negozio = p_negozio and attivo order by creato_at limit 1;
  if not found then return jsonb_build_object('success', true, 'quantita', null, 'stampe_q', null, 'prese', '[]'::jsonb); end if;
  return jsonb_build_object('success', true, 'quantita', f.quantita, 'stampe_q', f.stampe_q,
    'prese', coalesce((select jsonb_agg(jsonb_build_object('ordine', ordine, 'h', handle, 't', taglia, 'n', pezzi) order by id)
                         from mattino_scorte_prese where negozio = p_negozio and ordine = any(p_ordini)), '[]'::jsonb));
end; $$;

create or replace function tc_mattino_scorte_scala(p_chiave text, p_negozio text, p_giorno date, p_prese jsonb)
returns jsonb security definer set search_path = public language plpgsql as $$
declare
  f fogli_quantita;
  q jsonb;
  sq jsonb;
  r record;
  v_tolti int := 0;
  v_stampe int := 0;
  v_ordini text[];
begin
  if not _tc_chiave_automazione_ok(p_chiave) then return jsonb_build_object('success', false, 'error', 'Chiave non valida'); end if;
  if jsonb_typeof(p_prese) is distinct from 'array' then raise exception 'Prese non valide'; end if;
  select * into f from fogli_quantita where negozio = p_negozio and attivo order by creato_at limit 1 for update;
  if not found then return jsonb_build_object('success', false, 'error', 'Foglio dei calzini non trovato'); end if;
  select array_agg(distinct ordine) into v_ordini from mattino_scorte_prese where negozio = p_negozio
     and ordine in (select x->>'ordine' from jsonb_array_elements(p_prese) x);
  q := f.quantita;
  sq := f.stampe_q;
  for r in
    select x->>'ordine' as ordine, x->>'h' as h, x->>'t' as t, (x->>'n')::int as n
      from jsonb_array_elements(p_prese) x
     where x->>'t' in ('XS', 'S', 'M', 'L', 'XL', 'STAMPA') and (x->>'n') ~ '^[0-9]{1,4}$' and (x->>'n')::int > 0
       and not (x->>'ordine' = any(coalesce(v_ordini, '{}')))
  loop
    if r.t = 'STAMPA' then
      sq := case when coalesce((sq->>r.h)::int, 0) - r.n > 0 then jsonb_set(sq, array[r.h], to_jsonb((sq->>r.h)::int - r.n)) else sq - r.h end;
      v_stampe := v_stampe + r.n;
    else
      q := jsonb_set(q, array[r.h], coalesce(q->r.h, '{}'::jsonb)
             || jsonb_build_object(r.t, greatest(0, coalesce((q->r.h->>r.t)::int, 0) - r.n)));
      v_tolti := v_tolti + r.n;
    end if;
    insert into mattino_scorte_prese (giorno, negozio, ordine, handle, taglia, pezzi) values (p_giorno, p_negozio, r.ordine, r.h, r.t, r.n);
  end loop;
  if q is distinct from f.quantita or sq is distinct from f.stampe_q then
    update fogli_quantita set quantita = q, stampe_q = sq, aggiornato_at = now() where id = f.id;   -- lo storico lo scrivono i trigger
  end if;
  return jsonb_build_object('success', true, 'tolti', v_tolti, 'stampe', v_stampe);
end; $$;

revoke all on function tc_mattino_scorte(text, text, text[]), tc_mattino_scorte_scala(text, text, date, jsonb) from public;
grant execute on function tc_mattino_scorte(text, text, text[]), tc_mattino_scorte_scala(text, text, date, jsonb) to anon, authenticated;
