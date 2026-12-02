import assert from "node:assert/strict";
import { test } from "node:test";
import { database } from "./database.mjs";
import { mobileTranslate } from "../src/mobile.js";
const request = body => new Request("https://test.local/", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
test("fresh visitors schema accepts and returns a name", () => {
  const {sqlite} = database();
  sqlite.exec("INSERT INTO visitors(day,kind,id,at,name) VALUES('2026-12-01','app','one',0,'Alice')");
  assert.equal(sqlite.prepare("SELECT name FROM visitors").get().name,"Alice");
});

test("mobile refunds both buckets on upstream failures and network on total refusal", async t => {
  for (const status of [429,503]) {
    const {sqlite,DB}=database();
    t.mock.method(globalThis,"fetch",async()=>new Response("",{status}));
    const result=await mobileTranslate(request({items:["Hello"],target:"vi"}),{DB,MOBILE_TRANSLATION_PROVIDER:"desktop-google",MOBILE_TRANSLATION_DAILY_CHARS:"100"});
    assert.equal(result.status,status);
    assert.equal(sqlite.prepare("SELECT SUM(chars) AS n FROM mobile_translation_usage").get().n,0);
  }
  const {sqlite,DB}=database();
  sqlite.prepare("INSERT INTO mobile_translation_usage VALUES(?, 'total',100)").run(new Date().toISOString().slice(0,10));
  assert.equal((await mobileTranslate(request({items:["Hi"],target:"vi"}),{DB,MOBILE_TRANSLATION_PROVIDER:"desktop-google",MOBILE_TRANSLATION_DAILY_CHARS:"100"})).status,429);
  assert.equal(sqlite.prepare("SELECT SUM(chars) AS n FROM mobile_translation_usage WHERE bucket!='total'").get().n,0);
});

import { webhook, sign } from "../src/billing.js";
import { quota } from "../src/quota.js";
test("expired Pro top-up waits until next active month and duplicate webhook never credits twice", async t => {
 const {sqlite,DB}=database();
 let now=Date.UTC(2026,0,31); t.mock.method(Date,"now",()=>now);
 sqlite.exec("INSERT INTO users(id,email,created_at) VALUES(1,'topup@example.test',0)");
 sqlite.exec("INSERT INTO payments(user_id,provider,provider_ref,plan,amount,currency,status,created_at) VALUES(1,'payos','123','topup',15000,'VND','pending',0)");
 const data={orderCode:123,amount:15000,code:"00"};
 const callback=async()=>webhook(request({code:"00",success:true,data,signature:await sign("test",data)}),{DB,PAYOS_CHECKSUM_KEY:"test"});
 await callback(); await callback();
 assert.equal(sqlite.prepare("SELECT month FROM topup_credits").get().month,null);
 now=Date.UTC(2026,2,1);
 sqlite.prepare("UPDATE users SET pro_until=?").run(now+86400000);
 const user=sqlite.prepare("SELECT * FROM users").get();
 assert.equal((await quota({DB},user,now)).extra,1000);
 await callback();
 assert.equal((await quota({DB},user,now)).extra,1000);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM topup_credits").get().n,1);
});

import { checkout } from "../src/billing.js";
import { sha256 } from "../src/util.js";
test("checkout retries collisions, marks provider failures, limits requests and accepts late payment", async t => {
 const {sqlite,DB}=database(), token="checkout-regression-token", now=Date.now();
 sqlite.exec("INSERT INTO users(id,email,created_at) VALUES(105,'checkout@example.test',0)");
 sqlite.prepare("INSERT INTO sessions VALUES(?,105,'test',?,?)").run(await sha256(token),now,now);
 const env={DB,PAYOS_CLIENT_ID:"test",PAYOS_API_KEY:"test",PAYOS_CHECKSUM_KEY:"test"};
 const req=()=>new Request("https://test.local/",{method:"POST",headers:{authorization:`Bearer ${token}`},body:JSON.stringify({plan:"month"})});
 sqlite.exec("INSERT INTO payments(user_id,provider,provider_ref,plan,amount,created_at) VALUES(105,'payos','2','month',39000,0)");
 let random=0; t.mock.method(crypto,"getRandomValues", array=>{array[0]=0;array[1]=++random;return array;});
 t.mock.method(globalThis,"fetch",async()=>{throw new TypeError("timeout");});
 assert.equal((await checkout(req(),env)).status,502);
 assert.equal(sqlite.prepare("SELECT status FROM payments WHERE provider_ref='3'").get().status,"failed");
 const data={orderCode:3,amount:39000,code:"00"};
 const cb=async()=>webhook(request({code:"00",data,signature:await sign("test",data)}),env);
 await cb(); const until=sqlite.prepare("SELECT pro_until FROM users").get().pro_until;
 assert.ok(until>now); await cb(); assert.equal(sqlite.prepare("SELECT pro_until FROM users").get().pro_until,until);
 for(let i=0;i<4;i++) assert.equal((await checkout(req(),env)).status,502);
 assert.equal((await checkout(req(),env)).status,429);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM payments WHERE status='failed'").get().n,4);
});

import { language } from "../src/polish.js";
import { desktopLanguages } from "../src/desktop-google.js";
test("polish uses readable names for every offered desktop language and Cloud additions", () => {
 for(const {language:code} of desktopLanguages) assert.notEqual(language(code),code);
 assert.equal(language("zh-CN"),"Simplified Chinese");
 assert.equal(language("zh-TW"),"Traditional Chinese");
 assert.equal(language("th"),"Thai");
 assert.equal(language("sv"),"Swedish");
});

test("Cloud translation omits und source without failing mixed batches", async t => {
 const {DB}=database();
 t.mock.method(globalThis,"fetch",async(url,init)=>{
   const body=JSON.parse(init.body);
   if(url.pathname.endsWith("/detect")) return Response.json({data:{detections:[[{language:"en"}],[{language:"und"}],[{language:""}]]}});
   assert.notEqual(body.source,"und"); assert.notEqual(body.source,"");
   if(body.q.includes("12345")) assert.equal(Object.hasOwn(body,"source"),false);
   return Response.json({data:{translations:body.q.map(text=>({translatedText:text,detectedSourceLanguage:"en"}))}});
 });
 const result=await mobileTranslate(request({items:["Hello","12345","---"]}),{DB,GOOGLE_TRANSLATION_KEY:"test",MOBILE_TRANSLATION_DAILY_CHARS:"100"});
 assert.equal(result.status,200); assert.equal((await result.json()).translations.length,3);
});

import { contact, validate } from "../src/contact.js";
test("contact localizes validation, per-minute and daily refusals", async t => {
 for(const body of [{message:"x"},{message:"x".repeat(4001)},{message:"http://a http://b http://c http://d"},{message:"Long enough message",email:"bad"}]) {
  assert.match(validate({...body,lang:"en"}).error,/Message|Invalid/);
 }
 const req=(ip,body,lang="vi")=>new Request("https://test.local/contact",{method:"POST",headers:{"cf-connecting-ip":ip,"accept-language":lang},body:JSON.stringify(body)});
 const body={lang:"en",elapsed:4000,message:"Long enough message"};
 let r=await contact(req("192.0.2.117",body,"en"),{CONTACT_LIMITER:{limit:async()=>({success:false})}});
 assert.match((await r.json()).error,/Try again/);
 r=await contact(req("192.0.2.118",{elapsed:4000,message:"x"},"en"),{});
 assert.match((await r.json()).error,/at least/);
 const {sqlite,DB}=database();
 // Daily total limit, without persisting any translated text.
 sqlite.exec("INSERT INTO contact_messages(at,topic,name,email,message,version,lang,sender) SELECT 0,'other','','','','','en','test'");
 const guarded={...DB,prepare(sql){if(sql.startsWith("SELECT COUNT(*) AS total"))return {bind:()=>({first:async()=>({total:200,mine:0})})};return DB.prepare(sql);}};
 r=await contact(req("192.0.2.119",body),{DB:guarded});
 assert.match((await r.json()).error,/inbox is full/);
});

test("mobile network refusal does not submit an empty D1 batch", async () => {
 const {DB}=database();
 const guarded={...DB,batch:async statements=>{assert.ok(statements.length>0);return DB.batch(statements);}};
 const result=await mobileTranslate(request({items:["Hello"],target:"vi"}),{DB:guarded,MOBILE_TRANSLATION_PROVIDER:"desktop-google",MOBILE_TRANSLATION_DAILY_CHARS:"1"});
 assert.equal(result.status,429);
});

test("PayOS webhook rejects missing, non-numeric, negative, fractional or insufficient amounts", async () => {
 for (const badAmount of [undefined, null, "abc", "", 0, -39000, 39000.5, true, 38999]) {
  const {sqlite,DB}=database();
  sqlite.exec("INSERT INTO users(id,email,created_at) VALUES(1,'nan@example.test',0)");
  sqlite.exec("INSERT INTO payments(user_id,provider,provider_ref,plan,amount,currency,status,created_at) VALUES(1,'payos','999','month',39000,'VND','pending',0)");
  const data = badAmount === undefined ? {orderCode:999,code:"00"} : {orderCode:999,amount:badAmount,code:"00"};
  const res = await webhook(request({code:"00",success:true,data,signature:await sign("test",data)}),{DB,PAYOS_CHECKSUM_KEY:"test"});
  assert.equal(res.status,200);
  assert.equal(sqlite.prepare("SELECT status FROM payments WHERE provider_ref='999'").get().status,"pending");
  assert.equal(sqlite.prepare("SELECT pro_until FROM users WHERE id=1").get().pro_until,0);
 }
});

import worker from "../src/index.js";
test("admin list endpoints truncate float limits and /admin/mine caps body size", async () => {
 const {sqlite,DB}=database(), token="admin-float-limit-session-token";
 const now=Date.now();
 sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(token),now,now+60000);
 sqlite.prepare("INSERT INTO users(id,email,created_at) VALUES(1,'u@example.test',?)").run(now);
 for (let i=1;i<=12;i++) {
  sqlite.prepare("INSERT INTO polish_logs(user_id,at,tone,lang,input,source,output,input_tokens,output_tokens) VALUES(1,?,'','','','','',10,5)").run(now+i);
  sqlite.prepare("INSERT INTO visitors(day,kind,id,at) VALUES('2026-12-01','app',?,?)").run(`dev-000000${i}`,now+i);
  sqlite.prepare("INSERT INTO contact_messages(at,topic,name,email,message,version,lang,sender,status) VALUES(?,'bug','','','msg','','vi','s','new')").run(now+i);
 }
 const get = (path) => worker.fetch(new Request(`https://test.local${path}`, {headers:{authorization:`Bearer ${token}`}}), {DB});
 const logs = await get("/admin/polish-logs?limit=10.5&before=999999.9");
 assert.equal(logs.status, 200); assert.equal((await logs.json()).logs.length, 10);
 const vis = await get("/admin/visitors?limit=10.5");
 assert.equal(vis.status, 200); assert.equal((await vis.json()).visitors.length, 10);
 const msg = await get("/admin/contact?limit=10.5&before=999999.9");
 assert.equal(msg.status, 200); assert.equal((await msg.json()).messages.length, 10);

 const huge = await worker.fetch(new Request("https://test.local/admin/mine", {
  method:"POST",
  headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},
  body: JSON.stringify({id:"device-12345678",mine:true,pad:"x".repeat(300)}),
 }), {DB});
 assert.equal(huge.status, 400);
});

