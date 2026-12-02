import { json, readJson, sha256 } from "./util.js";
import { adminOnly } from "./admin.js";
import { missingTable } from "./plans.js";
import { validId } from "./device-release.js";
const reply = (data, status=200) => { const r=json(data,status); r.headers.set("cache-control","no-store"); return r; };
export async function namesAvailable(env) {
 try { await env.DB.prepare("SELECT device_id FROM device_names LIMIT 1").all(); return true; }
 catch(e) { if (!missingTable(e)) throw e; return false; }
}
export const devices = adminOnly(async (request,env) => {
 const p=new URL(request.url).searchParams;
 const limit=Math.min(100,Math.max(1,Math.trunc(Number(p.get("limit"))||25)));
 const offset=Math.max(0,Math.trunc(Number(p.get("offset"))||0));
 const q=(p.get("q")||"").trim().toLowerCase().slice(0,128);
 const editable=await namesAvailable(env);
 const query=`WITH latest AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY id ORDER BY at DESC,day DESC) AS rn FROM visitors WHERE kind='app')
 SELECT v.id,v.name,v.os,v.version,v.at,o.id IS NOT NULL AS mine,${editable ? "COALESCE(n.nickname,'')" : "''"} AS nickname
 FROM latest v LEFT JOIN owner_ids o ON o.id=v.id ${editable ? "LEFT JOIN device_names n ON n.device_id=v.id" : ""}
 WHERE v.rn=1 AND (?1='' OR instr(lower(v.id),?1)>0 OR instr(lower(v.name),?1)>0 ${editable ? "OR instr(lower(n.nickname),?1)>0" : ""})
 ORDER BY v.at DESC,v.id ASC LIMIT ?2 OFFSET ?3`;
 const rows=(await env.DB.prepare(query).bind(q,limit+1,offset).all()).results;
 return reply({devices:rows.slice(0,limit),has_more:rows.length>limit,editable});
});
export const save = adminOnly(async (request,env) => {
 const b=await readJson(request,2048);
 if (!validId(b?.device_id) || typeof b.nickname!=="string" || b.nickname.trim().length>64 || /[\u0000-\u001f\u007f]/.test(b.nickname) || !/^[A-Za-z0-9_-]{16,100}$/.test(b.request_id||"")) return reply({error:"Invalid device, nickname or request ID"},400);
 const nickname=b.nickname.trim(), actor=await sha256(request.headers.get("authorization").slice(7).trim());
 try {
  await env.DB.prepare("INSERT INTO device_names_audit(request_id,actor,target,before_value,after_value,at) VALUES(?,?,?,COALESCE((SELECT nickname FROM device_names WHERE device_id=?),''),?,?) ON CONFLICT(request_id) DO NOTHING").bind(b.request_id,actor,b.device_id,b.device_id,nickname,Date.now()).run();
  const row=await env.DB.prepare("SELECT * FROM device_names_audit WHERE request_id=?").bind(b.request_id).first();
  if (!row || row.actor!==actor || row.target!==b.device_id || row.after_value!==nickname) return reply({error:"Request ID conflict"},409);
  return reply({ok:true});
 } catch(e) { if (!missingTable(e)) throw e; return reply({error:"Apply server/device-names.sql first"},503); }
});
