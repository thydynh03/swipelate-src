import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

function mountExtension(url = "https://www.youtube.com/watch?v=AAA") {
  const dom = new JSDOM(
    `<div id="movie_player"><video></video><div class="ytp-right-controls"><button class="ytp-subtitles-button" aria-pressed="false"></button></div></div>`,
    { url, runScripts: "outside-only" },
  );
  const { window } = dom;
  const intervals = [];
  const timeouts = new Map();
  let nextTimer = 1;
  const fetches = [];

  window.fetch = async (input) => {
    const reqUrl = typeof input === "string" ? input : input.href ?? input.url;
    fetches.push(reqUrl);
    const parsed = new URL(reqUrl, "https://www.youtube.com");
    const tlang = parsed.searchParams.get("tlang");
    const text = tlang === "ja" ? "こんにちは" : tlang === "vi" ? "Xin chào" : "Hello";
    return {
      json: async () => ({
        events: [{ tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: text }] }],
      }),
    };
  };
  window.setInterval = (fn, ms) => {
    intervals.push({ fn, ms });
    return intervals.length;
  };
  window.setTimeout = (fn, ms) => {
    const id = nextTimer++;
    timeouts.set(id, { fn, ms });
    return id;
  };
  window.clearTimeout = (id) => {
    timeouts.delete(id);
  };
  Object.defineProperty(window.document.querySelector("video"), "readyState", { value: 4, configurable: true });
  Object.defineProperty(window.document.querySelector("video"), "currentTime", { value: 1, writable: true });

  window.eval(SCRIPT);

  return { dom, window, intervals, timeouts, fetches };
}

test("ignores cross-origin and non-/api/timedtext URLs", async () => {
  const { window, fetches } = mountExtension();
  const initialCount = fetches.length;

  await window.fetch("https://evil.example/api/timedtext?v=AAA&lang=en");
  await window.fetch("https://www.youtube.com/other/api/timedtext?v=AAA&lang=en");
  assert.equal(fetches.length - initialCount, 2);
  assert.equal(fetches.some((u) => u.includes("qt_translated=1")), false);

  await window.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetches.some((u) => u.includes("tlang=vi") && u.includes("qt_translated=1")), true);
});

test("resets asked, subtitle box, and pending timer on yt-navigate-start so returning to video A reloads", async () => {
  const { window, intervals, timeouts } = mountExtension("https://www.youtube.com/watch?v=AAA");
  const btn = window.document.querySelector(".ytp-subtitles-button");
  let clicks = 0;
  btn.addEventListener("click", () => {
    clicks += 1;
    btn.setAttribute("aria-pressed", btn.getAttribute("aria-pressed") === "true" ? "false" : "true");
  });

  const requestCaptions = intervals.find((i) => i.ms === 1000).fn;
  const tick = intervals.find((i) => i.ms === 100).fn;

  btn.setAttribute("aria-pressed", "true");
  requestCaptions();
  assert.equal(clicks, 1);
  assert.equal(timeouts.size, 1);

  // Render a visible cue before navigation so we verify the existing box gets hidden.
  await window.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
  await new Promise((r) => setTimeout(r, 15));
  tick();
  const visibleBox = window.document.querySelector("#qt-subtitle");
  assert.ok(visibleBox, "subtitle box rendered before navigation");
  assert.equal(visibleBox.style.display, "block");

  window.document.dispatchEvent(new window.Event("yt-navigate-start"));
  assert.equal(timeouts.size, 0);
  tick();
  assert.equal(visibleBox.style.display, "none", "existing box hidden after navigation");

  btn.setAttribute("aria-pressed", "false");
  requestCaptions();
  assert.equal(clicks, 2);
});

test("switches target language and bilingual mode live without page reload", async () => {
  const { window, intervals, fetches } = mountExtension("https://www.youtube.com/watch?v=BBB");
  const tick = intervals.find((i) => i.ms === 100).fn;

  // Initial English video -> Vietnamese single line
  await window.fetch("https://www.youtube.com/api/timedtext?v=BBB&lang=en");
  await new Promise((r) => setTimeout(r, 15));
  tick();
  const box = window.document.querySelector("#qt-subtitle");
  assert.ok(box);
  assert.equal(box.style.display, "block");
  assert.equal(box.querySelector(".qt-sub-trans").textContent, "Xin chào");
  assert.equal(box.querySelector(".qt-sub-orig").style.display, "none");

  // Switch live to Japanese + bilingual via postMessage (same origin)
  window.dispatchEvent(
    new window.MessageEvent("message", {
      source: window,
      origin: "https://www.youtube.com",
      data: { type: "SWIPELATE_YT_CONFIG", config: { enabled: true, target: "ja", bilingual: true } },
    }),
  );
  await new Promise((r) => setTimeout(r, 20));
  tick();
  assert.equal(fetches.some((u) => u.includes("tlang=ja")), true);
  assert.equal(box.querySelector(".qt-sub-orig").style.display, "block");
  assert.equal(box.querySelector(".qt-sub-orig").textContent, "Hello");
  assert.equal(box.querySelector(".qt-sub-trans").textContent, "こんにちは");

  // Disable hides box immediately
  window.dispatchEvent(
    new window.MessageEvent("message", {
      source: window,
      origin: "https://www.youtube.com",
      data: { type: "SWIPELATE_YT_CONFIG", config: { enabled: false, target: "ja", bilingual: true } },
    }),
  );
  tick();
  assert.equal(box.style.display, "none");
});
