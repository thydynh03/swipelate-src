import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IS_MAC } from "./hotkey";
import { AppLanguage, useT } from "./i18n";

export const OFFLINE_PROMPT_DISMISSED_KEY = "swipelate_offline_prompt_dismissed";

type Model = {
  id: string;
  from: string;
  to: string;
  size_mb: number;
  installed: boolean;
};

type Progress = {
  id: string;
  done: number;
  total: number;
  error: string | null;
  finished: boolean;
};

type Props = {
  appLang: AppLanguage;
  onOpenEngine?: () => void;
  /** Override platform check in tests; defaults to `!IS_MAC`. */
  isWindows?: boolean;
};

export function FirstRunOfflineBanner({ appLang, onOpenEngine, isWindows = !IS_MAC }: Props) {
  const t = useT(appLang);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(OFFLINE_PROMPT_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [models, setModels] = useState<Model[] | null>(null);
  const [includeVietOcr, setIncludeVietOcr] = useState(true);
  const [started, setStarted] = useState(false);
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    if (dismissed) return;
    let alive = true;
    invoke<Model[]>("offline_models")
      .then((list) => {
        if (alive) setModels(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (alive) setModels([]);
      });
    const unlisten = listen<Progress>("offline-progress", (event) => {
      const p = event.payload;
      if (!alive || !p) return;
      setProgress((prev) => ({ ...prev, [p.id]: p }));
      if (p.error) setError(p.error);
      if (p.finished && !p.error) {
        invoke<Model[]>("offline_models")
          .then((list) => {
            if (alive && Array.isArray(list)) setModels(list);
          })
          .catch(() => {});
      }
    });
    return () => {
      alive = false;
      unlisten.then((off) => off());
    };
  }, [dismissed]);

  if (dismissed || models === null) return null;

  const missingPairs = ["en-vi", "vi-en"].filter((id) =>
    models.some((m) => m.id === id && !m.installed),
  );
  const offerVietOcr =
    isWindows && appLang === "vi" && models.some((m) => m.id === "ocr-vi" && !m.installed);

  if (missingPairs.length === 0 && !offerVietOcr && !started) return null;

  const targetIds = [...missingPairs, ...(offerVietOcr && includeVietOcr ? ["ocr-vi"] : [])];
  const allDone =
    started &&
    targetIds.length === 0 &&
    Object.values(progress).every((p) => p.finished && !p.error);
  const running = Object.values(progress).some((p) => !p.finished && !p.error);

  const dismiss = () => {
    try {
      localStorage.setItem(OFFLINE_PROMPT_DISMISSED_KEY, "1");
    } catch {}
    setDismissed(true);
  };

  const startDownloads = async () => {
    if (targetIds.length === 0 || running) return;
    setError("");
    setStarted(true);
    for (const id of targetIds) {
      setProgress((prev) => ({
        ...prev,
        [id]: { id, done: 0, total: 0, error: null, finished: false },
      }));
      try {
        await invoke("offline_download", { id });
      } catch (err) {
        setError(String(err));
        setProgress((prev) => ({
          ...prev,
          [id]: { id, done: 0, total: 0, error: String(err), finished: true },
        }));
      }
    }
  };

  return (
    <div className="offline-banner" role="region" aria-label={t.offline_prompt_title}>
      <div className="offline-banner-head">
        <strong>{t.offline_prompt_title}</strong>
      </div>
      <p className="hint">{t.offline_prompt_desc}</p>
      {offerVietOcr && (
        <label className="offline-banner-check">
          <input
            type="checkbox"
            checked={includeVietOcr}
            disabled={running}
            onChange={(e) => setIncludeVietOcr(e.target.checked)}
          />
          <span>{t.offline_prompt_vietocr}</span>
        </label>
      )}
      {allDone && <p className="offline-banner-done" role="status">{t.offline_prompt_done}</p>}
      {error && <p className="error">{error}</p>}
      <div className="offline-banner-actions">
        {!allDone && (
          <button
            type="button"
            className="primary"
            disabled={running || targetIds.length === 0}
            onClick={startDownloads}
          >
            {running ? t.offline_prompt_downloading : t.offline_prompt_download}
          </button>
        )}
        {onOpenEngine && (
          <button type="button" onClick={onOpenEngine}>
            {t.offline_prompt_manage}
          </button>
        )}
        <button type="button" onClick={dismiss}>
          {t.offline_prompt_later}
        </button>
      </div>
    </div>
  );
}
