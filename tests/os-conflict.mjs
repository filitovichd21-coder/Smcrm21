// node tests/os-conflict.mjs — Node 24. Isolated SQLite, mocked source, no production credentials.
import vm from "node:vm";
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
const tmp=mkdtempSync(join(tmpdir(),'delivery-'));
const sh=readFileSync('install.sh','utf8');
const block=name=>sh.split("cat > "+name+" <<'SM_EOF'\n")[1].split('\nSM_EOF')[0];
mkdirSync(join(tmp,'public'));
writeFileSync(join(tmp,'public/index.html'),block('public/index.html'));
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,storeWorkbook,dataFor,balance,parseDay,osView,syncSheets,gpPush,gpRetry,saveDay,dayDraft,today,GS_SCRIPT,balanceQueue,balanceShape};');
process.env={MOYSKLAD_TOKEN:'mock',DATA_DIR:tmp,SESSION_SECRET:randomUUID(),ADMIN_PASSWORD:randomUUID()};
let db;
try{
  const m=await import(pathToFileURL(join(tmp,'qa.mjs')));
  db=m.db;
 const day=m.today(),owner={role:'owner'},key='demo',tabs=[];
 const grid=()=>Array.from({length:310},()=>Array(12).fill(''));
 let writes=0,lose=false;
 function sheet(name){
  const v=grid(),f=grid();
  function set(i,j,x){
   writes++;
   f[i][j]=String(x).startsWith('=')?x:'';
   v[i][j]=x;
  }
  return {v,f,getName:()=>name,getMaxRows:()=>310,getLastRow:()=>310,
   getRange(i,j,h=1,w=1){
    const read=a=>a.slice(i-1,i-1+h).map(row=>row.slice(j-1,j-1+w));
    return {getValues:()=>read(v),getFormulas:()=>read(f),setValue:x=>set(i-1,j-1,x),
     setValues:a=>a.forEach((r,k)=>r.forEach((x,l)=>set(i-1+k,j-1+l,x)))};
   }};
 }
 const ss={getId:()=>'mock',getName:()=>'Test',getSheets:()=>tabs,insertSheet:n=>{tabs.push(sheet(n));return tabs.at(-1)}};
 function flush(){
  for(const {v,f} of tabs)f.forEach((r,i)=>r.forEach((x,j)=>{
   if(x.startsWith('=SUM'))v[i][j]=v.slice(4,i).reduce((n,row)=>n+Number(row[j]||0),0);
  }));
 }
 const post=vm.runInNewContext(m.GS_SCRIPT(key)+'\ndoPost',{SpreadsheetApp:{getActiveSpreadsheet:()=>ss,flush},
  LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},ContentService:{MimeType:{},createTextOutput:t=>({setMimeType:()=>t})}});
 const send=b=>JSON.parse(post({postData:{contents:JSON.stringify({...b,key})}}));
 m.put('gs_push_cfg',{url:'example',key,on:true});m.put('sheets',['mock']);
 global.fetch=async(_,o)=>{
  const b=JSON.parse(o.body),r=send(b);
  if(lose&&b.balanceV5){lose=false;throw Error('offline')}
  return new Response(JSON.stringify(r));
 };
 const save=(amt,version)=>m.saveDay(owner,{day,version,items:[{sec:'Stock',name:'Test',amt,cur:'USD'}]});
 const a=save(75);
 await m.gpPush(day,true);
 assert.equal(m.balanceQueue(day),undefined);
 const {v,f}=tabs[0];
 assert.equal(v[304][4],75);
 lose=true;
 save(80,a.version);
 await assert.rejects(m.gpPush(day,true),/offline/);
 assert.equal(v[4][4],80);
 const before=writes;
 save(85);
 await m.gpPush(day,true);
 assert.equal(writes,before);
 await m.gpRetry();
 assert.equal(v[304][4],85);
 assert.equal(tabs.length,1);
 assert.throws(()=>save(88,a.version),/изменился/);
 v[4][4]=90;flush();save(95);
 await assert.rejects(m.gpPush(day,true),/сверка/);
 assert.equal(v[4][4],90);
 const ver=m.osView(owner,new URLSearchParams({type:"audit"})).versions[0];
 const pair=m.osView(owner,new URLSearchParams({type:"compare",id:ver.id}));
 assert.equal(pair.remote.total,90);assert.equal(pair.local.total,95);
 assert.equal(m.dayDraft(new URLSearchParams({day})).items[0].amt,95);
 const d='2026-12-21',t=sheet('21.12.2026');tabs.splice(0,1,t);
 t.v[3][5]='USD';t.v[5].splice(2,4,'Stock','X','',100);t.v[136][3]='ИТОГ';t.f[136][5]='=SUM(F3:F135)';flush();
 const p=n=>({day:d,items:[{sec:'Stock',name:'X',local:'',usd:n}],exp:[],total:n});
 const push=(x,y)=>send({target:'mock',balanceV5:{ref:'r',day:d,base:p(x),next:p(y)}});
 assert.equal(push(100,110).shape,m.balanceShape(p(110)));
 assert.equal(t.v[136][5],110);assert.equal(t.f[136][5],'=SUM(F3:F135)');
 t.f[5][5]='=55*2';
 assert.match(push(110,120).conflict,/формула/);
 assert.equal(t.v[5][5],110);
 m.put('gs_push_cfg',{url:'example',key,on:false});
 await new Promise(r=>setImmediate(r));
 console.log('PASS balance queue, lost response, newer edit, conflict, shifted USD, formula protection');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
