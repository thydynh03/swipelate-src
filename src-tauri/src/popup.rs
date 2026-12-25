//! The floating popup: a small icon after a selection gesture, then a card
//! with the translation, anchored to the selected text.

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::platform::{self, Rect};
use crate::{engine, history, log, AppState};

pub const LABEL: &str = "popup";
const CARD_WIDTH: f64 = 400.0;
const LOADING_HEIGHT: f64 = 96.0;
const MAX_CARD_HEIGHT: f64 = 460.0;
const ICON_SIZE: f64 = 34.0;
const GAP: i32 = 8;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mode {
    Hidden,
    Icon,
    Card,
}

/// What the icon will translate once it is clicked.
#[derive(Clone, Debug)]
pub enum Pending {
    /// The text and, for a short selection, the sentence around it.
    Text(String, Option<String>),
    /// The app did not expose its selection; copy it on click.
    NeedCopy,
}

pub struct PopupState {
    pub mode: Mode,
    pub pending: Option<Pending>,
    pub anchor: Rect,
    pub pinned: bool,
    pub payload: Value,
    /// Bumped on every show/hide so stale async results are dropped.
    pub generation: u64,
    /// The window the shown text was selected in, for "Replace"; 0 when the
    /// text did not come from a selection (hover, OCR, clipboard list).
    pub target: isize,
    lookup_targets: Vec<isize>,
    /// OCR pixels stay in memory and never enter the serialized payload.
    pub image: Option<arboard::ImageData<'static>>,
}

impl Default for PopupState {
    fn default() -> Self {
        PopupState {
            mode: Mode::Hidden,
            pending: None,
            anchor: Rect::default(),
            pinned: false,
            payload: json!({ "mode": "hidden" }),
            generation: 0,
            target: 0,
            lookup_targets: Vec::new(),
            image: None,
        }
    }
}

impl PopupState {
    fn next_result(&mut self) {
        self.generation += 1;
        self.image = None;
    }
}

pub fn translate_ocr(app: &AppHandle, text: String, anchor: Rect, image: Option<arboard::ImageData<'static>>) {
    translate_with_html(app, text, None, None, Some(anchor), false, TargetAction::Clear, image);
}

