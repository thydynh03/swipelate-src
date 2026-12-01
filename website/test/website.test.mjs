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
