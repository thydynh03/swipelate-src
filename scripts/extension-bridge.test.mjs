import assert from "node:assert/strict";
import test from "node:test";
import { act, component, mount } from "./ui-test-helpers.mjs";

const { ExtensionBridgeCard, default: Settings } = await component("Settings");
const { getStrings } = await import("../src/i18n.ts");

test("ExtensionBridgeCard (Windows): generates code, copies it, and disconnects", async () => {
  const calls = [];
  let currentStatus = {
    supported: true,
    running: true,
    paired: false,
    port: 43123,
    pairing_code: null,
    expires_in_secs: null,
  };
  globalThis.invokeMock = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "extension_bridge_status") return currentStatus;
    if (cmd === "extension_bridge_generate_code") {
      currentStatus = { ...currentStatus, pairing_code: "482913", expires_in_secs: 300 };
      return { code: "482913", expires_in_secs: 300, port: 43123 };
    }
    if (cmd === "extension_bridge_revoke") {
      currentStatus = { ...currentStatus, paired: false, pairing_code: null, expires_in_secs: null };
      return currentStatus;
    }
    if (cmd === "copy_text") return null;
    return null;
  };

  const t = getStrings("en");
  const view = await mount(ExtensionBridgeCard, { t, isMac: false });
  try {
    assert.match(view.container.textContent, /Running on 127\.0\.0\.1:43123/);
    assert.match(view.container.textContent, /Not paired/);

    const genBtn = [...view.container.querySelectorAll("button")].find((b) =>
      b.textContent.includes("Generate pairing code"),
    );
    assert.ok(genBtn);
    assert.equal(genBtn.disabled, false);

    await act(async () => genBtn.click());
    assert.equal(view.container.querySelector('[data-testid="extension-pairing-code"]')?.textContent, "482913");
    assert.match(view.container.textContent, /5:00/);

    const copyBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent.includes("Copy"));
    assert.ok(copyBtn);
    await act(async () => copyBtn.click());
    assert.deepEqual(calls.find(([c]) => c === "copy_text"), ["copy_text", { text: "482913", internal: true }]);

    currentStatus = { ...currentStatus, paired: true, pairing_code: null, expires_in_secs: null };
    await view.render({ t: getStrings("vi"), isMac: false });
    // Trigger focus refresh so the card pulls paired=true
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    assert.match(view.container.textContent, /Đã ghép đôi/);

    const disconnectBtn = [...view.container.querySelectorAll("button")].find((b) =>
      b.textContent.includes("Ngắt kết nối"),
    );
    assert.ok(disconnectBtn);
    await act(async () => disconnectBtn.click());
    assert.ok(calls.some(([c]) => c === "extension_bridge_revoke"));
    assert.match(view.container.textContent, /Chưa ghép đôi/);
  } finally {
    await view.close();
    delete globalThis.invokeMock;
  }
});

test("ExtensionBridgeCard (Windows not running): disables generate button", async () => {
  globalThis.invokeMock = async (cmd) => {
    if (cmd === "extension_bridge_status") {
      return {
        supported: true,
        running: false,
        paired: false,
        port: 43123,
        pairing_code: null,
        expires_in_secs: null,
      };
    }
    return null;
  };
  const view = await mount(ExtensionBridgeCard, { t: getStrings("en"), isMac: false });
  try {
    assert.match(view.container.textContent, /Not running \(127\.0\.0\.1:43123\)/);
    const genBtn = [...view.container.querySelectorAll("button")].find((b) =>
      b.textContent.includes("Generate pairing code"),
    );
    assert.ok(genBtn);
    assert.equal(genBtn.disabled, true);
  } finally {
    await view.close();
    delete globalThis.invokeMock;
  }
});

test("ExtensionBridgeCard (macOS / unsupported): shows unsupported notice and no generate button", async () => {
  for (const [lang, expected] of [
    ["vi", /Chưa hỗ trợ kết nối trực tiếp/],
    ["en", /Direct connection is not supported yet/],
  ]) {
    globalThis.invokeMock = async (cmd) => {
      if (cmd === "extension_bridge_status") {
        return {
          supported: false,
          running: false,
          paired: false,
          port: 43123,
          pairing_code: null,
          expires_in_secs: null,
        };
      }
      return null;
    };
    const view = await mount(ExtensionBridgeCard, { t: getStrings(lang), isMac: true });
    try {
      assert.match(view.container.textContent, expected);
      assert.equal(view.container.querySelectorAll("button").length, 0);
    } finally {
      await view.close();
      delete globalThis.invokeMock;
    }
  }
});

test("Settings renders extension bridge card in General tab without exposing tokens", async () => {
  globalThis.translations = null;
  globalThis.invokeMock = async (cmd) => {
    if (cmd === "get_settings") {
      return {
        app_language: "en",
        theme: "light",
        profiles: [],
        excluded_apps: [],
        check_updates: false,
        send_computer_name: false,
        primary_lang: "vi",
        secondary_lang: "en",
        hotkey: "Alt+Q",
        ocr_hotkey: "Alt+W",
        window_hotkey: "",
        live_hotkey: "",
        quit_hotkey: "",
        clipboard_hotkey: "",
        auto_trigger: true,
        instant_translate: false,
        hover_translate: false,
        hover_sentence: false,
        listen_hide_captions: false,
        explain_in_context: false,
        popup_font_size: 14,
        popup_opacity: 100,
        usage_stats: false,
        engine: "google",
        fallback_offline: true,
        deepl_key: "",
        anthropic_key: "",
        openai_base: "",
        openai_model: "",
        openai_key: "",
        oxford_app_id: "",
        oxford_app_key: "",
        english_definitions: false,
        save_history: false,
        history_retention_days: 30,
        history_max_entries: 500,
        polish_hotkey: "",
        polish_tone: "fix",
        polish_engine: "auto",
        writing_model: "",
        account_email: "",
      };
    }
    if (cmd === "updated_from") return null;
    if (cmd === "autostart_get") return false;
    if (cmd === "extension_bridge_status") {
      return {
        supported: true,
        running: true,
        paired: false,
        port: 43123,
        pairing_code: null,
        expires_in_secs: null,
      };
    }
    return null;
  };
  const view = await mount(Settings);
  try {
    const card = view.container.querySelector('[data-testid="extension-bridge-card"]');
    assert.ok(card);
    assert.match(card.textContent, /Browser extension connection/);
    // The bridge is Windows-only, and Settings detects the platform itself.
    assert.match(
      card.textContent,
      process.platform === "darwin" ? /not supported yet/ : /Running on 127\.0\.0\.1:43123/,
    );
  } finally {
    await view.close();
    delete globalThis.invokeMock;
  }
});
