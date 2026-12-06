// Swipelate Pro payments through PayOS (VietQR bank transfer), written from
// https://payos.vn/docs/api/ and
// https://payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature/
// Secrets: PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY.

import { clientNetwork, json, limited, readJson, sameText, hmacSha256, minuteCounter } from "./util.js";
import { sessionUser } from "./account.js";
import { isPro, TOPUP_CALLS } from "./quota.js";
import { DEFAULT_PLANS, readPlans, missingTable } from "./plans.js";
import { say } from "./messages.js";

// Top-ups paid while Pro is inactive wait for the next active Pro period.
export const PLANS = DEFAULT_PLANS;
const checkoutLimit = minuteCounter(5);
const checkoutPerNetwork = minuteCounter(5);
const API = "https://api-merchant.payos.vn/v2/payment-requests";

/** PayOS's signed string: keys sorted, `key=value` joined by `&`; null/undefined become "". */
export function signedText(data) {
  const value = (v) => {
    if (v === null || v === undefined || v === "null" || v === "undefined") return "";
    if (Array.isArray(v)) return JSON.stringify(v.map((item) => (item && typeof item === "object" ? sortKeys(item) : item)));
    if (typeof v === "object") return JSON.stringify(sortKeys(v));
    return String(v);
  };
  return Object.keys(data)
    .sort()
    .map((key) => `${key}=${value(data[key])}`)
    .join("&");
}

function sortKeys(object) {
  return Object.fromEntries(Object.keys(object).sort().map((key) => [key, object[key]]));
}

export const sign = (checksumKey, data) => hmacSha256(checksumKey, signedText(data));

/** `until` (ms) moved forward by `months` calendar months, from now if it has passed. */
export function extend(until, months, now = Date.now()) {
  const from = new Date(Math.max(until, now));
  const day = from.getUTCDate();
  from.setUTCMonth(from.getUTCMonth() + months);
  // 31 January + 1 month must not become 3 March.
  if (from.getUTCDate() < day) from.setUTCDate(0);
  return from.getTime();
}

/** POST /billing/checkout {plan}: a PayOS payment link for the signed-in user. */
export async function checkout(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ error: say(request, "not_signed_in") }, 401);
  const body = await readJson(request, 1024);
  const plan = Object.hasOwn(PLANS, body?.plan) ? body.plan : null;
  if (!plan) return json({ error: say(request, "plan_invalid") }, 400);
  if (plan === "topup" && !isPro(user)) return json({ error: say(request, "topup_needs_pro") }, 400);
  if (!env.PAYOS_CLIENT_ID || !env.PAYOS_API_KEY || !env.PAYOS_CHECKSUM_KEY) {
    return json({ error: say(request, "payments_off") }, 503);
  }

  const where = clientNetwork(request);
  if (
    checkoutLimit(String(user.id)) ||
    checkoutPerNetwork(where) ||
    (await limited(env.AUTH_LIMITER, `checkout:user:${user.id}`)) ||
    (await limited(env.AUTH_LIMITER, `checkout:ip:${where}`))
  ) {
    return json({ error: say(request, "redeem_too_many") }, 429);
  }
  const catalog = await readPlans(env);
  const terms = catalog.plans[plan];
  const hasExpectedAmount = body?.expected_amount !== undefined && body?.expected_amount !== null;
  const hasExpectedMonths = body?.expected_months !== undefined && body?.expected_months !== null;
  const hasExpectedCredits = body?.expected_topup_credits !== undefined && body?.expected_topup_credits !== null;
  const currentCredits = terms.credits ?? null;
  const expectedCreditsTarget = currentCredits ?? (plan === "topup" ? TOPUP_CALLS : null);
  if (
    (hasExpectedAmount && body.expected_amount !== terms.amount) ||
    (hasExpectedMonths && body.expected_months !== terms.months) ||
    (hasExpectedCredits && body.expected_topup_credits !== expectedCreditsTarget)
  ) {
    return json(
      {
        ok: false,
        error: "plan_changed",
        plan: {
          id: plan,
          amount: terms.amount,
          months: terms.months,
          credits: currentCredits,
        },
      },
      409,
    );
  }
  const now = Date.now();
  // Unique, positive and within JavaScript's safe integers.
  let orderCode;
  const site = (env.PUBLIC_SITE || "https://swipelate.com").replace(/\/$/, "");
  const fields = {
    amount: terms.amount,
    cancelUrl: `${site}/pricing.html?payment=cancelled`,
    returnUrl: `${site}/pricing.html?payment=done`,
  };
  let inserted = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const random = crypto.getRandomValues(new Uint32Array(2));
    orderCode = (random[0] & 0xffff) * 0x100000000 + random[1] + 1;
    const order = env.DB.prepare(
      "INSERT INTO payments (user_id, provider, provider_ref, plan, amount, currency, status, created_at) VALUES (?, 'payos', ?, ?, ?, 'VND', 'pending', ?)",
    ).bind(user.id, String(orderCode), plan, fields.amount, now);
    try {
      if (catalog.editable) await env.DB.batch([order, env.DB.prepare("INSERT INTO order_terms(payment_id,amount,months) SELECT id,?,? FROM payments WHERE provider_ref=?").bind(terms.amount,terms.months,String(orderCode))]);
      else await order.run();
      inserted = true;
      break;
    } catch (error) {
      if (!String(error.message).includes("UNIQUE constraint failed: payments.provider_ref")) throw error;
    }
  }
  if (!inserted) return json({ error: say(request, "checkout_failed") }, 503);
  fields.orderCode = orderCode;
  // At most 9 characters for bank accounts not linked through PayOS.
  fields.description = `SW${String(orderCode).slice(-7)}`;
  try {
    const response = await fetch(env.PAYOS_API || API, {
      method: "POST",
      headers: { "x-client-id": env.PAYOS_CLIENT_ID, "x-api-key": env.PAYOS_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ ...fields, signature: await sign(env.PAYOS_CHECKSUM_KEY, fields) }),
      signal: AbortSignal.timeout(10000),
    });
    const answer = await response.json().catch(() => null);
    const url = answer?.data?.checkoutUrl;
    if (!response.ok || answer?.code !== "00" || typeof url !== "string") {
      throw new Error("PayOS checkout failed");
    }
    return json({ url, orderCode });
  } catch {
    // A timeout can still leave a payable provider order. Keep its identity so
    // a later signed webhook can settle it exactly once.
    await env.DB.prepare("UPDATE payments SET status='failed' WHERE provider_ref=? AND status='pending'").bind(String(orderCode)).run();
    return json({ error: say(request, "checkout_failed") }, 502);
  }
}

