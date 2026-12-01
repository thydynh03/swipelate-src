import assert from "node:assert/strict";
import test from "node:test";
import { act, component, mount, type } from "./ui-test-helpers.mjs";
const { DraftInput } = await component("DraftField");
test("a newer external key cancels a focused partial draft, including unmount flush", async () => {
  const commits = [];
  const onCommit = (value) => commits.push(value);
  const view = await mount(DraftInput, { value: "old", onCommit, type: "password" });
  const input = view.container.querySelector("input");
  await act(async () => input.focus());
  await type(input, "partial");
  await view.render({ value: "newer-complete", onCommit, type: "password" });
  assert.equal(input.value, "newer-complete");
  await view.close();
  assert.deepEqual(commits, []);
});

test("unmount flushes the latest unsaved draft once", async () => {
  const commits = [];
  const view = await mount(DraftInput, { value: "old", onCommit: (value) => commits.push(value) });
  await type(view.container.querySelector("input"), "complete");
  await view.close();
  assert.deepEqual(commits, ["complete"]);
});

test("acknowledging an earlier save preserves newer typing until blur", async () => {
  const commits = [];
  const onCommit = (value) => commits.push(value);
  const view = await mount(DraftInput, { value: "old", onCommit });
  const input = view.container.querySelector("input");
  await act(async () => input.focus());
  await type(input, "partial");
  await act(async () => window.dispatchEvent(new Event("blur")));
  await type(input, "complete");
  await view.render({ value: "partial", onCommit });
  assert.equal(input.value, "complete");
  await act(async () => input.blur());
  await view.close();
  assert.deepEqual(commits, ["partial", "complete"]);
});

