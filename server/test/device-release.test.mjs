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
 } else {
   sqlite.exec("DROP TABLE IF EXISTS device_release; DROP TABLE IF EXISTS device_release_audit;");
 }
 sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(token), Date.now(), Date.now()+60000);
 const ip = "198.51.100." + (++address);
 return {sqlite, DB, call: async (path, body, auth = true, extra = {}) => worker.fetch(new Request("https://test"+path, {
   method: body ? "POST" : "GET", headers: {"CF-Connecting-IP": ip, ...(auth ? {authorization: "Bearer "+token} : {})},
   ...(body ? {body: JSON.stringify(body)} : {})
 }), {DB, ...extra})};
}
const assignment = (tag = "v0.1.43-beta.1") => ({device_id: "device-12345678",tag,reason: "Beta test",request_id: crypto.randomUUID()});
const bulk = (device_ids = ["device-11111111", "device-22222222"], tag = "v0.1.43-beta.1") => {
 const {device_id, ...body} = assignment(tag);
 return {...body, device_ids};
};
test("bulk set and clear are audited per device, deduplicated and retry-safe", async () => {
 const x = await setup(), b = bulk();
 assert.equal((await x.call("/admin/device-release", b, false)).status, 401);
 assert.equal((await x.call("/admin/device-release", b)).status, 200);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release").get().n, 2);
 assert.equal((await x.call("/admin/device-release", {...b,device_ids:[...b.device_ids].reverse().concat(b.device_ids[0])})).status, 200);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release_audit").get().n, 2);
 for (const change of [{device_ids:[b.device_ids[0]]},{device_ids:[...b.device_ids,"device-33333333"]},{tag:"v0.1.42"},{reason:"Changed"}])
   assert.equal((await x.call("/admin/device-release", {...b,...change})).status, 409);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release").get().n, 2);
 assert.equal((await x.call("/admin/device-release", bulk(b.device_ids,"stable"))).status, 200);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release").get().n, 0);
 // A delayed retry must not undo a later clear.
 assert.equal((await x.call("/admin/device-release", b)).status, 200);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release").get().n, 0);
 const audit = x.sqlite.prepare("SELECT * FROM device_release_audit WHERE action='clear'").all();
 assert.equal(audit.length, 2);
 assert.ok(audit.every(row => row.before_value === b.tag && row.after_value === "stable"));
});
test("bulk validates every ID before writing and accepts the 200-device boundary", async () => {
 const x = await setup();
 for (const ids of [[],null,"device-12345678",{},["device-11111111","short"],["device-11111111",null],Array(201).fill("device-11111111")])
   assert.equal((await x.call("/admin/device-release", bulk(ids))).status, 400);
 assert.equal((await x.call("/admin/device-release", {...bulk(), device_id:"device-12345678"})).status, 400);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release_audit").get().n, 0);
 const ids = Array.from({length:200}, (_, i) => "device-" + String(i).padStart(57,"0"));
 assert.equal((await x.call("/admin/device-release", {...bulk(ids),reason:"é".repeat(500)})).status, 200);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release").get().n, 200);
 const y = await setup(false);
 assert.equal((await y.call("/admin/device-release", bulk())).status, 503);
});
test("a failing device trigger rolls back the entire group and audit", async () => {
 const x = await setup();
 x.sqlite.exec("CREATE TRIGGER reject_test_device BEFORE INSERT ON device_release WHEN NEW.device_id='device-22222222' BEGIN SELECT RAISE(ABORT,'test storage failure'); END;");
 assert.equal((await x.call("/admin/device-release", bulk())).status, 500);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release").get().n, 0);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_release_audit").get().n, 0);
});
test("concurrent identical and conflicting groups never apply a partial request", async () => {
 const x = await setup(), b = bulk();
 const conflicting = {...b,device_ids:["device-33333333"]};
 const responses = await Promise.all([x.call("/admin/device-release", b), x.call("/admin/device-release", b), x.call("/admin/device-release", conflicting)]);
 const statuses = responses.map(r => r.status);
 // Authentication hashes can finish in either order. Assert the atomic winner,
 // not which request happened to reach SQLite first.
 const identicalWon = statuses[0] === 200;
 assert.deepEqual(statuses, identicalWon ? [200,200,409] : [409,409,200]);
 const winner = identicalWon ? b : conflicting;
 const audit = x.sqlite.prepare("SELECT target,after_value FROM device_release_audit ORDER BY target").all();
 assert.deepEqual(audit.map(row => ({...row})), winner.device_ids.map(target => ({target,after_value:winner.tag})));
 const devices = x.sqlite.prepare("SELECT device_id,tag FROM device_release ORDER BY device_id").all();
 assert.deepEqual(devices.map(row => ({...row})), winner.device_ids.map(device_id => ({device_id,tag:winner.tag})));
});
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
test("unlocked device pin upgrades to newer global stable while locked rollback stays pinned", async () => {
 const x = await setup();
 x.sqlite.exec(readFileSync(new URL("../release-rollout.sql", import.meta.url), "utf8"));
 x.sqlite.prepare("INSERT INTO release_rollout(id,tag,request_id) VALUES(1,'v0.1.44','req-stable-12345678')").run();
 // Unlocked pin older than global stable resolves to global stable.
 assert.equal((await x.call("/admin/device-release", assignment("v0.1.41"))).status, 200);
 assert.deepEqual(await (await x.call("/update/channel?id=device-12345678", null, false)).json(), {tag:"v0.1.44"});
 // Unlocked pin newer than global stable (e.g. beta) still stays on the pin.
 assert.equal((await x.call("/admin/device-release", assignment("v0.1.45-beta.1"))).status, 200);
 assert.deepEqual(await (await x.call("/update/channel?id=device-12345678", null, false)).json(), {tag:"v0.1.45-beta.1"});
 // Explicitly locked rollback remains pinned even when global stable is newer.
 assert.equal((await x.call("/admin/device-release", {...assignment("v0.1.41"), locked: true})).status, 200);
 assert.deepEqual(await (await x.call("/update/channel?id=device-12345678", null, false)).json(), {tag:"v0.1.41", locked: true});
 // Anonymous request without device ID still receives global stable.
 assert.deepEqual(await (await x.call("/update/channel", null, false)).json(), {tag:"v0.1.44"});
});
