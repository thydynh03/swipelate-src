// Swipelate Pro payments through SePay (VietQR bank transfer) and legacy PayOS.
// SePay webhook: Authorization: Apikey <SEPAY_WEBHOOK_SECRET>, JSON body with
// transferType="in", transferAmount, accountNumber, content/code -> { success: true }.
// SePay vars: SEPAY_BANK, SEPAY_ACCOUNT, SEPAY_HOLDER, SEPAY_TEMPLATE, SEPAY_QR_BASE.
// SePay secret: SEPAY_WEBHOOK_SECRET (or SEPAY_API_KEY).
// PayOS secrets: PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY.

import { clientNetwork, json, limited, readJson, sameText, hmacSha256, sha256, minuteCounter } from "./util.js";
import { sessionUser } from "./account.js";
import { isPro, TOPUP_CALLS } from "./quota.js";
import { DEFAULT_PLANS, readPlans, missingTable } from "./plans.js";
import { say } from "./messages.js";

// Top-ups paid while Pro is inactive wait for the next active Pro period.
export const PLANS = DEFAULT_PLANS;
const checkoutLimit = minuteCounter(5);
const checkoutPerNetwork = minuteCounter(5);
const orderStatusLimit = minuteCounter(30);
const API = "https://api-merchant.payos.vn/v2/payment-requests";
const DEFAULT_SEPAY_QR_BASE = "https://vietqr.app/img";
const SEPAY_PREFIX = "SWP";
// 32 unambiguous uppercase alphanumeric characters (no 0/O/1/I): 5 bits/char, zero modulo bias.
const SEPAY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const SEPAY_REF_RE = /^SWP[2-9A-HJ-NP-Z]{8}$/;
const SEPAY_BOUNDARY_RE = /(?:^|[^A-Z0-9])(SWP[2-9A-HJ-NP-Z]{8})(?=$|[^A-Z0-9])/g;
const SEPAY_ANY_RE = /SWP[2-9A-HJ-NP-Z]{8}/g;

export function sepayConfig(env) {
  const bank = String(env?.SEPAY_BANK ?? "").trim();
  const account = String(env?.SEPAY_ACCOUNT ?? "").trim();
  const holder = String(env?.SEPAY_HOLDER ?? "").trim();
  const template = String(env?.SEPAY_TEMPLATE ?? "compact").trim() || "compact";
  const qrBase = String(env?.SEPAY_QR_BASE ?? DEFAULT_SEPAY_QR_BASE).trim() || DEFAULT_SEPAY_QR_BASE;
  const secret = String(env?.SEPAY_WEBHOOK_SECRET || env?.SEPAY_API_KEY || "").trim();
  return { bank, account, holder, template, qrBase, secret, ready: !!(bank && account && secret) };
}

export function generateSepayRef() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let code = SEPAY_PREFIX;
  for (let i = 0; i < 8; i++) code += SEPAY_ALPHABET[bytes[i] & 31];
  return code;
}

export function extractSepayRefs(...texts) {
  const found = [];
  const add = (code) => {
    if (!found.includes(code)) found.push(code);
  };
  for (const raw of texts) {
    if (typeof raw !== "string" || !raw) continue;
    const upper = raw.toUpperCase();
    for (const m of upper.matchAll(SEPAY_BOUNDARY_RE)) add(m[1]);
  }
  if (!found.length) {
    for (const raw of texts) {
      if (typeof raw !== "string" || !raw) continue;
      const upper = raw.toUpperCase();
      for (const m of upper.matchAll(SEPAY_ANY_RE)) add(m[0]);
    }
  }
  return found;
}

