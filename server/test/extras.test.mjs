import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {database} from './database.mjs';
import {readPlans,savePlan} from '../src/plans.js';
import {sha256} from '../src/util.js';
import {checkout,webhook,sign,extend} from '../src/billing.js';
const token='test-admin-token-long-enough';
async function setup(){const d=database();d.sqlite.prepare('INSERT INTO admin_sessions VALUES(?,?,?)').run(await sha256(token),Date.now(),Date.now()+100000);return d;}
const req=(body)=>new Request('http://local/',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
test('plans migration reruns, edits validate and append audit; old orders retain terms',async()=>{
 const {sqlite,DB}=await setup(); const sql=readFileSync(new URL('../pro-extras.sql',import.meta.url),'utf8');sqlite.exec(sql);sqlite.exec(sql);
 sqlite.exec("INSERT INTO users(id,email,created_at) VALUES(1,'test@example.com',1)");
 sqlite.prepare('INSERT INTO sessions VALUES(?,?,?,?,?)').run(await sha256(token),1,'test',Date.now(),Date.now());
 const env={DB,PAYOS_CLIENT_ID:'test',PAYOS_API_KEY:'test',PAYOS_CHECKSUM_KEY:'test'};
 const old=globalThis.fetch;globalThis.fetch=async()=>Response.json({code:'00',data:{checkoutUrl:'https://example.com'}});
 let response;try{response=await checkout(req({plan:'month'}),env);}finally{globalThis.fetch=old;}
 assert.equal(response.status,200);const {orderCode}=await response.json();
 const edit={name:'month',amount:50000,months:2,reason:'test',request_id:crypto.randomUUID()};
 assert.equal((await savePlan(req({...edit,amount:-1}),env)).status,400);
 assert.equal((await savePlan(req(edit),env)).status,200);
 assert.equal((await savePlan(req(edit),env)).status,200);
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM extras_audit').get().n,1);
 assert.equal(sqlite.prepare('SELECT months FROM order_terms').get().months,1);
 const data={orderCode,amount:39000,code:'00'};const before=Date.now();
 assert.equal((await webhook(req({code:'00',data,signature:await sign('test',data)}),env)).status,200);
 assert.ok(sqlite.prepare('SELECT pro_until FROM users').get().pro_until<=extend(0,1,Date.now()));
 assert.ok(sqlite.prepare('SELECT pro_until FROM users').get().pro_until>=extend(0,1,before));
 sqlite.exec('DROP TABLE plans');assert.equal((await readPlans(env)).plans.month.amount,39000);
 assert.equal((await savePlan(req(edit),env)).status,503);
});
