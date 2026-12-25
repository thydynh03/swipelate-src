import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DraftInput, DraftTextarea } from "./DraftField";
import { createSettingsSync } from "./settingsSync";
import { ENGINE_NAMES, ExtensionBridgeStatus, ExtensionPairingCodeInfo, HistoryEntry, UpdateInfo, LANGUAGES, POLISH_TONES, Profile, Settings as Config, Translation, WRITING_ENGINE_NAMES, langName } from "./types";
import Writing from "./Writing";
import Account from "./Account";
import OfflineModels from "./OfflineModels";
import Subtitles from "./Subtitles";
import Vocab from "./Vocab";
import { IconBug, IconCopy, IconAbout, IconAccount, IconEngine, IconGeneral, IconGlobe, IconHistory, IconMoon, IconPen, IconSubtitles, IconSun, IconVocab } from "./icons";
import { AppLanguage, getStrings, useT } from "./i18n";
import { formatHotkey, IS_MAC } from "./hotkey";
import { HotkeyInput } from "./HotkeyInput";
import { FirstRunOfflineBanner } from "./FirstRunOfflineBanner";
import { cleanNotes } from "./notes";
import { usePagination } from "./usePagination";
import { useUpdateProgress } from "./useUpdateProgress";

type Tab = "general" | "engine" | "writing" | "subtitles" | "vocab" | "history" | "account" | "about";
const TABS: Tab[] = ["general", "engine", "writing", "subtitles", "vocab", "history", "account", "about"];

const TAB_ICONS: Record<Tab, React.ReactNode> = {
  general: <IconGeneral size={15} />,
  engine: <IconEngine size={15} />,
  writing: <IconPen size={15} />,
  account: <IconAccount size={15} />,
  subtitles: <IconSubtitles size={15} />,
  vocab: <IconVocab size={15} />,
  history: <IconHistory size={15} />,
  about: <IconAbout size={15} />,
};

const SITE = "https://swipelate.com/";

function isSafeGitHubUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "github.com" && !parsed.username && !parsed.password && !parsed.port;
  } catch {
    return false;
  }
}

function About({
  shareName, setShareName,
  checkUpdates,
  setCheckUpdates,
  lang = "vi",
}: {
  shareName: boolean;
  setShareName: (on: boolean) => void;
  checkUpdates: boolean;
  setCheckUpdates: (on: boolean) => void;
  lang?: AppLanguage;
}) {
  const t = useT(lang);
  const [deviceId, setDeviceId] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const { busy, setBusy, progress, status, setStatus, install } = useUpdateProgress(t);
  // Installed from the Microsoft Store, which does the updating.
  const [store, setStore] = useState(false);

  const check = async () => {
    setBusy(true);
    setStatus(t.checking);
    try {
      const info = await invoke<UpdateInfo>("update_check");
      setUpdate(info);
      setStatus(info.available ? "" : t.up_to_date(info.current));
    } catch (error) {
      setStatus(t.settings_message_1(error));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    getVersion().then(setVersion);
    invoke<string>("device_id").then(setDeviceId).catch(() => setCopyStatus(t.device_id_unavailable));
    invoke<boolean>("store_build").then(async (packaged) => {
      setStore(packaged);
      if (packaged) return;
      const cached = await invoke<UpdateInfo | null>("update_latest").catch(() => null);
      if (cached) {
        setUpdate(cached);
        setStatus(cached.available ? "" : t.up_to_date(cached.current));
      } else if (checkUpdates) {
        void check();
      }
    });
  }, []);

  return (
    <section>
      <h2>{t.about_title}</h2>
      <p>{t.about_version(version)}</p>
      <p>{t.device_id}: <code>{deviceId}</code> <button disabled={!deviceId} onClick={async () => {
        try { await invoke("copy_text", { text: deviceId, internal: true }); setCopyStatus(t.polish_copied); }
        catch { setCopyStatus(t.clipboard_message_6); }
      }}><IconCopy size={14} /> {t.polish_copy}</button></p>
      {copyStatus && <p className="help" role="status">{copyStatus}</p>}
      <label className="row"><span>{t.send_computer_name}</span><input type="checkbox" checked={shareName} onChange={e => setShareName(e.target.checked)} /></label>
      <p className="help">{t.send_computer_name_help}</p>

      {store ? (
        <div className="update">
          <p className="help">{t.store_notice}</p>
          <button onClick={async () => {
            setStatus("");
            try { await openUrl("ms-windows-store://pdp/?ProductId=9NWX2CTRQ2RX"); }
            catch { setStatus(t.store_open_failed); }
          }}>{t.open_store}</button>
          {status && <p className="help" role="status">{status}</p>}
        </div>
      ) : (
        <div className="update">
          {update?.available ? (
            <>
              <p>
                <strong>{t.new_version_available(update.latest)}</strong>
                {update.published && (
                  <small> · {new Date(update.published).toLocaleDateString(t.settings_message_2)}</small>
                )}
              </p>
              {update.assigned && <p className="help">{t.update_assigned_notice(update.current, update.latest)}</p>}
              {cleanNotes(update.notes) && <pre className="notes">{cleanNotes(update.notes, 20)}</pre>}
              <div className="actions">
                <button className="primary" onClick={install} disabled={busy}>
                  {t.downloading_installer(progress)}
                </button>
                {isSafeGitHubUrl(update.page) && (
                  <button onClick={() => openUrl(update.page)}>{t.view_release_notes}</button>
                )}
              </div>
              <p className="help">{t.about_notice}</p>
            </>
          ) : (
            <div className="actions">
              <button onClick={check} disabled={busy}>
                {t.check_btn}
              </button>
            </div>
          )}
          {status && <p className="help">{status}</p>}
          <label className="row">
            <span>{t.auto_check_update}</span>
            <input type="checkbox" checked={checkUpdates} onChange={(e) => setCheckUpdates(e.target.checked)} />
          </label>
        </div>
      )}

      <p className="help">{t.about_license_text}</p>
      <p className="help">{t.about_dict_license}</p>
      <div className="actions">
        <button onClick={() => openUrl(`${SITE}docs.html`)}>{t.about_docs}</button>
        <button onClick={() => openUrl(`${SITE}license.html`)}>{t.about_license}</button>
        <button onClick={() => openUrl(`${SITE}privacy.html`)}>{t.about_privacy}</button>
        <button onClick={() => invoke("open_bug_report")}>{t.about_report}</button>
      </div>
    </section>
  );
}

