// "Trau chuốt" in the popup: fixes or rewrites a text in a tone, shows what
// changed and the meaning in the user's language, then replaces or copies it.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { WRITING_ENGINE_NAMES, Polished, PolishTone, POLISH_TONES } from "./types";
import { useT } from "./i18n";
import { diffWords } from "./diff";
import { IconCheck, IconCopy } from "./icons";

const TONE_KEY = "swipelate-polish-tone";

function rememberedTone(): PolishTone | null {
  try {
    const saved = localStorage.getItem(TONE_KEY) as PolishTone | null;
    if (saved && POLISH_TONES.includes(saved)) return saved;
  } catch {}
  return null;
}

/** The app's profile tone first, then the last one picked, then the setting. */
async function startingTone(): Promise<PolishTone> {
  const fallback: PolishTone = rememberedTone() ?? "fix";
  try {
    const { tone, fixed } = await invoke<{ tone: PolishTone; fixed: boolean }>("popup_default_tone");
    if (fixed && POLISH_TONES.includes(tone)) return tone;
    return rememberedTone() ?? (POLISH_TONES.includes(tone) ? tone : fallback);
  } catch {
    return fallback;
  }
}

type Run = { tone: PolishTone; loading: boolean; result: Polished | null; error: string };

type Props = {
  /** The text to polish. */
  text: string;
  /** What the user meant, when `text` is a translation of it. */
  source: string | null;
  replaceable: boolean;
  t: ReturnType<typeof useT>;
  /** Called after every change of content, so the window can fit the card. */
  onResize: () => void;
};

export default function Polish({ text, source, replaceable, t, onResize }: Props) {
  const [run, setRun] = useState<Run | null>(null);
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState("");
  const [showDiff, setShowDiff] = useState(true);
  // A late answer for an older request must not replace the newer one.
  const latest = useRef(0);

  const polish = async (tone: PolishTone, previous: string | null = null) => {
    try {
      localStorage.setItem(TONE_KEY, tone);
    } catch {}
    const id = ++latest.current;
    setCopied(false);
    setNote("");
    setRun({ tone, loading: true, result: null, error: "" });
    try {
      const result = await invoke<Polished>("popup_polish", { text, source, tone, previous });
      if (latest.current === id) setRun({ tone, loading: false, result, error: "" });
    } catch (error) {
      if (latest.current === id) setRun({ tone, loading: false, result: null, error: String(error) });
    }
  };

  useEffect(() => {
    startingTone().then((tone) => polish(tone));
    return () => {
      latest.current++;
    };
    // A new text mounts a new panel (see the key in Popup).
  }, []);

  useLayoutEffect(onResize, [run, note, showDiff, copied]);

  const pasteKeys = /Mac/i.test(navigator.platform) ? "⌘V" : "Ctrl+V";

  const replace = async () => {
    if (!run?.result) return;
    setNote("");
    try {
      const outcome = await invoke<string>("popup_replace", { text: run.result.text });
      if (outcome === "copied") setNote(t.polish_paste_manually(pasteKeys));
      else if (outcome === "blocked_secret") setNote(t.polish_replace_blocked_secret);
    } catch (error) {
      setNote(t.polish_replace_write_error(String(error)));
    }
  };

  const copy = async () => {
    if (!run?.result) return;
    await invoke("copy_text", { text: run.result.text });
    setCopied(true);
  };

  const result = run?.result ?? null;
  const unchanged = !!result && result.text.trim() === text.trim();
  const remainingLow = result?.remaining != null && result.remaining <= 20;

  return (
    <div className="polish">
      <div className="tones" role="group" aria-label={t.polish_button}>
        {POLISH_TONES.map((tone) => (
          <button
            key={tone}
            className={tone === run?.tone ? "tone on" : "tone"}
            aria-pressed={tone === run?.tone}
            disabled={run?.loading}
            onClick={() => polish(tone)}
          >
            {t[`polish_tone_${tone}`]}
          </button>
        ))}
      </div>

      {(!run || run.loading) && (
        <>
          <p className="note">{t.polish_loading}</p>
          <div className="loading" />
        </>
      )}

      {run?.error === "NO_ENGINE" && (
        <div className="polish-missing">
          <p className="note">{t.polish_no_engine}</p>
          <div className="polish-actions">
            <button className="polish-open primary" onClick={() => invoke("open_settings", { tab: "writing" })}>
              {t.polish_add_key}
            </button>
            <button className="polish-open" onClick={() => invoke("open_settings", { tab: "account" })}>
              {t.polish_upgrade}
            </button>
          </div>
          <p className="note">{t.polish_fix_is_free}</p>
        </div>
      )}
      {run?.error.startsWith("PRO_LIMIT") && (
        <div className="polish-missing">
          <p className="note">{run.error.slice("PRO_LIMIT".length).replace(/^:\s*/, "") || t.polish_pro_limit}</p>
          <button className="polish-open primary" onClick={() => invoke("open_settings", { tab: "account" })}>
            {t.polish_upgrade}
          </button>
        </div>
      )}
      {run?.error && run.error !== "NO_ENGINE" && !run.error.startsWith("PRO_LIMIT") && (
        <p className="error">{`${t.polish_failed}: ${run.error}`}</p>
      )}

      {result && (
        <>
          <p className="polish-text">
            {showDiff && !unchanged
              ? diffWords(text, result.text).map((piece, i) =>
                  piece.kind === "same" ? (
                    piece.text
                  ) : piece.kind === "add" ? (
                    <ins key={i}>{piece.text}</ins>
                  ) : (
                    <del key={i}>{piece.text}</del>
                  ),
                )
              : result.text}
          </p>
          {result.meaning && (
            <p className="polish-meaning">
              <span>{t.polish_meaning}:</span> {result.meaning}
            </p>
          )}
          {result.warning && <p className="polish-warning">{result.warning}</p>}
          {unchanged && <p className="note">{t.polish_unchanged}</p>}
          {result.changes.length > 0 && (
            <details className="polish-changes" onToggle={onResize}>
              <summary>{t.polish_changes(result.changes.length)}</summary>
              <ul>
                {result.changes.map((change, i) => (
                  <li key={i}>
                    <s>{change.from}</s> → <b>{change.to}</b>
                    {change.why && <span>: {change.why}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="polish-actions">
            {replaceable && (
              <button className="polish-open primary" onClick={replace} title={t.polish_replace_title}>
                {t.polish_replace}
              </button>
            )}
            <button className="polish-open" onClick={copy}>
              {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              {copied ? t.polish_copied : t.polish_copy}
            </button>
            {result.engine !== "languagetool" && (
              <button className="polish-open" onClick={() => polish(run!.tone, result.text)}>
                {t.polish_again}
              </button>
            )}
            {!unchanged && (
              <label className="polish-diff">
                <input type="checkbox" checked={showDiff} onChange={(e) => setShowDiff(e.target.checked)} />
                {t.polish_show_changes}
              </label>
            )}
          </div>
          <p className="polish-foot">
            <span className="engine">{WRITING_ENGINE_NAMES[result.engine] ?? result.engine}</span>
            {result.weight === 2 && <span>{t.polish_cost_two}</span>}
            {remainingLow && <span>{t.polish_remaining(result.remaining!)}</span>}
          </p>
          {note && <p className="note">{note}</p>}
        </>
      )}
    </div>
  );
}
