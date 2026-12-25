export type DictEntry = { pos: string; terms: string[] };

export type RichRun = {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
};

export type RichText = {
  source: RichRun[];
  result: RichRun[];
};

export type Translation = {
  text: string;
  from: string;
  to: string;
  engine: string;
  phonetic: string | null;
  dict: DictEntry[];
  definitions: DictEntry[];
  note: string | null;
  context?: TranslationContext | null;
  rich?: RichText | null;
};

export type TranslationContext = {
  sentence: string;
  translation: string;
  meaning: string | null;
  engine: string;
  highlight?: string | null;
};

export type PopupState =
  | { mode: "hidden" }
  | { mode: "icon" }
  | { mode: "loading"; source: string }
  | { mode: "result"; source: string; result: Translation; partial?: boolean; imageGeneration?: number | null; replaceable?: boolean }
  | { mode: "error"; source: string; message: string }
  | { mode: "notice"; source: string; message: string }
  | { mode: "polish"; source: string; replaceable?: boolean };

export type PolishTone = "fix" | "professional" | "polite" | "concise" | "friendly";

export const POLISH_TONES: PolishTone[] = ["fix", "professional", "polite", "concise", "friendly"];

export type Polished = {
  text: string;
  changes: { from: string; to: string; why: string }[];
  /** The new text translated back into the primary language. */
  meaning: string;
  warning: string | null;
  engine: string;
  /** Pro calls left this month, when Swipelate Pro answered. */
  remaining?: number | null;
  /** Polishes this one cost on Swipelate Pro: 2 for a text over 400 characters. */
  weight?: number | null;
};

export type Profile = { app: string; engine: string; primary_lang: string; tone?: string };

export type Settings = {
  hotkey: string;
  ocr_hotkey: string;
  auto_trigger: boolean;
  hover_translate: boolean;
  engine: string;
  fallback_offline: boolean;
  primary_lang: string;
  secondary_lang: string;
  deepl_key: string;
  anthropic_key: string;
  excluded_apps: string[];
  save_history: boolean;
  history_retention_days: number;
  history_max_entries: number;
  usage_stats: boolean;
  send_computer_name: boolean;
  theme: "system" | "light" | "dark";
  app_language: "vi" | "en";
  english_definitions: boolean;
  oxford_app_id: string;
  oxford_app_key: string;
  window_hotkey: string;
  live_hotkey: string;
  clipboard_hotkey: string;
  instant_translate: boolean;
  hover_sentence: boolean;
  listen_hide_captions: boolean;
  explain_in_context: boolean;
  check_updates: boolean;
  popup_font_size: number;
  popup_opacity: number;
  openai_base: string;
  openai_key: string;
  openai_model: string;
  profiles: Profile[];
  polish_hotkey: string;
  quit_hotkey: string;
  polish_tone: PolishTone;
  polish_engine: "auto" | "claude" | "openai" | "pro" | "languagetool";
  writing_model: string;
  /** The session token never reaches this side; only the email. */
  account_email: string;
};

/** The Swipelate account, as `/me` reports it. */
export type Account = {
  email: string;
  plan: "free" | "pro";
  pro_until: string;
  /** Set for 3 days after Pro ends. */
  grace_until?: string;
  trial_left: number;
  remaining: number;
  /** 3,000 plus the polishes bought this month. */
  monthly_limit: number;
  topup?: number;
  daily_limit?: number;
  daily_left?: number;
  resets_at?: string;
  /** Other devices signed out by this sign-in. */
  signed_out?: number;
  /** Features that need Pro right now (switched in the admin page). */
  pro_only?: { polish: boolean; live: boolean };
};

export type CheckoutSession = {
  provider: string;
  url: string;
  order_code: string;
  amount: number;
  description: string;
  bank: string;
  account: string;
  holder: string;
  qr_url: string;
  qr_data_url: string;
};

export type OrderStatus = {
  ref: string;
  plan: string;
  months: number;
  amount: number;
  currency: string;
  status: string;
  bank: string;
  account: string;
  holder: string;
  qr_url: string;
  paid_at?: number | null;
};

export type UserPayment = {
  id: number;
  provider: string;
  provider_ref: string;
  plan: string;
  amount: number;
  currency: string;
  created_at: number;
  paid_at?: number | null;
};

