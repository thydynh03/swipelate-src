import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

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

test("index.html download buttons keep data-i18n on inner spans separate from .size and .version", () => {
  const html = read("index.html");
  const assetLinks = [...html.matchAll(/<a\b[^>]*data-asset="[^"]+"[^>]*>[\s\S]*?<\/a>/g)].map((m) => m[0]);
  assert.equal(assetLinks.length, 4);
  for (const link of assetLinks) {
    assert.doesNotMatch(link, /^<a\b[^>]*\bdata-i18n=/);
    assert.match(link, /<span data-i18n="(?:hero|dl)-(?:win|mac)(?:-btn)?">/);
  }
  assert.equal(assetLinks.filter((l) => l.includes('class="size"')).length, 2);
});

test("website copy matches server behavior on polish retention, /ping IP retention, and /contact hashing", () => {
  for (const rel of ["index.html", "docs.html", "stats.html", "privacy.html", "assets/theme-i18n.js"]) {
    const content = read(rel);
    assert.doesNotMatch(content, /được lưu 7 ngày để chống lạm dụng|is kept for 7 days to prevent abuse/);
    assert.doesNotMatch(content, /Ứng dụng không có máy chủ riêng|has no proprietary servers/);
    assert.doesNotMatch(content, /máy chủ không lưu IP|Máy chủ không lưu IP|server stores no IP addresses|The server stores no IP addresses/);
  }
  const i18n = read("assets/theme-i18n.js");
  const enFormMatch = i18n.match(/"privp-form-p":\s*"((?:[^"\\]|\\.)+)"/);
  assert.ok(enFormMatch);
  assert.match(enFormMatch[1], /without storing your IP address/);
  assert.doesNotMatch(enFormMatch[1], /plus the IP address/);
});

test("privacy.html and theme-i18n.js do not mention GitHub issues and link account deletion to contact.html", () => {
  for (const rel of ["privacy.html", "index.html", "docs.html", "terms.html", "pricing.html", "license.html", "contact.html", "assets/theme-i18n.js"]) {
    const content = read(rel);
    assert.doesNotMatch(content, /mở issue|open an issue/i);
  }
  const privacy = read("privacy.html");
  const item = privacy.match(/<li[^>]*data-i18n="privp-account-4"[^>]*>([\s\S]*?)<\/li>/);
  assert.ok(item);
  assert.match(item[1], /<a href="contact\.html">/);
});

test("site.css scopes Clipboard HUD dark theme to data-theme='dark' and :not([data-theme='light'])", () => {
  const css = read("assets/site.css");
  for (const cls of [".s-clip", ".s-glass", ".s-find", ".s-pick"]) {
    const escaped = cls.replace(".", "\\.");
    assert.match(css, new RegExp(`:root\\[data-theme="dark"\\]\\s+${escaped}\\b`));
    assert.match(css, new RegExp(`:root:not\\(\\[data-theme="light"\\]\\)\\s+${escaped}\\b`));
  }
});

test("privacy disclosures positively state polish and visitor retention", () => {
  const i18n = read("assets/theme-i18n.js");
  const polish = i18n.match(/"privp-polish-3":\s*"((?:[^"\\]|\\.)+)"/);
  const ping = i18n.match(/"privp-stats-p1":\s*"((?:[^"\\]|\\.)+)"/);
  assert.ok(polish); assert.ok(ping);
  assert.match(polish[1], /does not write text, context or results/);
  assert.match(polish[1], /metadata is retained for 7 days/);
  assert.match(polish[1], /scheduled daily cleanup/);
  assert.match(ping[1], /IP address, approximate location/);
  assert.match(ping[1], /deleted after 30 days/);
  const privacy = read("privacy.html");
  for (const key of ["privp-polish-3", "privp-stats-p1"]) {
    const item = privacy.match(new RegExp('<[^>]+data-i18n="' + key + '"[^>]*>([\\s\\S]*?)</(?:li|p)>'));
    assert.ok(item); assert.ok(item[1].length > 100);
    assert.match(item[1], key === "privp-polish-3" ? /7/ : /30/);
  }
});

