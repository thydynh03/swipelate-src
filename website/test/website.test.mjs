import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(join(WEB, rel), "utf8");

test("stats.html has unique id attributes and admin.js targets #accounts-table", () => {
  const html = read("stats.html");
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const counts = new Map();
  for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
  const duplicates = [...counts.entries()].filter(([, n]) => n > 1);
  assert.deepEqual(duplicates, []);
  assert.ok(ids.includes("users-table"));
  assert.ok(ids.includes("accounts-table"));

  const adminJs = read("assets/admin.js");
  assert.match(adminJs, /\$\("accounts-table"\)\.replaceChildren/);
  assert.doesNotMatch(adminJs, /\$\("users-table"\)/);
});

test("stats.html isolates data-i18n='stats-sub' from #updated and stats.js re-enables #refresh in finally", () => {
  const html = read("stats.html");
  assert.match(html, /<span data-i18n="stats-sub">[^<]*<\/span>\s*<span id="updated"><\/span>/);
  assert.doesNotMatch(html, /<p[^>]*data-i18n="stats-sub"[^>]*>[\s\S]*?id="updated"/);
  const statsJs = read("assets/stats.js");
  assert.match(statsJs, /finally\s*\{\s*button\.disabled\s*=\s*false;\s*\}/);
});

test("learn.html keeps #import file input outside the data-i18n='learn-import' element", () => {
  const html = read("learn.html");
  assert.match(html, /<label[^>]*>\s*<span data-i18n="learn-import">[^<]*<\/span>\s*<input[^>]*id="import"/);
});
