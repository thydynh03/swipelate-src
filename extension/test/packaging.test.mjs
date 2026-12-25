import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.resolve(__dirname, "..");

function readExtFile(relPath) {
  return fs.readFileSync(path.join(EXT_DIR, relPath), "utf8");
}

function parsePngDimensions(buf) {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.length >= 24, "PNG file too short for signature + IHDR");
  assert.ok(buf.subarray(0, 8).equals(PNG_SIG), "Invalid PNG binary signature");
  const ihdrLength = buf.readUInt32BE(8);
  const ihdrType = buf.subarray(12, 16).toString("ascii");
  assert.equal(ihdrType, "IHDR", "First PNG chunk must be IHDR");
  assert.equal(ihdrLength, 13, "IHDR chunk length must be 13 bytes");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

test("manifest.json is valid MV3 with required fields, permissions, and existing assets (#243, #245)", () => {
  const raw = readExtFile("manifest.json");
  const manifest = JSON.parse(raw);

  assert.equal(manifest.manifest_version, 3);
  assert.equal(typeof manifest.default_locale, "string");
  assert.ok(manifest.default_locale.trim().length > 0, "default_locale must be non-empty");

  assert.ok(manifest.icons && typeof manifest.icons === "object", "icons object required");
  assert.equal(manifest.icons["16"], "icons/icon-16.png");
  assert.equal(manifest.icons["48"], "icons/icon-48.png");
  assert.equal(manifest.icons["128"], "icons/icon-128.png");

  assert.ok(manifest.background && typeof manifest.background === "object");
  assert.equal(manifest.background.service_worker, "background.js");

  assert.ok(Array.isArray(manifest.optional_host_permissions), "optional_host_permissions must be array");
  assert.ok(
    manifest.optional_host_permissions.includes("http://127.0.0.1:43123/*"),
    "optional_host_permissions must include http://127.0.0.1:43123/*"
  );

  // Must never request <all_urls> anywhere in manifest
  const serialized = JSON.stringify(manifest);
  assert.equal(serialized.includes("<all_urls>"), false, "manifest must not declare <all_urls>");
  for (const perm of manifest.host_permissions || []) {
    assert.notEqual(perm, "<all_urls>");
    assert.notEqual(perm, "*://*/*");
  }
  for (const cs of manifest.content_scripts || []) {
    for (const match of cs.matches || []) {
      assert.notEqual(match, "<all_urls>");
      assert.notEqual(match, "*://*/*");
    }
  }

  // Every referenced file exists on disk
  const referencedFiles = new Set();
  for (const iconPath of Object.values(manifest.icons)) {
    referencedFiles.add(iconPath);
  }
  if (manifest.action && manifest.action.default_popup) {
    referencedFiles.add(manifest.action.default_popup);
  }
  referencedFiles.add(manifest.background.service_worker);
  referencedFiles.add(`_locales/${manifest.default_locale}/messages.json`);

  for (const cs of manifest.content_scripts || []) {
    for (const jsFile of cs.js || []) referencedFiles.add(jsFile);
    for (const cssFile of cs.css || []) referencedFiles.add(cssFile);
  }
  for (const war of manifest.web_accessible_resources || []) {
    for (const res of war.resources || []) referencedFiles.add(res);
  }

  for (const rel of referencedFiles) {
    const abs = path.join(EXT_DIR, rel);
    assert.ok(fs.existsSync(abs), `Referenced file missing on disk: ${rel}`);
    assert.ok(fs.statSync(abs).isFile(), `Referenced path is not a file: ${rel}`);
  }

  // Validate HTML script/stylesheet references exist on disk as well
  for (const htmlFile of ["popup.html", "account.html"]) {
    const html = readExtFile(htmlFile);
    const assetMatches = [...html.matchAll(/(?:src|href)="([^":]+)"/g)].map((m) => m[1]);
    for (const rel of assetMatches) {
      assert.ok(fs.existsSync(path.join(EXT_DIR, rel)), `${htmlFile} asset missing: ${rel}`);
    }
  }
});

test("PNG icons have valid signatures and exact IHDR dimensions (16x16, 48x48, 128x128)", () => {
  const expected = [
    ["icons/icon-16.png", 16, 16],
    ["icons/icon-48.png", 48, 48],
    ["icons/icon-128.png", 128, 128],
  ];

  for (const [rel, w, h] of expected) {
    const buf = fs.readFileSync(path.join(EXT_DIR, rel));
    const dims = parsePngDimensions(buf);
    assert.equal(dims.width, w, `${rel} width must be ${w}`);
    assert.equal(dims.height, h, `${rel} height must be ${h}`);
  }
});

test("README.md has no stale TARGET constant, no private repo/GitHub Issues links, and documents popup & player controls", () => {
  const readme = readExtFile("README.md");

  // Must NOT instruct changing nonexistent TARGET constant
  assert.equal(/\bTARGET\b/.test(readme), false, "README must not reference nonexistent TARGET constant");

  // Must NOT contain source repo or GitHub Issues links (private-source policy)
  assert.equal(/swipelate-src/i.test(readme), false, "README must not mention private swipelate-src repo");
  assert.equal(/github\.com\/thydynh03/i.test(readme), false, "README must not link to GitHub repo");
  assert.equal(/\/issues\b|github\s+issues/i.test(readme), false, "README must not mention GitHub Issues");

  // Must document popup language/bilingual selection & player controls
  assert.match(readme, /ngôn ngữ đích/i);
  assert.match(readme, /Song ngữ/i);
  assert.match(readme, /Popup tiện ích/i);
  assert.match(readme, /Nút trên trình phát/i);
  assert.match(readme, /SW:OFF|bật\/tắt/i);
  assert.match(readme, /Lời thoại/i);
  assert.match(readme, /Alt\+Shift\+S/);
});
