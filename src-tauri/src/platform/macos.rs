#![allow(unsafe_op_in_unsafe_fn)]
//! macOS implementation. Reading the selection and the global mouse tap both
//! need the Accessibility permission (System Settings → Privacy & Security).
//!
//! Reading the screen (OCR through the Vision framework) needs the Screen
//! Recording permission.
//!
//! Overlay windows are shown with `orderFrontRegardless` and configured to
//! join all Spaces without hiding on deactivate, so showing the icon or card
//! does not steal focus from the active app.

use std::ffi::{c_char, c_void, CStr};
use std::ptr;
use std::sync::atomic::{AtomicU16, AtomicU32, AtomicUsize, Ordering};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use accessibility_sys::{
    kAXBoundsForRangeParameterizedAttribute, kAXErrorSuccess, kAXFocusedUIElementAttribute,
    kAXParentAttribute, kAXRangeForPositionParameterizedAttribute, kAXRoleAttribute,
    kAXSelectedTextAttribute, kAXSelectedTextRangeAttribute, kAXSubroleAttribute,
    kAXTrustedCheckOptionPrompt, kAXValueAttribute, kAXValueTypeCFRange, kAXValueTypeCGPoint,
    kAXValueTypeCGRect, AXIsProcessTrustedWithOptions, AXUIElementCopyAttributeValue,
    AXUIElementCopyElementAtPosition, AXUIElementCopyParameterizedAttributeValue,
    AXUIElementCreateApplication, AXUIElementCreateSystemWide, AXUIElementRef,
    AXUIElementSetAttributeValue, AXValueCreate, AXValueGetValue, AXValueRef,
};
use core_foundation::array::{CFArray, CFArrayGetCount, CFArrayGetValueAtIndex, CFArrayRef};
use core_foundation::base::{CFGetTypeID, CFRange, CFRelease, CFType, CFTypeRef, TCFType};
use core_foundation::data::{CFDataGetBytePtr, CFDataGetLength, CFDataRef};
use core_foundation::dictionary::{CFDictionaryGetValue, CFDictionaryRef};
use core_foundation::number::{kCFNumberSInt32Type, CFNumberGetValue, CFNumberRef};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::runloop::{kCFRunLoopCommonModes, CFRunLoop};
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::event::{
    CallbackResult, CGEvent, CGEventFlags, CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement,
    CGEventType,
};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::{CGPoint, CGRect, CGSize};

use objc2::encode::{Encode, Encoding, RefEncode};
use objc2::rc::autoreleasepool;
use objc2::runtime::AnyObject;
use objc2::{class, msg_send, sel};

use super::{Copied, MouseEvent, Rect, Selection};

mod live_audio;
mod screen_capture;

/// Per-display geometry in CoreGraphics global logical points (origin at top-left
/// of the primary display, Y downward) and its Retina backing scale factor.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct ScreenInfo {
    pub frame: Rect,
    pub visible: Rect,
    pub scale: f64,
}

fn appkit_to_cg(appkit: VisionRect, primary_height: f64) -> Rect {
    Rect {
        left: appkit.x.round() as i32,
        top: (primary_height - (appkit.y + appkit.height)).round() as i32,
        right: (appkit.x + appkit.width).round() as i32,
        bottom: (primary_height - appkit.y).round() as i32,
    }
}

fn all_screens() -> Vec<ScreenInfo> {
    autoreleasepool(|_| unsafe {
        let screens: *mut AnyObject = msg_send![class!(NSScreen), screens];
        if screens.is_null() {
            return Vec::new();
        }
        let count: usize = msg_send![screens, count];
        if count == 0 {
            return Vec::new();
        }
        let primary: *mut AnyObject = msg_send![screens, objectAtIndex: 0usize];
        let primary_frame: VisionRect = msg_send![primary, frame];
        let primary_height = primary_frame.height;
        let mut out = Vec::with_capacity(count);
        for index in 0..count {
            let screen: *mut AnyObject = msg_send![screens, objectAtIndex: index];
            let frame: VisionRect = msg_send![screen, frame];
            let visible: VisionRect = msg_send![screen, visibleFrame];
            let scale: f64 = msg_send![screen, backingScaleFactor];
            out.push(ScreenInfo {
                frame: appkit_to_cg(frame, primary_height),
                visible: appkit_to_cg(visible, primary_height),
                scale: if scale.is_finite() && scale >= 1.0 { scale } else { 1.0 },
            });
        }
        out
    })
}

fn pick_screen_for_point(screens: &[ScreenInfo], x: i32, y: i32) -> Option<ScreenInfo> {
    if screens.is_empty() {
        return None;
    }
    screens
        .iter()
        .copied()
        .find(|s| s.frame.contains(x, y))
        .or_else(|| {
            screens.iter().copied().min_by_key(|s| {
                let dx = if x < s.frame.left {
                    s.frame.left - x
                } else if x >= s.frame.right {
                    x - s.frame.right + 1
                } else {
                    0
                };
                let dy = if y < s.frame.top {
                    s.frame.top - y
                } else if y >= s.frame.bottom {
                    y - s.frame.bottom + 1
                } else {
                    0
                };
                (dx as i64) * (dx as i64) + (dy as i64) * (dy as i64)
            })
        })
}

fn intersection_area(a: Rect, b: Rect) -> i64 {
    let w = (a.right.min(b.right) - a.left.max(b.left)).max(0) as i64;
    let h = (a.bottom.min(b.bottom) - a.top.max(b.top)).max(0) as i64;
    w * h
}

fn pick_screen_for_rect(screens: &[ScreenInfo], rect: Rect) -> Option<ScreenInfo> {
    if screens.is_empty() {
        return None;
    }
    screens
        .iter()
        .copied()
        .max_by_key(|s| intersection_area(s.frame, rect))
        .filter(|s| intersection_area(s.frame, rect) > 0)
        .or_else(|| {
            let cx = rect.left + (rect.right - rect.left) / 2;
            let cy = rect.top + (rect.bottom - rect.top) / 2;
            pick_screen_for_point(screens, cx, cy)
        })
}

pub(super) fn scale_for_rect(rect: Rect) -> f64 {
    let screens = all_screens();
    pick_screen_for_rect(&screens, rect).map(|s| s.scale).unwrap_or(1.0)
}

pub fn monitor_at(_app: &tauri::AppHandle, x: i32, y: i32) -> (Rect, f64) {
    let screens = all_screens();
    match pick_screen_for_point(&screens, x, y) {
        Some(screen) => (screen.visible, screen.scale),
        None => (Rect { left: 0, top: 0, right: 1440, bottom: 900 }, 1.0),
    }
}

pub fn monitor_full_at(_app: &tauri::AppHandle, x: i32, y: i32) -> Option<(Rect, f64)> {
    let screens = all_screens();
    pick_screen_for_point(&screens, x, y).map(|s| (s.frame, s.scale))
}

pub fn set_window_bounds(window: &tauri::WebviewWindow, rect: Rect) {
    let w = (rect.right - rect.left).max(1) as f64;
    let h = (rect.bottom - rect.top).max(1) as f64;
    let _ = window.set_size(tauri::LogicalSize::new(w, h));
    let _ = window.set_position(tauri::LogicalPosition::new(rect.left as f64, rect.top as f64));
}

pub fn set_window_pos(window: &tauri::WebviewWindow, x: i32, y: i32) {
    let _ = window.set_position(tauri::LogicalPosition::new(x as f64, y as f64));
}

pub fn window_bounds(window: &tauri::WebviewWindow) -> Option<Rect> {
    let scale = window.scale_factor().ok().filter(|s| s.is_finite() && *s > 0.0).unwrap_or(1.0);
    let pos = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.outer_size().ok()?.to_logical::<f64>(scale);
    Some(Rect {
        left: pos.x.round() as i32,
        top: pos.y.round() as i32,
        right: (pos.x + size.width).round() as i32,
        bottom: (pos.y + size.height).round() as i32,
    })
}

pub fn screen_access_check() -> anyhow::Result<()> {
    screen_access()
}

pub fn permissions() -> super::Permissions {
    super::Permissions {
        accessibility: accessibility_granted(false),
        input_monitoring: unsafe { CGPreflightListenEventAccess() },
        screen_recording: unsafe { CGPreflightScreenCaptureAccess() },
        speech_recognition: live_audio::speech_authorized(),
    }
}

pub fn open_privacy_settings(kind: &str) {
    let pane = match kind {
        "accessibility" => "Privacy_Accessibility",
        "input_monitoring" => "Privacy_ListenEvent",
        "screen_recording" => "Privacy_ScreenCapture",
        "speech_recognition" => "Privacy_SpeechRecognition",
        _ => "Privacy",
    };
    let url = format!("x-apple.systempreferences:com.apple.preference.security?{pane}");
    let _ = std::process::Command::new("open").arg(url).spawn();
}

// ---------------------------------------------------------------- selection

unsafe fn copy_attribute(element: AXUIElementRef, name: &'static str) -> Option<CFTypeRef> {
    let mut value: CFTypeRef = ptr::null();
    let attribute = CFString::from_static_string(name);
    let status = AXUIElementCopyAttributeValue(element, attribute.as_concrete_TypeRef(), &mut value);
    (status == kAXErrorSuccess && !value.is_null()).then_some(value)
}

unsafe fn copy_string_attribute(element: AXUIElementRef, name: &'static str) -> Option<String> {
    let value = copy_attribute(element, name)?;
    let text = (CFGetTypeID(value) == CFString::type_id())
        .then(|| CFString::wrap_under_get_rule(value as CFStringRef).to_string());
    CFRelease(value);
    text
}

fn is_secure_subrole(subrole: Option<&str>) -> bool {
    matches!(subrole, Some("AXSecureTextField"))
}

unsafe fn is_secure_field(element: AXUIElementRef) -> bool {
    let subrole = copy_string_attribute(element, kAXSubroleAttribute);
    is_secure_subrole(subrole.as_deref())
}

