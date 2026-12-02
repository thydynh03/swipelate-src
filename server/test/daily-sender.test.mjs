import assert from "node:assert/strict";
import { test } from "node:test";
import { database } from "./database.mjs";
import { dailySender, sha256 } from "../src/util.js";
import worker from "../src/index.js";

function seed(db, day, salt) {
  db.sqlite.prepare("INSERT INTO salts(day, salt) VALUES (?, ?)").run(day, salt);
  db.sqlite.prepare("INSERT INTO salts(day, salt) VALUES (?, ?)").run("2000-01-01", "old");
  db.sqlite.prepare("INSERT INTO senders(day, sender, n) VALUES (?, ?, 1)").run("2000-01-01", "old");
}

test("daily sender caches each D1 binding separately and cleans both on rollover", async () => {
  const main = database(), mobile = database();
  const day = "2026-12-02", address = "192.0.2.151";
  seed(main, day, "main-salt");
  seed(mobile, day, "mobile-salt");
  for (let i = 0; i < 2; i++) {
    for (const [db, salt] of [[main, "main-salt"], [mobile, "mobile-salt"]]) {
      assert.equal(await dailySender(db.DB, day, address), (await sha256(`${salt}|${address}`)).slice(0, 24));
      assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM salts").get().n, 1);
      assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM senders").get().n, 0);
    }
  }
  for (const db of [main, mobile]) {
    db.sqlite.prepare("INSERT INTO senders(day, sender, n) VALUES (?, ?, 1)").run(day, "today");
    const sender = await dailySender(db.DB, "2026-12-03", address);
    const rows = db.sqlite.prepare("SELECT * FROM salts").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].day, "2026-12-03");
    assert.equal(sender, (await sha256(`${rows[0].salt}|${address}`)).slice(0, 24));
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM senders").get().n, 0);
  }
});

test("alternating ping and mobile requests use their own database salt", async t => {
  const main = database(), mobile = database();
  const day = new Date().toISOString().slice(0, 10), address = "192.0.2.152";
  seed(main, day, "ping-salt");
  seed(mobile, day, "translation-salt");
  const env = { DB: main.DB, MOBILE_DB: mobile.DB, MOBILE_API: "on",
    MOBILE_TRANSLATION_PROVIDER: "desktop-google", MOBILE_TRANSLATION_DAILY_CHARS: "1000" };
  t.mock.method(globalThis, "fetch", async () => Response.json(["Xin chào"]));
  for (let i = 0; i < 2; i++) {
    for (const [path, body] of [
      ["/ping", { kind: "app", id: String(i).repeat(32), version: "0.1.44", os: "windows" }],
      ["/v1/mobile/translate", { items: ["Hello"], source: "en", target: "vi" }],
    ]) {
      const response = await worker.fetch(new Request(`https://worker.example${path}`, {
        method: "POST", headers: { "cf-connecting-ip": address }, body: JSON.stringify(body),
      }), env);
      assert.equal(response.status, 200, await response.text());
    }
  }
  assert.equal(main.sqlite.prepare("SELECT sender FROM senders").get().sender,
    (await sha256(`ping-salt|${address}`)).slice(0, 24));
  assert.equal(mobile.sqlite.prepare("SELECT bucket FROM mobile_translation_usage WHERE bucket != 'total'").get().bucket,
    (await sha256(`translation-salt|${address}`)).slice(0, 24));
  for (const db of [main, mobile]) {
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM salts WHERE day < ?").get(day).n, 0);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM senders WHERE day < ?").get(day).n, 0);
  }
});
