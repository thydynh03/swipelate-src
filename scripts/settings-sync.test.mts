import assert from "node:assert/strict";
import test from "node:test";
import { createSettingsSync } from "../src/settingsSync.ts";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};

test("serializes partial and complete key saves, merging later unrelated edits", async () => {
  let disk = { key: "old", theme: "light" };
  const first = deferred<void>();
  const writes: typeof disk[] = [];
  const sync = createSettingsSync(async () => ({ ...disk }), async (value) => {
    writes.push(value);
    if (writes.length === 1) await first.promise;
    disk = value;
  }, () => {});
  await sync.refresh();
  const a = sync.update({ key: "partial" });
  const b = sync.update({ key: "complete" });
  const c = sync.update({ theme: "dark" });
  await Promise.resolve();
  assert.equal(writes.length, 1);
  first.resolve();
  await Promise.all([a, b, c]);
  assert.deepEqual(disk, { key: "complete", theme: "dark" });
  assert.deepEqual(writes.map((x) => x.key), ["partial", "complete", "complete"]);
});

test("stale settings reads cannot replace a newer key", async () => {
  const stale = deferred<{ key: string }>();
  let reads = 0;
  let current = "";
  const sync = createSettingsSync(() => ++reads === 2 ? stale.promise : Promise.resolve({ key: reads === 1 ? "old" : "new" }),
    async () => {}, (value) => { current = value.key; });
  await sync.refresh();
  const loading = sync.refresh();
  await sync.update({ key: "new" });
  stale.resolve({ key: "partial" });
  await loading;
  assert.equal(current, "new");
});

test("a failed write does not prevent a newer key from saving", async () => {
  let attempts = 0;
  let disk = { key: "old" };
  const sync = createSettingsSync(async () => disk, async (value) => {
    if (++attempts === 1) throw new Error("write failed");
    disk = value;
  }, () => {});
  await sync.refresh();
  const failed = sync.update({ key: "partial" });
  const saved = sync.update({ key: "complete" });
  await assert.rejects(failed, /write failed/);
  await saved;
  assert.equal(disk.key, "complete");
});

test("queued edits send patches so concurrent tray changes survive", async () => {
  let disk = { key: "old", auto: true };
  const gate = deferred<void>();
  let count = 0;
  const sync = createSettingsSync(async () => ({ ...disk }), async (_snapshot, patch) => {
    if (++count === 1) await gate.promise;
    disk = { ...disk, ...patch };
  }, () => {});
  await sync.refresh();
  const a = sync.update({ key: "first" });
  const b = sync.update({ key: "last" });
  disk.auto = false;
  await sync.refresh();
  gate.resolve();
  await Promise.all([a, b]);
  assert.deepEqual(disk, { key: "last", auto: false });
});
