/**
 * Foglio quantità per taglia, aperto con un link personale (/quantita#codice), senza account.
 * Grafiche e quantità arrivano solo da tc_quantita_leggi / tc_quantita_salva (sql/fogli-quantita.sql).
 * Si mandano solo le caselle cambiate; ogni 15 secondi si rileggono i numeri scritti dagli altri.
 */
const API='https://gdtlpyowpbwetnovxget.supabase.co/rest/v1/rpc/';
const CHIAVE_API='sb_publishable_bKoXOKF4Pe6yLe1dDHEsRA_U4HUnfTW';   // pubblica, come in supabase-config.js
const CODICE=location.hash.slice(1).trim();
let G=[];
const T=['XS','S','M','L','XL'];
const $=s=>document.querySelector(s);
let per=new Map(),perNome=new Map();
const leggi=k=>{try{return JSON.parse(localStorage.getItem(k))||{}}catch(e){return{}}};
const scrivi=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));return true}catch(e){return false}};
// q = quantità a schermo; attesa = modifiche non ancora salvate; invio = quelle in viaggio
const ATTESA='quantita-attesa-'+CODICE.slice(0,12);
// srv = ultime quantità lette dal database; basi = quant'era nel database la casella quando è stata cambiata qui
let q={},srv={},basi={},attesa={},invio=null,pronto=false,tSalva,prove=0,salvataggi=0;

