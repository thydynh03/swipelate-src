use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// Overrides used while a given application is in front.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Profile {
    /// Executable name, lower-case, for example "chrome.exe".
    pub app: String,
    /// Engine to use there; empty keeps the general one.
    pub engine: String,
    /// Language to translate into there; empty keeps the general one.
    pub primary_lang: String,
    /// Polish tone there ("professional" for Outlook…); empty keeps the general one.
    pub tone: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Global shortcut that translates the current selection.
    pub hotkey: String,
    /// Global shortcut that translates a screen region with OCR.
    pub ocr_hotkey: String,
    /// Show the small icon after a drag-select or double-click.
    pub auto_trigger: bool,
    /// Translate the word under the pointer while Ctrl is held.
    pub hover_translate: bool,
    /// "google" | "deepl" | "claude" | "offline"
    pub engine: String,
    /// Use the offline engine when the online one fails.
    pub fallback_offline: bool,
    /// Language everything is translated into.
    pub primary_lang: String,
    /// Target when the text is already in the primary language.
    pub secondary_lang: String,
    pub deepl_key: String,
    pub anthropic_key: String,
    /// Executable names (lower-case) where the auto trigger stays off.
    pub excluded_apps: Vec<String>,
    pub save_history: bool,
    /// Keep translation history for this many days (0 = keep forever).
    pub history_retention_days: u32,
    /// Maximum number of history entries to keep.
    pub history_max_entries: usize,
    /// Add English definitions and IPA when a single English word is looked up.
    pub english_definitions: bool,
    /// Oxford Dictionaries API credentials (optional).
    pub oxford_app_id: String,
    pub oxford_app_key: String,
    /// Global shortcut that translates every text block of the active window in place.
    pub window_hotkey: String,
    pub live_hotkey: String,
    /// Global shortcut that opens the list of copied texts; empty switches the list off.
    pub clipboard_hotkey: String,
    /// Translate as soon as text is selected, without showing the icon first.
    pub instant_translate: bool,
    /// Hover (Ctrl) translates the whole sentence under the pointer, not just the word.
    pub hover_sentence: bool,
    /// Listening mode keeps Windows' captions off the screen and shows only the translation.
    pub listen_hide_captions: bool,
    /// A selected word is also explained through the sentence around it.
    pub explain_in_context: bool,
    /// Look for a new release on start and once a day.
    pub check_updates: bool,
    /// Popup text size in CSS pixels.
    pub popup_font_size: u32,
    /// Popup background opacity in percent.
    pub popup_opacity: u32,
    /// Any OpenAI-compatible chat API: OpenAI, Gemini's compatible endpoint, Ollama, LM Studio.
    pub openai_base: String,
    pub openai_key: String,
    pub openai_model: String,
    pub profiles: Vec<Profile>,
    /// Sends an anonymous daily ping (random id, version, OS) to count users.
    pub usage_stats: bool,
    /// Explicit opt-in for sharing the computer name with the administrator.
    pub send_computer_name: bool,
    /// "system", "light" or "dark".
    pub theme: String,
    /// "vi" or "en".
    pub app_language: String,
    /// Global shortcut that polishes the selection without translating it.
    pub polish_hotkey: String,
    /// Global shortcut that quits the app.
    pub quit_hotkey: String,
    /// Polish tone used until the user picks one: "fix", "professional", "polite", "concise", "friendly".
    pub polish_tone: String,
    /// Polish engine: "auto" (the order in `engine::writing`), "claude", "openai", "pro" or "languagetool".
    pub polish_engine: String,
    /// Claude model for polishing with the user's own key.
    pub writing_model: String,
    /// Swipelate account session token (Pro); never put in a URL.
    pub account_token: String,
    pub account_email: String,
}

