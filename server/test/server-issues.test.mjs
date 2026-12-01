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
