import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import worker from '../src/index.js';
import { cleanupExpiredTables } from '../src/retention.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../pro-audit-privacy.sql', import.meta.url), 'utf8');
const token = 'local-admin-privacy-test-token';
const pii = 'TEST PERSON / TEST BANK / 0123456789012345';
const now = Date.now();
function fixture(legacy = false) {
  const db = new DatabaseSync(':memory:');
  db.exec(legacy ? schema.split('-- Owner-run, rerunnable migration.')[0] : schema);
  db.prepare('INSERT INTO admin_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('hex'), now, now + 3600000);
  db.exec("INSERT INTO users(id,email,created_at) VALUES(1,'privacy@example.test',1)");
  db.exec("INSERT INTO payments(id,user_id,provider,provider_ref,plan,amount,status,created_at) VALUES(1,1,'payos','test','month',39000,'paid',1)");
  function prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { return db.prepare(sql).get(...args) || null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
      async run() { return { meta: db.prepare(sql).run(...args) }; },
    };
  }
  const env = { DB: { prepare } };
  async function call(path, body, auth = token) {
    const res = await worker.fetch(new Request(`https://local.test/admin/pro/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${auth}` },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    return { status: res.status, data: await res.json() };
  }
  return { db, env, call };
}

test('fresh audit rejects free-text financial details through API and database', async () => {
  const { db, call } = fixture();
  try {
    const body = { action: 'refund_note', user_id: 1, payment_id: 1, reason: pii, request_id: 'privacy-request-0001' };
    assert.equal((await call('change', body)).status, 400);
    assert.equal((await call('change', { ...body, reason: 'refund_requested', support_note: pii })).status, 400);
    const result = await call('change', { ...body, reason: 'refund_requested' });
    assert.equal(result.status, 200);
    assert.equal(result.data.audit.reason, 'refund_requested');
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM admin_audit').all()), /0123456789012345/);
    assert.throws(() => db.prepare(`INSERT INTO admin_audit(request_id,actor,action,user_id,payment_id,reason,days,before_until,after_until,at)
      VALUES('another-request','admin','refund_note',1,1,?,0,0,0,1)`).run(pii), /reason code/);
    assert.throws(() => db.exec('DELETE FROM admin_audit'), /append-only/);
    assert.equal((await call('support-notes', null, 'not-admin')).status, 401);
    assert.equal((await call('redact-note', { audit_id: 1 }, 'not-admin')).status, 401);
  } finally { db.close(); }
});

test('upgrade moves recent legacy text, erases expired text, and preserves money metadata on rerun', async () => {
  const { db, env, call } = fixture(true);
  try {
    const insert = db.prepare(`INSERT INTO admin_audit(request_id,actor,action,user_id,payment_id,reason,days,before_until,after_until,at)
      VALUES(?,'original-actor','refund_note',1,1,?,0,123,123,?)`);
    insert.run('old-request-000000', pii, now - 31 * 86400000);
    insert.run('recent-request-000', pii, now);
    insert.run('expiry-request-000', pii, now);
    const before = db.prepare('SELECT id,request_id,actor,action,user_id,payment_id,days,before_until,after_until,at FROM admin_audit').all();
    db.exec(migration); db.exec(migration);
    assert.deepEqual(db.prepare('SELECT id,request_id,actor,action,user_id,payment_id,days,before_until,after_until,at FROM admin_audit').all(), before);
    assert.ok(db.prepare('SELECT reason FROM admin_audit').all().every(r => r.reason === 'legacy_redacted'));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_support_notes').get().n, 2);
    assert.equal(db.prepare('SELECT reason FROM admin_note_redactions WHERE audit_id=1').get().reason, 'expired');
    assert.equal((await call('support-notes')).data.notes.length, 2);
    assert.equal((await call('redact-note', { audit_id: 2 })).status, 200);
    assert.equal((await call('redact-note', { audit_id: 2 })).status, 200);
    assert.equal(db.prepare('SELECT * FROM admin_support_notes WHERE audit_id=2').get(), undefined);
    const erased = db.prepare('SELECT * FROM admin_note_redactions WHERE audit_id=2').get();
    assert.equal(erased.reason, 'erasure_request');
    assert.equal(erased.actor, createHash('sha256').update(token).digest('hex'));
    await cleanupExpiredTables(env, now + 31 * 86400000);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_support_notes').get().n, 0);
    assert.equal(db.prepare('SELECT reason FROM admin_note_redactions WHERE audit_id=3').get().reason, 'expired');
    db.exec(migration);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_support_notes').get().n, 0);
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM admin_audit').all()) + JSON.stringify(db.prepare('SELECT * FROM admin_note_redactions').all()), /0123456789012345/);
    assert.equal(db.prepare('SELECT status FROM payments WHERE id=1').get().status, 'paid');
    assert.equal(db.prepare('SELECT pro_until FROM users WHERE id=1').get().pro_until, 0);
    assert.throws(() => db.exec("UPDATE admin_audit SET reason='other'"), /append-only/);
    assert.throws(() => db.exec('DELETE FROM admin_note_redactions'), /append-only/);
  } finally { db.close(); }
});
