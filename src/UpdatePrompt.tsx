import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { AppLanguage, useT } from "./i18n";
import { cleanNotes } from "./notes";
import type { Settings as Config, UpdateInfo } from "./types";

// Opened by the app at start when a newer version is out. "Later" only closes
// it: the next start offers the version again.
export default function UpdatePrompt() {
  const [lang, setLang] = useState<AppLanguage>("vi");
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  // macOS: the disk image is open, nothing is left to do here.
  const [opened, setOpened] = useState(false);
  const t = useT(lang);

  useEffect(() => {
    invoke<Config>("get_settings").then((config) => setLang(config.app_language));
    invoke<UpdateInfo | null>("update_latest").then(setInfo);
    const progressed = listen<{ done: number; total: number }>("update-progress", (event) => {
      const { done, total } = event.payload;
      setProgress(total ? Math.round((done / total) * 100) : null);
    });
    return () => {
      progressed.then((off) => off());
    };
  }, []);

  const close = () => getCurrentWebviewWindow().close();

  const install = async () => {
    setBusy(true);
    setProgress(0);
    setStatus(t.update_downloading);
    try {
      await invoke("update_install");
      // Windows quits here to run the installer; macOS opens the disk image.
      setStatus(t.update_mac_opened);
      setOpened(true);
    } catch (error) {
      setStatus(t.update_failed(String(error)));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  if (!info?.available) return null;
  const notes = cleanNotes(info.notes);

  return (
    <div className="update-prompt">
      <h1>{t.update_prompt_title(info.latest)}</h1>
      <p className="help">{t.update_prompt_current(info.current)}</p>
      {info.assigned && <p className="help">Phiên bản do quản trị viên chỉ định · {info.current} → {info.latest}</p>}
      {notes && <pre className="notes">{notes}</pre>}
      {status && <p className="help">{status}</p>}
      <div className="actions">
        {opened ? (
          <button className="primary" onClick={close}>
            {t.update_prompt_close}
          </button>
        ) : (
          <>
            <button onClick={close} disabled={busy}>
              {t.update_prompt_later}
            </button>
            <button className="primary" onClick={install} disabled={busy} autoFocus>
              {busy && progress !== null ? t.downloading_installer(progress) : t.update_prompt_install}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
