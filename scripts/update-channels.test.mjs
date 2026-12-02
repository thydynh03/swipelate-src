import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
test("release workflow handles prereleases on create and republish", () => {
 const yaml = readFileSync(new URL("../.github/workflows/release.yml",import.meta.url),"utf8");
 assert.ok(!yaml.includes('if [[ "$TAG" == *-* ]]; then'));
 assert.ok(yaml.includes('release_flags=(--prerelease --latest=false)'));
 assert.ok(yaml.includes('gh release edit "$TAG" --prerelease --latest=false'));
 assert.ok(yaml.includes('--notes-file notes.md "' + '$' + '{release_flags[@]}"'));
 assert.ok(!yaml.includes('release_flags=()'));
});
