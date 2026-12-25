//! Clipboard board: the texts copied lately, in a small window to paste one
//! of them again. Works like Win+V on Windows: the list lives in memory and
//! only pinned texts survive a restart.

use std::sync::atomic::{AtomicIsize, AtomicU64, AtomicUsize, Ordering};
use std::sync::LazyLock;
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::{log, platform, popup, settings, AppState};

pub const LABEL: &str = "clipboard";
const WIDTH: f64 = 680.0;
const HEIGHT: f64 = 430.0;
/// Texts kept besides the pinned ones.
const LIMIT: usize = 50;
/// Longer texts are not kept.
const MAX_BYTES: usize = 100_000;
/// Budget for stored base64 data URLs (including their encoding overhead).
const MAX_IMAGE_BYTES: usize = 64 * 1024 * 1024;
const TICK: Duration = Duration::from_millis(300);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Item {
    pub id: u64,
    pub text: String,
    pub pinned: bool,
    /// True when this entry represents an image copied to the clipboard
    /// (e.g. a screenshot). Display text is rendered by the UI from neutral metadata.
    #[serde(default)]
    pub image: bool,
    /// Original image width in pixels (language-neutral metadata).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_width: Option<usize>,
    /// Original image height in pixels (language-neutral metadata).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_height: Option<usize>,
    /// Base64 data URL (data:image/png;base64,...) for previewing screenshots/images.
    #[serde(default)]
    pub image_data: Option<String>,
    /// Lossless original for pasting and pinned persistence; never use the preview to paste.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_original: Option<String>,
    /// Rich text HTML format when available, preserving fonts, styles, and colors.
    #[serde(default)]
    pub html: Option<String>,
    /// The application it was copied in, when known.
    #[serde(default)]
    pub app: Option<String>,
    /// When it was copied, in milliseconds since 1970.
    #[serde(default)]
    pub at: u64,
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_millis() as u64).unwrap_or(0)
}

