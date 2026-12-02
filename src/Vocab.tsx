import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { deckLink, qrDeck } from "./deck";
import { DEFAULT_NEW_PER_DAY, formatInterval, sm2Next, type SrsGrade } from "./srs";
import type { Card, VocabStatsSummary, VocabSyncResult } from "./types";
import { AppLanguage, useT } from "./i18n";
import { usePagination } from "./usePagination";
import VocabStatsChart from "./VocabStatsChart";

type VocabMode = "list" | "study" | "quiz";

type QuizQuestion = {
  card: Card;
  options: Card[];
};

const VOICE_LANGS: Record<string, string> = {
  en: "en-US",
  vi: "vi-VN",
  ja: "ja-JP",
  ko: "ko-KR",
  zh: "zh-CN",
  fr: "fr-FR",
  de: "de-DE",
  es: "es-ES",
};

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function cardId(card: Pick<Card, "front" | "to">): string {
  return `${card.to.trim().toLowerCase()}|${card.front.trim().toLowerCase()}`;
}

function buildQuizQuestions(cards: Card[], reverse: boolean): QuizQuestion[] {
  const qKey = reverse ? "back" : "front";
  const aKey = reverse ? "front" : "back";
  const picked = shuffle(cards).slice(0, 10);
  return picked.map((card) => {
    const isDistinct = (c: Card) =>
      cardId(c) !== cardId(card) && c[aKey] !== card[aKey] && c[qKey] !== card[qKey];
    const sameLang = shuffle(cards.filter((c) => c.to === card.to && isDistinct(c)));
    const otherLang = shuffle(cards.filter((c) => c.to !== card.to && isDistinct(c)));
    const distractors: Card[] = [];
    const seenAnswers = new Set([card[aKey]]);
    for (const candidate of [...sameLang, ...otherLang]) {
      if (distractors.length >= 3) break;
      if (seenAnswers.has(candidate[aKey])) continue;
      seenAnswers.add(candidate[aKey]);
      distractors.push(candidate);
    }
    return { card, options: shuffle([card, ...distractors]) };
  });
}

