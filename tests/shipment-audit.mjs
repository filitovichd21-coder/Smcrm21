// node tests/shipment-audit.mjs — Node 24. Isolated SQLite, mocked source, no production credentials.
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
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,saveSale,saveCp,pay,del,deliverySettings,flushSales,GS_SCRIPT,today,FX,salesFeed,crmStock,observeDraft,todayRep,auditShipments,shipmentReport};');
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
   d.moment=d.moment.slice(0,14)+String((Number(d.moment.slice(14,16))+1)%60).padStart(2,'0')+':00';return Response.json(d);
  };
  const drain=async()=>{db.exec('UPDATE sale_delivery SET due=0');await m.flushSales('ms')};
  const status=id=>m.salesFeed(owner,new URLSearchParams()).rows.find(x=>x.id===id).shipment;
 await cfg({...settings,post:true});
 const q=new URLSearchParams(),report=()=>m.shipmentReport(owner,q);
 const before=m.todayRep(owner,q),start=m.salesFeed(owner,q).total;
 const record=d=>db.prepare("INSERT INTO ms_docs(id,kind,name,moment,sum,cur,usd,agent,applicable) VALUES(?,'demand',?,?,30,'USD',30,'test',1)").run(d.id,d.name,d.moment);
 const first=m.saveSale(owner,sale);await drain();
 const a=docs[0];a.moment=a.moment.slice(0,16)+':01';
 record(a);
 assert.equal(m.todayRep(owner,q).n-before.n,2);
 assert.equal(m.salesFeed(owner,q).total-start,2);
 const second=m.saveSale(owner,sale);await drain();
 const b=docs[1];record(b);
 const target=d=>JSON.parse(db.prepare('SELECT attempted FROM posted_sales WHERE uid=?').get(d.syncId).attempted);
 // A minute mismatch must be deterministic even when run at the start of a minute.
 for(const d of [a,b]){
  const body=target(d);
  body.moment=body.moment.slice(0,16)+':02';
  db.prepare('UPDATE posted_sales SET attempted=? WHERE uid=?').run(JSON.stringify(body),d.syncId);
 }
 b.moment=target(b).moment.slice(0,16)+':00';
 const same={...a,id:randomUUID(),syncId:randomUUID(),name:'3'};record(same);
 const reads=global.fetch;
 let writes=0;
 global.fetch=(url,o)=>{if(o.method!=='GET')writes++;return reads(url,o)};
 await m.auditShipments();await m.auditShipments();
 assert.equal(m.todayRep(owner,q).n-before.n,3);
 assert.equal(m.todayRep(owner,q).usd-before.usd,90);
 assert.equal(m.salesFeed(owner,q).total-start,3);
 assert.equal(m.salesFeed(owner,new URLSearchParams('src=ms')).total,3);
 assert.equal(report().recovered,2);assert.equal(report().checked,2);
 assert.equal(status(first.id).state,'review');assert.match(status(first.id).error,/время/);
 assert.equal(status(second.id).state,'sent');assert.equal(status(second.id).number,'2');
 assert.throws(()=>m.shipmentReport({role:'manager'},q),/владелец/);
 const again=async()=>{db.exec("UPDATE demand_audit SET due=0 WHERE number='1'");await m.auditShipments()};
 await again();assert.equal(m.todayRep(owner,q).n-before.n,3);
 assert.equal(writes,0);assert.equal(docs.length,2);
 global.fetch=reads;
 const third=m.saveSale(owner,sale);await drain();
 const c=docs[2];record(c);docs.push({...c,id:randomUUID()});
 await m.auditShipments();
 assert.match(status(third.id).error,/Несколько/);
 assert.equal(m.todayRep(owner,q).n-before.n,5);
 docs.pop();
 db.prepare('UPDATE demand_audit SET due=0 WHERE uid=?').run(c.syncId);
 global.fetch=async(url,o)=>{
  if(url.includes('/positions?'))m.saveSale(owner,{...sale,id:third.id,items:[{name:'Товар',qty:1,price:15}]});
  return reads(url,o);
 };
 await m.auditShipments();
 assert.equal(status(third.id).state,'waiting');
 assert.equal(db.prepare("SELECT remote FROM sale_delivery WHERE uid=? AND dest='ms'").get(c.syncId).remote,'');
 console.log('PASS read-only recovery, actual conflict, equal sales, unrelated import, recheck, duplicate syncId, access');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
