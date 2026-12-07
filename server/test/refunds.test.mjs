import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { database } from "./database.mjs";
import worker from "../src/index.js";
import { sha256 } from "../src/util.js";

const SAMPLE_PNG_QR =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const req = (path, { method = "GET", body, headers = {} } = {}) =>
  new Request(`https://api.swipelate.test${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

async function seedActors(sqlite) {
  const now = Date.now();
  const userToken = "refund-user-session-token-123456";
  const otherToken = "refund-other-session-token-123456";
  const adminToken = "refund-admin-session-token-123456";
  sqlite
    .prepare("INSERT INTO users(id,email,plan,pro_until,trial_left,created_at) VALUES(1,'alice@example.test','pro',?,0,?),(2,'bob@example.test','free',0,30,?)")
    .run(now + 10 * 86400000, now, now);
  sqlite
    .prepare("INSERT INTO sessions VALUES(?,1,'win',?,?),(?,2,'win',?,?)")
    .run(await sha256(userToken), now, now, await sha256(otherToken), now, now);
  sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(adminToken), now, now + 3600000);
  sqlite
    .prepare("INSERT INTO payments(id,user_id,provider,provider_ref,plan,amount,currency,status,created_at,paid_at) VALUES(10,1,'sepay','SWP23456789','month',39000,'VND','paid',?,?)")
    .run(now - 5000, now - 4000);
  return { userToken, otherToken, adminToken };
}

test("refund request accepts QR image or manual bank info, emails admin with QR attachment, and lists/updates in admin API", async (t) => {
  const { sqlite, DB } = database();
  const migration = readFileSync(new URL("../refund-requests.sql", import.meta.url), "utf8");
  sqlite.exec(migration);
  sqlite.exec(migration);
  const { userToken, otherToken, adminToken } = await seedActors(sqlite);

  const sentMails = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).includes("api.resend.com")) {
      sentMails.push(JSON.parse(init.body));
      return Response.json({ id: "mail-refund-1" });
    }
    return new Response("unexpected", { status: 500 });
  });

  const env = { DB, CONTACT_NOTIFY: "admin@swipelate.com", RESEND_KEY: "re_test_key", PUBLIC_SITE: "https://swipelate.com" };

  // Unauthenticated access rejected.
  assert.equal((await worker.fetch(req("/billing/my-payments"), env)).status, 401);
  assert.equal((await worker.fetch(req("/billing/refund-request", { method: "POST", body: {} }), env)).status, 401);
  assert.equal((await worker.fetch(req("/admin/pro/refund-requests"), env)).status, 401);

  // Validation checks: short reason, missing payout info, bad QR image, foreign payment ID.
  const postRefund = (body, tok = userToken, ip = "198.51.100.41") =>
    worker.fetch(
      req("/billing/refund-request", {
        method: "POST",
        headers: { authorization: `Bearer ${tok}`, "cf-connecting-ip": ip },
        body,
      }),
      env,
    );

  assert.equal((await postRefund({ reason: "too short", qr_image: SAMPLE_PNG_QR }, userToken, "198.51.100.41")).status, 400);
  assert.equal((await postRefund({ reason: "Mua nhầm gói Pro muốn hoàn tiền lại" }, userToken, "198.51.100.42")).status, 400);
  assert.equal(
    (await postRefund({ reason: "Mua nhầm gói Pro muốn hoàn tiền lại", qr_image: "javascript:alert(1)" }, userToken, "198.51.100.43")).status,
    400,
  );
  // Bob cannot claim Alice's payment_id 10.
  assert.equal(
    (await postRefund({ payment_id: 10, reason: "Trying to refund another user payment", qr_image: SAMPLE_PNG_QR }, otherToken, "198.51.100.44")).status,
    404,
  );

  // Valid request with QR image for payment #10 (use a fresh IP/user or clear limiter? Alice already hit 3/min on 400s above? Let's test Bob with his own paid order or use another user!)
  sqlite.exec("INSERT INTO users(id,email,plan,pro_until,trial_left,created_at) VALUES(3,'carol@example.test','pro',9999999999999,0,1)");
  const carolToken = "refund-carol-session-token-123456";
  sqlite.prepare("INSERT INTO sessions VALUES(?,3,'win',1,?)").run(await sha256(carolToken), Date.now());
  sqlite.exec("INSERT INTO payments(id,user_id,provider,provider_ref,plan,amount,currency,status,created_at,paid_at) VALUES(11,3,'sepay','SWP77777777','year',390000,'VND','paid',1,2)");

  const okQr = await postRefund(
    {
      payment_id: 11,
      reason: "Tôi mua nhầm gói 1 năm thay vì 1 tháng, nhờ hoàn tiền giúp.",
      qr_image: SAMPLE_PNG_QR,
    },
    carolToken,
    "198.51.100.50",
  );
  assert.equal(okQr.status, 200);
  assert.equal(okQr.headers.get("cache-control"), "no-store");
  const created = (await okQr.json()).request;
  assert.equal(created.order_ref, "SWP77777777");
  assert.equal(created.has_qr, true);
  assert.equal(created.status, "pending");

  // Admin email was sent with QR attachment!
  assert.equal(sentMails.length, 1);
  assert.deepEqual(sentMails[0].to, ["admin@swipelate.com"]);
  assert.equal(sentMails[0].reply_to, "carol@example.test");
  assert.match(sentMails[0].subject, /Yêu cầu hoàn tiền/);
  assert.match(sentMails[0].text, /SWP77777777/);
  assert.equal(sentMails[0].attachments.length, 1);
  assert.match(sentMails[0].attachments[0].filename, /^refund-qr-\d+\.png$/);

  // Duplicate pending request for same payment_id is rejected with 409.
  const dup = await postRefund(
    {
      payment_id: 11,
      reason: "Gửi lại lần hai cho cùng đơn thanh toán này.",
      bank_name: "MBBank",
      bank_account: "0123456789",
      bank_holder: "CAROL TEST",
    },
    carolToken,
    "198.51.100.51",
  );
  assert.equal(dup.status, 409);

  // Manual bank info without QR image also succeeds (for another request without payment_id).
  const okManual = await postRefund(
    {
      order_ref: "SWP88888888",
      reason: "Chuyển nhầm hai lần liên tiếp, nhờ hoàn lại một đơn.",
      bank_name: "Vietcombank",
      bank_account: "1029384756",
      bank_holder: "CAROL TEST",
    },
    carolToken,
    "198.51.100.52",
  );
  assert.equal(okManual.status, 200);
  assert.equal((await okManual.json()).request.has_qr, false);

  // User sees paid orders & refund requests via /billing/my-payments.
  const mineRes = await worker.fetch(
    req("/billing/my-payments", { headers: { authorization: `Bearer ${carolToken}` } }),
    env,
  );
  assert.equal(mineRes.status, 200);
  const mine = await mineRes.json();
  assert.equal(mine.payments.length, 1);
  assert.equal(mine.refunds.length, 2);

  // Overview includes refund_pending = 2.
  const ovRes = await worker.fetch(req("/admin/overview", { headers: { authorization: `Bearer ${adminToken}` } }), env);
  assert.equal(ovRes.status, 200);
  assert.equal((await ovRes.json()).refund_pending, 2);

  // Admin list returns full QR image & bank details.
  const listRes = await worker.fetch(
    req("/admin/pro/refund-requests?status=pending", { headers: { authorization: `Bearer ${adminToken}` } }),
    env,
  );
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.total, 2);
  assert.equal(listData.pending, 2);
  const qrRow = listData.requests.find((r) => r.order_ref === "SWP77777777");
  assert.equal(qrRow.qr_image, SAMPLE_PNG_QR);
  assert.equal(qrRow.email, "carol@example.test");
  assert.equal(qrRow.payment_amount, 390000);

  // Admin marks request completed with note.
  const updRes = await worker.fetch(
    req("/admin/pro/refund-requests", {
      method: "POST",
      headers: { authorization: `Bearer ${adminToken}` },
      body: { id: qrRow.id, status: "completed", admin_note: "Đã chuyển hoàn qua MBBank" },
    }),
    env,
  );
  assert.equal(updRes.status, 200);
  assert.equal((await updRes.json()).request.status, "completed");

  const afterOv = await (await worker.fetch(req("/admin/overview", { headers: { authorization: `Bearer ${adminToken}` } }), env)).json();
  assert.equal(afterOv.refund_pending, 1);
});

test("missing refund_requests table is tolerated gracefully by my-payments, overview, and admin list", async () => {
  const { sqlite, DB } = database();
  sqlite.exec("DROP TABLE refund_requests");
  const { adminToken } = await seedActors(sqlite);
  const freshToken = "refund-missing-table-token-123456";
  const now = Date.now();
  sqlite.prepare("INSERT INTO users(id,email,plan,pro_until,trial_left,created_at) VALUES(99,'nomig@example.test','free',0,0,?)").run(now);
  sqlite.prepare("INSERT INTO sessions VALUES(?,99,'win',?,?)").run(await sha256(freshToken), now, now);

  const mine = await worker.fetch(req("/billing/my-payments", { headers: { authorization: `Bearer ${freshToken}` } }), { DB });
  assert.equal(mine.status, 200);
  assert.deepEqual((await mine.json()).refunds, []);

  const submit = await worker.fetch(
    req("/billing/refund-request", {
      method: "POST",
      headers: { authorization: `Bearer ${freshToken}`, "cf-connecting-ip": "198.51.100.70" },
      body: { reason: "Muốn hoàn tiền do không có nhu cầu dùng nữa", qr_image: SAMPLE_PNG_QR },
    }),
    { DB },
  );
  assert.equal(submit.status, 503);

  const adminList = await worker.fetch(req("/admin/pro/refund-requests", { headers: { authorization: `Bearer ${adminToken}` } }), { DB });
  assert.equal(adminList.status, 200);
  assert.equal((await adminList.json()).migration_needed, true);
});
