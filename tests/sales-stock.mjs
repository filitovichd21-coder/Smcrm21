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
 const reconcileStock=async()=>events.push('ledger');const TOKEN=true,Bad=Error,KINDS=[['demand','demand'],['retaildemand','retail']],mskTime=()=>123;
 let cursor=1,fail=false,reportRunning=null,events=[];
 const get=()=>cursor,put=(k,v)=>cursor=v;
 const pages=async(path,n,cb)=>{if(fail&&path.includes('retail'))throw Error('offline');await cb([{id:1}])};
 const completePositions=async()=>{},storeDocs=k=>events.push(k),refreshReport=async()=>events.push('stock');
 await Promise.all([refreshSalesAndStock(),refreshSalesAndStock()]);
 if(events.join()!=='demand,retail,stock,ledger'||cursor!==123)throw Error('unexpected refresh sequence');
 lastQuick=0;fail=true;cursor=2;events=[];
 try{await refreshSalesAndStock();throw Error('missed error')}catch(e){if(!e.message.includes('retaildemand'))throw e}
 if(cursor!==2||events.join()!=='demand,stock,ledger')throw Error('lost documents');
 return 'ok';
 })()`)()
};
console.log('outbound',await outbound(source));
console.log('inbound',await inbound(source));

const stockCases=async source=>{
 const get=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
 const calc=new Function('invRound',get('function calculateStock(','function stockCalculation(')+';return calculateStock')(x=>Math.round(x*1e6)/1e6);
 const row={msId:'phone',key:'ms:phone',msQty:50,q:50};
 const doc=(id,v,uid='')=>({id,uid,lines:JSON.stringify([['phone',v]])});
 const local={k:row.key,id:1,qty:1,uid:'sync1'};
 const check=(n,docs=[],sales=[],receipts=[],adj=[],opening=0)=>{
  const result=calc([row],{qty:{phone:opening}},docs,sales,receipts,adj);
  if(result.rows[0].q!==n||result.issues.length)throw Error(JSON.stringify(result))
 };
 const supply=doc('in',50),out=doc('out',-1,'sync1');
 check(50,[supply]);
 check(49,[supply],[local]);
 check(49,[supply,out],[local]);
 row.msQty=49;
 check(49,[supply,out],[{...local,remote:'out'}]);
 check(48,[supply,out,doc('other',-1)],[local]);
 check(50,[supply,out,doc('refund',1)],[local]);
 check(49,[out],[],[{...local,qty:50,uid:'receipt'}]);
 check(49,[supply,out],[],[{...local,qty:50,remote:'in'}]);
 check(49,[out],[],[],[],50);
 check(48,[out],[],[],[{k:row.key,delta:-1}],50);
 check(47,[],[{...local,qty:3}],[],[],50);
 check(0,[],[],[],[],0);
 if(!calc([row],{qty:{}},[out],[{...local,qty:2}],[],[]).issues.length)throw Error('missed mismatch');
 const anchor={day:'2026-01-02',qty:{phone:32}};
 const prior={...local,qty:32,remote:'s1',priorId:'s1',priorSku:'phone',priorDate:'2026-01-01 12:00:00',priorApplied:1,priorQty:32};
 const two=[local,{...local,id:2,uid:'sync2'}];
 const linked=calc([row],anchor,[],two,[prior],[],row.key);
 if(linked.rows[0].q!==30||linked.trace.length!==3||linked.trace[2].qty!==0)throw Error('prior receipt counted twice');
 for(const change of [{priorSku:'other'},{remote:'s2'},{priorDate:'2026-01-02 12:00:00'},{priorApplied:0},{priorQty:31},{remote:null}]){
  if(calc([row],anchor,[],two,[{...prior,...change}],[]).rows[0].q!==62)throw Error('distinct receipt hidden');
 }
 if(calc([row],anchor,[doc('s2',32)],two,[prior],[]).rows[0].q!==62)throw Error('independent supply lost');
 const bootstrap=get('function provisionalStock(','function calculationVersion(');
 const trigger=new Function('get','put','db','ledgerStart','invRound',bootstrap+';return provisionalStock');
 let seed,delta=[];
 const fn=trigger(()=>seed,(_,v)=>seed=v,{prepare:()=>({get:()=>({id:1}),all:()=>delta})},'2026-12-28',x=>x);
 if(fn([row]).rows[0].q!==49)throw Error('seed');
 delta=[{k:row.key,n:-1}];
 if(fn([{...row,msQty:48}]).rows[0].q!==48)throw Error('offline replay');
 return 'ok';
};
console.log('stock',await stockCases(source));