test("docs.html and license.html wrap every prose table in .table-scroll and site.css prevents 375px overflow", () => {
  for (const rel of ["docs.html", "license.html"]) {
    const dom = new JSDOM(read(rel));
    const tables = [...dom.window.document.querySelectorAll(".prose table")];
    assert.ok(tables.length > 0, `${rel} should have at least one .prose table`);
    for (const table of tables) {
      assert.ok(table.closest(".table-scroll"), `${rel} table must be wrapped in .table-scroll`);
    }
  }
  const css = read("assets/site.css");
  assert.match(css, /\.prose\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.table-scroll\s*\{[^}]*overflow-x:\s*auto[^}]*max-width:\s*100%/);
  assert.match(css, /@media\s*\(max-width:\s*760px\)\s*\{[\s\S]*?\.prose td code\s*\{[^}]*overflow-wrap:\s*anywhere/);
});

function contrastRatio(hexA, hexB) {
  const lum = (hex) => {
    const [r, g, b] = hex.replace("#", "").match(/../g).map((x) => {
      const c = parseInt(x, 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = lum(hexA);
  const b = lum(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test("site.css and learn.css status/grade colors meet WCAG AA 4.5:1 in both light and dark modes", () => {
  const siteCss = read("assets/site.css");
  const lightBlock = siteCss.match(/:root\s*\{([^}]+)\}/)?.[1] || "";
  const darkBlock = siteCss.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/)?.[1] || "";
  const pick = (block, name) => block.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];

  const lightWarn = pick(lightBlock, "warn");
  const lightTone = pick(lightBlock, "tone");
  const lightPaper = pick(lightBlock, "paper");
  const darkWarn = pick(darkBlock, "warn");
  const darkTone = pick(darkBlock, "tone");
  const darkPaper = pick(darkBlock, "paper");
  assert.ok(lightWarn && darkWarn);
  assert.ok(contrastRatio(lightWarn, lightTone) >= 4.5, "light --warn on --tone must be >= 4.5:1");
  assert.ok(contrastRatio(lightWarn, lightPaper) >= 4.5, "light --warn on --paper must be >= 4.5:1");
  assert.ok(contrastRatio(darkWarn, darkTone) >= 4.5, "dark --warn on --tone must be >= 4.5:1");
  assert.ok(contrastRatio(darkWarn, darkPaper) >= 4.5, "dark --warn on --paper must be >= 4.5:1");
  assert.match(siteCss, /\.win-net\.off\s*\{[^}]*color:\s*var\(--warn\)/);
  assert.match(siteCss, /\.pop-note\s*\{[^}]*color:\s*var\(--warn\)/);

  const learnCss = read("assets/learn.css");
  const lightCard = pick(lightBlock, "card");
  const darkCard = pick(darkBlock, "card");
  for (const g of ["0", "1", "2", "3"]) {
    const lightColor = learnCss.match(new RegExp(`^\\.grades \\[data-grade="${g}"\\]\\s*\\{\\s*color:\\s*(#[0-9a-fA-F]{6})`, "m"))?.[1];
    const darkColor = learnCss.match(new RegExp(`:root\\[data-theme="dark"\\]\\s*\\.grades \\[data-grade="${g}"\\]\\s*\\{\\s*color:\\s*(#[0-9a-fA-F]{6})`))?.[1];
    assert.ok(lightColor && darkColor, `missing grade ${g} color`);
    assert.ok(contrastRatio(lightColor, lightCard) >= 4.5, `light grade ${g} (${lightColor}) on ${lightCard} must be >= 4.5:1`);
    assert.ok(contrastRatio(darkColor, darkCard) >= 4.5, `dark grade ${g} (${darkColor}) on ${darkCard} must be >= 4.5:1`);
  }
});

test("stats.css styles .admin-body .link-btn with accent, handles narrow 375px topbars, and mobile nav includes download", () => {
  const statsCss = read("assets/stats.css");
  assert.match(statsCss, /\.admin-body\s+\.link-btn\s*\{[^}]*color:\s*var\(--accent\)/);
  assert.match(statsCss, /@media\s*\(max-width:\s*480px\)\s*\{[\s\S]*?\.admin-shell\.is-authed\s+\.admin-topbar[\s\S]*?flex-wrap:\s*wrap/);

  const siteCss = read("assets/site.css");
  assert.match(siteCss, /\.nav\s+\.nav-mobile-download\s*\{\s*display:\s*none;\s*\}/);
  assert.match(siteCss, /@media\s*\(max-width:\s*700px\)[\s\S]*?\.nav\s+\.nav-mobile-download\s*\{\s*display:\s*inline-block;\s*\}/);

  for (const page of ["index.html", "contact.html", "docs.html", "license.html", "pricing.html", "privacy.html", "terms.html"]) {
    const dom = new JSDOM(read(page));
    const link = dom.window.document.querySelector('#site-nav a.nav-mobile-download[data-i18n="nav-download"]');
    assert.ok(link, `${page} #site-nav must include mobile download link`);
  }
});

test("JSON-LD metadata matches current release, public pages have OG/Twitter tags, and sitemap is valid", () => {
  const pkg = JSON.parse(readFileSync(join(dirname(WEB), "package.json"), "utf8"));
  const indexHtml = read("index.html");
  const indexDom = new JSDOM(indexHtml);
  const schemas = [...indexDom.window.document.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent));

  const appSchema = schemas.find((s) => s["@type"] === "SoftwareApplication");
  assert.ok(appSchema);
  assert.equal(appSchema.softwareVersion, pkg.version);
  assert.notEqual(appSchema.fileSize, "7.2MB");
  assert.match(appSchema.fileSize, /^\d+(\.\d+)?MB$/);
  assert.match(appSchema.featureList, /AI writing polish/i);
  assert.equal(appSchema.aggregateRating, undefined);

  const siteSchema = schemas.find((s) => s["@type"] === "WebSite");
  assert.ok(siteSchema);
  assert.equal(siteSchema.potentialAction, undefined);

  const publicPages = ["index.html", "contact.html", "docs.html", "license.html", "pricing.html", "privacy.html", "terms.html"];
  for (const page of publicPages) {
    const dom = new JSDOM(read(page));
    const doc = dom.window.document;
    for (const prop of ["og:type", "og:title", "og:description", "og:url", "og:image"]) {
      const meta = doc.querySelector(`meta[property="${prop}"]`);
      assert.ok(meta?.getAttribute("content"), `${page} missing ${prop}`);
    }
    for (const name of ["twitter:card", "twitter:title", "twitter:description", "twitter:image"]) {
      const meta = doc.querySelector(`meta[name="${name}"]`);
      assert.ok(meta?.getAttribute("content"), `${page} missing ${name}`);
    }
    assert.equal(doc.querySelector('link[rel="alternate"][hreflang="en"]'), null, `${page} should not point hreflang="en" to Vietnamese URL`);
  }

  const sitemap = read("sitemap.xml");
  const locs = [...sitemap.matchAll(/<loc>(https:\/\/swipelate\.com\/[^<]*)<\/loc>/g)].map((m) => m[1]);
  assert.equal(locs.length, publicPages.length);
  const lastmods = [...sitemap.matchAll(/<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/g)].map((m) => m[1]);
  assert.equal(lastmods.length, publicPages.length);
  for (const date of lastmods) {
    assert.ok(date >= "2026-12-02", `stale sitemap lastmod: ${date}`);
  }
  assert.doesNotMatch(sitemap, /hreflang="en"/);
});

test("privacy.html and theme-i18n.js include Chrome Web Store Limited Use disclosure in VI and EN", () => {
  const dom = new JSDOM(read("privacy.html"), { url: "https://swipelate.com/privacy.html", runScripts: "outside-only" });
  try {
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() {} });
    w.eval(read("assets/theme-i18n.js"));

    w.SwipelateI18n.setLanguage("vi");
    const viEl = w.document.querySelector('#youtube-extension ~ p[data-i18n="privp-extension-limited"]');
    assert.ok(viEl, "privacy.html must include privp-extension-limited in extension section");
    const viText = viEl.textContent;
    assert.match(viText, /Chrome Web Store/);
    assert.match(viText, /Limited Use/);
    assert.match(viText, /YouTube/);
    assert.match(viText, /phụ đề/);
    assert.match(viText, /cục bộ/);
    assert.match(viText, /quảng cáo/);
    assert.match(viText, /không thu thập telemetry/i);

    w.SwipelateI18n.setLanguage("en");
    const enText = viEl.textContent;
    assert.match(enText, /Chrome Web Store User Data Policy/);
    assert.match(enText, /Limited Use/);
    assert.match(enText, /YouTube/);
    assert.match(enText, /captions/i);
    assert.match(enText, /locally/i);
    assert.match(enText, /advertising/i);
    assert.match(enText, /no telemetry/i);
    assert.doesNotMatch(enText, /[À-ỹ]/);
  } finally {
    dom.window.close();
  }
});
