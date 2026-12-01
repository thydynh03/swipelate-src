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