fn is_text_ax_role(role: Option<&str>, subrole: Option<&str>) -> bool {
    if is_secure_subrole(subrole) {
        return false;
    }
    matches!(
        role,
        Some(
            "AXTextField"
                | "AXTextArea"
                | "AXStaticText"
                | "AXWebArea"
                | "AXHeading"
                | "AXLink"
                | "AXParagraph"
                | "AXTextMarker"
        )
    )
}

fn enable_frontmost_manual_accessibility() {
    let pid = foreground_handle() as i32;
    if pid <= 0 || pid == std::process::id() as i32 {
        return;
    }
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if !app.is_null() {
            let attr = CFString::from_static_string("AXManualAccessibility");
            let val = CFBoolean::true_value();
            let _ = AXUIElementSetAttributeValue(app, attr.as_concrete_TypeRef(), val.as_CFTypeRef());
            CFRelease(app as CFTypeRef);
        }
    }
}

/// Reads the selected text of the focused UI element through the
/// Accessibility API, with its on-screen bounds when the app provides them.
/// Skips `AXSecureTextField`, enables `AXManualAccessibility` for Chromium/Electron,
/// and walks up to 6 parent elements when needed.
pub fn selection_via_accessibility() -> Option<Selection> {
    if !accessibility_granted(false) {
        return None;
    }
    enable_frontmost_manual_accessibility();
    unsafe {
        let system = AXUIElementCreateSystemWide();
        let focused = copy_attribute(system, kAXFocusedUIElementAttribute);
        CFRelease(system as CFTypeRef);
        let focused = focused?;
        let mut current = focused as AXUIElementRef;
        if is_secure_field(current) {
            CFRelease(current as CFTypeRef);
            return None;
        }

        let mut found: Option<Selection> = None;
        for _ in 0..7 {
            if is_secure_field(current) {
                break;
            }
            if let Some(raw_text) = copy_string_attribute(current, kAXSelectedTextAttribute) {
                if !crate::text::clean(&raw_text).is_empty() {
                    let mut rect = None;
                    let mut context = None;
                    if let Some(range) = copy_attribute(current, kAXSelectedTextRangeAttribute) {
                        rect = bounds_for_value(current, range);
                        let words = raw_text.split_whitespace().count();
                        if (1..=4).contains(&words) {
                            if let Some(r) = range_of(range) {
                                context = sentence_in_value(current, r.location)
                                    .filter(|s| s.trim() != raw_text.trim());
                            }
                        }
                        CFRelease(range);
                    }
                    found = super::non_empty_selection(raw_text, rect, context);
                    break;
                }
            }
            let Some(parent) = copy_attribute(current, kAXParentAttribute) else {
                break;
            };
            CFRelease(current as CFTypeRef);
            current = parent as AXUIElementRef;
        }
        CFRelease(current as CFTypeRef);
        found
    }
}

/// Screen bounds of an AXValue holding a CFRange of `element`'s text.
unsafe fn bounds_for_value(element: AXUIElementRef, range: CFTypeRef) -> Option<Rect> {
    let mut bounds: CFTypeRef = ptr::null();
    let attribute = CFString::from_static_string(kAXBoundsForRangeParameterizedAttribute);
    let status = AXUIElementCopyParameterizedAttributeValue(element, attribute.as_concrete_TypeRef(), range, &mut bounds);
    if status != kAXErrorSuccess || bounds.is_null() {
        return None;
    }
    let mut cg = CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(0.0, 0.0));
    let read = AXValueGetValue(bounds as AXValueRef, kAXValueTypeCGRect, &mut cg as *mut CGRect as *mut c_void);
    CFRelease(bounds);
    (read && cg.size.width > 0.0 && cg.size.height > 0.0).then(|| Rect {
        left: cg.origin.x.round() as i32,
        top: cg.origin.y.round() as i32,
        right: (cg.origin.x + cg.size.width).round() as i32,
        bottom: (cg.origin.y + cg.size.height).round() as i32,
    })
}

unsafe fn range_of(value: CFTypeRef) -> Option<CFRange> {
    let mut range = CFRange { location: 0, length: 0 };
    AXValueGetValue(value as AXValueRef, kAXValueTypeCFRange, &mut range as *mut CFRange as *mut c_void).then_some(range)
}

/// Longest text read from one element; bigger documents are skipped.
const MAX_VALUE_CHARS: usize = 200_000;

/// The element's whole text (AXValue), when it is a string of sensible size.
unsafe fn value_text(element: AXUIElementRef) -> Option<String> {
    // Never read password fields.
    if is_secure_field(element) {
        return None;
    }
    let value = copy_attribute(element, kAXValueAttribute)?;
    let text = (CFGetTypeID(value) == CFString::type_id())
        .then(|| CFString::wrap_under_get_rule(value as CFStringRef))
        // Check the size before copying the text out.
        .filter(|s| (s.char_len() as usize) <= MAX_VALUE_CHARS)
        .map(|s| s.to_string());
    CFRelease(value);
    text
}

/// Accessibility ranges count UTF-16 units; the sentence code counts chars.
fn utf16_to_char_offset(text: &str, utf16: usize) -> usize {
    let mut units = 0;
    for (index, c) in text.chars().enumerate() {
        if units >= utf16 {
            return index;
        }
        units += c.len_utf16();
    }
    text.chars().count()
}

/// The sentence of the element's text around a UTF-16 position.
unsafe fn sentence_in_value(element: AXUIElementRef, location: isize) -> Option<String> {
    sentence_in_text(&value_text(element)?, location)
}

fn sentence_in_text(text: &str, location: isize) -> Option<String> {
    let offset = utf16_to_char_offset(text, location.max(0) as usize);
    let paragraph_start = text.chars().take(offset).collect::<Vec<_>>().iter().rposition(|c| *c == '\n').map_or(0, |i| i + 1);
    let paragraph: String = text.chars().skip(paragraph_start).take_while(|c| *c != '\n').collect();
    crate::sentence::around(&paragraph, offset - paragraph_start)
}

/// The word of `text` around a char offset.
fn word_around(text: &str, offset: usize) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let is_word = |c: char| c.is_alphanumeric() || c == '\'' || c == '-';
    if offset >= chars.len() || !is_word(chars[offset]) {
        return None;
    }
    let start = (0..offset).rev().take_while(|&i| is_word(chars[i])).last().unwrap_or(offset);
    let end = (offset..chars.len()).take_while(|&i| is_word(chars[i])).last().unwrap_or(offset) + 1;
    let word: String = chars[start..end].iter().collect();
    let word = word.trim_matches(|c: char| !c.is_alphanumeric()).to_string();
    (!word.is_empty()).then_some(word)
}

/// The element under a screen point (pixels) and the text position under it.
unsafe fn text_at_point(x: i32, y: i32) -> Option<(AXUIElementRef, CFRange)> {
    let (px, py) = (x as f64, y as f64);
    let system = AXUIElementCreateSystemWide();
    let mut element: AXUIElementRef = ptr::null_mut();
    let status = AXUIElementCopyElementAtPosition(system, px as f32, py as f32, &mut element);
    CFRelease(system as CFTypeRef);
    if status != kAXErrorSuccess || element.is_null() {
        return None;
    }
    let point = CGPoint::new(px, py);
    let value = AXValueCreate(kAXValueTypeCGPoint, &point as *const CGPoint as *const c_void);
    let mut found: CFTypeRef = ptr::null();
    let attribute = CFString::from_static_string(kAXRangeForPositionParameterizedAttribute);
    let status = AXUIElementCopyParameterizedAttributeValue(element, attribute.as_concrete_TypeRef(), value as CFTypeRef, &mut found);
    CFRelease(value as CFTypeRef);
    if status != kAXErrorSuccess || found.is_null() {
        CFRelease(element as CFTypeRef);
        return None;
    }
    let range = range_of(found);
    CFRelease(found);
    match range {
        Some(range) => Some((element, range)),
        None => {
            CFRelease(element as CFTypeRef);
            None
        }
    }
}

/// Bounds of one character, to check the pointer is really over text.
unsafe fn char_bounds(element: AXUIElementRef, location: isize) -> Option<Rect> {
    let range = CFRange { location, length: 1 };
    let value = AXValueCreate(kAXValueTypeCFRange, &range as *const CFRange as *const c_void);
    let rect = bounds_for_value(element, value as CFTypeRef);
    CFRelease(value as CFTypeRef);
    rect
}

/// A rectangle a few pixels around the pointer, for placing the card.
fn pointer_rect(x: i32, y: i32) -> Rect {
    Rect { left: x, top: y - 10, right: x, bottom: y + 12 }
}

/// Shared by word_at and sentence_at: reads the text under the pointer.
fn read_at(x: i32, y: i32, sentence: bool) -> Option<Selection> {
    unsafe {
        let (element, range) = text_at_point(x, y)?;
        let near = char_bounds(element, range.location).is_some_and(|r| r.left - 4 <= x && x <= r.right + 4 && r.top - 4 <= y && y <= r.bottom + 4);
        let found = near
            .then(|| value_text(element))
            .flatten()
            .and_then(|text| {
                let offset = utf16_to_char_offset(&text, range.location.max(0) as usize);
                if sentence {
                    sentence_in_text(&text, range.location)
                } else {
                    word_around(&text, offset)
                }
            });
        let rect = char_bounds(element, range.location).map(|r| Rect { left: x, right: x, ..r });
        CFRelease(element as CFTypeRef);
        let text = found?.trim().to_string();
        (!text.is_empty()).then(|| Selection { text, rect: rect.or(Some(pointer_rect(x, y))), context: None })
    }
}

