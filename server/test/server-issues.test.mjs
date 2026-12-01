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