export function sepayQrUrl(cfg, { amount, des }) {
  const base = (cfg.qrBase || DEFAULT_SEPAY_QR_BASE).replace(/\?.*$/, "");
  const params = [
    ["bank", cfg.bank],
    ["acc", cfg.account],
    ["template", cfg.template || "compact"],
    ["showinfo", "true"],
  ];
  if (cfg.holder) params.push(["holder", cfg.holder]);
  if (Number.isSafeInteger(amount) && amount > 0) params.push(["amount", String(amount)]);
  if (des) params.push(["des", des]);
  return `${base}?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}

function parsePositiveIntAmount(raw) {
  if (typeof raw === "boolean" || raw === null || raw === undefined) return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

const cleanAccount = (value) => String(value ?? "").replace(/[\s-]/g, "");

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

async function settlePayment(env, payment, now = Date.now()) {
  let terms;
  try {
    terms = await env.DB.prepare("SELECT * FROM order_terms WHERE payment_id=?").bind(payment.id).first();
  } catch (e) {
    if (!missingTable(e)) throw e;
  }
  const months = terms?.months ?? DEFAULT_PLANS[payment.plan]?.months ?? 1;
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
}

/** POST /billing/checkout {plan}: creates a SePay VietQR order (or PayOS link when SePay is not active). */
export async function checkout(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ error: say(request, "not_signed_in") }, 401);
  const body = await readJson(request, 1024);
  const plan = Object.hasOwn(PLANS, body?.plan) ? body.plan : null;
  if (!plan) return json({ error: say(request, "plan_invalid") }, 400);
  if (plan === "topup" && !isPro(user)) return json({ error: say(request, "topup_needs_pro") }, 400);

  const sepay = sepayConfig(env);
  const hasPayos = !!(env.PAYOS_CLIENT_ID && env.PAYOS_API_KEY && env.PAYOS_CHECKSUM_KEY);
  const forced = String(env.PAYMENT_PROVIDER || "").trim().toLowerCase();
  const provider =
    forced === "payos"
      ? hasPayos
        ? "payos"
        : null
      : forced === "sepay"
        ? sepay.ready
          ? "sepay"
          : null
        : sepay.ready
          ? "sepay"
          : hasPayos
            ? "payos"
            : null;
  if (!provider) return json({ error: say(request, "payments_off") }, 503);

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
  const site = (env.PUBLIC_SITE || "https://swipelate.com").replace(/\/$/, "");

  if (provider === "sepay") {
    let ref;
    let inserted = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      ref = generateSepayRef();
      const order = env.DB.prepare(
        "INSERT INTO payments (user_id, provider, provider_ref, plan, amount, currency, status, created_at) VALUES (?, 'sepay', ?, ?, ?, 'VND', 'pending', ?)",
      ).bind(user.id, ref, plan, terms.amount, now);
      try {
        if (catalog.editable) {
          await env.DB.batch([
            order,
            env.DB.prepare("INSERT INTO order_terms(payment_id,amount,months) SELECT id,?,? FROM payments WHERE provider_ref=?")
              .bind(terms.amount, terms.months, ref),
          ]);
        } else {
          await order.run();
        }
        inserted = true;
        break;
      } catch (error) {
        if (!String(error.message).includes("UNIQUE constraint failed: payments.provider_ref")) throw error;
      }
    }
    if (!inserted) return json({ error: say(request, "checkout_failed") }, 503);
    const qrUrl = sepayQrUrl(sepay, { amount: terms.amount, des: ref });
    return json({
      provider: "sepay",
      orderCode: ref,
      amount: terms.amount,
      description: ref,
      bank: sepay.bank,
      account: sepay.account,
      holder: sepay.holder,
      qrUrl,
    });
  }

  // Legacy PayOS path.
  let orderCode;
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
 * GET /billing/order?ref=SWP...: public checkout status & VietQR display data
 * for a SePay order. Contains no user PII (no email or user_id).
 */
export async function orderStatus(request, env) {
  const where = clientNetwork(request);
  if (orderStatusLimit(where)) return json({ error: say(request, "too_fast") }, 429);
  const rawRef = new URL(request.url).searchParams.get("ref") || "";
  const ref = rawRef.trim().toUpperCase();
  if (!SEPAY_REF_RE.test(ref)) return json({ error: say(request, "bad_request") }, 400);

  const payment = await env.DB.prepare(
    "SELECT id, provider_ref, plan, amount, currency, status, created_at, paid_at FROM payments WHERE provider = 'sepay' AND provider_ref = ?",
  )
    .bind(ref)
    .first();
  if (!payment) return json({ error: say(request, "order_not_found") }, 404);

  let terms;
  try {
    terms = await env.DB.prepare("SELECT months FROM order_terms WHERE payment_id=?").bind(payment.id).first();
  } catch (e) {
    if (!missingTable(e)) throw e;
  }
  const months = terms?.months ?? DEFAULT_PLANS[payment.plan]?.months ?? 1;
  const sepay = sepayConfig(env);
  return json({
    ref: payment.provider_ref,
    plan: payment.plan,
    months,
    amount: payment.amount,
    currency: payment.currency,
    status: payment.status,
    bank: sepay.bank,
    account: sepay.account,
    holder: sepay.holder,
    qr_url: sepay.bank && sepay.account ? sepayQrUrl(sepay, { amount: payment.amount, des: payment.provider_ref }) : "",
    created_at: payment.created_at,
    paid_at: payment.paid_at ?? null,
  });
}

/**
 * POST /billing/sepay-webhook: SePay reports a bank transaction.
 * Verified with `Authorization: Apikey <SEPAY_WEBHOOK_SECRET>`.
 * Only incoming transfers matching our account and a pending `SWP...` order
 * with sufficient transferAmount are credited (atomically, once).
 * Authenticated unrelated/personal transfers or test pings return 200 `{ success: true }`.
 */
export async function sepayWebhook(request, env) {
  const sepay = sepayConfig(env);
  if (!sepay.secret) return json({ success: false, error: "not configured" }, 503);

  const auth = request.headers.get("authorization") || "";
  const match = auth.match(/^Apikey\s+(.+)$/i);
  const provided = match ? match[1].trim() : "";
  if (!provided || !sameText(await sha256(provided), await sha256(sepay.secret))) {
    return json({ success: false, error: "unauthorized" }, 401);
  }

  const body = await readJson(request, 16384);
  if (!body) return json({ success: false, error: "bad request" }, 400);

  if (String(body.transferType || "").toLowerCase() !== "in") {
    return json({ success: true });
  }

  const expectedAcc = cleanAccount(sepay.account);
  if (expectedAcc) {
    const incomingAcc = cleanAccount(body.accountNumber);
    const incomingSub = cleanAccount(body.subAccount);
    if (incomingAcc !== expectedAcc && incomingSub !== expectedAcc) {
      console.log("sepay webhook: account mismatch");
      return json({ success: true });
    }
  }

  const paidAmount = parsePositiveIntAmount(body.transferAmount);
  if (paidAmount === null) {
    console.log("sepay webhook: invalid amount");
    return json({ success: true });
  }

  const candidates = extractSepayRefs(body.code, body.content, body.description);
  if (!candidates.length) return json({ success: true });

  let payment = null;
  for (const ref of candidates) {
    payment = await env.DB.prepare("SELECT * FROM payments WHERE provider = 'sepay' AND provider_ref = ?").bind(ref).first();
    if (payment) break;
  }
  if (!payment || payment.status === "paid") return json({ success: true });

  if (paidAmount < payment.amount) {
    console.log(`sepay ${payment.provider_ref}: insufficient amount, expected ${payment.amount}`);
    return json({ success: true });
  }

  await settlePayment(env, payment, Date.now());
  return json({ success: true });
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
  const paidAmount = parsePositiveIntAmount(data.amount);
  if (paidAmount === null || paidAmount < payment.amount) {
    console.log(`payos ${ref}: invalid or insufficient amount, expected ${payment.amount}`);
    return json({ ok: true });
  }

  await settlePayment(env, payment, Date.now());
  return json({ ok: true });
}
