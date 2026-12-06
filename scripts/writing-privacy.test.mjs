import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DICTIONARY, getStrings } from "../src/i18n.ts";
import { component, mount } from "./ui-test-helpers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("Writing privacy notice (VI & EN) accurately states no Pro content storage and aligns with website/privacy.html", async () => {
  const privacyHtml = fs.readFileSync(path.join(ROOT, "website", "privacy.html"), "utf8");
  const websiteI18n = fs.readFileSync(path.join(ROOT, "website", "assets", "theme-i18n.js"), "utf8");

  // Website privacy.html & theme-i18n.js state 7-day metadata retention and no content storage.
  assert.match(privacyHtml, /máy chủ không ghi câu gửi lên, ngữ cảnh hay kết quả/);
  assert.match(privacyHtml, /Chi tiết từng lượt giữ 7 ngày/);
  assert.match(websiteI18n, /does not write text, context or results to logs or databases/);

  for (const [lang, text] of [
    ["vi", DICTIONARY.vi.writing_privacy],
    ["en", DICTIONARY.en.writing_privacy],
  ]) {
    // Regression: must never claim Pro keeps/stores polished text for 7 days.
    assert.doesNotMatch(text, /chỉ lưu câu trau chuốt/i, `${lang} must not claim Pro stores polished sentences`);
    assert.doesNotMatch(text, /keeps only text polished through Pro/i, `${lang} must not claim Pro keeps polished text`);
    assert.doesNotMatch(text, /để chống lạm dụng và sửa lỗi/i, `${lang} must not claim abuse/debugging content retention`);
    assert.doesNotMatch(text, /to prevent abuse and fix errors/i, `${lang} must not claim abuse/debugging content retention`);
  }

  // Positive assertions for VI and EN.
  assert.match(DICTIONARY.vi.writing_privacy, /chuyển tiếp qua máy chủ Swipelate/);
  assert.match(DICTIONARY.vi.writing_privacy, /không lưu văn bản đầu vào, ngữ cảnh hay kết quả/);
  assert.match(DICTIONARY.vi.writing_privacy, /siêu dữ liệu.*tài khoản.*thời gian.*token.*7 ngày/);

  assert.match(DICTIONARY.en.writing_privacy, /forwarded via Swipelate's proxy to the AI provider/);
  assert.match(DICTIONARY.en.writing_privacy, /does not store polish input text, context, or results/i);
  assert.match(DICTIONARY.en.writing_privacy, /metadata.*account.*timestamp.*token.*7 days/i);

  // Verify Writing component renders the updated strings in both languages.
  const Writing = (await component("Writing")).default;
  const baseConfig = {
    polish_hotkey: "",
    polish_tone: "fix",
    polish_engine: "auto",
    anthropic_key: "",
    writing_model: "claude-haiku-4-5",
    openai_base: "",
    openai_model: "",
    openai_key: "",
  };
  for (const lang of ["vi", "en"]) {
    const view = await mount(Writing, {
      config: { ...baseConfig, app_language: lang },
      update: () => {},
      t: getStrings(lang),
    });
    assert.ok(view.container.textContent.includes(DICTIONARY[lang].writing_privacy));
    await view.close();
  }
});