const KEY_C: u16 = 8;
static KEYCODE_C: AtomicU16 = AtomicU16::new(KEY_C);
static KEYCODE_V: AtomicU16 = AtomicU16::new(KEY_V);

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn TISCopyCurrentKeyboardLayoutInputSource() -> *mut c_void;
    fn TISGetInputSourceProperty(source: *mut c_void, property_key: CFStringRef) -> *const c_void;
    static kTISPropertyUnicodeKeyLayoutData: CFStringRef;
    fn LMGetKbdType() -> u8;
    fn UCKeyTranslate(
        key_layout_ptr: *const c_void,
        virtual_key_code: u16,
        key_action: u16,
        modifier_key_state: u32,
        keyboard_type: u32,
        key_translate_options: u32,
        dead_key_state: *mut u32,
        max_string_length: usize,
        actual_string_length: *mut usize,
        unicode_string: *mut u16,
    ) -> i32;
}

unsafe fn lookup_keycode_on_main(target: char) -> Option<u16> {
    let is_main: bool = msg_send![class!(NSThread), isMainThread];
    if !is_main {
        return None;
    }
    let source = TISCopyCurrentKeyboardLayoutInputSource();
    if source.is_null() {
        return None;
    }
    let data_ref = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) as CFDataRef;
    let found = if !data_ref.is_null() {
        let layout_ptr = CFDataGetBytePtr(data_ref) as *const c_void;
        let kbd_type = LMGetKbdType() as u32;
        let target_lower = target.to_ascii_lowercase() as u16;
        let mut matched = None;
        for keycode in 0u16..128 {
            let mut dead_key_state: u32 = 0;
            let mut actual_len: usize = 0;
            let mut chars = [0u16; 4];
            let status = UCKeyTranslate(layout_ptr, keycode, 3, 0, kbd_type, 1, &mut dead_key_state, chars.len(), &mut actual_len, chars.as_mut_ptr());
            if status == 0 && actual_len == 1 && (chars[0] as u8 as char).to_ascii_lowercase() as u16 == target_lower {
                matched = Some(keycode);
                break;
            }
        }
        matched
    } else {
        None
    };
    CFRelease(source as CFTypeRef);
    found
}

fn refresh_keycodes_on_main_thread() {
    unsafe {
        if let Some(c) = lookup_keycode_on_main('c') {
            KEYCODE_C.store(c, Ordering::Relaxed);
        }
        if let Some(v) = lookup_keycode_on_main('v') {
            KEYCODE_V.store(v, Ordering::Relaxed);
        }
    }
}

fn wait_for_modifiers_released() {
    const COMBINED_SESSION_STATE: i32 = 0;
    const HELD_MASK: u64 = (1 << 17) | (1 << 18) | (1 << 19);
    let deadline = Instant::now() + Duration::from_millis(250);
    while Instant::now() < deadline {
        let flags = unsafe { CGEventSourceFlagsState(COMBINED_SESSION_STATE) };
        if flags & HELD_MASK == 0 {
            break;
        }
        std::thread::sleep(Duration::from_millis(12));
    }
}

/// Fallback: press Cmd+C, read the clipboard (including HTML before restoring),
/// then restore its previous text.
pub fn selection_via_copy() -> Option<Copied> {
    if !accessibility_granted(false) {
        return None;
    }
    wait_for_modifiers_released();
    let mut clipboard = arboard::Clipboard::new().ok()?;
    let concealed_before = clipboard_concealed();
    let (saved, saved_html, saved_image) = if concealed_before {
        // Never snapshot and restore concealed pasteboard entries without ConcealedType.
        (None, None, None)
    } else {
        let saved = clipboard.get_text().ok();
        let saved_html = clipboard_html();
        let saved_image = if saved.is_none() { clipboard.get_image().ok() } else { None };
        (saved, saved_html, saved_image)
    };
    let before = clipboard_change();

    let source = CGEventSource::new(CGEventSourceStateID::Private).ok()?;
    let keycode = KEYCODE_C.load(Ordering::Relaxed);
    for down in [true, false] {
        let event = CGEvent::new_keyboard_event(source.clone(), keycode, down).ok()?;
        event.set_flags(CGEventFlags::CGEventFlagCommand);
        event.post(CGEventTapLocation::HID);
    }

    let deadline = Instant::now() + Duration::from_millis(500);
    let mut text = None;
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
        if clipboard_change() == before { continue; }
        if clipboard_concealed() {
            text = None;
            break;
        }
        if let Ok(copied) = clipboard.get_text() {
            if !copied.is_empty() {
                text = Some(copied);
                break;
            }
        }
    }
    let text = text.filter(|t| !t.trim().is_empty());
    let html = text.as_ref().and_then(|_| clipboard_html());
    if let Some(previous) = saved {
        let restored = saved_html
            .as_deref()
            .is_some_and(|html| set_clipboard_html(html, &previous).is_ok());
        if !restored {
            let _ = clipboard.set_text(previous);
        }
    } else if let Some(image) = saved_image {
        let _ = clipboard.set_image(image);
    }
    text.map(|text| Copied { text, html })
}

// ------------------------------------------------------------------ cursor

pub fn cursor_pos() -> (i32, i32) {
    CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .and_then(CGEvent::new)
        .map(|event| {
            let point = event.location();
            (point.x.round() as i32, point.y.round() as i32)
        })
        .unwrap_or((0, 0))
}

static CURSOR_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

/// Checks whether the pointer is over a text area: tries global cursor I-beam
/// first and falls back to Accessibility hit-testing (`AXRole`/`AXSubrole`) for
/// modern macOS where `currentSystemCursor` returns a 1×1 placeholder.
pub fn cursor_is_text() -> bool {
    let ibeam = if unsafe { msg_send![class!(NSThread), isMainThread] } {
        system_cursor_is_ibeam()
    } else if let Some(app) = CURSOR_APP.get() {
        let position = cursor_pos();
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        if app
            .run_on_main_thread(move || {
                let matched = cursor_pos() == position && system_cursor_is_ibeam();
                let _ = tx.send(matched);
            })
            .is_ok()
        {
            rx.recv_timeout(Duration::from_millis(100)).unwrap_or(false) && cursor_pos() == position
        } else {
            false
        }
    } else {
        false
    };
    if ibeam {
        return true;
    }
    ax_element_at_cursor_is_text()
}

fn ax_element_at_cursor_is_text() -> bool {
    if !accessibility_granted(false) {
        return false;
    }
    let (x, y) = cursor_pos();
    unsafe {
        let system = AXUIElementCreateSystemWide();
        let mut element: AXUIElementRef = ptr::null_mut();
        let status = AXUIElementCopyElementAtPosition(system, x as f32, y as f32, &mut element);
        CFRelease(system as CFTypeRef);
        if status != kAXErrorSuccess || element.is_null() {
            return false;
        }
        let role = copy_string_attribute(element, kAXRoleAttribute);
        let subrole = copy_string_attribute(element, kAXSubroleAttribute);
        let is_text = is_text_ax_role(role.as_deref(), subrole.as_deref());
        CFRelease(element as CFTypeRef);
        is_text
    }
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq)]
struct CursorPoint { x: f64, y: f64 }

unsafe impl Encode for CursorPoint {
    const ENCODING: Encoding = Encoding::Struct("CGPoint", &[Encoding::Double, Encoding::Double]);
}

fn system_cursor_is_ibeam() -> bool {
    autoreleasepool(|_| unsafe {
        let supported: bool = msg_send![class!(NSCursor), respondsToSelector: sel!(currentSystemCursor)];
        if !supported { return false; }
        // Public AppKit API, deprecated but still the only global NSCursor
        // query. Modern macOS may return a 1x1 placeholder: reject it.
        let current: *mut AnyObject = msg_send![class!(NSCursor), currentSystemCursor];
        if current.is_null() { return false; }
        let standard: *mut AnyObject = msg_send![class!(NSCursor), IBeamCursor];
        if standard.is_null() { return false; }
        let current_hotspot: CursorPoint = msg_send![current, hotSpot];
        let standard_hotspot: CursorPoint = msg_send![standard, hotSpot];
        if current_hotspot != standard_hotspot { return false; }
        let image: *mut AnyObject = msg_send![current, image];
        let reference: *mut AnyObject = msg_send![standard, image];
        if image.is_null() || reference.is_null() { return false; }
        let data: *mut AnyObject = msg_send![image, TIFFRepresentation];
        let expected: *mut AnyObject = msg_send![reference, TIFFRepresentation];
        if data.is_null() || expected.is_null() { return false; }
        let bitmap: *mut AnyObject = msg_send![class!(NSBitmapImageRep), imageRepWithData: data];
        if bitmap.is_null() { return false; }
        let width: isize = msg_send![bitmap, pixelsWide];
        let height: isize = msg_send![bitmap, pixelsHigh];
        if !(2..=512).contains(&width) || !(2..=512).contains(&height) { return false; }
        // Exact image + hotspot equality avoids guessing from a narrow shape.
        let equal: bool = msg_send![data, isEqualToData: expected];
        equal
    })
}

pub fn double_click_ms() -> u64 {
    autoreleasepool(|_| unsafe {
        let seconds: f64 = msg_send![class!(NSEvent), doubleClickInterval];
        if seconds.is_finite() && seconds > 0.0 {
            ((seconds * 1000.0).round() as u64).clamp(150, 1500)
        } else {
            500
        }
    })
}

/// Name of the application in front, lower-case, for example "safari".
/// Prefers `NSWorkspace.frontmostApplication` so full-screen apps and Finder
/// are identified accurately, then falls back to `front_window()`.
pub fn foreground_app() -> Option<String> {
    if foreground_handle() == std::process::id() as isize {
        return std::env::current_exe()
            .ok()
            .and_then(|path| path.file_name().map(|name| name.to_string_lossy().to_lowercase()));
    }
    let from_workspace = autoreleasepool(|_| unsafe {
        let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
        if workspace.is_null() {
            return None;
        }
        let front: *mut AnyObject = msg_send![workspace, frontmostApplication];
        if front.is_null() {
            return None;
        }
        let name_obj: *mut AnyObject = msg_send![front, localizedName];
        if !name_obj.is_null() {
            let utf8: *const c_char = msg_send![name_obj, UTF8String];
            if !utf8.is_null() {
                let s = CStr::from_ptr(utf8).to_string_lossy().trim().to_lowercase();
                if !s.is_empty() {
                    return Some(s);
                }
            }
        }
        let url: *mut AnyObject = msg_send![front, executableURL];
        if !url.is_null() {
            let comp: *mut AnyObject = msg_send![url, lastPathComponent];
            if !comp.is_null() {
                let utf8: *const c_char = msg_send![comp, UTF8String];
                if !utf8.is_null() {
                    let s = CStr::from_ptr(utf8).to_string_lossy().trim().to_lowercase();
                    if !s.is_empty() {
                        return Some(s);
                    }
                }
            }
        }
        None
    });
    from_workspace.or_else(|| front_window().map(|(name, _)| name).filter(|name| !name.is_empty()))
}

