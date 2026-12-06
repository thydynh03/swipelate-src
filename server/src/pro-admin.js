import { adminOnly } from './admin.js';
import { json, readJson, sha256 } from './util.js';

const REASON_CODES = new Set(['support_request','billing_correction','refund_requested','refund_completed','other']);

const statusSQL = "CASE WHEN pro_until > ? THEN 'pro' WHEN pro_until > 0 THEN 'expired' WHEN trial_left > 0 THEN 'trial' ELSE 'free' END";
function page(request) {
  const p = new URL(request.url).searchParams;
  const integer = (name, fallback, max) => Math.min(max, Math.max(1, Math.trunc(Number(p.get(name))) || fallback));
  return { p, limit: integer('limit', 25, 100), page: integer('page', 1, 100000) };
}
export const users = adminOnly(async (request, env) => {
  const { p, limit, page: n } = page(request);
  const status = p.get('status') || '';
  if (status && !['free','trial','pro','expired'].includes(status)) return json({error:'Invalid status'},400);
  const q = (p.get('email') || '').trim().slice(0,254);
  const where = ` FROM (SELECT id,email,plan,pro_until,trial_left,created_at, ${statusSQL} AS status FROM users) WHERE instr(lower(email),lower(?)) > 0 AND (? = '' OR status = ?)`;
  const args = [Date.now(), q, status, status];
  const rows = await env.DB.batch([
    env.DB.prepare('SELECT *' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?').bind(...args,limit,(n-1)*limit),
    env.DB.prepare('SELECT COUNT(*) AS total' + where).bind(...args),
  ]);
  return json({users:rows[0].results,total:rows[1].results[0].total,page:n,limit});
});

export const change = adminOnly(async (request, env) => {
  const b = await readJson(request,4096);
  const action = b?.action, id = Number(b?.user_id), days = action === 'revoke' || action === 'refund_note' ? 0 : Number(b?.days);
  const reason = typeof b?.reason === 'string' ? b.reason.trim() : '';
  const requestId = b?.request_id;
  const payment = action === 'refund_note' ? Number(b?.payment_id) : null;
  if (!['grant','extend','revoke','refund_note'].includes(action) || !Number.isSafeInteger(id) || id < 1 ||
      !Number.isInteger(days) || days < 0 || days > 3650 || (['grant','extend'].includes(action) && days < 1) ||
      !REASON_CODES.has(reason) || b.support_note != null || typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(requestId) ||
      (action === 'refund_note' && (!Number.isSafeInteger(payment) || payment < 1))) return json({error:'Invalid action, reason or request ID'},400);
  const actor = await sha256(request.headers.get('authorization').slice(7).trim());
  const now = Date.now();
  // The INSERT reads the latest expiry and its trigger applies it in the same
  // SQLite statement. A duplicate request cannot fire the trigger again.
  await env.DB.prepare(`INSERT INTO admin_audit (request_id,actor,action,user_id,payment_id,reason,days,before_until,after_until,at)
    SELECT ?,?,?,id,?,?,?,pro_until,
      CASE WHEN ? = 'revoke' THEN 0 WHEN ? = 'refund_note' THEN pro_until ELSE MAX(pro_until,?) + ? * 86400000 END,?
    FROM users WHERE id = ? AND (? IS NULL OR EXISTS(SELECT 1 FROM payments WHERE id = ? AND user_id = users.id))
    ON CONFLICT(request_id) DO NOTHING`).bind(requestId,actor,action,payment,reason,days,action,action,now,days,now,id,payment,payment).run();
  const row = await env.DB.prepare('SELECT * FROM admin_audit WHERE request_id = ?').bind(requestId).first();
  if (!row) return json({error:'User or payment not found'},404);
  if (row.action !== action || row.user_id !== id || row.days !== days || row.reason !== reason || row.payment_id !== payment)
    return json({error:'Request ID already used for different input'},409);
  return json({ok:true,audit:row});
});

export const audit = adminOnly(async (request, env) => {
  const {limit,page:n} = page(request);
  return json({audit:(await env.DB.prepare('SELECT * FROM admin_audit ORDER BY id DESC LIMIT ? OFFSET ?').bind(limit,(n-1)*limit).all()).results});
});
export const payments = adminOnly(async (request, env) => {
  const {p,limit,page:n} = page(request), status = (p.get('status') || '').slice(0,32);
  const rows = await env.DB.batch([
    env.DB.prepare("SELECT p.*,u.email FROM payments p JOIN users u ON u.id=p.user_id WHERE (? = '' OR p.status=?) ORDER BY p.id DESC LIMIT ? OFFSET ?").bind(status,status,limit,(n-1)*limit),
    env.DB.prepare("SELECT COUNT(*) AS total FROM payments WHERE (? = '' OR status=?)").bind(status,status),
    env.DB.prepare("SELECT strftime('%Y-%m',paid_at/1000,'unixepoch') AS month,SUM(amount) AS revenue_vnd,COUNT(*) AS payments FROM payments WHERE status='paid' AND currency='VND' AND paid_at IS NOT NULL GROUP BY month ORDER BY month DESC"),
  ]);
  return json({payments:rows[0].results,total:rows[1].results[0].total,revenue:rows[2].results,page:n,limit,currency:'VND'});
});

// Legacy text is deliberately separate from the immutable financial audit.
export const supportNotes = adminOnly(async (request, env) => {
  const { limit, page: n } = page(request);
  const rows = await env.DB.prepare(`SELECT n.audit_id,a.user_id,a.payment_id,n.content,n.expires_at
    FROM admin_support_notes n JOIN admin_audit a ON a.id=n.audit_id
    WHERE n.expires_at > ? ORDER BY n.audit_id DESC LIMIT ? OFFSET ?`)
    .bind(Date.now(),limit,(n-1)*limit).all();
  return json({notes:rows.results});
});

export const redactNote = adminOnly(async (request, env) => {
  const b = await readJson(request,1024);
  if (!Number.isSafeInteger(b?.audit_id) || b.audit_id < 1) return json({error:'Invalid audit ID'},400);
  const actor = await sha256(request.headers.get('authorization').slice(7).trim());
  await env.DB.prepare(`INSERT INTO admin_note_redactions(audit_id,actor,reason,at)
    SELECT audit_id,?,'erasure_request',? FROM admin_support_notes WHERE audit_id=?
    ON CONFLICT(audit_id) DO NOTHING`).bind(actor,Date.now(),b.audit_id).run();
  // The INSERT trigger erases the text atomically and identical retries are harmless.
  return json({ok:true});
});
