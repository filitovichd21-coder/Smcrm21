
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const html=readFileSync('install.sh','utf8').split("cat > public/index.html <<'SM_EOF'\n")[1].split('\nSM_EOF')[0];
const ctx=vm.createContext({dmy:x=>x});
vm.runInContext(html.slice(html.indexOf('function ticketData('),html.indexOf('function saveTicket(')),ctx);
const sale={id:14,date:'2026-01-01',paid:25,cur:'USD',total:99.98,items:[{name:'Test',qty:2,price:49.99,cost:22}],note:'private',profit:10};
const t=ctx.ticketData(sale,false);
assert.equal(t.total-t.paid,7498);
assert.equal(t.lines[0].price,4999);
assert(!/cost|private|profit/.test(JSON.stringify(t)));
assert.throws(()=>ctx.ticketData({...sale,items:[]},false));
assert.throws(()=>ctx.ticketData({...sale,total:87},false));
const remote={applicable:1,kind:'demand',id:'x',name:'AAA',moment:sale.date,cur:'RUB',sum:90,items:[{...sale.items[0],sum:90}]};
assert.equal(ctx.ticketData(remote,true).lines[0].discount,998);
assert.equal(ctx.ticketData(remote,true).paid,null);
assert.throws(()=>ctx.ticketData({...remote,kind:'return'},true));
assert.throws(()=>ctx.ticketData({...remote,applicable:0},true));
console.log('PASS receipt totals, privacy, discounts, payments and invalid documents');

