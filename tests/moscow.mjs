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
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,saveSale,del,inventory,crmStock,dataFor,stockValue,savePurchase,receiveGoods,poEdit,transitValue,FX,supplySettings,flushSupplies};');
process.env={MOYSKLAD_TOKEN:'mock',DATA_DIR:tmp,SESSION_SECRET:randomUUID(),ADMIN_PASSWORD:randomUUID()};
let db;
try{
  const m=await import(pathToFileURL(join(tmp,'qa.mjs')));
  db=m.db;
  const owner={role:'owner',id:1},org=randomUUID(),store=randomUUID(),other=randomUUID(),agent=randomUUID(),msId=randomUUID();
  const settings=b=>m.supplySettings(owner,b),route=store+'/'+org;
  const city={name:'Москва',id:store},docs=[];
  let lost=true,posts=0;
  const list=rows=>Response.json({rows,meta:{size:rows.length}});
  global.fetch=async(url,o={})=>{
    const path=new URL(url).pathname.split('/entity/')[1];
    if(path==='organization')return list([{id:org,name:'Test'}]);
    if(path==='store')return list([city,{name:'Иркутск',id:other}]);
    if(path==='store/'+store)return Response.json(city);
    if(path==='supply'&&o.method==='POST'){
      const body=JSON.parse(o.body);
      posts++;
      assert(body.applicable);assert(body.store.meta.href.endsWith(store));
      assert(body.agent.meta.href.endsWith(agent));assert(body.positions[0].assortment.meta.href.endsWith(msId));
      docs.push({...body,id:randomUUID()});
      if(lost){lost=false;throw Error('response lost')}
      return Response.json(docs.at(-1));
    }
    if(path==='supply')return list(docs.filter(x=>'externalCode='+x.externalCode===new URL(url).searchParams.get('filter')));
    if(path.endsWith('/positions'))return list(docs.find(d=>path.includes(d.id)).positions);
    throw Error('Unexpected URL');
  };
  await assert.rejects(m.supplySettings({role:'admin'},{action:'list'}),/владелец/);
  assert.deepEqual((await settings({action:'list'})).stores,[city,{name:'Иркутск',id:other}]);
  await assert.rejects(settings({action:'enable',store:other,org}),/Подтвердите/);
  db.prepare("INSERT INTO cps(id,name,type,ms_id) VALUES(1,'Test','supplier',?)").run(agent);
  m.FX.ids[randomUUID()]='USD';
  m.put('stock',[{n:'Console',c:'001',q:10,cost:30,msId,msType:'product'}]);
  const {id}=m.savePurchase(owner,{cp_id:1,cur:'USD',items:[{name:'Console',qty:6,price:30}]});
  const order=()=>m.dataFor(owner).purchases[0];
  const receive=(qty,target=route)=>m.receiveGoods(owner,{doc:String(id),route:target,token:randomUUID().replaceAll('-',''),version:order().version,lines:[{line:order().items[0].id,qty,sku:'ms:'+msId}]});
  receive(1,'');await settings({action:'enable',org,store,confirmStore:city.name});
  assert.throws(()=>receive(1,''),/настройки/);
  receive(2);
  const tick=async()=>{db.exec('UPDATE supply_queue SET due=0');await m.flushSupplies()};
  await tick();await tick();await tick();
  assert.equal(posts,1);assert.equal(docs[0].positions[0].quantity,2);
  assert.equal(order().records[0].state,'sent');
  city.name='Иркутск';receive(1);await tick();
  assert.equal(order().records[0].state,'review');assert.equal(posts,1);
  city.name='Москва';
  await settings({action:'retry',id:order().records[0].id});await tick();
  assert.equal(posts,2);assert.equal(order().records[0].state,'sent');
  lost=true;receive(2);await tick();docs.pop();await tick();
  assert.equal(order().records[0].state,'review');
  await settings({action:'retry',id:order().records[0].id});await tick();
  assert.equal(posts,3);assert.equal(m.crmStock()[0].q,16);
  assert.equal(order().records.at(-1).state,null);
  console.log('PASS explicit warehouse, no backfill, partial batches, role, changed store, lost response, no duplicate posts');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
