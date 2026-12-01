import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { langName } from "./types";
import { AppLanguage, useT } from "./i18n";

type Model = {
  id: string;
  from: string;
  to: string;
  size_mb: number;
  installed: boolean;
};

type Progress = { id: string; done: number; total: number; error: string | null; finished: boolean };

// Shared across tab switches so leaving Engine does not lose active download progress.
let sharedProgress: Record<string, Progress> = {};
let listenerStarted = false;
const subscribers = new Set<(next: Record<string, Progress>) => void>();
const completionListeners = new Set<() => void>();

function publishProgress(updater: (prev: Record<string, Progress>) => Record<string, Progress>) {
  sharedProgress = updater(sharedProgress);
  subscribers.forEach((notify) => notify(sharedProgress));
}

function ensureSharedListener() {
  if (listenerStarted) return;
  listenerStarted = true;
  listen<Progress>("offline-progress", (event) => {
    const p = event.payload;
    publishProgress((all) => ({ ...all, [p.id]: p }));
    if (p.finished) completionListeners.forEach((cb) => cb());
  }).catch(() => {
    listenerStarted = false;
  });
}

export default function OfflineModels({ lang = "vi" }: { lang?: AppLanguage }) {
  const t = useT(lang);
  const [models, setModels] = useState<Model[]>([]);
  const [progress, setProgress] = useState<Record<string, Progress>>(() => sharedProgress);
  const [error, setError] = useState("");

  const load = () => invoke<Model[]>("offline_models").then(setModels).catch((e) => setError(String(e)));

  useEffect(() => {
    ensureSharedListener();
    const onProgress = (next: Record<string, Progress>) => {
      setProgress(next);
      const latestError = Object.values(next).find((item) => item.error)?.error;
      if (latestError) setError(latestError);
    };
    const onFinish = () => {
      load();
    };
    subscribers.add(onProgress);
    completionListeners.add(onFinish);
    load();
    invoke<Progress[]>("offline_downloads")
      .then((active) => {
        if (!active.length) return;
        publishProgress((all) => {
          const merged = { ...all };
          for (const item of active) merged[item.id] = item;
          return merged;
        });
      })
      .catch(() => {});
    return () => {
      subscribers.delete(onProgress);
      completionListeners.delete(onFinish);
    };
  }, []);

  const download = (id: string) => {
    const current = sharedProgress[id];
    if (current && !current.finished && !current.error) return;
    setError("");
    publishProgress((all) => ({ ...all, [id]: { id, done: 0, total: 0, error: null, finished: false } }));
    invoke("offline_download", { id }).catch((e) => {
      const msg = String(e);
      setError(msg);
      publishProgress((all) => ({ ...all, [id]: { id, done: 0, total: 0, error: msg, finished: true } }));
    });
  };

  const remove = async (id: string) => {
    await invoke("offline_remove", { id }).catch((e) => setError(String(e)));
    load();
  };

  return (
    <section>
      <h2>{t.offline_title}</h2>
      <p className="help">{t.offline_help}</p>
      <ul className="models">
        {models.map((model) => {
          const p = progress[model.id];
          const running = p && !p.finished && !p.error;
          return (
            <li key={model.id}>
              <span>
                {model.from === "ocr" ? t.model_ocr_label : `${langName(model.from, lang)} → ${langName(model.to, lang)}`}
                <small>{t.size_approx(model.size_mb)}</small>
              </span>
              {running ? (
                <span className="progress">
                  {p.total > 0 ? t.downloading(Math.round((p.done / p.total) * 100)) : t.downloading_start}
                </span>
              ) : model.installed ? (
                <button onClick={() => remove(model.id)}>{t.delete_btn}</button>
              ) : (
                <button className="primary" onClick={() => download(model.id)}>
                  {t.download_btn}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
