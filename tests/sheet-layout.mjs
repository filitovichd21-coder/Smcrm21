// node tests/sheet-layout.mjs — Node 24. Isolated SQLite, mocked source, no production credentials.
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
writeFileSync(join(tmp,'qa.mjs'),block('server.js').split('http.createServer(')[0]+'\nexport {db,get,put,storeWorkbook,dataFor,balance,parseDay,syncSheets,gpPush};');
process.env={MOYSKLAD_TOKEN:'mock',DATA_DIR:tmp,SESSION_SECRET:randomUUID(),ADMIN_PASSWORD:randomUUID()};
let db;
try{
  const m=await import(pathToFileURL(join(tmp,'qa.mjs')));
  db=m.db;
 const day='2026-12-21';
 const rows=new Map([[4,{4:'local currency',5:'USD',7:'Расход'}],
  [6,{2:'Stock',3:'Goods',4:900000,5:10000,7:'Fee',8:90,9:1}],
  [7,{3:'Debt',4:-1400000,5:-120.564}],
  [137,{3:'ИТОГ',5:9879.436}]]);
 const p=m.parseDay(rows);
 assert.equal(p.total,9879.436);
 assert.equal(p.items.length,2);
 assert.equal(p.items[1].usd,-120.564);
 assert.equal(p.exp[0].usd,1);
 assert.equal(p.items[0].local,'900000');
 assert.equal(m.parseDay(new Map([[4,{3:'local currency',4:'USD'}],[5,{2:'Item',4:10}],[6,{2:'Итого',4:10}]])).total,10);
 assert.throws(()=>m.parseDay(new Map([...rows,[137,{3:'ИТОГ'}]])));
 assert.throws(()=>m.parseDay(new Map([...rows,[4,{4:'USD',5:'USD'}]])));
 const {execFileSync}=await import('node:child_process');
 const buf=execFileSync('python3',['-c',`
import zipfile,io,sys
b=io.BytesIO()
with zipfile.ZipFile(b,'w') as z:
 z.writestr('xl/workbook.xml','<workbook><sheet name="21.12.2026" r:id="s"/></workbook>')
 z.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="s" Target="worksheets/s.xml"/></Relationships>')
 z.writestr('xl/worksheets/s.xml','<worksheet><row r="4"><c r="F4" t="str"><v>USD</v></c></row><row r="6"><c r="D6" t="str"><v>Goods</v></c><c r="E6"><v>-500000</v></c><c r="F6"><v>9879.436</v></c></row><row r="137"><c r="D137" t="str"><v>ИТОГ</v></c><c r="F137"><f>SUM(F3:F135)</f><v>9879.436</v></c></row></worksheet>')
sys.stdout.buffer.write(b.getvalue())
`]);
 m.put('sheets',['mock']);
 db.exec("INSERT INTO gs_days(day,total,src,t) VALUES('2026-12-21',-500000,'app',1),('2026-12-20',30,'app',1)");
 global.fetch=async()=>new Response(buf);
 await m.syncSheets();
 assert.equal(m.get('sheet_status').ok,true,JSON.stringify(m.get('sheet_status')));
 const result=m.balance(new URLSearchParams({day}));
 assert.equal(result.total,9879.44);
 assert.equal(result.shifted,1);
 assert.equal(m.get('balance_layout_v2_'+day).previous.total,-500000);
 assert.equal(db.prepare("SELECT total FROM gs_days WHERE day='2026-12-20'").get().total,30);
 m.put('gs_push_cfg',{url:'example',on:true,key:'test'});
 await assert.rejects(m.gpPush(day,true),/Защита/);
 db.exec("UPDATE gs_days SET src='app',total=22 WHERE day='2026-12-21'");
 await m.syncSheets();
 assert.equal(m.balance(new URLSearchParams({day})).total,22);
 console.log('PASS balance layout, USD, expenses, old layout, formula, backup, later edits, write protection');
}finally{db?.close();rmSync(tmp,{recursive:true,force:true})}
