// User refund requests: submitted from the desktop app (Settings -> Account) with
// reason + either an uploaded bank QR image or manual bank transfer details.
// Stored in D1 `refund_requests`, emailed to CONTACT_NOTIFY, and managed in stats.html.

import { clientNetwork, json, limited, minuteCounter, readJson } from "./util.js";
import { sessionUser } from "./account.js";
import { adminOnly } from "./admin.js";
import { missingTable } from "./plans.js";
import { say } from "./messages.js";
import { sendMail } from "./mail.js";

const refundLimit = minuteCounter(3);
const refundPerNetwork = minuteCounter(3);
const MAX_BODY_BYTES = 520 * 1024;
const MAX_QR_CHARS = 450_000;
const MAX_PENDING_PER_USER = 3;
const QR_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/;
const VALID_STATUSES = new Set(["pending", "approved", "completed", "rejected"]);

const cleanText = (value, max) =>
  String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim()
    .slice(0, max);

const cleanSingleLine = (value, max) => cleanText(value, max).replace(/\s+/g, " ");

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** GET /billing/my-payments: signed-in user's paid orders and submitted refund requests. */
export async function myPayments(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ error: say(request, "not_signed_in") }, 401);

  const paid = await env.DB.prepare(
    "SELECT id, provider, provider_ref, plan, amount, currency, created_at, paid_at FROM payments WHERE user_id = ? AND status = 'paid' ORDER BY id DESC LIMIT 20",
  )
    .bind(user.id)
    .all();

  let refunds = [];
  try {
    const rows = await env.DB.prepare(
      "SELECT id, payment_id, order_ref, reason, bank_name, bank_account, bank_holder, " +
        "CASE WHEN qr_image != '' THEN 1 ELSE 0 END AS has_qr, status, admin_note, created_at, updated_at " +
        "FROM refund_requests WHERE user_id = ? ORDER BY id DESC LIMIT 20",
    )
      .bind(user.id)
      .all();
    refunds = (rows.results || []).map((r) => ({ ...r, has_qr: Boolean(r.has_qr) }));
  } catch (error) {
    if (!missingTable(error)) throw error;
  }

  return json({ payments: paid.results || [], refunds });
}

