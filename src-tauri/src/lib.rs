mod text;
use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::sync::atomic::AtomicU64;

use parking_lot::{Mutex, RwLock};
use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder};
#[cfg(not(target_os = "macos"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_opener::OpenerExt;

mod account;
mod capture;
mod clipboard;
mod engine;
mod extension_bridge;
mod features;
mod file_move;
mod history;
mod platform;
pub(crate) use platform::diagnostics::safe_error;
mod popup;
#[cfg(debug_assertions)]
mod qa;
mod sentence;
mod settings;
mod i18n;
mod store;
mod subtitles;
mod telemetry;
mod trigger;
mod updater;
mod vocab;

use settings::Settings;

const TRANSLATION_CACHE_CAP: usize = 500;

/// Fixed-capacity LRU cache so long-running sessions never grow RAM without bound.
pub struct BoundedCache<V> {
    cap: usize,
    map: HashMap<String, V>,
    order: VecDeque<String>,
}

impl<V> BoundedCache<V> {
    pub fn new(cap: usize) -> Self {
        Self { cap: cap.max(1), map: HashMap::new(), order: VecDeque::new() }
    }

    pub fn get(&mut self, key: &str) -> Option<&V> {
        if !self.map.contains_key(key) {
            return None;
        }
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            if let Some(k) = self.order.remove(pos) {
                self.order.push_back(k);
            }
        }
        self.map.get(key)
    }

    pub fn insert(&mut self, key: String, value: V) {
        if self.map.contains_key(&key) {
            self.map.insert(key.clone(), value);
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
            self.order.push_back(key);
            return;
        }
        while self.map.len() >= self.cap {
            if let Some(oldest) = self.order.pop_front() {
                self.map.remove(&oldest);
            } else {
                self.map.clear();
                break;
            }
        }
        self.order.push_back(key.clone());
        self.map.insert(key, value);
    }

    pub fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.map.len()
    }
}

pub struct AppState {
    pub settings: RwLock<Settings>,
    pub popup: Mutex<popup::PopupState>,
    pub cache: Mutex<BoundedCache<engine::Translation>>,
    /// Counts mouse presses; a pending gesture is dropped when it changes.
    pub gesture: AtomicU64,
}

const MAX_LOG_BYTES: u64 = 1024 * 1024;

