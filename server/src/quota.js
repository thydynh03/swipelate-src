// How many Trau chuốt calls an account may make (docs/plan-writing-assist.md section 12).
// A text over LONG_CHARS characters costs 2 calls. Pro has a monthly allowance
// (plus top-ups bought this month), a daily cap and a hidden cost cap; for
// GRACE_DAYS after Pro ends a smaller daily allowance is left.

import { text } from "./messages.js";
import { missingTable } from "./plans.js";

export const TRIAL = 30;
export const MONTHLY_LIMIT = 3000;
export const DAILY_LIMIT = 200;
export const GRACE_DAYS = 3;
export const GRACE_DAILY = 20;
export const LONG_CHARS = 400;
export const TOPUP_CALLS = 1000;
/** Claude Haiku 5.5, US dollars per million tokens. */
export const PRICE = { input: 0.1, output: 0.5 };
/** Default cost cap a month for the 3,000 calls; top-ups raise it in proportion. */
const COST_CAP_USD = 0.8;
const DAY = 86400000;

export const month = (now = Date.now()) => new Date(now).toISOString().slice(0, 7);
export const day = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
export const weight = (text) => ([...text].length > LONG_CHARS ? 2 : 1);
export const cost = (input, output) => (input * PRICE.input + output * PRICE.output) / 1e6;
const costCap = (env, limit) => (Number(env.COST_CAP_USD) || COST_CAP_USD) * (limit / MONTHLY_LIMIT);

export const isPro = (user, now = Date.now()) => user.pro_until > now;
/** Pro has ended less than GRACE_DAYS ago. */
export const inGrace = (user, now = Date.now()) => !isPro(user, now) && user.pro_until > 0 && now < user.pro_until + GRACE_DAYS * DAY;

/** Start of the next UTC month and of the next UTC day, in ms. */
export function resets(now = Date.now()) {
  const d = new Date(now);
  return {
    month: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1),
    day: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1),
  };
}

/**
 * Everything that limits `user` right now. `open` is true while the owner
 * has made Trau chuốt free: every signed-in account then gets Pro's limits
 * (kind "open") without spending its trial.
 */
