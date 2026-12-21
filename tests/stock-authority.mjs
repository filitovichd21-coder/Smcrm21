// node tests/stock-authority.mjs — Node 24. Isolated SQLite, mocked source, no production credentials.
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
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,saveSale,del,inventory,crmStock,dataFor,stockValue,refreshReport,FX};');
process.env={MOYSKLAD_TOKEN:'mock',DATA_DIR:tmp,MOYSKLAD_TOKEN:"mock",SESSION_SECRET:randomUUID(),ADMIN_PASSWORD:randomUUID()};
let db;
try{
  const m=await import(pathToFileURL(join(tmp,'qa.mjs')));
  db=m.db;
 const sku=randomUUID(),owner={id:1,role:'owner'},manager={id:2,role:'manager'};
 const line=(id,stock,price)=>({name:id,stock,price,meta:{href:'https://api.moysklad.ru/api/remap/1.2/entity/product/'+id,type:'product'}});
 let rows=[line(sku,10,6600)],size;
 global.fetch=async url=>{
   assert.match(url,/report\/stock\/all/);
   const offset=+new URL(url).searchParams.get('offset');
   return Response.json({meta:{size:size??rows.length},rows:rows.slice(offset,offset+2)});
 };
 m.FX.base='USD';m.FX.bpu={USD:1};
 const info=()=>m.dataFor(owner).stockReport;
 await m.refreshReport();
 assert.equal(m.stockValue(),660);
 const sale=m.saveSale(owner,{cur:'USD',items:[{name:sku,qty:1,price:80}]});
 assert.equal(m.crmStock()[0].q,9);
 assert.equal(info().units,10);
 rows=[line(sku,15,6600)];await m.refreshReport();
 assert.equal(info().delta,396);assert.equal(info().usd,990);
 assert.equal(m.dataFor(manager).stock[0].q,15);
 assert(!('stockReport' in m.dataFor(manager)));assert(!('journalQty' in m.dataFor(manager).stock[0]));
 const {runInNewContext}=await import('node:vm');
 const html=block('public/index.html');
 const render=u=>runInNewContext(html.slice(html.indexOf('function stockCaption(){'),html.indexOf('async function invDialog('))+
   '({' +html.slice(html.indexOf('stock(){const q=flt.q'),html.indexOf('team(){return'))+'}).stock()',
   {D:m.dataFor(u),flt:{q:''},adm:()=>u.role==='owner',esc:String,fu:String,fm:String});
 assert.match(render(owner),/Сверка с CRM/);assert.match(render(owner),/396,00/);
 assert.doesNotMatch(render(manager),/Сверка с CRM|396,00|Себестоимость/);
 assert.equal(m.crmStock()[0].q,9);
 rows=[line(sku,9,6600)];await m.refreshReport();assert.equal(info().delta,0);assert.equal(info().usd,594);
 rows.push(line(randomUUID(),-1,4400),line(randomUUID(),4,null));await m.refreshReport();
 assert.equal(info().negative,-44);assert.equal(info().usd,550);assert.equal(info().missing,1);assert.equal(m.stockValue(),null);
 const time=info().info.at;
 size=4;await assert.rejects(m.refreshReport(),/Неполный/);size=undefined;
 assert.equal(info().info.at,time);assert.equal(info().failed,true);assert.equal(info().usd,550);
 rows=[line(sku,9,6600),line(sku,1,100)];await assert.rejects(m.refreshReport(),/позиции/);
 rows=[];await assert.rejects(m.refreshReport(),/Пустой/);
 m.FX.base='RUB';m.FX.bpu={RUB:1,USD:90};
 rows=[line(randomUUID(),900,100)];await m.refreshReport();
 assert.equal(info().failed,false);assert.equal(info().usd,10);assert.equal(m.stockValue(),10);
 assert.equal(m.dataFor(owner).stock.find(x=>x.msId===sku).q,0);
 assert.equal(db.prepare('SELECT count(*) n FROM inv_events').get().n,1);
 assert.equal(db.prepare('SELECT count(*) n FROM sales').get().n,1);
 console.log('PASS MS quantity and costs, journal retained, report pagination, missing cost, stale data, permissions, FX, no double deduction');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