fn rotate_log_if_needed(path: &std::path::Path, max_bytes: u64) {
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() >= max_bytes {
            let old = path.with_extension("log.old");
            let _ = std::fs::remove_file(&old);
            if std::fs::rename(path, &old).is_err() {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

/// Appends a line to `swipelate.log` in the temp folder, rotating above 1 MiB.
pub fn log(message: impl AsRef<str>) {
    let path = std::env::temp_dir().join("swipelate.log");
    static CLEAN: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if !*CLEAN.get_or_init(|| purge_legacy_log(&path).is_ok()) { return; }
    rotate_log_if_needed(&path, MAX_LOG_BYTES);
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let _ = writeln!(file, "{secs} {}", message.as_ref());
    }
}

/// Returns the previous version only when `current` is strictly newer than `previous`,
/// so rollbacks and restarts on the same version never show an "Updated" banner.
fn detect_upgrade(first_run: bool, noted: bool, previous: Option<&str>, current: &str) -> Option<String> {
    if first_run || !noted {
        return None;
    }
    let prev = previous?.trim();
    if prev.is_empty() || !updater::is_newer(current, prev) {
        return None;
    }
    Some(prev.to_string())
}

// A persistent migration marker also covers upgrades with the same package version.
fn purge_legacy_log(path: &std::path::Path) -> std::io::Result<()> {
    let marker = path.with_extension("privacy-v1");
    if marker.exists() { return Ok(()); }
    match std::fs::remove_file(path) {
        Ok(()) => {},
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
        Err(error) => return Err(error),
    }
    std::fs::write(marker, b"")
}

#[cfg(test)]
mod privacy_tests {
    #[test]
    fn legacy_log_is_removed_only_once() {
        let path = std::env::temp_dir().join(format!("swipelate-privacy-test-{}.log", std::process::id()));
        let marker = path.with_extension("privacy-v1");
        let _ = std::fs::remove_file(&marker);
        std::fs::write(&path, b"private old text").unwrap();
        super::purge_legacy_log(&path).unwrap();
        assert!(!path.exists());
        std::fs::write(&path, b"safe metadata").unwrap();
        super::purge_legacy_log(&path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"safe metadata");
        std::fs::remove_file(path).unwrap();
        std::fs::remove_file(marker).unwrap();
    }

    #[test]
    fn bounded_cache_caps_size_and_evicts_least_recently_used() {
        let mut cache = super::BoundedCache::new(3);
        cache.insert("a".into(), 1);
        cache.insert("b".into(), 2);
        cache.insert("c".into(), 3);
        // Touch "a" so "b" becomes the least recently used entry.
        assert_eq!(cache.get("a"), Some(&1));
        cache.insert("d".into(), 4);
        assert_eq!(cache.len(), 3);
        assert_eq!(cache.get("b"), None);
        assert_eq!(cache.get("a"), Some(&1));
        assert_eq!(cache.get("c"), Some(&3));
        assert_eq!(cache.get("d"), Some(&4));

        let mut big = super::BoundedCache::new(super::TRANSLATION_CACHE_CAP);
        for i in 0..(super::TRANSLATION_CACHE_CAP + 100) {
            big.insert(format!("k{i}"), i);
        }
        assert_eq!(big.len(), super::TRANSLATION_CACHE_CAP);
        big.clear();
        assert_eq!(big.len(), 0);
    }

    #[test]
    fn log_rotates_once_size_exceeds_limit() {
        let dir = std::env::temp_dir().join(format!("swipelate-log-rotate-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("swipelate.log");
        let old = path.with_extension("log.old");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&old);

        std::fs::write(&path, vec![b'x'; 64]).unwrap();
        super::rotate_log_if_needed(&path, 128);
        assert!(path.exists());
        assert!(!old.exists());

        std::fs::write(&path, vec![b'y'; 200]).unwrap();
        super::rotate_log_if_needed(&path, 128);
        assert!(!path.exists());
        assert_eq!(std::fs::metadata(&old).unwrap().len(), 200);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn detect_upgrade_ignores_rollback_and_same_version() {
        assert_eq!(super::detect_upgrade(false, true, Some("0.1.43"), "0.1.44"), Some("0.1.43".into()));
        assert_eq!(super::detect_upgrade(false, true, Some("0.1.44"), "0.1.44"), None);
        assert_eq!(super::detect_upgrade(false, true, Some("0.1.45"), "0.1.44"), None);
        assert_eq!(super::detect_upgrade(true, true, Some("0.1.43"), "0.1.44"), None);
        assert_eq!(super::detect_upgrade(false, false, Some("0.1.43"), "0.1.44"), None);
        assert_eq!(super::detect_upgrade(false, true, None, "0.1.44"), None);
    }
}

/// The application the user last worked in, other than this one.
static LAST_APP: Mutex<Option<String>> = Mutex::new(None);

/// Notes which application is in front. Call before a window of ours takes the focus.
pub fn remember_app() -> Option<String> {
    let own = std::env::current_exe()
        .ok()
        .and_then(|path| path.file_name().map(|name| name.to_string_lossy().to_lowercase()));
    let mut last = LAST_APP.lock();
    if let Some(name) = platform::foreground_app().filter(|name| Some(name) != own.as_ref()) {
        *last = Some(name);
    }
    last.clone()
}

/// The settings for the application in front: the general ones plus its profile.
pub fn effective(app: &AppHandle) -> Settings {
    let name = remember_app();
    app.state::<AppState>().settings.read().for_app(name.as_deref())
}

pub(crate) fn window_allowed(label: &str, allowed: &[&str]) -> bool {
    allowed.contains(&label)
}

pub(crate) fn require_window(window: &tauri::WebviewWindow, allowed: &[&str]) -> Result<(), String> {
    if window_allowed(window.label(), allowed) {
        Ok(())
    } else {
        Err(crate::i18n::text("Cửa sổ này không có quyền gọi lệnh này", "This window is not allowed to invoke this command").into())
    }
}

/// Translates a subtitle file; answers with the path of the translated file.
#[tauri::command]
async fn subtitle_translate(app: AppHandle, window: tauri::WebviewWindow, path: String) -> Result<String, String> {
    require_window(&window, &["main"])?;
    subtitles::translate_file(&app, std::path::Path::new(&path))
        .await
        .map(|output| output.display().to_string())
        .map_err(|error| format!("{error:#}"))
}

/// Lets the settings window offer the last used application for a new profile.
/// The version that ran before this one, when the app has just been updated.
struct UpdatedFrom(Mutex<Option<String>>);

/// Asked once by the settings window, to tell the user about the update.
#[tauri::command]
fn updated_from(state: tauri::State<UpdatedFrom>) -> Option<String> {
    let previous = state.0.lock().take();
    if let Some(previous) = &previous {
        log(format!("updated from {previous:?}"));
    }
    previous
}

#[tauri::command]
fn last_app() -> Option<String> {
    LAST_APP.lock().clone()
}

/// Opens the settings window, e.g. from the popup when an API key is missing.
/// `tab` ("writing", "account"…) is the settings tab to show.
#[tauri::command]
fn open_settings(app: AppHandle, tab: Option<String>) {
    popup::hide(&app);
    show_settings(&app);
    if let Some(tab) = tab {
        let _ = app.emit_to("main", "settings-tab", tab);
    }
}

fn show_settings(app: &AppHandle) {
    remember_app();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// (Re)registers the global shortcuts from the current settings. Returns the
/// shortcuts that could not be registered.
/// Set by the pause shortcut: every shortcut but that one and the selection icon stay off
/// until it is pressed again. The app keeps running, so the shortcut can bring it back.
pub static PAUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn toggle_pause(app: &AppHandle) {
    let paused = !PAUSED.fetch_xor(true, std::sync::atomic::Ordering::SeqCst);
    if paused {
        app.state::<AppState>().gesture.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        capture::stop(app);
        popup::dismiss(app);
    }
    log(format!("pause shortcut: {}", if paused { "paused" } else { "resumed" }));
    register_hotkeys(app);
    sync_tray(app);
    // Pausing used to be silent, so it looked as if the app had quit and the second press
    // "did nothing". Say what happened and how to undo it.
    let key = app.state::<AppState>().settings.read().quit_hotkey.clone();
    let message = if paused {
        ui_format!("Swipelate đã tạm dừng (vẫn chạy ngầm). Nhấn {key} để bật lại.", "Swipelate is paused (still running). Press {key} to resume.")
    } else {
        ui_format!("Swipelate đã bật lại.", "Swipelate is back on.")
    };
    popup::show_notice(app, &message);
}

fn register_hotkeys(app: &AppHandle) -> Vec<String> {
    let shortcuts = app.global_shortcut();
    let _ = shortcuts.unregister_all();
    let mut failed = Vec::new();
    let quit_hotkey = app.state::<AppState>().settings.read().quit_hotkey.clone();
    if !quit_hotkey.trim().is_empty() {
        let result = shortcuts.on_shortcut(quit_hotkey.as_str(), |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                toggle_pause(app);
            }
        });
        if let Err(error) = result {
            log(format!("hotkey {quit_hotkey}: {error}"));
            failed.push(quit_hotkey);
        }
    }
    if PAUSED.load(std::sync::atomic::Ordering::SeqCst) {
        return failed;
    }
    let hotkey = app.state::<AppState>().settings.read().hotkey.clone();

    if !hotkey.trim().is_empty() {
        let result = shortcuts.on_shortcut(hotkey.as_str(), |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                popup::translate_selection(app);
            }
        });
        if let Err(error) = result {
            log(format!("hotkey {hotkey}: {error}"));
            failed.push(hotkey);
        }
    }

    let ocr_hotkey = app.state::<AppState>().settings.read().ocr_hotkey.clone();
    if !ocr_hotkey.trim().is_empty() {
        let result = shortcuts.on_shortcut(ocr_hotkey.as_str(), |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                capture::start(app);
            }
        });
        if let Err(error) = result {
            log(format!("hotkey {ocr_hotkey}: {error}"));
            failed.push(ocr_hotkey);
        }
    }

    let window_hotkey = app.state::<AppState>().settings.read().window_hotkey.clone();
    if !window_hotkey.trim().is_empty() {
        let result = shortcuts.on_shortcut(window_hotkey.as_str(), |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                capture::start_window(app);
            }
        });
        if let Err(error) = result {
            log(format!("hotkey {window_hotkey}: {error}"));
            failed.push(window_hotkey);
        }
    }

    let live_hotkey = app.state::<AppState>().settings.read().live_hotkey.clone();
    if !live_hotkey.trim().is_empty() {
        let result = shortcuts.on_shortcut(live_hotkey.as_str(), |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                capture::toggle_live(app);
            }
        });
        if let Err(error) = result {
            log(format!("hotkey {live_hotkey}: {error}"));
            failed.push(live_hotkey);
        }
    }
    let polish_hotkey = app.state::<AppState>().settings.read().polish_hotkey.clone();
    if !polish_hotkey.trim().is_empty() {
        let result = shortcuts.on_shortcut(polish_hotkey.as_str(), |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                popup::polish_selection(app);
            }
        });
        if let Err(error) = result {
            log(format!("hotkey {polish_hotkey}: {error}"));
            failed.push(polish_hotkey);
        }
    }
    let clipboard_hotkey = app.state::<AppState>().settings.read().clipboard_hotkey.clone();
    if !clipboard_hotkey.trim().is_empty() {
        let result = shortcuts.on_shortcut(clipboard_hotkey.as_str(), |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                clipboard::toggle(app);
            }
        });
        if let Err(error) = result {
            log(format!("hotkey {clipboard_hotkey}: {error}"));
            failed.push(clipboard_hotkey);
        }
    }
    failed
}