test("expired user sessions return 401 and admin/me responses set no-store and scoped admin CORS", async () => {
 const {sqlite,DB}=database(), now=Date.now();
 const staleToken="stale-user-session-token-12345", liveToken="live-user-session-token-12345", adminToken="admin-cors-session-token-12345";
 sqlite.prepare("INSERT INTO users(id,email,created_at) VALUES(1,'s@example.test',?)").run(now);
 sqlite.prepare("INSERT INTO sessions VALUES(?,1,'old',?,?),(?,1,'new',?,?)").run(
  await sha256(staleToken), now - 91 * 86400000, now - 91 * 86400000,
  await sha256(liveToken), now, now,
 );
 sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(adminToken), now, now + 60000);

 const expiredRes = await worker.fetch(new Request("https://api.swipelate.test/me", {headers:{authorization:`Bearer ${staleToken}`}}), {DB});
 assert.equal(expiredRes.status, 401);
 assert.equal(expiredRes.headers.get("cache-control"), "no-store");
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 1);

 const meRes = await worker.fetch(new Request("https://api.swipelate.test/me", {headers:{authorization:`Bearer ${liveToken}`}}), {DB});
 assert.equal(meRes.status, 200);
 assert.equal(meRes.headers.get("cache-control"), "no-store");

 const adminRes = await worker.fetch(new Request("https://api.swipelate.test/admin/overview", {headers:{authorization:`Bearer ${adminToken}`}}), {DB});
 assert.equal(adminRes.status, 200);
 assert.equal(adminRes.headers.get("cache-control"), "no-store");
 assert.equal(adminRes.headers.get("access-control-allow-origin"), "https://swipelate.com");

 const statsRes = await worker.fetch(new Request("https://api.swipelate.test/stats", {headers:{authorization:`Bearer ${adminToken}`}}), {DB});
 assert.equal(statsRes.status, 200);
 assert.equal(statsRes.headers.get("cache-control"), "no-store");
 assert.equal(statsRes.headers.get("access-control-allow-origin"), "https://swipelate.com");

 const preflight = await worker.fetch(new Request("https://api.swipelate.test/admin/users", {method:"OPTIONS",headers:{origin:"https://evil.example"}}), {DB});
 assert.equal(preflight.headers.get("access-control-allow-origin"), "https://swipelate.com");

 // Scheduled cleanup removes expired sessions.
 sqlite.prepare("INSERT INTO sessions VALUES('expired-hash',1,'cron',0,?)").run(now - 95 * 86400000);
 await worker.scheduled({}, {DB});
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sessions WHERE token_hash='expired-hash'").get().n, 0);
});