impl Settings {
    /// These settings with the profile of `app` applied, if it has one.
    pub fn for_app(&self, app: Option<&str>) -> Settings {
        let mut settings = self.clone();
        let profile = app.and_then(|name| self.profiles.iter().find(|p| p.app.trim().eq_ignore_ascii_case(name)));
        if let Some(profile) = profile {
            if !profile.engine.is_empty() {
                settings.engine = profile.engine.clone();
            }
            if !profile.tone.is_empty() {
                settings.polish_tone = profile.tone.clone();
            }
            if !profile.primary_lang.is_empty() {
                // Keep the two languages different so text in the target still has somewhere to go.
                if profile.primary_lang == settings.secondary_lang {
                    settings.secondary_lang = settings.primary_lang.clone();
                }
                settings.primary_lang = profile.primary_lang.clone();
            }
        }
        settings
    }
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            hotkey: if cfg!(target_os = "macos") { "Control+Option+Q".into() } else { "Alt+Q".into() },
            ocr_hotkey: if cfg!(target_os = "macos") { "Control+Option+W".into() } else { "Alt+W".into() },
            auto_trigger: true,
            hover_translate: true,
            engine: "google".into(),
            fallback_offline: true,
            primary_lang: "vi".into(),
            secondary_lang: "en".into(),
            deepl_key: String::new(),
            anthropic_key: String::new(),
            excluded_apps: Vec::new(),
            save_history: true,
            history_retention_days: 30,
            history_max_entries: 500,
            english_definitions: true,
            oxford_app_id: String::new(),
            oxford_app_key: String::new(),
            window_hotkey: if cfg!(target_os = "macos") { "Control+Option+E".into() } else { "Alt+E".into() },
            live_hotkey: if cfg!(target_os = "macos") { "Control+Option+R".into() } else { "Alt+R".into() },
            // Windows has its own (Win+V).
            clipboard_hotkey: if cfg!(target_os = "macos") { "Cmd+Shift+V".into() } else { String::new() },
            instant_translate: true,
            hover_sentence: true,
            listen_hide_captions: true,
            explain_in_context: true,
            check_updates: true,
            popup_font_size: 14,
            popup_opacity: 100,
            openai_base: String::new(),
            openai_key: String::new(),
            openai_model: String::new(),
            profiles: Vec::new(),
            usage_stats: true,
            send_computer_name: false,
            theme: "system".into(),
            app_language: "vi".into(),
            polish_hotkey: if cfg!(target_os = "macos") { "Control+Option+T".into() } else { "Alt+T".into() },
            // X for "exit", next to the other shortcuts.
            quit_hotkey: if cfg!(target_os = "macos") { "Control+Option+X".into() } else { "Alt+X".into() },
            polish_tone: "fix".into(),
            polish_engine: "auto".into(),
            writing_model: "claude-haiku-5-5".into(),
            account_token: String::new(),
            account_email: String::new(),
        }
    }
}

pub fn data_dir(app: &AppHandle) -> PathBuf {
    #[cfg(debug_assertions)]
    if let Some(dir) = crate::qa::data_dir() {
        let _ = fs::create_dir_all(&dir);
        return dir;
    }
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("quick-translate"));
    let _ = fs::create_dir_all(&dir);
    dir
}

fn path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("settings.json")
}

pub fn load(app: &AppHandle) -> Settings {
    let settings: Settings = fs::read_to_string(path(app))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();

    #[cfg(target_os = "macos")]
    let settings = migrate_macos_hotkeys(settings);

    settings
}

/// Migrates only legacy Windows-style defaults (`Alt+Q`, `Super+Shift+V`, etc.)
/// to macOS-friendly defaults, preserving any custom shortcuts the user saved.
#[cfg(any(target_os = "macos", test))]
fn migrate_macos_hotkeys(mut settings: Settings) -> Settings {
    let migrate_legacy = |value: &str, legacy_win: &str, mac_default: &str| -> String {
        if value == legacy_win {
            mac_default.to_string()
        } else {
            value.to_string()
        }
    };
    settings.hotkey = migrate_legacy(&settings.hotkey, "Alt+Q", "Control+Option+Q");
    settings.ocr_hotkey = migrate_legacy(&settings.ocr_hotkey, "Alt+W", "Control+Option+W");
    settings.window_hotkey = migrate_legacy(&settings.window_hotkey, "Alt+E", "Control+Option+E");
    settings.live_hotkey = migrate_legacy(&settings.live_hotkey, "Alt+R", "Control+Option+R");
    settings.polish_hotkey = migrate_legacy(&settings.polish_hotkey, "Alt+T", "Control+Option+T");
    settings.quit_hotkey = migrate_legacy(&settings.quit_hotkey, "Alt+X", "Control+Option+X");
    if settings.clipboard_hotkey == "Super+Shift+V" {
        settings.clipboard_hotkey = "Cmd+Shift+V".into();
    }
    if matches!(settings.quit_hotkey.as_str(), "Ctrl+Alt+Shift+Q" | "Ctrl+Option+Shift+Q") {
        settings.quit_hotkey = "Control+Option+X".into();
    }
    settings
}

/// Writes `settings.json` (or sibling private state files) atomically with
/// restricted file permissions so stored secrets are only readable by the current user.
pub(crate) fn write_private_file(target: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);

    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(
        "{}.tmp.{}.{}",
        target.file_name().and_then(|n| n.to_str()).unwrap_or("settings.json"),
        std::process::id(),
        seq
    ));

    let write_res = (|| -> anyhow::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let mut file = fs::OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .mode(0o600)
                .open(&tmp)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
        }
        #[cfg(not(unix))]
        {
            let mut file = fs::OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .open(&tmp)?;
            file.write_all(bytes)?;
            file.sync_all()?;
        }
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }

    fs::rename(&tmp, target).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })?;

    #[cfg(windows)]
    restrict_windows_acl(target);

    Ok(())
}

