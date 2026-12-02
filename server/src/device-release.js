import { json, readJson, sha256, clientNetwork } from "./util.js";
import { adminOnly } from "./admin.js";
import { namesAvailable } from "./device-names.js";
import { missingTable } from "./plans.js";
export const validId = id => typeof id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(id);
export const validTag = tag => typeof tag === "string" && tag.length <= 100 && /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-beta\.(0|[1-9][0-9]*))?$/.test(tag);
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
 if (!validId(id)) return reply({});
 try {
   const row = await env.DB.prepare("SELECT tag FROM device_release WHERE device_id = ?").bind(id).first();
   if (validTag(row?.tag)) return reply({tag: row.tag});
 } catch(e) { if (!missingTable(e)) return reply({}); }
 try {
   const row = await env.DB.prepare("SELECT tag FROM release_rollout WHERE id=1").first();
   return reply(validTag(row?.tag) ? {tag: row.tag} : {});
 } catch { return reply({}); }
}
export const list = adminOnly(async (_request, env) => {
 try {
   const names = await namesAvailable(env);
   const devices = (await env.DB.prepare(`SELECT d.device_id,d.tag,d.note,d.updated_at,
    (SELECT name FROM visitors WHERE kind='app' AND id=d.device_id ORDER BY at DESC LIMIT 1) AS name,
    ${names ? "COALESCE(n.nickname,'')" : "''"} AS nickname
    FROM device_release d ${names ? "LEFT JOIN device_names n ON n.device_id=d.device_id" : ""}
    ORDER BY d.updated_at DESC LIMIT 1000`).all()).results;
   return reply({devices, editable: true});
 } catch(e) { if (!missingTable(e)) throw e; return reply({devices: [], editable: false}); }
});
export const save = adminOnly(async (request, env) => {
 const b = await readJson(request, 16384);
 const input = b?.device_ids === undefined ? [b?.device_id] : b.device_ids;
 if (!Array.isArray(input) || !input.length || input.length > 200 || !input.every(validId) ||
     (b?.device_ids !== undefined && b?.device_id !== undefined) || !(b?.tag === "stable" || validTag(b?.tag)) ||
     typeof b?.reason !== "string" || !b.reason.trim() || b.reason.trim().length > 500 ||
     !/^[A-Za-z0-9_-]{16,100}$/.test(b?.request_id || "")) return reply({error: "Invalid device, tag, reason or request ID"}, 400);
 const reason = b.reason.trim(), action = b.tag === "stable" ? "clear" : "set";
 const ids = [...new Set(input)].sort();
 const actor = await sha256(request.headers.get("authorization").slice(7).trim());
 try {
   // One INSERT makes every audit row and its assignment trigger atomic, including
   // on D1. The original request ID guards the entire group against retries.
   await env.DB.prepare(
     "INSERT INTO device_release_audit(request_id,actor,action,target,reason,before_value,after_value,at) " +
     "SELECT CASE WHEN j.key=0 THEN ?1 ELSE ?1 || ':' || j.key END,?2,?3,j.value,?4," +
     "COALESCE((SELECT tag FROM device_release WHERE device_id=j.value),'stable'),?5,?6 " +
     "FROM json_each(?7) j WHERE NOT EXISTS (SELECT 1 FROM device_release_audit WHERE request_id=?1)"
   ).bind(b.request_id, actor, action, reason, b.tag, Date.now(), JSON.stringify(ids)).run();
   const {results: rows} = await env.DB.prepare(
     "SELECT * FROM device_release_audit WHERE request_id=?1 OR substr(request_id,1,length(?1)+1)=?1 || ':'"
   ).bind(b.request_id).all();
   if (rows.length !== ids.length || rows.some(row => row.actor !== actor || !ids.includes(row.target) || row.after_value !== b.tag || row.reason !== reason))
     return reply({error: "Request ID conflict"}, 409);
   return reply({ok: true});
 } catch(e) { if (!missingTable(e)) throw e; return reply({error: "Apply server/device-release.sql first"}, 503); }
});
