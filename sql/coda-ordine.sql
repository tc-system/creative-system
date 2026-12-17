-- Posizione di un ordine nella coda di evasione del suo negozio (regole di Riccardo 2026-12-12)
--   Gli ordini si lavorano in ordine di arrivo e partono verso le 14:30. Per un ordine in ritardo il cervello
--   chiede scusa e dà una stima invece di fermarsi; lo passa a una persona SOLO se l'ordine è stato saltato:
--   gli ordini del suo giorno sono partiti e si è già andati avanti con quelli dopo.
--   • stesso_giorno: ordini pagati del suo giorno, quanti già partiti
--   • davanti: ordini pagati arrivati prima di lui e non ancora partiti
--   • partiti_dopo: ordini arrivati dopo di lui e già partiti
--   • ritmo: ordini partiti per giorno lavorativo negli ultimi 3 giorni lavorativi interi, oggi escluso
--     (ora di partenza = tracking.at; oggi non conta perché la mattina non è ancora partito niente)
--   • posizione: indietro (il suo giorno non è ancora iniziato), in_corso, quasi (quasi tutto il suo giorno è partito),
--     saltato (il suo giorno è partito e si va avanti da più di mezza giornata di lavoro: c'è un problema vero)
--   • partenza_stimata: giorno lavorativo preciso col ritmo (Riccardo 2026-12-14: ritmo 100 e 50 ordini davanti = il primo
--     giorno utile), al massimo 5 giorni lavorativi; il primo giorno utile è oggi se lavorativo e prima delle 13:30
--     (spedizioni verso le 14:30), altrimenti il giorno lavorativo dopo. partenza_quando: oggi / domani / dopodomani;
--     partenza_testo: «martedì 15 dicembre». Ordine col tag «Priorità»: parte il giorno lavorativo dopo oggi.
--   • fino al 24/12/2026 si lavora in più persone anche sabato, domenica e festivi (Riccardo 2026-12-17): quei giorni
--     contano nel ritmo, ma il pacco parte il giorno lavorativo dopo. Gli ordini fino al 14/12 partono tutti entro
--     martedì 22; per quelli del 14 partenza_testo è «tra lunedì 21 e martedì 22 dicembre»
--   • partenza_prioritaria: se il cliente chiede di anticiparlo (regalo, compleanno), entro il giorno lavorativo dopo oggi
--   • volume e sconti: ordini degli ultimi 7 giorni rispetto alla media delle 4 settimane prima, quota con sconto

-- «martedì 15 dicembre»
create or replace function tc_data_testo(d date) returns text language sql immutable as $$
  select (array['domenica','lunedì','martedì','mercoledì','giovedì','venerdì','sabato'])[extract(dow from d)::int + 1]
      || ' ' || extract(day from d)::int || ' '
      || (array['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'])[extract(month from d)::int]
$$;

create or replace function tc_coda_ordine(p_ordine uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  o record; v_giorno date; v_oggi date := (now() at time zone 'Europe/Rome')::date;
  v_ora time := (now() at time zone 'Europe/Rome')::time;
  v_tot int; v_ev int; v_davanti int; v_dopo int; v_partiti5 int; v_ritmo numeric; v_da5 date := v_oggi;
  v_n int := 0; v_dal date; v_giorni int; v_part date; v_pos text; v_pct numeric;
  v_sett int; v_prima int; v_sconto int; v_prio date := v_oggi + 1; v_prioritario boolean;
  v_natale boolean := v_oggi <= date '2026-12-24'; v_tra boolean := false;
begin
  select * into o from shopify_orders where id = p_ordine;
  if not found or o.annullato_at is not null or o.stato_pagamento <> 'PAID'
     or o.stato_evasione not in ('UNFULFILLED', 'PARTIALLY_FULFILLED', 'ON_HOLD', 'IN_PROGRESS', 'SCHEDULED') then
    return null;
  end if;
  v_giorno := (o.creato_at at time zone 'Europe/Rome')::date;

  select count(*), count(*) filter (where stato_evasione = 'FULFILLED') into v_tot, v_ev
    from shopify_orders where store_id = o.store_id and annullato_at is null and stato_pagamento = 'PAID'
     and (creato_at at time zone 'Europe/Rome')::date = v_giorno;
  select count(*) into v_davanti from shopify_orders
   where store_id = o.store_id and annullato_at is null and stato_pagamento = 'PAID' and creato_at < o.creato_at
     and creato_at > o.creato_at - interval '60 days'
     and stato_evasione in ('UNFULFILLED', 'PARTIALLY_FULFILLED', 'ON_HOLD', 'IN_PROGRESS', 'SCHEDULED');
  select count(*) into v_dopo from shopify_orders
   where store_id = o.store_id and annullato_at is null and creato_at > o.creato_at and stato_evasione = 'FULFILLED';

  -- Ultimi 3 giorni lavorativi interi, oggi escluso
  v_da5 := v_oggi;
  while v_n < 3 and v_da5 > v_oggi - 30 loop
    v_da5 := v_da5 - 1;
    if tc_giorno_lavorativo(v_da5) then v_n := v_n + 1; end if;
  end loop;
  select count(*) into v_partiti5 from shopify_orders s
   where s.store_id = o.store_id and s.creato_at > now() - interval '60 days' and jsonb_array_length(coalesce(s.tracking, '[]')) > 0
     and ((select min((t->>'at')::timestamptz) from jsonb_array_elements(s.tracking) t) at time zone 'Europe/Rome')::date between v_da5 and v_oggi - 1;
  v_ritmo := round(v_partiti5 / 3.0, 1);

  -- Partenza stimata: servono (davanti + 1) / ritmo giorni di lavoro, da oggi (o da domani dopo le 13:30).
  -- Mai oltre 5 giorni lavorativi (Riccardo 2026-12-14): nei periodi pieni si aumenta il personale e si accelera.
  v_giorni := least(case when v_natale then 7 else 5 end, greatest(1, ceil((v_davanti + 1) / greatest(v_ritmo, 1))::int));
  v_dal := case when tc_giorno_lavorativo(v_oggi) and v_ora < time '13:30' then v_oggi else v_oggi + 1 end;
  v_part := v_dal; v_n := 0;
  loop
    if v_natale or tc_giorno_lavorativo(v_part) then v_n := v_n + 1; exit when v_n >= v_giorni; end if;
    v_part := v_part + 1;
    exit when v_part > v_oggi + 60;
  end loop;
  -- Pronto di sabato, domenica o festivo: GLS lo ritira il giorno lavorativo dopo
  while not tc_giorno_lavorativo(v_part) and v_part < v_oggi + 60 loop v_part := v_part + 1; end loop;
  while not tc_giorno_lavorativo(v_dal) and v_dal < v_oggi + 15 loop v_dal := v_dal + 1; end loop;
  if v_giorno <= date '2026-12-14' and v_dal <= date '2026-12-22' then
    v_part := least(v_part, date '2026-12-22');
    v_tra := v_giorno = date '2026-12-14' and v_dal <= date '2026-12-21' and v_part >= date '2026-12-21';
    if v_tra then v_part := date '2026-12-22'; end if;
  end if;

  -- Anticipo (regalo, compleanno): entro il giorno lavorativo dopo oggi; col tag «Priorità» la partenza è quella
  while not tc_giorno_lavorativo(v_prio) and v_prio < v_oggi + 15 loop v_prio := v_prio + 1; end loop;
  v_prioritario := exists (select 1 from unnest(coalesce(o.tags, '{}')) t where lower(trim(t)) in ('priorità', 'priorita'));
  if v_prioritario and v_prio < v_part then v_part := v_prio; v_tra := false; end if;

  v_pct := case when v_tot > 0 then v_ev::numeric / v_tot else 0 end;
  v_pos := case
    when v_pct >= 0.8 and v_dopo >= greatest(5, v_ritmo / 2) and v_davanti <= greatest(3, v_ritmo / 5) then 'saltato'
    when v_pct >= 0.8 then 'quasi'
    when v_pct >= 0.2 then 'in_corso'
    else 'indietro' end;

  select count(*) filter (where creato_at >= now() - interval '7 days'),
         count(*) filter (where creato_at < now() - interval '7 days'),
         count(*) filter (where creato_at >= now() - interval '7 days' and coalesce(cardinality(sconti), 0) > 0)
    into v_sett, v_prima, v_sconto
    from shopify_orders where store_id = o.store_id and annullato_at is null and creato_at >= now() - interval '35 days';

  return jsonb_build_object(
    'posizione', v_pos,
    'ordini_del_suo_giorno', v_tot, 'partiti_del_suo_giorno', v_ev,
    'ordini_davanti_da_spedire', v_davanti, 'ordini_arrivati_dopo_gia_partiti', v_dopo,
    'ordini_spediti_al_giorno', v_ritmo,
    'partenza_stimata', v_part, 'giorni_lavorativi_alla_partenza', v_giorni,
    'partenza_quando', case when v_tra then '' else case v_part - v_oggi when 0 then 'oggi' when 1 then 'domani' when 2 then 'dopodomani' else '' end end,
    'partenza_testo', case when v_tra then 'tra lunedì 21 e martedì 22 dicembre' else tc_data_testo(v_part) end,
    'prioritario', v_prioritario,
    'partenza_prioritaria', v_prio, 'partenza_prioritaria_testo', tc_data_testo(v_prio),
    'partenza_prioritaria_quando', case v_prio - v_oggi when 1 then 'domani' when 2 then 'dopodomani' else '' end,
    'oggi_dopo_le_13_30', v_ora >= time '13:30',
    'ordini_ultimi_7_giorni', v_sett, 'media_7_giorni_mese_prima', round(v_prima / 4.0),
    'quota_con_sconto_ultimi_7_giorni', case when v_sett > 0 then round(v_sconto::numeric / v_sett, 2) else 0 end);
end;
$$;
revoke execute on function tc_coda_ordine(uuid) from public, anon, authenticated;
