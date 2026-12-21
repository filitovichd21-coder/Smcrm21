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
 const {id}=m.savePurchase(owner,{requestId:token(),cp_id:1,cur:'USD',items:[{name:'Console',qty:6,price:30}]});
 const order=()=>m.dataFor(owner).purchases[0];
 const receive=qty=>m.receiveGoods(owner,{doc:String(id),route,token:token(),version:order().version,lines:[{line:order().items[0].id,qty,sku:'ms:'+msId}]});
 const revise=async(kind,q)=>{
  const r=order().records[0];
  await settings({action:'amend',id:r.id,kind,version:order().version,token:token(),qty:[q],reason:'тест',rev:r.changes.length});
  await m.flushAmend();
  return order().records[0].changes.at(-1);
 };
 receive(3);await m.flushSupplies();
 assert.equal(orders.length,1,JSON.stringify(m.dataFor(owner).purchaseSync));
 assert.equal(orders[0].applicable,false);
 assert.equal(docs.length,1,JSON.stringify(order().records));
 assert(docs[0].purchaseOrder.meta.href.endsWith(orders[0].id));
 await settings({action:'compareSupply',id:order().records[0].id});
 assert.equal((await revise('edit',4)).error,'');
 assert.equal(m.crmStock()[0].q,14);assert.equal(order().items[0].pending,2);
 lost=true;assert((await revise('return',2)).error);
 assert.equal(m.crmStock()[0].q,14);
 await settings({action:'amendCheck',id:order().records[0].id});await m.flushAmend();
 assert.equal(returns.length,1);assert.equal(m.crmStock()[0].q,12);
 assert.equal(order().items[0].pending,2);
 await assert.rejects(revise('return',3),/количество/);
 receive(2);await m.flushSupplies();
 assert.equal((await revise('cancel',0)).error,'');
 assert.equal(docs[1].applicable,false);assert.equal(order().items[0].pending,2);
 assert.equal(m.crmStock()[0].q,12);
 receive(2);await m.flushSupplies();docs[2].updated=token();
 await assert.rejects(settings({action:'compareSupply',id:order().records[0].id}),/расхождения/);
 assert((await revise('edit',1)).error);assert.equal(puts,2);
 assert.equal(m.crmStock()[0].q,14);
 console.log('PASS explicit store, draft, receipt link, amendment, return recovery, quantity limits, cancellation and conflict');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
