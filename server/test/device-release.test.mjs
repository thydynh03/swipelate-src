import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { database } from "./database.mjs";
import worker from "../src/index.js";
import { sha256 } from "../src/util.js";
const token = "owner-session-token-for-test";
let address = 0;
async function setup(migrate = true) {
 const {sqlite, DB} = database();
 if (migrate) {
   const sql = readFileSync(new URL("../device-release.sql", import.meta.url), "utf8");
   sqlite.exec(sql); sqlite.exec(sql);
 }
 sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(token), Date.now(), Date.now()+60000);
 const ip = "198.51.100." + (++address);
 return {sqlite, DB, call: async (path, body, auth = true, extra = {}) => worker.fetch(new Request("https://test"+path, {
   method: body ? "POST" : "GET", headers: {"CF-Connecting-IP": ip, ...(auth ? {authorization: "Bearer "+token} : {})},
   ...(body ? {body: JSON.stringify(body)} : {})
 }), {DB, ...extra})};
}
const assignment = (tag = "v0.1.43-beta.1") => ({device_id: "device-12345678",tag,reason: "Beta test",request_id: crypto.randomUUID()});
test("owner authentication protects reads and writes", async () => {
 const x = await setup();
 assert.equal((await x.call("/admin/device-release", null, false)).status, 401);
 assert.equal((await x.call("/admin/device-release", assignment(), false)).status, 401);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release").get().n, 0);
});
test("set, rollback, stable clear and immutable idempotent audit", async () => {
 const x = await setup(), b = assignment();
 assert.equal((await x.call("/admin/device-release", b)).status, 200);
 assert.equal((await x.call("/admin/device-release", b)).status, 200);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release_audit").get().n, 1);
 assert.equal((await x.call("/admin/device-release", {...b,tag:"v0.1.42"})).status, 409);
 assert.equal((await x.call("/admin/device-release", assignment("v0.1.42"))).status, 200);
 assert.deepEqual(await (await x.call("/update/channel?id="+b.device_id)).json(), {tag:"v0.1.42"});
 const audit = x.sqlite.prepare("SELECT * FROM device_release_audit ORDER BY id DESC").get();
 assert.equal(audit.before_value, b.tag); assert.equal(audit.actor, await sha256(token));
 assert.throws(() => x.sqlite.exec("DELETE FROM device_release_audit"), /append-only/);
 assert.equal((await x.call("/admin/device-release", assignment("stable"))).status, 200);
 assert.deepEqual(await (await x.call("/update/channel?id="+b.device_id)).json(), {});
});
test("validation rejects malformed tags, IDs and missing reasons", async () => {
 const x = await setup();
 for (const tag of ["v1.2","v01.2.3","v1.2.3-beta.01","v1.2.3-rc.1","v1.2.3/other","v1.2.3+build","latest",{},null])
   assert.equal((await x.call("/admin/device-release", assignment(tag))).status, 400);
 for (const change of [{device_id:"short"},{device_id:"bad/id-12345678"},{reason:" "},{request_id:"short"}])
   assert.equal((await x.call("/admin/device-release", {...assignment(),...change})).status, 400);
});
test("missing migration behaves as stable and admin cannot claim a successful write", async () => {
 const x = await setup(false);
 assert.deepEqual(await (await x.call("/update/channel?id=device-12345678")).json(), {});
 assert.deepEqual(await (await x.call("/admin/device-release")).json(), {devices:[],editable:false});
 assert.equal((await x.call("/admin/device-release", assignment())).status, 503);
});
test("public channel only exposes requested tag, never metadata or other devices", async () => {
 const x = await setup();
 await x.call("/admin/device-release", assignment());
 for (const suffix of ["", "?id=bad", "?id=unknown-12345678", "?id=device-12345678%27%20OR%201=1"])
   assert.deepEqual(await (await x.call("/update/channel"+suffix, null, false)).json(), {});
 const r = await x.call("/update/channel?id=device-12345678", null, false);
 assert.equal(r.headers.get("cache-control"), "no-store");
 assert.deepEqual(await r.json(), {tag:"v0.1.43-beta.1"});
});
test("rate limit applies even with changing invalid IDs and returns no data", async () => {
 const x = await setup();
 for(let i=0;i<10;i++) assert.equal((await x.call("/update/channel?id="+i)).status, 200);
 const r = await x.call("/update/channel?id=device-12345678");
 assert.equal(r.status,429); assert.deepEqual(await r.json(),{});
 const y = await setup();
 const limited = await y.call("/update/channel?id=device-12345678", null, false, {PING_LIMITER:{limit: async () => ({success:false})}});
 assert.equal(limited.status,429); assert.deepEqual(await limited.json(),{});
});