fn rgba_to_png_data_urls(width: u32, height: u32, rgba: &[u8]) -> (Option<String>, Option<String>) {
    use image::{ImageBuffer, Rgba};

    let Some(img): Option<ImageBuffer<Rgba<u8>, _>> = ImageBuffer::from_raw(width, height, rgba.to_vec()) else {
        return (None, None);
    };
    let original = png_data_url(&img).filter(|url| url.len() <= MAX_IMAGE_BYTES);
    let max_dim = 160;
    let preview = if width > max_dim || height > max_dim {
        let (nw, nh) = if width > height {
            (max_dim, (height * max_dim / width).max(1))
        } else {
            ((width * max_dim / height).max(1), max_dim)
        };
        image::imageops::resize(&img, nw, nh, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    (original, png_data_url(&preview))
}

fn png_data_url(img: &image::RgbaImage) -> Option<String> {
    use base64::Engine;
    let mut buf = std::io::Cursor::new(Vec::new());
    img.write_to(&mut buf, image::ImageFormat::Png).ok()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
    Some(format!("data:image/png;base64,{b64}"))
}

fn write_clipboard_image(item: &Item, write: impl FnOnce(arboard::ImageData<'static>) -> anyhow::Result<()>) -> anyhow::Result<()> {
    use base64::Engine;
    let data_url = item.image_original.as_deref().ok_or_else(|| anyhow::anyhow!(crate::i18n::text(
        "Ảnh gốc không khả dụng. Hãy sao chép lại ảnh từ ứng dụng nguồn.",
        "The original image is unavailable. Copy the image again from its source application.",
    )))?;
    let b64 = data_url.strip_prefix("data:image/png;base64,").unwrap_or(data_url);
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64)?;
    let dynamic = image::load_from_memory(&bytes)?;
    let rgba = dynamic.to_rgba8();
    let (width, height) = (rgba.width() as usize, rgba.height() as usize);
    let raw = rgba.into_raw();
    let img_data = arboard::ImageData {
        width,
        height,
        bytes: std::borrow::Cow::Owned(raw),
    };
    write(img_data)
}

/// Copied texts, newest first.
#[derive(Default)]
pub struct Store {
    items: Vec<Item>,
    next: u64,
}

impl Store {
    /// Puts a copied text on top; a text already known moves up instead.
    pub fn add(&mut self, text: &str, html: Option<String>, app: Option<String>) -> bool {
        self.add_item(text, html, false, None, None, None, None, app)
    }

    /// Puts an image placeholder on top with language-neutral dimensions and preview data.
    pub fn add_image(&mut self, original: Option<String>, preview: Option<String>, width: usize, height: usize, app: Option<String>) -> bool {
        let (image_width, image_height, label) = if width > 0 && height > 0 {
            (Some(width), Some(height), format!("{width}×{height}"))
        } else {
            (None, None, String::new())
        };
        self.add_item(&label, None, true, image_width, image_height, preview, original, app)
    }

    #[allow(clippy::too_many_arguments)]
    fn add_item(
        &mut self,
        text: &str,
        html: Option<String>,
        image: bool,
        image_width: Option<usize>,
        image_height: Option<usize>,
        image_data: Option<String>,
        image_original: Option<String>,
        app: Option<String>,
    ) -> bool {
        if !image && (text.trim().is_empty() || text.len() > MAX_BYTES) {
            return false;
        }
        if let Some(newest) = self.items.first_mut().filter(|item| item.text == text && item.image == image && (!image || (image_original.is_some() && item.image_original == image_original))) {
            newest.app = app;
            newest.at = now();
            if html.is_some() {
                newest.html = html;
            }
            if image {
                newest.image_width = image_width;
                newest.image_height = image_height;
            }
            return false;
        }
        let pinned = match self.items.iter().position(|item| item.text == text && item.image == image && (!image || (image_original.is_some() && item.image_original == image_original))) {
            Some(index) => self.items.remove(index).pinned,
            None => false,
        };
        self.next += 1;
        self.items.insert(
            0,
            Item { id: self.next, text: text.to_string(), image, image_width, image_height, image_data, image_original, html, pinned, app, at: now() },
        );
        self.trim_images(MAX_IMAGE_BYTES);
        let mut loose = 0;
        self.items.retain(|item| {
            item.pinned || {
                loose += 1;
                loose <= LIMIT
            }
        });
        true
    }

    /// Evict oldest unpinned images before pinned ones, leaving all text alone.
    /// Always retain the newest image, even when it alone exceeds the budget.
    fn trim_images(&mut self, budget: usize) {
        let newest = self.items.iter().position(|item| item.image);
        let mut bytes: usize = self.items.iter().filter(|item| item.image)
            .map(image_bytes).sum();
        for pinned in [false, true] {
            for index in (0..self.items.len()).rev() {
                if bytes <= budget { return; }
                let item = &self.items[index];
                if Some(index) != newest && item.image && item.pinned == pinned {
                    bytes -= image_bytes(item);
                    self.items.remove(index);
                }
            }
        }
    }

    pub fn pin(&mut self, id: u64, pinned: bool) {
        if let Some(item) = self.items.iter_mut().find(|item| item.id == id) {
            item.pinned = pinned;
        }
    }

    pub fn remove(&mut self, id: u64) {
        self.items.retain(|item| item.id != id);
    }

    /// Empties the list; pinned texts stay.
    pub fn clear(&mut self) {
        self.items.retain(|item| item.pinned);
    }

    pub fn text(&self, id: u64) -> Option<String> {
        self.items.iter().find(|item| item.id == id).map(|item| item.text.clone())
    }

    fn pinned(&self) -> Vec<Item> {
        self.items.iter().filter(|item| item.pinned).cloned().collect()
    }

    fn load_pinned(&mut self, json: &str) {
        let mut pinned: Vec<Item> = serde_json::from_str(json).unwrap_or_default();
        self.next = pinned.iter().map(|item| item.id).max().unwrap_or(0);
        pinned.retain(|item| item.pinned);
        self.items = pinned;
        self.trim_images(MAX_IMAGE_BYTES);
    }
}

fn image_bytes(item: &Item) -> usize {
    item.image_data.as_ref().map_or(0, String::len)
        + item.image_original.as_ref().map_or(0, String::len)
}

static STORE: LazyLock<Mutex<Store>> = LazyLock::new(Mutex::default);
/// Count of active in-flight copies made by the app itself.
static BUSY: AtomicUsize = AtomicUsize::new(0);
/// Seqlock-like counter bumped before and after every internal copy so the
/// watcher never mistakes an in-flight or just-finished app copy for a user copy.
static OWN: AtomicU64 = AtomicU64::new(0);
/// The window that was in front when the board opened, to paste into.
static TARGET: AtomicIsize = AtomicIsize::new(0);

struct OwnGuard;

impl Drop for OwnGuard {
    fn drop(&mut self) {
        OWN.fetch_add(1, Ordering::SeqCst);
        BUSY.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Runs a copy the app makes for itself, so it does not end up in the list.
pub fn own<T>(copy: impl FnOnce() -> T) -> T {
    BUSY.fetch_add(1, Ordering::SeqCst);
    OWN.fetch_add(1, Ordering::SeqCst);
    let _guard = OwnGuard;
    copy()
}

fn pinned_path(app: &AppHandle) -> std::path::PathBuf {
    settings::data_dir(app).join("clipboard.json")
}

fn save_pinned(app: &AppHandle) {
    let pinned = STORE.lock().pinned();
    if let Ok(json) = serde_json::to_string(&pinned) {
        if let Err(error) = std::fs::write(pinned_path(app), json) {
            log(format!("clipboard: pinned texts not saved: {error}"));
        }
    }
}

fn enabled(app: &AppHandle) -> bool {
    !app.state::<AppState>().settings.read().clipboard_hotkey.trim().is_empty()
}

fn changed(app: &AppHandle) {
    let _ = app.emit_to(LABEL, "clipboard-changed", ());
}

pub fn create_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App("index.html".into()))
        .title("Swipelate Clipboard")
        .inner_size(WIDTH, HEIGHT)
        .min_inner_size(520.0, 340.0)
        .visible(false)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        // Glass: the system blurs what is behind the window. Each system takes the effect it knows.
        .effects(
            EffectsBuilder::new()
                .effects([Effect::Popover, Effect::Acrylic])
                .state(EffectState::Active)
                .radius(14.0)
                .build(),
        )
        .resizable(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
}

/// Loads the pinned texts and starts watching the clipboard.
pub fn start(app: AppHandle) {
    if let Ok(json) = std::fs::read_to_string(pinned_path(&app)) {
        STORE.lock().load_pinned(&json);
    }
    std::thread::spawn(move || watch(app));
}

struct WatchTracker {
    seen: u64,
    own: u64,
}

impl WatchTracker {
    fn new(seen: u64, own: u64) -> Self {
        Self { seen, own }
    }

    /// Evaluates one poll tick using a seqlock check around `read_change`:
    /// returns `Some(own_snapshot)` only when the clipboard changed while no
    /// internal `own()` operation was active or ran concurrently.
    fn poll(
        &mut self,
        read_busy: impl Fn() -> usize,
        read_own: impl Fn() -> u64,
        read_change: impl FnOnce() -> u64,
    ) -> Option<u64> {
        let own_before = read_own();
        if read_busy() > 0 {
            return None;
        }
        let now = read_change();
        let own_after = read_own();
        if read_busy() > 0 || own_after != own_before {
            // An internal copy ran concurrently with our poll; wait for the next quiet tick.
            return None;
        }
        if now == self.seen {
            // Clipboard stayed unchanged through a quiet tick (e.g. selection_via_copy
            // found nothing to copy), so advance our own watermark safely.
            self.own = own_after;
            return None;
        }
        self.seen = now;
        if own_after != self.own {
            self.own = own_after;
            return None;
        }
        Some(own_after)
    }
}

fn watch(app: AppHandle) {
    let mut tracker = WatchTracker::new(platform::clipboard_change(), OWN.load(Ordering::SeqCst));
    loop {
        std::thread::sleep(TICK);
        let Some(own_snapshot) = tracker.poll(
            || BUSY.load(Ordering::SeqCst),
            || OWN.load(Ordering::SeqCst),
            platform::clipboard_change,
        ) else {
            continue;
        };
        if !enabled(&app) {
            std::thread::sleep(Duration::from_millis(800));
            continue;
        }
        if platform::clipboard_concealed() {
            continue;
        }
        // Texts the app itself puts there (a copied translation) have no source to show.
        let source = platform::foreground_app().filter(|name| !name.starts_with("swipelate"));
        let excluded = source.as_ref().is_some_and(|name| {
            app.state::<AppState>().settings.read().excluded_apps.iter().any(|e| e.eq_ignore_ascii_case(name))
        });
        if excluded {
            continue;
        }
        // Re-check before reading so a concurrent own() never leaks into the board.
        if BUSY.load(Ordering::SeqCst) > 0 || OWN.load(Ordering::SeqCst) != own_snapshot {
            continue;
        }
        let pinned_ids = || STORE.lock().items.iter().filter(|item| item.pinned).map(|item| item.id).collect::<Vec<_>>();
        let previous_pins = pinned_ids();
        // Try text first; fall back to an image when the clipboard holds a picture.
        let added = if let Some(text) = arboard::Clipboard::new().and_then(|mut cb| cb.get_text()).ok() {
            let html = platform::clipboard_html();
            if BUSY.load(Ordering::SeqCst) > 0 || OWN.load(Ordering::SeqCst) != own_snapshot {
                false
            } else {
                STORE.lock().add(&text, html, source)
            }
        } else if platform::clipboard_has_image() {
            let (original, preview, w, h) = if let Ok(img) = arboard::Clipboard::new().and_then(|mut cb| cb.get_image()) {
                let (original, preview) = rgba_to_png_data_urls(img.width as u32, img.height as u32, &img.bytes);
                (original, preview, img.width, img.height)
            } else {
                (None, None, 0, 0)
            };
            if BUSY.load(Ordering::SeqCst) > 0 || OWN.load(Ordering::SeqCst) != own_snapshot {
                false
            } else {
                STORE.lock().add_image(original, preview, w, h, source)
            }
        } else {
            false
        };
        if added {
            // Budget eviction or moving a known pinned item must survive restart too.
            if previous_pins != pinned_ids() {
                save_pinned(&app);
            }
            changed(&app);
        }
    }
}

fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
    }
}

/// The shortcut: opens the board on the screen the pointer is on, or closes it.
pub fn toggle(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    if window.is_visible().unwrap_or(false) {
        hide(app);
        return;
    }
    let front = platform::foreground_handle();
    let own_pid = std::process::id() as isize;
    if front != own_pid && front != 0 {
        TARGET.store(front, Ordering::SeqCst);
    }
    let (x, y) = platform::cursor_pos();
    let (area, scale) = platform::monitor_at(app, x, y);
    #[cfg(target_os = "macos")]
    let (width, height) = {
        let _ = scale;
        (WIDTH as i32, HEIGHT as i32)
    };
    #[cfg(not(target_os = "macos"))]
    let (width, height) = ((WIDTH * scale) as i32, (HEIGHT * scale) as i32);
    // Centred and a little above the middle, where macOS puts Spotlight.
    let left = area.left + (area.right - area.left - width) / 2;
    let top = area.top + ((area.bottom - area.top - height) / 3).max(0);
    platform::set_window_pos(&window, left, top);
    let _ = app.emit_to(LABEL, "clipboard-open", ());
    platform::show_clipboard_window(&window);
    log("clipboard: board opened");
}

/// The board lost the keyboard: the user went elsewhere.
pub fn blurred(app: &AppHandle) {
    hide(app);
}

#[tauri::command]
pub fn clipboard_list() -> Vec<Item> {
    STORE.lock().items.iter().map(|item| Item {
        image_original: None,
        id: item.id, text: item.text.clone(), pinned: item.pinned, image: item.image,
        image_width: item.image_width, image_height: item.image_height,
        image_data: item.image_data.clone(), html: item.html.clone(),
        app: item.app.clone(), at: item.at,
    }).collect()
}

async fn auto_paste(app: AppHandle, target: isize) -> Result<bool, String> {
    let worker_app = app.clone();
    let pasted = tauri::async_runtime::spawn_blocking(move || {
        hide(&worker_app);
        target != 0 && paste_into(target)
    }).await.map_err(|error| error.to_string())?;
    if !pasted {
        if let Some(window) = app.get_webview_window(LABEL) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
    Ok(pasted)
}

/// Brings `target` back in front and presses paste. False, with nothing
/// pasted, when the window did not come back in time.
pub fn paste_into(target: isize) -> bool {
    platform::activate(target);

    let start = std::time::Instant::now();
    let deadline = start + Duration::from_millis(350);
    let mut focused = false;
    let mut elapsed = Duration::ZERO;

    while std::time::Instant::now() < deadline {
        if platform::foreground_handle() == target {
            focused = true;
            elapsed = start.elapsed();
            break;
        }
        std::thread::sleep(Duration::from_millis(30));
    }

    if !focused {
        let current = platform::foreground_handle();
        log(format!("clipboard: target {target} not frontmost after 350ms (current: {current}), paste left to user"));
        return false;
    }

    log(format!("clipboard: focus restored to {target} in {}ms, sending paste", elapsed.as_millis()));
    std::thread::sleep(Duration::from_millis(40));
    platform::send_paste();
    true
}

/// What the clipboard held before the app pasted something of its own.
enum Saved {
    Text(String, Option<String>),
    Image(arboard::ImageData<'static>),
    Nothing,
}

fn save_clipboard_with(concealed: impl FnOnce() -> bool, read: impl FnOnce() -> Saved) -> Saved {
    if concealed() {
        return Saved::Nothing;
    }
    read()
}

fn save_clipboard() -> Saved {
    save_clipboard_with(platform::clipboard_concealed, || {
        let Ok(mut clipboard) = arboard::Clipboard::new() else { return Saved::Nothing };
        if let Ok(text) = clipboard.get_text() {
            return Saved::Text(text, platform::clipboard_html());
        }
        match clipboard.get_image() {
            Ok(image) => Saved::Image(image.to_owned_img()),
            Err(_) => Saved::Nothing,
        }
    })
}

fn restore_clipboard(saved: Saved) {
    let _ = own(|| match saved {
        Saved::Text(text, html) => write_clipboard_text(
            &text,
            html.as_deref(),
            platform::set_clipboard_html,
            |plain| arboard::Clipboard::new().and_then(|mut c| c.set_text(plain)).map_err(Into::into),
        )
        .map_err(|e| e.to_string()),
        Saved::Image(image) => arboard::Clipboard::new().and_then(|mut c| c.set_image(image)).map_err(|e| e.to_string()),
        Saved::Nothing => Ok(()),
    });
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplaceOutcome {
    Pasted,
    Copied,
    BlockedSecret,
    WriteError(String),
}

fn replace_in_with(
    target: isize,
    text: &str,
    concealed: impl FnOnce() -> bool,
    save: impl FnOnce() -> Saved,
    write: impl FnOnce(String) -> Result<(), String>,
    paste: impl FnOnce(isize) -> bool,
    wait_after_paste: impl FnOnce(),
    restore: impl FnOnce(Saved),
) -> ReplaceOutcome {
    if concealed() {
        // Never overwrite a concealed secret (password manager item) without a restorable snapshot.
        return ReplaceOutcome::BlockedSecret;
    }
    let saved = save();
    if let Err(err) = write(text.to_string()) {
        return ReplaceOutcome::WriteError(err);
    }
    if target == 0 || !paste(target) {
        return ReplaceOutcome::Copied;
    }
    // The target reads the clipboard while it handles the paste; give it time.
    wait_after_paste();
    restore(saved);
    ReplaceOutcome::Pasted
}

/// Pastes `text` over the selection in `target`. The user's clipboard comes
/// back afterwards and none of this enters the clipboard list.
pub fn replace_in(target: isize, text: &str) -> ReplaceOutcome {
    replace_in_with(
        target,
        text,
        platform::clipboard_concealed,
        save_clipboard,
        |text| own(|| arboard::Clipboard::new().and_then(|mut c| c.set_text(text)).map_err(|e| e.to_string())),
        paste_into,
        || std::thread::sleep(Duration::from_millis(500)),
        restore_clipboard,
    )
}

/// Puts a text of the list back on the clipboard and pastes it where the user was.
#[tauri::command]
pub async fn clipboard_paste(app: AppHandle, id: u64) -> Result<bool, String> {
    let item = STORE.lock().items.iter().find(|i| i.id == id).cloned().ok_or(crate::i18n::text("Mục clipboard không còn khả dụng", "Clipboard item is no longer available"))?;
    let target = TARGET.load(Ordering::SeqCst);
    own(|| -> Result<(), String> {
        if item.image {
            write_clipboard_image(&item, |image| {
                arboard::Clipboard::new()?.set_image(image)?;
                Ok(())
            }).map_err(|error| error.to_string())
        } else {
            write_clipboard_text(&item.text, item.html.as_deref(),
                platform::set_clipboard_html,
                |text| arboard::Clipboard::new().and_then(|mut cb| cb.set_text(text)).map_err(Into::into))
                .map_err(|error| error.to_string())
        }
    })?;
    auto_paste(app, target).await
}

fn write_clipboard_text(
    text: &str,
    html: Option<&str>,
    rich: impl FnOnce(&str, &str) -> anyhow::Result<()>,
    plain: impl FnOnce(&str) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    if let Some(html) = html {
        if rich(html, text).is_ok() { return Ok(()); }
    }
    plain(text)
}

#[tauri::command]
pub fn clipboard_pin(app: AppHandle, id: u64, pinned: bool) {
    STORE.lock().pin(id, pinned);
    save_pinned(&app);
    changed(&app);
}

#[tauri::command]
pub fn clipboard_remove(app: AppHandle, id: u64) {
    STORE.lock().remove(id);
    save_pinned(&app);
    changed(&app);
}

#[tauri::command]
pub fn clipboard_clear(app: AppHandle) {
    STORE.lock().clear();
    changed(&app);
}

#[tauri::command]
pub fn clipboard_hide(app: AppHandle) {
    hide(&app);
}

/// Translates a text of the list in the usual popup.
#[tauri::command]
pub fn clipboard_translate(app: AppHandle, id: u64) {
    let Some(text) = STORE.lock().text(id) else { return };
    hide(&app);
    popup::translate_text(&app, text, None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_resolution_image_survives_history_pinning_restart_and_paste() {
        use base64::Engine;
        let (width, height) = (1920, 1080);
        let pixels: Vec<u8> = (0..width * height).flat_map(|i| {
            [(i % 256) as u8, (i / width % 256) as u8, (i / 7 % 256) as u8, 255]
        }).collect();
        let (original, preview) = rgba_to_png_data_urls(width, height, &pixels);
        let preview_bytes = base64::engine::general_purpose::STANDARD
            .decode(preview.as_ref().unwrap().strip_prefix("data:image/png;base64,").unwrap()).unwrap();
        let thumbnail = image::load_from_memory(&preview_bytes).unwrap();
        assert_eq!((thumbnail.width(), thumbnail.height()), (160, 90));
        let mut store = Store::default();
        assert!(store.add_image(original, preview, width as usize, height as usize, None));
        let assert_paste = |item: &Item| {
            write_clipboard_image(item, |image| {
                assert_eq!((image.width, image.height), (1920, 1080));
                assert_eq!(image.bytes.as_ref(), pixels.as_slice());
                Ok(())
            }).unwrap();
        };
        assert_paste(&store.items[0]);
        store.pin(store.items[0].id, true);
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/clipboard-image-roundtrip.json");
        std::fs::write(&path, serde_json::to_vec(&store.pinned()).unwrap()).unwrap();
        let mut restarted = Store::default();
        restarted.load_pinned(&std::fs::read_to_string(&path).unwrap());
        std::fs::remove_file(path).unwrap();
        assert_eq!(restarted.items.len(), 1);
        assert!(restarted.items[0].pinned);
        assert_paste(&restarted.items[0]);
    }

    #[test]
    fn legacy_thumbnail_only_image_cannot_be_pasted_as_an_original() {
        let (_, preview) = rgba_to_png_data_urls(1920, 1080, &vec![255; 1920 * 1080 * 4]);
        let mut store = Store::default();
        store.load_pinned(&serde_json::json!([{
            "id": 1, "text": "1920×1080", "pinned": true, "image": true,
            "image_width": 1920, "image_height": 1080, "image_data": preview,
        }]).to_string());
        assert!(write_clipboard_image(&store.items[0], |_| panic!("must not write thumbnail")).is_err());
    }

    #[test]
    fn budget_and_identity_use_originals_even_when_thumbnails_match() {
        let mut store = Store::default();
        store.add_image(Some("original-a".into()), Some("same".into()), 1920, 1080, None);
        store.add_image(Some("original-b".into()), Some("same".into()), 1920, 1080, None);
        assert_eq!(store.items.len(), 2);
        store.trim_images(28); // 2 * (10-byte original + 4-byte preview).
        assert_eq!(store.items.len(), 2);
        store.trim_images(27);
        assert_eq!(store.items.len(), 1);
        assert_eq!(store.items[0].image_original.as_deref(), Some("original-b"));
    }

    fn texts(store: &Store) -> Vec<&str> {
        store.items.iter().map(|item| item.text.as_str()).collect()
    }

    #[test]
    fn failed_html_write_falls_back_to_plain_and_reports_failure() {
        let result = write_clipboard_text("hello", Some("<b>hello</b>"),
            |_, _| anyhow::bail!("busy"),
            |text| { assert_eq!(text, "hello"); Ok(()) });
        assert!(result.is_ok());
        assert!(write_clipboard_text("hello", Some("<b>hello</b>"),
            |_, _| anyhow::bail!("busy"), |_| anyhow::bail!("still busy")).is_err());
        assert!(write_clipboard_text("hello", Some("<b>hello</b>"),
            |_, _| Ok(()), |_| panic!("must preserve successful HTML")).is_ok());
    }

    #[test]
    fn distinct_images_with_equal_dimensions_are_kept_and_notify() {
        let mut store = Store::default();
        assert!(store.add_image(Some("first".into()), None, 100, 100, None));
        assert!(store.add_image(Some("second".into()), None, 100, 100, None));
        assert_eq!(store.items.len(), 2);
        assert_eq!(store.items[0].image_original.as_deref(), Some("second"));
        assert!(!store.add_image(Some("second".into()), None, 100, 100, None));
        assert!(store.add_image(Some("first".into()), None, 100, 100, None));
        assert_eq!(store.items.len(), 2);
        assert!(store.add_image(None, None, 100, 100, None));
    }

    fn image_item(store: &mut Store, data: &str, pinned: bool) -> u64 {
        assert!(store.add_image(Some(data.into()), None, 100, 100, None));
        let id = store.items[0].id;
        store.pin(id, pinned);
        id
    }

    #[test]
    fn image_budget_drops_oldest_unpinned_before_any_pinned_or_text() {
        let mut store = Store::default();
        let pinned = image_item(&mut store, "aaaa", true);
        let oldest = image_item(&mut store, "bbbb", false);
        store.add("keep text", None, None);
        let text_id = store.items[0].id;
        let newer = image_item(&mut store, "cccc", false);
        let newest = image_item(&mut store, "dddd", false);
        store.trim_images(12);
        assert_eq!(store.items.iter().map(|i| i.id).collect::<Vec<_>>(),
            [newest, newer, text_id, pinned]);
        assert!(!store.items.iter().any(|i| i.id == oldest));
        store.trim_images(8);
        assert_eq!(store.items.iter().map(|i| i.id).collect::<Vec<_>>(), [newest, text_id, pinned]);
        assert_eq!(store.items[2].id, pinned);
    }

    #[test]
    fn image_budget_uses_oldest_pins_only_after_unpinned_images() {
        let mut store = Store::default();
        image_item(&mut store, "aaaa", true);
        let pin = image_item(&mut store, "bbbb", true);
        image_item(&mut store, "cccc", false);
        let newest = image_item(&mut store, "dddd", true);
        store.trim_images(8);
        assert_eq!(store.items.iter().map(|i| i.id).collect::<Vec<_>>(), [newest, pin]);
    }

    #[test]
    fn oversized_newest_image_survives_even_below_newer_text() {
        let mut store = Store::default();
        image_item(&mut store, "old", true);
        let newest = image_item(&mut store, "oversized", false);
        store.add("keep text", None, None);
        store.trim_images(2);
        assert_eq!(store.items.len(), 2);
        assert_eq!(store.items[0].text, "keep text");
        assert_eq!(store.items[1].id, newest);
        assert_eq!(store.items[1].image_original.as_deref(), Some("oversized"));
    }

    #[test]
    fn image_budget_counts_encoded_bytes_and_keeps_exact_boundary() {
        let mut store = Store::default();
        image_item(&mut store, "data:image/png;base64,AAAA", false);
        image_item(&mut store, "data:image/png;base64,BBBB", false);
        let bytes = store.items.iter().map(|i| i.image_original.as_ref().unwrap().len()).sum();
        store.trim_images(bytes);
        assert_eq!(store.items.len(), 2);
        store.trim_images(bytes - 1);
        assert_eq!(store.items.len(), 1);
        assert_eq!(store.items[0].image_original.as_deref(), Some("data:image/png;base64,BBBB"));
    }

    #[test]
    fn adding_images_enforces_production_budget_and_preserves_text() {
        let mut store = Store::default();
        store.add("keep text", None, None);
        store.add_image(Some("a".repeat(MAX_IMAGE_BYTES / 2 + 1)), None, 1, 1, None);
        store.add_image(Some("b".repeat(MAX_IMAGE_BYTES / 2)), None, 1, 1, None);
        assert_eq!(store.items.len(), 2);
        assert_eq!(store.items[0].image_original.as_ref().unwrap().len(), MAX_IMAGE_BYTES / 2);
        assert_eq!(store.items[1].text, "keep text");
    }

    #[test]
    fn a_known_text_moves_to_the_top() {
        let mut store = Store::default();
        assert!(store.add("one", None, None));
        assert!(store.add("two", None, None));
        assert!(!store.add("two", None, None));
        assert!(store.add("one", None, None));
        assert_eq!(texts(&store), ["one", "two"]);
        assert!(!store.add("  \n", None, None));
        assert!(!store.add(&"x".repeat(MAX_BYTES + 1), None, None));
    }

    #[test]
    fn pinned_texts_outlive_the_limit_and_a_clear() {
        let mut store = Store::default();
        store.add("keep", None, None);
        let id = store.items[0].id;
        store.pin(id, true);
        for number in 0..LIMIT + 5 {
            store.add(&number.to_string(), None, None);
        }
        assert_eq!(store.items.len(), LIMIT + 1);
        assert!(texts(&store).contains(&"keep"));
        // Copied again, it stays pinned.
        store.add("keep", None, None);
        assert!(store.items[0].pinned);
        store.clear();
        assert_eq!(texts(&store), ["keep"]);
        store.remove(store.items[0].id);
        assert!(store.items.is_empty());
    }

    #[test]
    fn concealed_clipboard_is_never_snapshotted_for_plain_restore() {
        let mut read_called = false;
        let saved = save_clipboard_with(
            || true,
            || {
                read_called = true;
                Saved::Text("super-secret-password".into(), None)
            },
        );
        assert!(!read_called);
        assert!(matches!(saved, Saved::Nothing));

        let normal = save_clipboard_with(|| false, || Saved::Text("hello".into(), None));
        assert!(matches!(normal, Saved::Text(t, None) if t == "hello"));
    }

    #[test]
    fn watch_tracker_ignores_concurrent_and_completed_own_copies() {
        let mut tracker = WatchTracker::new(10, 0);

        // Concurrent own() increments OWN while read_change is running -> must ignore.
        let own_counter = std::cell::Cell::new(0u64);
        let res = tracker.poll(
            || 0,
            || own_counter.get(),
            || {
                own_counter.set(1);
                11
            },
        );
        assert_eq!(res, None);

        // After own() finishes (OWN=2, seq=12), first quiet tick sees own_after != self.own -> skip & sync.
        let res = tracker.poll(|| 0, || 2, || 12);
        assert_eq!(res, None);

        // Next real user copy (seq=13, OWN stays 2) -> recorded!
        let res = tracker.poll(|| 0, || 2, || 13);
        assert_eq!(res, Some(2));

        // Internal copy that did NOT modify clipboard (seq stays 13, OWN=4) -> syncs watermark.
        assert_eq!(tracker.poll(|| 0, || 4, || 13), None);
        // Subsequent real user copy (seq=14, OWN stays 4) -> recorded!
        assert_eq!(tracker.poll(|| 0, || 4, || 14), Some(4));
    }

    #[test]
    fn image_items_store_language_neutral_metadata() {
        let mut store = Store::default();
        assert!(store.add_image(Some("data:image/png;base64,AA".into()), None, 640, 480, None));
        let item = &store.items[0];
        assert!(item.image);
        assert_eq!(item.image_width, Some(640));
        assert_eq!(item.image_height, Some(480));
        assert!(!item.text.contains("Ảnh") && !item.text.contains("Image"));
    }

    #[test]
    fn replace_in_blocks_concealed_clipboard_without_overwriting() {
        let mut wrote = false;
        let mut pasted = false;
        let outcome = replace_in_with(
            42,
            "replacement",
            || true,
            || Saved::Text("secret".into(), None),
            |_| {
                wrote = true;
                Ok(())
            },
            |_| {
                pasted = true;
                true
            },
            || {},
            |_| {},
        );
        assert_eq!(outcome, ReplaceOutcome::BlockedSecret);
        assert!(!wrote);
        assert!(!pasted);
    }

    #[test]
    fn replace_in_reports_clipboard_write_error() {
        let mut pasted = false;
        let mut restored = false;
        let outcome = replace_in_with(
            42,
            "replacement",
            || false,
            || Saved::Text("prev".into(), None),
            |_| Err("clipboard locked".into()),
            |_| {
                pasted = true;
                true
            },
            || {},
            |_| restored = true,
        );
        assert_eq!(outcome, ReplaceOutcome::WriteError("clipboard locked".into()));
        assert!(!pasted);
        assert!(!restored);
    }

    #[test]
    fn replace_in_reports_copied_when_focus_is_lost_after_write() {
        let mut waited = false;
        let mut restored = false;
        let outcome = replace_in_with(
            42,
            "replacement",
            || false,
            || Saved::Text("prev".into(), None),
            |t| {
                assert_eq!(t, "replacement");
                Ok(())
            },
            |_| false,
            || waited = true,
            |_| restored = true,
        );
        assert_eq!(outcome, ReplaceOutcome::Copied);
        assert!(!waited);
        assert!(!restored);

        // target == 0 also leaves text on clipboard without trying to paste.
        let outcome_zero = replace_in_with(
            0,
            "replacement",
            || false,
            || Saved::Nothing,
            |_| Ok(()),
            |_| panic!("paste should not be attempted when target is 0"),
            || {},
            |_| {},
        );
        assert_eq!(outcome_zero, ReplaceOutcome::Copied);
    }

    #[test]
    fn replace_in_reports_pasted_and_restores_saved_clipboard_on_success() {
        let mut waited = false;
        let mut restored_text = None;
        let outcome = replace_in_with(
            42,
            "replacement",
            || false,
            || Saved::Text("original".into(), None),
            |t| {
                assert_eq!(t, "replacement");
                Ok(())
            },
            |target| {
                assert_eq!(target, 42);
                true
            },
            || waited = true,
            |saved| {
                if let Saved::Text(t, _) = saved {
                    restored_text = Some(t);
                }
            },
        );
        assert_eq!(outcome, ReplaceOutcome::Pasted);
        assert!(waited);
        assert_eq!(restored_text.as_deref(), Some("original"));
    }
}