/** POST /billing/refund-request: create a refund request and email admin (CONTACT_NOTIFY). */
export async function createRefundRequest(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ error: say(request, "not_signed_in") }, 401);

  const where = clientNetwork(request);
  if (
    refundLimit(String(user.id)) ||
    refundPerNetwork(where) ||
    (await limited(env.AUTH_LIMITER, `refund:user:${user.id}`)) ||
    (await limited(env.AUTH_LIMITER, `refund:ip:${where}`))
  ) {
    return json({ error: say(request, "too_fast") }, 429);
  }

  const body = await readJson(request, MAX_BODY_BYTES);
  if (!body) return json({ error: say(request, "bad_request") }, 400);

  const reason = cleanText(body.reason, 1200);
  const reasonLen = [...reason].length;
  if (reasonLen < 10) return json({ error: say(request, "refund_reason_short") }, 400);
  if (reasonLen > 1000) return json({ error: say(request, "refund_reason_long") }, 400);

  const bankName = cleanSingleLine(body.bank_name, 80);
  const bankAccount = cleanSingleLine(body.bank_account, 40);
  const bankHolder = cleanSingleLine(body.bank_holder, 100);
  let orderRef = cleanSingleLine(body.order_ref, 40).replace(/[^A-Za-z0-9_-]/g, "");

  const qrRaw = typeof body.qr_image === "string" ? body.qr_image.trim() : "";
  let qrImage = "";
  let qrMatch = null;
  if (qrRaw) {
    if (qrRaw.length > MAX_QR_CHARS || !(qrMatch = QR_DATA_URL_RE.exec(qrRaw))) {
      return json({ error: say(request, "refund_qr_invalid") }, 400);
    }
    qrImage = qrRaw;
  }

  const hasManualBank = Boolean(bankName && bankAccount && bankHolder);
  if (!qrImage && !hasManualBank) {
    return json({ error: say(request, "refund_payout_required") }, 400);
  }

  let payment = null;
  let paymentId = null;
  if (body.payment_id !== undefined && body.payment_id !== null && body.payment_id !== "") {
    const parsedId = Number(body.payment_id);
    if (!Number.isSafeInteger(parsedId) || parsedId < 1) {
      return json({ error: say(request, "bad_request") }, 400);
    }
    payment = await env.DB.prepare(
      "SELECT id, provider, provider_ref, plan, amount, currency, paid_at FROM payments WHERE id = ? AND user_id = ? AND status = 'paid'",
    )
      .bind(parsedId, user.id)
      .first();
    if (!payment) return json({ error: say(request, "order_not_found") }, 404);
    paymentId = payment.id;
    if (!orderRef) orderRef = String(payment.provider_ref || "");
  }

  const now = Date.now();
  let insertedId;
  try {
    const pendingCounts = await env.DB.prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN ?1 IS NOT NULL AND payment_id = ?1 THEN 1 ELSE 0 END) AS same_order " +
        "FROM refund_requests WHERE user_id = ?2 AND status = 'pending'",
    )
      .bind(paymentId, user.id)
      .first();
    if (paymentId !== null && (pendingCounts?.same_order ?? 0) > 0) {
      return json({ error: say(request, "refund_duplicate") }, 409);
    }
    if ((pendingCounts?.total ?? 0) >= MAX_PENDING_PER_USER) {
      return json({ error: say(request, "refund_pending_limit") }, 429);
    }

    const res = await env.DB.prepare(
      "INSERT INTO refund_requests (user_id, payment_id, order_ref, reason, bank_name, bank_account, bank_holder, qr_image, status, admin_note, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, ?)",
    )
      .bind(user.id, paymentId, orderRef, reason, bankName, bankAccount, bankHolder, qrImage, now, now)
      .run();
    insertedId = res?.meta?.last_row_id ?? res?.meta?.lastInsertRowid ?? null;
  } catch (error) {
    if (missingTable(error)) return json({ error: say(request, "refund_unavailable") }, 503);
    throw error;
  }

  // Notify admin email if configured; email failures do not abort the saved request.
  if (env.CONTACT_NOTIFY) {
    try {
      const site = (env.PUBLIC_SITE || "https://swipelate.com").replace(/\/+$/, "");
      const adminUrl = `${site}/stats.html#/payments`;
      const amountText = payment ? `${Number(payment.amount).toLocaleString("vi-VN")} ${payment.currency}` : "(không chọn đơn)";
      const planText = payment ? `${payment.plan} (${payment.provider})` : "—";
      const bankSummary = hasManualBank
        ? `${bankName} · ${bankAccount} · ${bankHolder}`
        : [bankName, bankAccount, bankHolder].filter(Boolean).join(" · ") || "(người dùng gửi ảnh QR)";
      const attachments = qrMatch
        ? [
            {
              filename: `refund-qr-${insertedId || "new"}.${qrMatch[1] === "jpeg" ? "jpg" : qrMatch[1]}`,
              content: qrMatch[2],
            },
          ]
        : undefined;

      await sendMail(env, {
        to: env.CONTACT_NOTIFY,
        subject: `[Swipelate] Yêu cầu hoàn tiền${insertedId ? ` #${insertedId}` : ""} từ ${user.email}`,
        replyTo: user.email,
        text: [
          `Yêu cầu hoàn tiền mới trên Swipelate`,
          `Tài khoản: ${user.email} (ID ${user.id})`,
          `Mã đơn: ${orderRef || "(không ghi)"}`,
          `Gói: ${planText}`,
          `Số tiền đơn: ${amountText}`,
          `Thông tin nhận hoàn tiền: ${bankSummary}`,
          `Ảnh QR đính kèm: ${qrImage ? "Có (xem tệp đính kèm hoặc trang quản trị)" : "Không"}`,
          "",
          `Lý do:`,
          reason,
          "",
          `Xem và xử lý trên trang quản trị: ${adminUrl}`,
        ].join("\n"),
        html:
          `<h2>Yêu cầu hoàn tiền mới${insertedId ? ` #${insertedId}` : ""}</h2>` +
          `<p><strong>Tài khoản:</strong> ${escapeHtml(user.email)} (ID ${user.id})</p>` +
          `<p><strong>Mã đơn:</strong> ${escapeHtml(orderRef || "(không ghi)")} · <strong>Gói:</strong> ${escapeHtml(planText)} · <strong>Số tiền:</strong> ${escapeHtml(amountText)}</p>` +
          `<p><strong>Thông tin nhận tiền:</strong> ${escapeHtml(bankSummary)}</p>` +
          `<p><strong>Ảnh QR:</strong> ${qrImage ? "Có đính kèm trong email và lưu trên trang quản trị" : "Không đính kèm"}</p>` +
          `<p><strong>Lý do:</strong></p><pre style="white-space:pre-wrap;font-family:inherit;background:#f6f6f6;padding:10px;border-radius:6px">${escapeHtml(reason)}</pre>` +
          `<p><a href="${escapeHtml(adminUrl)}">Mở trang quản trị để xem ảnh QR và xử lý</a></p>`,
        attachments,
      });
    } catch {
      console.log("refund notify mail failed");
    }
  }

  return json({
    ok: true,
    request: {
      id: insertedId,
      payment_id: paymentId,
      order_ref: orderRef,
      reason,
      bank_name: bankName,
      bank_account: bankAccount,
      bank_holder: bankHolder,
      has_qr: Boolean(qrImage),
      status: "pending",
      admin_note: "",
      created_at: now,
      updated_at: now,
    },
  });
}

