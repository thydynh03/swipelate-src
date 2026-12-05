// Admin API for website/stats.html. Sign in with the PIN in secret ADMIN_PIN;
// every other admin route needs the session token it returns.
// A 6-digit PIN is short, so all tries are capped per network (5 per 15
// minutes) and in total (20 per hour), stored in D1 so every Cloudflare
// location shares the count.

import { DEVICE_ID_RE, clientNetwork, json, randomToken, readJson, sameText, sha256 } from "./util.js";
import { MONTHLY_LIMIT, PRICE, month } from "./quota.js";
import { logDays } from "./retention.js";
import { missingTable } from "./plans.js";

const SESSION_TTL = 12 * 3600 * 1000;
const NETWORK_TRIES = { max: 5, window: 15 * 60 * 1000 };
const TOTAL_TRIES = { max: 20, window: 60 * 60 * 1000 };

async function reserveAttempt(env, key, rule, now) {
  const result = await env.DB.prepare(
    "INSERT INTO admin_failures (network, count, first_at) VALUES (?, 1, ?) " +
      "ON CONFLICT (network) DO UPDATE SET count = CASE WHEN ? - first_at >= ? THEN 1 ELSE count + 1 END, " +
      "first_at = CASE WHEN ? - first_at >= ? THEN ? ELSE first_at END " +
      "WHERE ? - first_at >= ? OR count < ?",
  )
    .bind(key, now, now, rule.window, now, rule.window, now, now, rule.window, rule.max)
    .run();
  return result.meta.changes === 1;
}

/** POST /admin/login {pin} → {token, expires_at} */
export async function login(request, env) {
  if (!env.ADMIN_PIN) return json({ error: "Trang quản trị chưa được bật (thiếu ADMIN_PIN)" }, 503);
  const now = Date.now();
  const where = `net:${clientNetwork(request)}`;
  // Both budgets must be reserved before comparing. Do not refund/reset on
  // success: that would reopen slots for guesses racing a valid login.
  if (!(await reserveAttempt(env, where, NETWORK_TRIES, now)) || !(await reserveAttempt(env, "*", TOTAL_TRIES, now))) {
    return json({ error: "Nhập sai quá nhiều lần, thử lại sau" }, 429);
  }
  const body = await readJson(request, 256);
  const pin = String(body?.pin ?? "");
  if (!sameText(await sha256(pin), await sha256(env.ADMIN_PIN))) {
    return json({ error: "PIN không đúng" }, 401);
  }
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO admin_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), now, now + SESSION_TTL),
  ]);
  return json({ token, expires_at: now + SESSION_TTL });
}

/** Whether the request carries a live admin session. */
export async function isAdmin(env, request) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (token.length < 20 || token.length > 100) return false;
  const row = await env.DB.prepare("SELECT expires_at FROM admin_sessions WHERE token_hash = ?").bind(await sha256(token)).first();
  return !!row && row.expires_at > Date.now();
}

/** Wraps a handler so it answers 401 without an admin session. */
export const adminOnly = (handler) => async (request, env) =>
  (await isAdmin(env, request)) ? handler(request, env) : json({ error: "Cần đăng nhập quản trị" }, 401);

export async function logout(request, env) {
  const token = (request.headers.get("authorization") || "").slice(7).trim();
  await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true });
}

