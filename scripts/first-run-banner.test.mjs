import assert from "node:assert/strict";
import test from "node:test";
import { act, component, mount } from "./ui-test-helpers.mjs";

const { FirstRunOfflineBanner, OFFLINE_PROMPT_DISMISSED_KEY } = await component("FirstRunOfflineBanner");

const UNINSTALLED = [
  { id: "en-vi", from: "en", to: "vi", size_mb: 107, installed: false },
  { id: "vi-en", from: "vi", to: "en", size_mb: 107, installed: false },
  { id: "ocr-vi", from: "ocr", to: "vi", size_mb: 147, installed: false },
];

test("FirstRunOfflineBanner suggests en-vi/vi-en + VietOCR on Windows VI, downloads on click, and hides after Later", async () => {
  localStorage.removeItem(OFFLINE_PROMPT_DISMISSED_KEY);
  globalThis.translations = null;
  const downloaded = [];
  globalThis.listenMock = async () => () => {};
  globalThis.invokeMock = async (cmd, args) => {
    if (cmd === "offline_models") return UNINSTALLED;
    if (cmd === "offline_download") {
      downloaded.push(args.id);
      return null;
    }
    return null;
  };

  const view = await mount(FirstRunOfflineBanner, { appLang: "vi", isWindows: true });
  assert.ok(view.container.querySelector(".offline-banner"), "banner shown on first run");
  const checkbox = view.container.querySelector('input[type="checkbox"]');
  assert.ok(checkbox && checkbox.checked, "VietOCR offered and checked on Windows + VI");

  const dlBtn = view.container.querySelector("button.primary");
  await act(async () => dlBtn.click());
  assert.deepEqual(downloaded, ["en-vi", "vi-en", "ocr-vi"]);

  // Clicking Later persists dismissal and removes banner.
  const laterBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent === "Để sau");
  assert.ok(laterBtn);
  await act(async () => laterBtn.click());
  assert.equal(view.container.querySelector(".offline-banner"), null);
  assert.equal(localStorage.getItem(OFFLINE_PROMPT_DISMISSED_KEY), "1");
  await view.close();

  // Remounting stays hidden once dismissed.
  const again = await mount(FirstRunOfflineBanner, { appLang: "vi", isWindows: true });
  assert.equal(again.container.querySelector(".offline-banner"), null);
  await again.close();
});

test("FirstRunOfflineBanner omits VietOCR in EN mode and hides when models are already installed", async () => {
  localStorage.removeItem(OFFLINE_PROMPT_DISMISSED_KEY);
  globalThis.translations = null;
  globalThis.listenMock = async () => () => {};
  globalThis.invokeMock = async (cmd) => (cmd === "offline_models" ? UNINSTALLED : null);

  const enView = await mount(FirstRunOfflineBanner, { appLang: "en", isWindows: true });
  assert.ok(enView.container.querySelector(".offline-banner"));
  assert.equal(enView.container.querySelector('input[type="checkbox"]'), null, "VietOCR checkbox omitted in EN mode");
  await enView.close();

  globalThis.invokeMock = async (cmd) =>
    cmd === "offline_models" ? UNINSTALLED.map((m) => ({ ...m, installed: true })) : null;
  const installedView = await mount(FirstRunOfflineBanner, { appLang: "vi", isWindows: true });
  assert.equal(installedView.container.querySelector(".offline-banner"), null);
  await installedView.close();
});
