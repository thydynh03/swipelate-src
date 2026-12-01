import assert from "node:assert/strict";
import test from "node:test";
import { buildSpeakerOptions } from "../src/speakerLanguages.ts";

test("includes macOS supported locales such as vi-VN without download label", () => {
  const options = buildSpeakerOptions({
    available: ["en-US", "ja-JP", "vi-VN"],
    current: "vi-VN",
    isMac: true,
    appLang: "vi",
    downloadLabel: "sẽ tải",
  });
  assert.deepEqual(
    options.map((o) => o.code),
    ["en-US", "ja-JP", "vi-VN"],
  );
  assert.equal(options.find((o) => o.code === "vi-VN")?.label, "Tiếng Việt");
  assert.ok(options.every((o) => !o.label.includes("sẽ tải")));
});

test("merges Windows installed packs and marks missing ones as download", () => {
  const options = buildSpeakerOptions({
    available: ["en-US", "vi-VN"],
    current: "",
    isMac: false,
    appLang: "en",
    downloadLabel: "will download",
  });
  assert.equal(options.find((o) => o.code === "en-US")?.label, "English (US)");
  assert.equal(options.find((o) => o.code === "ja-JP")?.label, "日本語 (will download)");
  assert.equal(options.find((o) => o.code === "vi-VN")?.label, "Tiếng Việt");
});