#[cfg(windows)]
fn restrict_windows_acl(path: &Path) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let user = match (std::env::var("USERDOMAIN"), std::env::var("USERNAME")) {
        (Ok(domain), Ok(name)) if !domain.trim().is_empty() && !name.trim().is_empty() => {
            format!("{domain}\\{name}")
        }
        (_, Ok(name)) if !name.trim().is_empty() => name,
        _ => return,
    };

    let _ = std::process::Command::new("icacls")
        .arg(path)
        .args(["/inheritance:r", "/grant:r", &format!("{user}:(F)"), "*S-1-5-18:(F)"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
}

pub fn save(app: &AppHandle, settings: &Settings) -> anyhow::Result<()> {
    let json = serde_json::to_string_pretty(settings)?;
    write_private_file(&path(app), json.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_profile() -> Settings {
        let profile = Profile { app: "game.exe".into(), engine: "offline".into(), primary_lang: "en".into(), ..Default::default() };
        Settings { profiles: vec![profile], ..Default::default() }
    }

    #[test]
    fn profile_overrides_engine_and_language() {
        let settings = with_profile().for_app(Some("Game.exe"));
        assert_eq!(settings.engine, "offline");
        assert_eq!(settings.primary_lang, "en");
        assert_eq!(settings.secondary_lang, "vi");
    }

    #[test]
    fn other_apps_keep_the_general_settings() {
        let settings = with_profile();
        assert_eq!(settings.for_app(Some("notepad.exe")).engine, "google");
        assert_eq!(settings.for_app(None).primary_lang, "vi");
    }

    #[test]
    fn parses_shortcut() {
        use std::str::FromStr;
        let s1 = tauri_plugin_global_shortcut::Shortcut::from_str("Alt+Q");
        let s2 = tauri_plugin_global_shortcut::Shortcut::from_str("Option+Q");
        let s3 = tauri_plugin_global_shortcut::Shortcut::from_str("Cmd+Q");
        let s4 = tauri_plugin_global_shortcut::Shortcut::from_str("Super+Q");
        let s5 = tauri_plugin_global_shortcut::Shortcut::from_str("Command+Q");
        let s6 = tauri_plugin_global_shortcut::Shortcut::from_str("Cmd+Shift+V");
        let s7 = tauri_plugin_global_shortcut::Shortcut::from_str("Option+Shift+V");
        assert!(s1.is_ok(), "Alt+Q: {:?}", s1.err());
        assert!(s2.is_ok(), "Option+Q: {:?}", s2.err());
        assert!(s3.is_ok(), "Cmd+Q: {:?}", s3.err());
        assert!(s4.is_ok(), "Super+Q: {:?}", s4.err());
        assert!(s5.is_ok(), "Command+Q: {:?}", s5.err());
        assert!(s6.is_ok(), "Cmd+Shift+V: {:?}", s6.err());
        assert!(s7.is_ok(), "Option+Shift+V: {:?}", s7.err());
        let s8 = tauri_plugin_global_shortcut::Shortcut::from_str("Control+Option+Q");
        assert!(s8.is_ok(), "Control+Option+Q: {:?}", s8.err());
    }

    #[test]
    fn migrates_legacy_windows_defaults_without_clobbering_custom_macos_hotkeys() {
        let legacy = Settings {
            hotkey: "Alt+Q".into(),
            ocr_hotkey: "Option+W".into(),
            window_hotkey: "Alt+E".into(),
            clipboard_hotkey: "Super+Shift+V".into(),
            quit_hotkey: "Ctrl+Option+Shift+Q".into(),
            ..Default::default()
        };
        let migrated = migrate_macos_hotkeys(legacy);
        assert_eq!(migrated.hotkey, "Control+Option+Q");
        assert_eq!(migrated.ocr_hotkey, "Option+W");
        assert_eq!(migrated.window_hotkey, "Control+Option+E");
        assert_eq!(migrated.clipboard_hotkey, "Cmd+Shift+V");
        assert_eq!(migrated.quit_hotkey, "Control+Option+X");
    }

    #[test]
    fn write_private_file_persists_and_overwrites() {
        let dir = std::env::temp_dir().join(format!("swipelate-settings-test-{}", std::process::id()));
        let file = dir.join("settings.json");
        write_private_file(&file, br#"{"engine":"google"}"#).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"engine":"google"}"#);
        write_private_file(&file, br#"{"engine":"offline"}"#).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"engine":"offline"}"#);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let _ = fs::remove_dir_all(&dir);
    }
}

