import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";

// Compile the actual local component without initializing Tauri's window APIs.
const source = ts.createSourceFile("Clipboard.tsx", readFileSync(new URL("../src/Clipboard.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const component = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "TextPreview");
assert.ok(component);
const compiled = ts.transpileModule(`export ${component.getText(source)}`, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;
const exports = {};
new Function("require", "exports", compiled)(createRequire(import.meta.url), exports);

test("plain preview preserves identifiers, markup characters and whitespace", () => {
  const text = "user_profile_id a_b_c **literal** <b>literal</b>\n  spaced\ttext\n\n";
  const markup = renderToStaticMarkup(React.createElement(exports.TextPreview, { text }));
  const document = new JSDOM(markup).window.document;
  assert.equal(document.querySelector(".preview-text").textContent, text);
  assert.equal(document.querySelector("strong, em, b, code"), null);
});


test("plain preview CSS preserves line breaks and wraps long words", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const text = "  first\n\nsecond\tline " + "longword".repeat(100);
  const markup = renderToStaticMarkup(React.createElement(exports.TextPreview, { text }));
  const dom = new JSDOM(`<style>${css}</style>${markup}`);
  const preview = dom.window.document.querySelector(".preview-text");
  const style = dom.window.getComputedStyle(preview);
  assert.equal(preview.textContent, text);
  assert.equal(style.whiteSpace, "pre-wrap");
  assert.equal(style.overflowWrap, "anywhere");
  dom.window.close();
});
