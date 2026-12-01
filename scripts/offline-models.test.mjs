import assert from "node:assert/strict";
import test from "node:test";
import { act, component, mount } from "./ui-test-helpers.mjs";
test("a late download snapshot cannot resurrect failure; rejected starts can retry", async () => {
  let progress;
  let resolveSnapshot;
  let starts = 0;
  globalThis.translations = { offline_title: "Offline", size_approx: () => "1 MB", download_btn: "Download", downloading_start: "Downloading", downloading: () => "Downloading" };
  globalThis.listenMock = async (_, callback) => { progress = callback; return () => {}; };
  globalThis.invokeMock = (name) => {
    if (name === "offline_models") return Promise.resolve([{ id: "en-vi", from: "en", to: "vi", installed: false }]);
    if (name === "offline_downloads") return new Promise((resolve) => { resolveSnapshot = resolve; });
    if (name === "offline_download") { starts++; return Promise.reject(new Error("start failed")); }
  };
  const OfflineModels = (await component("OfflineModels")).default;
  const view = await mount(OfflineModels, {});
  await act(async () => progress({ payload: { id: "en-vi", done: 0, total: 1000, error: "failed", finished: true } }));
  assert.equal(view.container.querySelector(".error").textContent, "failed");
  await act(async () => resolveSnapshot([{ id: "en-vi", done: 2, total: 1000, error: null, finished: false }]));
  assert.equal(view.container.querySelector("button").textContent, "Download");
  await act(async () => view.container.querySelector("button").click());
  await act(async () => view.container.querySelector("button").click());
  assert.equal(starts, 2);
  assert.match(view.container.querySelector(".error").textContent, /start failed/);
  await view.close();
});
