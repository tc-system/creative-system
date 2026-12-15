-- ════════════════════════════════════════════════════════
-- T&C Factory — Sigla della provincia da CAP e città
--
-- tc_provincia(cap, citta) → 'VR' (null se non si può dire con certezza). Serve agli svincoli GLS: la provincia
-- è obbligatoria e il cliente spesso non la scrive. Gli ordini di Shopify hanno il nome intero («Verona»).
-- Si guarda, in ordine: lo stesso CAP negli ordini, la stessa città, i CAP con le stesse prime 3 cifre se concordano.
-- ════════════════════════════════════════════════════════

create or replace function tc_sigla_provincia(p text) returns text
language sql immutable set search_path = public as $$
  with k as (select regexp_replace(translate(lower(coalesce(p, '')), 'àèéìòù', 'aeeiou'), '[^a-z]', '', 'g') as n)
  select case when length(trim(p)) = 2 then upper(trim(p)) else (
    select s from (values
      ('agrigento','AG'),('alessandria','AL'),('ancona','AN'),('aosta','AO'),('valledaosta','AO'),('arezzo','AR'),('ascolipiceno','AP'),('asti','AT'),
      ('avellino','AV'),('bari','BA'),('barlettaandriatrani','BT'),('belluno','BL'),('benevento','BN'),('bergamo','BG'),('biella','BI'),('bologna','BO'),
      ('bolzano','BZ'),('bozen','BZ'),('brescia','BS'),('brindisi','BR'),('cagliari','CA'),('caltanissetta','CL'),('campobasso','CB'),('caserta','CE'),
      ('catania','CT'),('catanzaro','CZ'),('chieti','CH'),('como','CO'),('cosenza','CS'),('cremona','CR'),('crotone','KR'),('cuneo','CN'),('enna','EN'),
      ('fermo','FM'),('ferrara','FE'),('firenze','FI'),('foggia','FG'),('forlicesena','FC'),('frosinone','FR'),('genova','GE'),('gorizia','GO'),
      ('grosseto','GR'),('imperia','IM'),('isernia','IS'),('laspezia','SP'),('laquila','AQ'),('latina','LT'),('lecce','LE'),('lecco','LC'),('livorno','LI'),
      ('lodi','LO'),('lucca','LU'),('macerata','MC'),('mantova','MN'),('massacarrara','MS'),('massaecarrara','MS'),('matera','MT'),('messina','ME'),
      ('milano','MI'),('modena','MO'),('monzaebrianza','MB'),('monzaedellabrianza','MB'),('monzabrianza','MB'),('napoli','NA'),('novara','NO'),('nuoro','NU'),
      ('oristano','OR'),('padova','PD'),('palermo','PA'),('parma','PR'),('pavia','PV'),('perugia','PG'),('pesaroeurbino','PU'),('pescara','PE'),
      ('piacenza','PC'),('pisa','PI'),('pistoia','PT'),('pordenone','PN'),('potenza','PZ'),('prato','PO'),('ragusa','RG'),('ravenna','RA'),
      ('reggiocalabria','RC'),('reggiodicalabria','RC'),('reggioemilia','RE'),('reggionellemilia','RE'),('rieti','RI'),('rimini','RN'),('roma','RM'),
      ('rovigo','RO'),('salerno','SA'),('sassari','SS'),('savona','SV'),('siena','SI'),('siracusa','SR'),('sondrio','SO'),('sudsardegna','SU'),
      ('taranto','TA'),('teramo','TE'),('terni','TR'),('torino','TO'),('trapani','TP'),('trento','TN'),('treviso','TV'),('trieste','TS'),('udine','UD'),
      ('varese','VA'),('venezia','VE'),('verbanocusioossola','VB'),('vercelli','VC'),('verona','VR'),('vibovalentia','VV'),('vicenza','VI'),('viterbo','VT')
    ) as t(nome, s), k where t.nome = k.n) end
$$;

create or replace function tc_provincia(p_cap text, p_citta text default null) returns text
language plpgsql stable security definer set search_path = public as $$
declare v_cap text := trim(coalesce(p_cap, '')); v_citta text := lower(trim(coalesce(p_citta, ''))); v text;
begin
  if v_cap ~ '^\d{5}$' then
    select s into v from (select tc_sigla_provincia(indirizzo->>'provincia') s from shopify_orders
      where indirizzo->>'cap' = v_cap and indirizzo->>'paese' = 'IT') q where s is not null group by s order by count(*) desc limit 1;
    if v is not null then return v; end if;
  end if;
  if length(v_citta) >= 3 then
    -- Stessa città; due comuni con lo stesso nome in province diverse: solo se il CAP comincia uguale
    select min(s) into v from (select tc_sigla_provincia(indirizzo->>'provincia') s from shopify_orders
      where lower(trim(indirizzo->>'citta')) = v_citta and indirizzo->>'paese' = 'IT'
        and (v_cap = '' or left(indirizzo->>'cap', 2) = left(v_cap, 2))) q where s is not null having count(distinct s) = 1;
    if v is not null then return v; end if;
  end if;
  if v_cap ~ '^\d{5}$' then
    select min(s) into v from (select tc_sigla_provincia(indirizzo->>'provincia') s from shopify_orders
      where left(indirizzo->>'cap', 3) = left(v_cap, 3) and indirizzo->>'paese' = 'IT') q where s is not null having count(distinct s) = 1;
  end if;
  return v;
end;
$$;
revoke execute on function tc_provincia(text, text) from public, anon;
grant execute on function tc_provincia(text, text) to authenticated, service_role;
