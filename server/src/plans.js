import { json, readJson, sha256 } from './util.js';
import { adminOnly } from './admin.js';
export const DEFAULT_PLANS = {month:{amount:39000,months:1},year:{amount:390000,months:12},topup:{amount:15000,months:0}};
export const missingTable = error => /no such table/i.test(String(error?.message));
export async function readPlans(env) {
  const plans = Object.fromEntries(Object.entries(DEFAULT_PLANS).map(([name, terms]) => [name, { ...terms }]));
  try {
    const rows = (await env.DB.prepare('SELECT * FROM plans').all()).results || [];
    for (const p of rows) {
      if (!Object.hasOwn(DEFAULT_PLANS, p?.name)) continue;
      plans[p.name] = {
        amount: p.amount ?? DEFAULT_PLANS[p.name].amount,
        months: p.months ?? DEFAULT_PLANS[p.name].months,
      };
    }
    return { plans, editable: true };
  } catch (e) {
    if (!missingTable(e)) throw e;
    return { plans, editable: false };
  }
}
export const publicPlans = async (_request,env) => json(await readPlans(env));
export const listPlans = adminOnly(publicPlans);
export const extrasAudit = adminOnly(async (_request,env) => {
  try { return json({audit:(await env.DB.prepare('SELECT * FROM extras_audit ORDER BY id DESC LIMIT 100').all()).results}); }
  catch(e) { if(!missingTable(e)) throw e; return json({audit:[]}); }
});
export const savePlan = adminOnly(async (request,env) => {
  const b=await readJson(request,2048);
  if(!b || !Object.hasOwn(DEFAULT_PLANS,b.name) || !Number.isSafeInteger(b.amount) || b.amount<1000 || b.amount>100000000 ||
    !Number.isInteger(b.months) || b.months<0 || b.months>36 || (b.name==='topup' ? b.months!==0 : b.months===0) ||
    typeof b.reason!=='string' || !b.reason.trim() || b.reason.trim().length>500 || !/^[a-zA-Z0-9_-]{16,100}$/.test(b.request_id||'')) return json({error:'Invalid plan, reason or request ID'},400);
  const after=JSON.stringify({amount:b.amount,months:b.months}), reason=b.reason.trim();
  try {
    await env.DB.prepare(`INSERT INTO extras_audit(request_id,actor,action,target,reason,before_value,after_value,at)
      SELECT ?,?,'price',name,?,json_object('amount',amount,'months',months),?,? FROM plans WHERE name=? ON CONFLICT(request_id) DO NOTHING`)
      .bind(b.request_id,await sha256(request.headers.get('authorization').slice(7).trim()),reason,after,Date.now(),b.name).run();
    const row=await env.DB.prepare('SELECT * FROM extras_audit WHERE request_id=?').bind(b.request_id).first();
    if(!row || row.action!=='price' || row.target!==b.name || row.reason!==reason || row.after_value!==after) return json({error:'Request ID conflict'},409);
    return json({ok:true,audit:row});
  } catch(e) { if(!missingTable(e)) throw e; return json({error:'Apply pro-extras.sql first'},503); }
});

export const signOutDevices = adminOnly(async(request,env)=>{
 const b=await readJson(request,2048),id=Number(b?.user_id),reason=typeof b?.reason==='string'?b.reason.trim():'';
 if(!Number.isSafeInteger(id)||id<1||b?.confirm!==true||!reason||reason.length>500||!/^[a-zA-Z0-9_-]{16,100}$/.test(b?.request_id||'')) return json({error:'User, reason and confirmation required'},400);
 try {
   await env.DB.prepare(`INSERT INTO extras_audit(request_id,actor,action,target,reason,before_value,after_value,at)
     SELECT ?,?,'sign_out',CAST(id AS TEXT),?,CAST((SELECT COUNT(*) FROM sessions WHERE user_id=users.id) AS TEXT),'0',? FROM users WHERE id=? ON CONFLICT(request_id) DO NOTHING`)
     .bind(b.request_id,await sha256(request.headers.get('authorization').slice(7).trim()),reason,Date.now(),id).run();
   const row=await env.DB.prepare('SELECT * FROM extras_audit WHERE request_id=?').bind(b.request_id).first();
   if(!row)return json({error:'User not found'},404);
   if(row.action!=='sign_out'||row.target!==String(id)||row.reason!==reason)return json({error:'Request ID conflict'},409);
   return json({ok:true,audit:row});
 }catch(e){if(!missingTable(e))throw e;return json({error:'Apply pro-extras.sql first'},503);}
});
