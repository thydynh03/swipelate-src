import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
function setup() {
  const dom = new JSDOM(read("stats.html"), { url: "https://swipelate.test/stats.html", runScripts: "outside-only" });
  const w = dom.window;
  w.QT_STATS_URL = "https://worker.test";
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  let signouts = 0;
  w.SwipelateAdmin = { headers: () => ({ Authorization: "Bearer admin-test-token" }), signOut: () => signouts++ };
  const responses = { store: { configured: true, total: 1234, last30: 56, daily: [] }, github: { downloads_total: 7890 }, storeStatus: 200, githubStatus: 200 };
  const calls = [];
  w.fetch = async (url, options) => {
    calls.push({ url, options });
    let data = [], status = 200;
    if (url.includes("/admin/store-stats")) { data = responses.store; status = responses.storeStatus; }
    else if (url.includes("/admin/releases")) { data = responses.github; status = responses.githubStatus; }
    else if (url.includes("/stats?")) { status = 503; }
    return { ok: status === 200, status, json: async () => data };
  };
  w.eval(read("assets/theme-i18n.js"));
  w.eval(read("assets/admin-i18n.js"));
  w.eval(read("assets/stats.js"));
  return { dom, w, responses, calls, signouts: () => signouts, el: id => w.document.getElementById(id) };
}

test("acquisition tiles remain visible when telemetry fails and use authenticated admin totals", async () => {
  const x = setup();
  try {
    await x.w.statsLoad();
    assert.equal(x.el("store-total").textContent, "1.234");
    assert.equal(x.el("store-30").textContent, "56");
    assert.equal(x.el("github-total").textContent, "7.890");
    assert.ok(x.el("acquisition-tiles").closest('section[aria-labelledby="h-users"]'));
    assert.equal(x.el("acquisition-tiles").closest("#users-live"), null);
    assert.equal(x.el("acquisition-tiles").getAttribute("aria-busy"), "false");
    for (const call of x.calls.filter(call => call.url.includes("/admin/"))) {
      assert.equal(call.options.headers.Authorization, "Bearer admin-test-token");
      assert.equal(call.options.cache, "no-store");
    }
    // Real zero counts are displayed as zero, not disconnected.
    x.responses.store = { configured: true, total: 0, last30: 0 };
    x.responses.github = { downloads_total: 0 };
    await x.w.statsLoad();
    assert.equal(x.el("store-total").textContent, "0");
    assert.equal(x.el("github-total").textContent, "0");
  } finally { x.dom.window.close(); }
});

test("not configured status and tooltip translate VI/EN/VI without showing zero", async () => {
  const x = setup();
  try {
    x.responses.store = { configured: false };
    for (const [lang, status, label, tooltip] of [
      ["vi", "Chưa kết nối", "Tải từ Microsoft Store", "Chủ dự án"],
      ["en", "Not connected", "Microsoft Store acquisitions", "The owner"],
      ["vi", "Chưa kết nối", "Tải từ Microsoft Store", "Chủ dự án"],
    ]) {
      x.w.SwipelateI18n.setLanguage(lang);
      await x.w.statsLoad();
      for (const id of ["store-total", "store-30"]) {
        assert.equal(x.el(id).textContent, status);
        assert.ok(x.el(id).title.startsWith(tooltip));
        assert.ok(x.el(id).classList.contains("value-status"));
      }
      assert.equal(x.el("store-total").previousElementSibling.textContent, label);
      assert.ok(!x.el("github-total").classList.contains("value-status"));
    }
  } finally { x.dom.window.close(); }
});

test("independent failures clear stale totals, recover on refresh and sign out on 401", async () => {
  const x = setup();
  try {
    await x.w.statsLoad();
    x.responses.storeStatus = 502;
    await x.w.statsLoad();
    assert.equal(x.el("store-total").textContent, "Không tải được");
    assert.equal(x.el("github-total").textContent, "7.890");
    x.responses.storeStatus = 200;
    x.responses.github = { releases: [], error: "GitHub unavailable" };
    await x.w.statsLoad();
    assert.equal(x.el("store-total").textContent, "1.234");
    assert.equal(x.el("store-total").title, "");
    assert.equal(x.el("github-total").textContent, "Không tải được");
    x.w.SwipelateI18n.setLanguage("en");
    await x.w.statsLoad();
    assert.equal(x.el("github-total").textContent, "Unavailable");
    assert.match(x.el("github-total").title, /Refresh/);
    x.responses.storeStatus = 401;
    await x.w.statsLoad();
    assert.equal(x.signouts(), 1);
    assert.equal(x.el("store-total").textContent, "Unavailable");
  } finally { x.dom.window.close(); }
});

test("downloads chart and #github-total share authenticated /admin/releases without calling api.github.com", async () => {
  const x = setup();
  try {
    x.responses.github = {
      downloads_total: 42,
      downloads: [
        { tag_name: "v0.1.43", published_at: "2026-11-20T00:00:00Z", html_url: "https://example.test/43", win: 10, mac: 2 },
        { tag_name: "v0.1.44", published_at: "2026-12-01T00:00:00Z", html_url: "https://example.test/44", win: 25, mac: 5 },
      ],
    };
    await x.w.statsLoad();
    assert.equal(x.el("github-total").textContent, "42");
    assert.equal(x.el("dl-tiles").querySelector('[data-k="total"]').textContent, "42");
    assert.equal(x.calls.filter(c => String(c.url).includes("api.github.com")).length, 0);
    const releaseCalls = x.calls.filter(c => String(c.url).includes("/admin/releases"));
    assert.equal(releaseCalls.length, 1);
    assert.equal(releaseCalls[0].options.headers.Authorization, "Bearer admin-test-token");
  } finally { x.dom.window.close(); }
});
