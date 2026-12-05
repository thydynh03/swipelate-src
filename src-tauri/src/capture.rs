//! Screen-region translation: a full-screen transparent window lets the user
//! drag a rectangle, which is then captured, read with OCR and translated.
//! The same window shows whole-window translations, once or continuously.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::platform::{self, Rect};
use crate::settings::Settings;
use crate::{log, popup};

pub const LABEL: &str = "capture";

/// Top-left corner of the monitor the overlay covers (physical pixels on Windows,
/// CoreGraphics global logical points on macOS).
static ORIGIN: Mutex<(i32, i32)> = Mutex::new((0, 0));

/// The monitor the overlay covers.
static SCREEN: Mutex<Rect> = Mutex::new(Rect { left: 0, top: 0, right: 0, bottom: 0 });

/// Backing scale factor of the monitor the overlay currently covers.
static SCREEN_SCALE: Mutex<f64> = Mutex::new(1.0);

#[cfg(target_os = "macos")]
fn from_overlay_px(v: i32, scale: f64) -> i32 {
    (v as f64 / scale.max(1.0)).round() as i32
}

#[cfg(not(target_os = "macos"))]
fn from_overlay_px(v: i32, _scale: f64) -> i32 {
    v
}

#[cfg(target_os = "macos")]
fn scale_translated(mut item: Translated, scale: f64) -> Translated {
    let s = scale.max(1.0);
    item.x = (item.x as f64 * s).round() as i32;
    item.y = (item.y as f64 * s).round() as i32;
    item.width = (item.width as f64 * s).round() as i32;
    item.height = (item.height as f64 * s).round() as i32;
    item.line_height = (item.line_height as f64 * s).round() as i32;
    item
}

#[cfg(not(target_os = "macos"))]
fn scale_translated(item: Translated, _scale: f64) -> Translated {
    item
}

pub fn create_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App("index.html".into()))
        .title("Swipelate Capture")
        .visible(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
}

/// Covers the monitor under the pointer with the selection overlay.
pub fn start(app: &AppHandle) {
    crate::remember_app();
    let Some(window) = app.get_webview_window(LABEL) else { return };
    popup::hide(app);
    end_live(app);
    if let Err(error) = platform::screen_access_check() {
        popup::show_error(app, &crate::ui_format!("OCR lỗi: {error}", "OCR error: {error}"), None);
        return;
    }
    SESSION.fetch_add(1, Ordering::SeqCst);
    let Some((screen, scale)) = monitor_rect(app) else { return };
    cover(&window, screen, scale);
    let _ = app.emit_to(LABEL, "capture-start", ());
    let _ = window.show();
    let _ = window.set_focus();
}

#[tauri::command]
pub fn capture_cancel(app: AppHandle) {
    let _lifecycle = CAPTION_LIFECYCLE.lock();
    end_live(&app);
    SESSION.fetch_add(1, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
    }
}

/// The user finished dragging. Coordinates are physical pixels relative to
/// the overlay window.
#[tauri::command]
pub fn capture_region(app: AppHandle, x: i32, y: i32, width: i32, height: i32) {
    capture_cancel(app.clone());
    let (ox, oy) = *ORIGIN.lock();
    let scale = *SCREEN_SCALE.lock();
    let (lx, ly, lw, lh) = (
        from_overlay_px(x, scale),
        from_overlay_px(y, scale),
        from_overlay_px(width, scale),
        from_overlay_px(height, scale),
    );
    let rect = Rect { left: ox + lx, top: oy + ly, right: ox + lx + lw, bottom: oy + ly + lh };
    if lw < 4 || lh < 4 {
        return;
    }
    std::thread::spawn(move || {
        // Let the overlay disappear from the screen before grabbing pixels.
        std::thread::sleep(std::time::Duration::from_millis(180));
        // Capture only into memory. The popup owns these pixels until replaced/closed.
        let image = platform::pixels(rect).and_then(|(pixels, width, height)| ocr_image(pixels, width, height));
        let models = crate::engine::offline::models_dir(&app);
        let vietnamese = crate::engine::ocr_vi::installed(&models).then_some(models.as_path());
        match platform::ocr_lines(rect, vietnamese).map(join_lines) {
            Ok(text) if !text.trim().is_empty() => {
                log(format!("ocr: {} chars", text.chars().count()));
                popup::translate_ocr(&app, text, rect, image);
            }
            Ok(_) => popup::show_error(&app, crate::i18n::text("Không nhận ra chữ trong vùng đã chọn.", "No text was recognized in the selected region."), Some(rect)),
            Err(error) => {
                log(format!("ocr failed: {}", crate::safe_error(error.as_ref())));
                popup::show_error(&app, &crate::ui_format!("OCR lỗi: {error}", "OCR error: {error}"), Some(rect));
            }
        }
    });
}

fn ocr_image(mut pixels: Vec<u8>, width: i32, height: i32) -> Option<arboard::ImageData<'static>> {
    let width = usize::try_from(width).ok()?;
    let height = usize::try_from(height).ok()?;
    if width == 0 || height == 0 || width.checked_mul(height)?.checked_mul(4)? != pixels.len() {
        return None;
    }
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
    Some(arboard::ImageData { width, height, bytes: std::borrow::Cow::Owned(pixels) })
}

#[cfg(test)]
mod image_tests {
    use super::*;
    #[test]
    fn captured_bgra_becomes_owned_rgba_without_clipboard_access() {
        let image = ocr_image(vec![10, 20, 30, 0], 1, 1).unwrap();
        assert_eq!(image.bytes.as_ref(), &[30, 20, 10, 255]);
        assert!(ocr_image(vec![0; 3], 1, 1).is_none());
        assert!(ocr_image(vec![], -1, 1).is_none());
        assert!(ocr_image(vec![], 0, 1).is_none());
    }
}

/// OCR lines of one paragraph are wrapped sentences: join them for translation.
pub fn join_lines(lines: Vec<(Rect, String)>) -> String {
    lines.into_iter().map(|(_, text)| text).collect::<Vec<_>>().join(" ")
}

// ------------------------------------------------------------ whole window

/// Bumped whenever the overlay closes, so a running window translation stops.
static SESSION: AtomicU64 = AtomicU64::new(0);
const PARALLEL: usize = 4;

/// A paragraph found on screen, in pixels relative to the captured area.
#[derive(Clone, Debug, PartialEq)]
pub struct Block {
    pub rect: Rect,
    pub text: String,
    pub line_height: i32,
}

#[derive(Serialize, Clone, PartialEq)]
struct Translated {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    line_height: i32,
    text: String,
    /// Drawn as a film subtitle (speech) instead of a patch over the text it replaces.
    subtitle: bool,
    /// Centred, larger, over a blurred copy of what it covers (a region read live).
    centred: bool,
    /// That copy, as a small picture (data URL) the overlay stretches and blurs.
    backdrop: Option<String>,
}

/// Merges consecutive lines that sit right under each other into paragraphs,
/// so sentences are translated whole.
pub fn paragraphs(lines: Vec<(Rect, String)>) -> Vec<Block> {
    let mut blocks: Vec<Block> = Vec::new();
    // Twice the centre of the last line added, to compare without halving.
    let mut last_centre = 0;
    for (rect, text) in lines {
        let height = rect.bottom - rect.top;
        if let Some(last) = blocks.last_mut() {
            let gap = rect.top - last.rect.bottom;
            let similar = (height - last.line_height).abs() * 3 <= last.line_height;
            // Lines of one paragraph start at the same place, or share a centre (subtitles, headings).
            let centre = |r: &Rect| r.left + r.right;
            let aligned = (rect.left - last.rect.left).abs() * 2 < height * 3 || (centre(&rect) - last_centre).abs() < height * 3;
            if similar && gap * 10 < height * 7 && gap * 2 > -height && aligned {
                last_centre = centre(&rect);
                last.rect = last.rect.union(&rect);
                last.text.push(' ');
                last.text.push_str(&text);
                continue;
            }
        }
        last_centre = rect.left + rect.right;
        blocks.push(Block { rect, text, line_height: height });
    }
    blocks
}

/// The monitor under the pointer, with its backing scale factor.
fn monitor_rect(app: &AppHandle) -> Option<(Rect, f64)> {
    let (x, y) = platform::cursor_pos();
    platform::monitor_full_at(app, x, y)
}

/// The active window, clipped to `screen`; the whole screen otherwise.
fn target_in(screen: Rect) -> Rect {
    platform::foreground_rect()
        .map(|w| Rect {
            left: w.left.max(screen.left),
            top: w.top.max(screen.top),
            right: w.right.min(screen.right),
            bottom: w.bottom.min(screen.bottom),
        })
        .filter(|w| w.right - w.left > 80 && w.bottom - w.top > 40)
        .unwrap_or(screen)
}

fn cover(window: &WebviewWindow, screen: Rect, scale: f64) {
    *ORIGIN.lock() = (screen.left, screen.top);
    *SCREEN.lock() = screen;
    *SCREEN_SCALE.lock() = scale;
    platform::set_window_bounds(window, screen);
}

/// The paragraphs of `target` worth translating: those with words that are
/// not already in the reader's language.
fn read_blocks(target: Rect, settings: &Settings, models: &Path) -> anyhow::Result<Vec<Block>> {
    // The Vietnamese recogniser is slow and only matters when the source can be Vietnamese.
    let vietnamese = (settings.primary_lang != "vi" && crate::engine::ocr_vi::installed(models)).then_some(models);
    let lines = platform::ocr_lines(target, vietnamese)?;
    Ok(paragraphs(lines)
        .into_iter()
        .filter(|block| block.text.chars().filter(|c| c.is_alphabetic()).count() >= 2)
        .filter(|block| crate::engine::lang::guess(&block.text).as_deref() != Some(settings.primary_lang.as_str()))
        .collect())
}

