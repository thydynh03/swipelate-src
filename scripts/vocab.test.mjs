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

  // Generate QR code & copy deck link (async CompressionStream + QR generation)
  const waitFor = async (predicate, timeoutMs = 2000) => {
    const start = Date.now();
    while (!predicate() && Date.now() - start < timeoutMs) {
      await act(async () => new Promise((r) => setTimeout(r, 25)));
    }
  };
  const qrBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent.includes("phone"));
  assert.ok(qrBtn);
  await act(async () => qrBtn.click());
  await waitFor(() => view.container.querySelector(".qr svg"));
  assert.ok(view.container.querySelector(".qr svg"), "QR SVG should be rendered");

  const copyBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent.includes("Copy link"));
  await act(async () => copyBtn.click());
  await waitFor(() => calls.some((c) => c.cmd === "copy_text"));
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

test("Vocab supports Study mode (flip + SM-2 grade), Quiz mode, and Sync button (#199)", async () => {
  const cards = [
    { front: "apple", back: "quả táo", detail: "noun: fruit", from: "en", to: "vi", at: 1700000000, created_at: 1700000000000 },
    { front: "orange", back: "quả cam", detail: "", from: "en", to: "vi", at: 1700000010, created_at: 1700000010000 },
  ];
  const calls = [];
  globalThis.translations = null;
  globalThis.listenMock = async () => () => {};
  globalThis.invokeMock = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "vocab_list") return [...cards];
    if (cmd === "vocab_stats") {
      const baseMs = Date.parse("2026-12-02T12:00:00Z");
      const history = Array.from({ length: 30 }, (_, i) => ({
        day: new Date(baseMs - (29 - i) * 86400000).toISOString().slice(0, 10),
        reviewed: i === 29 ? 4 : i === 28 ? 6 : 0,
        correct: i === 29 ? 4 : i === 28 ? 5 : 0,
        new_learned: i === 29 ? 1 : 0,
      }));
      return {
        total: cards.length,
        new_count: cards.length,
        due_count: 1,
        learning_count: 1,
        mastered_count: 1,
        streak_current: 3,
        streak_longest: 5,
        retention_7d: 90,
        retention_30d: 85,
        today: { day: "2026-12-02", reviewed: 4, correct: 4, new_learned: 1 },
        history,
        last_sync_at: 0,
        pending_dirty: 2,
        signed_in: true,
      };
    }
    if (cmd === "vocab_review") {
      const card = cards.find((c) => c.front === args.front);
      return { ...card, srs: { algo: "sm2", reps: 1, ivl: 1, ease: 2.5, due: Date.now() + 86400000, lapses: 0, last_reviewed_at: Date.now() } };
    }
    if (cmd === "vocab_record_quiz") return null;
    if (cmd === "vocab_sync") return { synced_at: Date.now(), pushed: 2, pulled: 1 };
    return null;
  };

  const view = await mount(Vocab, { lang: "en" });
  assert.match(view.container.textContent, /3d/, "shows streak");
  assert.match(view.container.textContent, /2 pending/, "shows pending count");
  assert.equal(view.container.querySelectorAll(".vocab-chart-svg rect").length, 30, "30-day SVG chart renders 30 bars");
  assert.match(view.container.textContent, /90% \/ 85%/, "shows 7d / 30d retention");
  assert.match(view.container.textContent, /1 \/ 1/, "shows learning / mastered counts");

  // Trigger Sync now
  const syncBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent.includes("Sync now"));
  assert.ok(syncBtn && !syncBtn.disabled);
  await act(async () => syncBtn.click());
  assert.equal(calls.filter((c) => c.cmd === "vocab_sync").length, 1);
  assert.match(view.container.textContent, /Synced \(2 pushed, 1 pulled\)/);

  // Switch to Study mode
  const studyTab = [...view.container.querySelectorAll('[role="tab"]')].find((b) => b.textContent.includes("Study"));
  assert.ok(studyTab);
  await act(async () => studyTab.click());
  const flashBtn = view.container.querySelector(".flashcard-btn");
  assert.ok(flashBtn, "flashcard rendered");
  assert.equal(view.container.querySelector(".flashcard-grades"), null, "grades hidden before flip");

  // Flip via click, then grade "Good" (2)
  await act(async () => flashBtn.click());
  const goodBtn = view.container.querySelector('.flashcard-grades button[data-grade="2"]');
  assert.ok(goodBtn, "grade buttons visible after flip");
  await act(async () => goodBtn.click());
  const reviewCall = calls.find((c) => c.cmd === "vocab_review");
  assert.ok(reviewCall);
  assert.equal(reviewCall.args.grade, 2);

  // Switch to Quiz mode and answer first question
  const quizTab = [...view.container.querySelectorAll('[role="tab"]')].find((b) => b.textContent.includes("Quiz"));
  assert.ok(quizTab);
  await act(async () => quizTab.click());
  const opts = view.container.querySelectorAll(".quiz-option");
  assert.equal(opts.length, 2);
  await act(async () => opts[0].click());
  assert.equal(calls.filter((c) => c.cmd === "vocab_record_quiz").length, 1);

  await view.close();
});
