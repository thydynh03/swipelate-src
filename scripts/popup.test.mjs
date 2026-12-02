import assert from "node:assert/strict";
import test from "node:test";
import { act, component, mount } from "./ui-test-helpers.mjs";

const Popup = (await component("Popup")).default;

function setupPopupMocks(initialState) {
  const calls = [];
  const listeners = new Map();
  globalThis.translations = null;
  globalThis.listenMock = async (event, cb) => {
    listeners.set(event, cb);
    return () => listeners.delete(event);
  };
  globalThis.invokeMock = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "popup_state") return initialState;
    if (cmd === "get_settings") return { app_language: "en", popup_font_size: 14, popup_opacity: 100 };
    if (cmd === "vocab_has") return false;
    return null;
  };
  return {
    calls,
    emit: async (event, payload) => {
      const cb = listeners.get(event);
      if (cb) await act(async () => cb({ payload }));
    },
  };
}

test("Popup renders translation, handles word lookup and rapid double-click Back without crashing", async () => {
  const { calls, emit } = setupPopupMocks({
    mode: "result",
    source: "Good morning",
    result: {
      text: "Chào buổi sáng",
      from: "en",
      to: "vi",
      engine: "google",
      phonetic: null,
      dict: [],
      definitions: [],
      note: null,
      context: null,
      rich: null,
    },
  });

  const view = await mount(Popup, {});
  assert.match(view.container.textContent, /Chào buổi sáng/);

  // Click the word "morning" inside the source text to trigger popup_lookup.
  const wordButtons = [...view.container.querySelectorAll(".word")];
  assert.ok(wordButtons.length >= 2, "expected clickable words");
  await act(async () => wordButtons[1].click());

  const lookupCall = calls.find((c) => c.cmd === "popup_lookup" && !c.args?.back);
  assert.ok(lookupCall, "clicking a word invokes popup_lookup");
  assert.equal(lookupCall.args.text, "morning");

  // Back button is now visible; double-click rapidly in the same tick without throwing TypeError.
  const backBtn = view.container.querySelector('button[aria-label="Back"]');
  assert.ok(backBtn, "back button should be rendered");
  await act(async () => {
    backBtn.click();
    backBtn.click();
  });

  const backCalls = calls.filter((c) => c.cmd === "popup_lookup" && c.args?.back === true);
  assert.equal(backCalls.length, 1, "rapid double-click on Back must only pop once and never crash");

  // Subsequent state update renders cleanly.
  await emit("popup-state", {
    mode: "result",
    source: "Good morning",
    result: { text: "Chào buổi sáng", from: "en", to: "vi", engine: "google", dict: [], definitions: [] },
  });
  assert.match(view.container.textContent, /Chào buổi sáng/);
  await view.close();
});

test("Popup bookmark and pin buttons expose accurate aria-pressed state", async () => {
  const { calls } = setupPopupMocks({
    mode: "result",
    source: "hello",
    result: {
      text: "xin chào",
      from: "en",
      to: "vi",
      engine: "google",
      dict: [],
      definitions: [],
    },
  });

  const view = await mount(Popup, {});
  const pinBtn = view.container.querySelector('button[aria-label="Pin popup"]');
  assert.ok(pinBtn);
  assert.equal(pinBtn.getAttribute("aria-pressed"), "false");
  await act(async () => pinBtn.click());
  assert.equal(pinBtn.getAttribute("aria-pressed"), "true");
  assert.ok(calls.some((c) => c.cmd === "popup_pin" && c.args?.pinned === true));

  const saveBtn = view.container.querySelector('button[aria-label="Save to vocabulary"]');
  assert.ok(saveBtn);
  assert.equal(saveBtn.getAttribute("aria-pressed"), "false");
  await act(async () => saveBtn.click());
  assert.ok(calls.some((c) => c.cmd === "vocab_add"));
  const savedBtn = view.container.querySelector('button[aria-label="Remove from vocabulary"]');
  assert.ok(savedBtn);
  assert.equal(savedBtn.getAttribute("aria-pressed"), "true");

  await view.close();
});
