// node tests/delivery.mjs — Node 24. Isolated SQLite, mocked source, no production credentials.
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
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,saveSale,saveCp,pay,del,deliverySettings,flushSales,GS_SCRIPT,today,FX,salesFeed};');
process.env={MOYSKLAD_TOKEN:'mock',DATA_DIR:tmp,SESSION_SECRET:randomUUID(),ADMIN_PASSWORD:randomUUID()};
let db;
try{
  const m=await import(pathToFileURL(join(tmp,'qa.mjs')));
  db=m.db;
  const owner={id:1,role:'owner'},cfg=b=>m.deliverySettings(owner,b);
  await assert.rejects(m.deliverySettings({role:'admin'}),/владелец/);
  const sale={city:'Иркутск',date:m.today(),cur:'USD',paid:10,items:[{name:'Товар',qty:2,price:15}]};
  m.saveSale(owner,sale);
  assert.equal((await cfg()).jobs.length,0);
  const org=randomUUID(),store=randomUUID(),walkIn=randomUUID();
  m.put('gs_push_cfg',{url:'https://script.google.com/macros/s/demo/exec',key:'demo',on:false});
  m.put('sale_catalog',{organization:[{id:org}],store:[{id:store}]});
  m.put('stock',[{n:'Товар',msId:randomUUID(),msType:'product'}]);
  m.FX.ids[randomUUID()]='USD';
  const cp=m.saveCp(owner,{name:'Тест',type:'client'});
  db.prepare('UPDATE cps SET ms_id=? WHERE id=?').run(walkIn,cp.id);
  const rows=[],sheet={getLastRow:()=>rows.length,getMaxRows:()=>100,
    getRange:(i,j)=>({getValues:()=>[rows[i-1]],getValue:()=>rows[i-1][j-1],setValues:([r])=>rows[i-1]=r,
      createTextFinder:key=>({matchEntireCell:()=>({findAll:()=>rows.flatMap((r,n)=>r[0]===key?[{getRow:()=>n+1}]:[])})})})};
  const ss={getName:()=>'Test',getId:()=>'abc',getSheetByName:()=>sheet};
  const {runInNewContext}=await import('node:vm');
  const post=runInNewContext(m.GS_SCRIPT('demo')+'\ndoPost',{
    SpreadsheetApp:{getActiveSpreadsheet:()=>ss,flush(){}},
    LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},
    ContentService:{MimeType:{},createTextOutput:t=>({setMimeType:()=>t})}});
  let doc,creates=0,updates=0,lose=true;
  globalThis.fetch=async(url,o)=>{
    if(url.startsWith('https://script.google.com/'))return new Response(post({postData:{contents:o.body}}));
    assert.match(url,/entity\/demand/);
    if(o.method==='GET'){
      const found=doc&&url.includes(doc.syncId)?[doc]:[];
      return Response.json({meta:{size:found.length},rows:found});
    }
    if(o.method==='POST')creates++;else updates++;
    const b=JSON.parse(o.body);
    doc={id:randomUUID(),...doc,...b,updated:String(creates+updates),sum:b.positions.reduce((s,p)=>s+p.price*p.quantity,0)};
    if(lose){lose=false;throw Error('lost response')}
    return Response.json(doc);
  };
  const config={action:'save',ms:true,gs:true,stores:{Иркутск:store},org,walkIn};
  await cfg(config);
  const request={...sale,requestId:randomUUID().replaceAll('-','')};
  const {id}=m.saveSale(owner,request);
  assert.equal(m.saveSale(owner,request).id,id);
  assert.throws(()=>m.saveSale(owner,{...request,paid:9}),/уже сохранена/);
  const drain=async()=>{db.exec("UPDATE sale_delivery SET due=0");await Promise.all(['ms','gs'].map(m.flushSales))};
  await drain();
  assert.equal(rows.length,2);
  assert.equal(rows[1][12],20);
  assert.equal(doc.applicable,false);
  assert.equal(doc.sum,3000);
  await drain();
  assert.equal(creates,1);
  assert.deepEqual((await cfg()).jobs.map(j=>j.state),['sent','sent']);
  m.pay(owner,{kind:'sale',ref:id,amount:5});await drain();
  assert.equal(rows[1][11],15);assert.equal(updates,0);
  m.saveSale(owner,{...sale,id,items:[{name:'Товар',qty:3,price:15}]});
  await drain();assert.equal(updates,1);assert.equal(doc.sum,4500);
  assert.equal(rows.length,2);assert.equal(rows[1][12],30);
  db.prepare("INSERT INTO ms_docs(id,kind,name,moment,sum,cur,usd,applicable) VALUES(?,'demand','test',?,4500,'USD',45,1)").run(doc.id,doc.moment);
  assert.equal(m.salesFeed(owner,new URLSearchParams()).total,2);
  assert.equal(m.salesFeed(owner,new URLSearchParams('src=ms')).total,1);
  m.del(owner,{t:'sale',id});await drain();
  assert.equal(rows[1][14],'Отменена');assert.equal(rows[1][10],0);
  assert.equal((await cfg()).jobs.find(j=>j.dest==='ms').state,'review');
  m.saveSale(owner,{...sale,items:[{name:'Нет',qty:1,price:100}]});
  await drain();assert.equal(creates,1);
  assert.equal((await cfg()).jobs.filter(j=>j.state==='review').length,2);
  console.log('OK delivery');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