function getEngines(lang: AppLanguage = "vi"): { id: string; hint: string }[] {
  const t = getStrings(lang);
  return [
    {
      id: "google",
      hint: t.settings_message_3,
    },
    { id: "deepl", hint: t.settings_message_4 },
    {
      id: "claude",
      hint: t.settings_message_5,
    },
    { id: "offline", hint: t.settings_message_6 },
    {
      id: "openai",
      hint: t.settings_message_7,
    },
  ];
}


function ProfileRow({
  profile,
  appLang,
  t,
  onChange,
  onRemove,
}: {
  profile: Profile;
  appLang: AppLanguage;
  t: ReturnType<typeof useT>;
  onChange: (patch: Partial<Profile>) => void;
  onRemove: () => void;
}) {
  const [app, setApp] = useState(profile.app);
  useEffect(() => {
    setApp(profile.app);
  }, [profile.app]);
  const commitApp = () => {
    const trimmed = app.trim().toLowerCase();
    setApp(trimmed);
    if (trimmed !== profile.app) onChange({ app: trimmed });
  };
  return (
    <div className="profile" style={{ marginBottom: "8px" }}>
      <input
        aria-label={t.profile_executable}
        placeholder={IS_MAC ? "google chrome" : "chrome.exe"}
        value={app}
        onChange={(e) => setApp(e.target.value)}
        onBlur={commitApp}
      />
      <select aria-label={t.profile_engine} value={profile.engine} onChange={(e) => onChange({ engine: e.target.value })}>
        <option value="">{t.default_engine}</option>
        {Object.entries(ENGINE_NAMES).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      <select
        aria-label={t.profile_target}
        value={profile.primary_lang}
        onChange={(e) => onChange({ primary_lang: e.target.value })}
      >
        <option value="">{t.default_lang}</option>
        {LANGUAGES.map(([code]) => (
          <option key={code} value={code}>
            {langName(code, appLang)}
          </option>
        ))}
      </select>
      <select aria-label={t.profile_tone} value={profile.tone ?? ""} onChange={(e) => onChange({ tone: e.target.value })}>
        <option value="">{t.profile_default_tone}</option>
        {POLISH_TONES.map((tone) => (
          <option key={tone} value={tone}>
            {t[`polish_tone_${tone}`]}
          </option>
        ))}
      </select>
      <button onClick={onRemove}>{t.remove_profile}</button>
    </div>
  );
}

function formatBridgeCountdown(secs: number): string {
  const clamped = Math.max(0, Math.floor(secs));
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

export function ExtensionBridgeCard({ t, isMac = IS_MAC }: { t: ReturnType<typeof useT>; isMac?: boolean }) {
  const [status, setStatus] = useState<ExtensionBridgeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");
  const [error, setError] = useState("");

  const refreshStatus = async () => {
    try {
      const next = await invoke<ExtensionBridgeStatus | null>("extension_bridge_status");
      if (next && typeof next.supported === "boolean") {
        setStatus(next);
      }
    } catch {
      // Ignore transient status errors on mount or partial test mocks.
    }
  };

  useEffect(() => {
    if (isMac) return;
    void refreshStatus();
    const onFocus = () => {
      void refreshStatus();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isMac]);

  const hasActiveCode = Boolean(!isMac && status?.supported && status.pairing_code);
  useEffect(() => {
    if (!hasActiveCode) return;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      setStatus((prev) => {
        if (!prev?.pairing_code) return prev;
        const nextSecs = Math.max(0, (prev.expires_in_secs ?? 1) - 1);
        if (nextSecs === 0) {
          return { ...prev, pairing_code: null, expires_in_secs: null };
        }
        return { ...prev, expires_in_secs: nextSecs };
      });
      if (ticks % 2 === 0) {
        void refreshStatus();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [hasActiveCode]);

  if (isMac || status?.supported === false) {
    return (
      <div className="card-box" data-testid="extension-bridge-card">
        <h3>
          <span>{t.extension_bridge_title}</span>
          <span className="badge-tag">{t.extension_bridge_unsupported_badge}</span>
        </h3>
        <p className="help" style={{ margin: 0 }}>{t.extension_bridge_unsupported}</p>
      </div>
    );
  }

  const generateCode = async () => {
    setBusy(true);
    setError("");
    setCopyNotice("");
    try {
      const info = await invoke<ExtensionPairingCodeInfo>("extension_bridge_generate_code");
      setStatus((prev) => ({
        supported: prev?.supported ?? true,
        running: prev?.running ?? true,
        paired: prev?.paired ?? false,
        port: info.port,
        pairing_code: info.code,
        expires_in_secs: info.expires_in_secs,
      }));
    } catch (err) {
      setError(t.extension_bridge_error(err));
    } finally {
      setBusy(false);
    }
  };

  const copyCode = async () => {
    if (!status?.pairing_code) return;
    setCopyNotice("");
    try {
      await invoke("copy_text", { text: status.pairing_code, internal: true });
      setCopyNotice(t.polish_copied);
    } catch {
      setCopyNotice(t.clipboard_message_6);
    }
  };

  const revoke = async () => {
    setBusy(true);
    setError("");
    setCopyNotice("");
    try {
      const next = await invoke<ExtensionBridgeStatus>("extension_bridge_revoke");
      setStatus(next);
    } catch (err) {
      setError(t.extension_bridge_error(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card-box" data-testid="extension-bridge-card">
      <h3>
        <span>{t.extension_bridge_title}</span>
        <span className={status?.paired ? "badge-tag success" : "badge-tag"}>
          {status?.paired ? t.extension_bridge_paired : t.extension_bridge_not_paired}
        </span>
      </h3>
      <p className="help" style={{ margin: "0 0 8px", fontSize: "12px" }}>{t.extension_bridge_desc}</p>
      {status && (
        <p className="help" style={{ margin: "0 0 10px", fontSize: "12px" }}>
          {status.running ? t.extension_bridge_running(status.port) : t.extension_bridge_not_running(status.port)}
        </p>
      )}
      {status?.pairing_code && (
        <div style={{ marginBottom: "10px" }}>
          <div className="actions" style={{ alignItems: "center", marginBottom: "6px" }}>
            <code data-testid="extension-pairing-code" style={{ fontSize: "18px", fontWeight: 700, letterSpacing: "0.2em", padding: "4px 10px" }}>
              {status.pairing_code}
            </code>
            <button type="button" onClick={copyCode}>
              <IconCopy size={14} /> {t.polish_copy}
            </button>
            {copyNotice && <span className="help" role="status">{copyNotice}</span>}
          </div>
          <p className="help" style={{ margin: 0, fontSize: "12px" }}>
            {t.extension_bridge_code_hint(formatBridgeCountdown(status.expires_in_secs ?? 300))}
          </p>
        </div>
      )}
      <div className="actions">
        {status?.paired ? (
          <button type="button" className="danger" onClick={revoke} disabled={busy}>
            {t.extension_bridge_disconnect}
          </button>
        ) : (
          <button type="button" className="primary" onClick={generateCode} disabled={busy || !status?.running}>
            {t.extension_bridge_generate_code}
          </button>
        )}
      </div>
      {error && <p className="error" role="alert" style={{ marginTop: "8px" }}>{error}</p>}
    </div>
  );
}

export default function Settings() {
  const [tab, setTab] = useState<Tab>("general");
  // The version the app was updated from, until the notice about it is dismissed.
  const [updatedFrom, setUpdatedFrom] = useState<string | null>(null);
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion().then(setVersion);
    invoke<string | null>("updated_from").then((previous) => {
      if (previous === null) return;
      setUpdatedFrom(previous);
      setTab("about");
    });
  }, []);
  const [config, setConfig] = useState<Config | null>(null);
  const syncRef = useRef<ReturnType<typeof createSettingsSync<Config, string[]>> | null>(null);
  if (!syncRef.current) {
    syncRef.current = createSettingsSync(
      () => invoke<Config>("get_settings"),
      (settings, patch) => invoke<string[]>("save_settings", { settings, patch }),
      setConfig,
    );
  }
  const [autostart, setAutostart] = useState(false);
  const [perms, setPerms] = useState<{
    accessibility: boolean;
    input_monitoring: boolean;
    screen_recording: boolean;
    speech_recognition: boolean;
  } | null>(null);
  const loadPerms = () => {
    if (IS_MAC) invoke<typeof perms>("get_permissions").then(setPerms).catch(() => {});
  };
  const [status, setStatus] = useState("");
  const [sample, setSample] = useState("The quick brown fox jumps over the lazy dog.");
  const [sampleResult, setSampleResult] = useState<Translation | null>(null);
  const [sampleError, setSampleError] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyQuery, setHistoryQuery] = useState("");
  const { visibleCount: historyVisibleCount, loadMore: loadMoreHistory, reset: resetHistoryPage } = usePagination(40);
  const [confirmClear, setConfirmClear] = useState<"filtered" | "all" | null>(null);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armConfirm = (kind: "filtered" | "all") => {
    setConfirmClear(kind);
    if (confirmTimer.current) clearTimeout(confirmTimer.current);
    confirmTimer.current = setTimeout(() => setConfirmClear(null), 4000);
  };
  useEffect(() => () => { if (confirmTimer.current) clearTimeout(confirmTimer.current); }, []);
  const nextProfileKey = useRef(1);
  const profileKeys = useRef<number[]>([]);
  const [enhancedMode, setEnhancedMode] = useState<boolean>(() => {
    return localStorage.getItem("swipelate-enhanced-mode") === "true";
  });

  const toggleEnhancedMode = () => {
    setEnhancedMode((prev) => {
      const next = !prev;
      localStorage.setItem("swipelate-enhanced-mode", String(next));
      return next;
    });
  };

  const load = () => syncRef.current!.refresh().catch(() => {});

  useEffect(() => {
    const opened = listen("show-update", () => setTab("about"));
    // The popup asks for a tab, e.g. "writing" when no AI key is set.
    const asked = listen<string>("settings-tab", (event) => {
      if (TABS.includes(event.payload as Tab)) setTab(event.payload as Tab);
    });
    return () => {
      opened.then((off) => off());
      asked.then((off) => off());
    };
  }, []);

  useEffect(() => {
    load();
    invoke<boolean>("autostart_get").then(setAutostart).catch(() => {});
    loadPerms();
    const unlisten = listen("settings-changed", load);
    return () => {
      unlisten.then((off) => off());
    };
  }, []);

  useEffect(() => {
    if (tab !== "history") return;
    const loadHistory = () => invoke<HistoryEntry[]>("history_list").then(setHistory).catch(() => {});
    loadHistory();
    resetHistoryPage();
    const unlisten = listen("history-changed", loadHistory);
    return () => {
      unlisten.then((off) => off());
    };
  }, [tab]);

  if (!config) return null;

  const appLang: AppLanguage = (config.app_language as AppLanguage) || "vi";
  const t = useT(appLang);

  const historyNeedle = historyQuery.trim().toLowerCase();
  const filteredHistory = history.filter((entry) => `${entry.source}\n${entry.text}`.toLowerCase().includes(historyNeedle));

  const update = async (patch: Partial<Config>) => {
    try {
      const failed = await syncRef.current!.update(patch);
      setStatus(failed.length ? t.status_hotkey_conflict(failed.map((s) => formatHotkey(s)).join(", ")) : t.status_saved);
    } catch {
      setStatus(t.settings_message_8);
    }
  };

  const toggleAutostart = async (on: boolean) => {
    try {
      setAutostart(await invoke<boolean>("autostart_set", { on }));
    } catch (error) {
      setStatus(String(error));
    }
  };

  const runSample = async () => {
    setBusy(true);
    setSampleError("");
    setSampleResult(null);
    try {
      setSampleResult(await invoke<Translation>("translate_now", { text: sample }));
    } catch (error) {
      setSampleError(String(error));
    } finally {
      setBusy(false);
    }
  };

  const isDark =
    config.theme === "dark" ||
    (config.theme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  const toggleTheme = (e: React.MouseEvent) => {
    const next = isDark ? "light" : "dark";
    const ripple = document.createElement("div");
    ripple.className = "theme-ripple";
    ripple.style.left = `${e.clientX}px`;
    ripple.style.top = `${e.clientY}px`;
    ripple.style.background = next === "dark" ? "radial-gradient(circle, #1d1f24 35%, transparent 70%)" : "radial-gradient(circle, #ffffff 35%, transparent 70%)";
    document.body.appendChild(ripple);
    setTimeout(() => ripple.remove(), 700);
    update({ theme: next });
  };

  return (
    <div className="settings">
      <nav className="tabs">
        <h1>Swipelate</h1>
        <div className="tab-list" role="tablist" aria-orientation="vertical">
          {(
            [
              ["general", t.tab_general],
              ["engine", t.tab_engine],
              ["writing", t.tab_writing],
              ["subtitles", t.tab_subtitles],
              ["vocab", t.tab_vocab],
              ["history", t.tab_history],
              ["account", t.tab_account],
              ["about", t.tab_about],
            ] as [Tab, string][]
          ).map(([id, name]) => (
            <button
              key={id}
              id={`tab-${id}`}
              role="tab"
              aria-selected={tab === id}
              aria-controls={`panel-${id}`}
              className={tab === id ? "tab active" : "tab"}
              onClick={() => setTab(id)}
            >
              {TAB_ICONS[id]}
              <span>{name}</span>
            </button>
          ))}
        </div>
        <div className="tab-bottom">
          <button className="theme-toggle" onClick={() => invoke("open_bug_report")} title={t.about_report}>
            <IconBug size={15} />
            <span>{t.about_report}</span>
          </button>
          <button
            className="theme-toggle"
            onClick={() => update({ app_language: appLang === "en" ? "vi" : "en" })}
            title={t.lang_toggle_title(appLang)}
          >
            <IconGlobe size={15} />
            <span>{appLang === "en" ? "English" : "Tiếng Việt"}</span>
          </button>
          <button
            className="theme-toggle"
            onClick={toggleTheme}
            title={t.theme_toggle_title(isDark)}
          >
            {isDark ? <IconMoon size={15} /> : <IconSun size={15} />}
            <span>{isDark ? t.theme_dark : t.theme_light}</span>
          </button>
          <p className="status">{status}</p>
        </div>
      </nav>

      <main className="pane" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        <div className="pane-top">
          <h2 className="pane-title">
            {tab === "general" && t.tab_general}
            {tab === "engine" && t.tab_engine}
            {tab === "writing" && t.tab_writing}
            {tab === "account" && t.tab_account}
            {tab === "subtitles" && t.tab_subtitles}
            {tab === "vocab" && t.tab_vocab}
            {tab === "history" && t.tab_history}
            {tab === "about" && t.tab_about}
          </h2>
        </div>

        {updatedFrom !== null && (
          <button className="updated" title={t.settings_message_10} onClick={() => setUpdatedFrom(null)}>
            {t.app_updated_notice(updatedFrom, version)}
          </button>
        )}

        {tab === "general" && (
          <>
            <FirstRunOfflineBanner appLang={appLang} onOpenEngine={() => setTab("engine")} />
            {/* Card 1: Ngôn ngữ dịch */}
            <div className="card-box">
              <h3>
                <span>{t.lang_section}</span>
                <span className="badge-tag">{t.default_mode_badge}</span>
              </h3>
              <label className="row">
                <span>{t.translate_to}</span>
                <select
                  value={config.primary_lang}
                  onChange={(e) => {
                    const next = e.target.value;
                    update(next === config.secondary_lang ? { primary_lang: next, secondary_lang: config.primary_lang } : { primary_lang: next });
                  }}
                >
                  {LANGUAGES.map(([code]) => (
                    <option key={code} value={code}>
                      {langName(code, appLang)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="row">
                <span>{t.secondary_to(langName(config.primary_lang, appLang))}</span>
                <select value={config.secondary_lang} onChange={(e) => update({ secondary_lang: e.target.value })}>
                  {LANGUAGES.filter(([code]) => code !== config.primary_lang).map(([code]) => (
                    <option key={code} value={code}>
                      {langName(code, appLang)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Card 2: Thao tác nhanh */}
            <div className="card-box">
              <h3>
                <span>{t.section_quick_trigger}</span>
                <span className="badge-tag">{t.default_mode_badge}</span>
              </h3>
              <label className="row">
                <span>{t.hotkey_selection}</span>
                <HotkeyInput
                  value={config.hotkey}
                  onChange={(hotkey) => update({ hotkey })}
                  title={t.hotkey_hint}
                  invalidHint={t.hotkey_invalid}
                />
              </label>
              <label className="row">
                <span>{t.hotkey_ocr}</span>
                <HotkeyInput
                  value={config.ocr_hotkey}
                  onChange={(ocr_hotkey) => update({ ocr_hotkey })}
                  title={t.hotkey_hint}
                  invalidHint={t.hotkey_invalid}
                />
              </label>
              <label className="row">
                <span>{t.auto_trigger}</span>
                <input type="checkbox" checked={config.auto_trigger} onChange={(e) => update({ auto_trigger: e.target.checked })} />
              </label>
            </div>

            {/* Card 3: Hệ thống & Giao diện */}
            <div className="card-box">
              <h3>
                <span>{t.theme} &amp; {t.section_system}</span>
                <span className="badge-tag">{t.default_mode_badge}</span>
              </h3>
              <label className="row">
                <span>{t.autostart}</span>
                <input type="checkbox" checked={autostart} onChange={(e) => toggleAutostart(e.target.checked)} />
              </label>
              <label className="row">
                <span>{t.theme}</span>
                <select value={config.theme} onChange={(e) => update({ theme: e.target.value as Config["theme"] })}>
                  <option value="system">{t.theme_system}</option>
                  <option value="light">{t.theme_light_opt}</option>
                  <option value="dark">{t.theme_dark_opt}</option>
                </select>
              </label>
              <label className="row">
                <span>{t.app_language}</span>
                <select
                  value={config.app_language || "vi"}
                  onChange={(e) => update({ app_language: e.target.value as AppLanguage })}
                >
                  <option value="vi">Tiếng Việt</option>
                  <option value="en">English</option>
                </select>
              </label>
            </div>

            <ExtensionBridgeCard t={t} />

            {/* Banner gợi ý chuyển sang nâng cao khi đang ở chế độ mặc định */}
            {!enhancedMode && (
              <div className="card-banner">
                <span>{t.advanced_settings_hint}</span>
                <button type="button" onClick={toggleEnhancedMode}>
                  ✨ {t.switch_to_enhanced}
                </button>
              </div>
            )}

            {/* CÁC MỤC NÂNG CAO (ENHANCED MODE) */}
            {enhancedMode && (
              <>
                {/* Card 4: Phím tắt nâng cao */}
                <div className="card-box">
                  <h3>
                    <span>{t.section_advanced_shortcuts}</span>
                    <span className="badge-tag accent">{t.enhanced_mode_badge}</span>
                  </h3>
                  <label className="row">
                    <span>{t.window_hotkey}</span>
                    <HotkeyInput
                      value={config.window_hotkey}
                      title={t.hotkey_hint}
                      invalidHint={t.hotkey_invalid}
                      clearable
                      onChange={(window_hotkey) => update({ window_hotkey })}
                    />
                  </label>
                  <label className="row">
                    <span>{t.live_hotkey}</span>
                    <HotkeyInput
                      value={config.live_hotkey}
                      title={t.hotkey_hint}
                      invalidHint={t.hotkey_invalid}
                      clearable
                      onChange={(live_hotkey) => update({ live_hotkey })}
                    />
                  </label>
                  <label className="row">
                    <span>{t.quit_hotkey}</span>
                    <HotkeyInput
                      value={config.quit_hotkey}
                      title={t.hotkey_hint}
                      invalidHint={t.hotkey_invalid}
                      clearable
                      onChange={(quit_hotkey) => update({ quit_hotkey })}
                    />
                  </label>
                  <label className="row">
                    <span>{t.clipboard_hotkey}</span>
                    <HotkeyInput
                      value={config.clipboard_hotkey}
                      title={t.clipboard_hotkey_hint}
                      placeholder={t.clipboard_off}
                      invalidHint={t.hotkey_invalid}
                      clearable
                      onChange={(clipboard_hotkey) => update({ clipboard_hotkey })}
                    />
                  </label>
                </div>

                {/* Card 5: Cơ chế thông minh */}
                <div className="card-box">
                  <h3>
                    <span>{t.section_smart_behavior}</span>
                    <span className="badge-tag accent">{t.enhanced_mode_badge}</span>
                  </h3>
                  <label className="row">
                    <span>{t.instant_translate}</span>
                    <input
                      type="checkbox"
                      checked={config.instant_translate}
                      disabled={!config.auto_trigger}
                      onChange={(e) => update({ instant_translate: e.target.checked })}
                    />
                  </label>
                  <label className="row">
                    <span>{t.hover_translate}</span>
                    <input type="checkbox" checked={config.hover_translate} onChange={(e) => update({ hover_translate: e.target.checked })} />
                  </label>
                  <label className="row">
                    <span>{t.hover_sentence}</span>
                    <input
                      type="checkbox"
                      checked={config.hover_sentence}
                      disabled={!config.hover_translate}
                      onChange={(e) => update({ hover_sentence: e.target.checked })}
                    />
                  </label>
                  {!IS_MAC && <label className="row">
                    <span>{t.listen_hide_captions}</span>
                    <input type="checkbox" checked={config.listen_hide_captions} onChange={(e) => update({ listen_hide_captions: e.target.checked })} />
                  </label>}
                  <label className="row">
                    <span>{t.explain_in_context}</span>
                    <input type="checkbox" checked={config.explain_in_context} onChange={(e) => update({ explain_in_context: e.target.checked })} />
                  </label>
                </div>

                {/* Card 6: Tuỳ biến Popup & Thống kê */}
                <div className="card-box">
                  <h3>
                    <span>{t.section_popup_tuning}</span>
                    <span className="badge-tag accent">{t.enhanced_mode_badge}</span>
                  </h3>
                  <label className="row">
                    <span>{t.popup_size(config.popup_font_size)}</span>
                    <input
                      type="range"
                      min={12}
                      max={22}
                      value={config.popup_font_size}
                      onChange={(e) => update({ popup_font_size: Number(e.target.value) })}
                    />
                  </label>
                  <label className="row">
                    <span>{t.popup_opacity(config.popup_opacity)}</span>
                    <input
                      type="range"
                      min={60}
                      max={100}
                      step={5}
                      value={config.popup_opacity}
                      onChange={(e) => update({ popup_opacity: Number(e.target.value) })}
                    />
                  </label>
                  <label className="row">
                    <span>{t.stats_label}</span>
                    <input type="checkbox" checked={config.usage_stats} onChange={(e) => update({ usage_stats: e.target.checked })} />
                  </label>
                </div>

                {/* Card 7: Ứng dụng loại trừ */}
                <div className="card-box">
                  <h3>
                    <span>{t.excluded_title}</span>
                    <span className="badge-tag accent">{t.enhanced_mode_badge}</span>
                  </h3>
                  <p className="help" style={{ margin: "0 0 8px", fontSize: "12px" }}>{t.excluded_help}</p>
                  <DraftTextarea
                    rows={3}
                    value={config.excluded_apps.join("\n")}
                    normalize={(raw) =>
                      raw
                        .split("\n")
                        .map((line) => line.trim().toLowerCase())
                        .filter(Boolean)
                        .join("\n")
                    }
                    onCommit={(normalized) =>
                      update({
                        excluded_apps: normalized ? normalized.split("\n") : [],
                      })
                    }
                  />
                </div>

                {/* Card 8: Hồ sơ theo ứng dụng */}
                <div className="card-box">
                  <h3>
                    <span>{t.profiles_title}</span>
                    <span className="badge-tag accent">{t.enhanced_mode_badge}</span>
                  </h3>
                  {(() => {
                    while (profileKeys.current.length < config.profiles.length) {
                      profileKeys.current.push(nextProfileKey.current++);
                    }
                    if (profileKeys.current.length > config.profiles.length) {
                      profileKeys.current.length = config.profiles.length;
                    }
                    return config.profiles.map((profile, index) => (
                      <ProfileRow
                        key={profileKeys.current[index]}
                        profile={profile}
                        appLang={appLang}
                        t={t}
                        onChange={(patch) =>
                          update({ profiles: config.profiles.map((item, at) => (at === index ? { ...item, ...patch } : item)) })
                        }
                        onRemove={() => {
                          profileKeys.current.splice(index, 1);
                          update({ profiles: config.profiles.filter((_, at) => at !== index) });
                        }}
                      />
                    ));
                  })()}
                  <button
                    onClick={async () => {
                      const app = (await invoke<string | null>("last_app")) ?? "";
                      const known = config.profiles.some((profile) => profile.app === app);
                      profileKeys.current.push(nextProfileKey.current++);
                      update({ profiles: [...config.profiles, { app: known ? "" : app, engine: "", primary_lang: "", tone: "" }] });
                    }}
                  >
                    {t.add_profile}
                  </button>
                </div>

                <div className="card-banner" style={{ marginTop: "12px" }}>
                  <span>{t.enhanced_mode_desc}</span>
                  <button type="button" onClick={toggleEnhancedMode}>
                    ▲ {t.collapse_enhanced}
                  </button>
                </div>
              </>
            )}
            {IS_MAC && perms && (
              <div className="card-box" style={{ marginTop: "12px" }}>
                <h3>
                  <span>{t.perm_title}</span>
                  <button type="button" onClick={loadPerms} style={{ marginLeft: "auto", fontSize: "12px" }}>
                    {t.perm_refresh}
                  </button>
                </h3>
                <p className="help">{t.perm_help}</p>
                {(
                  [
                    ["accessibility", t.perm_accessibility, perms.accessibility],
                    ["input_monitoring", t.perm_input_monitoring, perms.input_monitoring],
                    ["screen_recording", t.perm_screen_recording, perms.screen_recording],
                    ["speech_recognition", t.perm_speech, perms.speech_recognition],
                  ] as const
                ).map(([kind, label, ok]) => (
                  <div key={kind} className="perm-row" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 0", gap: "8px" }}>
                    <span>{label}</span>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span className="badge-tag" style={{ opacity: ok ? 1 : 0.8 }}>
                        {ok ? `✓ ${t.perm_granted}` : t.perm_missing}
                      </span>
                      {!ok && (
                        <button type="button" onClick={() => invoke("open_privacy_pane", { kind })}>
                          {t.perm_open}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {tab === "engine" && (
          <>
            {/* Thẻ Engine đang dùng */}
            <div className="card-box">
              <h3>
                <span>{t.engine_current}</span>
                <span className="badge-tag success">{ENGINE_NAMES[config.engine] ?? config.engine}</span>
              </h3>
              <p style={{ margin: "0 0 10px", fontSize: "12.5px", color: "var(--muted)" }}>
                {config.engine === "google" ? t.engine_ready_hint : (getEngines(appLang).find((e) => e.id === config.engine)?.hint ?? "")}
              </p>
              <label className="row">
                <span>{t.fallback_offline}</span>
                <input type="checkbox" checked={config.fallback_offline} onChange={(e) => update({ fallback_offline: e.target.checked })} />
              </label>
            </div>

            {/* Thẻ Model Offline */}
            <div className="card-box">
              <h3>
                <span>{t.offline_title}</span>
                <span className="badge-tag">{t.default_mode_badge}</span>
              </h3>
              <OfflineModels lang={appLang} />
            </div>

            {/* Banner gợi ý nâng cao khi ở chế độ mặc định */}
            {!enhancedMode && (
              <div className="card-banner">
                <span>{t.engine_advanced_hint}</span>
                <button type="button" onClick={toggleEnhancedMode}>
                  ✨ {t.switch_to_enhanced}
                </button>
              </div>
            )}

            {/* Các thiết lập nâng cao của Engine */}
            {enhancedMode && (
              <>
                <section>
                  <h2>{t.engine_select_title}</h2>
                  {getEngines(appLang).map((engine) => (
                    <label key={engine.id} className="choice">
                      <input type="radio" name="engine" checked={config.engine === engine.id} onChange={() => update({ engine: engine.id })} />
                      <span>
                        <strong>{ENGINE_NAMES[engine.id]}</strong>
                        <small>{engine.hint}</small>
                      </span>
                    </label>
                  ))}
                </section>

                <section>
                  <h2>{t.api_keys_title}</h2>
                  <label className="row">
                    <span>DeepL API Key</span>
                    <DraftInput type="password" value={config.deepl_key} onCommit={(deepl_key) => update({ deepl_key })} />
                  </label>
                  <label className="row">
                    <span>Anthropic (Claude) API Key</span>
                    <DraftInput type="password" value={config.anthropic_key} onCommit={(anthropic_key) => update({ anthropic_key })} />
                  </label>
                </section>

                <section>
                  <h2>{t.dict_sources}</h2>
                  <label className="row">
                    <span>{t.english_definitions}</span>
                    <input type="checkbox" checked={config.english_definitions} onChange={(e) => update({ english_definitions: e.target.checked })} />
                  </label>
                </section>

                <section>
                  <h2>{t.openai_title}</h2>
                  <label className="row">
                    <span>{t.api_url}</span>
                    <DraftInput value={config.openai_base} onCommit={(openai_base) => update({ openai_base })} />
                  </label>
                  <label className="row">
                    <span>{t.model_name}</span>
                    <DraftInput value={config.openai_model} onCommit={(openai_model) => update({ openai_model })} />
                  </label>
                  <label className="row">
                    <span>{t.api_key}</span>
                    <DraftInput type="password" value={config.openai_key} onCommit={(openai_key) => update({ openai_key })} />
                  </label>
                </section>

                <section>
                  <h2>{t.oxford_title}</h2>
                  <label className="row">
                    <span>App ID</span>
                    <DraftInput type="password" value={config.oxford_app_id} onCommit={(oxford_app_id) => update({ oxford_app_id })} />
                  </label>
                  <label className="row">
                    <span>App Key</span>
                    <DraftInput type="password" value={config.oxford_app_key} onCommit={(oxford_app_key) => update({ oxford_app_key })} />
                  </label>
                </section>

                <section>
                  <h2>{t.test_title}</h2>
                  <textarea rows={3} value={sample} onChange={(e) => setSample(e.target.value)} />
                  <button className="primary" onClick={runSample} disabled={busy || !sample.trim()}>
                    {busy ? t.test_busy : t.test_btn}
                  </button>
                  {sampleResult && (
                    <p className="sample">
                      <small>
                        {sampleResult.from.toUpperCase()} → {sampleResult.to.toUpperCase()} · {ENGINE_NAMES[sampleResult.engine] ?? sampleResult.engine}
                      </small>
                      {sampleResult.text}
                      {sampleResult.note && <small>{sampleResult.note}</small>}
                    </p>
                  )}
                  {sampleError && <p className="error">{sampleError}</p>}
                </section>

                <div className="card-banner" style={{ marginTop: "12px" }}>
                  <span>{t.enhanced_mode_desc}</span>
                  <button type="button" onClick={toggleEnhancedMode}>
                    ▲ {t.collapse_enhanced}
                  </button>
                </div>
              </>
            )}
          </>
        )}

        {tab === "history" && (
          <section>
            <div className="card-box" style={{ marginBottom: "16px" }}>
              <h3>
                <span>{t.history_title}</span>
                <span className="badge-tag">{t.default_mode_badge}</span>
              </h3>
              <label className="row">
                <span>{t.save_history}</span>
                <input type="checkbox" checked={config.save_history} onChange={(e) => update({ save_history: e.target.checked })} />
              </label>

              {config.save_history && enhancedMode && (
                <>
                  <label className="row">
                    <span>{t.retention_days}</span>
                    <select
                      value={config.history_retention_days ?? 30}
                      onChange={(e) => update({ history_retention_days: Number(e.target.value) })}
                    >
                      <option value={7}>{t.days_7}</option>
                      <option value={14}>{t.days_14}</option>
                      <option value={30}>{t.days_30}</option>
                      <option value={60}>{t.days_60}</option>
                      <option value={90}>{t.days_90}</option>
                      <option value={180}>{t.days_180}</option>
                      <option value={0}>{t.days_forever}</option>
                    </select>
                  </label>
                  <label className="row">
                    <span>{t.max_entries}</span>
                    <select
                      value={config.history_max_entries ?? 500}
                      onChange={(e) => update({ history_max_entries: Number(e.target.value) })}
                    >
                      <option value={100}>{t.entries_100}</option>
                      <option value={300}>{t.entries_300}</option>
                      <option value={500}>{t.entries_500}</option>
                      <option value={1000}>{t.entries_1000}</option>
                      <option value={2000}>{t.entries_2000}</option>
                      <option value={0}>{t.entries_unlimited}</option>
                    </select>
                  </label>
                </>
              )}
            </div>
            {history.length === 0 ? (
              <p className="help">{t.no_history}</p>
            ) : (
              <>
                <div className="row-buttons">
                  {(() => {
                    const retentionDays = config.history_retention_days > 0 ? config.history_retention_days : 30;
                    return (
                      <button
                        onClick={async () => {
                          const count = await invoke<number>("history_clear_older_than", { days: retentionDays });
                          setStatus(
                            t.settings_message_11(count, retentionDays),
                          );
                          setHistory(await invoke<HistoryEntry[]>("history_list"));
                        }}
                      >
                        {t.clear_older_days(retentionDays)}
                      </button>
                    );
                  })()}
                  {historyNeedle && (
                    <button
                      className="danger"
                      onClick={async () => {
                        if (confirmClear !== "filtered") {
                          armConfirm("filtered");
                          return;
                        }
                        setConfirmClear(null);
                        const count = await invoke<number>("history_clear_matches", { query: historyQuery.trim() });
                        setHistoryQuery("");
                        resetHistoryPage();
                        setStatus(t.settings_message_12(count));
                        setHistory(await invoke<HistoryEntry[]>("history_list"));
                      }}
                    >
                      {confirmClear === "filtered" ? t.confirm_action_again : t.clear_filtered(filteredHistory.length)}
                    </button>
                  )}
                  <button
                    className="danger"
                    onClick={async () => {
                      if (confirmClear !== "all") {
                        armConfirm("all");
                        return;
                      }
                      setConfirmClear(null);
                      await invoke("history_clear");
                      setHistory([]);
                      setStatus(t.settings_message_13);
                    }}
                  >
                    {confirmClear === "all" ? t.confirm_action_again : t.clear_all_history(history.length)}
                  </button>
                </div>
                <input
                  className="search"
                  type="search"
                  placeholder={t.search_history_ph(history.length)}
                  value={historyQuery}
                  onChange={(e) => {
                    setHistoryQuery(e.target.value);
                    resetHistoryPage();
                    setConfirmClear(null);
                    if (confirmTimer.current) clearTimeout(confirmTimer.current);
                  }}
                />
                {filteredHistory.length === 0 ? (
                  <p className="help">{t.no_history_matches}</p>
                ) : (
                  <>
                    <p className="help count-hint">
                      {t.showing_history(Math.min(historyVisibleCount, filteredHistory.length), filteredHistory.length)}
                    </p>
                    <ul className="history">
                      {filteredHistory.slice(0, historyVisibleCount).map((entry, idx) => (
                        <li key={`${entry.at}-${entry.from}-${entry.to}-${entry.kind ?? "tr"}-${entry.source}-${idx}`}>
                          <small>
                            {new Date(entry.at * 1000).toLocaleString(t.settings_message_14)} · {entry.from.toUpperCase()} → {entry.to.toUpperCase()} ·{" "}
                            {ENGINE_NAMES[entry.engine] ?? WRITING_ENGINE_NAMES[entry.engine] ?? entry.engine}
                            {entry.kind === "polish" && <span className="badge-tag accent">{t.history_polish}</span>}
                          </small>
                          <p className="from">{entry.source}</p>
                          <p>{entry.text}</p>
                        </li>
                      ))}
                    </ul>
                    {filteredHistory.length > historyVisibleCount && (
                      <div className="pagination">
                        <button onClick={loadMoreHistory}>
                          {t.load_more(40, filteredHistory.length - historyVisibleCount)}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        )}

        {tab === "writing" && <Writing config={config} update={update} t={t} />}

        {tab === "account" && (
          <Account config={config} t={t} applyPreferences={(patch) => syncRef.current!.update(patch)} />
        )}

        {tab === "subtitles" && <Subtitles lang={appLang} />}

        {tab === "vocab" && <Vocab key={config.account_email} lang={appLang} />}

        {tab === "about" && (
          <About shareName={config.send_computer_name} setShareName={on => update({ send_computer_name: on })} lang={appLang} checkUpdates={config.check_updates} setCheckUpdates={(on) => update({ check_updates: on })} />
        )}
      </main>
    </div>
  );
}
