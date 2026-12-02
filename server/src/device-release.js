import { json, readJson, sha256, clientNetwork } from "./util.js";
import { adminOnly } from "./admin.js";
import { namesAvailable } from "./device-names.js";
import { missingTable } from "./plans.js";
export const validId = id => typeof id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(id);
export const validTag = tag => typeof tag === "string" && tag.length <= 100 && /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-beta\.(0|[1-9][0-9]*))?$/.test(tag);
export function compareTag(a, b) {
 const parts = tag => tag.slice(1).split(/\.|-beta\./).map(BigInt);
 const x = parts(a), y = parts(b);
 for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; }
 if (x.length !== y.length) return x.length > y.length ? -1 : 1;
 if (x.length === 4 && x[3] !== y[3]) return x[3] < y[3] ? -1 : 1;
 return 0;
}
const missingColumn = e => /no such column/i.test(String(e?.message || e));
const recent = new Map();
const reply = (body, status = 200) => {
 const response = json(body, status);
 response.headers.set("cache-control", "no-store");
 return response;
};
export async function channel(request, env) {
 const key = clientNetwork(request), now = Date.now();
 let slot = recent.get(key);
 if (!slot || now - slot.at >= 60000) {
   if (recent.size >= 5000) recent.delete(recent.keys().next().value);
   slot = {at: now, count: 0}; recent.set(key, slot);
 }
 if (++slot.count > 10) return reply({}, 429);
 try {
   if (env.PING_LIMITER && !(await env.PING_LIMITER.limit({key: "update:" + key})).success) return reply({}, 429);
 } catch { return reply({}, 503); }
 const id = new URL(request.url).searchParams.get("id");
 let device = null;
 if (validId(id)) {
   try {
     device = await env.DB.prepare("SELECT tag, locked FROM device_release WHERE device_id = ?").bind(id).first();
   } catch(e) {
     if (missingColumn(e)) {
       try { device = await env.DB.prepare("SELECT tag, 0 AS locked FROM device_release WHERE device_id = ?").bind(id).first(); }
       catch { device = null; }
     } else if (!missingTable(e)) { return reply({}); }
   }
 } else if (id !== null && id !== "") {
   return reply({});
 }
 let stableTag = null;
 try {
   const row = await env.DB.prepare("SELECT tag FROM release_rollout WHERE id=1").first();
   if (validTag(row?.tag)) stableTag = row.tag;
 } catch { /* Missing rollout table falls back to GitHub /latest on the client. */ }

 if (validTag(device?.tag)) {
   if (device.locked) return reply({tag: device.tag, locked: true});
   if (stableTag && compareTag(stableTag, device.tag) > 0) return reply({tag: stableTag});
   return reply({tag: device.tag});
 }
 return reply(stableTag ? {tag: stableTag} : {});
}
export const list = adminOnly(async (_request, env) => {
 try {
   const names = await namesAvailable(env);
   const query = (hasLocked) => `SELECT d.device_id,d.tag,d.note,d.updated_at,${hasLocked ? "d.locked" : "0 AS locked"},
    (SELECT name FROM visitors WHERE kind='app' AND id=d.device_id ORDER BY at DESC LIMIT 1) AS name,
    ${names ? "COALESCE(n.nickname,'')" : "''"} AS nickname
    FROM device_release d ${names ? "LEFT JOIN device_names n ON n.device_id=d.device_id" : ""}
    ORDER BY d.updated_at DESC LIMIT 1000`;
   let devices;
   try { devices = (await env.DB.prepare(query(true)).all()).results; }
   catch(e) { if (!missingColumn(e)) throw e; devices = (await env.DB.prepare(query(false)).all()).results; }
   return reply({devices, editable: true});
 } catch(e) { if (!missingTable(e)) throw e; return reply({devices: [], editable: false}); }
});
export const save = adminOnly(async (request, env) => {
 const b = await readJson(request, 16384);
 const input = b?.device_ids === undefined ? [b?.device_id] : b.device_ids;
 if (!Array.isArray(input) || !input.length || input.length > 200 || !input.every(validId) ||
     (b?.device_ids !== undefined && b?.device_id !== undefined) || !(b?.tag === "stable" || validTag(b?.tag)) ||
     (b?.locked !== undefined && typeof b.locked !== "boolean") ||
     typeof b?.reason !== "string" || !b.reason.trim() || b.reason.trim().length > 500 ||
     !/^[A-Za-z0-9_-]{16,100}$/.test(b?.request_id || "")) return reply({error: "Invalid device, tag, reason or request ID"}, 400);
 const reason = b.reason.trim(), action = b.tag === "stable" ? "clear" : "set";
 const locked = action === "set" && b?.locked === true ? 1 : 0;
 const ids = [...new Set(input)].sort();
 const actor = await sha256(request.headers.get("authorization").slice(7).trim());
 try {
   // One INSERT makes every audit row and its assignment trigger atomic, including
   // on D1. The original request ID guards the entire group against retries.
   const insertWithLocked = () => env.DB.prepare(
     "INSERT INTO device_release_audit(request_id,actor,action,target,reason,before_value,after_value,at,locked) " +
     "SELECT CASE WHEN j.key=0 THEN ?1 ELSE ?1 || ':' || j.key END,?2,?3,j.value,?4," +
     "COALESCE((SELECT tag FROM device_release WHERE device_id=j.value),'stable'),?5,?6,?8 " +
     "FROM json_each(?7) j WHERE NOT EXISTS (SELECT 1 FROM device_release_audit WHERE request_id=?1)"
   ).bind(b.request_id, actor, action, reason, b.tag, Date.now(), JSON.stringify(ids), locked).run();
   const insertLegacy = () => env.DB.prepare(
     "INSERT INTO device_release_audit(request_id,actor,action,target,reason,before_value,after_value,at) " +
     "SELECT CASE WHEN j.key=0 THEN ?1 ELSE ?1 || ':' || j.key END,?2,?3,j.value,?4," +
     "COALESCE((SELECT tag FROM device_release WHERE device_id=j.value),'stable'),?5,?6 " +
     "FROM json_each(?7) j WHERE NOT EXISTS (SELECT 1 FROM device_release_audit WHERE request_id=?1)"
   ).bind(b.request_id, actor, action, reason, b.tag, Date.now(), JSON.stringify(ids)).run();
   let hasLocked = true;
   try { await insertWithLocked(); }
   catch(e) {
     if (!missingColumn(e)) throw e;
     hasLocked = false;
     await insertLegacy();
   }
   const {results: rows} = await env.DB.prepare(
     "SELECT * FROM device_release_audit WHERE request_id=?1 OR substr(request_id,1,length(?1)+1)=?1 || ':'"
   ).bind(b.request_id).all();
   if (rows.length !== ids.length || rows.some(row => row.actor !== actor || !ids.includes(row.target) || row.after_value !== b.tag || row.reason !== reason || (hasLocked && Number(row.locked || 0) !== locked)))
     return reply({error: "Request ID conflict"}, 409);
   return reply({ok: true});
 } catch(e) { if (!missingTable(e)) throw e; return reply({error: "Apply server/device-release.sql first"}, 503); }
});
