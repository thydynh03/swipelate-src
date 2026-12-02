import { readFile } from "node:fs/promises";
import ts from "typescript";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<html><body></body></html>", { url: "http://localhost" });
for (const name of ["window", "document", "HTMLElement", "HTMLInputElement", "Event", "KeyboardEvent", "MouseEvent"])
  globalThis[name] = dom.window[name];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = React;

async function component(file) {
  const source = await readFile(new URL(`../src/${file}.tsx`, import.meta.url), "utf8");
  let code = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
  code = code.replace(/from "(react(?:\/jsx-runtime)?)"/g, (_, name) => `from ${JSON.stringify(import.meta.resolve(name))}`)
    .replace(/import \{ invoke \} from "@tauri-apps\/api\/core";/, "const invoke = (...args) => globalThis.invokeMock(...args);")
    .replace(/import \{ listen \} from "@tauri-apps\/api\/event";/, "const listen = (...args) => globalThis.listenMock(...args);")
    .replace(/import \{ useT \} from "\.\/i18n";/, "const useT = () => globalThis.translations;")
    .replace(/import \{ langName \} from "\.\/types";/, "const langName = (code) => code;");
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}
const t = new Proxy({}, { get: (_, key) => key === "account_code_sent" ? () => "sent" : key });
async function mount(Component, props) {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const render = async (next) => act(async () => root.render(React.createElement(Component, next)));
  await render(props);
  return { container, render, close: async () => { await act(async () => root.unmount()); container.remove(); } };
}
async function type(input, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function enter(input) {
  await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
}


export { act, component, t, mount, type, enter };
