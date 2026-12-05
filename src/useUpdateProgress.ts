import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { getStrings } from "./i18n";

type Strings = ReturnType<typeof getStrings>;

/**
 * Shared update download/install state and `update-progress` listener used by
 * both `UpdatePrompt` and `Settings → About`.
 */
export function useUpdateProgress(t: Strings) {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  // macOS: the disk image is open, nothing is left to do in the prompt.
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    const progressed = listen<{ done: number; total: number }>("update-progress", (event) => {
      const { done, total } = event.payload;
      setProgress(total ? Math.round((done / total) * 100) : null);
    });
    return () => {
      progressed.then((off) => off());
    };
  }, []);

  const install = async () => {
    setBusy(true);
    setProgress(0);
    setStatus(t.update_downloading);
    try {
      const mode = await invoke<string>("update_install");
      if (mode === "opened_dmg") {
        setStatus(t.update_mac_opened);
        setOpened(true);
      } else {
        setStatus(t.update_installing);
      }
    } catch (error) {
      setStatus(t.update_failed(String(error)));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return { busy, setBusy, progress, status, setStatus, opened, install };
}
