import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { database } from "./database.mjs";
import worker from "../src/index.js";
import { savePlan } from "../src/plans.js";
import { sha256 } from "../src/util.js";

const ADMIN_TOKEN = "plans-checkout-admin-token-123456";
const USER_TOKEN = "plans-checkout-user-token-123456";

const PAYOS_ENV = {
  PAYOS_CLIENT_ID: "cid",
  PAYOS_API_KEY: "key",
  PAYOS_CHECKSUM_KEY: "sum",
  PUBLIC_SITE: "https://swipelate.com",
};

const req = (path, { method = "GET", body, headers = {} } = {}) =>
  new Request(`https://api.swipelate.test${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });

async function seedEnv(sqlite, DB) {
  const now = Date.now();
  const sql = readFileSync(new URL("../pro-extras.sql", import.meta.url), "utf8");
  sqlite.exec(sql);
  sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(ADMIN_TOKEN), now, now + 100000);
  sqlite.prepare("INSERT INTO users(id,email,plan,pro_until,trial_left,created_at) VALUES(1,'buyer@example.test','pro',?,30,?)").run(
    now + 30 * 86400000,
    now,
  );
  sqlite.prepare("INSERT INTO sessions VALUES(?,1,'test',?,?)").run(await sha256(USER_TOKEN), now, now);
  return { DB, ...PAYOS_ENV };
}

test("admin price/duration change updates /billing/plans, creates new-terms orders, and rejects stale checkout with 409 plan_changed", async (t) => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  t.mock.method(Date, "now", () => now);
  const { sqlite, DB } = database();
  const env = await seedEnv(sqlite, DB);

  // Admin updates month plan to 59,000 VND for 2 months, and topup to 25,000 VND.
  const editMonth = await savePlan(
    req("/admin/pro/plans", {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      body: { name: "month", amount: 59000, months: 2, reason: "Holiday adjustment", request_id: crypto.randomUUID() },
    }),
    env,
  );
  assert.equal(editMonth.status, 200);

  const editTopup = await savePlan(
    req("/admin/pro/plans", {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      body: { name: "topup", amount: 25000, months: 0, reason: "Topup adjustment", request_id: crypto.randomUUID() },
    }),
    env,
  );
  assert.equal(editTopup.status, 200);

  // Public /billing/plans returns the updated catalogue.
  const plansRes = await worker.fetch(req("/billing/plans"), env);
  assert.equal(plansRes.status, 200);
  const plansBody = await plansRes.json();
  assert.deepEqual(plansBody.plans.month, { amount: 59000, months: 2 });
  assert.deepEqual(plansBody.plans.topup, { amount: 25000, months: 0 });

  // Stale expected_amount (39000 instead of 59000) -> 409 plan_changed, no order created.
  const staleAmount = await worker.fetch(
    req("/billing/checkout", {
      method: "POST",
      headers: { authorization: `Bearer ${USER_TOKEN}`, "cf-connecting-ip": "198.51.100.20" },
      body: { plan: "month", expected_amount: 39000, expected_months: 2 },
    }),
    env,
  );
  assert.equal(staleAmount.status, 409);
  assert.deepEqual(await staleAmount.json(), {
    ok: false,
    error: "plan_changed",
    plan: { id: "month", amount: 59000, months: 2, credits: null },
  });
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM payments").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM order_terms").get().n, 0);

  // Stale expected_months (1 instead of 2) -> 409 plan_changed, no order created.
  const staleMonths = await worker.fetch(
    req("/billing/checkout", {
      method: "POST",
      headers: { authorization: `Bearer ${USER_TOKEN}`, "cf-connecting-ip": "198.51.100.20" },
      body: { plan: "month", expected_amount: 59000, expected_months: 1 },
    }),
    env,
  );
  assert.equal(staleMonths.status, 409);
  assert.deepEqual(await staleMonths.json(), {
    ok: false,
    error: "plan_changed",
    plan: { id: "month", amount: 59000, months: 2, credits: null },
  });
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM payments").get().n, 0);

  // Stale expected_topup_credits -> 409 plan_changed, no order created.
  const staleTopup = await worker.fetch(
    req("/billing/checkout", {
      method: "POST",
      headers: { authorization: `Bearer ${USER_TOKEN}`, "cf-connecting-ip": "198.51.100.20" },
      body: { plan: "topup", expected_amount: 25000, expected_months: 0, expected_topup_credits: 500 },
    }),
    env,
  );
  assert.equal(staleTopup.status, 409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM payments").get().n, 0);

  // Matching expected_amount and expected_months -> 200 PayOS order with new amount & months.
  const origFetch = globalThis.fetch;
  let payosBody = null;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("payos.vn")) {
      payosBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ code: "00", data: { checkoutUrl: "https://pay.payos.vn/web/ok" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return origFetch(url, init);
  };
  try {
    const freshCheckout = await worker.fetch(
      req("/billing/checkout", {
        method: "POST",
        headers: { authorization: `Bearer ${USER_TOKEN}`, "cf-connecting-ip": "198.51.100.20" },
        body: { plan: "month", expected_amount: 59000, expected_months: 2 },
      }),
      env,
    );
    assert.equal(freshCheckout.status, 200);
    const session = await freshCheckout.json();
    assert.equal(session.url, "https://pay.payos.vn/web/ok");
    assert.equal(payosBody.amount, 59000);
    const row = sqlite.prepare("SELECT p.amount, ot.months FROM payments p JOIN order_terms ot ON ot.payment_id=p.id").get();
    assert.deepEqual({ ...row }, { amount: 59000, months: 2 });
  } finally {
    globalThis.fetch = origFetch;
  }

  // Stale request with wrong expected_amount is still rejected before calling PayOS.
  const payosStale = await worker.fetch(
    req("/billing/checkout", {
      method: "POST",
      headers: { authorization: `Bearer ${USER_TOKEN}`, "cf-connecting-ip": "198.51.100.21" },
      body: { plan: "month", expected_amount: 39000, expected_months: 1 },
    }),
    env,
  );
  assert.equal(payosStale.status, 409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM payments").get().n, 1);
});