/// Creates the hidden popup window. Done in code, after the settings window,
/// because WebView2 refuses to create both at once from the config.
pub fn create_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App("index.html".into()))
        .title("Swipelate Popup")
        .inner_size(CARD_WIDTH, LOADING_HEIGHT)
        .visible(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .build()
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

fn state(app: &AppHandle) -> &AppState {
    app.state::<AppState>().inner()
}

/// Screen rectangle of the popup while it is visible.
pub fn bounds(app: &AppHandle) -> Option<Rect> {
    if state(app).popup.lock().mode == Mode::Hidden {
        return None;
    }
    let window = window(app)?;
    platform::window_bounds(&window)
}

pub fn mode(app: &AppHandle) -> Mode {
    state(app).popup.lock().mode
}

/// Hides the popup unless the user pinned the card.
pub fn dismiss(app: &AppHandle) {
    {
        let popup = state(app).popup.lock();
        if popup.mode == Mode::Hidden || (popup.mode == Mode::Card && popup.pinned) {
            return;
        }
    }
    hide(app);
}

pub fn hide(app: &AppHandle) {
    {
        let mut popup = state(app).popup.lock();
        popup.mode = Mode::Hidden;
        popup.pending = None;
        popup.pinned = false;
        popup.next_result();
        popup.payload = json!({ "mode": "hidden" });
    }
    if let Some(window) = window(app) {
        platform::hide_overlay(&window);
    }
    emit(app);
}

fn emit(app: &AppHandle) {
    let payload = state(app).popup.lock().payload.clone();
    let _ = app.emit_to(LABEL, "popup-state", payload);
}

/// Work area and scale factor of the monitor under a point.
fn monitor_at(app: &AppHandle, x: i32, y: i32) -> (Rect, f64) {
    platform::monitor_at(app, x, y)
}

/// Where a popup of `width` x `height` goes for an anchor:
/// below it, or above when there is no room, always inside the work area.
pub fn placement(anchor: Rect, area: Rect, width: i32, height: i32) -> (i32, i32) {
    let max_x = (area.right - width - GAP).max(area.left + GAP);
    let x = anchor.left.clamp(area.left + GAP, max_x);

    let below = anchor.bottom + GAP;
    let above = anchor.top - GAP - height;
    let y = if below + height <= area.bottom - GAP {
        below
    } else if above >= area.top + GAP {
        above
    } else {
        (area.bottom - GAP - height).max(area.top + GAP)
    };
    (x, y)
}

fn place(app: &AppHandle, anchor: Rect, width: f64, height: f64) {
    let Some(window) = window(app) else { return };
    let (area, scale) = monitor_at(app, anchor.left, anchor.bottom);
    #[cfg(target_os = "macos")]
    let (w, h) = {
        let _ = scale;
        (width.round() as i32, height.round() as i32)
    };
    #[cfg(not(target_os = "macos"))]
    let (w, h) = ((width * scale).round() as i32, (height * scale).round() as i32);
    let (x, y) = placement(anchor, area, w, h);
    platform::set_window_bounds(&window, Rect { left: x, top: y, right: x + w, bottom: y + h });
}

fn show(app: &AppHandle) {
    if let Some(window) = window(app) {
        platform::show_overlay(&window);
    }
}

/// Shows the small icon next to the pointer after a selection gesture.
pub fn show_icon(app: &AppHandle, pending: Pending, x: i32, y: i32, rect: Option<Rect>) {
    let pending = match pending {
        Pending::Text(text, context) => {
            let text = crate::text::clean(&text);
            if text.is_empty() { return; }
            Pending::Text(text, context.map(|s| crate::text::clean(&s)).filter(|s| !s.is_empty()))
        }
        other => other,
    };
    {
        let mut popup = state(app).popup.lock();
        if popup.mode == Mode::Card && popup.pinned {
            return;
        }
        popup.mode = Mode::Icon;
        popup.pending = Some(pending);
        popup.target = platform::foreground_handle();
        // Keep the pointer as anchor when the reported rectangle is far away
        // from it (some apps report the whole document).
        popup.anchor = match rect {
            Some(r) if r.left - 40 <= x && x <= r.right + 40 && r.top - 40 <= y && y <= r.bottom + 40 => r,
            _ => Rect { left: x, top: y - 10, right: x, bottom: y + 12 },
        };
        popup.next_result();
        popup.payload = json!({ "mode": "icon" });
    }
    let icon_anchor = Rect { left: x + 10, top: y, right: x + 10, bottom: y + 6 };
    place(app, icon_anchor, ICON_SIZE, ICON_SIZE);
    emit(app);
    show(app);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EmptyTextAction {
    KeepPinned,
    ShowError,
    Dismiss,
}

fn empty_text_action(popup: &PopupState, explicit: bool) -> EmptyTextAction {
    if popup.mode == Mode::Card && popup.pinned {
        EmptyTextAction::KeepPinned
    } else if explicit {
        EmptyTextAction::ShowError
    } else {
        EmptyTextAction::Dismiss
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TargetAction {
    Keep,
    Clear,
    Foreground,
    Specific(isize),
}

fn resolve_target(action: TargetAction, foreground: impl FnOnce() -> isize) -> Option<isize> {
    match action {
        TargetAction::Keep => None,
        TargetAction::Clear => Some(0),
        TargetAction::Foreground => Some(foreground()),
        TargetAction::Specific(handle) => Some(handle),
    }
}

/// Opens the card in its loading state and translates `text` into it.
/// Translates text that was not selected by the user (hover, OCR, clipboard
/// list), so there is nothing to replace.
pub fn translate_text(app: &AppHandle, text: String, anchor: Option<Rect>) {
    translate_with_html(app, text, None, None, anchor, false, TargetAction::Clear, None);
}

/// Translates the user's selection in the window in front, which "Replace" can paste into.
pub fn translate_selected(app: &AppHandle, text: String, context: Option<String>, anchor: Rect) {
    translate_with_html(app, text, None, context, Some(anchor), false, TargetAction::Foreground, None);
}

fn translate_selected_rich(
    app: &AppHandle,
    text: String,
    html: Option<String>,
    context: Option<String>,
    anchor: Rect,
    target: isize,
) {
    translate_with_html(app, text, html, context, Some(anchor), true, TargetAction::Specific(target), None);
}

fn translate_with_html(
    app: &AppHandle,
    text: String,
    html: Option<String>,
    context: Option<String>,
    anchor: Option<Rect>,
    explicit: bool,
    target_action: TargetAction,
    image: Option<arboard::ImageData<'static>>,
) {
    let text = crate::text::clean(&text);
    if text.is_empty() {
        let action = {
            let popup = state(app).popup.lock();
            empty_text_action(&popup, explicit)
        };
        match action {
            EmptyTextAction::KeepPinned => {}
            EmptyTextAction::ShowError => show_error(app, crate::i18n::text("Không tìm thấy văn bản đang bôi đen.", "No selected text found."), anchor),
            EmptyTextAction::Dismiss => dismiss(app),
        }
        return;
    }
    let next_target = resolve_target(target_action, platform::foreground_handle);
    let source_runs = html.as_deref().and_then(|h| engine::rich::parse_html(h, &text));
    let context = context.map(|s| crate::text::clean(&s)).filter(|s| !s.is_empty());
    let (generation, anchor) = {
        let mut popup = state(app).popup.lock();
        if let Some(target) = next_target {
            popup.target = target;
            popup.lookup_targets.clear();
        }
        popup.mode = Mode::Card;
        popup.pending = None;
        if let Some(anchor) = anchor {
            popup.anchor = anchor;
        }
        popup.next_result();
        popup.image = image;
        popup.payload = json!({ "mode": "loading", "source": text });
        (popup.generation, popup.anchor)
    };
    place(app, anchor, CARD_WIDTH, LOADING_HEIGHT);
    emit(app);
    show(app);

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let settings = crate::effective(&app);
        let context = context.filter(|sentence| settings.explain_in_context && engine::context::applies(&text, sentence));
        // JSON keeps the fields apart even when the text contains "|", and separates plain vs formatted runs.
        let key = serde_json::json!([settings.engine, settings.primary_lang, settings.secondary_lang, text, source_runs]).to_string();
        // Contextual answers are never cached, so a cached plain translation must not stand in for one.
        let cached = if context.is_none() { state(&app).cache.lock().get(&key).cloned() } else { None };
        let models = engine::offline::models_dir(&app);
        let started = std::time::Instant::now();
        let mut preview = None;
        // A word the bundled dictionary knows is on screen before the engine answers.
        if cached.is_none() && settings.engine != "offline" {
            let (from, to) = engine::direction(&settings, &text);
            // Undetected Latin text is taken as English, as the offline engine does.
            let from = if from == "auto" { "en".to_string() } else { from };
            if let Some(found) = engine::offline::from_wordbook(&text, &from, &to) {
                let first = json!({ "mode": "result", "source": text, "result": found, "partial": true });
                if !publish(&app, generation, first) {
                    return;
                }
                preview = Some(found);
            }
        }
        let result = match cached {
            Some(hit) => Ok(hit),
            None => match engine::translate_text_rich(&settings, &models, &text, source_runs.as_deref()).await {
                Ok(mut translation) => {
                    log(format!("translated by {} in {} ms", translation.engine, started.elapsed().as_millis()));
                    // The definitions and the contextual meaning take longer:
                    // show the translation now and the rest when it arrives.
                    if engine::wants_definitions(&settings, &text, &translation) || context.is_some() {
                        let first = json!({ "mode": "result", "source": text, "result": translation, "partial": true });
                        if !publish(&app, generation, first) {
                            return;
                        }
                    }
                    engine::define(&settings, &text, &mut translation).await;
                    if let Some(sentence) = &context {
                        match engine::context::explain(&settings, &models, &text, sentence, &translation.to, Some(&translation.text)).await {
                            Ok(found) => translation.context = Some(found),
                            Err(error) => log(format!("context failed: {}", crate::safe_error(error.as_ref()))),
                        }
                    }
                    Ok(translation)
                }
                // The dictionary's answer is already on screen: better than an error.
                Err(error) => match preview {
                    Some(found) => {
                        log(format!("translate failed, keeping the dictionary's answer: {}", crate::safe_error(error.as_ref())));
                        Ok(found)
                    }
                    None => Err(error),
                },
            },
        };
        let payload = match &result {
            Ok(translation) => {
                // With a context the answer depends on an AI call that may have
                // failed this time; only plain translations are cached.
                if context.is_none() {
                    state(&app).cache.lock().insert(key, translation.clone());
                }
                if settings.save_history {
                    history::add(&app, &text, translation);
                }
                json!({ "mode": "result", "source": text, "result": translation })
            }
            Err(error) => {
                log(format!("translate failed: {}", crate::safe_error(error.as_ref())));
                json!({ "mode": "error", "source": text, "message": error.to_string() })
            }
        };
        publish(&app, generation, payload);
    });
}

/// Shows `payload` unless a newer request has taken the popup over.
fn publish(app: &AppHandle, generation: u64, payload: Value) -> bool {
    {
        let mut popup = state(app).popup.lock();
        if popup.generation != generation {
            return false;
        }
        let mut payload = payload;
        if let Some(fields) = payload.as_object_mut() {
            fields.insert("imageGeneration".into(), json!(popup.image.as_ref().map(|_| generation)));
            fields.insert("replaceable".into(), json!(popup.target != 0));
        }
        popup.payload = payload;
    }
    emit(app);
    true
}

pub fn show_error(app: &AppHandle, message: &str, anchor: Option<Rect>) {
    let anchor = {
        let mut popup = state(app).popup.lock();
        popup.mode = Mode::Card;
        popup.pending = None;
        if let Some(anchor) = anchor {
            popup.anchor = anchor;
        }
        popup.next_result();
        popup.payload = json!({ "mode": "error", "source": "", "message": message });
        popup.anchor
    };
    place(app, anchor, CARD_WIDTH, LOADING_HEIGHT);
    emit(app);
    show(app);
}

/// Shows a short status message near the pointer and hides it after a moment,
/// unless something else has taken over the popup since.
pub fn show_notice(app: &AppHandle, message: &str) {
    let (x, y) = platform::cursor_pos();
    let generation = {
        let mut popup = state(app).popup.lock();
        popup.mode = Mode::Card;
        popup.pending = None;
        popup.anchor = Rect { left: x, top: y - 10, right: x, bottom: y + 12 };
        popup.next_result();
        popup.payload = json!({ "mode": "notice", "source": "", "message": message });
        popup.generation
    };
    place(app, Rect { left: x, top: y - 10, right: x, bottom: y + 12 }, CARD_WIDTH, LOADING_HEIGHT);
    emit(app);
    show(app);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(2200));
        if state(&app).popup.lock().generation == generation {
            dismiss(&app);
        }
    });
}

