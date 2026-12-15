-- ════════════════════════════════════════════════════════
-- T&C Factory — Mail: a quali mail bisogna davvero rispondere (richiesta di Riccardo 2026-12-15)
--   Prima «Senza risposta» guardava solo chi aveva scritto per ultimo: dentro c'erano i «grazie», lo spam e
--   le richieste già risolte altrove (378 conversazioni su 543). Ora ogni conversazione viene letta e giudicata
--   dalla edge function mail-giudizio (Claude Haiku):
--     rispondere = il cliente aspetta qualcosa da noi (anche se l'ultima mail è nostra ma non conclude)
--     attesa     = abbiamo chiesto qualcosa al cliente e aspettiamo lui
--     risolta    = conclusa, non serve altro
--     risolvere  = messa da una persona col tasto «Da risolvere»: resta lì, anche se arrivano o partono altre mail,
--                  finché una persona non la segna risolta o da rispondere. Claude non la tocca.
--   Il giudizio vale per l'ultimo messaggio: se ne arriva uno nuovo si rifà. Una persona può correggerlo.
-- Si può rieseguire.
-- ════════════════════════════════════════════════════════

create table if not exists mail_giudizi (
  casella_id   text not null,
  filo         text not null,
  messaggio_id uuid not null,          -- ultimo messaggio (escluse le automatiche) quando è stato giudicato
  stato        text check (stato in ('rispondere', 'attesa', 'risolta', 'risolvere')),   -- null = giudizio non riuscito
  motivo       text,
  deciso_da    text,                   -- nickname se l'ha deciso una persona, null = Claude
  tentativi    integer not null default 0,
  at           timestamptz not null default now(),
  primary key (casella_id, filo)
);
alter table mail_giudizi drop constraint if exists mail_giudizi_stato_check;
alter table mail_giudizi add constraint mail_giudizi_stato_check check (stato in ('rispondere', 'attesa', 'risolta', 'risolvere'));
alter table mail_giudizi enable row level security;   -- nessuna policy: solo dalle funzioni
revoke all on mail_giudizi from anon, authenticated;

-- Stato delle conversazioni in arrivo. Finché l'ultimo messaggio non è giudicato (o se Claude è fermo) valgono le
-- regole semplici: nostra ultima mail = attesa se chiede qualcosa, altrimenti risolta; mail ricevuta = rispondere,
-- salvo task chiuso o scartata dal cervello. Nei primi 20 minuti lo stato è null: il cervello può rispondere da solo.
create or replace function _tc_mail_stati()
returns table (casella_id text, filo text, ultimo_id uuid, ultimo_dir text, ultimo_at timestamptz, email text, stato text, motivo text)
language sql stable security definer set search_path = public as $$
  with fili as (
    select m.casella_id, m.filo,
           (array_agg(m.id order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] as ultimo_id,
           (array_agg(m.direzione order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] as ultimo_dir,
           (array_agg(m.importato_at order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] as ultimo_at,
           (array_agg(m.nessuna_risposta_at is not null order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] as niente,
           (array_agg(lower(m.da_email) order by m.ricevuto_at desc) filter (where m.direzione = 'in' and not m.automatica))[1] as email
      from mail_messaggi m
     group by m.casella_id, m.filo
    having bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
  ), nostre as materialized (
    -- Ultima nostra mail a ogni indirizzo: chi ha appena avuto risposta altrove non resta tra quelle da rispondere
    select m.casella_id, lower(m.a) as a, max(m.importato_at) as at from mail_messaggi m
     where m.direzione = 'out' and m.a is not null group by 1, 2
  ), stati (casella_id, filo, ultimo_id, ultimo_dir, ultimo_at, email, stato, motivo, deciso_da) as (
  select f.casella_id, f.filo, f.ultimo_id, f.ultimo_dir, f.ultimo_at, f.email,
         case when g.stato = 'rispondere' and g.deciso_da is null and o.at > g.at and o.at > f.ultimo_at then 'risolta'
              when g.stato is not null then g.stato
              when f.niente then 'risolta'
              when f.ultimo_dir = 'out' then case when _tc_mail_chiede(u.testo) then 'attesa' else 'risolta' end
              when f.ultimo_at >= now() - interval '20 minutes' then null
              when k.gestita then 'risolta'
              else 'rispondere' end,
         case when g.stato = 'rispondere' and g.deciso_da is null and o.at > g.at and o.at > f.ultimo_at then 'Risposto in un''altra conversazione'
              when g.stato is not null then g.motivo
              when f.niente then 'Segnata a mano: non serve risposta' end, g.deciso_da
    from fili f
    left join mail_giudizi g on g.casella_id = f.casella_id and g.filo = f.filo and (g.messaggio_id = f.ultimo_id or g.stato = 'risolvere')
    left join mail_messaggi u on u.id = f.ultimo_id
    left join nostre o on o.casella_id = f.casella_id and o.a = f.email
    left join lateral (
      select exists (select 1 from tasks t where t.mail_id = f.ultimo_id and t.stato in ('completato', 'non_completato'))
          or exists (select 1 from eventi e where e.fonte = 'mail' and e.payload->>'mail_id' = f.ultimo_id::text
                       and (e.esito like 'Scartata%' or e.esito like 'Segnata come spam%')) as gestita
       where g.stato is null and f.ultimo_dir = 'in') k on true
  ), contati as (
    -- Stesso cliente con più conversazioni da rispondere: si mostra solo la più recente. Quando quella è risposta,
    -- le altre tornano fuori e vengono rigiudicate (c'è una nostra mail nuova allo stesso cliente).
    select s.*, row_number() over (partition by s.casella_id, coalesce(s.email, s.filo), s.stato order by s.ultimo_at desc) as n
      from stati s
  )
  select c.casella_id, c.filo, c.ultimo_id, c.ultimo_dir, c.ultimo_at, c.email,
         case when c.stato = 'rispondere' and c.n > 1 and c.deciso_da is null then 'risolta' else c.stato end,
         case when c.stato = 'rispondere' and c.n > 1 and c.deciso_da is null then 'Ha scritto anche dopo: si risponde nella conversazione più recente' else c.motivo end
    from contati c;
$$;
revoke execute on function _tc_mail_stati() from public, anon, authenticated;

-- Conversazioni da giudicare: mai viste, con un messaggio nuovo, o «da rispondere» per cui nel frattempo è successo
-- qualcosa (mail con lo stesso cliente in un'altra conversazione, task chiuso, pacco consegnato).
-- Le mail appena arrivate aspettano 8 minuti: prima passa il cervello, che può rispondere da solo.
create or replace function _tc_mail_da_giudicare(p_n integer)
returns table (casella_id text, filo text, messaggio_id uuid)
language sql stable security definer set search_path = public as $$
  select s.casella_id, s.filo, s.ultimo_id
    from _tc_mail_stati() s
    left join mail_giudizi g on g.casella_id = s.casella_id and g.filo = s.filo and g.messaggio_id = s.ultimo_id
    left join mail_caselle c on c.id = s.casella_id
    left join mail_messaggi u on u.id = s.ultimo_id
   where u.nessuna_risposta_at is null
     and s.stato is distinct from 'risolvere'
     and case
       when g.messaggio_id is null then s.ultimo_dir = 'out' or s.ultimo_at < now() - interval '8 minutes'
       when g.deciso_da is not null then false
       when g.stato is null then g.tentativi < 5 and g.at < now() - interval '10 minutes'
       when g.stato = 'rispondere' then
            exists (select 1 from mail_messaggi x where x.casella_id = s.casella_id and x.filo <> s.filo
                       and x.direzione = 'out' and x.importato_at > g.at and s.email <> '' and position(s.email in lower(coalesce(x.a, ''))) > 0)
         or exists (select 1 from mail_messaggi x where x.casella_id = s.casella_id and x.filo <> s.filo
                       and x.direzione = 'in' and not x.automatica and lower(x.da_email) = s.email and x.importato_at > g.at)
         or exists (select 1 from tasks t join mail_messaggi mm on mm.id = t.mail_id
                     where mm.casella_id = s.casella_id and mm.filo = s.filo and t.completato_at > g.at)
         or exists (select 1 from shopify_orders o join spedizioni_tracking st on st.ordine_id = o.id
                     where lower(o.email) = s.email and o.store_id = c.store_id and st.consegnata_at > g.at)
       else false end
   order by s.ultimo_at desc
   limit p_n;
$$;
revoke execute on function _tc_mail_da_giudicare(integer) from public, anon, authenticated;
grant execute on function _tc_mail_da_giudicare(integer) to service_role;

-- Correzione a mano: vale finché non arriva un messaggio nuovo; «Da risolvere» resta finché non la toglie una persona
-- e tiene il motivo scritto da Claude (cosa vuole il cliente)
create or replace function tc_mail_segna(p_casella text, p_filo text, p_stato text)
returns jsonb security definer set search_path = public language plpgsql as $$
declare v_id uuid; v_motivo text;
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  if p_stato not in ('rispondere', 'risolta', 'risolvere') then return jsonb_build_object('success', false, 'error', 'Stato non valido'); end if;
  select m.id into v_id from mail_messaggi m
   where m.casella_id = p_casella and m.filo = p_filo and (m.direzione = 'out' or not m.automatica)
   order by m.ricevuto_at desc limit 1;
  if v_id is null then return jsonb_build_object('success', false, 'error', 'Conversazione non trovata'); end if;
  if p_stato = 'risolvere' then
    select g.motivo into v_motivo from mail_giudizi g
     where g.casella_id = p_casella and g.filo = p_filo and g.messaggio_id = v_id and g.motivo not like 'Segnata da %';
  end if;
  insert into mail_giudizi (casella_id, filo, messaggio_id, stato, motivo, deciso_da, tentativi, at)
  values (p_casella, p_filo, v_id, p_stato, coalesce(v_motivo, 'Segnata da ' || app_nickname()), app_nickname(), 0, now())
  on conflict (casella_id, filo) do update set messaggio_id = excluded.messaggio_id, stato = excluded.stato,
    motivo = excluded.motivo, deciso_da = excluded.deciso_da, tentativi = 0, at = now();
  update mail_messaggi set nessuna_risposta_at = null, nessuna_risposta_da = null
   where casella_id = p_casella and filo = p_filo and nessuna_risposta_at is not null and p_stato in ('rispondere', 'risolvere');
  return jsonb_build_object('success', true);
end;
$$;
revoke execute on function tc_mail_segna(text, text, text) from public, anon;
grant  execute on function tc_mail_segna(text, text, text) to authenticated;

-- Ogni 5 minuti, dopo lettura delle mail e cervello; se non c'è niente da giudicare non chiama nessuno
create or replace function _tc_mail_giudizio_call()
returns void language plpgsql security definer set search_path = public as $$
declare v_key text;
begin
  if not exists (select 1 from _tc_mail_da_giudicare(1)) then return; end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'shopify_sync_key';
  if v_key is null then return; end if;
  perform net.http_post(
    url     := 'https://gdtlpyowpbwetnovxget.supabase.co/functions/v1/mail-giudizio',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-key', v_key),
    body    := '{}'::jsonb,
    timeout_milliseconds := 150000
  );
end;
$$;
revoke execute on function _tc_mail_giudizio_call() from public, anon, authenticated;
select cron.schedule('mail-giudizio', '2-59/5 * * * *', 'select _tc_mail_giudizio_call()');

-- Questi tre tag dicevano la stessa cosa con una regola più grezza: ora sono le schede in alto
update mail_tag set attivo = false where id in ('senza_risposta', 'aspetta_cliente', 'risolta');

-- I tag cercano i task e le pratiche di ogni conversazione: senza indici l'elenco impiegava 2 secondi
create index if not exists tasks_mail_idx on tasks (mail_id) where mail_id is not null;
create index if not exists pratiche_email_idx on pratiche (lower(email));

-- Elenco con le viste nuove (rispondere, risolvere, attesa, risolte), lo stato e il motivo di ogni conversazione
CREATE OR REPLACE FUNCTION public.tc_mail_lista(p_casella text, p_vista text, p_cerca text, p_prima timestamp with time zone, p_limite integer DEFAULT 50, p_tag text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_cerca text := nullif(trim(coalesce(p_cerca, '')), '');
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  return jsonb_build_object('success', true, 'fili', coalesce((
    select jsonb_agg(z.f order by z.ultima desc) from (
    select y.f || jsonb_build_object('tag', to_jsonb(y.tag), 'stato', y.stato, 'motivo', y.motivo) as f, y.ultima from (
      select w.f, w.ultima, w.stato, w.motivo, _tc_mail_tag(w.casella_id, w.filo) as tag
      from (select x.casella_id, x.filo, x.f, x.ultima, s.stato, s.motivo from (
        select m.casella_id, m.filo, jsonb_build_object(
          'casella_id', m.casella_id,
          'filo', m.filo,
          'ultima_at', max(m.ricevuto_at),
          'oggetto', (array_agg(m.oggetto order by m.ricevuto_at))[1],
          'persona', coalesce((array_agg(coalesce(nullif(m.da_nome, ''), m.da_email) order by m.ricevuto_at desc) filter (where m.direzione = 'in'))[1],
                              (array_agg(m.a order by m.ricevuto_at desc) filter (where m.direzione = 'out'))[1]),
          'email', coalesce((array_agg(m.da_email order by m.ricevuto_at desc) filter (where m.direzione = 'in'))[1],
                            (array_agg(m.a order by m.ricevuto_at desc) filter (where m.direzione = 'out'))[1]),
          'anteprima', left(regexp_replace(coalesce((array_agg(m.testo order by m.ricevuto_at desc) filter (where m.testo is not null))[1], ''), '\s+', ' ', 'g'), 220),
          'messaggi', count(*),
          'non_lette', count(*) filter (where m.direzione = 'in' and m.letta_at is null),
          'allegati', coalesce(sum(jsonb_array_length(m.allegati)), 0),
          'ultima_out', (array_agg(m.direzione order by m.ricevuto_at desc))[1] = 'out',
          'automatica', bool_and(m.automatica or m.direzione = 'out')
        ) as f, max(m.ricevuto_at) as ultima
        from mail_messaggi m
        where (p_casella is null or m.casella_id = any(string_to_array(p_casella, ',')))
        group by m.casella_id, m.filo
        having
          case coalesce(p_vista, 'arrivo')
            when 'rispondere' then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'risolvere'  then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'attesa'     then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'risolte'    then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'arrivo'     then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'senza_risposta' then bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
                                   and (array_agg(m.direzione order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1] = 'in'
                                   and (array_agg(m.nessuna_risposta_at is null order by m.ricevuto_at desc) filter (where m.direzione = 'out' or not m.automatica))[1]
            when 'da_leggere' then bool_or(m.direzione = 'in' and not m.automatica and m.letta_at is null and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'inviate'    then bool_or(m.direzione = 'out')
                                   and (not bool_or(m.direzione = 'in') or bool_or(m.direzione = 'in' and coalesce(m.cartella_voluta, m.cartella) <> 'cestino'))
            when 'archivio'   then bool_or(m.direzione = 'in' and coalesce(m.cartella_voluta, m.cartella) = 'archivio')
                                   and not bool_or(m.direzione = 'in' and not m.automatica and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
            when 'cestino'    then bool_or(m.direzione = 'in' and coalesce(m.cartella_voluta, m.cartella) = 'cestino')
                                   and not bool_or(m.direzione = 'in' and coalesce(m.cartella_voluta, m.cartella) <> 'cestino')
            else true end
          and (p_prima is null or max(m.ricevuto_at) < p_prima)
          and (v_cerca is null or bool_or(
                m.oggetto ilike '%' || v_cerca || '%' or m.da_email ilike '%' || v_cerca || '%'
                or m.da_nome ilike '%' || v_cerca || '%' or m.a ilike '%' || v_cerca || '%'
                or m.testo ilike '%' || v_cerca || '%'))
      ) x
      left join _tc_mail_stati() s on s.casella_id = x.casella_id and s.filo = x.filo
      where case p_vista when 'rispondere' then s.stato = 'rispondere' when 'risolvere' then s.stato = 'risolvere' when 'attesa' then s.stato = 'attesa'
                         when 'risolte' then s.stato = 'risolta' else true end
      order by x.ultima desc
      limit case when p_tag is null then least(greatest(coalesce(p_limite, 50), 1), 200) end) w
    ) y
    where p_tag is null or p_tag = any(y.tag)
    order by y.ultima desc
    limit least(greatest(coalesce(p_limite, 50), 1), 200)
    ) z
  ), '[]'::jsonb));
end;
$function$;

-- Caselle: quante conversazioni aspettano una risposta vera
CREATE OR REPLACE FUNCTION public.tc_mail_caselle()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not app_vede_scheda('mail') then return jsonb_build_object('success', false, 'error', 'Non hai accesso alle mail'); end if;
  return jsonb_build_object('success', true, 'caselle', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'indirizzo', c.indirizzo, 'nome', c.nome, 'brand', coalesce(c.brand, c.store_id, c.id), 'attiva_dal', c.attiva_dal,
      'ultimo_sync_at', c.ultimo_sync_at, 'ultimo_errore', c.ultimo_errore,
      'non_lette', (select count(distinct m.filo) from mail_messaggi m
                     where m.casella_id = c.id and m.direzione = 'in' and not m.automatica and m.letta_at is null
                       and coalesce(m.cartella_voluta, m.cartella) = 'inbox')
      ,'da_rispondere', coalesce(r.n, 0)
      ,'da_risolvere', coalesce(r.risolvere, 0)
    ) order by c.nome, c.indirizzo) from mail_caselle c
      left join (select s.casella_id, count(*) filter (where s.stato = 'rispondere') as n, count(*) filter (where s.stato = 'risolvere') as risolvere
                   from _tc_mail_stati() s where s.stato in ('rispondere', 'risolvere') group by 1) r on r.casella_id = c.id
     where c.attivo
  ), '[]'::jsonb));
end;
$function$;