// -------------------------------------------------------------- mouse hook

/// True when the app may use the Accessibility API. With `prompt`, macOS
/// shows its dialog pointing the user to System Settings.
fn accessibility_granted(prompt: bool) -> bool {
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let value = if prompt { CFBoolean::true_value() } else { CFBoolean::false_value() };
        let options = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), value.as_CFType())]);
        AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef())
    }
}

/// Listens to mouse buttons and the wheel with a listen-only event tap.
/// Waits for Accessibility and Input Monitoring permissions and retries if
/// `CGEventTap::new` fails, so granting permission needs no restart.
pub fn start_mouse_hook(tx: Sender<MouseEvent>) {
    std::thread::spawn(move || {
        if !accessibility_granted(true) {
            crate::log("mouse tap: waiting for the Accessibility permission");
        }
        if unsafe { !CGPreflightListenEventAccess() } {
            crate::log("mouse tap: requesting Input Monitoring permission");
            unsafe {
                let _ = CGRequestListenEventAccess();
            }
        }
        loop {
            while !accessibility_granted(false) || unsafe { !CGPreflightListenEventAccess() } {
                std::thread::sleep(Duration::from_secs(2));
            }
            let tx_cb = tx.clone();
            let tap = CGEventTap::new(
                CGEventTapLocation::HID,
                CGEventTapPlacement::HeadInsertEventTap,
                CGEventTapOptions::ListenOnly,
                vec![
                    CGEventType::LeftMouseDown,
                    CGEventType::LeftMouseUp,
                    CGEventType::RightMouseDown,
                    CGEventType::ScrollWheel,
                ],
                move |_proxy, kind, event| {
                    let point = event.location();
                    let (x, y) = (point.x.round() as i32, point.y.round() as i32);
                    let mouse = match kind {
                        CGEventType::LeftMouseDown => Some(MouseEvent::LeftDown { x, y }),
                        CGEventType::LeftMouseUp => Some(MouseEvent::LeftUp { x, y }),
                        CGEventType::RightMouseDown => Some(MouseEvent::OtherDown { x, y }),
                        CGEventType::ScrollWheel => Some(MouseEvent::Wheel { x, y }),
                        _ => None,
                    };
                    if let Some(mouse) = mouse {
                        let _ = tx_cb.send(mouse);
                    }
                    CallbackResult::Keep
                },
            );
            match tap {
                Ok(tap) => unsafe {
                    if let Ok(source) = tap.mach_port().create_runloop_source(0) {
                        crate::log("mouse tap: active");
                        CFRunLoop::get_current().add_source(&source, kCFRunLoopCommonModes);
                        tap.enable();
                        CFRunLoop::run_current();
                        break;
                    }
                },
                Err(()) => {
                    crate::log("mouse tap: could not be created, retrying in 3s");
                    std::thread::sleep(Duration::from_secs(3));
                }
            }
        }
    });
}

// ----------------------------------------------------------------- overlay

unsafe extern "C" {
    fn object_getClass(obj: *mut AnyObject) -> *const objc2::runtime::AnyClass;
    fn object_setClass(obj: *mut AnyObject, cls: *const objc2::runtime::AnyClass) -> *const objc2::runtime::AnyClass;
}

unsafe extern "C-unwind" fn always_no(_this: *mut AnyObject, _sel: objc2::runtime::Sel) -> objc2::runtime::Bool {
    objc2::runtime::Bool::NO
}

unsafe fn make_non_activating(ns_window: *mut AnyObject) {
    use objc2::runtime::{AnyClass, Bool, ClassBuilder, Sel};
    use std::sync::OnceLock;
    static SUBCLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
    let cls = SUBCLASS.get_or_init(|| {
        let super_cls = object_getClass(ns_window).as_ref()?;
        let mut builder = ClassBuilder::new(c"SwipelateNonActivatingWindow", super_cls)?;
        builder.add_method(
            sel!(canBecomeKeyWindow),
            always_no as unsafe extern "C-unwind" fn(*mut AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(canBecomeMainWindow),
            always_no as unsafe extern "C-unwind" fn(*mut AnyObject, Sel) -> Bool,
        );
        Some(builder.register())
    });
    if let Some(sub) = cls {
        object_setClass(ns_window, *sub as *const AnyClass);
    }
    // NSWindowStyleMaskNonactivatingPanel (1 << 7)
    let mask: usize = msg_send![ns_window, styleMask];
    let _: () = msg_send![ns_window, setStyleMask: mask | (1usize << 7)];
}

pub fn prepare_overlay(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let _ = CURSOR_APP.set(window.app_handle().clone());
    let configured = window.clone();
    let _ = window.run_on_main_thread(move || {
        refresh_keycodes_on_main_thread();
        if let Ok(handle) = configured.ns_window() {
            if !handle.is_null() {
                const COLLECTION_BEHAVIOR: usize = (1 << 0) | (1 << 8);
                const FLOATING_LEVEL: isize = 3;
                unsafe {
                    let ns_window = handle as *mut AnyObject;
                    make_non_activating(ns_window);
                    let _: () = msg_send![ns_window, setHidesOnDeactivate: false];
                    let _: () = msg_send![ns_window, setCollectionBehavior: COLLECTION_BEHAVIOR];
                    let _: () = msg_send![ns_window, setLevel: FLOATING_LEVEL];
                }
            }
        }
    });
}

pub fn prepare_capture_overlay(window: &tauri::WebviewWindow) {
    let configured = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Ok(handle) = configured.ns_window() {
            if !handle.is_null() {
                const COLLECTION_BEHAVIOR: usize = (1 << 0) | (1 << 8);
                // NSPopUpMenuWindowLevel (101) covers Menu Bar (24) and Dock (20).
                const POPUP_MENU_LEVEL: isize = 101;
                unsafe {
                    let ns_window = handle as *mut AnyObject;
                    let _: () = msg_send![ns_window, setHidesOnDeactivate: false];
                    let _: () = msg_send![ns_window, setCollectionBehavior: COLLECTION_BEHAVIOR];
                    let _: () = msg_send![ns_window, setLevel: POPUP_MENU_LEVEL];
                }
            }
        }
    });
}

pub fn show_clipboard_window(window: &tauri::WebviewWindow) {
    let _ = window.show();
    let shown = window.clone();
    let _ = window.run_on_main_thread(move || {
        refresh_keycodes_on_main_thread();
        if let Ok(handle) = shown.ns_window() {
            if !handle.is_null() {
                const COLLECTION_BEHAVIOR: usize = (1 << 0) | (1 << 8);
                const FLOATING_LEVEL: isize = 3;
                unsafe {
                    let ns_window = handle as *mut AnyObject;
                    let _: () = msg_send![ns_window, setCollectionBehavior: COLLECTION_BEHAVIOR];
                    let _: () = msg_send![ns_window, setLevel: FLOATING_LEVEL];
                    let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                    if !app.is_null() {
                        let _: () = msg_send![app, activateIgnoringOtherApps: true];
                    }
                    let _: () = msg_send![ns_window, makeKeyAndOrderFront: ptr::null_mut::<AnyObject>()];
                }
            }
        }
    });
}

pub fn apply_main_vibrancy(window: &tauri::WebviewWindow) {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    let effects = EffectsBuilder::new()
        .effect(Effect::Sidebar)
        .state(EffectState::FollowsWindowActiveState)
        .build();
    let _ = window.set_effects(effects);
}

pub fn save_export_file(app: &tauri::AppHandle, filename: &str, content: &str) -> anyhow::Result<Option<String>> {
    let (tx, rx) = std::sync::mpsc::sync_channel::<Option<String>>(1);
    let suggested = filename.to_string();
    app.run_on_main_thread(move || {
        let chosen = autoreleasepool(|_| unsafe {
            let panel: *mut AnyObject = msg_send![class!(NSSavePanel), savePanel];
            if panel.is_null() {
                return None;
            }
            let name = CFString::new(&suggested);
            let _: () = msg_send![panel, setNameFieldStringValue: name.as_concrete_TypeRef() as *mut AnyObject];
            let _: () = msg_send![panel, setCanCreateDirectories: true];
            let response: isize = msg_send![panel, runModal];
            if response != 1 {
                return None;
            }
            let url: *mut AnyObject = msg_send![panel, URL];
            if url.is_null() {
                return None;
            }
            let path_obj: *mut AnyObject = msg_send![url, path];
            if path_obj.is_null() {
                return None;
            }
            let utf8: *const c_char = msg_send![path_obj, UTF8String];
            if utf8.is_null() {
                None
            } else {
                Some(CStr::from_ptr(utf8).to_string_lossy().into_owned())
            }
        });
        let _ = tx.send(chosen);
    })?;
    let Some(path) = rx.recv()? else {
        return Ok(None);
    };
    let mut bytes = Vec::with_capacity(content.len() + 3);
    if filename.ends_with(".csv") && !content.starts_with('\u{FEFF}') {
        bytes.extend_from_slice(b"\xEF\xBB\xBF");
    }
    bytes.extend_from_slice(content.as_bytes());
    std::fs::write(&path, bytes)?;
    Ok(Some(path))
}

// ----------------------------------------------------------------- services

static SERVICES_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

