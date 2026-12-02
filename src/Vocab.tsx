import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { deckLink, qrDeck } from "./deck";
import type { Card } from "./types";
import { AppLanguage, useT } from "./i18n";
import { usePagination } from "./usePagination";

/** Saved words: search, remove, export, import, and send to the phone as flashcards. */
export default function Vocab({ lang = "vi" }: { lang?: AppLanguage }) {
  const t = useT(lang);
  const [cards, setCards] = useState<Card[]>([]);
  const [query, setQuery] = useState("");
  const [qr, setQr] = useState<{ count: number; svg: string } | null>(null);
  const [note, setNote] = useState("");
  const { visibleCount, loadMore, reset: resetPage } = usePagination(40);
  const [confirmClearMatches, setConfirmClearMatches] = useState(false);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => { if (confirmTimer.current) clearTimeout(confirmTimer.current); }, []);

  const load = () =>
    invoke<Card[]>("vocab_list")
      .then(setCards)
      .catch((error) => setNote(String(error)));

  useEffect(() => {
    load();
    const unlisten = listen("vocab-changed", load);
    return () => {
      unlisten.then((off) => off());
    };
  }, []);

  const needle = query.trim().toLowerCase();
  const shown = needle ? cards.filter((c) => `${c.front}\n${c.back}`.toLowerCase().includes(needle)) : cards;

  // Runs an action and shows its error instead of failing silently.
  const attempt = (action: () => Promise<unknown>) => () => action().catch((error) => setNote(t.vocab_message_1(error)));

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

  return (
    <section>
      <h2>{t.vocab_title}</h2>
      {note && <p className="note">{note}</p>}
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: "none" }}
        accept="application/json,.json"
        onChange={handleImportJson}
      />
      {cards.length === 0 ? (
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