#[derive(Debug, PartialEq)]
enum DeepLinkAction {
    Translate(String),
    Polish(String),
    Ocr,
    Clipboard,
    Settings,
}

fn parse_deep_link(raw: &str) -> Option<DeepLinkAction> {
    const MAX_TEXT_CHARS: usize = 10_000;
    let url = tauri::Url::parse(raw).ok()?;
    if url.scheme() != "swipelate" {
        return None;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let query_text = || -> Option<String> {
        let (_, value) = url.query_pairs().find(|(k, _)| k == "text")?;
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return None;
        }
        Some(trimmed.chars().take(MAX_TEXT_CHARS).collect())
    };
    match host.as_str() {
        "translate" => query_text().map(DeepLinkAction::Translate),
        "polish" => query_text().map(DeepLinkAction::Polish),
        "ocr" => Some(DeepLinkAction::Ocr),
        "clipboard" => Some(DeepLinkAction::Clipboard),
        "settings" | "open" => Some(DeepLinkAction::Settings),
        _ => None,
    }
}

fn handle_deep_link(app: &AppHandle, raw: &str) -> bool {
    let Some(action) = parse_deep_link(raw) else {
        return false;
    };
    match action {
        DeepLinkAction::Translate(text) => popup::translate_text(app, text, None),
        DeepLinkAction::Polish(text) => popup::polish_text(app, text, None),
        DeepLinkAction::Ocr => capture::start(app),
        DeepLinkAction::Clipboard => clipboard::toggle(app),
        DeepLinkAction::Settings => show_settings(app),
    }
    true
}