async function chiama(f,dati,uscita){
  const r=await fetch(API+f,{method:'POST',keepalive:!!uscita,signal:AbortSignal.timeout(15000),
    headers:{apikey:CHIAVE_API,'Content-Type':'application/json'},body:JSON.stringify({p_codice:CODICE,...dati})});
  if(!r.ok)throw new Error('Errore '+r.status);
  return r.json();
}
const caselle={},schede=[];
function disegna(){
$('#calzini').replaceChildren();schede.length=0;
for(const[i,g]of G.entries()){
  const c=document.createElement('div');c.className='c';
  const im=new Image();im.alt='';if(i>11)im.loading='lazy';im.src=g.i;
  const d=document.createElement('div');d.className='d';
  const n=document.createElement('div');n.className='n';
  const num=document.createElement('i');num.textContent=i+1;
  const nome=document.createElement('span');nome.textContent=g.n;n.append(num,nome);
  const t=document.createElement('div');t.className='t';
  caselle[g.h]={};
  for(const k of T){
    const l=document.createElement('label'),s=document.createElement('span'),x=document.createElement('input');
    s.textContent=k;x.type='text';x.inputMode='numeric';x.maxLength=5;x.autocomplete='off';
    x.setAttribute('aria-label',g.n+', taglia '+k);
    x.oninput=()=>{const v=x.value.replace(/\D/g,'');if(v!==x.value)x.value=v;metti(g.h,k,v);segna(g.h,k);salva()};
    x.onfocus=()=>x.select();
    x.onblur=()=>{x.value=q[g.h]?.[k]||''};
    x.onkeydown=e=>{if(e.key==='Enter'){const a=[...document.querySelectorAll('.c:not([hidden]) .t input')];a[a.indexOf(x)+1]?.focus()}};
    l.append(s,x);t.append(l);caselle[g.h][k]=x;
  }
  d.append(n,t);c.append(im,d);$('#calzini').append(c);
  schede.push([c,semplice(g.n)]);
}
}
// Ricerca: tutte le parole scritte, senza badare ad accenti, maiuscole e apostrofi
const semplice=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’`]/g,'');
let trovati=null;   // codici riconosciuti dalla foto, dal più probabile; null = si vedono tutti
function filtra(){
  const parole=semplice($('#cerca').value).split(/\s+/).filter(Boolean);let n=0;
  for(const[i,[c,nome]]of schede.entries()){
    const posto=trovati?trovati.indexOf(G[i].h):0;
    c.hidden=trovati?posto<0:!parole.every(p=>nome.includes(p));
    c.style.order=trovati?posto:'';
    if(!c.hidden)n++;
  }
  let m=0;
  for(const[i,[c,nome]]of stSchede.entries()){
    const posto=trovati?trovati.indexOf(S[i].c):0;
    c.hidden=trovati?posto<0:!parole.every(p=>nome.includes(p));
    c.style.order=trovati?posto:'';
    if(!c.hidden)m++;
  }
  $('#foto').textContent=trovati?'Mostra tutti':'Foto';
  $('#nessuno').hidden=scheda==='stampe'?m>0||!stSchede.length:n>0||!schede.length;
}
function cima(){
  const y=$(scheda==='stampe'?'#stampe':'#calzini').getBoundingClientRect().top+scrollY-$('header').getBoundingClientRect().bottom;
  if(scrollY>y)scrollTo(0,Math.max(0,y));
}
$('#cerca').oninput=()=>{trovati=null;filtra();cima()};
// Foto: la funzione calzino-foto la confronta con tutte le grafiche e risponde con i calzini più probabili
$('#foto').onclick=()=>{
  if(!trovati)return $('#scatto').click();
  trovati=null;filtra();cima();
};
async function rimpicciolisci(file){
  const url=URL.createObjectURL(file),im=new Image();
  try{
    im.src=url;await im.decode();
    const k=Math.min(1,1280/Math.max(im.naturalWidth,im.naturalHeight)),c=document.createElement('canvas');
    c.width=Math.round(im.naturalWidth*k);c.height=Math.round(im.naturalHeight*k);
    const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.drawImage(im,0,0,c.width,c.height);
    return c.toDataURL('image/jpeg',.82).split(',')[1];
  }finally{URL.revokeObjectURL(url)}
}
$('#scatto').onchange=async e=>{
  const f=e.target.files[0];e.target.value='';if(!f)return;
  const b=$('#foto');b.disabled=true;b.textContent='Cerco…';
  try{
    let foto;try{foto=await rimpicciolisci(f)}catch(_){return avviso('Foto non leggibile, riprova.')}
    const r=await fetch(API.replace('/rest/v1/rpc/','/functions/v1/calzino-foto'),{method:'POST',signal:AbortSignal.timeout(60000),
      headers:{apikey:CHIAVE_API,'Content-Type':'application/json'},body:JSON.stringify({codice:CODICE,foto})});
    const j=await r.json();
    if(!j.ok)return avviso(j.error||'Riconoscimento non riuscito, riprova.');
    const noti=j.trovati.filter(h=>per.has(h));
    if(!noti.length)return avviso('Calzino non riconosciuto: inquadra la grafica da vicino e riprova.');
    trovati=noti;$('#cerca').value='';$('#msg').hidden=true;
  }catch(_){avviso('Riconoscimento non riuscito, riprova.')}
  finally{b.disabled=false;filtra();if(trovati)cima()}
};
$('#cerca').onkeydown=e=>{if(e.key==='Enter')e.target.blur()};
new ResizeObserver(()=>$('header').style.setProperty('--su',$('.ce').offsetTop+'px')).observe($('header'));
function metti(h,k,v){
  const n=parseInt(v,10)||0;
  q[h]=q[h]||{};
  if(n)q[h][k]=n;else delete q[h][k];
  if(!Object.keys(q[h]).length)delete q[h];
  caselle[h][k].parentNode.classList.toggle('on',n>0);
}
function salva(){
  if(scheda==='stampe')return;
  const s=Object.fromEntries(T.map(k=>[k,0]));
  for(const g of G)for(const k of T)s[k]+=q[g.h]?.[k]||0;
  const tot=T.reduce((a,k)=>a+s[k],0),b=document.createElement('b');
  b.textContent='Totale '+tot.toLocaleString('it-IT');
  $('#tot').replaceChildren(b,' · '+T.map(k=>k+' '+s[k].toLocaleString('it-IT')).join(' · '));
}
function mostra(nuovo){
  for(const g of G)for(const k of T){
    const v=nuovo[g.h]?.[k]||0;
    if(v===(q[g.h]?.[k]||0))continue;
    caselle[g.h][k].value=v||'';metti(g.h,k,v);segna(g.h,k);
  }
  salva();
}
function stato(t,ko){$('#stato').textContent=t;$('#stato').classList.toggle('ko',!!ko)}
function segna(h,k){
  (basi[h]=basi[h]||{})[k]??=Number(srv[h]?.[k])||0;
  (attesa[h]=attesa[h]||{})[k]=q[h]?.[k]||0;
  tieni();
  if(pronto)stato('Salvo…');
  clearTimeout(tSalva);tSalva=setTimeout(()=>manda(),600);
}
// Le modifiche non ancora salvate restano nel browser come [valore, quant'era prima nel database].
// Riaprendo la pagina si rimandano solo se la casella è ancora com'era: mai un numero vecchio (o uno «Svuota»
// rimasto a metà) sopra quelli scritti dopo, il 17/12/2026 sono andati persi dei numeri.
function tieni(){
  const m=unisci(invio,attesa),o={};
  for(const h in m)for(const k in m[h])(o[h]=o[h]||{})[k]=[m[h][k],basi[h]?.[k]||0];
  scrivi(ATTESA,o);
}
function riprendi(dati){
  const m=leggi(ATTESA),o={};
  for(const h in m)if(per.has(h))for(const k of T){
    const x=m[h]?.[k],ora=Number(dati[h]?.[k])||0;
    if(!Array.isArray(x)||x[1]!==ora||x[0]===ora)continue;
    (o[h]=o[h]||{})[k]=x[0];(basi[h]=basi[h]||{})[k]=ora;
  }
  return o;
}
function unisci(...m){
  const o={};
  for(const x of m)for(const h in x||{})if(per.has(h))o[h]={...o[h],...x[h]};
  return o;
}
async function manda(uscita){
  if(!pronto||invio||!Object.keys(attesa).length)return;
  clearTimeout(tSalva);
  invio=attesa;attesa={};
  try{
    const r=await chiama('tc_quantita_salva',{p_modifiche:invio},uscita);
    if(!r.ok){attesa=unisci(invio,attesa);invio=null;return chiuso()}
    invio=null;prove=0;salvataggi++;ricevi(r.quantita);
    basi={};for(const h in attesa)for(const k in attesa[h])(basi[h]=basi[h]||{})[k]=Number(srv[h]?.[k])||0;
    tieni();
    if(Object.keys(attesa).length)manda();else stato('Salvato');
  }catch(e){
    attesa=unisci(invio,attesa);invio=null;prove++;
    stato('Non ancora salvato, riprovo…',true);
    clearTimeout(tSalva);tSalva=setTimeout(()=>manda(),Math.min(30000,2000*2**prove));
  }
}
function chiuso(){
  pronto=false;$('header').hidden=true;$('#stampe').hidden=true;
  const p=document.createElement('p');p.className='vuoto';
  p.textContent='Link non valido. Usa il link completo che ti è stato inviato.';
  $('#calzini').hidden=false;$('#calzini').replaceChildren(p);
}
function ricevi(dati){
  srv=dati;
  const n=unisci(dati,invio,attesa);
  for(const g of G)for(const k of T){
    const v=Number(n[g.h]?.[k])||0;
    if(v===(q[g.h]?.[k]||0))continue;
    metti(g.h,k,v);
    const x=caselle[g.h][k];if(x!==document.activeElement)x.value=v||'';
  }
  salva();
}
function sblocca(){$('#svuota').disabled=$('#importa').disabled=$('#foto').disabled=false}
async function avvia(){
  if(!CODICE)return chiuso();
  let r;
  try{r=await chiama('tc_quantita_leggi',{})}
  catch(e){stato('Non riesco a caricare, riprovo…',true);setTimeout(avvia,4000);return}
  if(!r.ok)return chiuso();
  G=r.grafiche;per=new Map(G.map(g=>[g.h,g]));perNome=new Map([...G].reverse().map(g=>[norma(g.n),g]));
  $('#nome').textContent=document.title=r.nome;
  disegna();S=r.stampe||[];stPer=new Map(S.map(g=>[g.h,g]));stDisegna();filtra();attesa=riprendi(r.quantita);tieni();ricevi(r.quantita);
  stAttesa=stRiprendi(r.stampe_q||{});stTieni();stRicevi(r.stampe_q||{});
  pronto=true;sblocca();stato('Salvato');manda();stManda();vai(scheda);
}
async function aggiorna(){
  if(!pronto||document.hidden||!innerWidth||invio||stInvio)return;
  const n=salvataggi,sn=stSalvataggi;
  try{
    const r=await chiama('tc_quantita_leggi',{p_solo_quantita:true});
    if(!r.ok)return chiuso();
    // una lettura partita prima di un salvataggio porta numeri vecchi: si scarta
    if(n===salvataggi&&!invio)ricevi(r.quantita);
    if(sn===stSalvataggi&&!stInvio&&r.stampe_q)stRicevi(r.stampe_q);
  }catch(e){}
}
setInterval(aggiorna,15000);
addEventListener('pagehide',()=>{manda(true);stManda(true)});
document.addEventListener('visibilitychange',()=>document.hidden?(manda(true),stManda(true)):aggiorna());
addEventListener('hashchange',()=>location.reload());
let timer;
function avviso(testo,prima){
  $('#msg span').textContent=testo;
  const b=$('#msg button');b.textContent=prima?'Annulla':'Chiudi';
  b.onclick=()=>{if(prima)mostra(prima);$('#msg').hidden=true};
  $('#msg').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('#msg').hidden=true,12000);
}
const copia=()=>JSON.parse(JSON.stringify(q));

// Dentro il gestionale (Scorte): il link da mandare a chi compila dal telefono
$('#link').hidden=window===top;
$('#link').onclick=()=>navigator.clipboard.writeText(location.origin+'/quantita#'+CODICE)
  .then(()=>avviso('Link copiato: si apre dal telefono, senza account.'),()=>avviso('Copia non riuscita: riprova.'));

$('#svuota').onclick=()=>{
  const n=Object.values(q).reduce((a,x)=>a+Object.values(x).reduce((b,v)=>b+v,0),0),c=Object.keys(q).length;
  if(!n)return avviso('Il foglio è già vuoto.');
  $('#quante').textContent=`Vuoi azzerare ${n===1?'1 paio':n.toLocaleString('it-IT')+' paia'} di ${c===1?'1 calzino':c+' calzini'}?`;
  $('#conferma').returnValue='';$('#conferma').showModal();
};
$('#conferma').onclose=()=>{
  if($('#conferma').returnValue!=='si')return;
  const p=copia();mostra({});avviso('Quantità svuotate.',p);
};

$('#esporta').onclick=()=>{
  const cella=v=>/[;"\n]/.test(v)?'"'+String(v).replace(/"/g,'""')+'"':v;
  const st=scheda==='stampe',r=st?[['Codice','Stampa','Pezzi']]:[['Codice','Grafica',...T]];
  if(st)for(const g of S)r.push([g.h,g.n,sq[g.h]||'']);
  else for(const g of G)r.push([g.h,g.n,...T.map(k=>q[g.h]?.[k]||'')]);
  const csv='\ufeff'+r.map(x=>x.map(cella).join(';')).join('\r\n')+'\r\n';
  const o=new Date(),z=n=>String(n).padStart(2,'0');
  const nome=`ciucciami-${st?'stampe':'quantita'}-${o.getFullYear()}-${z(o.getMonth()+1)}-${z(o.getDate())}.csv`;
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  a.download=nome;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
};

function leggiCsv(t){
  t=t.replace(/^﻿/,'');
  const prima=t.split(/\r?\n/,1)[0];
  const sep=[';','\t',','].sort((a,b)=>prima.split(b).length-prima.split(a).length)[0];
  const righe=[];let r=[],c='',v=false;
  for(let i=0;i<t.length;i++){
    const x=t[i];
    if(v){if(x==='"'){if(t[i+1]==='"'){c+='"';i++}else v=false}else c+=x}
    else if(x==='"'&&c==='')v=true;
    else if(x===sep){r.push(c);c=''}
    else if(x==='\n'||x==='\r'){if(x==='\r'&&t[i+1]==='\n')i++;r.push(c);righe.push(r);r=[];c=''}
    else c+=x;
  }
  if(c!==''||r.length){r.push(c);righe.push(r)}
  return righe.filter(r=>r.some(c=>c.trim()));
}
const norma=s=>(s||'').toLowerCase().replace(/[’`]/g,"'").replace(/^calzin[io]\s*-\s*/,'').replace(/\s+/g,' ').trim();