/** Saved words: list, SM-2 flashcards, quiz, stats summary, sync, and QR export. */
export default function Vocab({ lang = "vi" }: { lang?: AppLanguage }) {
  const t = useT(lang);
  const [mode, setMode] = useState<VocabMode>("list");
  const [cards, setCards] = useState<Card[]>([]);
  const [stats, setStats] = useState<VocabStatsSummary | null>(null);
  const [query, setQuery] = useState("");
  const [qr, setQr] = useState<{ count: number; svg: string } | null>(null);
  const [note, setNote] = useState("");
  const [syncing, setSyncing] = useState(false);
  const { visibleCount, loadMore, reset: resetPage } = usePagination(40);
  const [confirmClearMatches, setConfirmClearMatches] = useState(false);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Study mode state
  const [reverse, setReverse] = useState(false);
  const [studyQueue, setStudyQueue] = useState<Card[]>([]);
  const [flipped, setFlipped] = useState(false);
  const [studyFinished, setStudyFinished] = useState(false);
  const [grading, setGrading] = useState(false);

  // Quiz mode state
  const [quizQuestions, setQuizQuestions] = useState<QuizQuestion[]>([]);
  const [quizIndex, setQuizIndex] = useState(0);
  const [quizSelected, setQuizSelected] = useState<string | null>(null);
  const [quizScore, setQuizScore] = useState({ right: 0, total: 0 });
  const [quizFinished, setQuizFinished] = useState(false);

  useEffect(() => () => { if (confirmTimer.current) clearTimeout(confirmTimer.current); }, []);

  const loadStats = useCallback(() => {
    invoke<VocabStatsSummary>("vocab_stats")
      .then((res) => {
        if (res && typeof res === "object") setStats(res);
      })
      .catch(() => {});
  }, []);

  const load = useCallback(() => {
    const p = invoke<Card[]>("vocab_list")
      .then((list) => {
        if (Array.isArray(list)) setCards(list);
      })
      .catch((error) => setNote(String(error)));
    loadStats();
    return p;
  }, [loadStats]);

  useEffect(() => {
    load();
    const unlisten = listen("vocab-changed", load);
    return () => {
      unlisten.then((off) => off());
    };
  }, [load]);

  const now = Date.now();
  const dueCount = useMemo(() => {
    if (stats) return stats.due_count;
    return cards.filter((c) => c.srs && c.srs.due <= now).length;
  }, [cards, stats, now]);

  const newQuotaLeft = useMemo(() => {
    const learnedToday = stats?.today?.new_learned ?? 0;
    const totalNew = stats ? stats.new_count : cards.filter((c) => !c.srs).length;
    return Math.min(totalNew, Math.max(0, DEFAULT_NEW_PER_DAY - learnedToday));
  }, [cards, stats]);

  const streakDays = stats?.streak_current ?? 0;

  const startStudySession = useCallback(
    (sourceCards: Card[] = cards) => {
      const ts = Date.now();
      const due = sourceCards
        .filter((c) => c.srs && c.srs.due <= ts)
        .sort((a, b) => (a.srs?.due ?? 0) - (b.srs?.due ?? 0));
      const learnedToday = stats?.today?.new_learned ?? 0;
      const quota = Math.max(0, DEFAULT_NEW_PER_DAY - learnedToday);
      const fresh = sourceCards
        .filter((c) => !c.srs)
        .sort((a, b) => (a.created_at ?? a.at * 1000) - (b.created_at ?? b.at * 1000))
        .slice(0, quota);
      const nextQueue = [...due, ...fresh];
      setStudyQueue(nextQueue);
      setFlipped(false);
      setStudyFinished(nextQueue.length === 0);
      setMode("study");
    },
    [cards, stats],
  );

  const startQuizSession = useCallback(
    (sourceCards: Card[] = cards, rev: boolean = reverse) => {
      setNote("");
      if (sourceCards.length < 2) {
        setQuizQuestions([]);
        setQuizFinished(false);
        setMode("quiz");
        return;
      }
      setQuizQuestions(buildQuizQuestions(sourceCards, rev));
      setQuizIndex(0);
      setQuizSelected(null);
      setQuizScore({ right: 0, total: 0 });
      setQuizFinished(false);
      setMode("quiz");
    },
    [cards, reverse],
  );

  const currentStudyCard = studyQueue[0] ?? null;

  const speakCard = useCallback((card: Card | null) => {
    if (!card || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const text = reverse ? card.back : card.front;
      const voiceCode = reverse ? card.to : card.from;
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = VOICE_LANGS[voiceCode] || voiceCode || "en-US";
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore missing SpeechSynthesisUtterance in headless environments
    }
  }, [reverse]);

  const handleGrade = useCallback(
    async (grade: SrsGrade) => {
      if (!currentStudyCard || grading) return;
      setGrading(true);
      try {
        let updated: Card | null = null;
        try {
          updated = await invoke<Card>("vocab_review", {
            front: currentStudyCard.front,
            to: currentStudyCard.to,
            grade,
          });
        } catch (err) {
          setNote(t.vocab_message_1(err));
        }
        const mergedCard: Card =
          updated && typeof updated === "object"
            ? updated
            : { ...currentStudyCard, srs: sm2Next(currentStudyCard.srs, grade) };

        setCards((prev) =>
          prev.map((c) => (cardId(c) === cardId(mergedCard) ? mergedCard : c)),
        );

        setStudyQueue((prev) => {
          const rest = prev.slice(1);
          if (grade === 0) {
            const nextQ = [...rest];
            nextQ.splice(Math.min(nextQ.length, 3), 0, mergedCard);
            return nextQ;
          }
          if (rest.length === 0) setStudyFinished(true);
          return rest;
        });
        setFlipped(false);
        loadStats();
      } finally {
        setGrading(false);
      }
    },
    [currentStudyCard, grading, loadStats, t],
  );

  const currentQuiz = quizQuestions[quizIndex] ?? null;

  const handleQuizAnswer = useCallback(
    (option: Card) => {
      if (!currentQuiz || quizSelected !== null) return;
      const optId = cardId(option);
      const isCorrect = optId === cardId(currentQuiz.card);
      setQuizSelected(optId);
      setQuizScore((s) => ({ right: s.right + (isCorrect ? 1 : 0), total: s.total + 1 }));
      invoke("vocab_record_quiz", { correct: isCorrect })
        .then(() => loadStats())
        .catch(() => {});
    },
    [currentQuiz, quizSelected, loadStats],
  );

  const handleQuizNext = useCallback(() => {
    if (quizIndex + 1 >= quizQuestions.length) {
      setQuizFinished(true);
    } else {
      setQuizIndex((i) => i + 1);
      setQuizSelected(null);
    }
  }, [quizIndex, quizQuestions.length]);

  // Keyboard shortcuts for Study (Space/Enter flip, 1-4 grade) and Quiz (1-4 answer, Enter/Space next)
  useEffect(() => {
    if (mode === "list") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;

      if (mode === "study" && currentStudyCard && !studyFinished) {
        if ((e.key === " " || e.key === "Enter") && !flipped) {
          if (target?.closest("button:not(.flashcard-btn)")) return;
          e.preventDefault();
          setFlipped(true);
        } else if (flipped && ["1", "2", "3", "4"].includes(e.key)) {
          e.preventDefault();
          handleGrade((Number(e.key) - 1) as SrsGrade);
        }
      } else if (mode === "quiz" && currentQuiz && !quizFinished) {
        if (quizSelected === null && ["1", "2", "3", "4"].includes(e.key)) {
          const idx = Number(e.key) - 1;
          const opt = currentQuiz.options[idx];
          if (opt) {
            e.preventDefault();
            handleQuizAnswer(opt);
          }
        } else if (quizSelected !== null && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          handleQuizNext();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    mode,
    currentStudyCard,
    studyFinished,
    flipped,
    handleGrade,
    currentQuiz,
    quizFinished,
    quizSelected,
    handleQuizAnswer,
    handleQuizNext,
  ]);

  const needle = query.trim().toLowerCase();
  const shown = needle ? cards.filter((c) => `${c.front}\n${c.back}`.toLowerCase().includes(needle)) : cards;

  // Runs an action and shows its error instead of failing silently.
  const attempt = (action: () => Promise<unknown>) => () => action().catch((error) => setNote(t.vocab_message_1(error)));

  const syncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    setNote("");
    try {
      const res = await invoke<VocabSyncResult>("vocab_sync");
      if (res && typeof res === "object") {
        setNote(t.vocab_sync_done(res.pushed, res.pulled));
      }
      await load();
    } catch (error) {
      setNote(t.vocab_message_1(error));
    } finally {
      setSyncing(false);
    }
  };

  const remove = (card: Card) =>
    attempt(async () => {
      await invoke("vocab_remove", { front: card.front, to: card.to });
      setQr(null);
      await load();
    })();

  const showQr = attempt(async () => {
    setNote("");
    setQr(await qrDeck(shown, lang));
  });

  const copyLink = attempt(async () => {
    await invoke("copy_text", { text: await deckLink(shown, lang), internal: true });
    setNote(t.vocab_message_2);
  });

  const openHere = attempt(async () => openUrl(await deckLink(shown, lang)));

  const exportCsv = attempt(async () => {
    const csv = await invoke<string>("vocab_export_csv");
    const content = csv.startsWith("\uFEFF") ? csv : `\uFEFF${csv}`;
    const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `swipelate-vocab-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNote(t.vocab_message_3(cards.length));
  });

  const exportJson = attempt(async () => {
    const json = JSON.stringify(cards, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `swipelate-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNote(t.vocab_message_4(cards.length));
  });

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target?.result as string;
        const importedCards: Card[] = JSON.parse(text);
        if (!Array.isArray(importedCards)) {
          setNote(t.vocab_message_5);
          return;
        }
        const added = await invoke<number>("vocab_import_cards", { newCards: importedCards });
        await load();
        setNote(t.vocab_message_6(added, importedCards.length - added));
      } catch (err) {
        setNote(t.vocab_message_7(err));
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const clearMatches = attempt(async () => {
    if (!confirmClearMatches) {
      setConfirmClearMatches(true);
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
      confirmTimer.current = setTimeout(() => setConfirmClearMatches(false), 4000);
      return;
    }
    setConfirmClearMatches(false);
    const count = await invoke<number>("vocab_clear_matches", { query: needle });
    setQuery("");
    setNote(t.vocab_message_8(count));
    await load();
  });

  const gradeLabels = [t.vocab_grade_0, t.vocab_grade_1, t.vocab_grade_2, t.vocab_grade_3];
  const lastSyncLabel =
    stats && stats.last_sync_at > 0
      ? t.vocab_sync_last(
          new Date(stats.last_sync_at).toLocaleTimeString(lang === "en" ? "en-US" : "vi-VN", {
            hour: "2-digit",
            minute: "2-digit",
          }),
        )
      : "";

  return (
    <section>
      <div className="vocab-header">
        <h2>{t.vocab_title}</h2>
        <div className="vocab-modes" role="tablist" aria-label={t.vocab_title}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "list"}
            onClick={() => setMode("list")}
          >
            {t.vocab_mode_list}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "study"}
            onClick={() => startStudySession(cards)}
            disabled={cards.length === 0}
          >
            {t.vocab_mode_study}
            {dueCount > 0 && <span className="vocab-badge">{dueCount}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "quiz"}
            onClick={() => startQuizSession(cards, reverse)}
            disabled={cards.length === 0}
          >
            {t.vocab_mode_quiz}
          </button>
        </div>
      </div>

      <div className="vocab-summary">
        <div className="vocab-summary-metrics">
          <div className="vocab-metric">
            <strong>{dueCount}</strong>
            <span>{t.vocab_stat_due}</span>
          </div>
          <div className="vocab-metric">
            <strong>{newQuotaLeft}</strong>
            <span>{t.vocab_stat_new}</span>
          </div>
          <div className="vocab-metric">
            <strong>{streakDays > 0 ? `🔥 ${t.vocab_streak_days(streakDays)}` : t.vocab_streak_days(0)}</strong>
            <span>{t.vocab_stat_streak}</span>
          </div>
        </div>
        <div className="vocab-sync-box">
          {stats && !stats.signed_in ? (
            <span className="vocab-sync-meta">{t.vocab_sync_signin_hint}</span>
          ) : (
            <>
              {lastSyncLabel && <span className="vocab-sync-meta">{lastSyncLabel}</span>}
              {stats && stats.pending_dirty > 0 && (
                <span className="vocab-sync-meta">· {t.vocab_sync_pending(stats.pending_dirty)}</span>
              )}
            </>
          )}
          <button
            type="button"
            onClick={syncNow}
            disabled={syncing || (stats !== null && !stats.signed_in)}
          >
            {syncing ? t.vocab_syncing : t.vocab_sync_now}
          </button>
        </div>
      </div>

      {mode === "list" && stats && <VocabStatsChart stats={stats} lang={lang} />}

      {note && <p className="note">{note}</p>}

      <input
        type="file"
        ref={fileInputRef}
        style={{ display: "none" }}
        accept="application/json,.json"
        onChange={handleImportJson}
      />

      {mode === "study" ? (
        <div className="flashcard-stage" role="tabpanel">
          <div className="flashcard-bar">
            <span>{currentStudyCard ? t.vocab_study_left(studyQueue.length) : ""}</span>
            <div className="flashcard-bar-actions">
              <button
                type="button"
                onClick={() => setReverse((r) => !r)}
              >
                {reverse ? t.vocab_study_reverse_back : t.vocab_study_reverse_front}
              </button>
              {currentStudyCard && (
                <button
                  type="button"
                  aria-label={t.vocab_study_speak}
                  onClick={() => speakCard(currentStudyCard)}
                >
                  🔊 {t.vocab_study_speak}
                </button>
              )}
            </div>
          </div>

          {studyFinished || !currentStudyCard ? (
            <div className="vocab-done">
              <p>🎉 {cards.some((c) => !c.srs || (c.srs && c.srs.due <= Date.now())) ? t.vocab_study_finished : t.vocab_study_done}</p>
              <button type="button" className="primary" onClick={() => startStudySession(cards)}>
                {t.vocab_study_restart}
              </button>
            </div>
          ) : (
            <>
              <div className="flashcard-scene">
                <button
                  type="button"
                  className="flashcard-btn"
                  aria-live="polite"
                  onClick={() => setFlipped(true)}
                >
                  <div className={`flashcard-inner${flipped ? " flipped" : ""}`}>
                    <div className="flashcard-front">
                      {reverse ? currentStudyCard.back : currentStudyCard.front}
                    </div>
                    {flipped && (
                      <div className="flashcard-back">
                        <div>{reverse ? currentStudyCard.front : currentStudyCard.back}</div>
                        {currentStudyCard.detail && (
                          <div className="flashcard-detail">{currentStudyCard.detail}</div>
                        )}
                      </div>
                    )}
                  </div>
                </button>
              </div>
              {!flipped ? (
                <p className="flashcard-hint">{t.vocab_study_flip_hint}</p>
              ) : (
                <div className="flashcard-grades">
                  {([0, 1, 2, 3] as SrsGrade[]).map((g) => {
                    const preview = formatInterval(sm2Next(currentStudyCard.srs, g).ivl, lang);
                    return (
                      <button
                        key={g}
                        type="button"
                        data-grade={g}
                        disabled={grading}
                        onClick={() => handleGrade(g)}
                      >
                        <span>{g + 1}. {gradeLabels[g]}</span>
                        <small>{preview}</small>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      ) : mode === "quiz" ? (
        <div className="flashcard-stage" role="tabpanel">
          {cards.length < 2 ? (
            <p className="help">{t.vocab_quiz_need_two}</p>
          ) : quizFinished || !currentQuiz ? (
            <div className="vocab-done">
              <p>🎉 {t.vocab_quiz_done(quizScore.right, quizScore.total)}</p>
              <button type="button" className="primary" onClick={() => startQuizSession(cards, reverse)}>
                {t.vocab_quiz_again}
              </button>
            </div>
          ) : (
            <>
              <div className="flashcard-bar">
                <span>
                  {quizIndex + 1}/{quizQuestions.length} · {quizScore.right}/{quizScore.total}
                </span>
                <div className="flashcard-bar-actions">
                  <button
                    type="button"
                    onClick={() => {
                      const nextRev = !reverse;
                      setReverse(nextRev);
                      startQuizSession(cards, nextRev);
                    }}
                  >
                    {reverse ? t.vocab_study_reverse_back : t.vocab_study_reverse_front}
                  </button>
                </div>
              </div>
              <div className="flashcard-inner">
                <div className="flashcard-front">
                  {reverse ? currentQuiz.card.back : currentQuiz.card.front}
                </div>
              </div>
              <div className="quiz-options">
                {currentQuiz.options.map((option, idx) => {
                  const optId = cardId(option);
                  const isCorrect = optId === cardId(currentQuiz.card);
                  let cls = "quiz-option";
                  if (quizSelected !== null) {
                    if (isCorrect) cls += " correct";
                    else if (quizSelected === optId) cls += " wrong";
                  }
                  return (
                    <button
                      key={optId}
                      type="button"
                      className={cls}
                      disabled={quizSelected !== null}
                      onClick={() => handleQuizAnswer(option)}
                    >
                      <span className="quiz-key">{idx + 1}.</span>
                      <span>{reverse ? option.front : option.back}</span>
                    </button>
                  );
                })}
              </div>
              {quizSelected !== null && (
                <button type="button" className="primary" onClick={handleQuizNext}>
                  {t.vocab_quiz_next}
                </button>
              )}
            </>
          )}
        </div>
      ) : cards.length === 0 ? (
        <>
          <p className="help">{t.vocab_empty}</p>
          <p className="row-buttons">
            <button onClick={() => fileInputRef.current?.click()}>
              {t.import_json}
            </button>
          </p>
        </>
      ) : (
        <>
          <input
            className="search"
            type="search"
            placeholder={t.vocab_search_ph(cards.length)}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              resetPage();
              setQr(null);
            }}
          />
          <p className="row-buttons">
            <button onClick={showQr} disabled={!shown.length}>
              {t.learn_phone}
            </button>
            <button onClick={copyLink} disabled={!shown.length}>
              {t.copy_link}
            </button>
            <button onClick={openHere} disabled={!shown.length}>
              {t.vocab_message_9}
            </button>
            <button onClick={exportCsv} disabled={!cards.length} title={t.vocab_csv_tip}>
              {t.export_csv}
            </button>
            <button onClick={exportJson} disabled={!cards.length} title={t.vocab_backup_tip}>
              {t.backup_json}
            </button>
            <button onClick={() => fileInputRef.current?.click()} title={t.vocab_import_tip}>
              {t.import_json}
            </button>
            {needle && (
              <button className="danger" onClick={clearMatches}>
                {confirmClearMatches ? t.confirm_action_again : t.clear_vocab_matches(shown.length)}
              </button>
            )}
          </p>
          {qr && qr.count === 0 && <p className="help">{t.vocab_message_10}</p>}
          {qr && qr.count > 0 && (
            <div className="qr">
              <div dangerouslySetInnerHTML={{ __html: qr.svg }} />
              <p className="help">
                {qr.count < shown.length
                  ? (t.vocab_message_11(qr.count, shown.length))
                  : (t.vocab_message_12(qr.count))}
              </p>
            </div>
          )}
          {shown.length === 0 ? (
            <p className="help">{t.no_vocab_matches}</p>
          ) : (
            <>
              <p className="help count-hint">
                {t.showing_vocab(Math.min(visibleCount, shown.length), shown.length)}
              </p>
              <ul className="history">
                {shown.slice(0, visibleCount).map((card) => (
                  <li key={`${card.to}-${card.front}`}>
                    <small>
                      {new Date(card.at * 1000).toLocaleDateString(t.vocab_message_13)} · {card.from.toUpperCase()} → {card.to.toUpperCase()} ·{" "}
                      <button className="link" onClick={() => remove(card)}>
                        {t.vocab_message_14}
                      </button>
                    </small>
                    <p className="from">{card.front}</p>
                    <p>{card.back}</p>
                    {card.detail && <p className="detail">{card.detail}</p>}
                  </li>
                ))}
              </ul>
              {shown.length > visibleCount && (
                <div className="pagination">
                  <button onClick={loadMore}>
                    {t.load_more(40, shown.length - visibleCount)}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
