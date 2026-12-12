-- Scelte di Riccardo 2026-12-12
--   • niente più riscontro degli indirizzi sulle mappe (né correzioni da sole)
--   • le mail col dominio sbagliato si correggono ancora: automazione a sé
--   • richiesta dei dati mancanti (telefono, CAP, città, provincia) in Automatica
insert into automazioni_impostazioni (nome, modo) values ('correggi-mail', 'automatica') on conflict (nome) do nothing;
update automazioni_impostazioni set modo = 'spenta', aggiornato_at = now() where nome = 'verifica-indirizzi';
update automazioni_impostazioni set modo = 'automatica', aggiornato_at = now() where nome = 'richiesta-dati';