/// Translates `texts`, handing each result to `done` with its index.
/// Stops quietly when the overlay session ends.
async fn translate_each(settings: &Settings, models: &Path, texts: Vec<String>, session: u64, mut done: impl FnMut(usize, String)) {
    // One request for everything keeps an online service from rate-limiting
    // us; it only counts if every text comes back.
    if settings.engine == "google" && texts.len() > 1 {
        let joined = texts.join("\n");
        if let Ok(all) = crate::engine::google::translate(&joined, "auto", &settings.primary_lang).await {
            let parts: Vec<&str> = all.text.split('\n').collect();
            if parts.len() == texts.len() {
                if SESSION.load(Ordering::SeqCst) == session {
                    for (index, part) in parts.into_iter().enumerate() {
                        done(index, part.to_string());
                    }
                }
                return;
            }
        }
    }
    let mut pending = futures_util::stream::iter(texts.into_iter().enumerate().map(|(index, text)| async move {
        (index, crate::engine::translate_text(settings, models, &text).await)
    }))
    .buffer_unordered(PARALLEL);
    while let Some((index, translated)) = pending.next().await {
        if SESSION.load(Ordering::SeqCst) != session {
            return;
        }
        if let Ok(translated) = translated {
            done(index, translated.text);
        }
    }
}

/// What the overlay draws for `block`, or nothing when the translation adds nothing.
fn translated(block: &Block, text: &str, dx: i32, dy: i32) -> Option<Translated> {
    let text = text.trim();
    if text.is_empty() || text.eq_ignore_ascii_case(block.text.trim()) {
        return None;
    }
    Some(Translated {
        x: block.rect.left + dx,
        y: block.rect.top + dy,
        width: block.rect.right - block.rect.left,
        height: block.rect.bottom - block.rect.top,
        line_height: block.line_height,
        text: text.to_string(),
        subtitle: false,
        centred: false,
        backdrop: None,
    })
}

/// Translates every text block of the active window and draws each
/// translation over its source text. A click or Esc closes the overlay.
pub fn start_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    popup::hide(app);
    end_live(app);
    if let Err(error) = platform::screen_access_check() {
        popup::show_error(app, &crate::ui_format!("OCR lỗi: {error}", "OCR error: {error}"), None);
        return;
    }
    let Some((screen, scale)) = monitor_rect(app) else { return };
    let target = target_in(screen);

    let session = SESSION.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        let settings = crate::effective(&app);
        let models = crate::engine::offline::models_dir(&app);
        let blocks = match read_blocks(target, &settings, &models) {
            Ok(blocks) => blocks,
            Err(error) => {
                log(format!("window ocr failed: {}", crate::safe_error(error.as_ref())));
                popup::show_error(&app, &crate::ui_format!("OCR lỗi: {error}", "OCR error: {error}"), None);
                return;
            }
        };
        log(format!("window: {} blocks in {target:?}, engine {} into {}", blocks.len(), settings.engine, settings.primary_lang));

        // Reading took a while: another use of the overlay may have started since.
        if SESSION.load(Ordering::SeqCst) != session {
            return;
        }
        cover(&window, screen, scale);
        let _ = app.emit_to(LABEL, "window-start", blocks.len());
        let _ = window.show();
        let _ = window.set_focus();

        let (dx, dy) = (target.left - screen.left, target.top - screen.top);
        let texts = blocks.iter().map(|block| block.text.clone()).collect();
        tauri::async_runtime::block_on(translate_each(&settings, &models, texts, session, |index, text| {
            if let Some(payload) = translated(&blocks[index], &text, dx, dy) {
                let _ = app.emit_to(LABEL, "window-block", scale_translated(payload, scale));
            }
        }));
        if SESSION.load(Ordering::SeqCst) == session {
            let _ = app.emit_to(LABEL, "window-done", ());
        }
    });
}

// -------------------------------------------------------------------- live

/// Whether the overlay is translating the screen continuously.
static LIVE: AtomicBool = AtomicBool::new(false);
/// Whether the overlay is asking what live mode should follow.
static CHOOSING: AtomicBool = AtomicBool::new(false);
/// The session of the newest listener, and whether the app opened the captions for it.
static CAPTION_LIFECYCLE: Mutex<()> = Mutex::new(());
static LISTENER: AtomicU64 = AtomicU64::new(0);
static CAPTIONS_OPENED: AtomicBool = AtomicBool::new(false);

/// Leaves Windows' captions as they were found: back in place, and closed
/// when the app had opened them. Also called when the app quits.
pub fn leave_captions() {
    let _lifecycle = CAPTION_LIFECYCLE.lock();
    leave_captions_owned(LISTENER.load(Ordering::SeqCst));
}

fn leave_captions_owned(session: u64) {
    platform::hide_live_captions(false);
    if CAPTIONS_OPENED.swap(false, Ordering::SeqCst) {
        platform::close_live_captions_owned(session);
    }
}
/// How often the screen is compared with the last reading.
const LIVE_TICK: Duration = Duration::from_millis(120);
/// A picture that keeps changing (video, scrolling) is read anyway after this long.
const LIVE_RESTLESS: Duration = Duration::from_millis(400);
/// Translations kept while live mode runs and between sessions, so text that returns is not sent again.
const LIVE_CACHE: usize = 5000;
/// Translation requests that may be out at the same time.
const LIVE_REQUESTS: usize = 2;

/// Gives the overlay back its normal behaviour after live mode.
fn hide_live_overlay(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        platform::hide_overlay(&window);
        let _ = window.set_ignore_cursor_events(false);
        platform::exclude_from_capture(&window, false);
    }
    log("live: off");
}

/// Gives the overlay back its normal behaviour after live mode.
fn end_live(app: &AppHandle) {
    CHOOSING.store(false, Ordering::SeqCst);
    if LIVE.swap(false, Ordering::SeqCst) {
        SESSION.fetch_add(1, Ordering::SeqCst);
        hide_live_overlay(app);
    }
}

/// The live shortcut: switches live translation off when it runs, otherwise
/// asks whether to follow the whole screen or a region the user drags.
/// Ends live translation, or the chooser before it, when either is on.
pub fn stop(app: &AppHandle) {
    capture_cancel(app.clone());
}

pub fn toggle_live(app: &AppHandle) {
    if LIVE.load(Ordering::SeqCst) {
        end_live(app);
        return;
    }
    if CHOOSING.load(Ordering::SeqCst) {
        capture_cancel(app.clone());
        return;
    }
    // The owner may have made live translation need Pro (admin page).
    if !crate::features::live_allowed(app, toggle_live) {
        return;
    }
    crate::remember_app();
    let Some(window) = app.get_webview_window(LABEL) else { return };
    popup::hide(app);
    if let Err(error) = platform::screen_access_check() {
        popup::show_error(app, &crate::ui_format!("OCR lỗi: {error}", "OCR error: {error}"), None);
        return;
    }
    SESSION.fetch_add(1, Ordering::SeqCst);
    let Some((screen, scale)) = monitor_rect(app) else { return };
    cover(&window, screen, scale);
    CHOOSING.store(true, Ordering::SeqCst);
    // The connection is opened while the user chooses.
    crate::engine::warm(&app.state::<crate::AppState>().settings.read());
    let _ = app.emit_to(LABEL, "live-choose", ());
    let _ = window.show();
    let _ = window.set_focus();
}

#[derive(Serialize, Clone)]
struct LiveStart {
    hotkey: String,
    /// The followed region as x, y, width, height relative to the overlay; none for the whole screen.
    region: Option<[i32; 4]>,
}

/// The user chose what to follow: the whole screen, or `region` (x, y, width,
/// height in physical pixels relative to the overlay).
#[tauri::command]
pub fn live_begin(app: AppHandle, region: Option<[i32; 4]>) {
    if !CHOOSING.swap(false, Ordering::SeqCst) {
        return;
    }
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let screen = *SCREEN.lock();
    let scale = *SCREEN_SCALE.lock();
    let target = match region {
        Some([x, y, width, height]) if width >= 24 && height >= 12 => {
            let (lx, ly, lw, lh) = (
                from_overlay_px(x, scale),
                from_overlay_px(y, scale),
                from_overlay_px(width, scale),
                from_overlay_px(height, scale),
            );
            Rect { left: screen.left + lx, top: screen.top + ly, right: screen.left + lx + lw, bottom: screen.top + ly + lh }
        }
        Some(_) => {
            let _ = window.hide();
            return;
        }
        None => screen,
    };
    let session = SESSION.fetch_add(1, Ordering::SeqCst) + 1;
    LIVE.store(true, Ordering::SeqCst);

    // From here on the overlay only shows: the mouse and the keyboard go to
    // the windows underneath, and our own text stays out of the pictures we read.
    platform::hide_overlay(&window);
    let _ = window.set_ignore_cursor_events(true);
    platform::exclude_from_capture(&window, true);
    let hotkey = app.state::<crate::AppState>().settings.read().live_hotkey.clone();
    let _ = app.emit_to(LABEL, "live-start", LiveStart { hotkey, region: region.filter(|_| target != screen) });
    platform::show_passive(&window);
    log(format!("live: on, following {target:?}"));

    std::thread::spawn(move || follow(app, session, screen, target));
}