function importa(testo){
  const righe=leggiCsv(testo),testa=(righe.shift()||[]).map(norma);
  const iC=testa.indexOf('codice'),iN=testa.indexOf('grafica'),col=T.map(k=>testa.indexOf(k.toLowerCase()));
  if((iC<0&&iN<0)||col.every(i=>i<0)){avviso('File non importato: servono la colonna Codice o Grafica e le colonne XS, S, M, L, XL.');return}
  const prima=copia(),nuovo=copia(),ignote=[];let ok=0,errati=0;
  for(const r of righe){
    const g=per.get((r[iC]||'').trim())||perNome.get(norma(r[iN]));
    if(!g){ignote.push((r[iN]||r[iC]||'senza nome').trim());continue}
    ok++;
    T.forEach((k,j)=>{
      if(col[j]<0)return;
      const v=(r[col[j]]||'').trim();
      if(v&&!/^\d{1,5}([.,]0+)?$/.test(v)){errati++;return}
      (nuovo[g.h]=nuovo[g.h]||{})[k]=parseInt(v,10)||0;
    });
  }
  mostra(nuovo);
  let m=ok===1?'1 grafica importata.':ok+' grafiche importate.';
  if(ignote.length)m+=` Non trovate: ${ignote.slice(0,3).join(', ')}${ignote.length>3?` e altre ${ignote.length-3}`:''}.`;
  if(errati)m+=` Quantità non valide, lasciate com'erano: ${errati}.`;
  avviso(m,prima);
}
$('#importa').onclick=()=>$('#file').click();
$('#file').onchange=async e=>{
  const f=e.target.files[0];if(!f)return;
  const b=await f.arrayBuffer();e.target.value='';
  let t;try{t=new TextDecoder('utf-8',{fatal:true}).decode(b)}catch(_){t=new TextDecoder('windows-1252').decode(b)}
  importa(t);
};