#[tauri::command]
fn get_permissions(window: tauri::WebviewWindow) -> Result<platform::Permissions, String> {
    require_window(&window, &["main"])?;
    Ok(platform::permissions())
}

#[tauri::command]
fn open_privacy_pane(window: tauri::WebviewWindow, kind: String) -> Result<(), String> {
    require_window(&window, &["main"])?;
    platform::open_privacy_settings(&kind);
    Ok(())
}

#[tauri::command]
fn get_settings(app: AppHandle, window: tauri::WebviewWindow) -> Settings {
    let mut settings = app.state::<AppState>().settings.read().clone();
    // The account session stays on this side; see `account.rs`.
    settings.account_token.clear();
    if window.label() != "main" {
        settings.deepl_key.clear();
        settings.anthropic_key.clear();
        settings.openai_key.clear();
        settings.oxford_app_id.clear();
        settings.oxford_app_key.clear();
    }
    settings
}

fn merge_settings_patch(current: &Settings, patch: serde_json::Value) -> Result<Settings, String> {
    let fields = patch.as_object().ok_or("Settings patch must be an object")?;
    let mut merged = serde_json::to_value(current).map_err(|e| e.to_string())?;
    merged.as_object_mut().ok_or("Invalid settings")?.extend(fields.clone());
    serde_json::from_value(merged).map_err(|e| e.to_string())
}

/// Saves the settings and applies them. Returns shortcuts that are taken.
#[tauri::command]
fn save_settings(app: AppHandle, window: tauri::WebviewWindow, mut settings: Settings, patch: Option<serde_json::Value>) -> Result<Vec<String>, String> {
    if window.label() != "main" { return Err(crate::i18n::text("Chỉ cửa sổ Cài đặt được lưu cài đặt", "Only the settings window may save settings" ).into()); }
    // Merge only edited fields while holding the same lock as tray mutations.
    let state = app.state::<AppState>();
    let mut current = state.settings.write();
    if let Some(patch) = patch {
        settings = merge_settings_patch(&current, patch)?;
    }
    // The settings window never holds the session: keep the one signed in.
    {
        settings.account_token = current.account_token.clone();
        settings.account_email = current.account_email.clone();
    }
    settings::save(&app, &settings).map_err(|e| e.to_string())?;
    i18n::set_language(&settings.app_language);
    *current = settings;
    drop(current);
    app.state::<AppState>().cache.lock().clear();
    engine::writing::clear_cache();
    let failed = register_hotkeys(&app);
    sync_tray(&app);
    let _ = app.emit("settings-changed", ());
    Ok(failed)
}

/// Translates text typed into the settings window's test box.
#[tauri::command]
async fn translate_now(app: AppHandle, text: String) -> Result<engine::Translation, String> {
    let settings = app.state::<AppState>().settings.read().clone();
    engine::translate(&settings, &engine::offline::models_dir(&app), text.trim())
        .await
        .map_err(|e| e.to_string())
}

/// The tray menu's check item, kept so a left click on the icon can update it.
struct TrayItems {
    translate: tauri::menu::MenuItem<tauri::Wry>,
    ocr: tauri::menu::MenuItem<tauri::Wry>,
    live: tauri::menu::MenuItem<tauri::Wry>,
    open: tauri::menu::MenuItem<tauri::Wry>,
    report: tauri::menu::MenuItem<tauri::Wry>,
    quit: tauri::menu::MenuItem<tauri::Wry>,
    latest: Mutex<Option<String>>,
    auto: tauri::menu::CheckMenuItem<tauri::Wry>,
    /// Missing from the Store build, which the Store updates.
    update: Option<tauri::menu::MenuItem<tauri::Wry>>,
}

