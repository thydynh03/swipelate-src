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

import {start,verify} from '../src/account.js';
import {canonicalGmail,intSetting} from '../src/trial.js';

test('trial abuse: canonical Gmail, per-network cap, global OTP cap, existing users unaffected, missing migration tolerated',async t=>{
  assert.equal(canonicalGmail('Alice.Smith+promo@GoogleMail.com'),'alicesmith@gmail.com');
  assert.equal(canonicalGmail('a.b.c@gmail.com'),'abc@gmail.com');
  assert.equal(canonicalGmail('user+tag@outlook.com'),null);
  assert.equal(intSetting('bad',3),3);
  assert.equal(intSetting('-5',200),200);
  assert.equal(intSetting('0',3),0);

  const {sqlite,DB}=database();
  const DAY=86400000, now=Date.UTC(2026,11,1,12,0,0);
  t.mock.method(Date,'now',()=>now);
  // Seed pre-existing users BEFORE running migration backfill.
  sqlite.exec("INSERT INTO users(id,email,trial_left,created_at) VALUES (1,'alice.smith@gmail.com',17,1),(2,'alice.smith+work@gmail.com',5,1)");
  const sql=readFileSync(new URL('../pro-extras.sql',import.meta.url),'utf8');
  sqlite.exec(sql); sqlite.exec(sql);
  // Migration backfill records canonical Gmail without merging or changing existing users.
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM trial_claims WHERE canonical='alicesmith@gmail.com'").get().n,1);
  assert.equal(sqlite.prepare('SELECT trial_left FROM users WHERE id=1').get().trial_left,17);
  assert.equal(sqlite.prepare('SELECT trial_left FROM users WHERE id=2').get().trial_left,5);

  const env={DB,MAIL_PROVIDER:'log',TRIAL_DAILY_NETWORK_CAP:'2',OTP_DAILY_CAP:'6'};
  const post=(fn,body,ip)=>fn(new Request('https://local.test/',{method:'POST',headers:{'content-type':'application/json','cf-connecting-ip':ip},body:JSON.stringify(body)}),env);
  const seedOtp=async (email)=>{sqlite.prepare('INSERT OR REPLACE INTO otps VALUES(?,?,?,?,?)').run(email,await sha256(`${email}:123456`),now+600000,0,now);};

  // Existing user signing in again keeps exact address and trial_left.
  await seedOtp('alice.smith+work@gmail.com');
  assert.equal((await post(verify,{email:'alice.smith+work@gmail.com',code:'123456'},'198.51.100.1')).status,200);
  assert.equal(sqlite.prepare('SELECT trial_left FROM users WHERE id=2').get().trial_left,5);

  // New Gmail alias gets its own login address and 0 trial credits.
  await seedOtp('a.l.i.c.e.s.m.i.t.h+new@googlemail.com');
  assert.equal((await post(verify,{email:'a.l.i.c.e.s.m.i.t.h+new@googlemail.com',code:'123456'},'198.51.100.1')).status,200);
  const aliasUser=sqlite.prepare("SELECT * FROM users WHERE email='a.l.i.c.e.s.m.i.t.h+new@googlemail.com'").get();
  assert.equal(aliasUser.trial_left,0);

  // Per-network daily cap on new trials (IPv6 /64 truncated & hashed, short retention).
  sqlite.exec("INSERT INTO trial_networks VALUES ('2026-11-28','stale-net',2)");
  await seedOtp('one@example.com');
  await seedOtp('two@example.com');
  await seedOtp('three@example.com');
  assert.equal((await post(verify,{email:'one@example.com',code:'123456'},'2001:db8:1:2::11')).status,200);
  assert.equal((await post(verify,{email:'two@example.com',code:'123456'},'2001:db8:1:2::22')).status,200);
  assert.equal((await post(verify,{email:'three@example.com',code:'123456'},'2001:db8:1:2::33')).status,200);
  assert.equal(sqlite.prepare("SELECT trial_left FROM users WHERE email='one@example.com'").get().trial_left,30);
  assert.equal(sqlite.prepare("SELECT trial_left FROM users WHERE email='two@example.com'").get().trial_left,30);
  assert.equal(sqlite.prepare("SELECT trial_left FROM users WHERE email='three@example.com'").get().trial_left,0);
  // Raw IP is not stored and stale days were pruned.
  const nets=sqlite.prepare('SELECT * FROM trial_networks').all();
  assert.equal(nets.length,1);
  assert.ok(!nets[0].network.includes('2001:db8'));
  // Different /64 network still gets trial.
  await seedOtp('four@example.com');
  assert.equal((await post(verify,{email:'four@example.com',code:'123456'},'2001:db8:1:3::11')).status,200);
  assert.equal(sqlite.prepare("SELECT trial_left FROM users WHERE email='four@example.com'").get().trial_left,30);

  // Global OTP cap across distinct IPs and emails.
  t.mock.method(console,'log',()=>{});
  const otpStatuses=await Promise.all(Array.from({length:8},(_,i)=>post(start,{email:`otp${i}@example.com`},`198.51.100.${i+10}`).then(r=>r.status)));
  assert.equal(otpStatuses.filter(s=>s===200).length,6);
  assert.equal(otpStatuses.filter(s=>s===429).length,2);

  // Missing migration tables are tolerated cleanly.
  sqlite.exec('DROP TABLE trial_claims; DROP TABLE trial_networks; DROP TABLE otp_daily;');
  assert.equal((await post(start,{email:'nomig@example.com'},'198.51.100.99')).status,200);
  await seedOtp('nomig@example.com');
  assert.equal((await post(verify,{email:'nomig@example.com',code:'123456'},'198.51.100.99')).status,200);
  assert.equal(sqlite.prepare("SELECT trial_left FROM users WHERE email='nomig@example.com'").get().trial_left,30);
});

