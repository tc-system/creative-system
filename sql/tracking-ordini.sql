-- ════════════════════════════════════════════════════════
-- T&C Factory — Tracking automatico degli ordini del gestionale
--
-- Le spedizioni GLS del giorno sono già in spedizioni_esterne (tracking-check, ListSpedPeriod):
-- il gestionale le legge con questa funzione e, quando il destinatario corrisponde al nome di un
-- ordine non ancora evaso (o al suo cliente), salva il numero di tracking ed evade l'ordine.
-- L'abbinamento lo fa la pagina Ordini (js/tracking-ordini.js). Richiede spedizioni-esterne.sql.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create or replace function tc_spedizioni_recenti(p_giorni int default 30)
returns table (numero text, spedita_at timestamptz, destinatario text, riferimento text, citta text)
security definer set search_path = public language sql stable as $$
  select e.numero, e.spedita_at, e.destinatario, e.riferimento, e.citta
    from spedizioni_esterne e
   where e.spedita_at > now() - make_interval(days => least(greatest(coalesce(p_giorni, 30), 1), 90))
   order by e.spedita_at desc;
$$;
revoke execute on function tc_spedizioni_recenti(int) from public, anon;
grant  execute on function tc_spedizioni_recenti(int) to authenticated;
