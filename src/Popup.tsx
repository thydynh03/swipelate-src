import { Fragment, ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ENGINE_NAMES, PopupState, RichRun } from "./types";
import Polish from "./Polish";
import { AppLanguage, useT } from "./i18n";
import triggerIcon from "./assets/trigger-icon.svg";

const MAX_HEIGHT = 460;

function speak(text: string, lang: string) {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}

/** Hides U+FFFC object replacement characters when rendering text. */
function stripObj(text: string): string {
  return text.replace(/\uFFFC/g, "");
}

function stripRuns(runs: RichRun[]): RichRun[] {
  return runs.map((run) => ({ ...run, text: stripObj(run.text) })).filter((run) => run.text.length > 0);
}

/** Splits text into words and the gaps between them, keeping both. */
function tokens(text: string): string[] {
  return text.split(/(\s+)/).filter((t) => t.length > 0);
}

/** Validates rich runs against the expected plain string. */
function validRuns(runs: RichRun[] | null | undefined, plain: string): RichRun[] | null {
  if (!Array.isArray(runs) || runs.length === 0) return null;
  let joined = "";
  for (const run of runs) {
    if (typeof run?.text !== "string") return null;
    joined += run.text;
  }
  return joined === plain ? runs : null;
}

/** Truncates rich runs to a character budget without breaking formatting flags. */
function sliceRuns(runs: RichRun[], limit: number): RichRun[] {
  const out: RichRun[] = [];
  let remaining = limit;
  for (const run of runs) {
    if (remaining <= 0) break;
    if (run.text.length <= remaining) {
      out.push(run);
      remaining -= run.text.length;
    } else {
      out.push({ ...run, text: run.text.slice(0, remaining) });
      remaining = 0;
    }
  }
  return out;
}

type TokenWithRuns = { text: string; isWord: boolean; runs: RichRun[] };

/** Groups rich runs into whole words and whitespace gaps so word lookup spans run boundaries. */
function tokenizeRuns(runs: RichRun[]): TokenWithRuns[] {
  const plain = runs.map((r) => r.text).join("");
  const parts = tokens(plain);
  const out: TokenWithRuns[] = [];
  let rIdx = 0;
  let rOff = 0;
  for (const part of parts) {
    let need = part.length;
    const partRuns: RichRun[] = [];
    while (need > 0 && rIdx < runs.length) {
      const cur = runs[rIdx];
      const avail = cur.text.length - rOff;
      const take = Math.min(need, avail);
      if (take > 0) {
        partRuns.push({ ...cur, text: cur.text.slice(rOff, rOff + take) });
      }
      rOff += take;
      need -= take;
      if (rOff >= cur.text.length) {
        rIdx++;
        rOff = 0;
      }
    }
    out.push({ text: part, isWord: part.trim().length > 0, runs: partRuns });
  }
  return out;
}

function renderRun(run: RichRun, key: number): ReactNode {
  let node: ReactNode = run.text;
  if (run.underline) node = <u>{node}</u>;
  if (run.italic) node = <em>{node}</em>;
  if (run.bold) node = <strong>{node}</strong>;
  return node === run.text ? run.text : <Fragment key={key}>{node}</Fragment>;
}

/** Populates the hidden measurement node via DOM APIs (never HTML injection). */
function fillMeasure(node: HTMLElement, plain: string, runs: RichRun[] | null, limit: number, suffix?: string) {
  node.textContent = "";
  if (!runs) {
    node.append(document.createTextNode(plain.slice(0, limit)));
  } else {
    for (const run of sliceRuns(runs, limit)) {
      let el: Node = document.createTextNode(run.text);
      if (run.underline) {
        const u = document.createElement("u");
        u.append(el);
        el = u;
      }
      if (run.italic) {
        const em = document.createElement("em");
        em.append(el);
        el = em;
      }
      if (run.bold) {
        const strong = document.createElement("strong");
        strong.append(el);
        el = strong;
      }
      node.append(el);
    }
  }
  if (suffix) {
    const button = document.createElement("span");
    button.className = "source-toggle";
    button.textContent = suffix;
    node.append(button);
  }
}

