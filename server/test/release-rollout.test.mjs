import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {database} from "./database.mjs";
import worker from "../src/index.js";
import {sha256} from "../src/util.js";
const token = "owner-session-token-for-rollout";
let address = 0;
async function setup(migrate = true) {
 const {sqlite, DB} = database();
 sqlite.exec(readFileSync(new URL("../device-release.sql", import.meta.url), "utf8"));
 if (migrate) {
  const sql = readFileSync(new URL("../release-rollout.sql", import.meta.url), "utf8");
  sqlite.exec(sql); sqlite.exec(sql);
 } else {
  sqlite.exec("DROP TABLE IF EXISTS release_rollout_result; DROP TABLE IF EXISTS release_rollout_audit; DROP TABLE IF EXISTS release_rollout;");
 }
 sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(token), Date.now(), Date.now()+60000);
 const ip = "203.0.113." + (++address);
 return {sqlite, call: (path, body, extra = {}, auth = true) => worker.fetch(new Request("https://test"+path, {
  method: body ? "POST" : "GET", headers: {"CF-Connecting-IP": ip, ...(auth ? {authorization:"Bearer "+token} : {})},
  ...(body ? {body:JSON.stringify(body)} : {})
 }), {DB,...extra})};
}
const body = (tag="v0.1.43") => ({tag,action:"promote",reason:"Owner verified",request_id:crypto.randomUUID()});
const release = tag => ({id:tag === "v0.1.42" ? 42 : 43,tag_name:tag,prerelease:true,published_at:"2026-12-02T00:00:00Z",assets:["Swipelate-Setup-x64.exe","Swipelate-macOS-AppleSilicon.dmg","SHA256SUMS.txt","SHA256SUMS.txt.sig"].map(name=>({name,size:100}))});
function mock(t, fail=false) {
 const calls=[];
 t.mock.method(globalThis,"fetch",async(url, options)=>{
  calls.push({url,options});
  if(options.method === "PATCH") return Response.json(fail?{}:{id:Number(url.split("/").at(-1)),prerelease:false},{status:fail?403:200});
  if(url.endsWith("?per_page=100")) return Response.json([release("v0.1.43"),release("v0.1.42")]);
  return Response.json(release(url.endsWith("/latest")?"v0.1.42":decodeURIComponent(url.split("/").at(-1))));
 });
 return calls;
}
test("global stable, device priority, clear and append-only idempotency",async t=>{
 mock(t); const x=await setup(), b=body();
 assert.equal((await x.call("/admin/release-rollout",b,{},false)).status,401);
 assert.equal((await x.call("/admin/releases",null,{},false)).status,401);
 assert.equal((await x.call("/admin/release-rollout",b)).status,200);
 assert.equal((await x.call("/admin/release-rollout",b)).status,200);
 assert.equal((await x.call("/admin/release-rollout",{...b,reason:"changed"})).status,409);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM release_rollout_audit").get().n,1);
 assert.throws(()=>x.sqlite.exec("UPDATE release_rollout_audit SET reason='x'"),/append-only/);
 assert.throws(()=>x.sqlite.exec("DELETE FROM release_rollout_result"),/append-only/);
 const channel=async()=> (await x.call("/update/channel?id=device-12345678")).json();
 assert.deepEqual(await channel(),{tag:b.tag});
 const device={device_id:"device-12345678",tag:"v0.1.44-beta.1",reason:"test",request_id:crypto.randomUUID()};
 await x.call("/admin/device-release",device);
 assert.deepEqual(await channel(),{tag:device.tag});
 await x.call("/admin/device-release",{...device,tag:"stable",request_id:crypto.randomUUID()});
 assert.deepEqual(await channel(),{tag:b.tag});
 await x.call("/admin/release-rollout",{...body("v0.1.42"),action:"rollback"});
 assert.deepEqual(await channel(),{tag:"v0.1.42"});
});
test("GitHub promotion is server-only and retries do not re-promote old requests",async t=>{
 const calls=mock(t), x=await setup(), b=body(), extra={GITHUB_RELEASE_TOKEN:"never-return-this"};
 const r=await (await x.call("/admin/release-rollout",b,extra)).json();
 assert.equal(r.github_status,"synced");
 await x.call("/admin/release-rollout",{...body("v0.1.42"),action:"rollback"},extra);
 await x.call("/admin/release-rollout",b,extra);
 const patches=calls.filter(c=>c.options.method==="PATCH");
 assert.equal(patches.length,2);
 assert.equal(patches[0].url,"https://api.github.com/repos/thydynh03/swipelate/releases/43");
 assert.deepEqual(JSON.parse(patches[0].options.body),{prerelease:false,make_latest:"true"});
 assert.equal(patches[0].options.headers.Authorization,"Bearer never-return-this");
 const listed=await (await x.call("/admin/releases",null,extra)).json();
 assert.equal(listed.releases[0].signature,true);
 assert.equal(listed.releases[1].latest,true);
 assert.ok(!JSON.stringify(listed).includes(extra.GITHUB_RELEASE_TOKEN));
});
test("failed GitHub sync preserves stable and records explicit failure",async t=>{
 mock(t,true); const x=await setup();
 const r=await (await x.call("/admin/release-rollout",body(),{GITHUB_RELEASE_TOKEN:"secret"})).json();
 assert.equal(r.github_status,"failed");
 assert.equal(x.sqlite.prepare("SELECT tag FROM release_rollout").get().tag,"v0.1.43");
 assert.equal(x.sqlite.prepare("SELECT status FROM release_rollout_result").get().status,"failed");
});
test("missing migration and malformed requests fail without publishing",async t=>{
 const calls=mock(t), x=await setup(false);
 assert.equal((await x.call("/admin/release-rollout",body())).status,503);
 const list=await (await x.call("/admin/releases")).json(); assert.equal(list.editable,false);
 assert.deepEqual(await (await x.call("/update/channel?id=device-12345678")).json(),{});
 for(const change of [{reason:" "},{tag:"../x"},{request_id:"bad"},{action:"other"}])
  assert.equal((await x.call("/admin/release-rollout",{...body(),...change})).status,400);
 assert.equal(calls.filter(c=>c.options.method==="PATCH").length,0);
});
test("pending rollout blocks a different request until same request_id retries and resolves deadlock",async t=>{
 const calls=mock(t), x=await setup(), b=body(), extra={GITHUB_RELEASE_TOKEN:"secret-token"};
 x.sqlite.prepare("INSERT INTO release_rollout_audit(request_id,actor,action,reason,before_value,after_value,github,at) VALUES(?,?,?,?,?,?,?,?)").run(b.request_id,await sha256(token),b.action,b.reason,"",b.tag,1,Date.now());
 // Different request is blocked while pending is fresh.
 assert.equal((await x.call("/admin/release-rollout",body("v0.1.42"),extra)).status,409);
 // Retrying the same request_id completes GitHub sync, writes result and unlocks subsequent rollouts.
 const retried=await (await x.call("/admin/release-rollout",b,extra)).json();
 assert.equal(retried.github_status,"synced");
 assert.equal(x.sqlite.prepare("SELECT status FROM release_rollout_result WHERE request_id=?").get(b.request_id).status,"synced");
 assert.equal(calls.filter(c=>c.options.method==="PATCH").length,1);
 assert.equal((await x.call("/admin/release-rollout",{...body("v0.1.42"),action:"rollback"},extra)).status,200);
});