export async function quota(env, user, now = Date.now(), open = false) {
  const kind = isPro(user, now) ? "pro" : open ? "open" : inGrace(user, now) ? "grace" : "trial";
  const currentMonth = month(now);
  const usage = () => [
    env.DB.prepare("SELECT calls, input_tokens, output_tokens FROM usage WHERE user_id = ? AND month = ?").bind(user.id, currentMonth),
    env.DB.prepare("SELECT calls FROM usage_daily WHERE user_id = ? AND day = ?").bind(user.id, day(now)),
  ];
  let used, today, topupCount = 0;
  try {
    let topupRows;
    [used, today, topupRows] = await env.DB.batch([
      ...usage(),
      env.DB.prepare(
        "SELECT p.id, p.paid_at, c.payment_id AS credited, c.month FROM payments p LEFT JOIN topup_credits c ON c.payment_id = p.id WHERE p.user_id = ? AND p.plan = 'topup' AND p.status = 'paid'",
      ).bind(user.id),
    ]);
    const list = topupRows.results || [];
    const needsRecovery = list.some((r) => r.paid_at === null && r.credited === null);
    const needsClaim = kind === "pro" && list.some((r) => (r.credited !== null && r.month === null) || (r.paid_at === null && r.credited === null));
    if (needsRecovery || needsClaim) {
      if (needsRecovery) {
        // A paid top-up with no paid_at is the durable pre-migration marker for
        // an inactive Pro purchase. Recover it even if the webhook is never retried.
        await env.DB.prepare(`INSERT OR IGNORE INTO topup_credits(payment_id, month)
          SELECT id, NULL FROM payments WHERE user_id=? AND plan='topup'
          AND status='paid' AND paid_at IS NULL`).bind(user.id).run();
      }
      if (needsClaim) {
        // Claim deferred credits only once, during an active Pro period (including
        // activation by promo/admin). The conditional UPDATE is safe under retries.
        await env.DB.prepare(`UPDATE topup_credits SET month=?
          WHERE month IS NULL AND payment_id IN
            (SELECT id FROM payments WHERE user_id=? AND status='paid')`).bind(currentMonth, user.id).run();
      }
      const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM payments p LEFT JOIN topup_credits c ON c.payment_id=p.id WHERE p.user_id = ? AND p.plan = 'topup' AND p.status = 'paid' AND CASE WHEN c.payment_id IS NULL THEN strftime('%Y-%m', p.paid_at / 1000, 'unixepoch') ELSE c.month END = ?")
        .bind(user.id, currentMonth).first();
      topupCount = row?.n ?? 0;
    } else {
      for (const r of list) {
        const creditedMonth = r.credited === null
          ? (r.paid_at ? month(r.paid_at) : null)
          : r.month;
        if (creditedMonth === currentMonth) topupCount += 1;
      }
    }
  } catch (error) {
    if (!missingTable(error)) throw error;
    let fallbackTopups;
    [used, today, fallbackTopups] = await env.DB.batch([
      ...usage(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM payments WHERE user_id=? AND plan='topup' AND status='paid' AND strftime('%Y-%m', paid_at / 1000, 'unixepoch')=?")
        .bind(user.id, currentMonth),
    ]);
    topupCount = fallbackTopups.results[0]?.n ?? 0;
  }
  const u = used.results[0] ?? {};
  const extra = topupCount * TOPUP_CALLS;
  const limit = MONTHLY_LIMIT + extra;
  const cap = costCap(env, limit);
  return {
    kind,
    month_used: u.calls ?? 0,
    month_limit: limit,
    extra,
    day_used: today.results[0]?.calls ?? 0,
    day_limit: kind === "grace" ? GRACE_DAILY : DAILY_LIMIT,
    over_cost: cost(u.input_tokens ?? 0, u.output_tokens ?? 0) >= cap,
  };
}

/** Calls left: the trial, or this month's Pro allowance (never more than today's in grace). */
export function left(user, q) {
  if (q.kind === "trial") return user.trial_left;
  const monthLeft = Math.max(q.month_limit - q.month_used, 0);
  return q.kind === "grace" ? Math.min(monthLeft, Math.max(q.day_limit - q.day_used, 0)) : monthLeft;
}

/** Why a Pro or grace call of `w` calls is refused, as [status, message], or null. */
export function refusal(q, w, now = Date.now(), ui = "vi") {
  if (q.kind === "grace" && q.day_used + w > q.day_limit) {
    return [402, text(ui, "grace_over", GRACE_DAYS, GRACE_DAILY)];
  }
  if (q.month_used + w > q.month_limit) {
    return [402, text(ui, "month_over", q.month_limit, TOPUP_CALLS, resets(now).month)];
  }
  if (q.day_used + w > q.day_limit) {
    return [429, text(ui, "day_over", q.day_limit)];
  }
  if (q.over_cost) return [402, text(ui, "over_cost")];
  return null;
}

/** Reserve both call counters and in-flight cost in one D1 transaction.
 * changes() links the daily update to the immediately preceding monthly update;
 * no other request can interleave statements within this batch.
 */
export async function reserve(env, user, q, w, allowance, now, ui = "vi") {
  const rows = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO usage(user_id, month) VALUES (?, ?)").bind(user.id, month(now)),
    env.DB.prepare("INSERT OR IGNORE INTO usage_daily(user_id, day) VALUES (?, ?)").bind(user.id, day(now)),
    env.DB.prepare(`UPDATE usage SET calls = calls + ?1, reserved_cost = reserved_cost + ?2
      WHERE user_id = ?3 AND month = ?4 AND calls + ?1 <= ?5
      AND (input_tokens * ?6 + output_tokens * ?7) / 1000000 + reserved_cost + ?2 <= ?8
      AND (SELECT calls FROM usage_daily WHERE user_id = ?3 AND day = ?9) + ?1 <= ?10`)
      .bind(w, allowance, user.id, month(now), q.month_limit, PRICE.input, PRICE.output,
        costCap(env, q.month_limit), day(now), q.day_limit),
    env.DB.prepare("UPDATE usage_daily SET calls = calls + ? WHERE user_id = ? AND day = ? AND changes() = 1")
      .bind(w, user.id, day(now)),
    env.DB.prepare("SELECT calls FROM usage WHERE user_id = ? AND month = ?").bind(user.id, month(now)),
    env.DB.prepare("SELECT calls FROM usage_daily WHERE user_id = ? AND day = ?").bind(user.id, day(now)),
  ]);
  if (rows[2].meta.changes === 1) return null;
  // Use the transaction's snapshot for the refusal, even if another call refunds later.
  return refusal({ ...q, month_used: rows[4].results[0].calls,
    day_used: rows[5].results[0].calls, over_cost: true }, w, now, ui);
}

/** Release the hold; failed upstream requests also return their call credits. */
export function settle(env, user, w, allowance, tokens, now) {
  const refund = tokens ? 0 : w;
  return env.DB.batch([
    env.DB.prepare(`UPDATE usage SET calls = MAX(0, calls - ?),
      reserved_cost = MAX(0, reserved_cost - ?), input_tokens = input_tokens + ?, output_tokens = output_tokens + ?
      WHERE user_id = ? AND month = ?`)
      .bind(refund, allowance, tokens?.input ?? 0, tokens?.output ?? 0, user.id, month(now)),
    env.DB.prepare("UPDATE usage_daily SET calls = MAX(0, calls - ?) WHERE user_id = ? AND day = ?")
      .bind(refund, user.id, day(now)),
  ]);
}

/** Counts `w` calls and their tokens for this month and today. */
export function record(env, user, w, tokens, now = Date.now()) {
  return env.DB.batch([
    env.DB.prepare(
      "INSERT INTO usage (user_id, month, calls, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT (user_id, month) DO UPDATE SET calls = calls + excluded.calls, input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens",
    ).bind(user.id, month(now), w, tokens.input, tokens.output),
    env.DB.prepare(
      "INSERT INTO usage_daily (user_id, day, calls) VALUES (?, ?, ?) ON CONFLICT (user_id, day) DO UPDATE SET calls = calls + excluded.calls",
    ).bind(user.id, day(now), w),
  ]);
}
