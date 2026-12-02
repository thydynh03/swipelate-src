import { useEffect, useRef, useState } from "react";

/**
 * Keeps a text field synced with external config updates while debouncing edits
 * and flushing pending changes on blur, window hide, or unmount.
 */
function useSyncedDraft(
  value: string,
  onCommit: (next: string) => void,
  normalize: (raw: string) => string = (raw) => raw.trim(),
) {
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value);
  const valueRef = useRef(value);
  const dirtyRef = useRef(false);
  const editBaseRef = useRef(value);
  const focusedRef = useRef(false);
  const lastCommittedRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const onCommitRef = useRef(onCommit);
  const normalizeRef = useRef(normalize);
  valueRef.current = value;
  onCommitRef.current = onCommit;
  normalizeRef.current = normalize;

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const flush = () => {
    clearTimer();
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    // A newer external value wins even if blur/unmount precedes the sync effect.
    if (valueRef.current !== editBaseRef.current && valueRef.current !== lastCommittedRef.current) return;
    const next = normalizeRef.current(draftRef.current);
    if (next !== valueRef.current) {
      lastCommittedRef.current = next;
      onCommitRef.current(next);
    }
    if (!focusedRef.current) {
      draftRef.current = next;
      setDraft(next);
    }
  };

  useEffect(() => {
    if (value === lastCommittedRef.current) {
      if (!focusedRef.current && !dirtyRef.current) {
        draftRef.current = value;
        setDraft(value);
      }
      return;
    }
    clearTimer();
    dirtyRef.current = false;
    draftRef.current = value;
    setDraft(value);
  }, [value]);

  useEffect(() => {
    const onHide = () => {
      if (document.hidden) flush();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", onHide);
      flush();
    };
  }, []);

  const onChange = (next: string) => {
    if (!dirtyRef.current) editBaseRef.current = valueRef.current;
    draftRef.current = next;
    setDraft(next);
    dirtyRef.current = true;
    clearTimer();
    timerRef.current = window.setTimeout(flush, 300);
  };

  const onFocus = () => {
    focusedRef.current = true;
  };

  const onBlur = () => {
    focusedRef.current = false;
    flush();
    const normalized = normalizeRef.current(draftRef.current);
    if (!dirtyRef.current && draftRef.current !== normalized) {
      draftRef.current = normalized;
      setDraft(normalized);
    }
  };

  return { draft, onChange, onFocus, onBlur };
}

export function DraftInput({
  value,
  onCommit,
  type = "text",
  placeholder,
}: {
  value: string;
  onCommit: (next: string) => void;
  type?: string;
  placeholder?: string;
}) {
  const { draft, onChange, onFocus, onBlur } = useSyncedDraft(value, onCommit);
  return (
    <input
      type={type}
      placeholder={placeholder}
      value={draft}
      onChange={(e) => onChange(e.target.value)}
      onFocus={onFocus}
      onBlur={onBlur}
    />
  );
}

export function DraftTextarea({
  value,
  onCommit,
  rows,
  normalize,
}: {
  value: string;
  onCommit: (next: string) => void;
  rows?: number;
  normalize?: (raw: string) => string;
}) {
  const { draft, onChange, onFocus, onBlur } = useSyncedDraft(value, onCommit, normalize);
  return (
    <textarea
      rows={rows}
      value={draft}
      onChange={(e) => onChange(e.target.value)}
      onFocus={onFocus}
      onBlur={onBlur}
    />
  );
}
