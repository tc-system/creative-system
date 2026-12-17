-- Stampe del giorno: eliminare a mano un giorno (2026-12-17)
-- Solo se ha almeno 3 giorni e tutti i suoi file (DDT compresi) sono già stampati o scaricati.
-- Non contano le anteprime dei fogli DTF e i file delle copie: nella scheda non si scaricano per forza.
-- Richiede file-mattino.sql già eseguito. Si può rieseguire.

create or replace function tc_file_mattino_eliminabile(p_giorno text) returns boolean
language sql stable security definer set search_path = public as $$
  select app_vede_scheda('file')
     and p_giorno ~ '^\d{4}-\d{2}-\d{2}$'
     and p_giorno <= to_char(tc_oggi() - 3, 'YYYY-MM-DD')
     and not exists (
       select 1 from storage.objects o
        where o.bucket_id = 'file-mattino' and o.name like p_giorno || '/%'
          and o.name !~ '( - anteprima\.\w+|\.copie\.json)$'
          and not exists (select 1 from file_mattino_stampe s where s.percorso = o.name));
$$;
revoke execute on function tc_file_mattino_eliminabile(text) from public, anon;
grant  execute on function tc_file_mattino_eliminabile(text) to authenticated;

drop policy if exists "File del mattino: si elimina il giorno finito" on storage.objects;
create policy "File del mattino: si elimina il giorno finito" on storage.objects for delete to authenticated
  using (bucket_id = 'file-mattino' and tc_file_mattino_eliminabile(split_part(name, '/', 1)));

-- Dopo i file si tolgono i segni di stampa del giorno, solo se la cartella è davvero vuota
create or replace function tc_file_mattino_giorno_tolto(p_giorno text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not tc_file_mattino_eliminabile(p_giorno) then raise exception 'Questo giorno non si può eliminare'; end if;
  if exists (select 1 from storage.objects where bucket_id = 'file-mattino' and name like p_giorno || '/%') then
    raise exception 'Ci sono ancora file in questo giorno';
  end if;
  delete from file_mattino_stampe where percorso like p_giorno || '/%';
end;
$$;
revoke execute on function tc_file_mattino_giorno_tolto(text) from public, anon;
grant  execute on function tc_file_mattino_giorno_tolto(text) to authenticated;
