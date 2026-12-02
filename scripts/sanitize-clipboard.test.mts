import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { sanitizeClipboardHtml } from "../src/sanitizeClipboardHtml.ts";

// No script execution or resource loading; DOM exists only in this dev test.
const { window } = new JSDOM("");
Object.assign(globalThis, {
  document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
});
function clean(html: string) {
  const div = document.createElement("div");
  div.innerHTML = sanitizeClipboardHtml(html);
  return div;
}

test("preserves safe rich text and font family lists", () => {
  const result = clean(`<p style='font-family: "Times New Roman", Arial, sans-serif; font-size: 12.5pt; color: red'><b>Hello</b></p>`);
  const p = result.querySelector("p")!;
  assert.match(p.style.fontFamily, /Times New Roman/);
  assert.match(p.style.fontFamily, /Arial, sans-serif/);
  assert.equal(p.style.fontSize, "12.5pt");
  assert.equal(p.style.color, "red");
  assert.equal(p.querySelector("b")?.textContent, "Hello");
});
test("caps absolute font sizes and rejects relative/function sizes", () => {
  for (const size of ["0px", "97px", "96.01px", "72.01pt", "99pt", "999px", "-1px", "2em", "100%", "var(--size)", "calc(1px + 1px)", "expression(alert(1))"]) {
    assert.equal(clean(`<span style="font-size:${size}">x</span>`).querySelector("span")!.style.fontSize, "", size);
  }
  for (const size of ["1px", "96px", "72pt", "14.25px"]) {
    assert.equal(clean(`<span style="font-size:${size}">x</span>`).querySelector("span")!.style.fontSize, size);
  }
});
test("drops img including onerror and external sources", () => {
  assert.equal(sanitizeClipboardHtml('<img src="https://example.invalid/a" onerror="alert(1)"><b>safe</b>'), "<b>safe</b>");
});
test("drops SVG and its descendants", () => {
  assert.equal(sanitizeClipboardHtml('<svg onload="alert(1)"><foreignObject><p>unsafe</p></foreignObject></svg><p>safe</p>'), "<p>safe</p>");
});
test("strips javascript links and all event/URL attributes", () => {
  assert.equal(sanitizeClipboardHtml('<a href="javascript:alert(1)" onclick="alert(2)" target="_blank">safe</a>'), "<a>safe</a>");
  assert.equal(sanitizeClipboardHtml('<a href="java&#x73;cript:alert(1)">safe</a>'), "<a>safe</a>");
});
test("strips CSS URLs, expression and var functions", () => {
  for (const style of [
    'background-image:url(https://example.invalid/a)',
    'font-family:url(https://example.invalid/a)',
    'font-family:var(--font)', 'font-family:expression(alert(1))',
    'font-size:var(--size)', 'color:var(--color)',
    'background:url(javascript:alert(1))',
  ]) {
    assert.equal(clean(`<span style="${style}">safe</span>`).querySelector("span")!.getAttribute("style"), null, style);
  }
});
test("drops scripts and arbitrary attributes; preserves text", () => {
  assert.equal(sanitizeClipboardHtml('<script>alert(1)</script><p id="x" class="x" data-x="x" onmouseover="alert(1)">safe &amp; sound</p>'), "<p>safe &amp; sound</p>");
});
test("oversized HTML is rejected before parsing", () => {
  assert.equal(sanitizeClipboardHtml("x".repeat(256_001)), "");
});

test("sanitizing twice is stable", () => {
  const once = sanitizeClipboardHtml('<p style="font-family:Arial; font-size:16px"><em>safe</em><img onerror="alert(1)"></p>');
  assert.equal(sanitizeClipboardHtml(once), once);
});

test("resolves safe class styles, specificity, important and inline overrides", () => {
  const result = clean('<style>.word { color:red; font-weight:bold; background-image:url(https://invalid/x) } p.word {color:blue} .word {font-style:italic !important}</style><p class="word" style="color:green;font-style:normal">Text</p>');
  const p = result.querySelector("p")!;
  assert.equal(p.style.color, "green");
  assert.equal(p.style.fontWeight, "bold");
  assert.equal(p.style.fontStyle, "italic");
  assert.equal(p.style.backgroundImage, "");
  assert.equal(p.hasAttribute("class"), false);
  assert.equal(result.querySelector("style"), null);
  assert.equal(clean('<style>.x {color:red} p.x {color:blue}</style><p class="x">x</p>').querySelector("p")!.style.color, "blue");
});