// ── Scheda Stampe: i file di stampa dei calzini con una quantità sola, senza taglia ──
// Stesse regole dei calzini: si mandano solo le caselle cambiate, quelle non salvate restano nel browser
// e si rimandano solo se nel database la casella è ancora com'era (tc_quantita_stampe_salva, sql/fogli-quantita-stampe.sql)
let S=[],stPer=new Map(),sq={},stSrv={},stBasi={},stAttesa={},stInvio=null,stT,stProve=0,stSalvataggi=0;
const stCaselle={},stSchede=[],ST_ATTESA='quantita-stampe-attesa-'+CODICE.slice(0,12);
let scheda=localStorage.getItem('quantita-scheda')==='stampe'?'stampe':'calzini';
function stDisegna(){
  $('#stampe').replaceChildren();stSchede.length=0;
  for(const[i,g]of S.entries()){
    const c=document.createElement('label');c.className='s';
    const im=new Image();im.alt='';im.loading='lazy';im.src=g.i;
    const nome=document.createElement('span');nome.className='n';nome.textContent=g.n;
    const x=document.createElement('input');
    x.type='text';x.inputMode='numeric';x.maxLength=5;x.autocomplete='off';x.placeholder='0';
    x.setAttribute('aria-label',g.n+', pezzi');
    x.oninput=()=>{const v=x.value.replace(/\D/g,'');if(v!==x.value)x.value=v;stMetti(g.h,v);stSegna(g.h);stTotale()};
    x.onfocus=()=>x.select();
    x.onblur=()=>{x.value=sq[g.h]||''};
    x.onkeydown=e=>{if(e.key==='Enter'){const a=[...document.querySelectorAll('.s:not([hidden]) input')];a[a.indexOf(x)+1]?.focus()}};
    c.append(im,nome,x);$('#stampe').append(c);
    stCaselle[g.h]=x;stSchede.push([c,semplice(g.n)]);
  }
}
function stMetti(h,v){
  const n=parseInt(v,10)||0;
  if(n)sq[h]=n;else delete sq[h];
  stCaselle[h].parentNode.classList.toggle('on',n>0);
}
function stTotale(){
  if(scheda!=='stampe')return;
  const tot=S.reduce((a,g)=>a+(sq[g.h]||0),0),con=S.filter(g=>sq[g.h]).length,b=document.createElement('b');
  b.textContent='Totale '+tot.toLocaleString('it-IT');
  $('#tot').replaceChildren(b,` · ${con.toLocaleString('it-IT')} di ${S.length.toLocaleString('it-IT')} stampe`);
}
function stSegna(h){
  stBasi[h]??=Number(stSrv[h])||0;
  stAttesa[h]=sq[h]||0;
  stTieni();
  if(pronto)stato('Salvo…');
  clearTimeout(stT);stT=setTimeout(()=>stManda(),600);
}
function stTieni(){
  const m={...stInvio,...stAttesa},o={};
  for(const h in m)if(stPer.has(h))o[h]=[m[h],stBasi[h]||0];
  scrivi(ST_ATTESA,o);
}
function stRiprendi(dati){
  const m=leggi(ST_ATTESA),o={};
  for(const h in m){
    const x=m[h],ora=Number(dati[h])||0;
    if(!stPer.has(h)||!Array.isArray(x)||x[1]!==ora||x[0]===ora)continue;
    o[h]=x[0];stBasi[h]=ora;
  }
  return o;
}
async function stManda(uscita){
  if(!pronto||stInvio||!Object.keys(stAttesa).length)return;
  clearTimeout(stT);
  stInvio=stAttesa;stAttesa={};
  try{
    const r=await chiama('tc_quantita_stampe_salva',{p_modifiche:stInvio},uscita);
    if(!r.ok){stAttesa={...stInvio,...stAttesa};stInvio=null;return chiuso()}
    stInvio=null;stProve=0;stSalvataggi++;stRicevi(r.stampe_q);
    stBasi={};for(const h in stAttesa)stBasi[h]=Number(stSrv[h])||0;
    stTieni();
    if(Object.keys(stAttesa).length)stManda();else stato('Salvato');
  }catch(e){
    stAttesa={...stInvio,...stAttesa};stInvio=null;stProve++;
    stato('Non ancora salvato, riprovo…',true);
    clearTimeout(stT);stT=setTimeout(()=>stManda(),Math.min(30000,2000*2**stProve));
  }
}
function stRicevi(dati){
  stSrv=dati;
  const n={...dati,...stInvio,...stAttesa};
  for(const g of S){
    const v=Number(n[g.h])||0;
    if(v===(sq[g.h]||0))continue;
    stMetti(g.h,v);
    const x=stCaselle[g.h];if(x!==document.activeElement)x.value=v||'';
  }
  stTotale();
}
function vai(s){
  scheda=s;try{localStorage.setItem('quantita-scheda',s)}catch(e){}
  const st=s==='stampe';
  $('#calzini').hidden=st;$('#stampe').hidden=!st;
  $('#sk-calzini').classList.toggle('on',!st);$('#sk-stampe').classList.toggle('on',st);
  $('#sk-calzini').setAttribute('aria-pressed',!st);$('#sk-stampe').setAttribute('aria-pressed',st);
  $('#svuota').hidden=$('#importa').hidden=st;
  $('#cerca').placeholder=st?'Cerca una stampa':'Cerca un calzino';$('#cerca').setAttribute('aria-label',$('#cerca').placeholder);
  if(st)stTotale();else salva();
  filtra();
}
$('#sk-calzini').onclick=()=>{if(scheda!=='calzini'){vai('calzini');scrollTo(0,0)}};
$('#sk-stampe').onclick=()=>{if(scheda!=='stampe'){vai('stampe');scrollTo(0,0)}};
avvia();
