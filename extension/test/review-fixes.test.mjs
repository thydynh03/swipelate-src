import assert from "node:assert/strict";
import test from "node:test";

await import("../timeline.js");
await import("../learning.js");
await import("../settings.js");
await import("../shortcuts.js");
await import("../background.js");
const { learning, settings, shortcuts } = globalThis.SwipelateExt;
const background = globalThis.SwipelateExt.background;

const cues = [
  { id: "a", start: 0, end: 1000, text: "one" },
  { id: "b", start: 1000, end: 2000, text: "two" },
];

// Like a browser: `seeking` fires after the assignment, not during it.
class AsyncVideo extends EventTarget {
  paused = false;
  ended = false;
  playbackRate = 1;
  time = 0;
  get currentTime() { return this.time; }
  set currentTime(v) {
    this.time = v;
    queueMicrotask(() => this.dispatchEvent(new Event("seeking")));
  }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
}
const settle = () => new Promise((r) => setTimeout(r, 5));

test("cue loop survives its own asynchronous seek but stops when the viewer seeks", async () => {
  const video = new AsyncVideo();
  const ctrl = new learning.LearningController({ cues, video, loopCue: true, document: null });
  ctrl.onTick(500);
  video.time = 0.99;
  ctrl.onTick();
  await settle();
  assert.equal(video.currentTime, 0);
  assert.equal(ctrl.loopCue, true);
  video.currentTime = 1.5;
  await settle();
  assert.equal(ctrl.loopCue, false);
});

function area(data = {}) {
  return {
    data,
    async get(keys) {
      await settle();
      return Object.fromEntries([].concat(keys).filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
    },
    async set(items) { await settle(); Object.assign(data, structuredClone(items)); },
    async remove(k) { delete data[k]; },
  };
}

test("settings synced from another browser are restored", async () => {
  const remote = settings.sanitizeForSync(settings.applyPatchWithRevs({}, { target: "ja" }, { now: 1000 }));
  const local = area();
  const handler = background.createBackgroundHandler({
    storage: { local, sync: area({ [settings.SYNC_STORAGE_KEY]: remote }) },
    settingsMod: settings,
  });
  const res = await handler.loadSafeConfig(1);
  assert.equal(res.config.target, "ja");
});

test("two quick settings changes are both kept", async () => {
  const local = area();
  const handler = background.createBackgroundHandler({ storage: { local }, settingsMod: settings });
  await Promise.all([
    handler.updateSettings({ target: "ko" }, 1),
    handler.updateSettings({ bilingual: true }, 1),
  ]);
  const { config } = await handler.loadSafeConfig(1);
  assert.equal(config.target, "ko");
  assert.equal(config.bilingual, true);
});

test("shortcut defaults agree, old clashing defaults migrate, digits work with Shift", () => {
  const saved = settings.normalizeSettings({ learning: { shortcuts: { replayCue: "R", saveWord: "Alt+9" } } });
  assert.equal(saved.learning.shortcuts.replayCue, shortcuts.DEFAULT_SHORTCUTS.replayCue);
  assert.equal(saved.learning.shortcuts.saveWord, "Alt+9");
  assert.equal(shortcuts.normalizeShortcut("Ctrl+S+P"), "");
  assert.equal(
    shortcuts.eventToShortcut({ key: "!", code: "Digit1", ctrlKey: true, shiftKey: true }),
    shortcuts.normalizeShortcut("Ctrl+Shift+1"),
  );
});
