import assert from "node:assert/strict";
import test from "node:test";
import { component } from "./ui-test-helpers.mjs";

const { deckLink, LEARN_URL, qrDeck } = await component("deck.ts");
const { formatHotkey, shortcutFrom } = await component("hotkey.ts");

async function unpackDeckLink(url) {
  const hash = url.slice(`${LEARN_URL}#d=`.length);
  const b64 = hash.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((hash.length + 3) % 4);
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return JSON.parse(await new Response(stream).text());
}

test("deckLink roundtrips cards through deflate-raw base64url", async () => {
  const cards = [
    { front: "serendipity", back: "tình cờ may mắn", detail: "noun", from: "en", to: "vi", at: 1 },
    { front: "ephemeral", back: "phù du", detail: "adj", from: "en", to: "vi", at: 2 },
  ];
  const url = await deckLink(cards, "en");
  assert.ok(url.startsWith(`${LEARN_URL}#d=`));
  const [version, rows] = await unpackDeckLink(url);
  assert.equal(version, 1);
  assert.deepEqual(rows, [
    ["serendipity", "tình cờ may mắn", "noun", "en", "vi"],
    ["ephemeral", "phù du", "adj", "en", "vi"],
  ]);
});

test("qrDeck caps card count to fit QR length limit and outputs SVG", async () => {
  // Deterministic high-entropy text so deflate-raw exceeds QR_LIMIT (1600 chars).
  let seed = 1337;
  const randWord = (len) => {
    let out = "";
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      out += String.fromCharCode(97 + (seed % 26));
    }
    return out;
  };
  const many = Array.from({ length: 120 }, (_, i) => ({
    front: `${randWord(14)}-${i}`,
    back: `${randWord(18)} ${randWord(12)}`,
    detail: randWord(16),
    from: "en",
    to: "vi",
    at: i,
  }));
  const qr = await qrDeck(many, "vi");
  assert.ok(qr.count > 0 && qr.count < many.length, `expected partial fit, got ${qr.count}`);
  assert.ok(qr.url.length <= 1600, `URL exceeded QR limit: ${qr.url.length}`);
  assert.ok(qr.svg.includes("<svg"));
});

test("shortcutFrom requires modifiers and accepts letters, digits, F-keys, and Space", () => {
  const ev = (overrides) => ({
    key: "q",
    code: "KeyQ",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...overrides,
  });

  assert.equal(shortcutFrom(ev({})), null);
  assert.equal(shortcutFrom(ev({ key: "Control", code: "ControlLeft", ctrlKey: true })), null);
  assert.equal(shortcutFrom(ev({ altKey: true, code: "KeyQ", key: "q" })), "Alt+Q");
  assert.equal(shortcutFrom(ev({ ctrlKey: true, shiftKey: true, code: "Digit5", key: "5" })), "Ctrl+Shift+5");
  assert.equal(shortcutFrom(ev({ ctrlKey: true, code: "F12", key: "F12" })), "Ctrl+F12");
  assert.equal(shortcutFrom(ev({ altKey: true, code: "Space", key: " " })), "Alt+Space");
  assert.equal(shortcutFrom(ev({ ctrlKey: true, code: "Tab", key: "Tab" })), null);
});

test("formatHotkey formats Windows and macOS labels accurately", () => {
  assert.equal(formatHotkey("", false), "");
  assert.equal(formatHotkey("Alt+Q", false), "Alt+Q");
  assert.equal(formatHotkey("Alt+Q", true), "⌥ Option + Q");
  assert.equal(formatHotkey("Ctrl+Shift+V", true), "⌃ Control + ⇧ Shift + V");
  assert.equal(formatHotkey("Cmd+Space", true), "⌘ Cmd + Space");
});