/// Renames the tray's update item once a newer release is found.
pub fn show_update_in_tray(app: &AppHandle, latest: &str) {
    if let Some(items) = app.try_state::<TrayItems>() {
        *items.latest.lock() = Some(latest.to_string());
    }
    sync_tray(app);
}

fn tray_labels(settings: &Settings, paused: bool, latest: Option<&str>) -> [String; 9] {
    let en = settings.app_language == "en";
    let text = |vi: &str, english: &str| if en { english.to_string() } else { vi.to_string() };
    let on = settings.auto_trigger && !paused;
    let state = if paused { text("tạm dừng", "paused") } else if on { text("đang bật", "on") } else { text("đang tắt", "off") };
    [
        format!("{} ({})", text("Dịch vùng bôi đen", "Translate selection"), format_tray_hotkey(&settings.hotkey)),
        format!("{} ({})", text("Dịch vùng màn hình", "Translate screen region"), format_tray_hotkey(&settings.ocr_hotkey)),
        format!("{} ({})", text("Bật/tắt dịch thời gian thực", "Toggle live translation"), format_tray_hotkey(&settings.live_hotkey)),
        text("Tự hiện khi bôi đen", "Show automatically on selection"),
        text("Cài đặt…", "Settings..."),
        latest.map(|version| format!("{} {version}...", text("Cập nhật lên bản", "Update to")))
            .unwrap_or_else(|| text("Kiểm tra cập nhật…", "Check for updates...")),
        text("Thoát", "Quit"),
        format!("Swipelate: {state} ({})", text("bấm để đổi", "click to toggle")),
        text("Báo lỗi", "Report a bug"),
    ]
}

/// Refresh all labels after settings changes, including a discovered update.
fn sync_tray(app: &AppHandle) {
    let paused = PAUSED.load(std::sync::atomic::Ordering::SeqCst);
    let settings = app.state::<AppState>().settings.read().clone();
    let on = settings.auto_trigger && !paused;
    let labels = if let Some(items) = app.try_state::<TrayItems>() {
        let labels = tray_labels(&settings, paused, items.latest.lock().as_deref());
        let _ = items.translate.set_text(&labels[0]);
        let _ = items.ocr.set_text(&labels[1]);
        let _ = items.live.set_text(&labels[2]);
        let _ = items.auto.set_text(&labels[3]);
        let _ = items.open.set_text(&labels[4]);
        if let Some(update) = &items.update { let _ = update.set_text(&labels[5]); }
        let _ = items.quit.set_text(&labels[6]);
        let _ = items.report.set_text(&labels[8]);
        let _ = items.auto.set_checked(on);
        labels
    } else { tray_labels(&settings, paused, None) };
    let Some(tray) = app.tray_by_id("main") else { return };
    let icon = if on { app.default_window_icon().cloned() } else { Some(tauri::include_image!("icons/tray-off.png")) };
    let _ = tray.set_icon(icon);
    #[cfg(target_os = "macos")]
    let _ = tray.set_icon_as_template(true);
    let _ = tray.set_tooltip(Some(&labels[7]));
}

fn auto_after_click(paused: bool, enabled: bool) -> bool {
    paused || !enabled
}

/// Turns the selection icon on or off, like the E/V switch of an input method.
fn toggle_auto(app: &AppHandle) {
    let was_paused = PAUSED.swap(false, std::sync::atomic::Ordering::SeqCst);
    let updated = {
        let state = app.state::<AppState>();
        let mut settings = state.settings.write();
        settings.auto_trigger = auto_after_click(was_paused, settings.auto_trigger);
        let _ = settings::save(app, &settings);
        settings.clone()
    };
    if was_paused { register_hotkeys(app); }
    if !updated.auto_trigger {
        popup::dismiss(app);
    }
    let _ = app.emit("settings-changed", ());
    sync_tray(app);
}

fn format_tray_hotkey(hotkey: &str) -> String {
    #[cfg(target_os = "macos")]
    {
        hotkey.replace("Alt+", "⌥").replace("Option+", "⌥").replace("Super+", "⌘").replace("Cmd+", "⌘")
    }
    #[cfg(not(target_os = "macos"))]
    {
        hotkey.to_string()
    }
}

fn bug_report_url(version: &str, os: &str) -> String {
    let mut url = reqwest::Url::parse("https://swipelate.com/contact.html").expect("static contact URL");
    url.query_pairs_mut().append_pair("topic", "bug").append_pair("v", version).append_pair("os", os);
    url.into()
}