import { IconBack, IconBookmark, IconCheck, IconClose, IconCopy, IconPin, IconPolish, IconSpeak, IconTranslate } from "./icons";

/** The sentence with every occurrence of the word marked. */
function Highlight({ text, word }: { text: string; word: string }) {
  if (!word) return <>{text}</>;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Whole words only: "he" must not light up inside "the".
  const parts = text.split(new RegExp(`(?<![\\p{L}\\p{N}])(${escaped})(?![\\p{L}\\p{N}])`, "giu"));
  return (
    <>
      {parts.map((part, i) => (part.toLowerCase() === word.toLowerCase() ? <mark key={i}>{part}</mark> : part))}
    </>
  );
}

/** Marks the exact optional substring inside the translated context sentence. */
function HighlightSubstring({ text, substring }: { text: string; substring?: string | null }) {
  if (!substring) return <>{text}</>;
  const idx = text.indexOf(substring);
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{substring}</mark>
      {text.slice(idx + substring.length)}
    </>
  );
}

/** Measure the actual rendered source, including the inline toggle. */
function CollapsibleSource({ text, runs, clickable, lookup, more, less, onResize }: {
  text: string; runs: RichRun[] | null; clickable: boolean; lookup: (word: string) => void;
  more: string; less: string; onResize: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(text.length);
  const measure = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = measure.current;
    if (!node) return;
    let active = true;
    const update = () => {
      const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
      if (!Number.isFinite(lineHeight) || lineHeight <= 0) return;
      const height = lineHeight * 3;
      fillMeasure(node, text, runs, text.length);
      if (node.getBoundingClientRect().height <= height + 1) {
        setLimit(text.length);
        return;
      }
      let low = 0, high = text.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        fillMeasure(node, text, runs, mid, more);
        if (node.getBoundingClientRect().height <= height + 1) low = mid;
        else high = mid - 1;
      }
      // Avoid offering lookup for a truncated word, while keeping a complete word right before whitespace.
      const raw = text.slice(0, low);
      const trimmed = raw.replace(/\s+$/u, "").length;
      if (low < text.length && !/\s/u.test(text[low])) {
        const boundary = raw.search(/\s+\S*$/u);
        setLimit(boundary > 0 ? boundary : trimmed || low);
      } else {
        setLimit(trimmed || low);
      }
      fillMeasure(node, text, runs, text.length);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node.parentElement!);
    document.fonts.ready.then(() => {
      if (active) update();
    });
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [text, runs, more]);
  useLayoutEffect(onResize, [expanded, limit]);
  const overflow = limit < text.length;
  const visible = expanded ? text : text.slice(0, limit);
  const visibleRuns = runs
    ? (expanded ? runs : sliceRuns(runs, limit))
    : (visible ? [{ text: visible, bold: false, italic: false, underline: false }] : []);
  return <div className="source-wrap">
    <p className="source source-measure" ref={measure} aria-hidden="true" />
    <p className="source">
      {tokenizeRuns(visibleRuns).map((tok, i) => clickable && tok.isWord
        ? (
          <span
            key={i}
            className="word"
            role="button"
            tabIndex={0}
            onClick={() => lookup(tok.text)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                lookup(tok.text);
              }
            }}
          >
            {tok.runs.map((run, j) => renderRun(run, j))}
          </span>
        ) : (
          <Fragment key={i}>{tok.runs.map((run, j) => renderRun(run, j))}</Fragment>
        ))}
      {overflow && (
        <>
          {expanded ? " " : ""}
          <button type="button" className="source-toggle" aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}>{expanded ? less.trim() : more}</button>
        </>
      )}
    </p>
  </div>;
}

