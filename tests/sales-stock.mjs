// Run with node tests/sales-stock.mjs. No live API or database access.
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../install.sh',import.meta.url),'utf8');
const outbound=async source=>{
 const part=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
 const funcs=part('function shipmentSKUs','function enqueueSale')+part('async function sendDemand','const runningDest=')+part('function msRef','async function saleMS')+part('const shipmentLines=','let amending=')+part('async function completeList','let fixing=')+part('function msMinute','db.exec(');
 const lines=source.split('\n').filter(l=>/^const (uuidOK|str|idOf|invRound|ledgerNorm|r2|addDays|deliveryIssue)=/.test(l)).join('\n');
 const tests=`
 const TOKEN=true, MS='test',Bad=Error,encoded=JSON.stringify,tx=f=>f();
 const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const cfg={post:true,ms:true,org:uid(1),stores:{Москва:uid(2)},walkIn:uid(3)},saleConfig=()=>cfg;
 const item={msQty:8,msId:uid(4),msType:'product',key:'1',n:'Camera'};
 let stock=[item],crmStock=()=>stock,get=()=>stock,FX={ids:{[uid(5)]:'USD'}};
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 const inputs=[{name:'Camera',qty:2,price:22}];
 const pin=()=>shipmentSKUs(inputs,'Москва',null,'USD',44);
 const skus=pin();assert(skus[0]===item.msId,'pin');
 const rejects=async(f,msg)=>{try{await f()}catch(e){if(e.message.includes(msg))return;throw e}throw Error('expected '+msg)};
 stock=[item,item];await rejects(pin,'однозначно');
 stock=[];await rejects(pin,'однозначно');
 stock=[{...item,n:'Renamed'}];
 await rejects(()=>shipmentSKUs(inputs,'Иркутск',null,'USD',44),'склад');
 const job={uid:uid(6),dest:'ms',revision:1};
 const sale={id:8,date:'2026-12-29',time:'12:34:00',items:inputs,skus,city:'Москва',cur:'USD',total:44};
 let posted={org:cfg.org,store:cfg.stores.Москва,walkIn:cfg.walkIn},postedSale=()=>posted;
 let docs=[],foreign=[],writes=0,refresh=0,lost=false;
 const requestReport=()=>refresh++;
 const db={prepare:q=>({get:()=>q.includes("state='waiting'")?1:null,all:()=>[{k:'1',qty:2}],run:v=>{if(q.includes('SET attempted='))posted.attempted=v;if(q.includes('SET confirmed=')){posted.confirmed=v;posted.attempted=null}}})};
 const saleMS=async(path,method='GET',body)=>{
 if(method==='POST'){writes++;docs=[{...body,id:uid(7),updated:'now',sum:4400,name:'123'}];if(lost)throw Error('timeout');return docs[0]}
 const rows=path.includes('/positions')?(docs[0]||foreign[0]).positions:path.includes('syncId')?docs:path.includes('retaildemand')?foreign:[];
 return {rows,meta:{size:rows.length}};
 };
 const send=()=>sendDemand(job,sale,cfg);
 const {target}=await sendDemand(job,sale,cfg,true);
 foreign=[{...target,id:uid(9),name:'retail',sum:4400,syncId:undefined,externalCode:''}];
 await rejects(send,'Возможный дубль');assert(!writes,'duplicate');
 foreign=[];lost=true;await rejects(send,'timeout');assert(writes===1&&posted.attempted,'write recorded');
 const recovered=await send();assert(recovered.remote===uid(7)&&writes===1&&refresh===1,'recover without POST');
 assert(idOf(docs[0].positions[0].assortment)===uid(4)&&docs[0].applicable,'sku and posting');
 docs=[];job.pending=1;await rejects(send,'подтверждения');assert(writes===1,'pending');
 return 'ok';
 `;
 return new Function('return (async()=>{'+lines+'\n'+funcs+'\n'+tests+'})()')()
};
const inbound=async source=>{
 const code=source.slice(source.indexOf('let docsTask='),source.indexOf('async function importDocs'));
 return new Function('return (async()=>{'+code+`
 const TOKEN=true,Bad=Error,KINDS=[['demand','demand'],['retaildemand','retail']],mskTime=()=>123;
 let cursor=1,fail=false,reportRunning=null,events=[];
 const get=()=>cursor,put=(k,v)=>cursor=v;
 const pages=async(path,n,cb)=>{if(fail&&path.includes('retail'))throw Error('offline');await cb([{id:1}])};
 const completePositions=async()=>{},storeDocs=k=>events.push(k),refreshReport=async()=>events.push('stock');
 await Promise.all([refreshSalesAndStock(),refreshSalesAndStock()]);
 if(events.join()!=='demand,retail,stock'||cursor!==123)throw Error('unexpected refresh sequence');
 lastQuick=0;fail=true;cursor=2;events=[];
 try{await refreshSalesAndStock();throw Error('missed error')}catch(e){if(!e.message.includes('retaildemand'))throw e}
 if(cursor!==2||events.join()!=='demand,stock')throw Error('lost documents');
 return 'ok';
 })()`)()
};
console.log('outbound',await outbound(source));
console.log('inbound',await inbound(source));
