import assert from "node:assert/strict";
import test from "node:test";
import { act, component, mount } from "./ui-test-helpers.mjs";

const { default: Settings } = await component("Settings");
const STORE_URL = "ms-windows-store://pdp/?ProductId=9NWX2CTRQ2RX";

for (const lang of ["vi", "en"]) {
  for (const store of [true, false]) {
    test(`About: ${store ? "Store" : "standalone"} build in ${lang}`, async () => {
      globalThis.translations = null;
      const calls = [];
      const opened = [];
      globalThis.invokeMock = async (cmd) => {
        calls.push(cmd);
        if (cmd === "get_settings") return {
          app_language: lang, theme: "light", profiles: [], excluded_apps: [],
          check_updates: true, send_computer_name: false,
        };
        if (cmd === "updated_from") return "0.1.43";
        if (cmd === "store_build") return store;
        if (cmd === "device_id") return "test-device";
        if (cmd === "update_check") return { available: false, current: "0.1.44" };
        return null;
      };
      globalThis.openUrlMock = async (url) => { opened.push(url); };
      const view = await mount(Settings);
      try {
        const label = lang === "vi" ? "Mở Microsoft Store" : "Open Microsoft Store";
        const button = [...view.container.querySelectorAll("button")].find(b => b.textContent === label);
        assert.equal(Boolean(button), store);
        assert.equal(calls.includes("update_check"), !store);
        assert.equal(calls.includes("update_latest"), !store);
        if (store) {
          assert.match(view.container.textContent, lang === "vi" ? /Store tự cập nhật/ : /updates are managed by the Store/);
          await act(async () => button.click());
          assert.deepEqual(opened, [STORE_URL]);
          globalThis.openUrlMock = async () => { throw new Error("Store unavailable"); };
          await act(async () => button.click());
          assert.match(view.container.querySelector('.update [role="status"]').textContent,
            lang === "vi" ? /Không mở được Microsoft Store/ : /Could not open Microsoft Store/);
          globalThis.openUrlMock = async () => {};
          await act(async () => button.click());
          assert.equal(view.container.querySelector('.update [role="status"]'), null);
        }
      } finally {
        await view.close();
        delete globalThis.invokeMock;
        delete globalThis.openUrlMock;
      }
    });
  }
}