test("Claude and Resend requests carry AbortSignal timeouts and contact strips newlines from email subjects", async t => {
 const {sqlite,DB}=database(), now=Date.now(), token="timeout-test-session-token-123";
 sqlite.prepare("INSERT INTO users(id,email,trial_left,created_at) VALUES(77,'t@example.test',5,?)").run(now);
 sqlite.prepare("INSERT INTO sessions VALUES(?,77,'',?,?)").run(await sha256(token),now,now);
 sqlite.exec("UPDATE features SET pro_only=1 WHERE name='polish'");

 const seenSignals = [];
 const seenTimeouts = [];
 let sentMailBody = null;
 const origTimeout = AbortSignal.timeout.bind(AbortSignal);
 t.mock.method(AbortSignal, "timeout", (ms) => {
  seenTimeouts.push(ms);
  return origTimeout(ms);
 });
 t.mock.method(globalThis, "fetch", async (url, init) => {
  seenSignals.push({ url: String(url), hasSignal: init?.signal instanceof AbortSignal });
  if (String(url).includes("anthropic")) throw new DOMException("Timed out", "TimeoutError");
  if (String(url).includes("resend")) {
   sentMailBody = JSON.parse(init.body);
   return Response.json({ id: "mail-1" });
  }
  return new Response("unexpected", { status: 500 });
 });

 const polishRes = await worker.fetch(new Request("https://test.local/polish", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
  body: JSON.stringify({ text: "Hello world", tone: "fix" }),
 }), { DB, ANTHROPIC_KEY: "test-key" });
 assert.equal(polishRes.status, 503);
 assert.equal(sqlite.prepare("SELECT trial_left FROM users WHERE id=77").get().trial_left, 5);
 assert.ok(seenSignals.some(s => s.url.includes("anthropic") && s.hasSignal));
 assert.ok(seenTimeouts.includes(25000), "Claude request must pass 25s AbortSignal.timeout");

 const contactRes = await contact(new Request("https://test.local/contact", {
  method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.210" },
  body: JSON.stringify({ topic: "bug", name: "Alice\r\nBcc: evil@example.com", message: "This is a valid bug report message", elapsed: 5000 }),
 }), { DB, CONTACT_NOTIFY: "owner@swipelate.com", RESEND_KEY: "re_test" });
 assert.equal(contactRes.status, 200);
 assert.ok(seenSignals.some(s => s.url.includes("resend") && s.hasSignal));
 assert.ok(seenTimeouts.includes(10000), "Resend request must pass 10s AbortSignal.timeout");
 assert.ok(sentMailBody && !/[\r\n]/.test(sentMailBody.subject));
 assert.match(sentMailBody.subject, /Alice Bcc: evil@example\.com/);
});