/** GET /admin/overview: accounts, Pro, AI calls and cost, payments. */
export async function overview(request, env) {
  const now = Date.now();
  const days = 30;
  const since = now - (days - 1) * 86400000;
  const sinceDay = new Date(since).toISOString().slice(0, 10);
  const [users, pro, usage, daily, paid, promos, contact] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS recent FROM users").bind(since),
    env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE pro_until > ?").bind(now),
    env.DB.prepare("SELECT COUNT(DISTINCT user_id) AS users, SUM(calls) AS calls, SUM(input_tokens) AS input, SUM(output_tokens) AS output FROM usage WHERE month = ?").bind(month(now)),
    env.DB.prepare(
      "SELECT strftime('%Y-%m-%d', at / 1000, 'unixepoch') AS day, COUNT(*) AS calls, COUNT(DISTINCT user_id) AS users FROM polish_logs WHERE at >= ? GROUP BY day ORDER BY day",
    ).bind(since),
    env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM payments WHERE status = 'paid'"),
    env.DB.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS users FROM redemptions"),
    env.DB.prepare("SELECT COUNT(*) AS n FROM contact_messages WHERE status = 'new'"),
  ]);
  let refundPending = 0;
  try {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM refund_requests WHERE status = 'pending'").first();
    refundPending = row?.n ?? 0;
  } catch (error) {
    if (!missingTable(error)) throw error;
  }
  const u = usage.results[0] ?? {};
  const cost = ((u.input ?? 0) * PRICE.input + (u.output ?? 0) * PRICE.output) / 1e6;
  return json({
    since: sinceDay,
    days,
    users: users.results[0]?.n ?? 0,
    users_recent: users.results[0]?.recent ?? 0,
    pro: pro.results[0]?.n ?? 0,
    month: month(now),
    month_users: u.users ?? 0,
    month_calls: u.calls ?? 0,
    month_input_tokens: u.input ?? 0,
    month_output_tokens: u.output ?? 0,
    month_cost_usd: Math.round(cost * 10000) / 10000,
    monthly_limit: MONTHLY_LIMIT,
    daily: daily.results,
    payments: paid.results[0]?.n ?? 0,
    revenue_vnd: paid.results[0]?.amount ?? 0,
    redemptions: promos.results[0]?.n ?? 0,
    redeemers: promos.results[0]?.users ?? 0,
    contact_new: contact.results[0]?.n ?? 0,
    refund_pending: refundPending,
  });
}

/** GET /admin/promos: every code with how many accounts used it. */
export async function listPromos(request, env) {
  const { results } = await env.DB.prepare(
    "SELECT p.*, (SELECT COUNT(*) FROM redemptions r WHERE r.code = p.code) AS redeemers, " +
      "(SELECT MAX(at) FROM redemptions r WHERE r.code = p.code) AS last_at FROM promo_codes p ORDER BY p.created_at DESC, p.code",
  ).all();
  return json({ promos: results, now: Date.now() });
}

/** POST /admin/promos {code, days, max_uses, starts_at, expires_at, active, note}: creates or updates a code. */
export async function savePromo(request, env) {
  const body = await readJson(request, 2048);
  const code = String(body?.code ?? "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,40}$/.test(code)) return json({ error: "Mã gồm 3–40 ký tự a-z, 0-9, - hoặc _" }, 400);
  const int = (v, min, max) => {
    const n = Math.trunc(Number(v ?? 0));
    return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : min;
  };
  const days = int(body.days, 1, 3650);
  const maxUses = int(body.max_uses, 0, 1e9);
  const startsAt = int(body.starts_at, 0, 8.64e15);
  const expiresAt = int(body.expires_at, 0, 8.64e15);
  if (expiresAt && startsAt && expiresAt <= startsAt) return json({ error: "Ngày hết hạn phải sau ngày bắt đầu" }, 400);
  const active = body.active === false || body.active === 0 ? 0 : 1;
  const note = String(body.note ?? "").slice(0, 200);
  await env.DB.prepare(
    "INSERT INTO promo_codes (code, days, max_uses, starts_at, expires_at, active, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (code) DO UPDATE SET days = excluded.days, max_uses = excluded.max_uses, starts_at = excluded.starts_at, " +
      "expires_at = excluded.expires_at, active = excluded.active, note = excluded.note",
  )
    .bind(code, days, maxUses, startsAt, expiresAt, active, note, Date.now())
    .run();
  return json({ ok: true, code });
}

/** GET /admin/redemptions?code=: who used which code, newest first. */
export async function listRedemptions(request, env) {
  const code = new URL(request.url).searchParams.get("code");
  const query = code
    ? env.DB.prepare("SELECT r.code, r.at, u.email, u.pro_until FROM redemptions r JOIN users u ON u.id = r.user_id WHERE r.code = ? ORDER BY r.at DESC LIMIT 500").bind(code.toLowerCase())
    : env.DB.prepare("SELECT r.code, r.at, u.email, u.pro_until FROM redemptions r JOIN users u ON u.id = r.user_id ORDER BY r.at DESC LIMIT 500");
  return json({ redemptions: (await query.all()).results });
}

/** GET /admin/users: every account that signed in with an email, newest first. */
export async function listUsers(request, env) {
  const { results } = await env.DB.prepare(
    "SELECT email, plan, pro_until, trial_left, created_at FROM users ORDER BY created_at DESC LIMIT 1000",
  ).all();
  return json({ users: results });
}

/** GET /admin/polish-logs?q=&before=&limit=: account/time and token counts only. */
export async function listPolishLogs(request, env) {
  const params = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Math.trunc(Number(params.get("limit"))) || 50, 1), 200);
  const before = Math.trunc(Number(params.get("before"))) || Number.MAX_SAFE_INTEGER;
  const q = (params.get("q") || "").trim().slice(0, 100);
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const { results } = await env.DB.prepare(
    "SELECT l.id, l.at, l.input_tokens, l.output_tokens, u.email " +
      "FROM polish_logs l JOIN users u ON u.id = l.user_id WHERE l.id < ?1 " +
      "AND (?2 = '' OR u.email LIKE ?2 ESCAPE '\\') " +
      "ORDER BY l.id DESC LIMIT ?3",
  )
    .bind(before, q ? like : "", limit)
    .all();
  return json({ logs: results, log_days: logDays(env) });
}

