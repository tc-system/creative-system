-- Argomento per i task delle mail passate (prima del 2026-12-13 il cervello non lo scriveva): dal titolo del task
update tasks t set analisi = t.analisi || jsonb_build_object('argomento', x.arg)
from (
  select id, case
    when titolo ~* '(sollecit|fattura sky|fattura ft|fattura di fine mese|estratto conto|avviso di scadenza|pagare fattura|fatture scadute)' then 'pagamento'
    when titolo ~* '(emettere fattura|inviare fattura|verificare pagamento|link (di )?pagamento|istruzioni di pagamento|modalità di pagamento|richiesta di pagamento|importo da saldare)' then 'incasso'
    when titolo ~* '(rivendit|rivendita)' then 'rivenditore'
    when titolo ~* '(collaborazion|influencer|ambassador|partecipazione a)' then 'collaborazione'
    when titolo ~* '(fornitore|shippypro|customily|gls lucca|bartoli media)' then 'fornitore'
    when titolo ~* '^preventiv' then 'preventivo'
  end as arg
  from tasks where mail_id is not null and created_at > now() - interval '60 days' and analisi->>'argomento' is null
) x
where x.id = t.id and x.arg is not null;