test("fresh schema includes all tables and indexes, scheduled cleans expired tables, and quota skips topup writes", async () => {
 const {sqlite,DB}=database(), now=Date.now();
 for (const table of ["device_names","device_names_audit","device_release","device_release_audit","release_rollout","release_rollout_audit","release_rollout_result"]) {
  assert.ok(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table), `missing table ${table}`);
 }
 for (const idx of ["usage_daily_day","users_created_at","payments_status_paid_at","visitors_kind_id_at","redemptions_code_at","sessions_last_seen","admin_sessions_expires_at","otps_expires_at"]) {
  assert.ok(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(idx), `missing index ${idx}`);
 }

 // quota() must not write to topup_credits when user has no paid top-ups.
 sqlite.prepare("INSERT INTO users(id,email,pro_until,created_at) VALUES(88,'notopup@example.test',?,?)").run(now+86400000,now);
 const writes = [];
 const spyDB = {...DB, prepare(sql) { if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) writes.push(sql); return DB.prepare(sql); }};
 const q = await quota({DB: spyDB}, {id:88, pro_until: now+86400000, trial_left: 0}, now, false);
 assert.equal(q.extra, 0);
 assert.deepEqual(writes, []);

 // scheduled() cleans usage_daily (>7d), expired admin_sessions, expired otps, old contact_messages (>180d).
 sqlite.prepare("INSERT INTO usage_daily VALUES(88,'2020-01-01',5)").run();
 sqlite.prepare("INSERT INTO admin_sessions VALUES('old-admin',0,?)").run(now-1000);
 sqlite.prepare("INSERT INTO otps VALUES('old@example.test','h',?,0,0)").run(now-1000);
 sqlite.prepare("INSERT INTO contact_messages(at,topic,name,email,message,version,lang,sender,status) VALUES(?,'bug','','','old msg','','vi','s','done')").run(now-200*86400000);
 await worker.scheduled({}, {DB});
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM usage_daily").get().n, 0);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM admin_sessions WHERE token_hash='old-admin'").get().n, 0);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM otps WHERE email='old@example.test'").get().n, 0);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM contact_messages").get().n, 0);
});