/// Reads the current selection, accessibility first, then copy: the text,
/// optional clipboard HTML (copy path only), surrounding sentence, and anchor.
fn read_selection() -> (Option<String>, Option<String>, Option<String>, Rect, Rect) {
    let (x, y) = platform::cursor_pos();
    let pointer = Rect { left: x, top: y - 10, right: x, bottom: y + 12 };
    let selection = platform::selection_via_accessibility();
    let (text, html, rect, context) = match selection {
        Some(s) => (Some(s.text), None, s.rect, s.context),
        None => match crate::clipboard::own(platform::selection_via_copy) {
            Some(copied) => (Some(copied.text), copied.html, None, None),
            None => (None, None, None, None),
        },
    };
    log(format!("hotkey: {} chars, rect={}", text.as_deref().unwrap_or_default().chars().count(), rect.is_some()));
    (text, html, context, rect.unwrap_or(pointer), pointer)
}

/// Translates the current selection.
pub fn translate_selection(app: &AppHandle) {
    // Capture the foreground window before read_selection() sleeps on Ctrl/Cmd+C.
    let target = platform::foreground_handle();
    let app = app.clone();
    std::thread::spawn(move || match read_selection() {
        (Some(text), html, context, anchor, _) => translate_selected_rich(&app, text, html, context, anchor, target),
        (None, _, _, _, pointer) => show_error(&app, crate::i18n::text("Không tìm thấy văn bản đang bôi đen.", "No selected text found."), Some(pointer)),
    });
}