/** GET /admin/pro/refund-requests: admin list of refund requests with QR images and payment info. */
export const adminListRefunds = adminOnly(async (request, env) => {
  const params = new URL(request.url).searchParams;
  const status = (params.get("status") || "").trim();
  if (status && !VALID_STATUSES.has(status)) return json({ error: "Invalid status" }, 400);
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(params.get("limit"))) || 25));
  const page = Math.min(100000, Math.max(1, Math.trunc(Number(params.get("page"))) || 1));

  try {
    const [rows, total, pending] = await env.DB.batch([
      env.DB.prepare(
        "SELECT r.id, r.user_id, u.email, r.payment_id, r.order_ref, r.reason, r.bank_name, r.bank_account, r.bank_holder, " +
          "r.qr_image, r.status, r.admin_note, r.created_at, r.updated_at, " +
          "p.plan AS payment_plan, p.amount AS payment_amount, p.currency AS payment_currency, p.provider AS payment_provider, p.paid_at AS payment_paid_at " +
          "FROM refund_requests r JOIN users u ON u.id = r.user_id LEFT JOIN payments p ON p.id = r.payment_id " +
          "WHERE (? = '' OR r.status = ?) ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.id DESC LIMIT ? OFFSET ?",
      ).bind(status, status, limit, (page - 1) * limit),
      env.DB.prepare("SELECT COUNT(*) AS total FROM refund_requests WHERE (? = '' OR status = ?)").bind(status, status),
      env.DB.prepare("SELECT COUNT(*) AS pending FROM refund_requests WHERE status = 'pending'"),
    ]);
    return json({
      requests: rows.results || [],
      total: total.results[0]?.total ?? 0,
      pending: pending.results[0]?.pending ?? 0,
      page,
      limit,
    });
  } catch (error) {
    if (!missingTable(error)) throw error;
    return json({ requests: [], total: 0, pending: 0, page, limit, migration_needed: true });
  }
});

/** POST /admin/pro/refund-requests {id, status, admin_note}: update refund request status. */
export const adminUpdateRefund = adminOnly(async (request, env) => {
  const body = await readJson(request, 2048);
  const id = Number(body?.id);
  const status = String(body?.status ?? "").trim();
  const adminNote = cleanText(body?.admin_note ?? "", 500);
  if (!Number.isSafeInteger(id) || id < 1 || !VALID_STATUSES.has(status)) {
    return json({ error: "Invalid refund request ID or status" }, 400);
  }
  const now = Date.now();
  try {
    const res = await env.DB.prepare("UPDATE refund_requests SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?")
      .bind(status, adminNote, now, id)
      .run();
    if (!res?.meta?.changes) return json({ error: "Refund request not found" }, 404);
    const updated = await env.DB.prepare("SELECT id, user_id, payment_id, order_ref, status, admin_note, created_at, updated_at FROM refund_requests WHERE id = ?")
      .bind(id)
      .first();
    return json({ ok: true, request: updated });
  } catch (error) {
    if (missingTable(error)) return json({ error: "Apply refund-requests.sql first" }, 503);
    throw error;
  }
});

