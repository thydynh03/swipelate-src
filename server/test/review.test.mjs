import assert from 'node:assert/strict';
import vm from 'node:vm';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { database } from './database.mjs';
import { webhook, sign, extend } from '../src/billing.js';
import { redeem } from '../src/account.js';
import { sha256 } from '../src/util.js';
import worker from '../src/index.js';

const DAY = 86400000;
const request = (path, body, token = '') => new Request(`https://local.test${path}`, {
  method: 'POST', headers: {'content-type':'application/json', authorization:`Bearer ${token}`},
  body: JSON.stringify(body),
});
async function paymentRequest() {
  const data = {orderCode:123, amount:39000, code:'00'};
  return request('/billing/webhook', {code:'00', success:true, data, signature:await sign('test',data)});
}
function paymentDB() {
  const db = database();
  db.sqlite.exec("INSERT INTO users(id,email,created_at) VALUES(1,'review@example.test',0)");
  db.sqlite.exec("INSERT INTO payments(user_id,provider,provider_ref,plan,amount,currency,status,created_at) VALUES(1,'payos','123','month',39000,'VND','pending',0)");
  return db;
}
test('webhook preserves an interleaved grant, month-end time and duplicate idempotency', async t => {
  t.mock.method(Date, 'now', () => Date.UTC(2028,0,1));
  const {sqlite, DB} = paymentDB();
  const grant = Date.UTC(2028,0,31,12,34,56,789);
  let injected = false;
  const env = {PAYOS_CHECKSUM_KEY:'test', DB:{...DB, batch:async statements => {
    if (!injected) { sqlite.prepare('UPDATE users SET pro_until=? WHERE id=1').run(grant); injected=true; }
    return DB.batch(statements);
  }}};
  assert.equal((await webhook(await paymentRequest(),env)).status,200);
  const until = sqlite.prepare('SELECT pro_until FROM users').get().pro_until;
  assert.equal(until,extend(grant,1));
  assert.equal(until,Date.UTC(2028,1,29,12,34,56,789));
  await webhook(await paymentRequest(),env);
  assert.equal(sqlite.prepare('SELECT pro_until FROM users').get().pro_until,until);
});
test('webhook rolls back credit when marking payment fails and can retry', async () => {
  const {sqlite, DB} = paymentDB();
  const env = {DB, PAYOS_CHECKSUM_KEY:'test'};
  sqlite.exec("CREATE TRIGGER reject_paid BEFORE UPDATE ON payments BEGIN SELECT RAISE(ABORT,'test'); END");
  await assert.rejects(webhook(await paymentRequest(),env));
  assert.equal(sqlite.prepare('SELECT pro_until FROM users').get().pro_until,0);
  assert.equal(sqlite.prepare('SELECT status FROM payments').get().status,'pending');
  sqlite.exec('DROP TRIGGER reject_paid');
  assert.equal((await webhook(await paymentRequest(),env)).status,200);
});
test('SQL extensions match calendar-month semantics for expired, leap and year boundaries', async t => {
  const now = Date.UTC(2027,0,31,23,59,59,999);
  t.mock.method(Date,'now',()=>now);
  for (const until of [0,Date.UTC(2027,7,31,10),Date.UTC(2028,1,29,12,3,4,567)]) {
    for (const [plan,months] of [['month',1],['year',12]]) {
      const {sqlite,DB} = paymentDB();
      sqlite.prepare('UPDATE users SET pro_until=?').run(until);
      sqlite.prepare('UPDATE payments SET plan=?').run(plan);
      await webhook(await paymentRequest(),{DB,PAYOS_CHECKSUM_KEY:'test'});
      assert.equal(sqlite.prepare('SELECT pro_until FROM users').get().pro_until,extend(until,months,now));
    }
  }
});
test('body transport failure is an outage, malformed JSON is not; both refund', async t => {
  const {sqlite,DB} = database();
  const now = Date.now(), token='body-error-session-token-long';
  sqlite.prepare("INSERT INTO users(id,email,created_at) VALUES(24,'body@example.test',?)").run(now);
  sqlite.prepare('INSERT INTO sessions VALUES (?,24,?,?,?)').run(await sha256(token),'',now,now);
  sqlite.exec("UPDATE features SET pro_only=1 WHERE name='polish'");
  const before=sqlite.prepare('SELECT trial_left FROM users').get().trial_left;
  t.mock.method(globalThis,'fetch',async()=>new Response('not JSON'));
  assert.equal((await worker.fetch(request('/polish',{text:'private'},token),{DB,ANTHROPIC_KEY:'test'})).status,502);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM ai_health').get().n,0);
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>{throw new TypeError('private transport details');}}));
  assert.equal((await worker.fetch(request('/polish',{text:'private'},token),{DB,ANTHROPIC_KEY:'test'})).status,503);
  assert.equal(sqlite.prepare('SELECT category FROM ai_health').get().category,'other');
  assert.equal(sqlite.prepare('SELECT trial_left FROM users').get().trial_left,before);
});
test('promo preserves a grant made after session lookup', async () => {
  const {sqlite, DB} = database();
  const now = Date.now(), grant = now + 30 * DAY, token = 'review-promo-session';
  sqlite.prepare("INSERT INTO users(id,email,created_at) VALUES(23,'promo@example.test',?)").run(now);
  sqlite.prepare('INSERT INTO sessions VALUES (?,23,?,?,?)').run(await sha256(token),'',now,now);
  let injected = false;
  const observed = {...DB, prepare(sql) {
    if (sql.startsWith('UPDATE users SET plan') && !injected) {
      sqlite.prepare('UPDATE users SET pro_until=? WHERE id=23').run(grant); injected=true;
    }
    return DB.prepare(sql);
  }};
  assert.equal((await redeem(request('/redeem',{code:'swipelate2026'},token),{DB:observed})).status,200);
  assert.equal(sqlite.prepare('SELECT pro_until FROM users WHERE id=23').get().pro_until,grant+3*DAY);
  assert.equal((await redeem(request('/redeem',{code:'swipelate2026'},token),{DB:observed})).status,409);
});
test('promo redeem is atomic across users, redemptions and promo_codes', async () => {
  const {sqlite, DB} = database();
  const now = Date.now(), token1 = 'atomic-promo-token-user-1', token2 = 'atomic-promo-token-user-2';
  sqlite.prepare("INSERT INTO users(id,email,created_at) VALUES(31,'a@example.test',?),(32,'b@example.test',?)").run(now, now);
  sqlite.prepare("INSERT INTO sessions VALUES (?,31,'',?,?),(?,32,'',?,?)").run(await sha256(token1), now, now, await sha256(token2), now, now);
  sqlite.prepare("INSERT INTO promo_codes(code,days,max_uses,used,active) VALUES('onceonly',5,1,0,1)").run();

  const authReq = (tok, ip) => new Request('https://local.test/redeem', {
    method: 'POST',
    headers: {'content-type':'application/json', authorization:`Bearer ${tok}`, 'cf-connecting-ip': ip},
    body: JSON.stringify({code:'onceonly'}),
  });

  // Roll back all three tables if promo_codes update fails mid-batch.
  sqlite.exec("CREATE TRIGGER fail_promo BEFORE UPDATE ON promo_codes BEGIN SELECT RAISE(ABORT,'boom'); END");
  await assert.rejects(redeem(authReq(token1, '198.51.100.51'), {DB}));
  assert.equal(sqlite.prepare('SELECT pro_until FROM users WHERE id=31').get().pro_until, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM redemptions WHERE code='onceonly'").get().n, 0);
  assert.equal(sqlite.prepare("SELECT used FROM promo_codes WHERE code='onceonly'").get().used, 0);
  sqlite.exec('DROP TRIGGER fail_promo');

  // Two users racing for max_uses = 1: exactly one wins, promo_codes.used becomes 1.
  const [r1, r2] = await Promise.all([
    redeem(authReq(token1, '198.51.100.52'), {DB}),
    redeem(authReq(token2, '198.51.100.53'), {DB}),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 400]);
  assert.equal(sqlite.prepare("SELECT used FROM promo_codes WHERE code='onceonly'").get().used, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM redemptions WHERE code='onceonly'").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM users WHERE id IN (31,32) AND pro_until > 0").get().n, 1);
});
test('fresh schema includes admin tables and immutable audit triggers; migration is repeatable', () => {
  const {sqlite} = database();
  for (const name of ['admin_audit','ai_health','admin_audit_apply','admin_audit_no_update','admin_audit_no_delete']) {
    assert.ok(sqlite.prepare('SELECT name FROM sqlite_master WHERE name=?').get(name));
  }
  const migration = readFileSync(new URL('../pro-admin.sql',import.meta.url),'utf8');
  sqlite.exec(migration); sqlite.exec(migration);
});
test('admin bridge exists and ordered deferred scripts load it before Pro admin', async () => {
  const admin = readFileSync(new URL('../../website/assets/admin.js',import.meta.url),'utf8');
  const html = readFileSync(new URL('../../website/stats.html',import.meta.url),'utf8');
  const declaration = admin.match(/window\.SwipelateAdmin\s*=\s*\{[\s\S]*?\n  \};/);
  assert.ok(declaration, 'admin bridge declaration exists');
  const calls = [];
  const signOut = () => calls.push('signOut');
  const context = {window:{}, token:'test-token', signOut,
    loadOverview:async()=>calls.push('overview'), loadUsers:async()=>calls.push('users')};
  vm.runInNewContext(declaration[0], context);
  const bridge = context.window.SwipelateAdmin;
  assert.equal(bridge.headers().authorization, 'Bearer test-token');
  assert.equal(bridge.signOut, signOut);
  await bridge.refreshOverview(); await bridge.refreshUsers();
  assert.deepEqual(calls, ['overview','users']);
  context.token = '';
  assert.equal(Object.keys(bridge.headers()).length, 0);
  await bridge.refreshOverview(); await bridge.refreshUsers();
  assert.deepEqual(calls, ['overview','users'], 'signed-out refresh must not fetch');
  const scripts = [...html.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(m=>m[1]);
  const first = scripts.findIndex(s=>s.startsWith('assets/admin.js'));
  assert.ok(first >= 0 && first < scripts.findIndex(s=>s.startsWith('assets/pro-admin.js')));
});
test('release passes repository public key and gates publishing on signature presence', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/release.yml',import.meta.url),'utf8');
  assert.match(workflow,/SWIPELATE_UPDATER_PUBLIC_KEY: \$\{\{ vars\.SWIPELATE_UPDATER_PUBLIC_KEY \}\}/);
  const publish = workflow.slice(workflow.indexOf('      - name: Publish release'));
  assert.match(publish,/trimmed_pub=\$\(printf '%s' "\$SWIPELATE_UPDATER_PUBLIC_KEY" \| tr -d '\[:space:\]'\)/);
  assert.match(publish,/if \[ -n "\$trimmed_pub" \]; then\s+test -s out\/SHA256SUMS\.txt\.sig/);
});
