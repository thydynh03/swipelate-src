import assert from "node:assert/strict";
import test from "node:test";
import { act, component, mount, type } from "./ui-test-helpers.mjs";

const Vocab = (await component("Vocab")).default;

const SAMPLE_CARDS = [
  { front: "apple", back: "quả táo", detail: "noun: fruit", from: "en", to: "vi", at: 1700000000 },
  { front: "orange", back: "quả cam", detail: "", from: "en", to: "vi", at: 1700000010 },
];

test("Vocab lists cards, filters search, requires 2-step confirmation for bulk clear, and reloads on vocab-changed", async () => {
  let cards = [...SAMPLE_CARDS];
  const calls = [];
  const listeners = new Map();
  globalThis.translations = null;
  globalThis.listenMock = async (event, cb) => {
    listeners.set(event, cb);
    return () => listeners.delete(event);
  };
  globalThis.invokeMock = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "vocab_list") return [...cards];
    if (cmd === "vocab_clear_matches") {
      const q = args.query.toLowerCase();
      const before = cards.length;
      cards = cards.filter((c) => !c.front.toLowerCase().includes(q) && !c.back.toLowerCase().includes(q));
      return before - cards.length;
    }
    if (cmd === "copy_text") return null;
    return null;
  };

  const view = await mount(Vocab, { lang: "en" });
  assert.equal(view.container.querySelectorAll("ul.history li").length, 2);

  // Filter to "apple"
  const search = view.container.querySelector('input[type="search"]');
  await type(search, "apple");
  assert.equal(view.container.querySelectorAll("ul.history li").length, 1);
  assert.match(view.container.textContent, /quả táo/);

  // Bulk delete button requires 2 clicks (confirmation step from #176)
  const clearBtn = view.container.querySelector("button.danger");
  assert.ok(clearBtn, "bulk clear button visible when searching");
  await act(async () => clearBtn.click());
  assert.equal(
    calls.filter((c) => c.cmd === "vocab_clear_matches").length,
    0,
    "first click must only arm confirmation",
  );
  assert.match(clearBtn.textContent, /Click again to confirm/);

  await act(async () => clearBtn.click());
  assert.equal(calls.filter((c) => c.cmd === "vocab_clear_matches").length, 1);
  assert.equal(view.container.querySelectorAll("ul.history li").length, 1);
  assert.match(view.container.textContent, /quả cam/);

  // Generate QR code & copy deck link (async CompressionStream resolves on a microtask/timer)
  const qrBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent.includes("phone"));
  assert.ok(qrBtn);
  await act(async () => {
    qrBtn.click();
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(view.container.querySelector(".qr svg"), "QR SVG should be rendered");

  const copyBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent.includes("Copy link"));
  await act(async () => {
    copyBtn.click();
    await new Promise((r) => setTimeout(r, 40));
  });
  const copyCall = calls.find((c) => c.cmd === "copy_text");
  assert.ok(copyCall);
  assert.ok(copyCall.args.text.startsWith("https://swipelate.com/learn.html#d="));
  assert.equal(copyCall.args.internal, true);

  // Live reload when backend emits vocab-changed (#175)
  cards.unshift({ front: "banana", back: "quả chuối", detail: "", from: "en", to: "vi", at: 1700000020 });
  await act(async () => listeners.get("vocab-changed")?.({}));
  assert.equal(view.container.querySelectorAll("ul.history li").length, 2);
  assert.match(view.container.textContent, /quả chuối/);

  await view.close();
});