unsafe fn read_service_text(pboard: *mut AnyObject) -> Option<String> {
    if pboard.is_null() {
        return None;
    }
    for kind in ["public.utf8-plain-text", "NSStringPboardType"] {
        let cf_type = CFString::from_static_string(kind);
        let value: *mut AnyObject = msg_send![pboard, stringForType: cf_type.as_concrete_TypeRef() as *mut AnyObject];
        if !value.is_null() {
            let utf8: *const c_char = msg_send![value, UTF8String];
            if !utf8.is_null() {
                let s = CStr::from_ptr(utf8).to_string_lossy().trim().to_string();
                if !s.is_empty() {
                    return Some(s);
                }
            }
        }
    }
    None
}

unsafe extern "C-unwind" fn service_translate_text(
    _this: *mut AnyObject,
    _sel: objc2::runtime::Sel,
    pboard: *mut AnyObject,
    _user_data: *mut AnyObject,
    _error: *mut *mut AnyObject,
) {
    if let (Some(app), Some(text)) = (SERVICES_APP.get(), read_service_text(pboard)) {
        crate::popup::translate_text(app, text, None);
    }
}

unsafe extern "C-unwind" fn service_polish_text(
    _this: *mut AnyObject,
    _sel: objc2::runtime::Sel,
    pboard: *mut AnyObject,
    _user_data: *mut AnyObject,
    _error: *mut *mut AnyObject,
) {
    if let (Some(app), Some(text)) = (SERVICES_APP.get(), read_service_text(pboard)) {
        crate::popup::polish_text(app, text, None);
    }
}

pub fn register_services(app: &tauri::AppHandle) {
    let _ = SERVICES_APP.set(app.clone());
    let _ = app.run_on_main_thread(|| {
        use objc2::runtime::{AnyClass, ClassBuilder, Sel};
        use std::sync::OnceLock;
        static PROVIDER_CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        static PROVIDER_OBJ: OnceLock<usize> = OnceLock::new();
        let cls = PROVIDER_CLASS.get_or_init(|| {
            let mut builder = ClassBuilder::new(c"SwipelateServicesProvider", class!(NSObject))?;
            unsafe {
                builder.add_method(
                    sel!(translateText:userData:error:),
                    service_translate_text
                        as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut *mut AnyObject),
                );
                builder.add_method(
                    sel!(polishText:userData:error:),
                    service_polish_text
                        as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut *mut AnyObject),
                );
            }
            Some(builder.register())
        });
        if let Some(cls) = cls {
            let ptr = *PROVIDER_OBJ.get_or_init(|| unsafe {
                let obj: *mut AnyObject = msg_send![*cls, new];
                obj as usize
            });
            if ptr != 0 {
                unsafe {
                    let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                    if !ns_app.is_null() {
                        let _: () = msg_send![ns_app, setServicesProvider: ptr as *mut AnyObject];
                    }
                }
            }
        }
    });
}

pub fn show_overlay(window: &tauri::WebviewWindow) {
    show_passive(window);
}

pub fn hide_overlay(window: &tauri::WebviewWindow) {
    let _ = window.hide();
    let hidden = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Ok(handle) = hidden.ns_window() {
            if !handle.is_null() {
                unsafe {
                    let _: () = msg_send![handle as *mut AnyObject, orderOut: ptr::null_mut::<AnyObject>()];
                }
            }
        }
    });
}

// ------------------------------------------------------------------ screen

#[repr(C)]
struct CGImageOpaque {
    _private: [u8; 0],
}

unsafe impl RefEncode for CGImageOpaque {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGImage", &[]));
}

/// `CGRect` as Objective-C methods return it.
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct VisionRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

unsafe impl Encode for VisionRect {
    const ENCODING: Encoding = Encoding::Struct(
        "CGRect",
        &[
            Encoding::Struct("CGPoint", &[Encoding::Double, Encoding::Double]),
            Encoding::Struct("CGSize", &[Encoding::Double, Encoding::Double]),
        ],
    );
}

const WINDOWS_ON_SCREEN: u32 = 1 << 0;
const WINDOWS_BELOW: u32 = 1 << 2;
const WINDOWS_NO_DESKTOP: u32 = 1 << 4;
const CG_IMAGE_ALPHA_PREMULTIPLIED_FIRST: u32 = 2;
const CG_BITMAP_BYTE_ORDER_32_LITTLE: u32 = 2 << 12;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGWindowListCreateImage(bounds: CGRect, list: u32, window: u32, image: u32) -> *mut CGImageOpaque;
    fn CGWindowListCopyWindowInfo(list: u32, window: u32) -> CFArrayRef;
    fn CGImageGetWidth(image: *mut CGImageOpaque) -> usize;
    fn CGImageGetHeight(image: *mut CGImageOpaque) -> usize;
    fn CGImageGetBytesPerRow(image: *mut CGImageOpaque) -> usize;
    fn CGImageGetDataProvider(image: *mut CGImageOpaque) -> *mut c_void;
    fn CGDataProviderCopyData(provider: *mut c_void) -> CFDataRef;
    fn CGImageRelease(image: *mut CGImageOpaque);
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: *mut c_void,
        bitmap_info: u32,
    ) -> *mut c_void;
    fn CGContextDrawImage(context: *mut c_void, rect: CGRect, image: *mut CGImageOpaque);
    fn CGContextRelease(context: *mut c_void);
    fn CGBitmapContextCreateImage(context: *mut c_void) -> *mut CGImageOpaque;
    fn CGContextSetRGBFillColor(context: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextFillRect(context: *mut c_void, rect: CGRect);
    fn CGRectMakeWithDictionaryRepresentation(dictionary: CFDictionaryRef, rect: *mut CGRect) -> bool;
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGPreflightListenEventAccess() -> bool;
    fn CGRequestListenEventAccess() -> bool;
    static kCGWindowLayer: CFStringRef;
    static kCGWindowOwnerPID: CFStringRef;
    static kCGWindowOwnerName: CFStringRef;
    static kCGWindowBounds: CFStringRef;
}

#[link(name = "Vision", kind = "framework")]
unsafe extern "C" {}

/// Window number of the live overlay while it must stay out of captures.
static HIDDEN_FROM_CAPTURE: AtomicU32 = AtomicU32::new(0);
/// Raw `NSWindow*` of the live overlay currently excluded from capture (0 when inactive).
static EXCLUDED_NS_WINDOW: AtomicUsize = AtomicUsize::new(0);

fn should_refresh_hidden_capture(excluded_ns_window: usize, handle: usize) -> bool {
    excluded_ns_window != 0 && excluded_ns_window == handle
}

/// Reading the screen needs the Screen Recording permission. The first call
/// without it makes macOS show its dialog.
fn screen_access() -> anyhow::Result<()> {
    unsafe {
        if CGPreflightScreenCaptureAccess() {
            return Ok(());
        }
        CGRequestScreenCaptureAccess();
    }
    anyhow::bail!(
        "{}", crate::ui_format!("hãy cấp quyền Ghi màn hình (Screen Recording) cho Swipelate trong System Settings → Privacy & Security, rồi mở lại ứng dụng", "Allow Screen Recording for Swipelate in System Settings → Privacy & Security, then reopen the app"
    ))
}

/// A picture of a screen rectangle (CoreGraphics global logical points) and the
/// actual rectangle captured (which may be clipped to one display when a region
/// spans two monitors). Release the image with `CGImageRelease`.
unsafe fn screenshot(rect: Rect) -> anyhow::Result<(*mut CGImageOpaque, Rect)> {
    screenshot_scaled(rect, None)
}

unsafe fn screenshot_scaled(rect: Rect, max_dim: Option<usize>) -> anyhow::Result<(*mut CGImageOpaque, Rect)> {
    anyhow::ensure!(rect.right > rect.left && rect.bottom > rect.top, "{}", crate::ui_format!("vùng chọn rỗng", "empty selection"));
    screen_access()?;
    let bounds = CGRect::new(
        &CGPoint::new(rect.left as f64, rect.top as f64),
        &CGSize::new((rect.right - rect.left) as f64, (rect.bottom - rect.top) as f64),
    );
    let display_scale = scale_for_rect(rect);
    let exclude = EXCLUDED_NS_WINDOW.load(Ordering::Relaxed) != 0 || HIDDEN_FROM_CAPTURE.load(Ordering::Relaxed) != 0;
    if let Some(result) = screen_capture::capture(
        rect,
        VisionRect {
            x: bounds.origin.x,
            y: bounds.origin.y,
            width: bounds.size.width,
            height: bounds.size.height,
        },
        display_scale,
        exclude,
        max_dim,
    ) {
        return result;
    }
    // SCScreenshotManager is unavailable on macOS 11–13 only.
    let image = match HIDDEN_FROM_CAPTURE.load(Ordering::Relaxed) {
        0 if exclude => return Err(super::CaptureUnavailable.into()),
        0 => CGWindowListCreateImage(bounds, WINDOWS_ON_SCREEN, 0, 0),
        overlay => CGWindowListCreateImage(bounds, WINDOWS_BELOW, overlay, 0),
    };
    if image.is_null() {
        return Err(super::CaptureUnavailable.into());
    }
    Ok((image, rect))
}

fn offset_lines(mut lines: Vec<(Rect, String)>, requested: Rect, captured: Rect) -> Vec<(Rect, String)> {
    let dx = captured.left - requested.left;
    let dy = captured.top - requested.top;
    if dx != 0 || dy != 0 {
        for (box_rect, _) in &mut lines {
            box_rect.left += dx;
            box_rect.top += dy;
            box_rect.right += dx;
            box_rect.bottom += dy;
        }
    }
    lines
}

/// Reads the text in a screen rectangle, line by line, with each line's box
/// relative to the rectangle. The Vision framework reads Vietnamese itself,
/// so the separate Vietnamese recogniser is not used here.
pub fn ocr_lines(rect: Rect, _vietnamese: Option<&std::path::Path>) -> anyhow::Result<Vec<(Rect, String)>> {
    unsafe {
        let (image, captured) = screenshot(rect)?;
        let (width, height) = ((captured.right - captured.left) as f64, (captured.bottom - captured.top) as f64);
        let lines = recognise(image, width, height);
        CGImageRelease(image);
        lines.map(|lines| offset_lines(lines, rect, captured))
    }
}