export default function Popup() {
  const [state, setState] = useState<PopupState>({ mode: "hidden" });
  const [sourceSession, setSourceSession] = useState(0);
  const [pinned, setPinned] = useState(false);
  const [imageCopied, setImageCopied] = useState(false);
  const [imageCopyError, setImageCopyError] = useState("");
  const imageCopyRequest = useRef(0);
  const imageCopyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedRef = useRef(false);
  savedRef.current = saved;
  const [saveError, setSaveError] = useState("");
  const [trail, setTrail] = useState<{ text: string; context: string | null }[]>([]);
  const trailRef = useRef<{ text: string; context: string | null }[]>([]);
  trailRef.current = trail;
  // The translation is being polished ("Trau chuốt" pressed).
  const [polishing, setPolishing] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  // The card the popup shows now; an older vocab_has answer must not change `saved`.
  const shownKey = useRef("");
  const prevState = useRef<PopupState>({ mode: "hidden" });

  useEffect(() => {
    invoke<PopupState>("popup_state").then((initial) => {
      prevState.current = initial;
      setState(initial);
    });
    const unlisten = listen<PopupState>("popup-state", (event) => {
      const prev = prevState.current;
      const next = event.payload;
      prevState.current = next;
      setState(next);
      imageCopyRequest.current++;
      setImageCopied(false);
      setImageCopyError("");
      clearTimeout(imageCopyTimer.current);
      if (["hidden", "icon", "loading"].includes(next.mode)) setSourceSession((n) => n + 1);
      // Partial-to-final updates for the same source/target keep user actions (copied, saved, polishing).
      const sameResult =
        prev.mode === "result" &&
        next.mode === "result" &&
        prev.source === next.source &&
        prev.result.to === next.result.to;
      if (!sameResult) {
        setCopied(false);
        setSaved(false);
        setSaveError("");
        setPolishing(false);
        const key = next.mode === "result" ? `${next.result.to}|${next.source}` : "";
        shownKey.current = key;
        if (next.mode === "result") {
          invoke<boolean>("vocab_has", { front: next.source, to: next.result.to }).then((has) => {
            if (shownKey.current === key) setSaved(has);
          }, (error) => setSaveError(String(error)));
        }
      } else {
        if (prev.result.text !== next.result.text) setCopied(false);
        // If user already bookmarked while partial, enrich the saved card once final details arrive.
        if (prev.partial && !next.partial && savedRef.current) {
          const senses = [...(next.result.dict || []), ...(next.result.definitions || [])];
          const detail = [next.result.phonetic ?? "", ...senses.map((d) => `${d.pos}: ${d.terms.join(", ")}`)]
            .filter(Boolean)
            .join("\n");
          void invoke("vocab_add", {
            card: {
              at: 0,
              front: next.source,
              back: next.result.text,
              detail,
              from: next.result.from,
              to: next.result.to,
            },
          }).catch(() => {});
        }
      }
      if (next.mode === "hidden" || next.mode === "icon") {
        setPinned(false);
        trailRef.current = [];
        setTrail([]);
      }
    });
    return () => {
      clearTimeout(imageCopyTimer.current);
      imageCopyRequest.current++;
      unlisten.then((off) => off());
    };
  }, []);

  // Text size and opacity come from the settings.
  const [look, setLook] = useState("");
  const [appLang, setAppLang] = useState<AppLanguage>("vi");
  const [pair, setPair] = useState({ primary: "vi", secondary: "en" });
  useEffect(() => {
    const apply = () =>
      invoke<{ popup_font_size: number; popup_opacity: number; app_language?: string; primary_lang: string; secondary_lang: string }>(
        "get_settings",
      ).then((settings) => {
        setPair({ primary: settings.primary_lang, secondary: settings.secondary_lang });
        const root = document.documentElement.style;
        root.fontSize = `${settings.popup_font_size}px`;
        root.setProperty("--popup-opacity", `${settings.popup_opacity}%`);
        setLook(`${settings.popup_font_size}/${settings.popup_opacity}`);
        if (settings.app_language === "en" || settings.app_language === "vi") {
          setAppLang(settings.app_language as AppLanguage);
        }
      });
    apply();
    const unlisten = listen("settings-changed", apply);
    return () => {
      clearTimeout(imageCopyTimer.current);
      imageCopyRequest.current++;
      unlisten.then((off) => off());
    };
  }, []);

  const t = useT(appLang);

  useEffect(() => {
    if (state.mode === "hidden") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        invoke("popup_close");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.mode === "hidden"]);

  // Tell the window how tall the rendered card is.
  const fit = () => {
    if (!card.current) return;
    const body = card.current.querySelector<HTMLElement>(".popup-body");
    const bar = card.current.querySelector<HTMLElement>(".bar");
    const style = getComputedStyle(card.current);
    const chrome =
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom) +
      parseFloat(style.borderTopWidth) +
      parseFloat(style.borderBottomWidth);
    const height = Math.min((body?.scrollHeight ?? 0) + (bar?.offsetHeight ?? 0) + Math.ceil(chrome), MAX_HEIGHT);
    invoke("popup_resize", { height });
  };
  useLayoutEffect(fit, [state, look, polishing]);

  if (state.mode === "hidden") return null;

  if (state.mode === "icon") {
    return (
      <button className="trigger" onClick={() => invoke("popup_activate")} aria-label={t.popup_drag_hint}>
        <img className="trigger-art" src={triggerIcon} alt="" draggable={false} />
      </button>
    );
  }

  const source = state.source;
  const cleanSource = stripObj(source);
  const result = state.mode === "result" ? state.result : null;
  const rawSourceRuns = result ? validRuns(result.rich?.source, source) : null;
  const rawResultRuns = result ? validRuns(result.rich?.result, result.text) : null;
  const sourceRuns = rawSourceRuns ? stripRuns(rawSourceRuns) : null;
  const resultRuns = rawResultRuns ? stripRuns(rawResultRuns) : null;
  const cleanResultText = result ? stripObj(result.text) : "";
  const shownContext = result?.context?.sentence ?? null;
  const words = tokens(cleanSource);
  const clickable = state.mode !== "polish" && words.filter((w) => w.trim()).length > 1;

  // Cambridge has an English–Vietnamese dictionary; other pairs get the English one.
  const cambridge =
    result && !clickable && result.from === "en"
      ? `https://dictionary.cambridge.org/dictionary/${result.to === "vi" ? "english-vietnamese" : "english"}/${encodeURIComponent(cleanSource.trim().toLowerCase())}`
      : null;

  const oxford = `https://www.oxfordlearnersdictionaries.com/definition/english/${encodeURIComponent(cleanSource.trim().toLowerCase())}`;

  const lookup = (word: string) => {
    const clean = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!clean) return;
    const next = [...trailRef.current, { text: source, context: shownContext }];
    trailRef.current = next;
    setTrail(next);
    // The sentence the word was clicked in gives it context.
    const sentence = result?.context?.sentence ?? source;
    invoke("popup_lookup", { text: clean, context: sentence.length <= 600 ? sentence : null });
  };

  const back = () => {
    const current = trailRef.current;
    const previous = current[current.length - 1];
    if (!previous) return;
    const next = current.slice(0, -1);
    trailRef.current = next;
    setTrail(next);
    invoke("popup_lookup", { text: previous.text, context: previous.context, back: true });
  };

  const copy = async () => {
    if (!result) return;
    await invoke("copy_text", { text: result.text });
    setCopied(true);
  };

  // Saves the selection as a flashcard; a second press removes it.
  const toggleSave = async () => {
    if (!result) return;
    shownKey.current += "*"; // a pending vocab_has is now stale
    setSaveError("");
    try {
      if (saved) {
        await invoke("vocab_remove", { front: source, to: result.to });
        setSaved(false);
      } else {
        await saveCard();
        setSaved(true);
      }
    } catch (error) {
      setSaveError(String(error));
    }
  };

  const saveCard = async () => {
    if (!result) return;
    const senses = [...result.dict, ...result.definitions];
    const detail = [result.phonetic ?? "", ...senses.map((d) => `${d.pos}: ${d.terms.join(", ")}`)]
      .filter(Boolean)
      .join("\n");
    await invoke("vocab_add", { card: { at: 0, front: source, back: result.text, detail, from: result.from, to: result.to } });
  };

  // The user is writing (primary → secondary): offer to polish the translation.
  const canPolish = !!result && !(state.mode === "result" && state.partial) && result.from === pair.primary && result.to === pair.secondary;
  const replaceable = (state.mode === "result" || state.mode === "polish") && !!state.replaceable;

  const isPolishActive = state.mode === "polish" || polishing;

  const togglePolish = () => {
    if (state.mode === "polish") {
      invoke("popup_lookup", { text: source, context: null });
    } else if (canPolish) {
      setPolishing((p) => !p);
    } else if (source) {
      invoke("popup_polish_view", { text: source });
    }
  };

  const togglePin = () => {
    invoke("popup_pin", { pinned: !pinned });
    setPinned(!pinned);
  };

  const isLoading = state.mode === "loading";
  const isPartial = state.mode === "result" && !!state.partial;

  return (
    <div className="card" ref={card} aria-busy={isLoading || isPartial}>
      <header className="bar">
        {trail.length > 0 && (
          <button className="tool" onClick={back} title={t.popup_back} aria-label={t.popup_back}>
            <IconBack size={16} />
          </button>
        )}
        <span className="route">
          {result ? (
            <>
              {result.from.toUpperCase()} <span className="arrow">→</span> {result.to.toUpperCase()}
              <span className="engine">{ENGINE_NAMES[result.engine] ?? result.engine}</span>
            </>
          ) : isLoading ? (
            t.popup_loading
          ) : state.mode === "polish" ? (
            t.polish_button
          ) : state.mode === "notice" ? (
            "Swipelate"
          ) : (
            t.popup_failed
          )}
        </span>
        <span className="tools">
          {state.mode === "result" && state.imageGeneration != null && (
            <button className="tool" title={t.popup_copy_image} aria-label={t.popup_copy_image}
              onClick={async () => {
                const request = ++imageCopyRequest.current;
                setImageCopyError("");
                try {
                  await invoke("popup_copy_image", { generation: state.imageGeneration });
                  if (request !== imageCopyRequest.current) return;
                  setImageCopied(true);
                  clearTimeout(imageCopyTimer.current);
                  imageCopyTimer.current = setTimeout(() => setImageCopied(false), 1500);
                } catch (error) {
                  if (request === imageCopyRequest.current) setImageCopyError(String(error));
                }
              }}>
              {imageCopied ? <IconCheck size={16} /> : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8" cy="8" r="1.5" /><path d="m3 17 5-5 4 4 4-6 5 7" />
              </svg>}
            </button>
          )}
          {result && (
            <>
              <button className="tool" onClick={() => speak(source, result.from)} title={t.popup_speak} aria-label={t.popup_speak}>
                <IconSpeak size={16} />
              </button>
              <button className={saved ? "tool on" : "tool"} onClick={toggleSave} aria-pressed={saved} title={saved ? t.popup_saved : t.popup_save} aria-label={saved ? t.popup_saved : t.popup_save}>
                <IconBookmark size={16} filled={saved} />
              </button>
              <button className="tool" onClick={copy} title={t.popup_copy} aria-label={t.popup_copy}>
                {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
              </button>
            </>
          )}
          {(state.mode === "result" || state.mode === "polish") && source && (
            <button
              className={isPolishActive ? "tool on" : "tool"}
              onClick={togglePolish}
              aria-pressed={isPolishActive}
              title={isPolishActive && state.mode === "polish" ? t.popup_tab_translate : t.polish_title}
              aria-label={state.mode === "polish" ? t.popup_tab_translate : t.polish_button}
            >
              {state.mode === "polish" ? <IconTranslate size={16} /> : <IconPolish size={16} />}
            </button>
          )}
          <button className={pinned ? "tool on" : "tool"} onClick={togglePin} aria-pressed={pinned} title={t.popup_pin} aria-label={t.popup_pin}>
            <IconPin size={16} />
          </button>
          <button className="tool" onClick={() => invoke("popup_close")} title={t.popup_close} aria-label={t.popup_close}>
            <IconClose size={16} />
          </button>
        </span>
        {isPartial && <div className="loading loading-bar" aria-hidden="true" />}
      </header>

      <div className="popup-body">
      {cleanSource && <CollapsibleSource key={`${sourceSession}|${source}`} text={cleanSource} runs={sourceRuns}
        clickable={clickable} lookup={lookup} more={t.popup_see_more} less={t.popup_see_less} onResize={fit} />}
      {result?.phonetic && <span className="phonetic">/{stripObj(result.phonetic)}/</span>}

      {isLoading && <div className="loading" role="status" aria-label={t.popup_loading} />}
      {state.mode === "error" && <p className="error">{stripObj(state.message)}</p>}
      {state.mode === "notice" && <p className="notice">{state.message}</p>}
      {state.mode === "polish" && <Polish key={source} text={cleanSource} source={null} replaceable={replaceable} t={t} onResize={fit} />}

      {result && (
        <>
          <p className="result">{resultRuns ? resultRuns.map((run, i) => renderRun(run, i)) : cleanResultText}</p>
          {result.context && (
            <div className="context">
              <p className="context-label">{result.context.meaning ? t.context_meaning : t.context_in_sentence}</p>
              {result.context.meaning && <p className="context-meaning">{stripObj(result.context.meaning)}</p>}
              <p className="context-sentence">
                <Highlight text={stripObj(result.context.sentence)} word={cleanSource.trim()} />
              </p>
              <p className="context-translation">
                <HighlightSubstring
                  text={stripObj(result.context.translation)}
                  substring={result.context.highlight ? stripObj(result.context.highlight) : null}
                />
              </p>
            </div>
          )}
          {result.dict.length > 0 && (
            <dl className="dict">
              {result.dict.map((entry) => (
                <div key={entry.pos}>
                  <dt>{stripObj(entry.pos)}</dt>
                  <dd>{entry.terms.map(stripObj).join(", ")}</dd>
                </div>
              ))}
            </dl>
          )}
          {result.definitions.length > 0 && (
            <dl className="dict">
              {result.definitions.map((entry) => (
                <div key={entry.pos}>
                  <dt>{stripObj(entry.pos)}</dt>
                  <dd>{entry.terms.map(stripObj).join(" · ")}</dd>
                </div>
              ))}
            </dl>
          )}
          {cambridge && (
            <button className="link" onClick={() => openUrl(cambridge)}>
              Cambridge
            </button>
          )}
          {cambridge && (
            <button className="link" onClick={() => openUrl(oxford)}>
              Oxford
            </button>
          )}
          {canPolish &&
            (polishing ? (
              <Polish key={`${source}|${result.text}`} text={result.text} source={source} replaceable={replaceable} t={t} onResize={fit} />
            ) : (
              <button className="polish-open" onClick={() => setPolishing(true)} title={t.polish_title}>
                {t.polish_button}
              </button>
            ))}
          {result.note && <p className="note">{stripObj(result.note)}</p>}
          {imageCopyError && <p className="note">{t.popup_copy_image}: {imageCopyError}</p>}
          {saveError && <p className="note">{t.popup_message_1(saveError)}</p>}
        </>
      )}
      </div>
    </div>
  );
}
