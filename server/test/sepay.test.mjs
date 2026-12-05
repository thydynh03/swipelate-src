import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { database } from "./database.mjs";
import worker from "../src/index.js";
import { extractSepayRefs, extend, generateSepayRef, sepayConfig, sepayQrUrl } from "../src/billing.js";
import { quota } from "../src/quota.js";
import { sha256 } from "../src/util.js";

const SEPAY_ENV = {
  SEPAY_BANK: "MBBank",
  SEPAY_ACCOUNT: "0359731884",
  SEPAY_HOLDER: "NGUYEN DINH THI",
  SEPAY_TEMPLATE: "compact",
  SEPAY_WEBHOOK_SECRET: "test-sepay-webhook-secret-123456",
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

async function seedUser(sqlite, { id = 1, email = "buyer@example.test", proUntil = 0, token = "sepay-user-session-token-123456" } = {}) {
  const now = Date.now();
  sqlite
    .prepare("INSERT INTO users(id,email,plan,pro_until,trial_left,created_at) VALUES(?,?,?,?,30,?)")
    .run(id, email, proUntil > now ? "pro" : "free", proUntil, now);
  sqlite.prepare("INSERT INTO sessions VALUES(?,?,'test',?,?)").run(await sha256(token), id, now, now);
  return token;
}

test("sepayQrUrl matches vietqr.app format and extractSepayRefs handles real bank memo styles", () => {
  const cfg = sepayConfig(SEPAY_ENV);
  assert.equal(cfg.ready, true);
  assert.equal(
    sepayQrUrl(cfg, { amount: 39000, des: "SWP23456789" }),
    "https://vietqr.app/img?bank=MBBank&acc=0359731884&template=compact&showinfo=true&holder=NGUYEN%20DINH%20THI&amount=39000&des=SWP23456789",
  );

  const generated = generateSepayRef();
  assert.match(generated, /^SWP[2-9A-HJ-NP-Z]{8}$/);

  assert.deepEqual(extractSepayRefs("SWP23456789", "other"), ["SWP23456789"]);
  assert.deepEqual(extractSepayRefs(null, "MBVCB.123456.swp7k4m9x2r.CT tu 0123"), ["SWP7K4M9X2R"]);
  assert.deepEqual(extractSepayRefs("", "FT24012345SWP7K4M9X2RCHUYENTIEN"), ["SWP7K4M9X2R"]);
  assert.deepEqual(extractSepayRefs("", "chuyen tien an trua 50000"), []);
});

test("SePay checkout creates order, returns VietQR page + PII-free /billing/order, and settles once via webhook", async (t) => {
  const now = Date.UTC(2026, 11, 5, 10, 0, 0);
  t.mock.method(Date, "now", () => now);
  const { sqlite, DB } = database();
  const token = await seedUser(sqlite, { id: 10, email: "pro-buyer@example.test", token: "sepay-flow-token-1234567890" });
  const env = { DB, ...SEPAY_ENV };

  const checkoutRes = await worker.fetch(
    req("/billing/checkout", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": "198.51.100.10" },
      body: { plan: "month" },
    }),
    env,
  );
  assert.equal(checkoutRes.status, 200);
  assert.equal(checkoutRes.headers.get("cache-control"), "no-store");
  const checkoutBody = await checkoutRes.json();
  assert.equal(checkoutBody.provider, "sepay");
  assert.match(checkoutBody.orderCode, /^SWP[2-9A-HJ-NP-Z]{8}$/);
  assert.equal(checkoutBody.url, `https://swipelate.com/pricing.html?pay=${checkoutBody.orderCode}`);
  assert.equal(
    checkoutBody.qrUrl,
    `https://vietqr.app/img?bank=MBBank&acc=0359731884&template=compact&showinfo=true&holder=NGUYEN%20DINH%20THI&amount=39000&des=${checkoutBody.orderCode}`,
  );

  // Public order status returns QR & bank info with no-store and zero PII.
  const orderRes = await worker.fetch(
    req(`/billing/order?ref=${checkoutBody.orderCode}`, { headers: { "cf-connecting-ip": "198.51.100.11" } }),
    env,
  );
  assert.equal(orderRes.status, 200);
  assert.equal(orderRes.headers.get("cache-control"), "no-store");
  const order = await orderRes.json();
  assert.equal(order.status, "pending");
  assert.equal(order.amount, 39000);
  assert.equal(order.bank, "MBBank");
  assert.equal(order.account, "0359731884");
  assert.equal(order.holder, "NGUYEN DINH THI");
  assert.equal("email" in order, false);
  assert.equal("user_id" in order, false);
  assert.doesNotMatch(JSON.stringify(order), /pro-buyer@example\.test/);

  // Invalid or missing order refs return 400 / 404.
  assert.equal((await worker.fetch(req("/billing/order?ref=bad", { headers: { "cf-connecting-ip": "198.51.100.12" } }), env)).status, 400);
  assert.equal(
    (await worker.fetch(req("/billing/order?ref=SWP22222222", { headers: { "cf-connecting-ip": "198.51.100.12" } }), env)).status,
    404,
  );

  // SePay webhook settles the order and extends Pro by 1 calendar month.
  const hookPayload = {
    id: 92704,
    gateway: "MBBank",
    transactionDate: "2026-12-05 17:05:00",
    accountNumber: "0359731884",
    subAccount: "",
    code: null,
    content: `MBVCB.889911.${checkoutBody.orderCode}.CT tu 9999`,
    transferType: "in",
    description: `BankAPINotify ${checkoutBody.orderCode}`,
    transferAmount: 39000,
    accumulated: 1500000,
    referenceCode: "FT263390001",
  };
  const hookRes = await worker.fetch(
    req("/billing/sepay-webhook", {
      method: "POST",
      headers: { authorization: `Apikey ${SEPAY_ENV.SEPAY_WEBHOOK_SECRET}` },
      body: hookPayload,
    }),
    env,
  );
  assert.equal(hookRes.status, 200);
  assert.deepEqual(await hookRes.json(), { success: true });

  const expectedUntil = extend(0, 1, now);
  assert.equal(sqlite.prepare("SELECT pro_until FROM users WHERE id=10").get().pro_until, expectedUntil);
  assert.equal(sqlite.prepare("SELECT status FROM payments WHERE provider_ref=?").get(checkoutBody.orderCode).status, "paid");

  // Duplicate webhook retry returns 200 {success: true} and does NOT double-credit.
  const retryRes = await worker.fetch(
    req("/billing/sepay-webhook", {
      method: "POST",
      headers: { authorization: `apikey ${SEPAY_ENV.SEPAY_WEBHOOK_SECRET}` },
      body: hookPayload,
    }),
    env,
  );
  assert.equal(retryRes.status, 200);
  assert.deepEqual(await retryRes.json(), { success: true });
  assert.equal(sqlite.prepare("SELECT pro_until FROM users WHERE id=10").get().pro_until, expectedUntil);

  // Order status now reflects paid.
  const paidOrder = await (
    await worker.fetch(req(`/billing/order?ref=${checkoutBody.orderCode}`, { headers: { "cf-connecting-ip": "198.51.100.13" } }), env)
  ).json();
  assert.equal(paidOrder.status, "paid");
  assert.equal(paidOrder.paid_at, now);
});

