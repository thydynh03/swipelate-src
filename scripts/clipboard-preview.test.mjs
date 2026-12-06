import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { act, component, mount } from "./ui-test-helpers.mjs";

const { TextPreview } = await component("Clipboard");

test("clipboard reports why an image original cannot be pasted", async () => {
  const Clipboard = (await component("Clipboard")).default;
  const message = "The original image is unavailable. Copy the image again from its source application.";
  const previousScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = () => {};
  globalThis.invokeMock = async (command) => {
    if (command === "get_settings") return { app_language: "en" };
    if (command === "clipboard_list") return [{ id: 1, text: "1920×1080", image: true, pinned: true, image_width: 1920, image_height: 1080 }];
    if (command === "clipboard_paste") throw message;
    return null;
  };
  const view = await mount(Clipboard);
  try {
    const paste = [...view.container.querySelectorAll("button")].find((button) => button.textContent.includes("Paste"));
    assert.ok(paste);
    await act(async () => paste.click());
    assert.ok(view.container.querySelector('[role="status"]').textContent.includes(message));
  } finally {
    await view.close();
    delete globalThis.invokeMock;
    HTMLElement.prototype.scrollIntoView = previousScroll;
  }
});

test("plain preview preserves identifiers, markup characters and whitespace", () => {
  const text = "user_profile_id a_b_c **literal** <b>literal</b>\n  spaced\ttext\n\n";
  const markup = renderToStaticMarkup(React.createElement(TextPreview, { text }));
  const document = new JSDOM(markup).window.document;
  assert.equal(document.querySelector(".preview-text").textContent, text);
  assert.equal(document.querySelector("strong, em, b, code"), null);
});

test("plain preview CSS preserves line breaks and wraps long words", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const text = "  first\n\nsecond\tline " + "longword".repeat(100);
  const markup = renderToStaticMarkup(React.createElement(TextPreview, { text }));
  const dom = new JSDOM(`<style>${css}</style>${markup}`);
  const preview = dom.window.document.querySelector(".preview-text");
  const style = dom.window.getComputedStyle(preview);
  assert.equal(preview.textContent, text);
  assert.equal(style.whiteSpace, "pre-wrap");
  assert.equal(style.overflowWrap, "anywhere");
  dom.window.close();
});