fn launch_bug_report(app: &AppHandle) -> Result<(), String> {
    let url = bug_report_url(&app.package_info().version.to_string(), std::env::consts::OS);
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_bug_report(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    require_window(&window, &["main"])?;
    launch_bug_report(&app)
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let settings = app.state::<AppState>().settings.read().clone();
    let translate = MenuItemBuilder::with_id("translate", format!("Dịch vùng bôi đen ({})", format_tray_hotkey(&settings.hotkey))).build(app)?;
    let ocr = MenuItemBuilder::with_id("ocr", format!("Dịch vùng màn hình ({})", format_tray_hotkey(&settings.ocr_hotkey))).build(app)?;
    let live = MenuItemBuilder::with_id("live", format!("Bật/tắt dịch thời gian thực ({})", format_tray_hotkey(&settings.live_hotkey))).build(app)?;
    let auto = CheckMenuItemBuilder::with_id("auto", "Tự hiện khi bôi đen")
        .checked(settings.auto_trigger)
        .build(app)?;
    let open = MenuItemBuilder::with_id("settings", "Cài đặt…").build(app)?;
    let update = (!store::packaged()).then(|| MenuItemBuilder::with_id("update", "Kiểm tra cập nhật…").build(app)).transpose()?;
    let report = MenuItemBuilder::with_id("report", "Báo lỗi").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Thoát").build(app)?;
    #[cfg(target_os = "macos")]
    let mut menu = MenuBuilder::new(app).items(&[&auto, &translate, &ocr, &live]).separator().item(&open);
    #[cfg(not(target_os = "macos"))]
    let mut menu = MenuBuilder::new(app).items(&[&translate, &ocr, &live, &auto]).separator().item(&open);
    if let Some(update) = &update {
        menu = menu.item(update);
    }
    let menu = menu.item(&report).separator().item(&quit).build()?;
    app.manage(TrayItems { translate, ocr, live, open, report, quit, auto, update, latest: Mutex::new(None) });

    let mut tray = TrayIconBuilder::with_id("main")
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_tray_icon_event(|tray, event| {
            #[cfg(not(target_os = "macos"))]
            match event {
                TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => {
                    toggle_auto(tray.app_handle())
                }
                TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => show_settings(tray.app_handle()),
                _ => {}
            }
            #[cfg(target_os = "macos")]
            let _ = (tray, event);
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "translate" => popup::translate_selection(app),
            "auto" => toggle_auto(app),
            "ocr" => capture::start(app),
            "live" => capture::toggle_live(app),
            "settings" => show_settings(app),
            "report" => { let _ = launch_bug_report(app); }
            "update" => {
                // The About tab shows the version check and the install button.
                show_settings(app);
                let _ = app.emit("show-update", ());
            }
            "quit" => {
                capture::leave_captions();
                app.exit(0)
            }
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    sync_tray(app);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // A second launch just brings up the settings of the running app.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            #[cfg(debug_assertions)]
            if qa::dispatch(app, &args) { return; }
            for arg in &args {
                if arg.starts_with("swipelate://") && handle_deep_link(app, arg) {
                    return;
                }
            }
            show_settings(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .invoke_handler(tauri::generate_handler![
            telemetry::device_id,
            open_bug_report,
            get_settings,
            get_permissions,
            open_privacy_pane,
            save_settings,
            translate_now,
            last_app,
            popup::popup_state,
            popup::popup_activate,
            popup::popup_resize,
            popup::popup_close,
            popup::popup_copy_image,
            popup::popup_pin,
            popup::popup_lookup,
            popup::popup_polish,
            popup::popup_replace,
            popup::popup_polish_view,
            popup::popup_default_tone,
            open_settings,
            account::account_start,
            account::account_verify,
            account::account_me,
            account::account_preferences,
            account::account_logout,
            account::account_plans,
            account::account_checkout,
            account::account_fetch_qr,
            account::account_order_status,
            account::account_my_payments,
            account::account_request_refund,
            account::account_redeem,
            popup::copy_text,
            capture::capture_region,
            capture::capture_cancel,
            capture::live_begin,
            capture::live_listen,
            capture::caption_languages,
            clipboard::clipboard_list,
            clipboard::clipboard_paste,
            clipboard::clipboard_pin,
            clipboard::clipboard_remove,
            clipboard::clipboard_clear,
            clipboard::clipboard_hide,
            clipboard::clipboard_translate,
            subtitle_translate,
            history::history_list,
            history::history_clear,
            history::history_clear_older_than,
            history::history_clear_matches,
            updater::update_check,
            updater::update_install,
            updater::update_latest,
            updated_from,
            store::autostart_get,
            store::autostart_set,
            store::store_build,
            vocab::vocab_add,
            vocab::vocab_list,
            vocab::vocab_remove,
            vocab::vocab_has,
            vocab::vocab_clear_matches,
            vocab::vocab_export_csv,
            vocab::vocab_save_export,
            vocab::vocab_import_cards,
            vocab::vocab_review,
            vocab::vocab_record_quiz,
            vocab::vocab_stats,
            vocab::vocab_sync,
            engine::offline::offline_models,
            engine::offline::offline_downloads,
            engine::offline::offline_download,
            engine::offline::offline_remove,
            extension_bridge::extension_bridge_status,
            extension_bridge::extension_bridge_generate_code,
            extension_bridge::extension_bridge_revoke,
        ])
        .setup(|app| {
            // First of all: the settings window checks for updates as soon as it loads.
            app.manage(updater::UpdateState(Mutex::new(None)));
            let handle = app.handle().clone();
            capture::remove_legacy_memory(&handle);
            let first_run = !settings::data_dir(&handle).join("settings.json").exists();
            // A version other than the one that ran last: the app was just updated.
            // The installer starts it again without a window, so it has to say so itself.
            // Managed first: the settings window may ask while the rest is still being set up.
            let version_file = settings::data_dir(&handle).join("last-version");
            let current = app.package_info().version.to_string();
            let previous = std::fs::read_to_string(&version_file).map(|text| text.trim().to_string()).ok();
            // Without the note of this version, every start would look like an update.
            let noted = std::fs::write(&version_file, &current).is_ok();
            let upgraded = detect_upgrade(first_run, noted, previous.as_deref(), &current);
            let updated = upgraded.is_some();
            app.manage(UpdatedFrom(Mutex::new(upgraded)));
            let loaded = settings::load(&handle);
            i18n::set_language(&loaded.app_language);
            if first_run {
                let _ = settings::save(&handle, &loaded);
                // Runs in the background from sign-in by default; the settings can turn it off.
                // The Store package's startup task is on from its manifest.
                if !cfg!(debug_assertions) && !store::packaged() {
                    use tauri_plugin_autostart::ManagerExt;
                    let _ = handle.autolaunch().enable();
                }
            }
            // Until 0.1.21 the app was "Quick Translate" and started with the system
            // under that name. On Windows the installer moves it over.
            #[cfg(target_os = "macos")]
            if let Some(home) = std::env::var_os("HOME") {
                let old = std::path::Path::new(&home).join("Library/LaunchAgents/Quick Translate.plist");
                if std::fs::remove_file(old).is_ok() {
                    use tauri_plugin_autostart::ManagerExt;
                    let _ = handle.autolaunch().enable();
                }
            }
            app.manage(AppState {
                settings: RwLock::new(loaded),
                popup: Mutex::new(popup::PopupState::default()),
                cache: Mutex::new(BoundedCache::new(TRANSLATION_CACHE_CAP)),
                gesture: AtomicU64::new(0),
            });
            log("started");

            #[cfg(target_os = "macos")]
            {
                let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            if let Some(main_win) = handle.get_webview_window("main") {
                platform::apply_main_vibrancy(&main_win);
            }
            let overlay = popup::create_window(&handle)?;
            platform::prepare_overlay(&overlay);
            let capture_overlay = capture::create_window(&handle)?;
            platform::prepare_capture_overlay(&capture_overlay);
            clipboard::create_window(&handle)?;
            clipboard::start(handle.clone());
            platform::register_services(&handle);
            build_tray(&handle)?;
            register_hotkeys(&handle);
            telemetry::start(handle.clone());
            features::start(handle.clone());
            updater::start(handle.clone());
            let bridge = extension_bridge::BridgeState::load(&handle);
            app.manage(bridge.clone());
            extension_bridge::start_server(handle.clone(), bridge);
            engine::warm(&handle.state::<AppState>().settings.read());
            history::prune_on_start(&handle);

            std::thread::spawn(|| loop {
                std::thread::sleep(std::time::Duration::from_secs(120));
                engine::offline::prune_idle_models(std::time::Duration::from_secs(300));
            });

            let (tx, rx) = std::sync::mpsc::channel();
            platform::start_mouse_hook(tx);
            let worker = handle.clone();
            std::thread::spawn(move || trigger::run(worker, rx));
            let hover = handle.clone();
            std::thread::spawn(move || trigger::run_hover(hover));

            let hidden = std::env::args().any(|arg| arg == "--hidden") || store::started_at_sign_in();
            // Windows passes a swipelate:// link as an argument when it starts the app for it.
            #[cfg(windows)]
            let linked = std::env::args().skip(1).any(|arg| arg.starts_with("swipelate://") && handle_deep_link(&handle, &arg));
            #[cfg(not(windows))]
            let linked = false;
            let hidden = hidden || linked;
            let open_settings = std::env::args().any(|arg| arg == "--settings");
            if ((first_run || updated) && !hidden) || open_settings {
                show_settings(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Focused(false) = event {
                if window.label() == clipboard::LABEL {
                    clipboard::blurred(window.app_handle());
                }
            }
            // Closing the settings window keeps the app running in the tray.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                show_settings(app);
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => {
                for url in urls {
                    handle_deep_link(app, url.as_str());
                }
            }
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                capture::leave_captions();
            }
            _ => {}
        });
}

#[cfg(test)]
mod deep_link_tests {
    use super::*;

    #[test]
    fn parses_valid_swipelate_urls() {
        assert_eq!(
            parse_deep_link("swipelate://translate?text=hello%20world"),
            Some(DeepLinkAction::Translate("hello world".into()))
        );
        assert_eq!(
            parse_deep_link("swipelate://polish?text=I%20goes%20home"),
            Some(DeepLinkAction::Polish("I goes home".into()))
        );
        assert_eq!(parse_deep_link("swipelate://ocr"), Some(DeepLinkAction::Ocr));
        assert_eq!(parse_deep_link("swipelate://clipboard"), Some(DeepLinkAction::Clipboard));
        assert_eq!(parse_deep_link("swipelate://settings"), Some(DeepLinkAction::Settings));
        assert_eq!(parse_deep_link("swipelate://open"), Some(DeepLinkAction::Settings));
    }

    #[test]
    fn rejects_invalid_or_empty_urls() {
        assert_eq!(parse_deep_link("https://swipelate.com/"), None);
        assert_eq!(parse_deep_link("swipelate://translate?text=%20%20"), None);
        assert_eq!(parse_deep_link("swipelate://unknown"), None);
    }
}

#[cfg(test)]
mod tray_tests {
    use super::*;
    #[test]
    fn settings_patch_preserves_tray_changes_and_rejects_bad_fields() {
        let current = Settings { auto_trigger: false, ..Settings::default() };
        let patched = merge_settings_patch(&current, serde_json::json!({"anthropic_key": "new"})).unwrap();
        assert!(!patched.auto_trigger);
        assert_eq!(patched.anthropic_key, "new");
        assert!(merge_settings_patch(&current, serde_json::json!({"auto_trigger": "wrong"})).is_err());
        assert!(merge_settings_patch(&current, serde_json::json!([])).is_err());
    }
    #[test]
    fn tray_labels_follow_language_shortcuts_and_update() {
        let mut settings = Settings::default();
        let vietnamese = tray_labels(&settings, false, None);
        settings.app_language = "en".into();
        settings.hotkey = "Ctrl+F9".into();
        let labels = tray_labels(&settings, true, Some("9.9.9"));
        assert_eq!(labels[0], "Translate selection (Ctrl+F9)");
        assert_eq!(labels[5], "Update to 9.9.9...");
        assert!(labels[7].contains("paused"));
        assert_ne!(vietnamese[3], labels[3]);
        assert_eq!(vietnamese[8], "Báo lỗi");
        assert_eq!(labels[8], "Report a bug");
    }
    #[test]
    fn bug_report_contains_only_public_metadata() {
        for os in ["windows", "macos"] {
            let url = reqwest::Url::parse(&bug_report_url("0.1.44-beta.1+test", os)).unwrap();
            assert_eq!(url.origin().ascii_serialization(), "https://swipelate.com");
            assert_eq!(url.path(), "/contact.html");
            let pairs: Vec<_> = url.query_pairs().collect();
            assert_eq!(pairs, vec![("topic".into(), "bug".into()), ("v".into(), "0.1.44-beta.1+test".into()), ("os".into(), os.into())]);
        }
    }
    #[test]
    fn tray_click_resumes_paused_auto_translation() {
        assert!(auto_after_click(true, true));
        assert!(auto_after_click(true, false));
        assert!(!auto_after_click(false, true));
        assert!(auto_after_click(false, false));
    }
    #[test]
    fn window_ipc_guards_and_capabilities_are_least_privilege() {
        assert!(window_allowed("main", &["main"]));
        assert!(!window_allowed("clipboard", &["main"]));
        assert!(!window_allowed("popup", &["main"]));
        assert!(!window_allowed("capture", &["main"]));
        assert!(window_allowed("update", &["main", "update"]));
        assert!(!window_allowed("clipboard", &["main", "update"]));
        assert!(window_allowed("popup", &["main", "popup"]));
        assert!(!window_allowed("clipboard", &["main", "popup"]));

        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        for (file, expected_window, allow_opener, allow_autostart) in [
            ("default.json", "main", true, true),
            ("popup.json", "popup", true, false),
            ("clipboard.json", "clipboard", false, false),
            ("update.json", "update", false, false),
            ("capture.json", "capture", false, false),
        ] {
            let raw = std::fs::read_to_string(dir.join(file)).expect(file);
            let cap: serde_json::Value = serde_json::from_str(&raw).expect(file);
            let windows: Vec<&str> = cap["windows"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
            assert_eq!(windows, vec![expected_window], "{file} must target only {expected_window}");
            let perms: Vec<&str> = cap["permissions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().or_else(|| v.get("identifier").and_then(|id| id.as_str())).unwrap())
                .collect();
            assert_eq!(perms.iter().any(|p| p.starts_with("opener:")), allow_opener, "{file} opener mismatch");
            assert_eq!(perms.iter().any(|p| p.starts_with("autostart:")), allow_autostart, "{file} autostart mismatch");
        }
    }
}
