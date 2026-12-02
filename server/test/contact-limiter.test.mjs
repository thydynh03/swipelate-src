import assert from "node:assert/strict";
import { test } from "node:test";
import { contact } from "../src/contact.js";

test("binding limiter rejects before reading any body and uses header language", async t => {
  for (const [index, language, expected] of [[1, "en-US,en;q=0.9", /Try again/], [2, "vi", /một phút/], [3, "", /một phút/]]) {
    const request = new Request("https://test.local/contact", { method: "POST",
      headers: { "cf-connecting-ip": `192.0.2.${index}`, "accept-language": language },
      body: JSON.stringify({ lang: language === "vi" ? "en" : "vi" }),
    });
    const read = t.mock.method(request, "text", () => { throw new Error("body must not be read"); });
    const response = await contact(request, { CONTACT_LIMITER: { limit: async () => ({ success: false }) } });
    assert.equal(response.status, 429);
    assert.match((await response.json()).error, expected);
    assert.equal(read.mock.callCount(), 0);
  }
});

test("malformed requests consume the local limiter before body parsing", async t => {
  const headers = { "cf-connecting-ip": "192.0.2.44", "accept-language": "en" };
  for (let i = 0; i < 3; i++) {
    const response = await contact(new Request("https://test.local/contact", { method: "POST", headers, body: "{" }), {});
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "Invalid request.");
  }
  const request = new Request("https://test.local/contact", { method: "POST", headers, body: "{" });
  const read = t.mock.method(request, "text", () => { throw new Error("body must not be read"); });
  const response = await contact(request, {});
  assert.equal(response.status, 429);
  assert.match((await response.json()).error, /Try again/);
  assert.equal(read.mock.callCount(), 0);
});