/// Opens the card on the "Polish" tab for the current selection, without translating it.
pub fn polish_selection(app: &AppHandle) {
    // Capture the foreground window before read_selection() sleeps on Ctrl/Cmd+C.
    let target = platform::foreground_handle();
    let app = app.clone();
    std::thread::spawn(move || match read_selection() {
        (Some(text), _, _, anchor, _) => {
            let cleaned = crate::text::clean(&text);
            if cleaned.is_empty() {
                let pinned = {
                    let popup = state(&app).popup.lock();
                    popup.mode == Mode::Card && popup.pinned
                };
                if !pinned {
                    show_error(&app, crate::i18n::text("Không tìm thấy văn bản đang bôi đen.", "No selected text found."), Some(anchor));
                }
                return;
            }
            state(&app).popup.lock().target = target;
            show_polish(&app, cleaned, Some(anchor));
        }
        (None, _, _, _, pointer) => show_error(&app, crate::i18n::text("Không tìm thấy văn bản đang bôi đen.", "No selected text found."), Some(pointer)),
    });
}

fn prepare_polish(popup: &mut PopupState, anchor: Option<Rect>) -> (u64, Rect) {
    // Only a fresh selection (which supplies an anchor) starts a new stack;
    // switching to the Polish tab inside an open popup keeps the Back trail intact.
    if let Some(anchor) = anchor {
        popup.lookup_targets.clear();
        popup.anchor = anchor;
    }
    popup.mode = Mode::Card;
    popup.pending = None;
    popup.next_result();
    (popup.generation, popup.anchor)
}

