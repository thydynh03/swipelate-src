import { json, readJson, sha256 } from "./util.js";
import { adminOnly } from "./admin.js";
import { missingTable } from "./plans.js";
import { validTag } from "./device-release.js";

const ROOT = "https://api.github.com/repos/thydynh03/swipelate/releases";
const required = ["Swipelate-Setup-x64.exe", "Swipelate-macOS-AppleSilicon.dmg", "SHA256SUMS.txt"];
const PAGE_SIZE = 100;
const CACHE_TTL = 600;
const STALE_PENDING_MS = 120000;
const inflight = new Set();
const inventoryCacheKey = (request) => new Request(`${new URL(request.url).origin}/__release-inventory/v1`);
const reply = (body, status = 200) => {
 const r = json(body, status); r.headers.set("cache-control", "no-store"); return r;
};
async function github(path, token, body) {
 const auth = typeof token === "string" ? token.trim() : "";
 const r = await fetch(ROOT + path, {
   method: body ? "PATCH" : "GET", redirect: "error", signal: AbortSignal.timeout(15000),
   headers: {"User-Agent": "Swipelate-release-admin", Accept: "application/vnd.github+json",
     "X-GitHub-Api-Version": "2022-11-28", ...(auth ? {Authorization: `Bearer ${auth}`} : {}),
     ...(body ? {"Content-Type": "application/json"} : {})},
   ...(body ? {body: JSON.stringify(body)} : {})
 });
 if (r.status === 404 && path === "/latest") return null;
 if (!r.ok) throw new Error("GitHub unavailable");
 return r.json();
}
function summary(r, latest) {
 const assets = (r.assets || []).filter(a => a.size > 0).map(a => a.name);
 return {tag: r.tag_name, date: r.published_at, prerelease: !!r.prerelease,
   latest: r.id === latest?.id, assets, signature: assets.includes("SHA256SUMS.txt.sig"),
   ready: required.every(a => assets.includes(a))};
}
async function releaseInventory(token) {
 const releases = [];
 for (let page = 1; page <= 1000; page++) {
   const batch = await github(`?per_page=${PAGE_SIZE}` + (page === 1 ? "" : `&page=${page}`), token);
   if (!Array.isArray(batch)) throw new Error("Invalid GitHub releases");
   releases.push(...batch.filter(r => !r.draft));
   if (batch.length < PAGE_SIZE) return releases;
 }
 throw new Error("GitHub pagination limit");
}
const legacyAsset = (name) => /^QuickTranslate-/i.test(String(name || ""));
const isWinInstaller = (name) => !legacyAsset(name) && /(?:setup.*\.exe|\.msi)$/i.test(String(name || ""));
const isMacInstaller = (name) => !legacyAsset(name) && /\.dmg$/i.test(String(name || ""));
const validCount = (asset) => Number.isSafeInteger(asset?.download_count) && asset.download_count >= 0 ? asset.download_count : 0;
function downloadBreakdown(releases) {
 return releases
   .map(r => {
     let win = 0, mac = 0;
     for (const a of r.assets || []) {
       if (isWinInstaller(a.name)) win += validCount(a);
       else if (isMacInstaller(a.name)) mac += validCount(a);
     }
     return {tag_name: r.tag_name, published_at: r.published_at, html_url: r.html_url || "", win, mac};
   })
   .sort((a, b) => new Date(a.published_at) - new Date(b.published_at));
}
function downloadTotal(breakdown) {
 return breakdown.reduce((total, r) => total + r.win + r.mac, 0);
}
export const list = adminOnly(async (request, env) => {
 let stable = null, editable = true, audit = [];
 try {
   stable = (await env.DB.prepare("SELECT tag FROM release_rollout WHERE id=1").first())?.tag || null;
   audit = (await env.DB.prepare("SELECT a.*, COALESCE(r.status,'pending') AS status FROM release_rollout_audit a LEFT JOIN release_rollout_result r USING(request_id) ORDER BY a.id DESC LIMIT 50").all()).results;
 } catch(e) { if (!missingTable(e)) throw e; editable = false; }
 const key = inventoryCacheKey(request);
 const edgeCache = globalThis.caches?.default;
 try {
   let cached = null;
   try {
     const hit = await edgeCache?.match(key);
     if (hit) cached = await hit.json();
   } catch { /* Cache outages must not block admin release listing. */ }
   if (!cached) {
     const [releases, latest] = await Promise.all([
       releaseInventory(env.GITHUB_RELEASE_TOKEN),
       github("/latest", env.GITHUB_RELEASE_TOKEN),
     ]);
     const downloads = downloadBreakdown(releases);
     cached = {
       downloads_total: downloadTotal(downloads),
       downloads,
       releases: releases.filter(r => validTag(r.tag_name)).slice(0, 30).map(r => summary(r, latest)),
     };
     try {
       await edgeCache?.put(key, new Response(JSON.stringify(cached), {
         headers: {"Content-Type": "application/json", "Cache-Control": `public, max-age=${CACHE_TTL}`},
       }));
     } catch { /* Best-effort cache write. */ }
   }
   return reply({stable, editable, github_enabled: !!env.GITHUB_RELEASE_TOKEN, releases: cached.releases, downloads_total: cached.downloads_total, downloads: cached.downloads, audit});
 } catch { return reply({stable, editable, github_enabled: !!env.GITHUB_RELEASE_TOKEN, releases: [], audit, error: "GitHub unavailable"}); }
});
function older(a, b) {
 const parts = tag => tag.slice(1).split(/\.|-beta\./).map(BigInt);
 const x = parts(a), y = parts(b);
 for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] < y[i]; }
 if (x.length !== y.length) return x.length > y.length;
 return x.length === 4 && x[3] < y[3];
}
async function finishRollout(request, env, requestId, tag, expectGithub, preloadedRelease = null) {
 inflight.add(requestId);
 try {
  let status = expectGithub ? "failed" : "manual";
  if (env.GITHUB_RELEASE_TOKEN) {
   try {
    const release = preloadedRelease || await github("/tags/" + encodeURIComponent(tag), env.GITHUB_RELEASE_TOKEN);
    if (!release || release.draft || release.tag_name !== tag || !Number.isSafeInteger(release.id)) {
     status = "failed";
    } else {
     const updated = await github("/" + release.id, env.GITHUB_RELEASE_TOKEN, {prerelease: false, make_latest: "true"});
     status = updated.id === release.id && updated.prerelease === false ? "synced" : "failed";
    }
   } catch { status = "failed"; }
  }
  await env.DB.prepare("INSERT OR IGNORE INTO release_rollout_result(request_id,status,at) VALUES(?,?,?)")
   .bind(requestId, status, Date.now()).run();
  const recorded = await env.DB.prepare("SELECT status FROM release_rollout_result WHERE request_id=?").bind(requestId).first();
  try { await globalThis.caches?.default?.delete(inventoryCacheKey(request)); } catch { /* Best-effort invalidation. */ }
  return recorded?.status || status;
 } finally {
  inflight.delete(requestId);
 }
}
export const save = adminOnly(async (request, env) => {
 const b = await readJson(request, 2048);
 if (!validTag(b?.tag) || !["promote", "rollback"].includes(b?.action) ||
   typeof b?.reason !== "string" || !b.reason.trim() || b.reason.trim().length > 500 ||
   !/^[A-Za-z0-9_-]{16,100}$/.test(b?.request_id || "")) return reply({error: "Invalid tag, action, reason or request ID"}, 400);
 const actor = await sha256(request.headers.get("authorization").slice(7).trim()), reason = b.reason.trim();
 try {
   const previous = await env.DB.prepare("SELECT a.*, COALESCE(r.status,'pending') AS status FROM release_rollout_audit a LEFT JOIN release_rollout_result r USING(request_id) WHERE a.request_id=?").bind(b.request_id).first();
   if (previous) {
     if (previous.actor !== actor || previous.action !== b.action || previous.after_value !== b.tag || previous.reason !== reason)
       return reply({error: "Request ID conflict"}, 409);
     if (previous.status !== "pending" || inflight.has(b.request_id))
       return reply({ok: true, tag: b.tag, github_status: previous.status});
     const status = await finishRollout(request, env, b.request_id, b.tag, !!previous.github);
     return reply({ok: true, tag: b.tag, github_status: status});
   }
   if (b.action === "rollback") {
     const current = (await env.DB.prepare("SELECT tag FROM release_rollout WHERE id=1").first())?.tag;
     let baseline = current;
     if (!baseline) {
       try { baseline = (await github("/latest", env.GITHUB_RELEASE_TOKEN))?.tag_name; }
       catch { return reply({error: "GitHub unavailable"}, 502); }
     }
     if (!validTag(baseline) || !older(b.tag, baseline)) return reply({error: "Rollback requires an older release"}, 400);
   }
   let release;
   try { release = await github("/tags/" + encodeURIComponent(b.tag), env.GITHUB_RELEASE_TOKEN); }
   catch { return reply({error: "GitHub unavailable"}, 502); }
   if (release.draft || release.tag_name !== b.tag || !Number.isSafeInteger(release.id) || !summary(release).ready)
     return reply({error: "Release or required assets missing"}, 400);
   // Release stale pending locks left behind by a worker crash after audit insertion.
   const now = Date.now();
   const stale = await env.DB.prepare(
     "SELECT a.request_id FROM release_rollout_audit a LEFT JOIN release_rollout_result r USING(request_id) WHERE r.request_id IS NULL AND a.at < ?"
   ).bind(now - STALE_PENDING_MS).all();
   for (const row of stale.results) {
     if (!inflight.has(row.request_id)) {
       await env.DB.prepare("INSERT OR IGNORE INTO release_rollout_result(request_id,status,at) VALUES(?,'failed',?)")
         .bind(row.request_id, now).run();
     }
   }
   const result = await env.DB.prepare(
     "INSERT INTO release_rollout_audit(request_id,actor,action,reason,before_value,after_value,github,at) " +
     "VALUES(?,?,?,?,COALESCE((SELECT tag FROM release_rollout WHERE id=1),''),?,?,?) ON CONFLICT(request_id) DO NOTHING"
   ).bind(b.request_id, actor, b.action, reason, b.tag, env.GITHUB_RELEASE_TOKEN ? 1 : 0, now).run();
   // Only the insertion winner may perform the external side effect.
   if (!result.meta.changes) {
     const row = await env.DB.prepare("SELECT * FROM release_rollout_audit WHERE request_id=?").bind(b.request_id).first();
     if (row.actor !== actor || row.action !== b.action || row.after_value !== b.tag || row.reason !== reason)
       return reply({error: "Request ID conflict"}, 409);
     return reply({ok: true, tag: b.tag, github_status: "pending"});
   }
   const status = await finishRollout(request, env, b.request_id, b.tag, !!env.GITHUB_RELEASE_TOKEN, release);
   return reply({ok: true, tag: b.tag, github_status: status});
 } catch(e) {
   if (missingTable(e)) return reply({error: "Apply server/release-rollout.sql first"}, 503);
   if (String(e.message).includes("rollout pending")) return reply({error: "Another rollout is pending"}, 409);
   return reply({error: "Rollout storage unavailable; check audit before retrying"}, 503);
 }
});