test('global OTP cap refuses existing and new users uniformly and unexpected trial claim errors degrade to 0 trial calls',async t=>{
  const {sqlite,DB}=database();
  const now=Date.UTC(2026,11,1,12,0,0);
  t.mock.method(Date,'now',()=>now);
  const sql=readFileSync(new URL('../pro-extras.sql',import.meta.url),'utf8');
  sqlite.exec(sql);
  sqlite.exec("INSERT INTO users(id,email,trial_left,created_at) VALUES (1,'existing@example.com',12,1)");
  const env={DB,MAIL_PROVIDER:'log',OTP_DAILY_CAP:'1'};
  const post=(fn,body,ip,customEnv=env)=>fn(new Request('https://local.test/',{method:'POST',headers:{'content-type':'application/json','cf-connecting-ip':ip},body:JSON.stringify(body)}),customEnv);

  const logs=[];
  t.mock.method(console,'log',(msg)=>logs.push(String(msg)));

  // Both new and existing emails get the same 429 once the global cap is exhausted (no email enumeration).
  assert.equal((await post(start,{email:'new1@example.com'},'198.51.100.1')).status,200);
  assert.equal((await post(start,{email:'new2@example.com'},'198.51.100.2')).status,429);
  assert.equal((await post(start,{email:'existing@example.com'},'198.51.100.3')).status,429);
  assert.equal(sqlite.prepare("SELECT sent_at FROM otps WHERE email='existing@example.com'").get(),undefined);

  // Unexpected D1 error in claimNewTrial does not fail sign-in; account gets 0 trial calls and fixed log only.
  const newEmail='broken-claim@example.com';
  sqlite.prepare('INSERT INTO otps VALUES(?,?,?,?,?)').run(newEmail,await sha256(`${newEmail}:123456`),now+600000,0,now);
  const failingTrialDB={...DB,prepare(q){
    if(q.includes('trial_networks')||q.includes('trial_claims')) throw new Error('secret-d1-detail');
    return DB.prepare(q);
  }};
  logs.length=0;
  const res=await post(verify,{email:newEmail,code:'123456'},'198.51.100.4',{...env,DB:failingTrialDB});
  assert.equal(res.status,200);
  const body=await res.json();
  assert.ok(body.token);
  assert.equal(sqlite.prepare('SELECT trial_left FROM users WHERE email=?').get(newEmail).trial_left,0);
  assert.deepEqual(logs,['trial claim failed']);
});

test('readPlans merges missing or partial plan rows over DEFAULT_PLANS for checkout',async()=>{
  const {sqlite,DB}=await setup();
  const sql=readFileSync(new URL('../pro-extras.sql',import.meta.url),'utf8');
  sqlite.exec(sql);
  sqlite.exec("DELETE FROM plans WHERE name IN ('year','topup')");
  sqlite.exec("INSERT INTO users(id,email,created_at) VALUES(1,'buyer@example.com',1)");
  sqlite.prepare('INSERT INTO sessions VALUES(?,?,?,?,?)').run(await sha256(token),1,'test',Date.now(),Date.now());
  const env={DB,PAYOS_CLIENT_ID:'test',PAYOS_API_KEY:'test',PAYOS_CHECKSUM_KEY:'test'};

  const merged=await readPlans(env);
  assert.deepEqual(merged.plans,{month:{amount:39000,months:1},year:{amount:390000,months:12},topup:{amount:15000,months:0}});
  assert.equal(merged.editable,true);

  const old=globalThis.fetch;
  globalThis.fetch=async()=>Response.json({code:'00',data:{checkoutUrl:'https://example.com'}});
  try{
    const res=await checkout(req({plan:'year'}),env);
    assert.equal(res.status,200);
  }finally{
    globalThis.fetch=old;
  }

  // Partial row (missing months / null amount) also merges over DEFAULT_PLANS.
  const partialDB={...DB,prepare(q){
    if(q==='SELECT * FROM plans') return {all:async()=>({results:[{name:'month',amount:45000},{name:'year',amount:null,months:10}]})};
    return DB.prepare(q);
  }};
  const partial=await readPlans({DB:partialDB});
  assert.deepEqual(partial.plans,{month:{amount:45000,months:1},year:{amount:390000,months:10},topup:{amount:15000,months:0}});
});
