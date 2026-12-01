import type { AppLanguage } from "./i18n";

export const SPEAKER_LANGUAGES: [string, string][] = [
  ["en-US", "English (US)"],
  ["en-GB", "English (UK)"],
  ["en-IN", "English (India)"],
  ["ja-JP", "日本語"],
  ["zh-CN", "中文 (简体)"],
  ["zh-TW", "中文 (繁體)"],
  ["ko-KR", "한국어"],
  ["fr-FR", "Français"],
  ["de-DE", "Deutsch"],
  ["es-ES", "Español"],
  ["it-IT", "Italiano"],
  ["pt-BR", "Português (Brasil)"],
];

const EXTRA_LABELS: Record<string, string> = {
  "vi-vn": "Tiếng Việt",
};

function formatLocaleName(code: string, appLang: AppLanguage): string {
  const known = SPEAKER_LANGUAGES.find(([c]) => c.toLowerCase() === code.toLowerCase())?.[1]
    ?? EXTRA_LABELS[code.toLowerCase()];
  if (known) return known;
  try {
    const names = new Intl.DisplayNames([appLang === "en" ? "en" : "vi"], { type: "language" });
    return names.of(code) || code;
  } catch {
    return code;
  }
}

export type SpeakerOption = {
  code: string;
  label: string;
};

/**
 * Merges locales returned by `caption_languages()` with the default list.
 * On macOS, `available` contains SFSpeechRecognizer supported locales (no download suffix).
 * On Windows, `available` contains installed speech packs; uninstalled options note download.
 */
export function buildSpeakerOptions({
  available,
  current,
  isMac,
  appLang,
  downloadLabel,
}: {
  available: string[];
  current: string;
  isMac: boolean;
  appLang: AppLanguage;
  downloadLabel: string;
}): SpeakerOption[] {
  const installedSet = new Set(available.map((code) => code.toLowerCase()));
  const seen = new Set<string>();
  const orderedCodes: string[] = [];

  const pushUnique = (code: string) => {
    const trimmed = code.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    orderedCodes.push(trimmed);
  };

  if (isMac && available.length > 0) {
    for (const [code] of SPEAKER_LANGUAGES) {
      const matched = available.find((item) => item.toLowerCase() === code.toLowerCase());
      if (matched) pushUnique(matched);
    }
    for (const code of available) pushUnique(code);
    pushUnique(current);
  } else {
    for (const [code] of SPEAKER_LANGUAGES) pushUnique(code);
    for (const code of available) pushUnique(code);
    pushUnique(current);
  }

  return orderedCodes.map((code) => {
    const baseName = formatLocaleName(code, appLang);
    const needsDownload = !isMac && !installedSet.has(code.toLowerCase());
    return {
      code,
      label: needsDownload ? `${baseName} (${downloadLabel})` : baseName,
    };
  });
}
