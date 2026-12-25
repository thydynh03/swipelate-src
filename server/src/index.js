// Máy chủ của Swipelate (Cloudflare Worker + D1):
// - thống kê ẩn danh: app và web gửi POST /ping, dashboard đọc GET /stats;
// - tài khoản và gói Pro cho Trau chuốt: /auth/*, /me, /polish, /billing/*;
// - form liên hệ trên web: POST /contact, đọc trong trang quản trị.
import { CORS, DEVICE_ID_RE, adminCorsOrigin, dailySender, json, minuteCounter, network, noStoreJson } from "./util.js";
import { logout, me, redeem, start, verify } from "./account.js";
import { accountPreferences } from "./account-preferences.js";
import { mobilePolish, polish } from "./polish.js";
import { mobileLanguages, mobileTranslate } from "./mobile.js";
import { checkout, orderStatus, sepayWebhook, webhook } from "./billing.js";
import { myPayments, createRefundRequest, adminListRefunds, adminUpdateRefund } from "./refunds.js";
import { extensionTranslate } from "./extension.js";
import * as admin from "./admin.js";
import * as deviceNames from "./device-names.js";
import * as deviceRelease from "./device-release.js";
import * as releaseRollout from "./release-rollout.js";
import { storeStats } from "./store-stats.js";
import { release as updateRelease } from "./update-release.js";
import * as proAdmin from "./pro-admin.js";
import { publicPlans, listPlans, savePlan, extrasAudit, signOutDevices } from "./plans.js";
import { health } from "./ai-health.js";
import { contact } from "./contact.js";
import * as features from "./features.js";
import { cleanupExpiredTables, cleanupMobileUsage, cleanupPolishLogs } from "./retention.js";
import { sendExpiryReminders } from "./expiry-reminder.js";
import * as vocab from "./vocab.js";

const KINDS = new Set(["app", "web"]);
const ID = DEVICE_ID_RE;
const clip = (value) => String(value ?? "").replace(/[^\w.+-]/g, "").slice(0, 24);

// Chống số liệu giả: mỗi địa chỉ mạng chỉ được thêm một số mã mới mỗi ngày.
// Một văn phòng hay quán cà phê dùng chung địa chỉ vẫn nằm trong mức này.
const DAILY_NEW_IDS = 30;
const MAX_BODY = 1024;
const PER_MINUTE = 10;

// Đếm tại chỗ số lần gọi mỗi phút của từng địa chỉ. Chỉ nằm trong bộ nhớ của worker đang chạy,
// nên là lớp chặn thêm bên cạnh PING_LIMITER (bộ đếm của Cloudflare không chặn chặt khi thử thật).
const tooFast = minuteCounter(PER_MINUTE);

const notFound = () => json({ error: "not found" }, 404);
const isSwitchOn = (value) => value === "on";

function decodePath(raw) {
  let current = raw;
  for (let i = 0; i < 4; i++) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      const next = current.replace(/%(?:2[0-9a-fA-F]|3[0-9a-fA-F]|[4-6][0-9a-fA-F]|7[0-9a-eA-E])/g, (m) =>
        String.fromCharCode(parseInt(m.slice(1), 16)),
      );
      if (next === current) break;
      current = next;
    }
  }
  return current;
}

function normalizePath(pathname) {
  const decoded = decodePath(pathname);
  let resolved = decoded;
  try {
    resolved = new URL(decoded.startsWith("/") ? decoded : "/" + decoded, "https://route.invalid").pathname;
  } catch {}
  const collapsed = resolved.replace(/\/+/g, "/").toLowerCase();
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, "") : collapsed;
}

