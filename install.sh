#!/bin/bash
set -e
mkdir -p ~/sm-crm/public && cd ~/sm-crm
cat > server.js <<'SM_EOF'
import http from 'node:http';
import {readFileSync,mkdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import crypto from 'node:crypto';
const {MOYSKLAD_TOKEN:TOKEN,ADMIN_PASSWORD:PASS,SESSION_SECRET:SECRET,PORT=3000,SYNC_MIN=10,DATA_DIR='./data'}=process.env;
if(!TOKEN||!PASS||!SECRET){console.error('Заполните MOYSKLAD_TOKEN, ADMIN_PASSWORD и SESSION_SECRET в файле .env');process.exit(1)}
mkdirSync(DATA_DIR,{recursive:true});
const db=new DatabaseSync(DATA_DIR+'/sm.db');
db.exec('CREATE TABLE IF NOT EXISTS snap(k TEXT PRIMARY KEY,v TEXT,t INTEGER)');
const put=(k,v)=>db.prepare('INSERT INTO snap(k,v,t) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,t=excluded.t').run(k,JSON.stringify(v),Date.now());
const get=(k,d)=>{const r=db.prepare('SELECT v FROM snap WHERE k=?').get(k);return r?JSON.parse(r.v):d};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const MS='https://api.moysklad.ru/api/remap/1.2';
async function ms(p){
  const r=await fetch(MS+p,{headers:{Authorization:'Bearer '+TOKEN,Accept:'application/json;charset=utf-8'}});
  if(r.status==429){await sleep(3500);return ms(p)}
  if(!r.ok)throw new Error('МойСклад '+r.status+': '+(await r.text()).slice(0,200));
  return r.json();
}
async function all(p){
  let off=0;const rows=[];
  for(;;){
    const j=await ms(p+(p.includes('?')?'&':'?')+'limit=1000&offset='+off);
    rows.push(...j.rows);off+=1000;
    if(off>=j.meta.size)break;
    await sleep(200);
  }
  return rows;
}
let busy=false;
async function sync(){
  if(busy)return;busy=true;
  const st={t:Date.now(),ok:false,err:''};
  try{
    const d0=new Date(Date.now()-90*864e5).toISOString().slice(0,19).replace('T',' ');
    const stock=await all('/report/stock/all');
    put('stock',stock.map(r=>({n:r.name,c:r.code||r.article||'',q:r.stock||0,res:r.reserve||0,tr:r.inTransit||0,cost:(r.price||0)/100,p:(r.salePrice||0)/100})));
    const sales=await all('/entity/demand?order=moment,desc&expand=agent&filter='+encodeURIComponent('moment>='+d0));
    put('sales',sales.map(r=>({n:r.name,d:(r.moment||'').slice(0,10),cl:r.agent?.name||'',sum:(r.sum||0)/100})));
    st.ok=true;
  }catch(e){st.err=String(e.message||e);console.error(st.err)}
  put('status',st);busy=false;
}
const sign=s=>crypto.createHmac('sha256',SECRET).update(s).digest('hex');
const mk=()=>{const e=Date.now()+7*864e5;return e+'.'+sign(String(e))};
const authed=c=>{const m=/sm=(\d+)\.([a-f0-9]{64})/.exec(c||'');return !!m&&+m[1]>Date.now()&&crypto.timingSafeEqual(Buffer.from(sign(m[1])),Buffer.from(m[2]))};
const h=s=>crypto.createHash('sha256').update(String(s)).digest();
const html=readFileSync(new URL('./public/index.html',import.meta.url));
const tries={};
http.createServer(async(q,s)=>{
  const j=(c,o)=>{s.writeHead(c,{'content-type':'application/json'});s.end(JSON.stringify(o))};
  const body=()=>new Promise(r=>{let b='';q.on('data',x=>{b+=x;if(b.length>1e5)q.destroy()});q.on('end',()=>{try{r(JSON.parse(b||'{}'))}catch{r({})}})});
  const u=q.url.split('?')[0];
  try{
    if(u=='/'){s.writeHead(200,{'content-type':'text/html;charset=utf-8','cache-control':'no-store'});return s.end(html)}
    if(u=='/api/login'&&q.method=='POST'){
      const ip=q.headers['x-forwarded-for']||q.socket.remoteAddress,n=tries[ip]=(tries[ip]||0)+1;
      setTimeout(()=>{tries[ip]=Math.max(0,(tries[ip]||1)-1)},6e5);
      if(n>10)return j(429,{err:'Слишком много попыток, подождите 10 минут'});
      const {password=''}=await body();
      if(!crypto.timingSafeEqual(h(password),h(PASS)))return j(401,{err:'Неверный пароль'});
      const sec=q.headers['x-forwarded-proto']=='https'?'; Secure':'';
      s.setHeader('set-cookie','sm='+mk()+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800'+sec);
      return j(200,{ok:1});
    }
    if(u=='/api/logout'){s.setHeader('set-cookie','sm=; Path=/; Max-Age=0');return j(200,{ok:1})}
    if(!authed(q.headers.cookie))return j(401,{err:'auth'});
    if(u=='/api/data')return j(200,{stock:get('stock',[]),sales:get('sales',[]),status:get('status',null),every:+SYNC_MIN});
    if(u=='/api/sync'&&q.method=='POST'){await sync();return j(200,get('status',{}))}
    j(404,{err:'not found'});
  }catch(e){console.error(e);j(500,{err:'server'})}
}).listen(PORT,()=>console.log('Space market CRM: порт '+PORT));
sync();setInterval(sync,SYNC_MIN*60000);
SM_EOF
cat > package.json <<'SM_EOF'
{"name":"sm-crm","version":"1.0.0","type":"module","private":true,"scripts":{"start":"node server.js"}}
SM_EOF
cat > Dockerfile <<'SM_EOF'
FROM node:24-slim
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
ENV DATA_DIR=/data
CMD ["node","--disable-warning=ExperimentalWarning","server.js"]
SM_EOF
cat > docker-compose.yml <<'SM_EOF'
services:
  app:
    build: .
    restart: unless-stopped
    env_file: .env
    volumes: ["data:/data"]
    ports: ["3000:3000"]
  caddy:
    image: caddy:2
    profiles: ["https"]
    restart: unless-stopped
    ports: ["80:80","443:443"]
    environment:
      - DOMAIN=${DOMAIN}
    volumes: ["./Caddyfile:/etc/caddy/Caddyfile","caddy:/data"]
volumes:
  data:
  caddy:
SM_EOF
cat > Caddyfile <<'SM_EOF'
{$DOMAIN} {
  reverse_proxy app:3000
}
SM_EOF
cat > .env.example <<'SM_EOF'
MOYSKLAD_TOKEN=вставьте_токен_только_для_чтения
ADMIN_PASSWORD=придумайте_длинный_пароль
SESSION_SECRET=случайная_строка_32_символа
SYNC_MIN=10
DOMAIN=
SM_EOF
cat > README.md <<'SM_EOF'
Space market CRM. Запуск:
1) cp .env.example .env && nano .env
2) без домена: docker compose up -d --build   (сайт: http://IP-сервера:3000)
   с доменом:  docker compose --profile https up -d --build  (сайт: https://ваш-домен)
Обновление данных из МойСклад: каждые SYNC_MIN минут.
SM_EOF
cat > public/index.html <<'SM_EOF'
<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>Space market — управление</title>
<style>
:root{--bg:#fff;--ink:#0a0a0a;--mute:#6b6b6b;--line:#e4e4e4;--soft:#f5f5f5;--warn:#b42318}
@media(prefers-color-scheme:dark){:root{--bg:#000;--ink:#f5f5f5;--mute:#9a9a9a;--line:#262626;--soft:#111;--warn:#ff8a7a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
h1,h2,h3{margin:0;letter-spacing:-.02em}button,input{font:inherit;color:inherit}input{background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px;width:100%}
.btn{background:var(--ink);color:var(--bg);border:0;border-radius:999px;padding:9px 18px;font-weight:600;cursor:pointer}.btn.o{background:none;color:var(--ink);border:1px solid var(--line)}
#login{max-width:340px;margin:18vh auto;padding:20px}#login form{display:grid;gap:10px;margin-top:16px}.err{color:var(--warn);min-height:1.4em}
header{display:flex;gap:6px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--line);overflow-x:auto;position:sticky;top:0;background:var(--bg)}
header b{margin-right:10px}header button{background:none;border:0;padding:7px 13px;border-radius:999px;color:var(--mute);cursor:pointer;white-space:nowrap}header button.on{background:var(--ink);color:var(--bg)}
main{max-width:1100px;margin:0 auto;padding:20px 16px 60px}.hero{background:var(--ink);color:var(--bg);border-radius:18px;padding:24px;margin-bottom:12px}.hero .big{font-size:clamp(32px,8vw,60px);font-weight:700;letter-spacing:-.04em;line-height:1.05;margin:4px 0 16px}
.bars{display:flex;align-items:flex-end;gap:5px;height:90px}.bars div{flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:100%;font-size:10px;text-align:center}.bars i{display:block;background:var(--bg);border-radius:3px 3px 0 0;min-height:2px}
.g{display:grid;gap:12px;grid-template-columns:repeat(4,1fr);margin-bottom:12px}.g2{grid-template-columns:1fr 1fr}.c{border:1px solid var(--line);border-radius:12px;padding:14px}.k{color:var(--mute);font-size:13px}.v{font-size:22px;font-weight:600;letter-spacing:-.03em}
.r{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)}.r:last-child{border:0}.w{color:var(--warn)}
.t{overflow-x:auto;border:1px solid var(--line);border-radius:12px;margin-top:10px}table{width:100%;border-collapse:collapse;min-width:640px;font-size:14px}th{text-align:left;color:var(--mute);font-weight:500;padding:9px;border-bottom:1px solid var(--ink)}td{padding:8px 9px;border-bottom:1px solid var(--line)}
@media(max-width:760px){.g{grid-template-columns:1fr 1fr}.g2{grid-template-columns:1fr}}
</style></head><body>
<div id="login" hidden><h1>Space market</h1><p class="k">Вход в панель управления</p><form id="lf"><input id="pw" type="password" placeholder="Пароль" autocomplete="current-password" required><button class="btn">Войти</button><div class="err" id="err"></div></form></div>
<div id="app" hidden><header id="nav"></header><main id="main"></main></div>
<script>
const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])),R=n=>Math.round(n||0).toLocaleString('ru-RU')+' ₽';
let D,tab='dash';const TABS={dash:'Дашборд',sales:'Продажи',stock:'Склад',adm:'Управление'};
const show=a=>{$('#login').hidden=a;$('#app').hidden=!a};
async function load(){const r=await fetch('/api/data');if(r.status==401)return show(0);D=await r.json();show(1);draw()}
$('#lf').onsubmit=async e=>{e.preventDefault();const r=await fetch('/api/login',{method:'POST',body:JSON.stringify({password:$('#pw').value})});if(r.ok){$('#pw').value='';$('#err').textContent='';load()}else $('#err').textContent=(await r.json()).err};
function draw(){$('#nav').innerHTML='<b>Space market</b>'+Object.entries(TABS).map(([k,v])=>`<button class="${k==tab?'on':''}" data-t="${k}">${v}</button>`).join('');$('#main').innerHTML=V[tab]();if(tab=='sales'||tab=='stock')rows('')}
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.t){tab=b.dataset.t;draw()}
if(b.id=='sy'){b.textContent='Обновляю…';b.disabled=true;await fetch('/api/sync',{method:'POST'});load()}
if(b.id=='lo'){await fetch('/api/logout');show(0)}});
document.addEventListener('input',e=>{if(e.target.id=='q')rows(e.target.value)});
function rows(q){q=q.toLowerCase();const el=$('#tb');if(!el)return;
if(tab=='sales')el.innerHTML=D.sales.filter(s=>(s.n+s.cl).toLowerCase().includes(q)).slice(0,200).map(s=>`<tr><td>${s.d}</td><td>${esc(s.n)}</td><td>${esc(s.cl)}</td><td>${R(s.sum)}</td></tr>`).join('');
else el.innerHTML=[...D.stock].sort((a,b)=>b.q*b.cost-a.q*a.cost).filter(x=>(x.n+x.c).toLowerCase().includes(q)).slice(0,300).map(x=>`<tr><td>${esc(x.n)}</td><td>${esc(x.c)}</td><td class="${x.q<=3&&x.q>0?'w':''}">${x.q}</td><td>${x.res}</td><td>${x.tr}</td><td>${R(x.cost)}</td><td>${R(x.p)}</td></tr>`).join('')}
const wait=()=>`<div class="c">Первая загрузка данных из «МойСклад» ещё идёт или завершилась ошибкой. Откройте «Управление» и нажмите «Синхронизировать».</div>`;
const V={
dash(){if(!D.status||!D.stock.length&&!D.sales.length)return wait();
const m=new Date().toISOString().slice(0,7),ms=D.sales.filter(s=>s.d.startsWith(m)),rev=ms.reduce((a,s)=>a+s.sum,0),st=D.stock.filter(x=>x.q>0),cost=st.reduce((a,x)=>a+x.q*x.cost,0),ret=st.reduce((a,x)=>a+x.q*x.p,0);
const day={};D.sales.forEach(s=>day[s.d]=(day[s.d]||0)+s.sum);const ks=Object.keys(day).sort().slice(-14),mx=Math.max(1,...ks.map(k=>day[k]));
const cl={};ms.forEach(s=>cl[s.cl]=(cl[s.cl]||0)+s.sum);const top=Object.entries(cl).sort((a,b)=>b[1]-a[1]).slice(0,6);
const low=st.filter(x=>x.q<=3).sort((a,b)=>a.q-b.q).slice(0,8),tr=D.stock.filter(x=>x.tr>0).sort((a,b)=>b.tr-a.tr).slice(0,8);
return `<div class="hero"><div style="opacity:.65;font-size:13px">Отгрузки за месяц</div><div class="big">${R(rev)}</div><div class="bars">${ks.map(k=>`<div><i style="height:${day[k]/mx*80}%"></i>${k.slice(5)}</div>`).join('')}</div></div>
<div class="g"><div class="c"><div class="k">Отгрузок</div><div class="v">${ms.length}</div></div><div class="c"><div class="k">Средний чек</div><div class="v">${R(ms.length?rev/ms.length:0)}</div></div><div class="c"><div class="k">Склад по себестоимости</div><div class="v">${R(cost)}</div></div><div class="c"><div class="k">Склад по цене продажи</div><div class="v">${R(ret)}</div></div></div>
<div class="g g2"><div class="c"><h3>Заканчивается</h3>${low.map(x=>`<div class="r"><span>${esc(x.n)}</span><b class="w">${x.q} шт.</b></div>`).join('')||'<span class="k">Нет</span>'}</div><div class="c"><h3>В пути</h3>${tr.map(x=>`<div class="r"><span>${esc(x.n)}</span><b>${x.tr} шт.</b></div>`).join('')||'<span class="k">Нет</span>'}</div></div>
<div class="c"><h3>Лучшие клиенты месяца</h3>${top.map(x=>`<div class="r"><span>${esc(x[0])}</span><b>${R(x[1])}</b></div>`).join('')||'<span class="k">Нет данных</span>'}</div>`},
sales(){return `<h2>Продажи</h2><p class="k">Отгрузки из «МойСклад» за 90 дней</p><input id="q" placeholder="Поиск по номеру или клиенту"><div class="t"><table><tr><th>Дата</th><th>Номер</th><th>Клиент</th><th>Сумма</th></tr><tbody id="tb"></tbody></table></div>`},
stock(){return `<h2>Склад</h2><p class="k">Остатки из «МойСклад»</p><input id="q" placeholder="Поиск по названию или коду"><div class="t"><table><tr><th>Товар</th><th>Код</th><th>Остаток</th><th>Резерв</th><th>В пути</th><th>Себестоимость</th><th>Цена</th></tr><tbody id="tb"></tbody></table></div>`},
adm(){const s=D.status;return `<h2>Управление</h2><div class="c" style="margin:12px 0"><div class="r"><span>Последняя синхронизация</span><b>${s?new Date(s.t).toLocaleString('ru-RU'):'ещё не было'}</b></div><div class="r"><span>Статус</span><b class="${s&&!s.ok?'w':''}">${s?(s.ok?'успешно':'ошибка'):'—'}</b></div>${s&&s.err?`<div class="r"><span class="w">${esc(s.err)}</span></div>`:''}<div class="r"><span>Автообновление</span><b>каждые ${D.every} мин</b></div><div class="r"><span>Товаров / отгрузок</span><b>${D.stock.length} / ${D.sales.length}</b></div></div><div style="display:flex;gap:8px"><button class="btn" id="sy">Синхронизировать</button><button class="btn o" id="lo">Выйти</button></div><p class="k" style="margin-top:18px">Скоро: загрузка файла выгрузки Авито и баланс из Google Таблицы.</p>`}};
load();
</script></body></html>
SM_EOF
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
if [ ! -f .env ]; then
  echo
  echo "=== Настройка. Вводите текст прямо здесь и нажимайте Enter ==="
  [ -n "${MOYSKLAD_TOKEN:-}" ] || read -r -p "Токен МойСклад (только чтение): " MOYSKLAD_TOKEN </dev/tty
  [ -n "${ADMIN_PASSWORD:-}" ] || read -r -p "Придумайте пароль для входа на сайт: " ADMIN_PASSWORD </dev/tty
  SECRET=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  printf 'MOYSKLAD_TOKEN=%s\nADMIN_PASSWORD=%s\nSESSION_SECRET=%s\nSYNC_MIN=10\nDOMAIN=\n' "$MOYSKLAD_TOKEN" "$ADMIN_PASSWORD" "$SECRET" > .env
  chmod 600 .env
fi
docker compose up -d --build
IP=$(curl -s https://api.ipify.org || echo IP-сервера)
clear 2>/dev/null || true
echo "Готово. Откройте на телефоне: http://$IP:3000"
