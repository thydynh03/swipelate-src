import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as viteBuild } from "vite";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "Element",
  "Node",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "DOMParser",
  "getComputedStyle",
]) {
  if (dom.window[name] !== undefined) globalThis[name] = dom.window[name];
}
if (!globalThis.requestAnimationFrame) {
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
}
if (!dom.window.requestAnimationFrame) {
  dom.window.requestAnimationFrame = globalThis.requestAnimationFrame;
  dom.window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
}
if (!globalThis.navigator) {
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
}
if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!dom.window.matchMedia) {
  dom.window.matchMedia = () => ({
    matches: false,
    media: "",
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  });
}
if (!dom.window.speechSynthesis) {
  dom.window.speechSynthesis = { cancel() {}, speak() {}, getVoices: () => [] };
}
if (!dom.window.document.fonts) {
  Object.defineProperty(dom.window.document, "fonts", {
    value: { ready: Promise.resolve() },
    configurable: true,
  });
}
if (!globalThis.speechSynthesis) globalThis.speechSynthesis = dom.window.speechSynthesis;
if (!globalThis.SpeechSynthesisUtterance) {
  globalThis.SpeechSynthesisUtterance = class SpeechSynthesisUtterance {
    constructor(text = "") {
      this.text = text;
      this.lang = "";
    }
  };
}
if (!globalThis.localStorage) globalThis.localStorage = dom.window.localStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = React;

const VIRTUAL_STUBS = {
  "@tauri-apps/api/core": `
    export const invoke = (...args) => (globalThis.invokeMock ? globalThis.invokeMock(...args) : Promise.resolve(null));
  `,
  "@tauri-apps/api/event": `
    export const listen = (...args) => (globalThis.listenMock ? globalThis.listenMock(...args) : Promise.resolve(() => {}));
  `,
  "@tauri-apps/api/window": `
    export const getCurrentWindow = () => ({
      label: "main",
      startResizeDragging: () => Promise.resolve(),
      close: () => Promise.resolve(),
    });
  `,
  "@tauri-apps/api/webviewWindow": `
    export const getCurrentWebviewWindow = () => ({
      label: "main",
      close: () => Promise.resolve(),
      setTheme: () => Promise.resolve(),
    });
  `,
  "@tauri-apps/api/app": `
    export const getVersion = () => Promise.resolve("0.1.44");
  `,
  "@tauri-apps/plugin-opener": `
    export const openUrl = (...args) => (globalThis.openUrlMock ? globalThis.openUrlMock(...args) : Promise.resolve());
  `,
};

const EXTERNAL_MAP = new Map([
  ["react", import.meta.resolve("react")],
  ["react/jsx-runtime", import.meta.resolve("react/jsx-runtime")],
  ["react/jsx-dev-runtime", import.meta.resolve("react/jsx-dev-runtime")],
  ["react-dom", import.meta.resolve("react-dom")],
  ["react-dom/client", import.meta.resolve("react-dom/client")],
  ["qrcode-generator", import.meta.resolve("qrcode-generator")],
]);

const I18N_PATH = path.resolve(ROOT, "src", "i18n.ts").replace(/\\/g, "/");
const moduleCache = new Map();

/**
 * Bundles a real `src/<file>.tsx` module via Vite + `@vitejs/plugin-react`
 * without regex import hacks or AST `new Function` slicing.
 */
async function component(file) {
  if (moduleCache.has(file)) return moduleCache.get(file);
  const entry = path.resolve(ROOT, "src", file.endsWith(".tsx") || file.endsWith(".ts") ? file : `${file}.tsx`);
  const result = await viteBuild({
    root: ROOT,
    configFile: false,
    logLevel: "silent",
    plugins: [
      {
        name: "tauri-ui-test-stubs",
        enforce: "pre",
        resolveId(id, importer) {
          if (Object.hasOwn(VIRTUAL_STUBS, id)) return `\0stub:${id}`;
          if (EXTERNAL_MAP.has(id)) return { id: EXTERNAL_MAP.get(id), external: true };
          // Wrap src/i18n.ts so real translations are used by default while legacy tests
          // setting globalThis.translations still work cleanly.
          if (importer && !importer.startsWith("\0i18n-wrap") && (id === "./i18n" || id.endsWith("/i18n.ts"))) {
            return "\0i18n-wrap";
          }
          return null;
        },
        load(id) {
          if (id.startsWith("\0stub:")) return VIRTUAL_STUBS[id.slice(6)];
          if (id === "\0i18n-wrap") {
            return `
              import { DICTIONARY, getStrings as realGetStrings } from ${JSON.stringify(I18N_PATH)};
              export { DICTIONARY };
              export function getStrings(lang = "vi") {
                return globalThis.translations || realGetStrings(lang);
              }
              export function useT(lang = "vi") {
                return getStrings(lang);
              }
            `;
          }
          return null;
        },
      },
    ],
    build: {
      write: false,
      minify: false,
      sourcemap: false,
      lib: {
        entry,
        formats: ["es"],
        fileName: "bundle",
      },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  const chunk = output.output.find((item) => item.type === "chunk");
  const mod = await import(`data:text/javascript;base64,${Buffer.from(chunk.code, "utf8").toString("base64")}`);
  moduleCache.set(file, mod);
  return mod;
}

const t = new Proxy({}, { get: (_, key) => (key === "account_code_sent" ? () => "sent" : key) });

async function mount(Component, props = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (next) => act(async () => root.render(React.createElement(Component, next)));
  await render(props);
  return {
    container,
    render,
    close: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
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

export { act, component, dom, t, mount, type, enter, pathToFileURL };