import { readFileSync } from "node:fs";
test("trailing slash routes resolve consistently and mobile-beta wrangler defines shared bindings", async () => {
 const {sqlite,DB}=database(), now=Date.now(), token="trailing-slash-session-token-12";
 sqlite.prepare("INSERT INTO users(id,email,created_at) VALUES(91,'slash@example.test',?)").run(now);
 sqlite.prepare("INSERT INTO sessions VALUES(?,91,'',?,?)").run(await sha256(token),now,now);
 const r = await worker.fetch(new Request("https://test.local/me/", {headers:{authorization:`Bearer ${token}`}}), {DB});
 assert.equal(r.status, 200);
 assert.equal((await r.json()).email, "slash@example.test");

 const beta = readFileSync(new URL("../wrangler.mobile-beta.toml", import.meta.url), "utf8");
 for (const key of ["PING_LIMITER","AUTH_LIMITER","POLISH_LIMITER","CONTACT_LIMITER","MOBILE_TRANSLATION_LIMITER","MAIL_PROVIDER","MAIL_FROM","PUBLIC_SITE","LOG_DAYS","COST_CAP_USD","OTP_DAILY_CAP"]) {
  assert.ok(beta.includes(key), `wrangler.mobile-beta.toml missing ${key}`);
 }
});
