// Swipelate accounts: sign in with a 6-digit code sent by email, no password.
// Codes and session tokens are stored only as SHA-256 hashes.

import { clientNetwork, json, limited, minuteCounter, randomToken, readJson, sameText, sha256 } from "./util.js";
import { codeMessage, sendMail } from "./mail.js";

export const TRIAL = 30;
export const MONTHLY_LIMIT = 3000;
const CODE_TTL = 10 * 60 * 1000;
const RESEND_AFTER = 60 * 1000;
const MAX_ATTEMPTS = 5;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

const startsPerNetwork = minuteCounter(5);

export const month = (now = Date.now()) => new Date(now).toISOString().slice(0, 7);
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
  // One write an hour at most, to know which sessions are still used.
  const now = Date.now();
  if (now - user.last_seen > 3600000) {
    await env.DB.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").bind(now, hash).run();
  }
  return user;
}

export const isPro = (user, now = Date.now()) => user.pro_until > now;

/** Calls this user can still make: this month's Pro allowance, or the trial. */
export async function remaining(env, user, now = Date.now()) {
  if (!isPro(user, now)) return user.trial_left;
  const row = await env.DB.prepare("SELECT calls FROM usage WHERE user_id = ? AND month = ?").bind(user.id, month(now)).first();
  return Math.max(MONTHLY_LIMIT - (row?.calls ?? 0), 0);
}

export async function describe(env, user) {
  const pro = isPro(user);
  return {
    email: user.email,
    plan: pro ? "pro" : "free",
    pro_until: user.pro_until ? new Date(user.pro_until).toISOString() : "",
    trial_left: user.trial_left,
    remaining: await remaining(env, user),
    monthly_limit: MONTHLY_LIMIT,
  };
}

/** POST /auth/start {email}: emails a new code. */
export async function start(request, env) {
  const where = clientNetwork(request);
  if (startsPerNetwork(where) || (await limited(env.AUTH_LIMITER, where))) {
    return json({ error: "Gửi mã quá nhiều lần, thử lại sau một phút" }, 429);
  }
  const body = await readJson(request, 1024);
  const email = String(body?.email ?? "").trim().toLowerCase();
  if (!EMAIL.test(email)) return json({ error: "Email không hợp lệ" }, 400);

  const now = Date.now();
  const previous = await env.DB.prepare("SELECT sent_at FROM otps WHERE email = ?").bind(email).first();
  if (previous && now - previous.sent_at < RESEND_AFTER) {
    return json({ error: "Vừa gửi mã tới email này, đợi một phút rồi thử lại" }, 429);
  }
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  await env.DB.prepare(
    "INSERT INTO otps (email, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, 0, ?) " +
      "ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, sent_at = excluded.sent_at",
  )
    .bind(email, await codeHash(email, code), now + CODE_TTL, now)
    .run();
  try {
    await sendMail(env, codeMessage(email, code));
  } catch (error) {
    console.log(`mail failed: ${error.message}`);
    await env.DB.prepare("DELETE FROM otps WHERE email = ?").bind(email).run();
    return json({ error: "Không gửi được email, thử lại sau" }, 502);
  }
  return json({ ok: true });
}

/** POST /auth/verify {email, code, device}: answers with a session token. */
export async function verify(request, env) {
  const body = await readJson(request, 1024);
  const email = String(body?.email ?? "").trim().toLowerCase();
  const code = String(body?.code ?? "").trim();
  if (!EMAIL.test(email) || !/^\d{6}$/.test(code)) return json({ error: "Mã không đúng" }, 400);

  const now = Date.now();
  const otp = await env.DB.prepare("SELECT * FROM otps WHERE email = ?").bind(email).first();
  if (!otp || otp.expires_at < now) return json({ error: "Mã đã hết hạn, xin mã mới" }, 400);
  if (otp.attempts >= MAX_ATTEMPTS) return json({ error: "Nhập sai quá 5 lần, xin mã mới" }, 429);
  if (!sameText(await codeHash(email, code), otp.code_hash)) {
    // Counted before answering, so parallel guesses cannot get past the limit.
    await env.DB.prepare("UPDATE otps SET attempts = attempts + 1 WHERE email = ?").bind(email).run();
    const left = MAX_ATTEMPTS - otp.attempts - 1;
    return json({ error: left > 0 ? `Mã không đúng, còn ${left} lần thử` : "Nhập sai quá 5 lần, xin mã mới" }, left > 0 ? 400 : 429);
  }

  // A code works once: deleting it is the claim, so a second request with it fails here.
  const claimed = await env.DB.prepare("DELETE FROM otps WHERE email = ? AND code_hash = ?").bind(email, otp.code_hash).run();
  if (!claimed.meta.changes) return json({ error: "Mã đã hết hạn, xin mã mới" }, 400);

  const token = randomToken();
  const device = String(body?.device ?? "").slice(0, 80);
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO users (email, trial_left, created_at) VALUES (?, ?, ?)").bind(email, TRIAL, now),
    env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, device, created_at, last_seen) SELECT ?, id, ?, ?, ? FROM users WHERE email = ?",
    ).bind(await sha256(token), device, now, now, email),
  ]);
  return json({ token });
}

/** POST /auth/logout: ends this session. */
export async function logout(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ error: "Chưa đăng nhập" }, 401);
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(user.token_hash).run();
  return json({ ok: true });
}

/** GET /me: plan, end date, calls left. */
export async function me(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ error: "Chưa đăng nhập" }, 401);
  return json(await describe(env, user));
}

const redeemsPerUser = minuteCounter(5);
const DAY = 86400000;

/** POST /redeem {code}: a promo code adds its days of Pro, once per account. */
export async function redeem(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ error: "Chưa đăng nhập" }, 401);
  // Few tries a minute, so codes cannot be guessed.
  if (redeemsPerUser(String(user.id))) return json({ error: "Thử quá nhiều lần, đợi một phút" }, 429);
  const body = await readJson(request, 1024);
  const code = String(body?.code ?? "").trim().toLowerCase();
  const invalid = json({ error: "Mã không hợp lệ hoặc đã hết hạn" }, 400);
  if (!code || code.length > 40) return invalid;

  const now = Date.now();
  const promo = await env.DB.prepare("SELECT * FROM promo_codes WHERE code = ?").bind(code).first();
  if (!promo || !promo.active || promo.starts_at > now || (promo.expires_at && promo.expires_at < now)) return invalid;
  const claimed = await env.DB.prepare("INSERT OR IGNORE INTO redemptions (user_id, code, at) VALUES (?, ?, ?)").bind(user.id, code, now).run();
  if (!claimed.meta.changes) return json({ error: "Tài khoản này đã dùng mã này rồi" }, 409);
  const counted = await env.DB.prepare("UPDATE promo_codes SET used = used + 1 WHERE code = ? AND (max_uses = 0 OR used < max_uses)").bind(code).run();
  if (!counted.meta.changes) {
    await env.DB.prepare("DELETE FROM redemptions WHERE user_id = ? AND code = ?").bind(user.id, code).run();
    return invalid;
  }
  const until = Math.max(user.pro_until, now) + promo.days * DAY;
  await env.DB.prepare("UPDATE users SET plan = 'pro', pro_until = ? WHERE id = ?").bind(until, user.id).run();
  const fresh = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
  return json({ ...(await describe(env, fresh)), days: promo.days });
}
