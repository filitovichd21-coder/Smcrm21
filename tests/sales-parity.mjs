// node tests/sales-parity.mjs — Node 24. Isolated SQLite, mocked source, no production credentials.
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
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,saveSale,saveCp,pay,del,deliverySettings,flushSales,GS_SCRIPT,today,FX,salesFeed,crmStock,observeDraft,todayRep,auditShipments,shipmentReport,readDemand,tx};');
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
  const q=new URLSearchParams(),view=()=>m.todayRep(owner,q);
  assert.equal(view().parity.gaps.length,1);
  assert.equal(m.todayRep({id:1,role:'manager',name:'test'},q).parity,undefined);
  const docs=[];
  let readsFail=false;
  global.fetch=async(url,opt)=>{
    if(opt.method==='POST'){
      const b=JSON.parse(opt.body);
      const row={...b,id:randomUUID(),name:'MS1',updated:'v1',sum:3000};
      docs.push(row);
      return Response.json(row);
    }
    assert.equal(opt.method,'GET');
    if(url.includes('/positions?'))return Response.json({rows:docs.find(x=>url.includes(x.id)).positions,meta:{size:1}});
    if(url.includes('?expand=')){
      if(readsFail)throw Error('offline');
      const d=docs.find(x=>url.includes(x.id));
      return Response.json({...d,positions:{rows:d.positions.map(p=>({...p,assortment:{...p.assortment,name:'Товар'}})),meta:{size:1}}});
    }
    const rows=docs.filter(d=>url.includes(d.syncId));
    return Response.json({rows,meta:{size:rows.length}});
  };
  await cfg({...settings,post:true});
  const b={...sale,paid:30,requestId:randomUUID().replaceAll('-','')};
  const check=data=>m.saveSale(owner,data,m.tx,true);
  const warn=check(b).duplicateWarning;
  assert.match(warn.message,/CRM/);
  assert.equal(view().parity.n,1);
  const first=check({...b,duplicateAck:warn.ack});
  assert.ok(first.id);
  assert.equal(m.saveSale(owner,b,m.tx,true).id,first.id);
  await m.flushSales('ms');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(docs.length,1);
  assert.equal(view().parity.ms.cents,3000);
  assert.equal(view().parity.gaps.length,1);
  assert.equal(view().usd,60);
  readsFail=true;
  const again={...b,requestId:randomUUID().replaceAll('-','')};
  const next=check({...again,duplicateAck:warn.ack}).duplicateWarning;
  assert.ok(next.ack!==warn.ack);
  assert.ok(check({...again,duplicateAck:next.ack}).id);
  const refresh=new Function('today',block('public/index.html').split('function refreshSaleDay')[1].split('function saleForm')[0].replace('(f){','return function(f){'))(()=>m.today());
  const form={date:'2020-01-01',items:[{}]};
  for(const extra of [{manualDate:true},{id:5},{items:b.items}]){
    const kept={...form,...extra};refresh(kept);assert.equal(kept.date,form.date);
  }
  refresh(form);assert.equal(form.date,m.today());
  await m.flushSales('ms');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(view().parity.gaps.length,2);
  await m.flushSales('ms');
  readsFail=false;
  await m.readDemand();
  assert.equal(view().parity.ms.cents,6000);
  assert.equal(docs.length,2);
  assert.equal(view().parity.gaps.length,1);
  await cfg({...settings,post:false});
  assert.equal(view().parity.mode,'Создаются черновики');
  console.log('PASS parity, readback, independent CRM receipts, permissions, no double POST');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