/// Cuts recognised speech into finished sentences and the one still being spoken.
pub fn caption_units(text: &str) -> (Vec<String>, Option<String>) {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut finished = Vec::new();
    let mut current = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        current.push(c);
        // Chinese and Japanese end sentences with marks of their own, with or without a space after.
        if (matches!(c, '.' | '?' | '!') && chars.peek().is_none_or(|next| *next == ' ')) || matches!(c, '。' | '？' | '！') {
            finished.push(current.trim().to_string());
            current.clear();
        }
    }
    let open = current.trim();
    (finished, (!open.is_empty()).then(|| open.to_string()))
}

/// The words at the end of a sentence still being spoken that are kept back:
/// they are the ones whose meaning the next word changes ("the green" → "the green door").
const LISTEN_HOLD: usize = 2;
/// Words a part of a sentence cannot end on: what they belong to has not been said yet.
const HANGING: [&str; 40] = [
    "a", "an", "the", "this", "that", "these", "those", "my", "your", "his", "her", "its", "our", "their", "of", "to", "in", "on", "at",
    "for", "with", "from", "by", "and", "or", "but", "is", "are", "was", "were", "be", "will", "would", "can", "could", "not", "very", "i",
    "we", "you",
];
/// Words no sentence ends on, so a pause after them is the speaker thinking.
const UNFINISHED: [&str; 24] = [
    "a", "an", "the", "my", "your", "its", "our", "their", "of", "to", "for", "with", "from", "by", "and", "or", "but", "very", "is", "are",
    "was", "were", "i", "we",
];

/// A piece of speech shown at once, in words: about a line and a half, as a film subtitle holds.
const PIECE_MOST: usize = 12;
/// A piece this long is shown as soon as it ends where the speaker would breathe.
const PIECE_ENOUGH: usize = 5;
/// Fewer words make no piece of their own while the sentence goes on.
const PIECE_LEAST: usize = 3;
/// A piece stays on screen at least this long, to be read.
const PIECE_READ: Duration = Duration::from_millis(1000);
/// The rest of a sentence joins the piece on screen sooner: what was read stays in place.
const PIECE_GROW: Duration = Duration::from_millis(500);
/// How many of the last words shown are looked for in the captions.
const PIECE_TAIL: usize = 8;
/// Words a new part of a sentence begins with: a piece may end before them.
const JOINS: [&str; 20] = [
    "and", "but", "so", "because", "which", "who", "that", "when", "where", "while", "if", "then", "or", "as", "although", "though",
    "since", "until", "after", "before",
];

/// Chinese and Japanese leave no space between words: what the captions keep
/// apart are whole phrases.
fn unspaced(c: char) -> bool {
    matches!(c as u32, 0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF)
}

/// How many words `word` counts for: a Chinese or Japanese phrase for about one per two characters.
fn weight(word: &str) -> usize {
    match word.chars().filter(|c| unspaced(*c)).count() {
        0 => 1,
        wide => wide.div_ceil(2),
    }
}

/// A word without its punctuation or capital, as the captions change both after the fact.
fn plain(word: &str) -> String {
    word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()
}

/// Whether a piece ends its sentence, so what comes next does not belong with it.
fn ends_sentence(text: &str) -> bool {
    text.ends_with(['.', '?', '!', '。', '？', '！'])
}

/// How many of the words still to be shown make the next piece, given how long
/// they have stayed unchanged; `None` while the speaker is still in the middle of it.
///
/// A piece is a finished sentence when it is short enough, otherwise the part of
/// it up to where the speaker would breathe (a comma, or before "and", "because"…).
/// The last words heard are kept back: the next word changes their meaning
/// ("the green" → "the green door") and the captions often still correct them.
///
/// The captions' punctuation does not tell whether the sentence is over: they
/// often put the full stop only once the next sentence has begun, put one of
/// their own after a word the speaker has not finished ("That is not an."), and
/// one in the middle of a sentence they take back a moment later ("So what? I").
/// Settling does, unless the sentence stops on a word like "the".
pub fn piece(pending: &[&str], quiet: Duration) -> Option<usize> {
    let size = |words: &[&str]| words.iter().map(|word| weight(word)).sum::<usize>();
    let phrases = pending.iter().any(|word| word.chars().any(unspaced));
    let hold = if phrases { 1 } else { LISTEN_HOLD };
    let ends = |word: &&str| ends_sentence(word) && !UNFINISHED.contains(&plain(word).as_str());
    // A sentence the captions ended before the next one began is over, once more of the next one is heard.
    let end = pending.iter().position(ends).filter(|end| end + 2 < pending.len() || (end + 1 < pending.len() && quiet >= LISTEN_SETTLE));
    let (words, settled) = match end {
        Some(end) => (&pending[..=end], true),
        None => {
            let complete = pending.last().is_some_and(|word| !UNFINISHED.contains(&plain(word).as_str()));
            (pending, (complete && quiet >= LISTEN_SETTLE) || quiet >= LISTEN_PAUSE)
        }
    };
    if words.is_empty() {
        return None;
    }
    if settled && size(words) <= PIECE_MOST {
        return Some(words.len());
    }
    let room = if settled { words.len() } else { words.len().saturating_sub(hold) };
    // The longest piece that may be cut, and the longest that ends where the speaker breathes.
    let (mut longest, mut breath) = (None, None);
    for cut in 1..=room {
        let taken = size(&words[..cut]);
        if taken > PIECE_MOST {
            break;
        }
        if taken < PIECE_LEAST || (!phrases && HANGING.contains(&plain(words[cut - 1]).as_str())) {
            continue;
        }
        longest = Some(cut);
        let pause = words[cut - 1].ends_with([',', ';', ':', '、', '，']);
        if phrases || pause || words.get(cut).is_some_and(|next| JOINS.contains(&plain(next).as_str())) {
            breath = Some(cut);
        }
    }
    // A full piece is waiting: it cannot grow any more.
    let full = size(&words[..room]) >= PIECE_MOST;
    match breath {
        Some(cut) if full || settled || size(&words[..cut]) >= PIECE_ENOUGH => Some(cut),
        _ if full || settled => longest.or(Some(room.min(PIECE_MOST)).filter(|cut| *cut > 0)),
        _ => None,
    }
}

/// Where in `words` the words of `tail` end, allowing the captions to have
/// corrected a few of them since ("memory as something" → "memory is something"):
/// the end of the stretch of `words` closest to `tail`, the latest of equals.
fn align(tail: &[String], words: &[String]) -> Option<usize> {
    if tail.is_empty() {
        return None;
    }
    // distance[j]: the fewest changes that make the words so far of `tail` a stretch of `words` ending at j.
    let mut distance = vec![0; words.len() + 1];
    for (i, said) in tail.iter().enumerate() {
        let mut next = vec![i + 1; words.len() + 1];
        for j in 1..=words.len() {
            next[j] = (distance[j - 1] + usize::from(*said != words[j - 1])).min(distance[j] + 1).min(next[j - 1] + 1);
        }
        distance = next;
    }
    let best = *distance.iter().min()?;
    (best * 3 <= tail.len()).then(|| distance.iter().rposition(|d| *d == best)).flatten()
}

/// How long a failed live translation is suppressed before retrying (e.g. after 429).
const LIVE_FAILURE_TTL: Duration = Duration::from_secs(12);

enum LiveCacheEntry {
    Ok(String),
    Failed(Instant),
}

impl LiveCacheEntry {
    fn is_fresh(&self, now: Instant) -> bool {
        match self {
            Self::Ok(_) => true,
            Self::Failed(at) => now.saturating_duration_since(*at) < LIVE_FAILURE_TTL,
        }
    }

    fn text(&self) -> Option<&str> {
        match self {
            Self::Ok(text) if !text.is_empty() => Some(text.as_str()),
            _ => None,
        }
    }
}

/// What has been made of the captions so far: the speech is shown a piece at a
/// time, each replacing the one before once it is said, as film subtitles change.
/// The rest of a sentence joins the piece on screen while it fits, translated
/// together so the translation keeps the sentence's sense.
struct Listening {
    cache: HashMap<String, LiveCacheEntry>,
    /// The last words shown, as `plain` makes them: where the new speech begins in the captions.
    tail: Vec<String>,
    /// The words still to be shown as last heard, and since when they have not changed.
    waiting: String,
    since: Instant,
    /// What is on screen, its translation, and since when.
    source: String,
    text: String,
    shown: Instant,
}

impl Listening {
    fn new(now: Instant) -> Self {
        Self {
            cache: HashMap::new(),
            tail: Vec::new(),
            waiting: String::new(),
            since: now,
            source: String::new(),
            text: String::new(),
            shown: now,
        }
    }

