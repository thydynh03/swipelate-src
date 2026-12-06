// Swipelate accounts: sign in with a 6-digit code sent by email, no password.
// Codes and session tokens are stored only as SHA-256 hashes.

import { EMAIL_RE, clientNetwork, json, limited, minuteCounter, noStoreJson, randomToken, readJson, sameText, sha256 } from "./util.js";
import { codeMessage, sendMail } from "./mail.js";
import { say } from "./messages.js";
import { GRACE_DAYS, LONG_CHARS, TRIAL, isPro, left, quota, resets } from "./quota.js";
import { proOnly } from "./features.js";
import { claimNewTrial, reserveOtpGlobal, releaseOtpGlobal } from "./trial.js";

export { MONTHLY_LIMIT, isPro, month } from "./quota.js";
/** Signing in on one more device signs out the one used longest ago. */
export const MAX_DEVICES = 4;
/** Sliding inactivity TTL for user sessions (90 days). */
export const SESSION_TTL_MS = 90 * 86400000;
const CODE_TTL = 10 * 60 * 1000;
const RESEND_AFTER = 60 * 1000;
const MAX_ATTEMPTS = 5;
const EMAIL = EMAIL_RE;

const startsPerNetwork = minuteCounter(5);
const verifiesPerNetwork = minuteCounter(5);

const codeHash = (email, code) => sha256(`${email}:${code}`);

/** The signed-in user for the request's bearer token, or null. */
export async function sessionUser(env, request) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (token.length < 20 || token.length > 100) return null;
  const hash = await sha256(token);
  const user = await env.DB.prepare(
    "SELECT u.*, s.token_hash, s.last_seen FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
  )
    .bind(hash)
    .first();
  if (!user) return null;
  const now = Date.now();
  if (!user.last_seen || now - user.last_seen > SESSION_TTL_MS) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
    return null;
  }
  // One write an hour at most, to know which sessions are still used.
  if (now - user.last_seen > 3600000) {
    await env.DB.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").bind(now, hash).run();
  }
  return user;
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : "");

export async function describe(env, user, now = Date.now(), open) {
  const free = await proOnly(env, now);
  const q = await quota(env, user, now, open ?? !free.polish);
  return {
    email: user.email,
    plan: isPro(user, now) ? "pro" : "free",
    pro_until: iso(user.pro_until),
    // Set while Pro has ended less than GRACE_DAYS ago.
    grace_until: q.kind === "grace" ? iso(user.pro_until + GRACE_DAYS * 86400000) : "",
    trial_left: user.trial_left,
    // Calls left: this month's Pro allowance, or the trial.
    remaining: left(user, q),
    monthly_limit: q.month_limit,
    topup: q.extra,
    daily_limit: q.day_limit,
    daily_left: Math.max(q.day_limit - q.day_used, 0),
    resets_at: iso(resets(now).month),
    long_chars: LONG_CHARS,
    max_devices: MAX_DEVICES,
    // Features that need Pro right now (admin page switches); the rest are free.
    pro_only: free,
  };
}

/** POST /auth/start {email}: emails a new code. */
export async function start(request, env) {
  const where = clientNetwork(request);
  if (startsPerNetwork(where) || (await limited(env.AUTH_LIMITER, where))) {
    return json({ error: say(request, "auth_too_many") }, 429);
  }
  const body = await readJson(request, 1024);
  const email = String(body?.email ?? "").trim().toLowerCase();
  if (!EMAIL.test(email)) return json({ error: say(request, "email_invalid") }, 400);

  const now = Date.now();
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  const hash = await codeHash(email, code);
  if (!(await reserveOtpGlobal(env, now))) {
    return json({ error: say(request, "otp_daily_cap") }, 429);
  }
  let claimed;
  try {
    // The database grants one sender per email/window, including across isolates.
    claimed = await env.DB.prepare(
      "INSERT INTO otps (email, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, 0, ?) " +
        "ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, sent_at = excluded.sent_at " +
        "WHERE otps.sent_at <= ?",
    ).bind(email, hash, now + CODE_TTL, now, now - RESEND_AFTER).run();
  } catch (error) {
    await releaseOtpGlobal(env, now);
    throw error;
  }
  if (claimed.meta.changes !== 1) {
    await releaseOtpGlobal(env, now);
    return json({ error: say(request, "code_just_sent") }, 429);
  }
  try {
    await sendMail(env, codeMessage(email, code));
  } catch (error) {
    console.log(`mail failed: ${error.message}`);
    try {
      await env.DB.prepare("DELETE FROM otps WHERE email = ? AND code_hash = ? AND sent_at = ? AND expires_at = ?")
        .bind(email, hash, now, now + CODE_TTL).run();
    } finally {
      await releaseOtpGlobal(env, now);
    }
    return json({ error: say(request, "mail_failed") }, 502);
  }
  return json({ ok: true });
}

