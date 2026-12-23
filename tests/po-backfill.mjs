// node tests/inventory.mjs — Node 24. Isolated SQLite, mocked source, no production credentials.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
const tmp=mkdtempSync(join(tmpdir(),'receipt-'));
const sh=readFileSync('install.sh','utf8');
const block=name=>sh.split("cat > "+name+" <<'SM_EOF'\n")[1].split('\nSM_EOF')[0];
mkdirSync(join(tmp,'public'));
writeFileSync(join(tmp,'public/index.html'),block('public/index.html'));
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,saveSale,del,inventory,crmStock,dataFor,stockValue,savePurchase,receiveGoods,poEdit,transitValue,FX,supplySettings,flushSupplies,flushAmend,sendDrafts};');
process.env={MOYSKLAD_TOKEN:'mock',DATA_DIR:tmp,SESSION_SECRET:randomUUID(),ADMIN_PASSWORD:randomUUID()};
let db;
try{
  const m=await import(pathToFileURL(join(tmp,'qa.mjs')));
  db=m.db;
  const owner={role:'owner',id:1},org=randomUUID(),store=randomUUID(),other=randomUUID(),agent=randomUUID(),msId=randomUUID();
  const settings=b=>m.supplySettings(owner,b),route=store+'/'+org;
 const city={name:'Основной склад',id:store},docs=[],orders=[],returns=[];
 const token=()=>randomUUID().replaceAll('-','');
 const list=rows=>Response.json({rows,meta:{size:rows.length}});
 let lost=false,puts=0,empty=false;
 global.fetch=async(url,o={})=>{
  const [kind,id,sub]=new URL(url).pathname.split('/entity/')[1].split('/');
  if(kind==='organization')return list(empty?[]:[{id:org,name:'Test'}]);
  if(kind==='store')return id?Response.json(city):list([city,{id:other,name:'Архив',archived:true}]);
  const table={supply:docs,purchaseorder:orders,purchasereturn:returns}[kind];
  if(!table)throw Error(kind);
  if(o.method==='POST'){
   const d={...JSON.parse(o.body),id:randomUUID(),updated:token(),sum:18000};
   table.push(d);
   if(lost){lost=false;throw Error('lost')}
   return Response.json(d);
  }
  if(!id&&new URL(url).searchParams.get("filter")?.startsWith("agent="))return list(table);
  if(!id)return list(table.filter(x=>['externalCode','syncId'].some(k=>k+'='+x[k]===new URL(url).searchParams.get('filter'))));
  const d=table.find(x=>x.id===id);
  if(o.method==='PUT'){puts++;Object.assign(d,JSON.parse(o.body),{updated:token()})}
  return sub?list(d.positions):Response.json(d);
 };
 empty=true;await assert.rejects(settings({action:'list'}),/организации/);empty=false;
 assert.deepEqual((await settings({action:'list'})).stores,[city]);
 await settings({action:'enable',org,store,confirmStore:city.name,orders:'on'});
 db.prepare("INSERT INTO cps(id,name,type,ms_id) VALUES(1,'Test','supplier',?)").run(agent);
 m.FX.ids[randomUUID()]='USD';
 m.put('stock',[{n:'Console',c:'001',q:10,cost:30,msId,msType:'product'}]);

 const add=inv_no=>m.savePurchase(owner,{cp_id:1,inv_no,cur:'USD',items:[{name:'Console',qty:6,price:30}]}).id;
 const a=add('Alpha'),b=add('Beta');
 const preview=id=>settings({id,action:'poPreview'});
 const submit=x=>settings({id:x.id,hash:x.hash,action:'poQueue',checked:'on'});
 await assert.rejects(m.supplySettings({role:'manager'},{id:a,action:'poPreview'}),/владелец/);
 const first=await preview(a);
 assert.equal(first.lines[0].qty,6);await assert.rejects(settings({action:"poQueue",id:a,hash:first.hash}),/количество/);
 await settings({action:"autoOrders",org,store,enabled:false});assert.equal(m.dataFor(owner).supplyRoute.orders,false);await settings({action:"autoOrders",org,store,enabled:true});
 assert.equal(first.amount,180);assert.equal(orders.length,0);
 await assert.rejects(submit({...first,hash:'wrong'}),/изменился/);
 await submit(first);await assert.rejects(submit(first),/обмене/);
 await m.sendDrafts();assert.equal(orders.length,1,JSON.stringify(m.dataFor(owner).purchaseSync));
 assert.equal(orders[0].applicable,false);assert(orders[0].description.includes('Alpha'));
 const copy={...orders[0],id:randomUUID(),description:'',name:'manual'};
 orders.push(copy);
 await assert.rejects(preview(b),/дубль/);orders.pop();
 await submit(await preview(b));lost=true;await m.sendDrafts();
 assert.equal(orders.length,2);
 const j=m.dataFor(owner).purchaseSync.find(x=>x.id===b);
 assert(j.error);
 await settings({action:'draftRetry',key:j.k});await m.sendDrafts();
 assert.equal(orders.length,2);assert.equal(m.dataFor(owner).purchaseSync.find(x=>x.id===b).remote,orders[1].id);
 assert.equal(m.transitValue(),360);
 db.prepare("INSERT INTO ms_po(id,name,applicable,state,stype,moment,eta) VALUES(?,?,1,'','','','')").run(orders[0].id,'copy');
 db.prepare("INSERT INTO ms_po_items(doc,qty,wait,usd) VALUES(?,6,6,30)").run(orders[0].id);
 assert.equal(m.transitValue(),360);
 assert.equal(docs.length,0);assert.equal(m.crmStock()[0].q,10);
 const c=add('Gamma');await submit(await preview(c));orders.push(copy);
 await m.sendDrafts();assert.equal(orders.length,3);
 assert.match(m.dataFor(owner).purchaseSync.find(x=>x.id===c).error,/дубль/);
 await assert.rejects(preview(add('Alpha')),/повторяется/);
 console.log('PASS owner backfill, duplicates, equal totals, timeout recovery, no double transit or stock change');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}