    /// Takes in what the captions show at `now`, translating with `translate`
    /// what needs it, and returns the translation to put on screen.
    fn hear(&mut self, caption: &str, now: Instant, mut translate: impl FnMut(&str) -> String) -> String {
        let words: Vec<&str> = caption.split_whitespace().collect();
        let plain_words: Vec<String> = words.iter().map(|word| plain(word)).collect();
        // Nothing shown yet, or the captions changed what was: the latest sentences.
        let latest = || {
            let (finished, open) = caption_units(caption);
            let said = finished.last().into_iter().chain(open.as_ref()).map(|sentence| sentence.split_whitespace().count()).sum::<usize>();
            words.len() - said
        };
        let found = align(&self.tail, &plain_words);
        let mut start = found.unwrap_or_else(latest);
        if words.len() - start > 3 * PIECE_MOST {
            // Far behind: what is being said now matters more.
            start = start.max(latest());
        }
        let mut pending = &words[start..];
        if found.is_none() {
            // The captions changed what was shown: not its words again.
            while pending.first().is_some_and(|word| self.tail.contains(&plain(word))) {
                pending = &pending[1..];
                start += 1;
            }
        }
        let heard = pending.iter().map(|word| plain(word)).collect::<Vec<_>>().join(" ");
        if heard != self.waiting {
            self.waiting = heard;
            self.since = now;
        }
        let Some(count) = piece(pending, now - self.since) else { return self.text.clone() };
        let said = pending[..count].join(" ");
        // The rest of the sentence on screen joins it while both fit, read where they were.
        // A few words more may go over: a sentence's last words are not left alone.
        let shown = self.source.split_whitespace().count();
        let grows = found.is_some()
            && shown > 0
            // Unless the captions took back the end they had put after a few words ("So what? I want").
            && (!ends_sentence(&self.source) || shown <= 3)
            && !words[..start].last().is_some_and(|word| ends_sentence(word))
            && shown + count <= PIECE_MOST + if count <= 3 && !JOINS.contains(&plain(pending[0]).as_str()) { 3 } else { 0 };
        let wait = if grows { PIECE_GROW } else { PIECE_READ };
        if !self.text.is_empty() && now - self.shown < wait {
            return self.text.clone();
        }
        // As the captions read now: they may have corrected what was shown.
        let said = if grows { words[start.saturating_sub(shown)..start + count].join(" ") } else { said };
        // The full stop the captions add or take back changes nothing.
        let key = said.strip_suffix('.').unwrap_or(&said).to_string();
        let translated = match self.cache.get(&key) {
            Some(LiveCacheEntry::Ok(text)) => text.clone(),
            Some(entry) if entry.is_fresh(now) => return self.text.clone(),
            _ => {
                if self.cache.len() > LIVE_CACHE {
                    self.cache.clear();
                }
                let result = translate(&said);
                if result.trim().is_empty() {
                    self.cache.insert(key, LiveCacheEntry::Failed(Instant::now()));
                    return self.text.clone();
                }
                self.cache.insert(key, LiveCacheEntry::Ok(result.clone()));
                result
            }
        };
        self.text = translated;
        self.source = said;
        self.shown = now;
        let done = start + count;
        self.tail = plain_words[done.saturating_sub(PIECE_TAIL)..done].to_vec();
        // What is left was heard as it is since `since`.
        self.waiting = pending[count..].iter().map(|word| plain(word)).collect::<Vec<_>>().join(" ");
        self.text.clone()
    }
}

/// The user chose to follow the sound: Windows' live captions turn speech
/// into text, and the translation of the latest sentences is shown next to them.
#[tauri::command]
pub fn live_listen(app: AppHandle, language: Option<String>) {
    let _lifecycle = CAPTION_LIFECYCLE.lock();
    if crate::PAUSED.load(Ordering::SeqCst) || !CHOOSING.swap(false, Ordering::SeqCst) {
        return;
    }
    let Some(window) = app.get_webview_window(LABEL) else { return };
    // A missing speech pack: Live Captions shows its own download offer, which must stay visible.
    let download = language.as_deref().filter(|l| !l.is_empty()).is_some_and(platform::set_caption_language);
    DOWNLOADING.store(download, Ordering::SeqCst);
    if download {
        log(format!("live: speech pack for {language:?} missing, Live Captions offers the download"));
    }
    let session = SESSION.fetch_add(1, Ordering::SeqCst) + 1;
    let opened = match platform::start_live_captions_owned(session) {
        Ok(opened) => opened,
        Err(error) => {
            let _ = window.hide();
            popup::show_error(&app, &error.to_string(), None);
            return;
        }
    };
    if crate::PAUSED.load(Ordering::SeqCst) || SESSION.load(Ordering::SeqCst) != session {
        if opened { platform::close_live_captions_owned(session); }
        return;
    }
    let screen = *SCREEN.lock();
    LIVE.store(true, Ordering::SeqCst);
    platform::hide_overlay(&window);
    let _ = window.set_ignore_cursor_events(true);
    platform::exclude_from_capture(&window, true);
    let hotkey = app.state::<crate::AppState>().settings.read().live_hotkey.clone();
    let _ = app.emit_to(LABEL, "live-start", LiveStart { hotkey, region: None });
    platform::show_passive(&window);
    log("live: on, following the sound");
    LISTENER.store(session, Ordering::SeqCst);
    if opened {
        CAPTIONS_OPENED.store(true, Ordering::SeqCst);
    }
    std::thread::spawn(move || listen(app, session, screen));
}

/// Set while Live Captions downloads a speech pack: its window is not moved away then.
static DOWNLOADING: AtomicBool = AtomicBool::new(false);

/// The language Live Captions listens for and the ones installed, for the chooser.
#[tauri::command]
pub fn caption_languages() -> (String, Vec<String>) {
    platform::caption_languages()
}

/// How often the captions are read.
const LISTEN_TICK: Duration = Duration::from_millis(100);
/// A sentence without its ending is translated to its last word only after
/// this much silence, when nothing more is coming.
const LISTEN_PAUSE: Duration = Duration::from_millis(2500);
/// The last sentence the captions show must stay unchanged this long before it counts as said.
const LISTEN_SETTLE: Duration = Duration::from_millis(600);
/// Captions that have not changed for this long are taken off the screen.
const LISTEN_SILENCE: Duration = Duration::from_secs(6);

/// Runs an async translation without blocking teardown when `alive()` turns false.
fn run_cancellable<T: Send + 'static>(
    alive: impl Fn() -> bool,
    future: impl std::future::Future<Output = T> + Send + 'static,
) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let handle = tauri::async_runtime::spawn(async move {
        let value = future.await;
        let _ = tx.send(value);
    });
    while alive() {
        match rx.recv_timeout(Duration::from_millis(30)) {
            Ok(value) => return Some(value),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return None,
        }
    }
    handle.abort();
    None
}

fn listen(app: AppHandle, session: u64, screen: Rect) {
    // Pin the foreground app profile for this listening session, while still
    // picking up live changes to general settings.
    let pinned_app = crate::remember_app();
    let settings_now = || app.state::<crate::AppState>().settings.read().for_app(pinned_app.as_deref());
    let models = crate::engine::offline::models_dir(&app);
    let alive = || SESSION.load(Ordering::SeqCst) == session;
    let mut listening = Listening::new(Instant::now());
    let mut last_trans_cfg: Option<(String, String, String, bool, String, String)> = None;
    let mut heard = String::new();
    let mut changed = Instant::now();
    let mut shown: Option<Vec<Translated>> = None;

    while alive() {
        std::thread::sleep(LISTEN_TICK);
        if !alive() { break; }
        let settings = settings_now();
        let trans_cfg = (
            settings.engine.clone(),
            settings.primary_lang.clone(),
            settings.secondary_lang.clone(),
            settings.fallback_offline,
            settings.openai_base.clone(),
            settings.openai_model.clone(),
        );
        if last_trans_cfg.as_ref() != Some(&trans_cfg) {
            if last_trans_cfg.is_some() {
                listening.cache.clear();
            }
            last_trans_cfg = Some(trans_cfg);
        }
        // Only the translation is wanted: the captions listen from outside the screen.
        let hide = settings.listen_hide_captions && !DOWNLOADING.load(Ordering::SeqCst);
        if let Some(error) = platform::live_captions_error(session) {
            let _lifecycle = CAPTION_LIFECYCLE.lock();
            if alive() {
                end_live(&app);
                leave_captions_owned(session);
                popup::show_error(&app, &error, None);
            }
            break;
        }
        let Some(caption) = platform::live_captions() else {
            if hide {
                // Still starting, with nothing heard yet: out of sight already.
                platform::hide_live_captions(true);
            }
            // The captions were closed: nothing of ours may stay behind.
            if shown.as_ref().is_some_and(|frame| !frame.is_empty()) {
                let _ = app.emit_to(LABEL, "live-frame", Vec::<Translated>::new());
                shown = Some(Vec::new());
            }
            continue;
        };
        if hide && caption.rect.right > -10000 {
            // Before anything slow, and again whenever Windows puts the window back.
            platform::hide_live_captions(true);
        }
        if caption.text != heard {
            heard = caption.text.clone();
            changed = Instant::now();
            if std::env::var_os("QT_LISTEN_TRACE").is_some() {
                log(format!("listen: heard {} chars", heard.chars().count()));
            }
        }
        let text = listening.hear(&caption.text, Instant::now(), |text| {
            let started = Instant::now();
            let req_settings = settings.clone();
            let req_models = models.clone();
            let req_text = text.to_string();
            let translated = run_cancellable(&alive, async move {
                crate::engine::translate_text(&req_settings, &req_models, &req_text).await
            })
            .and_then(|res| res.ok())
            .map(|found| found.text)
            .unwrap_or_default();
            log(format!("listen: {} chars in {} ms", text.chars().count(), started.elapsed().as_millis()));
            translated
        });
        if !alive() {
            break;
        }

        // Room for a piece in large letters, a line and a half.
        let height = 96;
        let (rect, top) = if hide {
            // Like subtitles: across the middle, near the bottom of the screen.
            let width = screen.right - screen.left;
            let inset = width * 15 / 100;
            let rect = Rect { left: screen.left + inset, right: screen.right - inset, ..screen };
            (rect, screen.bottom - (screen.bottom - screen.top) * 18 / 100)
        } else {
            // Under the captions when they sit at the top of the screen, above them otherwise.
            let rect = caption.rect;
            let below = (rect.top + rect.bottom) / 2 < (screen.top + screen.bottom) / 2;
            (rect, if below { rect.bottom + 6 } else { rect.top - height - 6 })
        };
        let frame: Vec<Translated> = if text.is_empty() || changed.elapsed() > LISTEN_SILENCE {
            Vec::new()
        } else {
            vec![Translated { x: rect.left - screen.left, y: top - screen.top, width: rect.right - rect.left, height, line_height: 30, text, subtitle: true, centred: false, backdrop: None }]
        };
        if alive() && shown.as_ref() != Some(&frame) {
            if std::env::var_os("QT_LISTEN_TRACE").is_some() {
                let text = frame.first().map(|block| block.text.as_str()).unwrap_or("");
                log(format!("listen: showing {} chars, {} ms after the captions changed", text.chars().count(), changed.elapsed().as_millis()));
            }
            let scale = *SCREEN_SCALE.lock();
            let scaled: Vec<Translated> = frame.iter().cloned().map(|t| scale_translated(t, scale)).collect();
            let _ = app.emit_to(LABEL, "live-frame", scaled);
            shown = Some(frame);
        }
    }
    // Unless a newer listener has taken the captions over meanwhile.
    let _lifecycle = CAPTION_LIFECYCLE.lock();
    if LISTENER.load(Ordering::SeqCst) == session {
        leave_captions_owned(session);
    }
}