/** POST /auth/verify {email, code, device}: answers with a session token. */
export async function verify(request, env) {
  const where = clientNetwork(request);
  if (verifiesPerNetwork(where) || (await limited(env.AUTH_LIMITER, `verify:${where}`))) {
    return json({ error: say(request, "auth_too_many") }, 429);
  }
  const body = await readJson(request, 1024);
  const email = String(body?.email ?? "").trim().toLowerCase();
  const code = String(body?.code ?? "").trim();
  if (!EMAIL.test(email) || !/^\d{6}$/.test(code)) return json({ error: say(request, "code_wrong") }, 400);

  const now = Date.now();
  const otp = await env.DB.prepare("SELECT * FROM otps WHERE email = ?").bind(email).first();
  if (!otp || otp.expires_at < now) return json({ error: say(request, "code_expired") }, 400);
  // Reserve against this exact code before hashing/comparing the guess. A stale
  // reader must not compare after another request consumes or replaces the code.
  const reserved = await env.DB.prepare(
    "UPDATE otps SET attempts = attempts + 1 WHERE email = ? AND code_hash = ? AND sent_at = ? AND expires_at = ? AND expires_at >= ? AND attempts < ?",
  ).bind(email, otp.code_hash, otp.sent_at, otp.expires_at, Date.now(), MAX_ATTEMPTS).run();
  if (reserved.meta.changes !== 1) return json({ error: say(request, "code_locked") }, 429);
  if (!sameText(await codeHash(email, code), otp.code_hash)) {
    const current = await env.DB.prepare("SELECT attempts FROM otps WHERE email = ?").bind(email).first();
    const left = current ? MAX_ATTEMPTS - current.attempts : 0;
    return json({ error: left > 0 ? say(request, "code_wrong_left", left) : say(request, "code_locked") }, left > 0 ? 400 : 429);
  }

  // A code works once: deleting it is the claim, so a second request with it fails here.
  const claimed = await env.DB.prepare("DELETE FROM otps WHERE email = ? AND code_hash = ? AND sent_at = ? AND expires_at = ?")
    .bind(email, otp.code_hash, otp.sent_at, otp.expires_at).run();
  if (!claimed.meta.changes) return json({ error: say(request, "code_expired") }, 400);

  const token = randomToken();
  const device = String(body?.device ?? "").slice(0, 80);
  // Claim trial eligibility before inserting the new user so concurrent sign-ins
  // across Gmail aliases race cleanly on trial_claims and select one winner.
  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  let initialTrial = 0;
  if (!existing) {
    try {
      initialTrial = await claimNewTrial(env, email, clientNetwork(request), now);
    } catch {
      console.log("trial claim failed");
      initialTrial = 0;
    }
  }
  const [, , dropped] = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO users (email, trial_left, created_at) VALUES (?, ?, ?)").bind(email, initialTrial, now),
    env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, device, created_at, last_seen) SELECT ?, id, ?, ?, ? FROM users WHERE email = ?",
    ).bind(await sha256(token), device, now, now, email),
    // At most MAX_DEVICES sessions: the new one stays, the ones used longest ago go.
    env.DB.prepare(
      "DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?1) AND token_hash NOT IN " +
        "(SELECT token_hash FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?1) ORDER BY last_seen DESC, created_at DESC LIMIT ?2)",
    ).bind(email, MAX_DEVICES),
  ]);
  return json({ token, signed_out: dropped.meta.changes ?? 0 });
}

/** POST /auth/logout: ends this session. */
export async function logout(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ error: say(request, "not_signed_in") }, 401);
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(user.token_hash).run();
  return json({ ok: true });
}

/** GET /me: plan, end date, calls left. */
export async function me(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return noStoreJson({ error: say(request, "not_signed_in") }, 401);
  return noStoreJson(await describe(env, user));
}

const redeemsPerUser = minuteCounter(5);
const redeemsPerNetwork = minuteCounter(5);
const DAY = 86400000;

/** POST /redeem {code}: a promo code adds its days of Pro, once per account. */
export async function redeem(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ error: say(request, "not_signed_in") }, 401);
  // Few tries a minute, so codes cannot be guessed.
  const where = clientNetwork(request);
  if (
    redeemsPerUser(String(user.id)) ||
    redeemsPerNetwork(where) ||
    (await limited(env.AUTH_LIMITER, `redeem:user:${user.id}`)) ||
    (await limited(env.AUTH_LIMITER, `redeem:ip:${where}`))
  ) {
    return json({ error: say(request, "redeem_too_many") }, 429);
  }
  const body = await readJson(request, 1024);
  const code = String(body?.code ?? "").trim().toLowerCase();
  const invalid = json({ error: say(request, "promo_invalid") }, 400);
  if (!code || code.length > 40) return invalid;

  const now = Date.now();
  const promo = await env.DB.prepare("SELECT * FROM promo_codes WHERE code = ?").bind(code).first();
  if (!promo || !promo.active || promo.starts_at > now || (promo.expires_at && promo.expires_at < now)) return invalid;
  const [, claimed, , fresh] = await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET plan = 'pro', pro_until = MAX(pro_until, ?1) + (SELECT days FROM promo_codes WHERE code = ?2) * ?3 " +
        "WHERE id = ?4 AND NOT EXISTS (SELECT 1 FROM redemptions WHERE user_id = ?4 AND code = ?2) " +
        "AND EXISTS (SELECT 1 FROM promo_codes WHERE code = ?2 AND active = 1 AND starts_at <= ?1 " +
        "AND (expires_at = 0 OR expires_at >= ?1) AND (max_uses = 0 OR used < max_uses))",
    ).bind(now, code, DAY, user.id),
    env.DB.prepare(
      "INSERT OR IGNORE INTO redemptions (user_id, code, at) " +
        "SELECT ?1, code, ?2 FROM promo_codes WHERE code = ?3 AND active = 1 AND starts_at <= ?2 " +
        "AND (expires_at = 0 OR expires_at >= ?2) AND (max_uses = 0 OR used < max_uses) " +
        "AND EXISTS (SELECT 1 FROM users WHERE id = ?1)",
    ).bind(user.id, now, code),
    env.DB.prepare("UPDATE promo_codes SET used = used + 1 WHERE code = ?1 AND changes() = 1").bind(code),
    env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id),
  ]);
  if (!claimed.meta.changes) {
    const redeemed = await env.DB.prepare("SELECT 1 FROM redemptions WHERE user_id = ? AND code = ?").bind(user.id, code).first();
    return redeemed ? json({ error: say(request, "promo_used") }, 409) : invalid;
  }
  return json({ ...(await describe(env, fresh.results[0])), days: promo.days });
}