/**
 * POST /billing/webhook: PayOS reports a payment. The signature must match;
 * an order is credited once, however many times PayOS repeats the call.
 * Anything signed but unknown (like PayOS's test call when the webhook URL is
 * saved) is acknowledged with 200 and ignored.
 */
export async function webhook(request, env) {
  if (!env.PAYOS_CHECKSUM_KEY) return json({ error: "not configured" }, 503);
  const body = await readJson(request, 16384);
  const data = body?.data;
  if (!data || typeof data !== "object" || typeof body.signature !== "string") return json({ error: "bad request" }, 400);
  if (!sameText(await sign(env.PAYOS_CHECKSUM_KEY, data), body.signature.toLowerCase())) {
    return json({ error: "bad signature" }, 401);
  }
  if (body.code !== "00" || body.success === false || data.code !== "00") return json({ ok: true });

  const ref = String(data.orderCode ?? "");
  const payment = await env.DB.prepare("SELECT * FROM payments WHERE provider = 'payos' AND provider_ref = ?").bind(ref).first();
  if (!payment || payment.status === "paid") return json({ ok: true });
  const paidAmount = Number(data.amount);
  if (typeof data.amount === "boolean" || !Number.isSafeInteger(paidAmount) || paidAmount <= 0 || paidAmount < payment.amount) {
    console.log(`payos ${ref}: invalid or insufficient amount, expected ${payment.amount}`);
    return json({ ok: true });
  }

  let terms;
  try { terms = await env.DB.prepare("SELECT * FROM order_terms WHERE payment_id=?").bind(payment.id).first(); }
  catch(e) { if(!missingTable(e)) throw e; }
  const months = terms?.months ?? DEFAULT_PLANS[payment.plan]?.months ?? 1;
  const now = Date.now();
  // D1 batches are transactional: credit the current expiry and flip pending
  // together. A duplicate callback sees paid and cannot credit twice.
  const credit = env.DB.prepare(`
    UPDATE users SET plan = 'pro', pro_until = (
      WITH base AS (SELECT MAX(pro_until, ?1) AS ms),
      target AS (SELECT ms, date(ms / 1000, 'unixepoch', 'start of month', '+' || ?2 || ' months') AS month FROM base)
      SELECT CAST(strftime('%s', month) AS INTEGER) * 1000
        + (MIN(CAST(strftime('%d', ms / 1000, 'unixepoch') AS INTEGER),
               CAST(strftime('%d', month, '+1 month', '-1 day') AS INTEGER)) - 1) * 86400000
        + ms % 86400000 FROM target
    ) WHERE id = ?3 AND EXISTS (SELECT 1 FROM payments WHERE id = ?4 AND status IN ('pending', 'failed'))
  `).bind(now, months, payment.user_id, payment.id);
  const paid = env.DB.prepare("UPDATE payments SET status = 'paid', paid_at = ? WHERE id = ? AND status IN ('pending', 'failed')")
    .bind(now, payment.id);
  if (payment.plan === "topup") {
    try {
      const topup = env.DB.prepare(`INSERT OR IGNORE INTO topup_credits(payment_id, month)
        SELECT p.id, CASE WHEN u.pro_until > ? THEN strftime('%Y-%m', ? / 1000, 'unixepoch') ELSE NULL END
        FROM payments p JOIN users u ON u.id=p.user_id WHERE p.id=? AND p.status IN ('pending','failed')`)
        .bind(now, now, payment.id);
      await env.DB.batch([topup, paid]);
    } catch (error) {
      if (!missingTable(error)) throw error;
      // No credit table yet: settle without a batch. NULL preserves an inactive
      // purchase for quota() to recover after migration, even without a retry.
      await env.DB.prepare(`UPDATE payments SET status='paid', paid_at=CASE
        WHEN EXISTS (SELECT 1 FROM users WHERE id=payments.user_id AND pro_until>?) THEN ? ELSE NULL END
        WHERE id=? AND status IN ('pending','failed')`).bind(now, now, payment.id).run();
    }
  } else {
    await env.DB.batch([credit, paid]);
  }
  return json({ ok: true });
}
