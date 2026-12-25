import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { IS_MAC } from "./hotkey";
import "./styles.css";
import type { Settings as Config } from "./types";

// One entry, five windows, each loading only its own chunk: the popup, the OCR capture overlay, the clipboard board, settings
// and the offer of a new version.
const label = getCurrentWebviewWindow().label;
document.documentElement.dataset.window = label;
if (IS_MAC) document.documentElement.classList.add("mac");

// Light or dark from the settings; "system" leaves it to the system.
// Apply cached theme synchronously first so the window never flashes white before IPC resolves.
const THEME_CACHE_KEY = "swipelate_theme";
const applyChosenTheme = (theme: string | null | undefined) => {
  const chosen = theme === "light" || theme === "dark" ? theme : null;
  if (chosen) document.documentElement.dataset.theme = chosen;
  else delete document.documentElement.dataset.theme;
  return chosen;
};
try {
  applyChosenTheme(localStorage.getItem(THEME_CACHE_KEY));
} catch {}

const applyTheme = () =>
  invoke<Config>("get_settings").then(({ theme }) => {
    const chosen = applyChosenTheme(theme);
    try {
      if (chosen) localStorage.setItem(THEME_CACHE_KEY, chosen);
      else localStorage.removeItem(THEME_CACHE_KEY);
    } catch {}
    // The title bar of the settings, update, and clipboard windows as well.
    if (label === "main" || label === "update" || label === "clipboard") getCurrentWebviewWindow().setTheme(chosen).catch(() => {});
  });
applyTheme();
listen("settings-changed", applyTheme);

const WINDOWS: Record<string, () => Promise<{ default: React.ComponentType }>> = {
  popup: () => import("./Popup"),
  capture: () => import("./Capture"),
  clipboard: () => import("./Clipboard"),
  update: () => import("./UpdatePrompt"),
};

(WINDOWS[label] ?? (() => import("./Settings")))().then(({ default: View }) =>
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <View />
    </React.StrictMode>,
  ),
);