test("stale orphaned pending rollout is auto-failed so a lost request_id never deadlocks permanently",async t=>{
 mock(t); const x=await setup(), orphan=body("v0.1.43");
 const past=Date.now()-180000;
 x.sqlite.prepare("INSERT INTO release_rollout_audit(request_id,actor,action,reason,before_value,after_value,github,at) VALUES(?,?,?,?,?,?,?,?)").run(orphan.request_id,await sha256(token),orphan.action,orphan.reason,"",orphan.tag,1,past);
 const next=await x.call("/admin/release-rollout",{...body("v0.1.42"),action:"rollback"});
 assert.equal(next.status,200);
 assert.equal(x.sqlite.prepare("SELECT status FROM release_rollout_result WHERE request_id=?").get(orphan.request_id).status,"failed");
});

test("incomplete assets, drafts and non-older rollbacks never mutate stable",async t=>{
 const x=await setup();
 for(const change of [{assets:[]},{draft:true},{tag_name:"v0.1.41"}]) {
  t.mock.method(globalThis,"fetch",async()=>Response.json({...release("v0.1.43"),...change}));
  assert.equal((await x.call("/admin/release-rollout",body())).status,400);
 }
 mock(t);
 assert.equal((await x.call("/admin/release-rollout",{...body(),action:"rollback"})).status,400);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM release_rollout_audit").get().n,0);
});