unsafe fn prepare_small_ocr_image(image: *mut CGImageOpaque) -> Option<(*mut CGImageOpaque, f64, f64, f64, f64)> {
    let w = CGImageGetWidth(image);
    let h = CGImageGetHeight(image);
    if w == 0 || h == 0 || (w >= 160 && h >= 80) {
        return None;
    }
    let scale = (160.0 / w as f64).max(80.0 / h as f64).clamp(1.0, 3.0);
    let scaled_w = ((w as f64) * scale).round() as usize;
    let scaled_h = ((h as f64) * scale).round() as usize;
    let pad = 24usize;
    let canvas_w = scaled_w + pad * 2;
    let canvas_h = scaled_h + pad * 2;
    let space = CGColorSpaceCreateDeviceRGB();
    if space.is_null() {
        return None;
    }
    let bitmap_info = CG_IMAGE_ALPHA_PREMULTIPLIED_FIRST | CG_BITMAP_BYTE_ORDER_32_LITTLE;
    let ctx = CGBitmapContextCreate(ptr::null_mut(), canvas_w, canvas_h, 8, canvas_w * 4, space, bitmap_info);
    CGColorSpaceRelease(space);
    if ctx.is_null() {
        return None;
    }
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
    CGContextFillRect(ctx, CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(canvas_w as f64, canvas_h as f64)));
    CGContextDrawImage(
        ctx,
        CGRect::new(&CGPoint::new(pad as f64, pad as f64), &CGSize::new(scaled_w as f64, scaled_h as f64)),
        image,
    );
    let out = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    if out.is_null() {
        return None;
    }
    Some((
        out,
        pad as f64 / canvas_w as f64,
        pad as f64 / canvas_h as f64,
        scaled_w as f64 / canvas_w as f64,
        scaled_h as f64 / canvas_h as f64,
    ))
}

/// Reads the lines of text in a picture. Boxes are scaled to `width` × `height`.
unsafe fn recognise(image: *mut CGImageOpaque, width: f64, height: f64) -> anyhow::Result<Vec<(Rect, String)>> {
    let padded = prepare_small_ocr_image(image);
    let (target_image, pad_x, pad_y, content_w, content_h) = match padded {
        Some((img, px, py, cw, ch)) => (img, px, py, cw, ch),
        None => (image, 0.0, 0.0, 1.0, 1.0),
    };

    let result = autoreleasepool(|_| {
        let options: *mut AnyObject = msg_send![class!(NSDictionary), dictionary];
        let handler: *mut AnyObject = msg_send![class!(VNImageRequestHandler), alloc];
        let handler: *mut AnyObject = msg_send![handler, initWithCGImage: target_image, options: options];
        let request: *mut AnyObject = msg_send![class!(VNRecognizeTextRequest), new];
        let _: () = msg_send![request, setRecognitionLevel: 0usize];
        let _: () = msg_send![request, setUsesLanguageCorrection: true];
        let detects: bool = msg_send![request, respondsToSelector: sel!(setAutomaticallyDetectsLanguage:)];
        if detects {
            let _: () = msg_send![request, setAutomaticallyDetectsLanguage: true];
        } else {
            let langs: Vec<CFString> = ["vi-VN", "en-US", "zh-Hans", "ja-JP", "ko-KR", "fr-FR", "de-DE", "es-ES"]
                .iter()
                .map(|s| CFString::from_static_string(s))
                .collect();
            let lang_array = CFArray::from_CFTypes(&langs);
            let _: () = msg_send![request, setRecognitionLanguages: lang_array.as_concrete_TypeRef() as *mut AnyObject];
        }
        let requests = CFArray::from_CFTypes(&[CFType::wrap_under_get_rule(request as CFTypeRef)]);
        let mut error_ptr: *mut AnyObject = ptr::null_mut();
        let done: bool = msg_send![handler, performRequests: requests.as_concrete_TypeRef() as *mut AnyObject, error: &mut error_ptr];

        let outcome = if !done {
            let detail = if !error_ptr.is_null() {
                let desc: *mut AnyObject = msg_send![error_ptr, localizedDescription];
                let utf8: *const c_char = if desc.is_null() { ptr::null() } else { msg_send![desc, UTF8String] };
                if utf8.is_null() {
                    crate::ui_format!("Vision không đọc được ảnh", "Vision could not read the image")
                } else {
                    format!("Vision: {}", CStr::from_ptr(utf8).to_string_lossy())
                }
            } else {
                crate::ui_format!("Vision không đọc được ảnh", "Vision could not read the image")
            };
            Err(anyhow::anyhow!(detail))
        } else {
            let mut lines = Vec::new();
            let results: *mut AnyObject = msg_send![request, results];
            let count: usize = if results.is_null() { 0 } else { msg_send![results, count] };
            for index in 0..count {
                let observation: *mut AnyObject = msg_send![results, objectAtIndex: index];
                let candidates: *mut AnyObject = msg_send![observation, topCandidates: 1usize];
                let found: usize = if candidates.is_null() { 0 } else { msg_send![candidates, count] };
                if found == 0 {
                    continue;
                }
                let candidate: *mut AnyObject = msg_send![candidates, objectAtIndex: 0usize];
                let string: *mut AnyObject = msg_send![candidate, string];
                let utf8: *const c_char = if string.is_null() { ptr::null() } else { msg_send![string, UTF8String] };
                if utf8.is_null() {
                    continue;
                }
                let text = CStr::from_ptr(utf8).to_string_lossy().trim().to_string();
                let bounds: VisionRect = msg_send![observation, boundingBox];
                let bx = ((bounds.x - pad_x) / content_w).clamp(0.0, 1.0);
                let by = ((bounds.y - pad_y) / content_h).clamp(0.0, 1.0);
                let bw = (bounds.width / content_w).clamp(0.0, 1.0 - bx);
                let bh = (bounds.height / content_h).clamp(0.0, 1.0 - by);
                let line = Rect {
                    left: (bx * width).floor() as i32,
                    top: ((1.0 - by - bh) * height).floor() as i32,
                    right: ((bx + bw) * width).ceil() as i32,
                    bottom: ((1.0 - by) * height).ceil() as i32,
                };
                if !text.is_empty() {
                    lines.push((line, text));
                }
            }
            Ok(lines)
        };
        let _: () = msg_send![request, release];
        let _: () = msg_send![handler, release];
        outcome
    });

    if let Some((img, _, _, _, _)) = padded {
        CGImageRelease(img);
    }

    let mut lines = result?;
    lines.sort_by_key(|(line, _)| (line.top, line.left));
    Ok(lines)
}

/// Renders `image` (covering `captured`) into a tight top-down BGRA buffer covering `requested`.
unsafe fn image_to_bgra(
    image: *mut CGImageOpaque,
    requested: Rect,
    captured: Rect,
) -> Option<(Vec<u8>, i32, i32)> {
    let width = usize::try_from(requested.right - requested.left).ok()?;
    let height = usize::try_from(requested.bottom - requested.top).ok()?;
    if image.is_null() || width == 0 || height == 0 || width > 16384 || height > 16384 {
        return None;
    }
    let stride = width.checked_mul(4)?;
    let total = stride.checked_mul(height)?;
    let mut pixels = vec![0u8; total];
    let space = CGColorSpaceCreateDeviceRGB();
    if space.is_null() {
        return None;
    }
    let bitmap_info = CG_IMAGE_ALPHA_PREMULTIPLIED_FIRST | CG_BITMAP_BYTE_ORDER_32_LITTLE;
    let ctx = CGBitmapContextCreate(pixels.as_mut_ptr().cast(), width, height, 8, stride, space, bitmap_info);
    CGColorSpaceRelease(space);
    if ctx.is_null() {
        return None;
    }
    let off_x = (captured.left - requested.left) as f64;
    let off_y = (captured.top - requested.top) as f64;
    let cap_w = (captured.right - captured.left).max(0) as f64;
    let cap_h = (captured.bottom - captured.top).max(0) as f64;
    // CoreGraphics bitmap context has its origin at bottom-left, while `requested`/`captured`
    // are top-down. Flip Y so `off_y = 0` draws at the top of the buffer.
    let dest_y = height as f64 - (off_y + cap_h);
    let dest = CGRect::new(&CGPoint::new(off_x, dest_y), &CGSize::new(cap_w, cap_h));
    CGContextDrawImage(ctx, dest, image);
    CGContextRelease(ctx);
    Some((pixels, width as i32, height as i32))
}

/// The pixels of a screen rectangle (top-down BGRA), for a blurred backdrop.
pub fn pixels(rect: Rect) -> Option<(Vec<u8>, i32, i32)> {
    unsafe {
        let (image, captured) = screenshot(rect).ok()?;
        let bgra = image_to_bgra(image, rect, captured);
        CGImageRelease(image);
        bgra
    }
}

/// A cheap summary of what a screen rectangle shows, to tell whether it changed.
pub fn fingerprint(rect: Rect) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    unsafe {
        let (image, _) = screenshot_scaled(rect, Some(640)).ok()?;
        let data = CGDataProviderCopyData(CGImageGetDataProvider(image));
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        (CGImageGetWidth(image), CGImageGetHeight(image), CGImageGetBytesPerRow(image)).hash(&mut hasher);
        if !data.is_null() {
            let bytes = std::slice::from_raw_parts(CFDataGetBytePtr(data), CFDataGetLength(data) as usize);
            if bytes.len() <= 65_536 {
                bytes.hash(&mut hasher);
            } else {
                for chunk in bytes.chunks(16) {
                    chunk[..chunk.len().min(4)].hash(&mut hasher);
                }
            }
            CFRelease(data as CFTypeRef);
        }
        CGImageRelease(image);
        (!data.is_null()).then(|| hasher.finish())
    }
}

