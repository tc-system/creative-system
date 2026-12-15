-- Tempi reali per chi deve ancora ordinare (Riccardo 2026-12-15)
--   A chi chiedeva «se ordino ora arriva per Natale?» il cervello rispondeva con i tempi standard del negozio,
--   mentre gli ordini già fatti avevano la partenza vera dalla coda. Qui lo stesso calcolo di tc_coda_ordine
--   (sql/coda-ordine.sql) per un ordine fatto adesso: tutti gli ordini da spedire gli stanno davanti.
--   Non è mai prima dei tempi standard del negozio (shopify_stores.giorni_evasione). Si può rieseguire.

create or replace function tc_coda_negozio(p_store text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_oggi date := (now() at time zone 'Europe/Rome')::date;
  v_ora time := (now() at time zone 'Europe/Rome')::time;
  v_std int; v_davanti int; v_partiti int; v_ritmo numeric; v_da date := v_oggi; v_n int := 0;
  v_coda int; v_vera int; v_giorni int; v_part date; v_cons date;
begin
  select coalesce(giorni_evasione, 5) into v_std from shopify_stores where id = p_store;
  if not found then return null; end if;

  select count(*) into v_davanti from shopify_orders
   where store_id = p_store and annullato_at is null and stato_pagamento = 'PAID' and creato_at > now() - interval '60 days'
     and stato_evasione in ('UNFULFILLED', 'PARTIALLY_FULFILLED', 'ON_HOLD', 'IN_PROGRESS', 'SCHEDULED');

  -- Ritmo degli ultimi 3 giorni lavorativi interi, oggi escluso
  while v_n < 3 and v_da > v_oggi - 30 loop
    v_da := v_da - 1;
    if tc_giorno_lavorativo(v_da) then v_n := v_n + 1; end if;
  end loop;
  select count(*) into v_partiti from shopify_orders s
   where s.store_id = p_store and s.creato_at > now() - interval '60 days' and jsonb_array_length(coalesce(s.tracking, '[]')) > 0
     and ((select min((t->>'at')::timestamptz) from jsonb_array_elements(s.tracking) t) at time zone 'Europe/Rome')::date between v_da and v_oggi - 1;
  v_ritmo := round(v_partiti / 3.0, 1);

  -- Mai oltre 5 giorni lavorativi, come tc_coda_ordine (Riccardo 2026-12-14). Se al ritmo attuale ne servirebbero
  -- di più la data dipende dall'accelerare: «arrivo_incerto», e il cervello non promette l'arrivo entro una data.
  v_vera := greatest(1, ceil((v_davanti + 1) / greatest(v_ritmo, 1))::int);
  v_coda := least(5, v_vera);
  v_giorni := greatest(v_coda, v_std);
  v_part := case when tc_giorno_lavorativo(v_oggi) and v_ora < time '13:30' then v_oggi else v_oggi + 1 end;
  v_n := 0;
  loop
    if tc_giorno_lavorativo(v_part) then v_n := v_n + 1; exit when v_n >= v_giorni; end if;
    v_part := v_part + 1;
    exit when v_part > v_oggi + 60;
  end loop;
  -- Consegna GLS in 24/48 ore lavorative: il secondo giorno lavorativo dopo la partenza
  v_cons := v_part; v_n := 0;
  while v_n < 2 and v_cons < v_part + 30 loop
    v_cons := v_cons + 1;
    if tc_giorno_lavorativo(v_cons) then v_n := v_n + 1; end if;
  end loop;

  return jsonb_build_object(
    'partenza_se_ordina_adesso', v_part, 'partenza_testo', tc_data_testo(v_part),
    'giorni_lavorativi_alla_partenza', v_giorni, 'giorni_standard_del_negozio', v_std,
    'piu_lenti_del_solito', v_coda > v_std, 'arrivo_incerto', v_vera > 5, 'giorni_al_ritmo_attuale', v_vera,
    'arrivo_tipico_entro_testo', tc_data_testo(v_cons),
    'ordini_da_spedire', v_davanti, 'ordini_spediti_al_giorno', v_ritmo);
end $$;
revoke execute on function tc_coda_negozio(text) from public, anon, authenticated;
grant  execute on function tc_coda_negozio(text) to service_role;

-- Regola del cervello, modificabile da Centro di controllo → Mail
insert into mail_testi (id, gruppo, ordine, tipo, nome, quando, a_chi, modo, oggetto, testo, oggetto_originale, testo_originale, variabili)
values ('risposta-prima-di-ordinare', 'istruzioni', 37, 'istruzioni', 'Tempi per chi deve ancora ordinare',
  'Il cliente chiede i tempi prima di ordinare («se ordino ora arriva per Natale?»). Claude dà la partenza e l''arrivo tipico calcolati sugli ordini da spedire in quel momento, mai i tempi standard, e non promette l''arrivo entro una data.',
  'Al cliente, in risposta alla sua mail, firma del negozio', null, '', 'Tempi per chi deve ancora ordinare: se il cliente chiede quando parte o quando arriva un ordine che non ha ancora fatto ("se ordino ora arriva per Natale?", "in quanto tempo spedite?"), non usare i tempi di preparazione della conoscenza del negozio: usa "Se ordina adesso", calcolato sugli ordini che abbiamo davvero da spedire. Scrivi che ordinando oggi l''ordine parte "partenza_testo" e che di solito arriva entro "arrivo_tipico_entro_testo" (la consegna GLS richiede 24/48 ore lavorative dalla partenza). Se "piu_lenti_del_solito" è true aggiungi in una frase il motivo: stiamo ricevendo molti più ordini del solito (nomina il periodo, se c''è in "periodo"). Se gli serve entro una data (Natale, un compleanno, un evento) confronta la data con "arrivo_tipico_entro_testo": se l''arrivo tipico è dopo, dì con chiarezza che non arriverebbe in tempo; se è prima, dì che di solito ci arriva ma che non possiamo garantirlo; se "arrivo_incerto" è true o mancano meno di 3 giorni lavorativi tra l''arrivo tipico e la data, dì che i tempi sono molto stretti e che c''è il rischio che arrivi dopo. Mai un "sì, arriva in tempo". Non citare i numeri della coda. Se invece ha già un ordine pagato, valgono le regole degli ordini. Senza "Se ordina adesso" usa i tempi del negozio. Non è un dubbio.', '', 'Tempi per chi deve ancora ordinare: se il cliente chiede quando parte o quando arriva un ordine che non ha ancora fatto ("se ordino ora arriva per Natale?", "in quanto tempo spedite?"), non usare i tempi di preparazione della conoscenza del negozio: usa "Se ordina adesso", calcolato sugli ordini che abbiamo davvero da spedire. Scrivi che ordinando oggi l''ordine parte "partenza_testo" e che di solito arriva entro "arrivo_tipico_entro_testo" (la consegna GLS richiede 24/48 ore lavorative dalla partenza). Se "piu_lenti_del_solito" è true aggiungi in una frase il motivo: stiamo ricevendo molti più ordini del solito (nomina il periodo, se c''è in "periodo"). Se gli serve entro una data (Natale, un compleanno, un evento) confronta la data con "arrivo_tipico_entro_testo": se l''arrivo tipico è dopo, dì con chiarezza che non arriverebbe in tempo; se è prima, dì che di solito ci arriva ma che non possiamo garantirlo; se "arrivo_incerto" è true o mancano meno di 3 giorni lavorativi tra l''arrivo tipico e la data, dì che i tempi sono molto stretti e che c''è il rischio che arrivi dopo. Mai un "sì, arriva in tempo". Non citare i numeri della coda. Se invece ha già un ordine pagato, valgono le regole degli ordini. Senza "Se ordina adesso" usa i tempi del negozio. Non è un dubbio.', '[]'::jsonb)
on conflict (id) do update set nome = excluded.nome, quando = excluded.quando, testo = excluded.testo, testo_originale = excluded.testo_originale, ordine = excluded.ordine;