export type RefundRequestItem = {
  id?: number | null;
  payment_id?: number | null;
  order_ref: string;
  reason: string;
  bank_name: string;
  bank_account: string;
  bank_holder: string;
  has_qr: boolean;
  status: string;
  admin_note: string;
  created_at: number;
  updated_at: number;
};

export type MyPayments = {
  payments: UserPayment[];
  refunds: RefundRequestItem[];
};

export type UpdateInfo = {
  assigned: boolean;
  current: string;
  latest: string;
  available: boolean;
  notes: string;
  published: string;
  page: string;
};

export type HistoryEntry = {
  at: number;
  source: string;
  text: string;
  from: string;
  to: string;
  engine: string;
  /** "polish" for a text fixed or rewritten by "Trau chuốt". */
  kind?: "translate" | "polish";
};

export const LANGUAGES: [string, string][] = [
  ["vi", "Tiếng Việt"],
  ["en", "Tiếng Anh"],
  ["ja", "Tiếng Nhật"],
  ["ko", "Tiếng Hàn"],
  ["zh", "Tiếng Trung"],
  ["fr", "Tiếng Pháp"],
  ["de", "Tiếng Đức"],
  ["es", "Tiếng Tây Ban Nha"],
  ["pt", "Tiếng Bồ Đào Nha"],
  ["it", "Tiếng Ý"],
  ["ru", "Tiếng Nga"],
  ["th", "Tiếng Thái"],
  ["id", "Tiếng Indonesia"],
  ["ms", "Tiếng Mã Lai"],
  ["hi", "Tiếng Hindi"],
  ["ar", "Tiếng Ả Rập"],
  ["tr", "Tiếng Thổ Nhĩ Kỳ"],
  ["nl", "Tiếng Hà Lan"],
  ["pl", "Tiếng Ba Lan"],
  ["uk", "Tiếng Ukraina"],
];

export const LANGUAGES_EN: [string, string][] = [
  ["vi", "Vietnamese"],
  ["en", "English"],
  ["ja", "Japanese"],
  ["ko", "Korean"],
  ["zh", "Chinese"],
  ["fr", "French"],
  ["de", "German"],
  ["es", "Spanish"],
  ["pt", "Portuguese"],
  ["it", "Italian"],
  ["ru", "Russian"],
  ["th", "Thai"],
  ["id", "Indonesian"],
  ["ms", "Malay"],
  ["hi", "Hindi"],
  ["ar", "Arabic"],
  ["tr", "Turkish"],
  ["nl", "Dutch"],
  ["pl", "Polish"],
  ["uk", "Ukrainian"],
];

export const ENGINE_NAMES: Record<string, string> = {
  google: "Google",
  deepl: "DeepL",
  claude: "Claude",
  offline: "Offline",
  openai: "AI (OpenAI API)",
};

/** Engines that can polish; LanguageTool only fixes grammar. */
export const WRITING_ENGINE_NAMES: Record<string, string> = {
  claude: "Claude",
  openai: "AI (OpenAI API)",
  pro: "Swipelate Pro",
  languagetool: "LanguageTool",
};

export function langName(code: string, appLang?: string): string {
  const base = code.toLowerCase().split("-")[0];
  const list = appLang === "en" ? LANGUAGES_EN : LANGUAGES;
  return list.find(([c]) => c === base)?.[1] ?? code.toUpperCase();
}

import type { DailyStat, SrsState } from "./srs";

export type Card = {
  at: number;
  front: string;
  back: string;
  detail: string;
  from: string;
  to: string;
  created_at?: number;
  updated_at?: number;
  deleted_at?: number | null;
  srs?: SrsState | null;
  dirty?: boolean;
};

export type VocabStatsSummary = {
  total: number;
  new_count: number;
  due_count: number;
  learning_count: number;
  mastered_count: number;
  streak_current: number;
  streak_longest: number;
  retention_7d: number | null;
  retention_30d: number | null;
  today: DailyStat;
  history: DailyStat[];
  last_sync_at: number;
  pending_dirty: number;
  signed_in: boolean;
};

export type VocabSyncResult = {
  synced_at: number;
  pushed: number;
  pulled: number;
};

export type ExtensionBridgeStatus = {
  supported: boolean;
  running: boolean;
  paired: boolean;
  port: number;
  pairing_code: string | null;
  expires_in_secs: number | null;
};

export type ExtensionPairingCodeInfo = {
  code: string;
  expires_in_secs: number;
  port: number;
};