const isMobilePath = (path) => path === "/v1/mobile" || path.startsWith("/v1/mobile/");
const isMobilePolishPath = (path) => path === "/v1/mobile/polish" || path.startsWith("/v1/mobile/polish/");
const isAdminPath = (path) => path === "/stats" || path === "/admin" || path.startsWith("/admin/");
const isPrivatePath = (path) =>
  isAdminPath(path) ||
  path === "/me" ||
  path.startsWith("/auth/") ||
  path === "/redeem" ||
  path === "/polish" ||
  path === "/v1/mobile/polish" ||
  path === "/v1/extension/translate" ||
  path.startsWith("/v1/vocab/") ||
  path === "/v1/account/preferences" ||
  path === "/billing/checkout" ||
  path === "/billing/order" ||
  path === "/billing/my-payments" ||
  path === "/billing/refund-request";

function applySecurityHeaders(response, request, env, normalizedPath) {
  if (!isPrivatePath(normalizedPath) && !isAdminPath(normalizedPath)) return response;
  const headers = new Headers(response.headers);
  if (isPrivatePath(normalizedPath)) headers.set("cache-control", "no-store");
  if (isAdminPath(normalizedPath)) {
    headers.set("access-control-allow-origin", adminCorsOrigin(request, env));
    headers.set("vary", "Origin");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const ROUTES = {
  "GET /update/channel": deviceRelease.channel,
  "GET /update/release": updateRelease,
  "GET /admin/releases": releaseRollout.list,
  "GET /admin/store-stats": storeStats,
  "POST /admin/release-rollout": releaseRollout.save,
  "GET /admin/devices": deviceNames.devices,
  "POST /admin/device-name": deviceNames.save,
  "GET /admin/device-release": deviceRelease.list,
  "POST /admin/device-release": deviceRelease.save,
  "POST /admin/pro/sign-out-devices": signOutDevices,
  "GET /billing/plans": publicPlans,
  "GET /admin/pro/plans": listPlans,
  "POST /admin/pro/plans": savePlan,
  "GET /admin/pro/extras-audit": extrasAudit,
  "GET /admin/pro/ai-health": health,
  "GET /admin/pro/users": proAdmin.users,
  "POST /admin/pro/change": proAdmin.change,
  "GET /admin/pro/audit": proAdmin.audit,
  "GET /admin/pro/support-notes": proAdmin.supportNotes,
  "POST /admin/pro/redact-note": proAdmin.redactNote,
  "GET /admin/pro/payments": proAdmin.payments,
  "GET /admin/pro/refund-requests": adminListRefunds,
  "POST /admin/pro/refund-requests": adminUpdateRefund,
  "POST /auth/start": start,
  "POST /auth/verify": verify,
  "POST /auth/logout": logout,
  "GET /me": me,
  "GET /v1/account/preferences": accountPreferences,
  "POST /v1/account/preferences": accountPreferences,
  "POST /redeem": redeem,
  "GET /features": features.list,
  "POST /polish": polish,
  "POST /v1/mobile/polish": mobilePolish,
  "GET /v1/mobile/languages": mobileLanguages,
  "POST /v1/mobile/translate": mobileTranslate,
  "POST /v1/extension/translate": extensionTranslate,
  "POST /v1/vocab/sync": vocab.sync,
  "GET /v1/vocab/stats": vocab.stats,
  "POST /billing/checkout": checkout,
  "GET /billing/order": orderStatus,
  "GET /billing/my-payments": myPayments,
  "POST /billing/refund-request": createRefundRequest,
  "POST /billing/sepay-webhook": sepayWebhook,
  "POST /billing/webhook": webhook,
  "POST /contact": contact,
  "POST /admin/login": admin.login,
  "POST /admin/logout": admin.adminOnly(admin.logout),
  "GET /admin/overview": admin.adminOnly(admin.overview),
  "GET /admin/promos": admin.adminOnly(admin.listPromos),
  "POST /admin/promos": admin.adminOnly(admin.savePromo),
  "GET /admin/redemptions": admin.adminOnly(admin.listRedemptions),
  "GET /admin/polish-logs": admin.adminOnly(admin.listPolishLogs),
  "GET /admin/contact": admin.adminOnly(admin.listContact),
  "GET /admin/visitors": admin.adminOnly(admin.listVisitors),
  "GET /admin/users": admin.adminOnly(admin.listUsers),
  "POST /admin/mine": admin.adminOnly(admin.markMine),
  "POST /admin/contact": admin.adminOnly(admin.markContact),
  "GET /admin/features": admin.adminOnly(features.adminList),
  "POST /admin/features": admin.adminOnly(features.adminSave),
};

export default {
  async scheduled(_event, env) {
    try {
      await cleanupMobileUsage(env);
    } catch {
      console.log("Mobile quota cleanup failed");
    }
    try {
      await env.DB.prepare("DELETE FROM visitors WHERE at < ?").bind(Date.now() - 30 * 86400000).run();
    } catch {
      console.log("Visitor retention cleanup failed");
    }
    try {
      await cleanupPolishLogs(env);
    } catch {
      console.log("Polish retention cleanup failed");
    }
    try {
      await sendExpiryReminders(env);
    } catch {
      console.log("Expiry reminder failed");
    }
    await cleanupExpiredTables(env);
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const normalizedPath = normalizePath(url.pathname);
    if (isMobilePath(normalizedPath)) {
      if (!isSwitchOn(env?.MOBILE_API)) return notFound();
      if (isMobilePolishPath(normalizedPath) && !isSwitchOn(env?.MOBILE_POLISH)) return notFound();
    }
    if (request.method === "OPTIONS") {
      const headers = isAdminPath(normalizedPath)
        ? { ...CORS, "access-control-allow-origin": adminCorsOrigin(request, env), vary: "Origin" }
        : CORS;
      return new Response(null, { headers });
    }

    const routePath = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
    const route = ROUTES[`${request.method} ${routePath}`];
    if (route) {
      try {
        return applySecurityHeaders(await route(request, env), request, env, normalizedPath);
      } catch (error) {
        // Provider/DB errors can echo user content. Log only the known route.
        console.log("Request failed:", routePath);
        return applySecurityHeaders(json({ error: "Lỗi máy chủ" }, 500), request, env, normalizedPath);
      }
    }

    if (routePath === "/ping" && request.method === "POST") {
      const address = network(request.headers.get("cf-connecting-ip") || "unknown");
      // Chặn gửi dồn dập trước khi đụng tới cơ sở dữ liệu.
      if (tooFast(address, Date.now())) return json({ error: "too many requests" }, 429);
      if (env.PING_LIMITER && !(await env.PING_LIMITER.limit({ key: address })).success) {
        return json({ error: "too many requests" }, 429);
      }
      if (Number(request.headers.get("content-length")) > MAX_BODY) return json({ error: "bad request" }, 400);
      const text = await request.text();
      let body = null;
      try {
        body = new TextEncoder().encode(text).length <= MAX_BODY ? JSON.parse(text) : null;
      } catch {}
      if (body?.kind === "uninstall" && ID.test(body.id ?? "")) {
        // Only machines the app has counted: an unknown id is not written.
        await env.DB.prepare(
          "INSERT INTO uninstalls (id, at) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM hits WHERE kind = 'app' AND id = ?1) ON CONFLICT (id) DO UPDATE SET at = excluded.at",
        )
          .bind(body.id, Date.now())
          .run();
        return json({ ok: true });
      }
      if (!body || !KINDS.has(body.kind) || !ID.test(body.id ?? "")) return json({ error: "bad request" }, 400);
      const day = new Date().toISOString().slice(0, 10);

      // Máy đã được tính hôm nay thì không tốn lượt.
      const known = await env.DB.prepare("SELECT 1 FROM hits WHERE day = ? AND kind = ? AND id = ?")
        .bind(day, body.kind, body.id)
        .first();
      if (known) return json({ ok: true });
      const owner = await env.DB.prepare("SELECT 1 FROM owner_ids WHERE id = ?").bind(body.id).first();

      const from = await dailySender(env.DB, day, address);
      // Đọc trước khi ghi: địa chỉ đã hết lượt thì không tốn lượt ghi nào của cơ sở dữ liệu.
      const used = await env.DB.prepare("SELECT n FROM senders WHERE day = ? AND sender = ?").bind(day, from).first();
      if (used && used.n >= DAILY_NEW_IDS) return json({ error: "too many requests" }, 429);

      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO senders (day, sender, n) VALUES (?, ?, 1) ON CONFLICT (day, sender) DO UPDATE SET n = n + 1",
        ).bind(day, from),
        env.DB.prepare(
          "INSERT OR IGNORE INTO hits (day, kind, id, version, os) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ?6 = 0",
        ).bind(
          day,
          body.kind,
          body.id,
          clip(body.version),
          clip(body.os),
          owner ? 1 : 0,
        ),
        env.DB.prepare(
          "INSERT OR IGNORE INTO visitors (day, kind, id, at, ip, country, city, isp, ua, version, os, name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          day,
          body.kind,
          body.id,
          Date.now(),
          (request.headers.get("cf-connecting-ip") || "").slice(0, 64),
          String(request.cf?.country ?? "").slice(0, 8),
          String(request.cf?.city ?? "").slice(0, 64),
          String(request.cf?.asOrganization ?? "").slice(0, 80),
          (request.headers.get("user-agent") || "").slice(0, 300),
          clip(body.version),
          clip(body.os),
          String(body.name ?? "").replace(/[\u0000-\u001f]/g, "").slice(0, 64),
        ),
      ]);
      if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM visitors WHERE at < ?").bind(Date.now() - 30 * 86400000).run();
      return json({ ok: true });
    }

    if (routePath === "/stats" && request.method === "GET") {
      // The dashboard is behind the admin PIN (website/stats.html).
      if (!(await admin.isAdmin(env, request))) {
        return applySecurityHeaders(noStoreJson({ error: "Cần đăng nhập quản trị" }, 401), request, env, normalizedPath);
      }
      const days = Math.min(Math.max(Math.trunc(Number(url.searchParams.get("days"))) || 30, 1), 365);
      const since = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
      const [daily, totals, versions, systems, churn] = await env.DB.batch([
        env.DB.prepare("SELECT day, kind, COUNT(*) AS n FROM hits WHERE day >= ? GROUP BY day, kind ORDER BY day").bind(since),
        env.DB.prepare(
          "SELECT kind, COUNT(DISTINCT id) AS total, COUNT(DISTINCT CASE WHEN day >= ? THEN id END) AS period FROM hits GROUP BY kind",
        ).bind(since),
        env.DB.prepare(
          // Each machine counts once, under the version of its latest ping.
          "SELECT version, COUNT(*) AS n FROM hits h WHERE kind = 'app' AND day >= ? AND day = (SELECT MAX(day) FROM hits WHERE kind = 'app' AND id = h.id) GROUP BY version ORDER BY n DESC",
        ).bind(since),
        env.DB.prepare("SELECT os, COUNT(DISTINCT id) AS n FROM hits WHERE kind = 'app' AND day >= ? GROUP BY os ORDER BY n DESC").bind(
          since,
        ),
        env.DB.prepare(
          // Came back: the same id pinged on a later day than its uninstall.
          // Inactive: last ping more than 14 days ago, uninstalled or not.
          `SELECT
             (SELECT COUNT(*) FROM uninstalls) AS uninstalled,
             (SELECT COUNT(*) FROM uninstalls u WHERE EXISTS (SELECT 1 FROM hits h WHERE h.kind = 'app' AND h.id = u.id AND h.day > date(u.at / 1000, 'unixepoch'))) AS returned,
             (SELECT COUNT(*) FROM (SELECT MAX(day) AS last FROM hits WHERE kind = 'app' GROUP BY id) WHERE last < date('now', '-14 day')) AS inactive`,
        ),
      ]);
      return applySecurityHeaders(noStoreJson({
        days,
        since,
        daily: daily.results,
        totals: totals.results,
        versions: versions.results,
        systems: systems.results,
        churn: churn.results[0],
      }), request, env, normalizedPath);
    }

    return notFound();
  },
};
