import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cardKey, mergeCard, sm2Next } from "../src/srs.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VECTORS = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "shared", "flashcard-vectors.json"), "utf8"),
);

test("shared flashcard key normalization vectors pass", () => {
  for (const v of VECTORS.keys) {
    assert.equal(cardKey(v.front, v.to), v.expected);
  }
});

test("shared SM-2 vectors pass across all grades and edge cases", () => {
  for (const v of VECTORS.sm2) {
    assert.deepEqual(sm2Next(v.srs, v.grade, v.now), v.expected, v.name);
  }
});

test("shared card merge conflict vectors pass", () => {
  for (const v of VECTORS.merge) {
    assert.deepEqual(mergeCard(v.local, v.remote), v.expected, v.name);
  }
});
