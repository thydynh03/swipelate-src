import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import worker from '../src/index.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'));
const migration = readFileSync(new URL('../pro-admin.sql',import.meta.url),'utf8');
db.exec(migration); db.exec(migration);
// D1 adapter uses real SQLite constraints and triggers, including rollback.
function prepare(sql) {
  let args=[];
  const execute = () => {
    let values=args;
    if (/\?\d/.test(sql)) { values=[]; sql=sql.replace(/\?(\d+)/g,(_,n) => {values.push(args[Number(n)-1]);return '?';}); }
    return {stmt:db.prepare(sql),values};
  };
  return {
    bind(...values){args=values;return this;},
    async first(){const {stmt,values}=execute();return stmt.get(...values) || null;},
    async all(){const {stmt,values}=execute();return {results:stmt.all(...values)};},
    async run(){const {stmt,values}=execute();return {meta:stmt.run(...values)};},
  };
}
const env = {DB:{prepare,async batch(statements){db.exec('BEGIN');try {const result=[];for(const s of statements)result.push(await s.all());db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}},ANTHROPIC_KEY:'dummy-local-only'};
const token='admin-local-test-token-123456789', userToken='user-local-test-token-123456789';
const hash = x => createHash('sha256').update(x).digest('hex');
db.prepare('INSERT INTO admin_sessions VALUES (?,?,?)').run(hash(token),Date.now(),Date.now()+3600000);
db.exec("INSERT INTO users(id,email,trial_left,created_at) VALUES(1,'owner-test@example.com',30,1),(2,'free@example.com',0,2),(3,'expired@example.com',0,3)");
db.exec('UPDATE users SET pro_until=1 WHERE id=3');
db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)').run(hash(userToken),1,'test',Date.now(),Date.now());
db.exec("UPDATE features SET pro_only=1 WHERE name='polish'");
async function call(path, body, auth=token) {
  const r = await worker.fetch(new Request('http://local.test'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','accept-language':'en',...(auth?{authorization:'Bearer '+auth}:{})},body:body?JSON.stringify(body):undefined}),env);
  return {status:r.status,data:await r.json()};
}
const change = (action, extra={}) => ({action,user_id:1,days:7,reason:'Owner support request',request_id:crypto.randomUUID(),...extra});
const user = () => db.prepare('SELECT * FROM users WHERE id=1').get();

test('all new routes require an admin session, user sessions rejected',async()=>{
  for(const path of ['users','payments','audit','ai-health']) for(const auth of ['',userToken]) assert.equal((await call('/admin/pro/'+path,null,auth)).status,401);
  assert.equal((await call('/admin/pro/change',change('grant'),'')).status,401);
});
test('search filters and pagination include expiry',async()=>{
  const trial=await call('/admin/pro/users?status=trial&email=OWNER&limit=1');
  assert.equal(trial.data.total,1); assert.equal(trial.data.users[0].pro_until,0);
  assert.equal((await call('/admin/pro/users?status=expired')).data.users[0].id,3);
  assert.equal((await call('/admin/pro/users?status=free')).data.users[0].id,2);
  assert.equal((await call('/admin/pro/users?page=2&limit=2')).data.users.length,1);
});
test('grant and concurrent retry apply exactly once; changed payload conflicts',async()=>{
  const b=change('grant'); const before=Date.now();
  const results=await Promise.all([call('/admin/pro/change',b),call('/admin/pro/change',b)]);
  assert.ok(results.every(r=>r.status===200));
  assert.equal(results[0].data.audit.after_until,results[1].data.audit.after_until);
  assert.ok(user().pro_until >= before+7*86400000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_audit').get().n,1);
  assert.equal((await call('/admin/pro/change',{...b,days:8})).status,409);
  assert.equal((await call('/admin/pro/users?status=pro')).data.total,1);
});
test('extend is atomic and idempotent from current expiry',async()=>{
  const before=user().pro_until,b=change('extend',{days:3});
  await Promise.all([call('/admin/pro/change',b),call('/admin/pro/change',b)]);
  assert.equal(user().pro_until,before+3*86400000);
});
test('reason required and missing users rejected',async()=>{
  assert.equal((await call('/admin/pro/change',change('grant',{reason:' '}))).status,400);
  assert.equal((await call('/admin/pro/change',change('grant',{user_id:999}))).status,404);
});
test('database failure rolls back both audit and entitlement',async()=>{
  const before=user().pro_until, b=change('extend');
  db.exec("CREATE TRIGGER deny_change BEFORE UPDATE ON users BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.equal((await call('/admin/pro/change',b)).status,500);
  assert.equal(user().pro_until,before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_audit WHERE request_id=?').get(b.request_id).n,0);
  db.exec('DROP TRIGGER deny_change');
});
test('revoke removes Pro and grace; audit cannot be changed or deleted',async()=>{
  assert.equal((await call('/admin/pro/change',change('revoke'))).status,200);
  assert.equal(user().pro_until,0); assert.equal(user().plan,'free');
  assert.throws(()=>db.exec("UPDATE admin_audit SET reason='changed'"),/append-only/);
  assert.throws(()=>db.exec('DELETE FROM admin_audit'),/append-only/);
  const rows=(await call('/admin/pro/audit')).data.audit;
  assert.equal(rows.length,3);assert.ok(rows.every(a=>a.reason && a.actor && a.at));
});
test('paid VND revenue grouped by payment month; refund is a note only',async()=>{
  db.exec(`INSERT INTO payments(user_id,provider,provider_ref,plan,amount,currency,status,created_at,paid_at) VALUES
    (1,'payos','a','month',39000,'VND','paid',0,1767225600000),
    (1,'payos','b','month',39000,'VND','pending',0,NULL),
    (1,'other','c','month',99,'USD','paid',0,1767225600000),
    (1,'payos','d','year',390000,'VND','paid',0,1769904000000)`);
  const data=(await call('/admin/pro/payments?status=paid&limit=2')).data;
  assert.equal(data.total,3);assert.equal(data.payments.length,2);
  assert.deepEqual(data.revenue.map(r=>r.revenue_vnd),[390000,39000]);
  const original=globalThis.fetch;globalThis.fetch=()=>{throw new Error('refund must never call provider');};
  try {assert.equal((await call('/admin/pro/change',change('refund_note',{payment_id:1}))).status,200);}finally{globalThis.fetch=original;}
  assert.equal(db.prepare('SELECT status FROM payments WHERE id=1').get().status,'paid');
});
test('401 and 403 record auth_failed, restore trial, reveal no text or key',async()=>{
  const original=globalThis.fetch;
  try {
    for(const status of [401,403,429,500]) {
      globalThis.fetch=async()=>new Response(JSON.stringify({error:{message:'SENSITIVE_PROVIDER_TEXT'}}),{status});
      const before=user().trial_left;
      const r=await call('/polish',{text:'PRIVATE_USER_TEXT',ui:'en'},userToken);
      assert.equal(r.status,503); assert.match(r.data.error,/temporarily unavailable/);
      assert.equal(user().trial_left,before);
      const health=(await call('/admin/pro/ai-health')).data;
      assert.equal(health.last_result.category,status===401||status===403?'auth_failed':status===429?'rate_limited':'other');
      assert.equal(health.secret_set,true);assert.ok(health.last_result.at);
      assert.doesNotMatch(JSON.stringify(health),/dummy-local|PRIVATE_USER|SENSITIVE/);
    }
  } finally {globalThis.fetch=original;}
});
test('refusal and malformed answers refund without recording an outage; network failure does',async()=>{
  const original=globalThis.fetch;
  try {
    for(const body of [{stop_reason:'refusal'}, {content:[{type:'text',text:'not JSON'}]}, null]) {
      globalThis.fetch=async()=>Response.json(body);
      const before=user().trial_left;
      const health=db.prepare('SELECT * FROM ai_health').get();
      const r=await call('/polish',{text:'private',ui:'en'},userToken);
      assert.equal(r.status,502);
      assert.doesNotMatch(r.data.error,/temporarily unavailable/);
      assert.equal(user().trial_left,before);
      assert.deepEqual(db.prepare('SELECT * FROM ai_health').get(),health);
    }
    globalThis.fetch=async()=>{throw new Error('PRIVATE_NETWORK_DETAIL');};
    const before=user().trial_left;
    assert.equal((await call('/polish',{text:'private'},userToken)).status,503);
    assert.equal(user().trial_left,before);
    assert.equal(db.prepare('SELECT category FROM ai_health').get().category,'other');
  } finally {globalThis.fetch=original;}
});

test('successful polish records ok, absent secret reported as boolean',async()=>{
  const original=globalThis.fetch;
  globalThis.fetch=async()=>Response.json({content:[{type:'text',text:JSON.stringify({text:'Corrected.',warning:'',changes:[]})}],usage:{input_tokens:2,output_tokens:2}});
  try {assert.equal((await call('/polish',{text:'test'},userToken)).status,200);} finally {globalThis.fetch=original;}
  assert.equal((await call('/admin/pro/ai-health')).data.last_result.category,'ok');
  delete env.ANTHROPIC_KEY;
  assert.equal((await call('/admin/pro/ai-health')).data.secret_set,false);
});