/// The frontmost ordinary window of another application: its owner's name and bounds.
fn front_window() -> Option<(String, Rect)> {
    unsafe {
        let windows = CGWindowListCopyWindowInfo(WINDOWS_ON_SCREEN | WINDOWS_NO_DESKTOP, 0);
        if windows.is_null() {
            return None;
        }
        let number = |window: CFDictionaryRef, key: CFStringRef| {
            let mut value = 0i32;
            let found = CFDictionaryGetValue(window, key as *const c_void) as CFNumberRef;
            (!found.is_null() && CFNumberGetValue(found, kCFNumberSInt32Type, &mut value as *mut i32 as *mut c_void))
                .then_some(value)
        };
        let mut front = None;
        // The list runs from the front of the screen to the back.
        for index in 0..CFArrayGetCount(windows) {
            let window = CFArrayGetValueAtIndex(windows, index) as CFDictionaryRef;
            if number(window, kCGWindowLayer) != Some(0) || number(window, kCGWindowOwnerPID) == Some(std::process::id() as i32) {
                continue;
            }
            let mut bounds = CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(0.0, 0.0));
            let shape = CFDictionaryGetValue(window, kCGWindowBounds as *const c_void) as CFDictionaryRef;
            if shape.is_null() || !CGRectMakeWithDictionaryRepresentation(shape, &mut bounds) {
                continue;
            }
            let owner = CFDictionaryGetValue(window, kCGWindowOwnerName as *const c_void) as CFStringRef;
            let name = if owner.is_null() { String::new() } else { CFString::wrap_under_get_rule(owner).to_string() };
            let rect = Rect {
                left: bounds.origin.x.round() as i32,
                top: bounds.origin.y.round() as i32,
                right: (bounds.origin.x + bounds.size.width).round() as i32,
                bottom: (bounds.origin.y + bounds.size.height).round() as i32,
            };
            front = Some((name.to_lowercase(), rect));
            break;
        }
        CFRelease(windows as CFTypeRef);
        front
    }
}

/// Bounds of the window the user is working in.
pub fn foreground_rect() -> Option<Rect> {
    front_window().map(|(_, rect)| rect)
}

/// Keeps a window out of the pictures taken here (or lets it back in), so
/// the screen under it can still be read.
pub fn exclude_from_capture(window: &tauri::WebviewWindow, exclude: bool) {
    if !exclude {
        EXCLUDED_NS_WINDOW.store(0, Ordering::Relaxed);
        HIDDEN_FROM_CAPTURE.store(0, Ordering::Relaxed);
        return;
    }
    let handle = match window.ns_window() {
        Ok(handle) if !handle.is_null() => handle,
        _ => {
            EXCLUDED_NS_WINDOW.store(0, Ordering::Relaxed);
            HIDDEN_FROM_CAPTURE.store(0, Ordering::Relaxed);
            return;
        }
    };
    EXCLUDED_NS_WINDOW.store(handle as usize, Ordering::Relaxed);
    let number = unsafe {
        let number: isize = msg_send![handle as *mut AnyObject, windowNumber];
        number.max(0) as u32
    };
    if number != 0 {
        HIDDEN_FROM_CAPTURE.store(number, Ordering::Relaxed);
    }
}

/// Shows a window without making Swipelate the active application.
pub fn show_passive(window: &tauri::WebviewWindow) {
    let shown = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Ok(handle) = shown.ns_window() {
            if !handle.is_null() {
                unsafe {
                    let ns_window = handle as *mut AnyObject;
                    let _: () = msg_send![ns_window, orderFrontRegardless];
                    if should_refresh_hidden_capture(EXCLUDED_NS_WINDOW.load(Ordering::Relaxed), handle as usize) {
                        let number: isize = msg_send![ns_window, windowNumber];
                        if number > 0 {
                            HIDDEN_FROM_CAPTURE.store(number as u32, Ordering::Relaxed);
                        }
                    }
                }
            }
        }
    });
}

// ------------------------------------------------------------------- hover

/// The word under a screen point, in apps that expose their text through
/// the Accessibility API (TextEdit, Notes, Safari, Mail…).
pub fn word_at(x: i32, y: i32) -> Option<Selection> {
    read_at(x, y, false)
}

/// The whole sentence under a screen point, from its start to its full stop.
pub fn sentence_at(x: i32, y: i32) -> Option<Selection> {
    read_at(x, y, true)
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceFlagsState(state: i32) -> u64;
}

/// Control is the "translate what I point at" modifier, as on Windows.
pub fn hover_modifier_down() -> bool {
    const COMBINED_SESSION_STATE: i32 = 0;
    const CONTROL: u64 = 1 << 18;
    unsafe { CGEventSourceFlagsState(COMBINED_SESSION_STATE) & CONTROL != 0 }
}

// ---------------------------------------------------------- live captions

/// Speech recognised in the sound the computer plays (macOS 13+ via
/// ScreenCaptureKit audio + SFSpeechRecognizer).
pub fn live_captions() -> Option<super::Caption> {
    live_audio::live_captions()
}

pub fn hide_live_captions(_hide: bool) -> bool {
    false
}

pub fn close_live_captions() {
    live_audio::close();
}

pub fn caption_languages() -> (String, Vec<String>) {
    live_audio::caption_languages()
}

pub fn set_caption_language(language: &str) -> bool {
    live_audio::set_caption_language(language)
}

pub fn start_live_captions() -> anyhow::Result<bool> {
    live_audio::start(0)
}

// --------------------------------------------------------------- clipboard

const KEY_V: u16 = 9;
/// Marks password managers put on what they copy (nspasteboard.org).
const CONCEALED: [&str; 2] = ["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType"];

/// A number that changes whenever the clipboard does.
pub fn clipboard_change() -> u64 {
    autoreleasepool(|_| unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        if board.is_null() {
            return 0;
        }
        let count: isize = msg_send![board, changeCount];
        count as u64
    })
}

/// Whether the app that copied asked clipboard histories to leave this out.
pub fn clipboard_concealed() -> bool {
    autoreleasepool(|_| unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        let types: *mut AnyObject = if board.is_null() { ptr::null_mut() } else { msg_send![board, types] };
        if types.is_null() {
            return false;
        }
        CONCEALED.iter().any(|name| {
            let name = CFString::new(name);
            let found: bool = msg_send![types, containsObject: name.as_concrete_TypeRef() as *mut AnyObject];
            found
        })
    })
}

/// Whether the clipboard holds an image (e.g. a screenshot taken with
/// Cmd+Shift+4) rather than text. The board saves a placeholder so the
/// image can be pasted back from the list.
pub fn clipboard_has_image() -> bool {
    autoreleasepool(|_| unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        if board.is_null() {
            return false;
        }
        let types: *mut AnyObject = msg_send![board, types];
        if types.is_null() {
            return false;
        }
        const IMAGE_TYPES: [&str; 6] = [
            "public.tiff",
            "public.png",
            "public.jpeg",
            "NeXT TIFF v4.0 pasteboard type",
            "Apple PNG pasteboard type",
            "com.apple.pict",
        ];
        IMAGE_TYPES.iter().any(|name| {
            let cf = CFString::new(name);
            let found: bool = msg_send![types, containsObject: cf.as_concrete_TypeRef() as *mut AnyObject];
            found
        })
    })
}

/// Reads rich text (HTML) from the clipboard if available.
pub fn clipboard_html() -> Option<String> {
    autoreleasepool(|_| unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        if board.is_null() {
            return None;
        }
        let html_type = CFString::new("public.html");
        let data: *mut AnyObject = msg_send![board, dataForType: html_type.as_concrete_TypeRef() as *mut AnyObject];
        if data.is_null() {
            return None;
        }
        let bytes: *const u8 = msg_send![data, bytes];
        let length: usize = msg_send![data, length];
        if bytes.is_null() || length == 0 {
            return None;
        }
        let slice = std::slice::from_raw_parts(bytes, length);
        String::from_utf8(slice.to_vec()).ok()
    })
}

/// Sets rich text (HTML) and plain text fallback to the clipboard.
pub fn set_clipboard_html(html: &str, text: &str) -> anyhow::Result<()> {
    autoreleasepool(|_| unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        if board.is_null() {
            anyhow::bail!("NSPasteboard null");
        }
        let _: isize = msg_send![board, clearContents];
        let html_type = CFString::new("public.html");
        let html_str = CFString::new(html);
        let _: bool = msg_send![board, setString: html_str.as_concrete_TypeRef() as *mut AnyObject, forType: html_type.as_concrete_TypeRef() as *mut AnyObject];
        let text_type = CFString::new("public.utf8-plain-text");
        let text_str = CFString::new(text);
        let _: bool = msg_send![board, setString: text_str.as_concrete_TypeRef() as *mut AnyObject, forType: text_type.as_concrete_TypeRef() as *mut AnyObject];
        Ok(())
    })
}

pub fn foreground_handle() -> isize {
    autoreleasepool(|_| unsafe {
        let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
        let front: *mut AnyObject = if workspace.is_null() { ptr::null_mut() } else { msg_send![workspace, frontmostApplication] };
        if front.is_null() {
            return 0;
        }
        let pid: i32 = msg_send![front, processIdentifier];
        pid as isize
    })
}

/// Brings an application back in front.
pub fn activate(handle: isize) {
    if handle != 0 {
        autoreleasepool(|_| unsafe {
            let target: *mut AnyObject = msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: handle as i32];
            if !target.is_null() {
                // NSApplicationActivateIgnoringOtherApps
                let _: bool = msg_send![target, activateWithOptions: 2usize];
            }
        });
    }
}