/// Remove caches written by earlier releases; live translations now stay in RAM.
pub fn remove_legacy_memory(app: &AppHandle) {
    let _ = std::fs::remove_file(crate::settings::data_dir(app).join("live-memory.json"));
    // Old releases bypassed data_dir (including its debug override).
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = std::fs::remove_file(dir.join("live-memory.json"));
    }
}

/// How long after a subtitle was last seen the next one may still finish its sentence.
const LIVE_JOIN_GAP: Duration = Duration::from_secs(3);

/// Whether two readings of a text differ only by a letter or two the reader
/// got wrong over a moving picture ("Mhere were you" for "Where were you").
fn alike(a: &str, b: &str) -> bool {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.iter().enumerate() {
        let mut diagonal = row[0];
        row[0] = i + 1;
        for (j, y) in b.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = (above + 1).min(row[j] + 1).min(diagonal + usize::from(x != y));
            diagonal = above;
        }
    }
    let distance = row[b.len()];
    distance > 0 && distance * 100 <= 15 * a.len().max(b.len())
}

/// Whether `text` goes on with the sentence `before` began: a subtitle cut
/// short ("I never said that") and one that starts in lower case ("to anyone.").
fn continues(before: &str, text: &str) -> bool {
    let open = before.trim_end().chars().last().is_some_and(|c| c.is_alphanumeric() || matches!(c, ',' | ';' | ':' | '-' | '—'));
    let lower = text.chars().find(|c| c.is_alphabetic()).is_some_and(char::is_lowercase);
    open && lower && before.len() + text.len() < 300
}

/// Keeps what is read of a region over a moving picture steady: a misread
/// letter does not make a new text to translate (unless read again), and a
/// sentence split over two subtitles is translated whole, with its beginning.
#[derive(Default)]
struct Steady {
    /// The texts of the last reading as read, and as kept.
    kept: HashMap<String, String>,
    /// Texts of the last reading taken for misreadings; read again, they count.
    doubted: HashSet<String>,
    /// The last subtitle seen alone, as kept, and when.
    before: Option<(String, Instant)>,
}

impl Steady {
    fn settle(&mut self, blocks: &mut [Block], now: Instant) {
        let alone = blocks.len() == 1;
        let (mut kept, mut doubted) = (HashMap::new(), HashSet::new());
        for block in blocks.iter_mut() {
            let read = block.text.clone();
            let same = if self.doubted.contains(&read) { None } else { self.kept.get(&read).cloned() };
            let close = || {
                let (_, text) = self.kept.iter().find(|(earlier, _)| !self.doubted.contains(*earlier) && alike(earlier, &read))?;
                Some(text.clone())
            };
            let joined = || {
                let (before, at) = self.before.as_ref().filter(|_| alone)?;
                (now - *at < LIVE_JOIN_GAP && continues(before, &read)).then(|| format!("{before} {read}"))
            };
            block.text = match same {
                Some(text) => text,
                None => match close() {
                    Some(text) => {
                        doubted.insert(read.clone());
                        text
                    }
                    None => joined().unwrap_or_else(|| read.clone()),
                },
            };
            kept.insert(read, block.text.clone());
        }
        if let [block] = blocks {
            self.before = Some((block.text.clone(), now));
        }
        (self.kept, self.doubted) = (kept, doubted);
    }
}

/// The span a translation in a region takes: the text it covers with a margin,
/// and room either side for a translation longer than its source.
fn spread(block: &Block, width: i32, height: i32) -> Rect {
    let rect = block.rect;
    let line = block.line_height.max(8);
    let wide = (rect.right - rect.left) * 3 / 20 + line;
    let tall = line / 3;
    Rect { left: (rect.left - wide).max(0), top: (rect.top - tall).max(0), right: (rect.right + wide).min(width), bottom: (rect.bottom + tall).min(height) }
}

/// A small, soft copy of `rect` of `picture` (top-down BGRA) as a data URL,
/// for the overlay to stretch and blur behind a translation.
fn backdrop(picture: &(Vec<u8>, i32, i32), rect: Rect) -> Option<String> {
    use base64::Engine;
    let (pixels, width, height) = picture;
    let rect = Rect { left: rect.left.max(0), top: rect.top.max(0), right: rect.right.min(*width), bottom: rect.bottom.min(*height) };
    let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
    if w <= 0 || h <= 0 || pixels.len() < (width * height * 4) as usize {
        return None;
    }
    // About eight rows: the blur on screen does the rest.
    let step = (h / 8).max(1);
    let mut small = image::RgbaImage::new(((w + step - 1) / step) as u32, ((h + step - 1) / step) as u32);
    for (x, y, pixel) in small.enumerate_pixels_mut() {
        let (left, top) = (rect.left + x as i32 * step, rect.top + y as i32 * step);
        let (mut sum, mut count) = ([0u32; 3], 0u32);
        for row in top..(top + step).min(rect.bottom) {
            for column in left..(left + step).min(rect.right) {
                let at = ((row * width + column) * 4) as usize;
                sum = [sum[0] + pixels[at + 2] as u32, sum[1] + pixels[at + 1] as u32, sum[2] + pixels[at] as u32];
                count += 1;
            }
        }
        let count = count.max(1);
        *pixel = image::Rgba([(sum[0] / count) as u8, (sum[1] / count) as u8, (sum[2] / count) as u8, 255]);
    }
    let mut png = std::io::Cursor::new(Vec::new());
    small.write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png.into_inner())))
}

/// Reads `target` whenever it changes and draws the translations over it.
/// Translating runs beside the reading, so the screen is never left unwatched
/// while an engine answers.
fn follow(app: AppHandle, session: u64, screen: Rect, target: Rect) {
    let models = crate::engine::offline::models_dir(&app);
    let cache = Arc::new(Mutex::new(HashMap::new()));
    let scale = *SCREEN_SCALE.lock();
    let watched = watch(session, screen, target, &models, &cache, || crate::effective(&app), |frame| {
        let scaled: Vec<Translated> = frame.into_iter().map(|t| scale_translated(t, scale)).collect();
        let _ = app.emit_to(LABEL, "live-frame", scaled);
    });
    if let Err(error) = watched {
        // Atomically claim teardown for `session` so a newer session cannot be stopped.
        if SESSION.compare_exchange(session, session + 1, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return;
        }
        if LIVE.swap(false, Ordering::SeqCst) {
            hide_live_overlay(&app);
        }
        log(format!("live ocr failed: {}", crate::safe_error(error.as_ref())));
        popup::show_error(&app, &crate::ui_format!("OCR lỗi: {error}", "OCR error: {error}"), None);
    }
}

/// A missing image can be temporary while windows are reordered. Retry only
/// that error, for at most three more ticks; permission/OCR errors stay fatal.
/// Cancellation is checked after a read too, so an old frame cannot be published.
fn read_live_frame<T>(
    mut read: impl FnMut() -> anyhow::Result<T>,
    alive: impl Fn() -> bool,
) -> anyhow::Result<Option<T>> {
    for attempt in 0..=3 {
        if !alive() {
            return Ok(None);
        }
        let result = read();
        if !alive() {
            return Ok(None);
        }
        match result {
            Ok(frame) => return Ok(Some(frame)),
            Err(error) if error.is::<platform::CaptureUnavailable>() && attempt < 3 => {
                std::thread::sleep(LIVE_TICK);
            }
            Err(error) => return Err(error),
        }
    }
    unreachable!()
}