test("SePay webhook enforces Apikey auth, account, transferType, amount, and ignores unrelated transfers", async () => {
  const { sqlite, DB } = database();
  sqlite.exec("INSERT INTO users(id,email,created_at) VALUES(1,'guard@example.test',1)");
  sqlite.exec(
    "INSERT INTO payments(user_id,provider,provider_ref,plan,amount,currency,status,created_at) VALUES(1,'sepay','SWP99999999','month',39000,'VND','pending',1)",
  );
  const env = { DB, ...SEPAY_ENV };
  const validPayload = {
    id: 1,
    gateway: "MBBank",
    accountNumber: "0359731884",
    content: "SWP99999999",
    transferType: "in",
    transferAmount: 39000,
  };

  // Unconfigured secret -> 503.
  const unconfigured = await worker.fetch(
    req("/billing/sepay-webhook", {
      method: "POST",
      headers: { authorization: "Apikey anything" },
      body: validPayload,
    }),
    { DB, SEPAY_BANK: "MBBank", SEPAY_ACCOUNT: "0359731884" },
  );
  assert.equal(unconfigured.status, 503);

  // Missing, Bearer, or wrong API key -> 401.
  for (const auth of [undefined, "", `Bearer ${SEPAY_ENV.SEPAY_WEBHOOK_SECRET}`, "Apikey wrong-secret"]) {
    const res = await worker.fetch(
      req("/billing/sepay-webhook", {
        method: "POST",
        headers: auth === undefined ? {} : { authorization: auth },
        body: validPayload,
      }),
      env,
    );
    assert.equal(res.status, 401);
  }

  // Malformed JSON -> 400.
  const badJson = await worker.fetch(
    req("/billing/sepay-webhook", {
      method: "POST",
      headers: { authorization: `Apikey ${SEPAY_ENV.SEPAY_WEBHOOK_SECRET}` },
      body: "{not-json",
    }),
    env,
  );
  assert.equal(badJson.status, 400);

  // Outgoing transfer, wrong bank account, bad/underpaid amounts, personal transfer -> 200 {success:true} without crediting.
  const ignoredCases = [
    { ...validPayload, transferType: "out" },
    { ...validPayload, accountNumber: "9999999999" },
    { ...validPayload, transferAmount: 38999 },
    { ...validPayload, transferAmount: 0 },
    { ...validPayload, transferAmount: -39000 },
    { ...validPayload, transferAmount: 39000.5 },
    { ...validPayload, transferAmount: true },
    { ...validPayload, transferAmount: "abc" },
    { ...validPayload, transferAmount: null },
    { ...validPayload, content: "Chuyen tien cafe khong co ma don" },
    { ...validPayload, content: "SWP22222222" },
  ];
  for (const payload of ignoredCases) {
    const res = await worker.fetch(
      req("/billing/sepay-webhook", {
        method: "POST",
        headers: { authorization: `Apikey ${SEPAY_ENV.SEPAY_WEBHOOK_SECRET}` },
        body: payload,
      }),
      env,
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { success: true });
    assert.equal(sqlite.prepare("SELECT status FROM payments WHERE provider_ref='SWP99999999'").get().status, "pending");
    assert.equal(sqlite.prepare("SELECT pro_until FROM users WHERE id=1").get().pro_until, 0);
  }

  // SEPAY_API_KEY alias and string integer amount ("40000" >= 39000) settle cleanly.
  const aliasEnv = { DB, SEPAY_BANK: "MBBank", SEPAY_ACCOUNT: "0359731884", SEPAY_API_KEY: "alias-secret" };
  const ok = await worker.fetch(
    req("/billing/sepay-webhook", {
      method: "POST",
      headers: { authorization: "Apikey alias-secret" },
      body: { ...validPayload, transferAmount: "40000" },
    }),
    aliasEnv,
  );
  assert.equal(ok.status, 200);
  assert.equal(sqlite.prepare("SELECT status FROM payments WHERE provider_ref='SWP99999999'").get().status, "paid");
  assert.ok(sqlite.prepare("SELECT pro_until FROM users WHERE id=1").get().pro_until > Date.now());
});