/// Presses Cmd+V in the application in front.
pub fn send_paste() {
    std::thread::sleep(Duration::from_millis(60));
    if !accessibility_granted(false) {
        crate::log("clipboard: auto-paste requires Accessibility permission; paste left to user");
        return;
    }
    wait_for_modifiers_released();
    let Ok(source) = CGEventSource::new(CGEventSourceStateID::Private) else {
        crate::log("clipboard: failed to create CGEventSource for paste");
        return;
    };
    let keycode = KEYCODE_V.load(Ordering::Relaxed);
    if let (Ok(down), Ok(up)) = (
        CGEvent::new_keyboard_event(source.clone(), keycode, true),
        CGEvent::new_keyboard_event(source, keycode, false),
    ) {
        down.set_flags(CGEventFlags::CGEventFlagCommand);
        up.set_flags(CGEventFlags::CGEventFlagCommand);
        down.post(CGEventTapLocation::HID);
        up.post(CGEventTapLocation::HID);
        crate::log("clipboard: Cmd+V event posted successfully");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf16_offsets_become_char_offsets() {
        // "😀" is two UTF-16 units but one char.
        assert_eq!(utf16_to_char_offset("a😀b", 3), 2);
        assert_eq!(utf16_to_char_offset("Việt Nam", 5), 5);
        assert_eq!(utf16_to_char_offset("ab", 10), 2);
    }

    #[test]
    fn word_around_an_offset() {
        let text = "Please confirm whether you can't attend.";
        assert_eq!(word_around(text, 9).as_deref(), Some("confirm"));
        assert_eq!(word_around(text, 29).as_deref(), Some("can't"));
        assert_eq!(word_around(text, 6), None);
    }

    #[link(name = "ImageIO", kind = "framework")]
    unsafe extern "C" {
        fn CGImageSourceCreateWithData(data: CFDataRef, options: CFDictionaryRef) -> *mut c_void;
        fn CGImageSourceCreateImageAtIndex(source: *mut c_void, index: usize, options: CFDictionaryRef) -> *mut CGImageOpaque;
    }

    /// Runs the real Vision recogniser on a picture with one English and one
    /// Vietnamese line, the way a screenshot would be read.
    #[test]
    fn vision_reads_both_lines_of_a_picture() {
        let png = core_foundation::data::CFData::from_buffer(include_bytes!("../../tests/data/ocr-sample.png"));
        let lines = unsafe {
            let source = CGImageSourceCreateWithData(png.as_concrete_TypeRef(), ptr::null());
            assert!(!source.is_null());
            let image = CGImageSourceCreateImageAtIndex(source, 0, ptr::null());
            assert!(!image.is_null());
            let lines = recognise(image, 900.0, 160.0).expect("vision");
            CGImageRelease(image);
            CFRelease(source as CFTypeRef);
            lines
        };
        println!("vision read: {lines:?}");
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert_eq!(lines[0].1, "The meeting has been moved to Thursday.");
        assert!(lines[0].0.top < lines[1].0.top && lines[0].0.left < 60 && lines[0].0.bottom < 90, "{lines:?}");
        // Vietnamese needs macOS 13 or later; without it the accents are lost.
        assert!(lines[1].1.contains("họp") && lines[1].1.contains("thứ"), "{lines:?}");
    }

    #[test]
    fn image_to_bgra_outputs_top_down_bgra() {
        unsafe {
            let space = CGColorSpaceCreateDeviceRGB();
            assert!(!space.is_null());
            let bitmap_info = CG_IMAGE_ALPHA_PREMULTIPLIED_FIRST | CG_BITMAP_BYTE_ORDER_32_LITTLE;
            let ctx = CGBitmapContextCreate(ptr::null_mut(), 2, 2, 8, 8, space, bitmap_info);
            CGColorSpaceRelease(space);
            assert!(!ctx.is_null());
            // CoreGraphics origin (0, 0) is bottom-left: y=1 is top row, y=0 is bottom row.
            CGContextSetRGBFillColor(ctx, 1.0, 0.0, 0.0, 1.0);
            CGContextFillRect(ctx, CGRect::new(&CGPoint::new(0.0, 1.0), &CGSize::new(2.0, 1.0)));
            CGContextSetRGBFillColor(ctx, 0.0, 0.0, 1.0, 1.0);
            CGContextFillRect(ctx, CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(2.0, 1.0)));
            let image = CGBitmapContextCreateImage(ctx);
            CGContextRelease(ctx);
            assert!(!image.is_null());

            let full = Rect { left: 0, top: 0, right: 2, bottom: 2 };
            let (bgra, width, height) = image_to_bgra(image, full, full).expect("bgra");
            assert_eq!((width, height), (2, 2));
            assert_eq!(bgra.len(), 16);
            // Row 0 (top): red in BGRA = [0, 0, 255, 255]
            assert_eq!(&bgra[0..4], &[0, 0, 255, 255]);
            // Row 1 (bottom): blue in BGRA = [255, 0, 0, 255]
            assert_eq!(&bgra[8..12], &[255, 0, 0, 255]);

            // Clipped cross-monitor capture: 2x2 image occupies the right-top quadrant of a 4x4 request.
            let requested = Rect { left: -2, top: 10, right: 2, bottom: 14 };
            let captured = Rect { left: 0, top: 10, right: 2, bottom: 12 };
            let (clipped_bgra, cw, ch) = image_to_bgra(image, requested, captured).expect("clipped bgra");
            CGImageRelease(image);
            assert_eq!((cw, ch), (4, 4));
            // Row 0, col 0..2 untouched (transparent), col 2..4 red
            assert_eq!(&clipped_bgra[0..4], &[0, 0, 0, 0]);
            assert_eq!(&clipped_bgra[8..12], &[0, 0, 255, 255]);
            // Row 1, col 2..4 blue
            assert_eq!(&clipped_bgra[16 + 8..16 + 12], &[255, 0, 0, 255]);
            // Row 2, col 2..4 untouched (transparent)
            assert_eq!(&clipped_bgra[32 + 8..32 + 12], &[0, 0, 0, 0]);
        }
    }

    #[test]
    fn clipped_capture_offsets_ocr_boxes_into_requested_rect() {
        let requested = Rect { left: -200, top: 50, right: 600, bottom: 350 };
        let captured = Rect { left: 0, top: 50, right: 600, bottom: 350 };
        let lines = vec![(Rect { left: 10, top: 20, right: 120, bottom: 44 }, "hello".to_string())];
        let shifted = offset_lines(lines, requested, captured);
        assert_eq!(shifted[0].0, Rect { left: 210, top: 20, right: 320, bottom: 44 });
    }

    #[test]
    fn show_passive_only_refreshes_hidden_capture_for_excluded_overlay() {
        let overlay = 0x1000usize;
        let popup = 0x2000usize;
        assert!(!should_refresh_hidden_capture(0, overlay));
        assert!(should_refresh_hidden_capture(overlay, overlay));
        assert!(!should_refresh_hidden_capture(overlay, popup));
    }

    #[test]
    fn appkit_to_cg_handles_mixed_scale_negative_and_vertical_displays() {
        let primary_h = 900.0;
        let primary = ScreenInfo {
            frame: appkit_to_cg(VisionRect { x: 0.0, y: 0.0, width: 1440.0, height: 900.0 }, primary_h),
            visible: appkit_to_cg(VisionRect { x: 0.0, y: 50.0, width: 1440.0, height: 825.0 }, primary_h),
            scale: 2.0,
        };
        assert_eq!(primary.frame, Rect { left: 0, top: 0, right: 1440, bottom: 900 });
        assert_eq!(primary.visible, Rect { left: 0, top: 25, right: 1440, bottom: 850 });

        let left_ext = ScreenInfo {
            frame: appkit_to_cg(VisionRect { x: -1920.0, y: 0.0, width: 1920.0, height: 1080.0 }, primary_h),
            visible: appkit_to_cg(VisionRect { x: -1920.0, y: 0.0, width: 1920.0, height: 1055.0 }, primary_h),
            scale: 1.0,
        };
        assert_eq!(left_ext.frame, Rect { left: -1920, top: -180, right: 0, bottom: 900 });

        let top_ext = ScreenInfo {
            frame: appkit_to_cg(VisionRect { x: 0.0, y: 900.0, width: 1920.0, height: 1080.0 }, primary_h),
            visible: appkit_to_cg(VisionRect { x: 0.0, y: 900.0, width: 1920.0, height: 1055.0 }, primary_h),
            scale: 1.0,
        };
        assert_eq!(top_ext.frame, Rect { left: 0, top: -1080, right: 1920, bottom: 0 });

        let screens = [primary, left_ext, top_ext];
        assert_eq!(pick_screen_for_point(&screens, 500, 400).unwrap().scale, 2.0);
        assert_eq!(pick_screen_for_point(&screens, -500, 200).unwrap().scale, 1.0);
        assert_eq!(pick_screen_for_point(&screens, 800, -500).unwrap().scale, 1.0);
        assert_eq!(pick_screen_for_rect(&screens, Rect { left: -200, top: 100, right: 800, bottom: 500 }).unwrap().scale, 2.0);
        assert_eq!(pick_screen_for_rect(&screens, Rect { left: -900, top: 100, right: 100, bottom: 500 }).unwrap().scale, 1.0);
    }

    #[test]
    fn ax_role_and_secure_field_helpers() {
        assert!(is_secure_subrole(Some("AXSecureTextField")));
        assert!(!is_secure_subrole(Some("AXSearchField")));
        assert!(!is_secure_subrole(None));

        assert!(is_text_ax_role(Some("AXTextArea"), None));
        assert!(is_text_ax_role(Some("AXWebArea"), None));
        assert!(is_text_ax_role(Some("AXStaticText"), None));
        assert!(!is_text_ax_role(Some("AXTextField"), Some("AXSecureTextField")));
        assert!(!is_text_ax_role(Some("AXWindow"), None));
        assert!(!is_text_ax_role(Some("AXSlider"), None));
    }
}


pub fn start_live_captions_owned(generation: u64) -> anyhow::Result<bool> {
    live_audio::start(generation)
}
pub fn close_live_captions_owned(generation: u64) { live_audio::close_owned(generation); }
pub fn live_captions_error(generation: u64) -> Option<String> { live_audio::take_error(generation) }

/// Read only when the user opts in to sharing the computer name.
pub fn computer_name() -> String { std::process::Command::new("/usr/sbin/scutil").arg("--get").arg("ComputerName").output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default() }