/// Opens the card on the "Polish" tab for arbitrary text (e.g. macOS Services / URL scheme).
pub fn polish_text(app: &AppHandle, text: String, anchor: Option<Rect>) {
    let text = text.trim().to_string();
    if text.is_empty() {
        return;
    }
    let anchor = anchor.unwrap_or_else(|| {
        let (x, y) = platform::cursor_pos();
        Rect { left: x, top: y - 10, right: x, bottom: y + 12 }
    });
    state(app).popup.lock().target = platform::foreground_handle();
    show_polish(app, text, Some(anchor));
}

/// Shows `text` on the "Polish" tab; the card runs the polish itself.
fn show_polish(app: &AppHandle, text: String, anchor: Option<Rect>) {
    let text = crate::text::clean(&text);
    if text.is_empty() { return; }
    let (generation, anchor) = {
        let mut popup = state(app).popup.lock();
        prepare_polish(&mut popup, anchor)
    };
    publish(app, generation, json!({ "mode": "polish", "source": text }));
    place(app, anchor, CARD_WIDTH, LOADING_HEIGHT);
    show(app);
}

// ---------------------------------------------------------------- commands

#[tauri::command]
pub fn popup_state(app: AppHandle) -> Value {
    state(&app).popup.lock().payload.clone()
}

/// The icon was clicked.
#[tauri::command]
pub fn popup_activate(app: AppHandle) {
    let pending = state(&app).popup.lock().pending.take();
    match pending {
        Some(Pending::Text(text, context)) => translate_with_html(&app, text, None, context, None, true, TargetAction::Keep, None),
        Some(Pending::NeedCopy) => {
            std::thread::spawn(move || match crate::clipboard::own(platform::selection_via_copy) {
                Some(copied) => translate_with_html(&app, copied.text, copied.html, None, None, true, TargetAction::Keep, None),
                None => show_error(&app, crate::i18n::text("Không lấy được văn bản ở ứng dụng này.", "Could not get text from this application."), None),
            });
        }
        None => hide(&app),
    }
}

/// The card reports its rendered height so the window can fit it.
#[tauri::command]
pub fn popup_resize(app: AppHandle, height: f64) {
    let anchor = {
        let popup = state(&app).popup.lock();
        if popup.mode != Mode::Card {
            return;
        }
        popup.anchor
    };
    place(&app, anchor, CARD_WIDTH, height.clamp(60.0, MAX_CARD_HEIGHT));
}

#[tauri::command]
pub fn popup_close(app: AppHandle) {
    hide(&app);
}

#[tauri::command]
pub fn popup_pin(app: AppHandle, pinned: bool) {
    state(&app).popup.lock().pinned = pinned;
}