/// The loop of `follow`, with the app left out: `settings` gives the settings
/// in force, and `show` puts a frame of translations on screen.
fn watch(
    session: u64,
    screen: Rect,
    target: Rect,
    models: &Path,
    cache: &Arc<Mutex<HashMap<String, LiveCacheEntry>>>,
    mut settings_now: impl FnMut() -> Settings,
    mut show: impl FnMut(Vec<Translated>),
) -> anyhow::Result<()> {
    let mut settings = settings_now();
    // Texts an engine is working on, and how many requests are out.
    let pending: Arc<Mutex<HashSet<String>>> = Arc::default();
    let requests = Arc::new(AtomicUsize::new(0));

    let mut blocks: Vec<Block> = Vec::new();
    // Texts of the last reading, and those of them that may be translated:
    // while the picture keeps moving, only text seen twice in a row, so
    // scrolling does not cause requests.
    let mut previous: HashSet<String> = HashSet::new();
    let mut wanted: HashSet<String> = HashSet::new();
    // The picture of the last reading, the last picture seen, and since when it moves.
    let mut read = None;
    let mut seen = None;
    let mut moving: Option<Instant> = None;
    let mut shown: Option<Vec<Translated>> = None;
    let (dx, dy) = (target.left - screen.left, target.top - screen.top);
    let alive = || SESSION.load(Ordering::SeqCst) == session;
    // A region is small and usually holds subtitles over a moving picture:
    // it is read sooner and its text is translated at first sight.
    let eager = target != screen;
    let restless = if eager { LIVE_TICK } else { LIVE_RESTLESS };
    let mut steady = Steady::default();
    // For each block of a region: where its translation goes, and what lies under it.
    let mut spans: Vec<(Rect, Option<String>)> = Vec::new();

    while alive() {
        let now = platform::fingerprint(target);
        let (mut reading, mut stable) = (true, true);
        match now {
            Some(_) if now == read => {
                // Unchanged since it was read: whatever is on it stays.
                reading = false;
                wanted.extend(previous.iter().cloned());
            }
            Some(_) if now != seen => {
                // Still changing: give it a moment to come to rest.
                seen = now;
                if moving.get_or_insert_with(Instant::now).elapsed() < restless {
                    reading = false;
                } else {
                    stable = false;
                }
            }
            Some(_) => {}
            // No way to tell whether the screen changed: read it at a slower pace.
            None => std::thread::sleep(LIVE_TICK * 4),
        }
        if reading {
            moving = None;
            read = now;
            seen = now;
            settings = settings_now();
            let started = Instant::now();
            let Some(frame) = read_live_frame(|| read_blocks(target, &settings, models), alive)? else {
                break;
            };
            blocks = frame;
            if eager {
                steady.settle(&mut blocks, Instant::now());
                let picture = platform::pixels(target);
                let (width, height) = (target.right - target.left, target.bottom - target.top);
                spans = blocks
                    .iter()
                    .map(|block| {
                        let span = spread(block, width, height);
                        (span, picture.as_ref().and_then(|picture| backdrop(picture, span)))
                    })
                    .collect();
            }
            let texts: HashSet<String> = blocks.iter().map(|block| block.text.clone()).collect();
            wanted = texts.iter().filter(|text| stable || eager || previous.contains(*text)).cloned().collect();
            if std::env::var_os("QT_LIVE_TRACE").is_some() {
                let state = if stable { "still" } else { "moving" };
                log(format!("live: read {} blocks in {} ms ({state}), {} may be translated", blocks.len(), started.elapsed().as_millis(), wanted.len()));
            }
            previous = texts;
        }

        let mut fresh: Vec<String> = Vec::new();
        {
            let now_ts = Instant::now();
            let (cache, pending) = (cache.lock(), pending.lock());
            for block in &blocks {
                let text = &block.text;
                let cached = cache.get(text).is_some_and(|entry| entry.is_fresh(now_ts));
                if wanted.contains(text) && !cached && !pending.contains(text) && !fresh.contains(text) {
                    fresh.push(text.clone());
                }
            }
        }
        // Two requests at a time: text that appears meanwhile need not wait
        // for the first answer, and a service is not flooded.
        if !fresh.is_empty() && requests.load(Ordering::SeqCst) < LIVE_REQUESTS {
            requests.fetch_add(1, Ordering::SeqCst);
            pending.lock().extend(fresh.iter().cloned());
            let (cache, pending, requests) = (cache.clone(), pending.clone(), requests.clone());
            let (settings, models) = (settings.clone(), models.to_path_buf());
            tauri::async_runtime::spawn(async move {
                let started = Instant::now();
                let mut results: Vec<Option<String>> = vec![None; fresh.len()];
                translate_each(&settings, &models, fresh.clone(), session, |index, text| results[index] = Some(text)).await;
                log(format!("live: {} new blocks by {} in {} ms", fresh.len(), settings.engine, started.elapsed().as_millis()));
                {
                    let finished = Instant::now();
                    let mut cache = cache.lock();
                    if cache.len() > LIVE_CACHE {
                        cache.clear();
                    }
                    // Failed texts back off briefly (LIVE_FAILURE_TTL) instead of being suppressed forever.
                    for (text, result) in fresh.iter().zip(results) {
                        match result.filter(|t| !t.trim().is_empty()) {
                            Some(translated) => {
                                cache.insert(text.clone(), LiveCacheEntry::Ok(translated));
                            }
                            None => {
                                cache.insert(text.clone(), LiveCacheEntry::Failed(finished));
                            }
                        }
                    }
                }
                let mut pending = pending.lock();
                for text in &fresh {
                    pending.remove(text);
                }
                requests.fetch_sub(1, Ordering::SeqCst);
            });
        }

        let frame: Vec<Translated> = {
            let cache = cache.lock();
            let place = |index: usize, block: &Block| {
                let text = cache.get(&block.text).and_then(LiveCacheEntry::text)?;
                let mut shown = translated(block, text, dx, dy)?;
                if let Some((span, backdrop)) = spans.get(index).filter(|_| eager) {
                    (shown.x, shown.y, shown.width, shown.height) = (span.left + dx, span.top + dy, span.right - span.left, span.bottom - span.top);
                    shown.centred = true;
                    shown.backdrop = backdrop.clone();
                }
                Some(shown)
            };
            blocks.iter().enumerate().filter_map(|(index, block)| place(index, block)).collect()
        };
        if alive() && shown.as_ref() != Some(&frame) {
            // A new backdrop alone, at every reading of a moving picture, is not worth a line.
            let texts = |frame: &[Translated]| frame.iter().map(|block| block.text.clone()).collect::<Vec<_>>();
            if shown.as_deref().is_none_or(|shown| texts(shown) != texts(&frame)) {
                log(format!("live: showing {} of {} blocks", frame.len(), blocks.len()));
            }
            show(frame.clone());
            shown = Some(frame);
        }
        std::thread::sleep(LIVE_TICK);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_capture_recovers_after_a_missing_image() {
        let mut attempts = 0;
        let frame = read_live_frame(|| {
            attempts += 1;
            if attempts == 1 {
                Err(platform::CaptureUnavailable.into())
            } else {
                Ok("new frame")
            }
        }, || true).unwrap();
        assert_eq!(frame, Some("new frame"));
        assert_eq!(attempts, 2);
    }

    #[test]
    fn live_capture_does_not_retry_permission_or_ocr_errors() {
        let mut attempts = 0;
        let error = read_live_frame::<()>(|| {
            attempts += 1;
            anyhow::bail!("permission denied")
        }, || true).unwrap_err();
        assert_eq!(attempts, 1);
        assert_eq!(error.to_string(), "permission denied");
    }

    #[test]
    fn live_capture_stops_retrying_a_persistent_missing_image() {
        let mut attempts = 0;
        let error = read_live_frame::<()>(|| {
            attempts += 1;
            Err(platform::CaptureUnavailable.into())
        }, || true).unwrap_err();
        assert_eq!(attempts, 4);
        assert!(error.is::<platform::CaptureUnavailable>());
    }

    #[test]
    fn cancelled_live_capture_drops_both_frames_and_errors() {
        use std::cell::Cell;
        for fail in [false, true] {
            let active = Cell::new(true);
            let frame = read_live_frame(|| {
                active.set(false);
                if fail { Err(platform::CaptureUnavailable.into()) } else { Ok("old frame") }
            }, || active.get()).unwrap();
            assert_eq!(frame, None);
        }
        let frame = read_live_frame::<()>(|| panic!("cancelled capture must not run"), || false).unwrap();
        assert_eq!(frame, None);
    }

    fn line(left: i32, top: i32, text: &str) -> (Rect, String) {
        (Rect { left, top, right: left + 300, bottom: top + 20 }, text.to_string())
    }

    #[test]
    fn wrapped_lines_become_one_paragraph() {
        let blocks = paragraphs(vec![line(10, 10, "The meeting has been"), line(10, 34, "moved to Thursday.")]);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].text, "The meeting has been moved to Thursday.");
        assert_eq!(blocks[0].rect, Rect { left: 10, top: 10, right: 310, bottom: 54 });
    }

    fn words(text: &str) -> Vec<&str> {
        text.split_whitespace().collect()
    }

    #[test]
    fn a_piece_waits_for_where_the_speaker_breathes() {
        let soon = Duration::from_millis(100);
        assert_eq!(piece(&words("Please open the green"), soon), None);
        // The captions often add the full stop only when the next sentence begins.
        assert_eq!(piece(&words("That is not an excuse"), LISTEN_SETTLE), Some(5));
        assert_eq!(piece(&words("Thank you."), LISTEN_SETTLE), Some(2));
        // A full stop of their own after a word the speaker has not finished.
        assert_eq!(piece(&words("That is not an."), LISTEN_SETTLE), None);
        assert_eq!(piece(&words("I waited for you at the"), LISTEN_SETTLE), None);
        // Silence: nothing more is coming.
        assert_eq!(piece(&words("I waited for you at the"), LISTEN_PAUSE), Some(6));
        // The next sentence has begun.
        assert_eq!(piece(&words("I waited for you at the station. My phone"), soon), Some(7));
        // Speech that runs on is cut where the speaker would breathe, never after "the".
        assert_eq!(piece(&words("I work with founders and startups, many of them I'm sure are in this room"), soon), Some(6));
        assert_eq!(piece(&words("who are constantly pushing the boundaries of what is possible with the models and products today"), soon), Some(10));
    }

    /// Real captions (Windows 11 Live Captions, en-US) heard while a voice spoke
    /// one line at a time, in ms since the first line began.
    const HEARD: [(u64, &str); 14] = [
        (0, "Where were you last night"),
        (1630, "Where were you last night I waited"),
        (1800, "Where were you last night I waited for?"),
        (1956, "Where were you last night I waited for you"),
        (2112, "Where were you last night I waited for you at the"),
        (4261, "Where were you last night? I waited for you at the station."),
        (4779, "Where were you last night? I waited for you at the station my phone was"),
        (6425, "Where were you last night? I waited for you at the station. My phone was dead."),
        (7220, "Where were you last night? I waited for you at the station. My phone was dead that is"),
        (7533, "Where were you last night? I waited for you at the station. My phone was dead that is not"),
        (7874, "Where were you last night? I waited for you at the station. My phone was dead. That is not an."),
        (9383, "Where were you last night? I waited for you at the station. My phone was dead. That is not an excuse"),
        (10914, "Where were you last night? I waited for you at the station. My phone was dead. That is not an excuse I know"),
        (11071, "Where were you last night? I waited for you at the station. My phone was dead. That is not an excuse. I know. I."),
    ];

    #[test]
    fn japanese_captions_are_cut_at_their_own_full_stops() {
        let (finished, open) = caption_units("夢かな人生だもん。 仕方ないよね 買い物邪魔してごめん。 言えるわけないじゃん 自分の弱いところ。 特に夏には");
        assert_eq!(finished, vec!["夢かな人生だもん。", "仕方ないよね 買い物邪魔してごめん。", "言えるわけないじゃん 自分の弱いところ。"]);
        assert_eq!(open.as_deref(), Some("特に夏には"));
        assert_eq!(caption_units("你好。我很好！").0, vec!["你好。", "我很好！"]);
        // Only the phrase still being heard is kept back.
        let soon = Duration::from_millis(100);
        assert_eq!(piece(&words("特に夏には"), soon), None);
        assert_eq!(piece(&words("特に夏には 私はあんたの憧れの存在だったから"), LISTEN_SETTLE), Some(2));
        assert_eq!(piece(&words("特に夏には 私はあんたの憧れの存在だったから もちろん"), soon), Some(2));
    }

    #[test]
    fn a_new_japanese_line_is_translated_without_waiting_for_the_next_one() {
        // Japanese captions of a film (heard on this machine), in the steps they grew by.
        const LINES: [(u64, &str); 6] = [
            (0, "夢かな人生だもん。 仕方ないよね 買い物邪魔してごめん。"),
            (1500, "夢かな人生だもん。 仕方ないよね 買い物邪魔してごめん。 言えるわけないじゃん"),
            (2100, "夢かな人生だもん。 仕方ないよね 買い物邪魔してごめん。 言えるわけないじゃん 自分の弱いところ。"),
            (3500, "夢かな人生だもん。 仕方ないよね 買い物邪魔してごめん。 言えるわけないじゃん 自分の弱いところ。 特に夏には"),
            (4200, "夢かな人生だもん。 仕方ないよね 買い物邪魔してごめん。 言えるわけないじゃん 自分の弱いところ。 特に夏には 私はあんたの憧れの存在だったから"),
            (5000, "夢かな人生だもん。 仕方ないよね 買い物邪魔してごめん。 言えるわけないじゃん 自分の弱いところ。 特に夏には 私はあんたの憧れの存在だったから もちろん"),
        ];
        let shown = replay(&LINES, 7000);
        let settled = (LISTEN_SETTLE + 2 * LISTEN_TICK).as_millis() as u64;
        let at = shown_at(&shown, "言えるわけないじゃん 自分の弱いところ。");
        assert!(at <= 2100 + settled && at < 3500, "{shown:?}");
        assert!(shown_at(&shown, "特に夏には 私はあんたの憧れの存在だったから") <= 5000 + 2 * LISTEN_TICK.as_millis() as u64, "{shown:?}");
        // One piece at a time, as on a film.
        assert!(shown.iter().all(|(_, text)| text.matches('<').count() == 1), "{shown:?}");
    }

    /// When the translation of `piece` was shown, in ms like `HEARD`.
    fn shown_at(shown: &[(u64, String)], piece: &str) -> u64 {
        let whole = format!("<{piece}>");
        shown.iter().find(|(_, text)| *text == whole).unwrap_or_else(|| panic!("{piece} never shown")).0
    }

    #[test]
    fn a_new_line_is_translated_without_waiting_for_the_next_one() {
        let shown = replay(&HEARD, 13000);
        let heard = |line: &str| HEARD.iter().find(|(_, text)| text.ends_with(line)).unwrap().0;
        // Each line is on screen shortly after the captions have it all,
        // and before the captions hear anything of the line after it.
        for (line, next) in [("Where were you last night", 1630), ("That is not an excuse", 10914)] {
            let at = shown_at(&shown, line);
            assert!(at < next, "{line} shown at {at}, after the next line began at {next}: {shown:?}");
            assert!(at - heard(line) <= LISTEN_SETTLE.as_millis() as u64 + 2 * LISTEN_TICK.as_millis() as u64, "{line} shown at {at}");
        }
        // Not "That is not an.": the captions' full stop after a word not yet finished.
        assert!(shown.iter().all(|(_, text)| !text.contains("<That is not an.>")), "{shown:?}");
        let pieces: Vec<&str> = shown.iter().map(|(_, text)| text.trim_matches(['<', '>'])).collect();
        assert_eq!(
            pieces,
            ["Where were you last night", "I waited for you at the station.", "My phone was dead.", "That is not an excuse", "I know."],
        );
    }

    #[test]
    fn speech_that_runs_on_is_shown_a_piece_at_a_time() {
        // A talk as the captions write it, a word every 300 ms, with few full stops.
        let speech = "Especially me. I work with founders and startups, many of them I'm sure are in this room today and I think \
                      they have the best seat in the house because these are the users who are constantly pushing the boundaries \
                      of what is possible with the models and products today.";
        let spoken = words(speech);
        let heard: Vec<String> = (1..=spoken.len()).map(|n| spoken[..n].join(" ")).collect();
        let events: Vec<(u64, &str)> = heard.iter().enumerate().map(|(i, text)| (i as u64 * 300, text.as_str())).collect();
        let last = events.last().unwrap().0;
        let shown = replay(&events, last + 5000);
        let pieces: Vec<&str> = shown.iter().map(|(_, text)| text.trim_matches(['<', '>'])).collect();
        // All of it, in order, each word once.
        assert_eq!(pieces.join(" "), speech, "{shown:?}");
        for (index, piece) in pieces.iter().enumerate() {
            let words = words(piece);
            assert!(words.len() <= PIECE_MOST, "{piece}");
            if index + 1 < pieces.len() {
                assert!(!HANGING.contains(&plain(words.last().unwrap()).as_str()), "{piece}");
            }
        }
        // Each piece stays to be read.
        for pair in shown.windows(2) {
            assert!(pair[1].0 - pair[0].0 >= PIECE_READ.as_millis() as u64, "{shown:?}");
        }
        assert!(shown.last().unwrap().0 <= last + PIECE_READ.as_millis() as u64 + 2 * LISTEN_TICK.as_millis() as u64, "{shown:?}");
    }

    #[test]
    fn words_the_captions_correct_after_they_were_shown_are_not_shown_again() {
        // Heard while a talk was spoken: "as" became "is", "behaves" became "behave".
        const LINES: [(u64, &str); 3] = [
            (0, "But memory as something that changes how the model behaves"),
            (2000, "But memory is something that changes how the model behave over time"),
            (2300, "But memory is something that changes how the model behave over time when you sleep."),
        ];
        let shown = replay(&LINES, 6000);
        let texts: Vec<&str> = shown.iter().map(|(_, text)| text.as_str()).collect();
        assert_eq!(texts, ["<But memory as something that changes how the model behaves>", "<over time when you sleep.>"]);
        assert_eq!(align(&words("memory as something").iter().map(|word| plain(word)).collect::<Vec<_>>(), &[]), None);
    }

    #[test]
    fn the_rest_of_a_sentence_joins_the_piece_on_screen() {
        const LINES: [(u64, &str); 4] = [
            (0, "So what? I want to talk about"),
            (900, "So what I want to talk about is memory and not memory"),
            (1400, "So what I want to talk about is memory and not memory the way we usually think about it"),
            (1500, "So what I want to talk about is memory and not memory the way we usually think about it."),
        ];
        let shown = replay(&LINES, 5000);
        let texts: Vec<&str> = shown.iter().map(|(_, text)| text.as_str()).collect();
        // Translated whole as the captions now read it, not "So what?" on its own any longer.
        assert!(texts.contains(&"<So what I want to talk about is memory>"), "{texts:?}");
        assert_eq!(texts.last(), Some(&"<and not memory the way we usually think about it.>"), "{texts:?}");
    }

    /// Plays `events` (ms, caption text) back through `Listening`, read every
    /// tick as the app does, and returns when the shown text changed and to what.
    fn replay(events: &[(u64, &str)], until: u64) -> Vec<(u64, String)> {
        let start = Instant::now();
        let mut listening = Listening::new(start);
        let mut shown = Vec::<(u64, String)>::new();
        let mut at = events[0].0;
        while at <= until {
            let caption = events.iter().rev().find(|(time, _)| *time <= at).map_or("", |(_, text)| *text);
            let text = listening.hear(caption, start + Duration::from_millis(at - events[0].0), |text| format!("<{text}>"));
            if shown.last().map_or(!text.is_empty(), |(_, last)| *last != text) {
                shown.push((at, text));
            }
            at += LISTEN_TICK.as_millis() as u64;
        }
        shown
    }

    /// A trace of the real captions written by `scripts/captions-trace.ps1` while speech plays:
    /// QT_CAPTIONS_TRACE=path cargo test replays_a_captions_trace -- --ignored --nocapture
    #[test]
    #[ignore]
    fn replays_a_captions_trace() {
        let trace = std::fs::read_to_string(std::env::var("QT_CAPTIONS_TRACE").unwrap()).unwrap();
        let events: Vec<(u64, &str)> =
            trace.lines().filter_map(|line| line.split_once('\t')).map(|(time, text)| (time.parse().unwrap(), text)).collect();
        for (at, text) in replay(&events, events.last().unwrap().0 + 4000) {
            let tail: String = text.chars().rev().take(110).collect::<Vec<_>>().into_iter().rev().collect();
            println!("{at} {tail}");
        }
    }

    /// How long one reading of the screen takes, which live mode waits for twice
    /// before translating new text over a moving picture:
    /// QT_OCR_RECT=left,top,right,bottom cargo test times_a_reading -- --ignored --nocapture
    #[test]
    #[ignore]
    fn times_a_reading() {
        let edges: Vec<i32> = std::env::var("QT_OCR_RECT").unwrap().split(',').map(|edge| edge.trim().parse().unwrap()).collect();
        let rect = Rect { left: edges[0], top: edges[1], right: edges[2], bottom: edges[3] };
        for _ in 0..4 {
            let started = Instant::now();
            let lines = platform::ocr_lines(rect, None).unwrap();
            println!("{} lines in {} ms", lines.len(), started.elapsed().as_millis());
        }
    }

    /// Live translation of a screen region with the real reader and engine, for
    /// as long as asked; prints what would be drawn and when (Unix ms):
    /// QT_LIVE_RECT=left,top,right,bottom QT_LIVE_SECONDS=30 cargo test follows_a_region -- --ignored --nocapture
    #[test]
    #[ignore]
    fn follows_a_region() {
        let edges: Vec<i32> = std::env::var("QT_LIVE_RECT").unwrap().split(',').map(|edge| edge.trim().parse().unwrap()).collect();
        let target = Rect { left: edges[0], top: edges[1], right: edges[2], bottom: edges[3] };
        let seconds: u64 = std::env::var("QT_LIVE_SECONDS").map_or(30, |value| value.parse().unwrap());
        let session = SESSION.load(Ordering::SeqCst);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(seconds));
            SESSION.fetch_add(1, Ordering::SeqCst);
        });
        let settings = Settings { engine: "google".into(), primary_lang: "vi".into(), ..Settings::default() };
        let screen = Rect { left: 0, top: 0, right: 100_000, bottom: 100_000 };
        let cache = Arc::default();
        let unix = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
        watch(session, screen, target, &std::env::temp_dir(), &cache, || settings.clone(), |frame| {
            let texts: Vec<&str> = frame.iter().map(|block| block.text.as_str()).collect();
            println!("{} {texts:?}", unix());
        })
        .unwrap();
    }

    fn subtitle(text: &str) -> Vec<Block> {
        vec![Block { rect: Rect { left: 100, top: 200, right: 700, bottom: 240 }, text: text.to_string(), line_height: 40 }]
    }

    #[test]
    fn a_misread_letter_is_not_a_new_text() {
        assert!(alike("Where were you last night?", "Mhere were you last night?"));
        assert!(alike("to anyone, I promise.", "o.nyone, I promise."));
        assert!(!alike("Can you hear me?", "Stay close to me."));
        assert!(!alike("same", "same"));
        let (mut steady, now) = (Steady::default(), Instant::now());
        let read = |steady: &mut Steady, text: &str| {
            let mut blocks = subtitle(text);
            steady.settle(&mut blocks, now);
            blocks[0].text.clone()
        };
        assert_eq!(read(&mut steady, "Where were you last night?"), "Where were you last night?");
        assert_eq!(read(&mut steady, "Mhere were you last night?"), "Where were you last night?");
        assert_eq!(read(&mut steady, "Where were you last night?"), "Where were you last night?");
        // A real change that looks like the last text counts once it is read again.
        assert_eq!(read(&mut steady, "Where were you last night!"), "Where were you last night?");
        assert_eq!(read(&mut steady, "Where were you last night!"), "Where were you last night!");
    }

    #[test]
    fn a_sentence_split_over_two_subtitles_is_translated_whole() {
        assert!(continues("I never said that", "to anyone, I promise."));
        assert!(continues("If you go now,", "you will miss it."));
        assert!(!continues("Where were you last night?", "it was late."));
        assert!(!continues("I never said that", "I promise."));
        let (mut steady, start) = (Steady::default(), Instant::now());
        let read = |steady: &mut Steady, text: &str, at: u64| {
            let mut blocks = if text.is_empty() { vec![] } else { subtitle(text) };
            steady.settle(&mut blocks, start + Duration::from_millis(at));
            blocks.first().map(|block| block.text.clone()).unwrap_or_default()
        };
        assert_eq!(read(&mut steady, "I never said that", 0), "I never said that");
        assert_eq!(read(&mut steady, "I never said that", 300), "I never said that");
        assert_eq!(read(&mut steady, "to anyone, I promise.", 2500), "I never said that to anyone, I promise.");
        // Read again, or misread, it stays the whole sentence.
        assert_eq!(read(&mut steady, "to anyone, I promise.", 2800), "I never said that to anyone, I promise.");
        assert_eq!(read(&mut steady, "o.nyone, I promise.", 3100), "I never said that to anyone, I promise.");
        // A sentence that ended is not taken further, and a long pause ends one.
        assert_eq!(read(&mut steady, "and then she left", 5600), "and then she left");
        assert_eq!(read(&mut steady, "", 6000), "");
        assert_eq!(read(&mut steady, "without a word.", 9800), "without a word.");
    }

    #[test]
    fn a_backdrop_is_a_small_copy_of_what_lies_under() {
        // 40 x 16 pixels, left half red, right half blue (BGRA).
        let pixels: Vec<u8> = (0..16).flat_map(|_| (0..40).flat_map(|x| if x < 20 { [0, 0, 255, 255] } else { [255, 0, 0, 255] })).collect();
        let url = backdrop(&(pixels, 40, 16), Rect { left: 0, top: 0, right: 40, bottom: 16 }).unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        assert_eq!(backdrop(&(vec![], 40, 16), Rect { left: 0, top: 0, right: 40, bottom: 16 }), None);
        let span = spread(&subtitle("x")[0], 800, 300);
        assert!(span.left < 100 && span.right > 700 && span.top < 200 && span.bottom > 240);
    }

    #[test]
    fn speech_is_cut_into_sentences() {
        let (finished, open) = caption_units("The meeting was moved to Thursday.\nPlease send me the report before you");
        assert_eq!(finished, vec!["The meeting was moved to Thursday."]);
        assert_eq!(open.as_deref(), Some("Please send me the report before you"));
        let (finished, open) = caption_units("It costs 3.50 dollars. Really? Yes!");
        assert_eq!(finished, vec!["It costs 3.50 dollars.", "Really?", "Yes!"]);
        assert!(open.is_none());
        assert_eq!(caption_units(""), (vec![], None));
    }

    #[test]
    fn centred_lines_become_one_paragraph() {
        let wide = (Rect { left: 300, top: 900, right: 900, bottom: 930 }, "I never said that".to_string());
        let narrow = (Rect { left: 450, top: 936, right: 750, bottom: 966 }, "to anyone.".to_string());
        let blocks = paragraphs(vec![wide, narrow]);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].text, "I never said that to anyone.");
    }

    #[test]
    fn distant_or_shifted_lines_stay_separate() {
        let blocks = paragraphs(vec![line(10, 10, "File"), line(10, 120, "Body text"), line(400, 144, "Side note")]);
        assert_eq!(blocks.len(), 3);
    }

    #[test]
    fn live_cache_entry_expires_only_failures() {
        let t0 = Instant::now();
        let ok = LiveCacheEntry::Ok("Xin chào".into());
        let failed = LiveCacheEntry::Failed(t0);
        assert!(ok.is_fresh(t0 + Duration::from_secs(3600)));
        assert_eq!(ok.text(), Some("Xin chào"));
        assert!(failed.is_fresh(t0 + LIVE_FAILURE_TTL - Duration::from_millis(1)));
        assert!(!failed.is_fresh(t0 + LIVE_FAILURE_TTL));
        assert_eq!(failed.text(), None);
    }

    #[test]
    fn listening_retries_transient_failure_after_ttl() {
        let start = Instant::now();
        let mut listening = Listening::new(start);
        let mut calls = 0usize;
        let caption = "Where were you last night";

        // First call settles caption and fails (simulating 429).
        assert_eq!(listening.hear(caption, start, |_| String::new()), "");
        let at_fail = start + LISTEN_SETTLE + LISTEN_TICK;
        let out1 = listening.hear(caption, at_fail, |_| {
            calls += 1;
            String::new()
        });
        assert_eq!(out1, "");
        assert_eq!(calls, 1);

        // Within LIVE_FAILURE_TTL, does not spam translate.
        let out2 = listening.hear(caption, at_fail + Duration::from_secs(5), |_| {
            calls += 1;
            "<unexpected>".into()
        });
        assert_eq!(out2, "");
        assert_eq!(calls, 1);

        // Once LIVE_FAILURE_TTL elapses, retries and succeeds.
        let out3 = listening.hear(caption, at_fail + LIVE_FAILURE_TTL + Duration::from_millis(100), |t| {
            calls += 1;
            format!("<{t}>")
        });
        assert_eq!(out3, "<Where were you last night>");
        assert_eq!(calls, 2);
    }

    #[test]
    fn run_cancellable_stops_immediately_when_alive_turns_false() {
        let active = Arc::new(AtomicBool::new(true));
        let killer = active.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(40));
            killer.store(false, Ordering::SeqCst);
        });
        let started = Instant::now();
        let res = run_cancellable(
            || active.load(Ordering::SeqCst),
            async {
                tokio::time::sleep(Duration::from_secs(30)).await;
                42
            },
        );
        assert_eq!(res, None);
        assert!(started.elapsed() < Duration::from_secs(2), "took {:?}", started.elapsed());
    }
}
