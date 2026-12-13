-- Mail automatiche, 2026-12-13 (scelte di Riccardo)
-- Informazioni prodotto: la risposta parte da sola quando Claude ha tutti i dati (conoscenza del negozio)
update task_tipi set autonomia = 'automatico' where nome = 'Informazioni prodotto';
-- Ordine non trovato: mail che chiede numero d'ordine, nome e cognome. Cambio taglia/colore: in prova
-- finché le app Shopify non hanno il permesso write_order_edits
insert into automazioni_impostazioni (nome, modo) values ('ordine-non-trovato', 'automatica'), ('cambio-articolo', 'prova')
on conflict (nome) do nothing;
