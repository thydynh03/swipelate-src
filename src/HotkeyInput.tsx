import { useEffect, useRef, useState } from "react";
import { formatHotkey, shortcutFrom } from "./hotkey";

type Props = {
  value: string;
  onChange: (next: string) => void;
  title?: string;
  placeholder?: string;
  clearable?: boolean;
  invalidHint?: string;
};

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);

/**
 * Keyboard-accessible shortcut recorder: never traps Tab/Shift+Tab, blurs on
 * Escape, optionally clears on Backspace/Delete, and signals invalid keys.
 */
export function HotkeyInput({
  value,
  onChange,
  title,
  placeholder,
  clearable = false,
  invalidHint,
}: Props) {
  const [invalid, setInvalid] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const flashInvalid = () => {
    setInvalid(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setInvalid(false), 1600);
  };

  return (
    <span className="hotkey-wrap">
      <input
        className={invalid ? "hotkey hotkey-invalid" : "hotkey"}
        title={invalid && invalidHint ? invalidHint : title}
        placeholder={placeholder}
        readOnly
        aria-invalid={invalid || undefined}
        value={formatHotkey(value)}
        onBlur={() => setInvalid(false)}
        onKeyDown={(event) => {
          // Never trap keyboard navigation.
          if (event.key === "Tab") return;
          if (event.key === "Escape") {
            event.preventDefault();
            setInvalid(false);
            event.currentTarget.blur();
            return;
          }
          event.preventDefault();
          if (clearable && (event.key === "Backspace" || event.key === "Delete")) {
            setInvalid(false);
            onChange("");
            return;
          }
          if (MODIFIER_KEYS.has(event.key)) return;
          const shortcut = shortcutFrom(event);
          if (shortcut) {
            setInvalid(false);
            onChange(shortcut);
          } else {
            flashInvalid();
          }
        }}
      />
      {invalid && invalidHint && (
        <span className="hotkey-feedback" role="status" aria-live="polite">
          {invalidHint}
        </span>
      )}
    </span>
  );
}