test("SePay top-up credits 1,000 calls and rolls back cleanly on D1 failure", async (t) => {
  const now = Date.UTC(2026, 11, 5, 12, 0, 0);
  t.mock.method(Date, "now", () => now);
  const { sqlite, DB } = database();
  const token = await seedUser(sqlite, {
    id: 20,
    email: "topup-sepay@example.test",
    proUntil: now + 15 * 86400000,
    token: "sepay-topup-token-123456789",
  });
  const env = { DB, ...SEPAY_ENV };

  const checkoutRes = await worker.fetch(
    req("/billing/checkout", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": "198.51.100.20" },
      body: { plan: "topup" },
    }),
    env,
  );
  assert.equal(checkoutRes.status, 200);
  const { orderCode } = await checkoutRes.json();

  // Simulated failure during payment status flip rolls back topup_credits too.
  sqlite.exec("CREATE TRIGGER abort_sepay_paid BEFORE UPDATE ON payments BEGIN SELECT RAISE(ABORT,'boom'); END");
  const failed = await worker.fetch(
    req("/billing/sepay-webhook", {
      method: "POST",
      headers: { authorization: `Apikey ${SEPAY_ENV.SEPAY_WEBHOOK_SECRET}` },
      body: { accountNumber: "0359731884", content: orderCode, transferType: "in", transferAmount: 15000 },
    }),
    env,
  );
  assert.equal(failed.status, 500);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM topup_credits").get().n, 0);
  sqlite.exec("DROP TRIGGER abort_sepay_paid");

  // Retry succeeds atomically and credits +1000 calls.
  const ok = await worker.fetch(
    req("/billing/sepay-webhook", {
      method: "POST",
      headers: { authorization: `Apikey ${SEPAY_ENV.SEPAY_WEBHOOK_SECRET}` },
      body: { accountNumber: "0359731884", content: orderCode, transferType: "in", transferAmount: 15000 },
    }),
    env,
  );
  assert.equal(ok.status, 200);
  const user = sqlite.prepare("SELECT * FROM users WHERE id=20").get();
  assert.equal((await quota({ DB }, user, now)).extra, 1000);

  // Admin payment stats include SePay VND revenue.
  const adminToken = "sepay-admin-session-token-123456";
  sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(adminToken), now, now + 60000);
  const adminRes = await worker.fetch(req("/admin/pro/payments", { headers: { authorization: `Bearer ${adminToken}` } }), env);
  assert.equal(adminRes.status, 200);
  const adminData = await adminRes.json();
  assert.equal(adminData.payments[0].provider, "sepay");
  assert.equal(adminData.revenue[0].revenue_vnd, 15000);
});

test("SePay checkout is disabled when secret is unset and wrangler.toml declares MBBank account", async () => {
  const { sqlite, DB } = database();
  const token = await seedUser(sqlite, { id: 30, email: "nosecret@example.test", token: "sepay-nosecret-token-123456" });
  const res = await worker.fetch(
    req("/billing/checkout", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": "198.51.100.30" },
      body: { plan: "month" },
    }),
    { DB, SEPAY_BANK: "MBBank", SEPAY_ACCOUNT: "0359731884", SEPAY_HOLDER: "NGUYEN DINH THI" },
  );
  assert.equal(res.status, 503);

  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /SEPAY_BANK\s*=\s*"MBBank"/);
  assert.match(toml, /SEPAY_ACCOUNT\s*=\s*"0359731884"/);
  assert.match(toml, /SEPAY_HOLDER\s*=\s*"NGUYEN DINH THI"/);
  assert.match(toml, /SEPAY_WEBHOOK_SECRET/);
});