fn apply_lookup_stack(popup: &mut PopupState, has_text: bool, back: bool) -> bool {
    if back {
        popup.target = popup.lookup_targets.pop().unwrap_or(0);
        return has_text;
    }
    if !has_text {
        return false;
    }
    let target = popup.target;
    popup.lookup_targets.push(target);
    popup.target = 0;
    true
}

/// Translates a word or phrase picked inside the card, in the same card.
#[tauri::command]
pub fn popup_lookup(app: AppHandle, text: String, context: Option<String>, back: Option<bool>) {
    let text = text.trim().to_string();
    let should_translate = {
        let mut popup = state(&app).popup.lock();
        apply_lookup_stack(&mut popup, !text.is_empty(), back.unwrap_or(false))
    };
    if should_translate {
        translate_with_html(&app, text, None, context, None, false, TargetAction::Keep, None);
    }
}

/// The card's "Polish" tab: polishes `text` itself instead of translating it.
#[tauri::command]
pub fn popup_polish_view(app: AppHandle, text: String) {
    let text = text.trim().to_string();
    if !text.is_empty() {
        show_polish(&app, text, None);
    }
}

/// The tone the polish starts in: the profile's for the app in front, if it
/// has one (`fixed`), else the general setting.
#[tauri::command]
pub fn popup_default_tone(app: AppHandle) -> Value {
    let general = state(&app).settings.read().polish_tone.clone();
    let tone = crate::effective(&app).polish_tone;
    json!({ "tone": tone, "fixed": tone != general })
}

fn is_script_guessed(code: &str) -> bool {
    matches!(code, "vi" | "ja" | "ko" | "zh" | "ru" | "th")
}

/// Picks the language to polish `text` in when `lang::guess` cannot identify its script.
fn polish_language(settings: &crate::settings::Settings, text: &str, has_source: bool) -> String {
    if let Some(code) = engine::lang::guess(text) {
        return code;
    }
    if has_source || !is_script_guessed(&settings.secondary_lang) {
        return settings.secondary_lang.clone();
    }
    if !is_script_guessed(&settings.primary_lang) {
        return settings.primary_lang.clone();
    }
    "en".into()
}

/// Fixes or rewrites `text` in `tone`. `source` is the user's original when
/// `text` is the translation the popup just showed.
#[tauri::command]
pub async fn popup_polish(
    app: AppHandle,
    text: String,
    source: Option<String>,
    tone: String,
    previous: Option<String>,
) -> Result<engine::writing::Polished, String> {
    let settings = crate::effective(&app);
    let has_source = source.as_deref().is_some_and(|s| !s.trim().is_empty());
    let lang = polish_language(&settings, &text, has_source);
    match engine::writing::polish(&settings, &text, source.as_deref(), &tone, &lang, previous.as_deref()).await {
        Ok(polished) => {
            log(format!("polished by {}: {} in, {} out tokens", polished.engine, polished.usage.0, polished.usage.1));
            if settings.save_history && polished.text.trim() != text.trim() {
                history::add_polish(&app, &text, &polished.text, &lang, &polished.engine);
            }
            Ok(polished)
        }
        Err(error) => {
            log(format!("polish failed: {}", crate::safe_error(error.as_ref())));
            Err(error.to_string())
        }
    }
}

fn map_replace_outcome(outcome: crate::clipboard::ReplaceOutcome) -> Result<&'static str, String> {
    match outcome {
        crate::clipboard::ReplaceOutcome::Pasted => Ok("pasted"),
        crate::clipboard::ReplaceOutcome::Copied => Ok("copied"),
        crate::clipboard::ReplaceOutcome::BlockedSecret => Ok("blocked_secret"),
        crate::clipboard::ReplaceOutcome::WriteError(error) => Err(error),
    }
}

