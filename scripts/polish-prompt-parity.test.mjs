import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { system as serverSystem, question as serverQuestion, schema as serverSchema, TONES as SERVER_TONES } from "../server/src/polish.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WRITING_RS = fs.readFileSync(path.join(__dirname, "..", "src-tauri", "src", "engine", "writing.rs"), "utf8");

/** Unescapes a Rust double-quoted string literal body (handling line continuations). */
function unescapeRustString(raw) {
  return raw
    .replace(/\\\r?\n[ \t]*/g, "")
    .replace(/\\n/g, "\n")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function extractRustConcat(block) {
  return [...block.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => unescapeRustString(m[1])).join("");
}

function extractRustTones(src) {
  const m = src.match(/(?:pub\s+)?const TONES:\s*(?:&\[&str\]|\[&str;\s*\d+\])\s*=\s*&?\[([^\]]+)\]/);
  assert.ok(m, "TONES constant found in writing.rs");
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

function extractRustInstruction(src, tone, ui) {
  const fnMatch = src.match(/fn instruction\(tone: &str, ui: &str\) -> String \{([\s\S]*?)\n\}/);
  assert.ok(fnMatch, "instruction() found in writing.rs");
  const body = fnMatch[1];
  if (tone === "fix") {
    const m = body.match(/_ => format!\(\s*"((?:\\.|[^"\\])*)"\s*\)/s);
    assert.ok(m, "default fix instruction found in writing.rs");
    return unescapeRustString(m[1]).replace(/\{ui\}/g, ui);
  }
  const re = new RegExp(`"${tone}" => concat!\\(([\\s\\S]*?)\\)\\s*\\.into\\(\\)`);
  const m = body.match(re);
  assert.ok(m, `${tone} instruction found in writing.rs`);
  return extractRustConcat(m[1]);
}

function extractRustSystem(src, tone, lang, ui) {
  const fnMatch = src.match(/pub fn system\(tone: &str, lang: &str, ui: &str\) -> String \{([\s\S]*?)\n\}/);
  assert.ok(fnMatch, "system() found in writing.rs");
  const body = fnMatch[1];
  const m = body.match(/format!\(\s*"((?:\\.|[^"\\])*)",\s*instruction\(tone, ui\)\s*\)/s);
  assert.ok(m, "system format! template found in writing.rs");
  const changes = tone === "fix" ? ', "changes": [{"from": "...", "to": "...", "why": "..."}]' : "";
  return unescapeRustString(m[1])
    .replace(/\{\{/g, "{")
    .replace(/\}\}/g, "}")
    .replace(/\{lang\}/g, lang)
    .replace(/\{ui\}/g, ui)
    .replace(/\{changes\}/g, changes)
    .replace("{}", extractRustInstruction(src, tone, ui));
}

test("writing.rs and server/src/polish.js expose identical TONES", () => {
  const rustTones = extractRustTones(WRITING_RS);
  assert.deepEqual([...SERVER_TONES], rustTones);
});

test("writing.rs and server/src/polish.js build byte-identical system prompts for every tone", () => {
  for (const tone of SERVER_TONES) {
    const expected = serverSystem(tone, "English", "Vietnamese");
    const rustPrompt = extractRustSystem(WRITING_RS, tone, "English", "Vietnamese");
    assert.equal(rustPrompt, expected, `system prompt mismatch for tone=${tone}`);
  }
});

test("writing.rs and server/src/polish.js share the same question tags and JSON schema keys", () => {
  assert.match(WRITING_RS, /<source>\\n\{source\}\\n<\/source>\\n<text>\\n\{text\}\\n<\/text>/);
  assert.match(WRITING_RS, /Write it clearly differently from this earlier version:\\n<earlier>\\n\{previous\}\\n<\/earlier>/);
  const q = serverQuestion("hello", "xin chào", "hi there");
  assert.equal(
    q,
    "<source>\nxin chào\n</source>\n<text>\nhello\n</text>\nWrite it clearly differently from this earlier version:\n<earlier>\nhi there\n</earlier>",
  );

  const fixSchema = serverSchema("fix");
  assert.deepEqual(fixSchema.required, ["text", "warning", "changes"]);
  assert.deepEqual(fixSchema.properties.changes.items.required, ["from", "to", "why"]);
  assert.match(WRITING_RS, /"required": \["from", "to", "why"\]/);
  assert.match(WRITING_RS, /let mut required = vec!\["text", "warning"\]/);

  const proSchema = serverSchema("professional");
  assert.deepEqual(proSchema.required, ["text", "warning"]);
});