test("concurrent identical requests apply and publish once",async t=>{
 const calls=mock(t), x=await setup(), b=body(), extra={GITHUB_RELEASE_TOKEN:"test-secret"};
 const results=await Promise.all([x.call("/admin/release-rollout",b,extra),x.call("/admin/release-rollout",b,extra)]);
 assert.ok(results.every(r=>r.status===200));
 assert.equal(calls.filter(c=>c.options.method==="PATCH").length,1);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM release_rollout_audit").get().n,1);
});

test("release download total spans every page, uses token, caches in caches.default and excludes legacy QuickTranslate/non-installers/drafts", async t => {
 const x = await setup();
 const calls = [];
 let failPage = false;
 const store = new Map();
 const prevCaches = globalThis.caches;
 globalThis.caches = {
  default: {
   match: async req => store.get(req.url)?.clone(),
   put: async (req, res) => { store.set(req.url, res.clone()); },
   delete: async req => store.delete(req.url),
  },
 };
 try {
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
   calls.push({url, headers: options.headers || {}, method: options.method || "GET"});
   if (options.method === "PATCH") return Response.json({id: Number(url.split("/").at(-1)), prerelease: false});
   if (url.endsWith("/latest")) return Response.json(release("v0.1.42"));
   if (url.includes("/tags/")) return Response.json(release(decodeURIComponent(url.split("/").at(-1))));
   const r = {...release("v0.1.43"), assets: [
    {name:"Swipelate-Setup-x64.exe", size:100, download_count:7},
    {name:"Swipelate-macOS-AppleSilicon.dmg", size:100, download_count:3},
    {name:"QuickTranslate-Setup-x64.exe", size:100, download_count:500},
    {name:"QuickTranslate-macOS-AppleSilicon.dmg", size:100, download_count:400},
    {name:"SHA256SUMS.txt", size:100, download_count:900},
    {name:"portable.exe", size:100, download_count:900},
    {name:"broken-Setup.exe", size:100, download_count:-1},
   ]};
   if (url.includes("page=2")) return failPage ? new Response("private upstream error", {status:500})
    : Response.json([r, {...r, draft:true}]);
   return Response.json(Array.from({length:100}, () => r));
  });
  const extra = {GITHUB_RELEASE_TOKEN: "ghp-test-inventory-token"};
  const data = await (await x.call("/admin/releases", null, extra)).json();
  assert.equal(data.downloads_total, 1010);
  assert.equal(data.downloads.reduce((s, d) => s + d.win + d.mac, 0), 1010);
  assert.equal(data.releases.length, 30);
  assert.ok(calls.some(c => c.url.includes("per_page=100") && c.url.endsWith("&page=2")));
  assert.ok(calls.every(c => c.headers.Authorization === "Bearer ghp-test-inventory-token"));
  assert.ok(data.releases.every(r => r.prerelease));

  // Second call hits Cloudflare caches.default without calling GitHub again.
  const callsBeforeHit = calls.length;
  const cachedData = await (await x.call("/admin/releases", null, extra)).json();
  assert.equal(cachedData.downloads_total, 1010);
  assert.equal(calls.length, callsBeforeHit);

  // Saving a rollout invalidates caches.default.
  assert.equal((await x.call("/admin/release-rollout", body("v0.1.43"), extra)).status, 200);
  assert.equal(store.size, 0);

  // A partial inventory must not masquerade as an all-time total.
  failPage = true;
  const failed = await (await x.call("/admin/releases", null, extra)).json();
  assert.equal(failed.error, "GitHub unavailable");
  assert.equal(failed.downloads_total, undefined);
 } finally {
  if (prevCaches === undefined) delete globalThis.caches;
  else globalThis.caches = prevCaches;
 }
});
