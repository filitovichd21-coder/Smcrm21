// node tests/posted-sales.mjs — Node 24. Isolated SQLite, mocked source, no production credentials.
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
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,saveSale,saveCp,pay,del,deliverySettings,flushSales,GS_SCRIPT,today,FX,salesFeed,crmStock,observeDraft};');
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
  m.put('stock',[{n:'Товар',q:10,msId:randomUUID(),msType:'product'}]);
  m.FX.ids[randomUUID()]='USD';
  const cp=m.saveCp(owner,{name:'Тест',type:'client'});
  db.prepare('UPDATE cps SET ms_id=? WHERE id=?').run(walkIn,cp.id);
  const settings={action:'save',ms:true,gs:false,stores:{Иркутск:store},org,walkIn};
  const docs=[];
  let lost=false,updates=0,hide=false,wrong=false;
  const list=rows=>Response.json({rows,meta:{size:rows.length}});
  global.fetch=async(url,o)=>{
   assert.match(url,/entity\/demand/);
   if(url.includes('/positions?'))return list(docs.find(d=>url.includes(d.id)).positions);
   if(o.method==='GET'&&!url.includes('?'))return Response.json(docs.find(d=>url.endsWith('/'+d.id)));
   if(o.method==='GET')return list(hide?[]:docs.filter(x=>url.includes(x.syncId)));
   const b=JSON.parse(o.body);
   let d;
   if(o.method==='POST'){
    d={id:randomUUID(),name:String(docs.length+1),...b};docs.push(d);
   }else{
    updates++;d=docs.find(x=>url.includes(x.id));Object.assign(d,b);
   }
   d.updated=String(1+updates);
   d.sum=d.positions.reduce((s,p)=>s+p.price*p.quantity,0);
   if(wrong)d.positions[0].quantity=99;
   if(lost){lost=false;throw Error('lost')}
   return Response.json(d);
  };
  const drain=async()=>{db.exec('UPDATE sale_delivery SET due=0');await m.flushSales('ms')};
  const status=id=>m.salesFeed(owner,new URLSearchParams()).rows.find(x=>x.id===id).shipment;
  await cfg(settings);
  m.saveSale(owner,sale);
  await cfg({...settings,post:true});
  const req={...sale,requestId:randomUUID().replaceAll('-','')};
  const {id}=m.saveSale(owner,req);
  assert.equal(m.saveSale(owner,req).id,id);
  await drain();
  assert.equal(docs[0].applicable,false);
  assert.equal(docs[1].applicable,true);
  assert.equal(status(id).state,'sent',JSON.stringify(status(id)));
  assert.equal(status(id).number,'2');
  assert.equal(docs.length,2);
  assert.equal(m.crmStock()[0].q,6);
  m.saveSale(owner,{...sale,id,items:[{name:'Товар',qty:3,price:15}]});
  await drain();assert.equal(updates,1);assert.equal(docs[1].sum,4500);
  assert.equal(m.crmStock()[0].q,5);
  docs[1].updated='5';m.observeDraft(docs[1]);assert.equal(status(id).state,'review');
  m.saveSale(owner,{...sale,id});await drain();
  assert.equal(status(id).state,'review');assert.equal(updates,1);
  lost=true;const b=m.saveSale(owner,sale);await drain();assert.equal(status(b.id).state,'waiting');
  await drain();assert.equal(docs.length,3);assert.equal(status(b.id).state,'sent');
  lost=true;const c=m.saveSale(owner,sale);await drain();hide=true;await drain();
  assert.equal(status(c.id).state,'review');
  await cfg({action:'retry',uid:docs[3].syncId,dest:'ms'});await drain();
  assert.equal(docs.length,4);assert.equal(status(c.id).state,'review');
  hide=false;wrong=true;const d=m.saveSale(owner,sale);await drain();assert.equal(status(d.id).state,'review');
  const e=m.saveSale(owner,{...sale,city:'Москва'});await drain();assert.equal(status(e.id).state,'review');
  assert.equal(docs.length,5);
  console.log('PASS posted sale, old draft preserved, inventory, no duplicates, change conflict, lost reply, missing route, changed items');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
