// node tests/exchange.mjs — Node 24. Isolated SQLite, mocked source, no production credentials.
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
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,saveSale,saveCp,pay,del,deliverySettings,flushSales,GS_SCRIPT,today,FX,salesFeed,exchange,exchangeTick,duplicateDays,savePurchase,saveDebt,observeDraft,hubRows,sendDrafts,initKeys,readDraftChanges};');
process.env={MOYSKLAD_TOKEN:'mock',DATA_DIR:tmp,SESSION_SECRET:randomUUID(),ADMIN_PASSWORD:randomUUID()};
let db;
try{
  const m=await import(pathToFileURL(join(tmp,'qa.mjs')));
  db=m.db;
  const owner={id:1,role:'owner'},cfg=b=>m.exchange(owner,b);
  const {runInNewContext}=await import('node:vm');
  await assert.rejects(m.exchange({role:'admin'},{}),/владелец/);
  assert.deepEqual([...m.duplicateDays([{name:'01.01.2026'},{name:'01.01.2026 '},{name:'02.01.2026'}])],['2026-01-01']);
  const tabs=new Map(),target='a'.repeat(32);
  const ss={getName:()=>'QA',getId:()=>target,getSheetByName:k=>tabs.get(k),
    insertSheet(k){
      const rows=[];
      const t={rows,getLastRow:()=>rows.length,getMaxRows:()=>1000,setFrozenRows(){},
        getRange:(i,j,n,w)=>({setValue:v=>{rows[i-1][j-1]=v},getValues:()=>structuredClone(rows.slice(i-1,i-1+n)),getFormulas:()=>Array.from({length:n},()=>Array(w).fill('')),
          setValues(v){v.forEach((r,p)=>rows[i-1+p]=structuredClone(r));return this},
          setBackground(){return this},setFontColor(){return this},setFontWeight(){return this}})};
      tabs.set(k,t);return t;
    }};
  const post=runInNewContext((await cfg({})).script+'\ndoPost',{
    Utilities:{getUuid:randomUUID},DriveApp:{Access:{PRIVATE:1},getFileById:()=>({getSharingAccess:()=>1})},
    SpreadsheetApp:{getActiveSpreadsheet:()=>ss,flush(){}},
    LockService:{getScriptLock:()=>({waitLock(){},hasLock:()=>true,releaseLock(){}})},
    ContentService:{MimeType:{},createTextOutput:t=>({setMimeType:()=>t})}});
  let lose=false;
  globalThis.fetch=async(url,o)=>{
    assert.equal(url,'https://script.google.com/macros/s/demo/exec');
    const reply=post({postData:{contents:o.body}});
    if(lose&&!JSON.parse(o.body).read){lose=false;throw Error('timeout')}
    return new Response(reply);
  };
  const initial={city:'Иркутск',cur:'USD',paid:0,items:[{name:'A',qty:1,price:22}]};
  const sale=m.saveSale(owner,initial);
  m.savePurchase(owner,initial);
  m.saveDebt(owner,{amount:10,cur:'USD',dir:'we_owe'});
  m.put('stock',[{msId:randomUUID(),n:'A',q:5,tr:2,res:1}]);
  await cfg({action:'connect',target,url:'https://script.google.com/macros/s/demo/exec',edit:true});
  const tick=async()=>{const s=await cfg({action:'run'});assert.equal(s.status.error,undefined,s.status.error);return s};
  await tick();assert.equal(tabs.size,5);
  const rows=k=>tabs.get('CRM · '+k).rows;
  rows('Продажи')[1][8]='A × 2 × 22';
  rows('Долги')[1][6]=15;
  rows('Закупки')[1][9]='Получен';
  await tick();
  assert.equal(rows('Продажи')[1][6],44);
  assert.equal(db.prepare('SELECT amount FROM debts').get().amount,15);
  assert.equal(db.prepare('SELECT status FROM purchases').get().status,'Получен');
  rows('Продажи')[1][10]=12;rows('Продажи')[1][11]='Карта';
  lose=true;await m.exchangeTick();await tick();await tick();
  assert.equal(rows('Оплаты').length,2);
  assert.equal(rows('Продажи')[1][7],12);
  assert.equal(rows('Продажи')[1][10],'');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payments').get().n,1);
  rows('Продажи')[1][8]='A × 3 × 22';
  m.saveSale(owner,{...initial,id:sale.id,items:[{name:'A',qty:4,price:22}]});
  const report=await tick();assert.equal(report.count,1);
  assert.equal(rows('Продажи')[1][8],'A × 3 × 22');
  assert.equal(db.prepare('SELECT total FROM sales').get().total,88);
  const {k,at}=report.review[0];
  await cfg({action:'resolve',k,at,choice:'crm'});await tick();
  assert.equal(rows('Продажи')[1][6],88);
  rows('Продажи').push(['','В CRM','',m.today(),'','USD',100,'','A × 2 × 50','Москва','','']);
  await tick();await tick();
  assert.equal(rows('Продажи').length,3);
  assert.equal(rows('Продажи')[2][1],'CRM');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sales').get().n,2);
  rows('Остатки')[1][6]=10000;assert.equal((await tick()).count,1);
  assert.equal(m.get('stock')[0].q,5);
  await cfg({action:'stop'});rows('Долги')[1][6]=25;
  await m.exchangeTick();assert.equal(db.prepare('SELECT amount FROM debts').get().amount,15);
  const org=randomUUID(),store=randomUUID(),walkIn=randomUUID(),currency=randomUUID(),expense=randomUUID();
  m.FX.ids[currency]='USD';
  const cid=m.saveCp(owner,{name:'Поставщик',type:'both'}).id;
  db.prepare('UPDATE cps SET ms_id=? WHERE id=?').run(walkIn,cid);
  m.put('sale_delivery_config',{ms:true,org,stores:{Иркутск:store},walkIn});
  m.put('stock',[{...m.get('stock')[0],msType:'product'}]);
  m.put('hub_expenses',[{id:expense,name:'Товар'}]);
  await cfg({action:'connect',target,url:'https://script.google.com/macros/s/demo/exec',drafts:true,expense});
  const docs=new Map(),requests=[];
  globalThis.fetch=async(url,o)=>{
    const key=new URL(url).searchParams.get('filter')?.split('=')[1];
    if(o.method==='GET')return Response.json({meta:{size:docs.has(key)?1:0},rows:docs.has(key)?[docs.get(key)]:[]});
    const body=JSON.parse(o.body);
    requests.push([url,o.method]);
    assert.equal(body.applicable,false);
    const doc={...body,id:randomUUID(),updated:'2026-12-01 01:00:00',sum:body.sum??body.positions.reduce((n,x)=>n+x.price*x.quantity,0)};
    docs.set(doc.syncId,doc);return Response.json(doc);
  };
  const first=m.savePurchase(owner,{...initial,cp_id:cid});
  m.pay(owner,{kind:'purchase',ref:first.id,method:'Перевод',amount:10});
  const second=m.saveSale(owner,{...initial,paid:2,method:'Наличные'});
  await m.sendDrafts();await m.sendDrafts();
  assert.equal(requests.length,3,JSON.stringify((await cfg({})).draftErrors));
  assert.deepEqual(requests.map(([url])=>url.split('/').pop()).sort(),['cashin','paymentout','purchaseorder']);
  await m.flushSales('ms');
  const demand=[...docs.values()].find(d=>d.store);assert.ok(demand);
  const observed={...demand,updated:'2026-12-02 10:00:00',sum:4400,positions:{meta:{size:1},rows:[{...demand.positions[0],quantity:2}]}};
  m.observeDraft(observed);m.readDraftChanges(owner,new Map());
  assert.equal(db.prepare('SELECT total FROM sales WHERE id=?').get(second.id).total,44);
  m.observeDraft({...observed,updated:'2026-12-03 10:00:00',applicable:true,sum:5500});
  m.readDraftChanges(owner,new Map());
  assert.ok((await cfg({})).review.some(x=>x.k==='draft:'+demand.syncId));
  assert.equal(db.prepare('SELECT total FROM sales WHERE id=?').get(second.id).total,44);
  console.log('OK exchange');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
