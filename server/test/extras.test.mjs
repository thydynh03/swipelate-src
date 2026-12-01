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

import {signOutDevices} from '../src/plans.js';
test('device signout requires admin, reason and confirmation; atomic audit and idempotent retries',async()=>{
 const {sqlite,DB}=await setup(),env={DB};
 sqlite.exec("INSERT INTO users(id,email,created_at) VALUES(1,'a@example.com',1),(2,'b@example.com',1); INSERT INTO sessions VALUES('a',1,'a',1,1),('b',1,'b',1,1),('c',2,'c',1,1)");
 const b={user_id:1,reason:'lost laptop',confirm:true,request_id:crypto.randomUUID()};
 assert.equal((await signOutDevices(new Request('http://local/',{method:'POST'}),env)).status,401);
 assert.equal((await signOutDevices(req({...b,confirm:false}),env)).status,400);
 assert.equal((await signOutDevices(req({...b,reason:' '}),env)).status,400);
 assert.equal((await signOutDevices(req(b),env)).status,200);
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sessions').get().n,1);
 sqlite.exec("INSERT INTO sessions VALUES('new',1,'new',1,1)");
 assert.equal((await signOutDevices(req(b),env)).status,200);
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sessions').get().n,2);
 assert.equal((await signOutDevices(req({...b,reason:'different'}),env)).status,409);
 assert.throws(()=>sqlite.exec('DELETE FROM extras_audit'),/append-only/);
 assert.throws(()=>sqlite.exec("UPDATE extras_audit SET reason='changed'"),/append-only/);
 sqlite.exec('DROP TABLE extras_audit');assert.equal((await signOutDevices(req(b),env)).status,503);
});

import worker from '../src/index.js';
import {sendExpiryReminders} from '../src/expiry-reminder.js';

test('expiry reminder: off by default, Vietnamese mail 3 days before pro_until, dedup per (user, pro_until), bounded, isolated, missing table tolerated',async t=>{
  const {sqlite,DB}=database();
  const sql=readFileSync(new URL('../pro-extras.sql',import.meta.url),'utf8');
  sqlite.exec(sql); sqlite.exec(sql);
  const DAY=86400000, now=Date.UTC(2026,11,1,3,0,0);
  t.mock.method(Date,'now',()=>now);
  sqlite.prepare("INSERT INTO users(id,email,plan,pro_until,created_at) VALUES (1,'a@example.com','pro',?,1),(2,'b@example.com','pro',?,1),(3,'c@example.com','pro',?,1),(4,'d@example.com','free',?,1),(5,'e@example.com','free',0,1)")
    .run(now+2*DAY, now+3*DAY, now+10*DAY, now-1000);
  const sent=[];
  t.mock.method(globalThis,'fetch',async (_url,init)=>{sent.push(JSON.parse(init.body));return new Response('{}',{status:200});});

  assert.equal((await sendExpiryReminders({DB,RESEND_KEY:'test'},now)).sent,0);
  assert.equal((await sendExpiryReminders({DB,RESEND_KEY:'test',EXPIRY_REMINDER:'0'},now)).sent,0);
  assert.equal(sent.length,0);

  const env={DB,RESEND_KEY:'test',EXPIRY_REMINDER:'1',EXPIRY_REMINDER_LIMIT:'1',PUBLIC_SITE:'https://swipelate.com'};
  assert.equal((await sendExpiryReminders(env,now)).sent,1);
  assert.deepEqual(sent.map(m=>m.to[0]),['a@example.com']);
  assert.match(sent[0].subject,/hết hạn/i);
  assert.match(sent[0].text,/gia hạn/i);
  assert.match(sent[0].text,/https:\/\/swipelate\.com\/pricing\.html/);

  assert.equal((await sendExpiryReminders(env,now)).sent,1);
  assert.deepEqual(sent.map(m=>m.to[0]),['a@example.com','b@example.com']);

  assert.equal((await sendExpiryReminders(env,now)).sent,0);
  assert.equal(sent.length,2);

  const newUntil=now+5*DAY;
  sqlite.prepare('UPDATE users SET pro_until=? WHERE id=1').run(newUntil);
  assert.equal((await sendExpiryReminders(env,now+2*DAY)).sent,1);
  assert.equal(sent[2].to[0],'a@example.com');
  assert.equal((await sendExpiryReminders(env,now+2*DAY)).sent,0);

  sqlite.prepare('UPDATE users SET pro_until=? WHERE id=3').run(now+DAY);
  let failOnce=true;
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    if(failOnce){failOnce=false;return new Response('err',{status:500});}
    sent.push(JSON.parse(init.body));return new Response('{}',{status:200});
  });
  t.mock.method(console,'log',()=>{});
  assert.equal((await sendExpiryReminders(env,now)).sent,0);
  assert.equal((await sendExpiryReminders(env,now)).sent,1);
  assert.equal(sent.at(-1).to[0],'c@example.com');

  sqlite.exec("INSERT INTO polish_logs(user_id,at,tone,lang,input,output) VALUES (1,1,'fix','en','','')");
  const brokenRetentionDB={...DB,prepare(q){if(q.includes('polish_logs'))throw new Error('retention boom');return DB.prepare(q);}};
  sqlite.prepare('UPDATE users SET pro_until=? WHERE id=5').run(now+DAY);
  await worker.scheduled({},{DB:brokenRetentionDB,RESEND_KEY:'test',EXPIRY_REMINDER:'1'});
  assert.equal(sent.at(-1).to[0],'e@example.com');

  sqlite.exec('DROP TABLE expiry_reminders');
  await worker.scheduled({},{DB,RESEND_KEY:'test',EXPIRY_REMINDER:'1'});
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM polish_logs').get().n,0);
});