/// "Replace": pastes `text` over the selection it came from. Answers "pasted"
/// (the popup closes), "copied" when the window could not take the paste and
/// `text` was left on the clipboard instead, or "blocked_secret" when the
/// clipboard holds a protected secret that must not be overwritten.
#[tauri::command]
pub async fn popup_replace(app: AppHandle, text: String) -> Result<&'static str, String> {
    let target = state(&app).popup.lock().target;
    if target == 0 {
        return Err(crate::i18n::text("Không biết văn bản này được bôi đen ở đâu", "The source of this text selection is unknown").into());
    }
    let outcome = tauri::async_runtime::spawn_blocking(move || crate::clipboard::replace_in(target, &text))
        .await
        .map_err(|error| error.to_string())?;
    let mapped = map_replace_outcome(outcome);
    match mapped {
        Ok("pasted") => {
            log("replace: pasted");
            hide(&app);
        }
        Ok("copied") => log("replace: left on the clipboard"),
        Ok("blocked_secret") => log("replace: blocked (clipboard contains protected secret)"),
        Ok(other) => log(format!("replace: {other}")),
        Err(ref error) => log(format!("replace: clipboard write failed: {error}")),
    }
    mapped
}

/// Only an explicit click for the current OCR result may copy its image.
#[tauri::command]
pub fn popup_copy_image(app: AppHandle, generation: u64) -> Result<(), String> {
    let popup = state(&app).popup.lock();
    if popup.generation != generation || popup.mode != Mode::Card {
        return Err(crate::i18n::text("Ảnh OCR không còn khả dụng", "OCR image is no longer available").into());
    }
    let image = popup.image.as_ref().ok_or(crate::i18n::text("Ảnh OCR không còn khả dụng", "OCR image is no longer available"))?;
    crate::clipboard::own(|| {
        arboard::Clipboard::new().and_then(|mut clipboard| clipboard.set_image(image.clone()))
    }).map_err(|_| "Could not copy image".into())
}