/** GET /admin/visitors?kind=app|web|&limit=: who pinged lately, with the admin's own IP to tell them apart. */
export async function listVisitors(request, env) {
  const params = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Math.trunc(Number(params.get("limit"))) || 200, 1), 1000);
  const kind = ["app", "web"].includes(params.get("kind")) ? params.get("kind") : "";
  const { results } = await env.DB.prepare(
    "SELECT day, kind, v.id, at, ip, country, city, isp, ua, version, os, name, o.id IS NOT NULL AS mine FROM visitors v LEFT JOIN owner_ids o ON o.id = v.id WHERE ?1 = '' OR kind = ?1 ORDER BY at DESC LIMIT ?2",
  )
    .bind(kind, limit)
    .all();
  return json({ visitors: results, me: request.headers.get("cf-connecting-ip") || "" });
}

/** POST /admin/mine {id, mine}: mark a machine as the owner's. Its past counts are removed and new ones are not kept. */
export async function markMine(request, env) {
  const body = await readJson(request, 256);
  const id = typeof body?.id === "string" ? body.id : "";
  if (!DEVICE_ID_RE.test(id)) return json({ error: "bad request" }, 400);
  if (body.mine) {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO owner_ids (id) VALUES (?)").bind(id),
      env.DB.prepare("DELETE FROM hits WHERE id = ?").bind(id),
      env.DB.prepare("DELETE FROM uninstalls WHERE id = ?").bind(id),
    ]);
  } else {
    await env.DB.prepare("DELETE FROM owner_ids WHERE id = ?").bind(id).run();
  }
  return json({ ok: true });
}

/** GET /admin/contact?status=new|done|all&before=&limit=: messages from the contact form, newest first. */
export async function listContact(request, env) {
  const params = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Math.trunc(Number(params.get("limit"))) || 50, 1), 200);
  const before = Math.trunc(Number(params.get("before"))) || Number.MAX_SAFE_INTEGER;
  const status = ["new", "done"].includes(params.get("status")) ? params.get("status") : "";
  const { results } = await env.DB.prepare(
    "SELECT id, at, topic, name, email, message, version, lang, status FROM contact_messages " +
      "WHERE id < ?1 AND (?2 = '' OR status = ?2) ORDER BY id DESC LIMIT ?3",
  )
    .bind(before, status, limit)
    .all();
  return json({ messages: results });
}

/** POST /admin/contact {id, status: "new"|"done"}: marks a message as handled (or not). */
export async function markContact(request, env) {
  const body = await readJson(request, 256);
  const id = Math.trunc(Number(body?.id));
  if (!Number.isFinite(id) || id < 1 || !["new", "done"].includes(body?.status)) return json({ error: "Yêu cầu không hợp lệ" }, 400);
  const { meta } = await env.DB.prepare("UPDATE contact_messages SET status = ? WHERE id = ?").bind(body.status, id).run();
  return meta.changes ? json({ ok: true }) : json({ error: "Không tìm thấy tin" }, 404);
}