#[tauri::command]
pub fn copy_text(text: String, internal: Option<bool>) -> Result<(), String> {
    let write = || {
        arboard::Clipboard::new()
            .and_then(|mut clipboard| clipboard.set_text(text))
            .map_err(|e| e.to_string())
    };
    if internal.unwrap_or(true) {
        crate::clipboard::own(write)
    } else {
        write()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacing_or_closing_result_releases_ocr_image() {
        let mut popup = PopupState::default();
        popup.image = Some(arboard::ImageData {
            width: 1, height: 1, bytes: std::borrow::Cow::Owned(vec![1, 2, 3, 255]),
        });
        let old = popup.generation;
        popup.next_result();
        assert!(popup.image.is_none());
        assert_ne!(popup.generation, old);
        assert!(!popup.payload.to_string().contains("bytes"));
    }

    #[test]
    fn maps_replace_outcomes_to_ipc_responses() {
        use crate::clipboard::ReplaceOutcome;
        assert_eq!(map_replace_outcome(ReplaceOutcome::Pasted), Ok("pasted"));
        assert_eq!(map_replace_outcome(ReplaceOutcome::Copied), Ok("copied"));
        assert_eq!(map_replace_outcome(ReplaceOutcome::BlockedSecret), Ok("blocked_secret"));
        assert_eq!(map_replace_outcome(ReplaceOutcome::WriteError("busy".into())), Err("busy".into()));
    }

    const AREA: Rect = Rect { left: 0, top: 0, right: 1920, bottom: 1040 };

    #[test]
    fn goes_below_the_selection() {
        let anchor = Rect { left: 300, top: 200, right: 600, bottom: 220 };
        assert_eq!(placement(anchor, AREA, 400, 150), (300, 228));
    }

    #[test]
    fn flips_above_near_the_bottom() {
        let anchor = Rect { left: 300, top: 950, right: 600, bottom: 970 };
        assert_eq!(placement(anchor, AREA, 400, 150), (300, 950 - 8 - 150));
    }

    #[test]
    fn stays_inside_the_right_edge() {
        let anchor = Rect { left: 1800, top: 200, right: 1900, bottom: 220 };
        assert_eq!(placement(anchor, AREA, 400, 150).0, 1920 - 400 - 8);
    }

    #[test]
    fn works_on_a_monitor_left_of_the_primary() {
        let area = Rect { left: -1920, top: 0, right: 0, bottom: 1040 };
        let anchor = Rect { left: -1900, top: 100, right: -1800, bottom: 120 };
        assert_eq!(placement(anchor, area, 400, 150), (-1900, 128));
    }

    #[test]
    fn tall_anchor_with_no_room_is_pinned_to_the_bottom() {
        let anchor = Rect { left: 100, top: 20, right: 900, bottom: 1030 };
        assert_eq!(placement(anchor, AREA, 400, 150), (100, 1040 - 8 - 150));
    }

    #[test]
    fn empty_text_keeps_pinned_card_untouched_and_errors_on_explicit_action() {
        let pinned_card = PopupState { mode: Mode::Card, pinned: true, ..Default::default() };
        assert_eq!(empty_text_action(&pinned_card, false), EmptyTextAction::KeepPinned);
        assert_eq!(empty_text_action(&pinned_card, true), EmptyTextAction::KeepPinned);

        let unpinned_card = PopupState { mode: Mode::Card, pinned: false, ..Default::default() };
        assert_eq!(empty_text_action(&unpinned_card, false), EmptyTextAction::Dismiss);
        assert_eq!(empty_text_action(&unpinned_card, true), EmptyTextAction::ShowError);

        let icon = PopupState { mode: Mode::Icon, pinned: false, ..Default::default() };
        assert_eq!(empty_text_action(&icon, false), EmptyTextAction::Dismiss);
        assert_eq!(empty_text_action(&icon, true), EmptyTextAction::ShowError);

        let hidden = PopupState::default();
        assert_eq!(empty_text_action(&hidden, true), EmptyTextAction::ShowError);
        assert_eq!(empty_text_action(&hidden, false), EmptyTextAction::Dismiss);
    }

    #[test]
    fn target_action_resolves_keep_clear_and_foreground() {
        assert_eq!(resolve_target(TargetAction::Keep, || 42), None);
        assert_eq!(resolve_target(TargetAction::Clear, || 42), Some(0));
        assert_eq!(resolve_target(TargetAction::Foreground, || 42), Some(42));
        assert_eq!(resolve_target(TargetAction::Specific(99), || 42), Some(99));
    }

    #[test]
    fn prepare_polish_clears_lookup_only_for_fresh_selection() {
        let mut popup = PopupState {
            target: 77,
            lookup_targets: vec![11, 22],
            ..Default::default()
        };
        // Opening polish view from inside an existing popup preserves the Back target stack.
        prepare_polish(&mut popup, None);
        assert_eq!(popup.lookup_targets, vec![11, 22]);
        assert_eq!(popup.target, 77);
        assert_eq!(popup.mode, Mode::Card);

        // Fresh polish selection (with anchor) resets stale lookup targets.
        let anchor = Rect { left: 0, top: 0, right: 100, bottom: 20 };
        prepare_polish(&mut popup, Some(anchor));
        assert!(popup.lookup_targets.is_empty());
    }

    #[test]
    fn lookup_stack_pops_even_when_back_text_is_empty() {
        let mut popup = PopupState { target: 55, ..Default::default() };
        assert!(!apply_lookup_stack(&mut popup, false, false));
        assert!(popup.lookup_targets.is_empty());
        assert_eq!(popup.target, 55);

        assert!(apply_lookup_stack(&mut popup, true, false));
        assert_eq!(popup.lookup_targets, vec![55]);
        assert_eq!(popup.target, 0);

        // Going back with empty text still restores target and pops stack.
        assert!(!apply_lookup_stack(&mut popup, false, true));
        assert!(popup.lookup_targets.is_empty());
        assert_eq!(popup.target, 55);

        // Extra back on empty stack resets target cleanly without panic.
        assert!(!apply_lookup_stack(&mut popup, false, true));
        assert_eq!(popup.target, 0);
    }

    #[test]
    fn polish_language_avoids_script_guessed_secondary_for_latin_text() {
        let mut settings = crate::settings::Settings {
            primary_lang: "en".into(),
            secondary_lang: "vi".into(),
            ..Default::default()
        };
        assert_eq!(polish_language(&settings, "I am go to school", false), "en");
        assert_eq!(polish_language(&settings, "Tôi đi học", false), "vi");
        assert_eq!(polish_language(&settings, "OK", true), "vi");

        settings.primary_lang = "vi".into();
        settings.secondary_lang = "ja".into();
        assert_eq!(polish_language(&settings, "Hello team", false), "en");
        assert_eq!(polish_language(&settings, "こんにちは", false), "ja");
    }
}
