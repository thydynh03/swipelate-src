#![allow(unsafe_op_in_unsafe_fn)]

use std::ffi::c_void;
use std::sync::mpsc::Sender;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use uiautomation::patterns::UITextPattern;
use uiautomation::{UIAutomation, UIElement};
use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::Com::SAFEARRAY;
use windows::Win32::System::DataExchange::GetClipboardSequenceNumber;
use windows::Win32::System::Ole::{
    SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetLBound, SafeArrayGetUBound,
    SafeArrayUnaccessData,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Accessibility::{
    IUIAutomationTextRange, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start, TextUnit_Line, TextUnit_Paragraph,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetDoubleClickTime, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_C, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetCursorInfo, GetCursorPos, GetForegroundWindow,
    GetMessageW, GetWindowLongPtrW, GetWindowThreadProcessId, LoadCursorW, SetWindowLongPtrW,
    SetWindowPos, SetWindowsHookExW, ShowWindow, CURSORINFO, GWL_EXSTYLE, HWND_TOPMOST, IDC_IBEAM,
    MSG, MSLLHOOKSTRUCT, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE, WH_MOUSE_LL,
    WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW,
};

use super::{Copied, MouseEvent, Rect, Selection};

const MAX_SELECTION_CHARS: i32 = 5000;

// ---------------------------------------------------------------- selection

/// Reads the selection through UI Automation. Gives the text and, when the
/// app reports it, where the text is on screen. Never touches the clipboard.
pub fn selection_via_accessibility() -> Option<Selection> {
    let automation = UIAutomation::new().ok()?;
    let focused = automation.get_focused_element().ok()?;
    if focused.is_password().unwrap_or(false) {
        return None;
    }
    let walker = automation.get_control_view_walker().ok()?;

    let mut element: UIElement = focused;
    for _ in 0..8 {
        if let Ok(pattern) = element.get_pattern::<UITextPattern>() {
            if let Some(selection) = read_text_pattern(&pattern) {
                return Some(selection);
            }
        }
        element = walker.get_parent(&element).ok()?;
    }
    None
}

fn read_text_pattern(pattern: &UITextPattern) -> Option<Selection> {
    let ranges = pattern.get_selection().ok()?;
    let mut text = String::new();
    let mut rect: Option<Rect> = None;
    let mut context = None;
    for range in &ranges {
        let part = range.get_text(MAX_SELECTION_CHARS).unwrap_or_default();
        if part.trim().is_empty() {
            continue;
        }
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&part);
        let raw: &IUIAutomationTextRange = range.as_ref();
        // A word or short phrase: also read the sentence it sits in.
        if ranges.len() == 1 && part.split_whitespace().count() <= 4 {
            context = unsafe { sentence_of(raw) }.filter(|sentence| sentence.trim() != part.trim());
        }
        if let Some(r) = unsafe { bounding_rect(raw) } {
            rect = Some(rect.map_or(r, |acc| acc.union(&r)));
        }
    }
    super::non_empty_selection(text, rect, context)
}

/// The sentence that contains `range`: the enclosing paragraph (or line, when
/// the app has no paragraphs) cut at the sentence ends around the range start.
unsafe fn sentence_of(range: &IUIAutomationTextRange) -> Option<String> {
    let paragraph = range.Clone().ok()?;
    paragraph.ExpandToEnclosingUnit(TextUnit_Paragraph).ok()?;
    let text = paragraph.GetText(MAX_SELECTION_CHARS).ok()?.to_string();
    let before = paragraph.Clone().ok()?;
    before.MoveEndpointByRange(TextPatternRangeEndpoint_End, range, TextPatternRangeEndpoint_Start).ok()?;
    let head = before.GetText(MAX_SELECTION_CHARS).ok()?.to_string();
    // Both reads are capped; past the cap the offset no longer matches the text.
    let cap = MAX_SELECTION_CHARS as usize;
    if text.chars().count() >= cap || head.chars().count() >= cap {
        return None;
    }
    crate::sentence::around(&text, head.chars().count())
}

/// Union of the per-line rectangles of a text range.
unsafe fn bounding_rect(range: &IUIAutomationTextRange) -> Option<Rect> {
    let array: *mut SAFEARRAY = range.GetBoundingRectangles().ok()?;
    if array.is_null() {
        return None;
    }
    let mut result: Option<Rect> = None;
    if let (Ok(lower), Ok(upper)) = (SafeArrayGetLBound(array, 1), SafeArrayGetUBound(array, 1)) {
        let count = (upper - lower + 1).max(0) as usize;
        let mut data: *mut c_void = std::ptr::null_mut();
        if count >= 4 && SafeArrayAccessData(array, &mut data).is_ok() {
            let values = std::slice::from_raw_parts(data as *const f64, count);
            for quad in values.chunks_exact(4) {
                let (left, top, width, height) = (quad[0], quad[1], quad[2], quad[3]);
                if width <= 0.0 || height <= 0.0 {
                    continue;
                }
                let r = Rect {
                    left: left as i32,
                    top: top as i32,
                    right: (left + width) as i32,
                    bottom: (top + height) as i32,
                };
                result = Some(result.map_or(r, |acc| acc.union(&r)));
            }
            let _ = SafeArrayUnaccessData(array);
        }
    }
    let _ = SafeArrayDestroy(array);
    result
}

/// Fallback: press Ctrl+C in the foreground app, read the clipboard (including
/// HTML formatting before restoring), then put the previous clipboard back.
pub fn selection_via_copy() -> Option<Copied> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    let concealed_before = clipboard_concealed();
    let (saved_text, saved_html, saved_image) = if concealed_before {
        // Never snapshot and re-write concealed/password-manager entries as plain text,
        // which strips exclusion metadata and leaks them into Win+V clipboard history.
        (None, None, None)
    } else {
        let saved_text = clipboard.get_text().ok();
        let saved_html = clipboard_html();
        let saved_image = if saved_text.is_none() { clipboard.get_image().ok() } else { None };
        (saved_text, saved_html, saved_image)
    };
    let before = unsafe { GetClipboardSequenceNumber() };

    release_held_modifiers();
    send_copy();

    let deadline = Instant::now() + Duration::from_millis(500);
    let mut changed = false;
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(15));
        if unsafe { GetClipboardSequenceNumber() } != before {
            changed = true;
            break;
        }
    }
    if !changed {
        return None;
    }
    // Some apps fill the clipboard in several steps.
    std::thread::sleep(Duration::from_millis(30));
    if clipboard_concealed() {
        return None;
    }
    let text = clipboard.get_text().ok().filter(|t| !t.trim().is_empty());
    let html = text.as_ref().and_then(|_| clipboard_html());

    if let Some(previous) = saved_text {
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

fn key_down(key: VIRTUAL_KEY) -> bool {
    unsafe { (GetAsyncKeyState(key.0 as i32) as u16 & 0x8000) != 0 }
}

fn key_input(key: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: key,
                wScan: 0,
                dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send(inputs: &[INPUT]) {
    unsafe {
        SendInput(inputs, std::mem::size_of::<INPUT>() as i32);
    }
}

/// The hotkey's own modifiers may still be down; Ctrl+C would then arrive as
/// Ctrl+Alt+C. Wait briefly for the user to let go, then force them up.
fn release_held_modifiers() {
    let others = [VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN];
    let deadline = Instant::now() + Duration::from_millis(250);
    while Instant::now() < deadline && others.iter().any(|k| key_down(*k)) {
        std::thread::sleep(Duration::from_millis(10));
    }
    let stuck: Vec<INPUT> =
        others.iter().filter(|k| key_down(**k)).map(|k| key_input(*k, true)).collect();
    if !stuck.is_empty() {
        send(&stuck);
    }
}

fn send_copy() {
    let ctrl_held = key_down(VK_CONTROL);
    let mut inputs = Vec::with_capacity(4);
    if !ctrl_held {
        inputs.push(key_input(VK_CONTROL, false));
    }
    inputs.push(key_input(VK_C, false));
    inputs.push(key_input(VK_C, true));
    if !ctrl_held {
        inputs.push(key_input(VK_CONTROL, true));
    }
    send(&inputs);
}

// ------------------------------------------------------------------ cursor

pub fn cursor_pos() -> (i32, i32) {
    let mut point = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut point);
    }
    (point.x, point.y)
}

/// True when the pointer is the text I-beam, i.e. it is over selectable text.
pub fn cursor_is_text() -> bool {
    unsafe {
        let mut info = CURSORINFO { cbSize: std::mem::size_of::<CURSORINFO>() as u32, ..Default::default() };
        if GetCursorInfo(&mut info).is_err() {
            return false;
        }
        match LoadCursorW(None, IDC_IBEAM) {
            Ok(ibeam) => info.hCursor == ibeam,
            Err(_) => false,
        }
    }
}

pub fn double_click_ms() -> u64 {
    unsafe { GetDoubleClickTime() as u64 }
}

/// File name of the foreground app's executable, lower-cased ("chrome.exe").
pub fn foreground_app() -> Option<String> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = [0u16; 512];
        let mut len = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        ok.ok()?;
        let path = String::from_utf16_lossy(&buffer[..len as usize]);
        path.rsplit(['\\', '/']).next().map(|name| name.to_lowercase())
    }
}

// -------------------------------------------------------------- mouse hook

static MOUSE_TX: OnceLock<Sender<MouseEvent>> = OnceLock::new();

unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        if let Some(tx) = MOUSE_TX.get() {
            let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
            let (x, y) = (info.pt.x, info.pt.y);
            let event = match wparam.0 as u32 {
                WM_LBUTTONDOWN => Some(MouseEvent::LeftDown { x, y }),
                WM_LBUTTONUP => Some(MouseEvent::LeftUp { x, y }),
                WM_RBUTTONDOWN | WM_MBUTTONDOWN => Some(MouseEvent::OtherDown { x, y }),
                WM_MOUSEWHEEL => Some(MouseEvent::Wheel { x, y }),
                _ => None,
            };
            if let Some(event) = event {
                let _ = tx.send(event);
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

/// Installs a low-level mouse hook on its own thread and forwards events.
pub fn start_mouse_hook(tx: Sender<MouseEvent>) {
    if MOUSE_TX.set(tx).is_err() {
        return;
    }
    std::thread::spawn(|| unsafe {
        if SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), None, 0).is_err() {
            crate::log("mouse hook: SetWindowsHookExW failed");
            return;
        }
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
    });
}

// ----------------------------------------------------------------- overlay

fn hwnd_of(window: &tauri::WebviewWindow) -> Option<HWND> {
    window.hwnd().ok().map(|h| HWND(h.0 as *mut c_void))
}

/// Makes the popup a tool window that never takes keyboard focus, so the
/// selection in the source app stays intact.
pub fn prepare_overlay(window: &tauri::WebviewWindow) {
    if let Some(hwnd) = hwnd_of(window) {
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(
                hwnd,
                GWL_EXSTYLE,
                style | (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as isize,
            );
        }
    }
}

pub fn show_overlay(window: &tauri::WebviewWindow) {
    if let Some(hwnd) = hwnd_of(window) {
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

/// Hides a window that `show_overlay` put on screen. The windowing library
/// does not know about that, and its own `hide` does nothing for a window it
/// believes is hidden: the window would stay, see-through, swallowing clicks.
pub fn hide_overlay(window: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
    if let Some(hwnd) = hwnd_of(window) {
        unsafe {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }
    let _ = window.hide();
}

/// Shows a window without taking the keyboard focus.
pub fn show_passive(window: &tauri::WebviewWindow) {
    show_overlay(window);
}

// --------------------------------------------------------------------- OCR

/// Copies a screen rectangle as top-down BGRA pixels.
fn grab(rect: Rect) -> anyhow::Result<(Vec<u8>, i32, i32)> {
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, SRCCOPY,
    };
    let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
    anyhow::ensure!(width > 0 && height > 0, "{}", crate::ui_format!("vùng chọn rỗng", "empty selection"));
    unsafe {
        let screen = GetDC(None);
        let memory = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let previous = SelectObject(memory, bitmap.into());
        let copied = BitBlt(memory, 0, 0, width, height, Some(screen), rect.left, rect.top, SRCCOPY);

        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        };
        let mut pixels = vec![0u8; (width * height * 4) as usize];
        let rows = GetDIBits(memory, bitmap, 0, height as u32, Some(pixels.as_mut_ptr() as *mut c_void), &mut info, DIB_RGB_COLORS);

        SelectObject(memory, previous);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        anyhow::ensure!(copied.is_ok() && rows > 0, "{}", crate::ui_format!("không chụp được màn hình", "could not capture the screen"));
        Ok((pixels, width, height))
    }
}

/// Windows' recogniser finds nothing in a small picture, or in one where the
/// text touches the edges: a region dragged around a single word. Such a
/// picture is magnified and given a margin in its own background colour.
const OCR_COMFORT: i32 = 160;
const OCR_MARGIN: i32 = 32;
/// The recogniser refuses pictures larger than this on a side.
const OCR_LIMIT: i32 = 8000;

/// How many times a picture of this size is magnified before it is read.
fn magnification(width: i32, height: i32) -> i32 {
    let shorter = width.min(height).max(1);
    if shorter >= OCR_COMFORT {
        return 1;
    }
    let wanted = (OCR_COMFORT + shorter - 1) / shorter;
    let room = (OCR_LIMIT - 2 * OCR_MARGIN) / width.max(height).max(1);
    wanted.min(4).min(room).max(1)
}

/// BGRA pixels magnified `scale` times (smoothly) inside a margin of the
/// colour found in the corner. Returns the pixels and their width and height.
fn enlarge(pixels: &[u8], width: i32, height: i32, scale: i32) -> (Vec<u8>, i32, i32) {
    let (w, h) = (width as usize, height as usize);
    let (scale, margin) = (scale as usize, OCR_MARGIN as usize);
    let (out_w, out_h) = (w * scale + 2 * margin, h * scale + 2 * margin);
    let mut out: Vec<u8> = pixels[..4].iter().copied().cycle().take(out_w * out_h * 4).collect();
    for y in 0..h * scale {
        // The centre of each new pixel, in the old picture.
        let fy = ((y as f32 + 0.5) / scale as f32 - 0.5).clamp(0.0, (h - 1) as f32);
        let (y0, ty) = (fy as usize, fy.fract());
        let y1 = (y0 + 1).min(h - 1);
        for x in 0..w * scale {
            let fx = ((x as f32 + 0.5) / scale as f32 - 0.5).clamp(0.0, (w - 1) as f32);
            let (x0, tx) = (fx as usize, fx.fract());
            let x1 = (x0 + 1).min(w - 1);
            let at = ((y + margin) * out_w + x + margin) * 4;
            for channel in 0..4 {
                let sample = |px: usize, py: usize| pixels[(py * w + px) * 4 + channel] as f32;
                let top = sample(x0, y0) * (1.0 - tx) + sample(x1, y0) * tx;
                let bottom = sample(x0, y1) * (1.0 - tx) + sample(x1, y1) * tx;
                out[at + channel] = (top * (1.0 - ty) + bottom * ty).round() as u8;
            }
        }
    }
    (out, out_w as i32, out_h as i32)
}

/// Reads the text in a screen rectangle, line by line, with each line's box
/// relative to the rectangle. `vietnamese` is the models folder when the
/// Vietnamese recogniser is installed: Windows has no Vietnamese OCR, so its
/// engine only locates the words and that model reads them.
pub fn ocr_lines(rect: Rect, vietnamese: Option<&std::path::Path>) -> anyhow::Result<Vec<(Rect, String)>> {
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;

    let (mut pixels, width, height) = grab(rect)?;
    for pixel in pixels.chunks_exact_mut(4) {
        pixel[3] = 255;
    }
    // What the recogniser sees may be a magnified copy; its answers are brought back to `pixels`.
    let scale = magnification(width, height);
    let (seen, seen_width, seen_height, margin) = if scale > 1 {
        let (seen, seen_width, seen_height) = enlarge(&pixels, width, height, scale);
        (seen, seen_width, seen_height, OCR_MARGIN)
    } else {
        (pixels.clone(), width, height, 0)
    };
    let back = |value: f32| (value - margin as f32) / scale as f32;
    let writer = DataWriter::new()?;
    writer.WriteBytes(&seen)?;
    let buffer = writer.DetachBuffer()?;
    let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
        &buffer,
        BitmapPixelFormat::Bgra8,
        seen_width,
        seen_height,
        BitmapAlphaMode::Premultiplied,
    )?;
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()
        .map_err(|_| anyhow::anyhow!("{}", crate::ui_format!("máy chưa cài gói ngôn ngữ OCR nào của Windows", "No Windows OCR language pack is installed")))?;
    let tag = engine.RecognizerLanguage().and_then(|l| l.LanguageTag()).map(|t| t.to_string()).unwrap_or_default();
    let latin = !["ja", "zh", "ko"].iter().any(|prefix| tag.starts_with(prefix));
    let result = engine.RecognizeAsync(&bitmap)?.join()?;
    let mut lines = Vec::new();
    for line in result.Lines()? {
        let mut text = line.Text()?.to_string();
        let mut words = Vec::new();
        for word in line.Words()? {
            let bounds = word.BoundingRect()?;
            words.push(Rect {
                left: (back(bounds.X).floor() as i32).clamp(0, width),
                top: (back(bounds.Y).floor() as i32).clamp(0, height),
                right: (back(bounds.X + bounds.Width).ceil() as i32).clamp(0, width),
                bottom: (back(bounds.Y + bounds.Height).ceil() as i32).clamp(0, height),
            });
        }
        let Some(bounds) = words.iter().copied().reduce(|a, b| a.union(&b)) else { continue };
        if let Some(root) = vietnamese.filter(|_| latin) {
            match crate::engine::ocr_vi::read_line(root, &pixels, width, height, &words) {
                Ok(read) if !read.is_empty() => text = read,
                Ok(_) => {}
                Err(error) => crate::log(format!("ocr-vi: {}", crate::safe_error(error.as_ref()))),
            }
        }
        lines.push((bounds, text));
    }
    Ok(lines)
}

/// The pixels of a screen rectangle (top-down BGRA), for a blurred backdrop.
pub fn pixels(rect: Rect) -> Option<(Vec<u8>, i32, i32)> {
    grab(rect).ok()
}

/// A cheap summary of what a screen rectangle shows, to tell whether it changed.
pub fn fingerprint(rect: Rect) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    let (pixels, _, _) = grab(rect).ok()?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    pixels.hash(&mut hasher);
    Some(hasher.finish())
}

/// Leaves a window out of screen captures (or puts it back), so the screen
/// under it can still be read.
pub fn exclude_from_capture(window: &tauri::WebviewWindow, exclude: bool) {
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE};
    if let Some(hwnd) = hwnd_of(window) {
        unsafe {
            let _ = SetWindowDisplayAffinity(hwnd, if exclude { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE });
        }
    }
}

/// Bounds of the window the user is working in.
pub fn foreground_rect() -> Option<Rect> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect};
    unsafe {
        let window = GetForegroundWindow();
        if window.0.is_null() {
            return None;
        }
        let mut rect = RECT::default();
        GetWindowRect(window, &mut rect).ok()?;
        Some(Rect { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
    }
}

// ------------------------------------------------------------------- hover

/// The word under a screen point, for apps that expose text through UI
/// Automation (Notepad, Word, browsers with accessibility on).
pub fn word_at(x: i32, y: i32) -> Option<Selection> {
    use windows::Win32::UI::Accessibility::{IUIAutomationTextPattern, TextUnit_Word};

    let automation = UIAutomation::new().ok()?;
    let walker = automation.get_control_view_walker().ok()?;
    let mut element = automation.element_from_point(uiautomation::types::Point::new(x, y)).ok()?;
    if element.is_password().unwrap_or(false) {
        return None;
    }
    for _ in 0..4 {
        if let Ok(pattern) = element.get_pattern::<UITextPattern>() {
            let raw: &IUIAutomationTextPattern = pattern.as_ref();
            let found = unsafe {
                let range = raw.RangeFromPoint(POINT { x, y }).ok()?;
                range.ExpandToEnclosingUnit(TextUnit_Word).ok()?;
                let text = range.GetText(80).ok()?.to_string();
                (text, bounding_rect(&range))
            };
            let text = found.0.trim().trim_matches(|c: char| !c.is_alphanumeric()).to_string();
            // The range snaps to the nearest word even over blank space.
            let over_word = found.1.is_some_and(|r| r.contains(x, y));
            return (over_word && !text.is_empty()).then_some(Selection { text, rect: found.1, context: None });
        }
        element = walker.get_parent(&element).ok()?;
    }
    None
}

/// The whole sentence under a screen point, from its start to its full stop.
/// The rectangle is the line under the pointer, so the card opens below it.
pub fn sentence_at(x: i32, y: i32) -> Option<Selection> {
    use windows::Win32::UI::Accessibility::{IUIAutomationTextPattern, TextUnit_Word};

    let automation = UIAutomation::new().ok()?;
    let walker = automation.get_control_view_walker().ok()?;
    let mut element = automation.element_from_point(uiautomation::types::Point::new(x, y)).ok()?;
    if element.is_password().unwrap_or(false) {
        return None;
    }
    for _ in 0..4 {
        if let Ok(pattern) = element.get_pattern::<UITextPattern>() {
            let raw: &IUIAutomationTextPattern = pattern.as_ref();
            return unsafe {
                let word = raw.RangeFromPoint(POINT { x, y }).ok()?;
                word.ExpandToEnclosingUnit(TextUnit_Word).ok()?;
                // Same check as word_at: the pointer must be over text, not blank space.
                if !bounding_rect(&word).is_some_and(|r| r.contains(x, y)) {
                    return None;
                }
                let line = word.Clone().ok()?;
                line.ExpandToEnclosingUnit(TextUnit_Line).ok()?;
                let text = sentence_of(&word)?.trim().to_string();
                (!text.is_empty()).then(|| Selection { text, rect: bounding_rect(&line).or(bounding_rect(&word)), context: None })
            };
        }
        element = walker.get_parent(&element).ok()?;
    }
    None
}

/// Ctrl is the "translate what I point at" modifier.
pub fn hover_modifier_down() -> bool {
    key_down(VK_CONTROL)
}

// ---------------------------------------------------------- live captions

const CAPTIONS_WINDOW: &str = "LiveCaptionsDesktopWindow";

thread_local! {
    static CAPTIONS_UIA: std::cell::RefCell<Option<UIAutomation>> = const { std::cell::RefCell::new(None) };
}

/// What Windows' own live captions (Win+Ctrl+L) show right now: the speech
/// it recognised in the sound the computer plays. None while the feature is
/// off or has nothing to show.
pub fn live_captions() -> Option<super::Caption> {
    use uiautomation::types::{TreeScope, UIProperty};
    use uiautomation::variants::Variant;

    use windows::core::HSTRING;
    use windows::Win32::UI::WindowsAndMessaging::FindWindowW;

    let handle = unsafe { FindWindowW(&HSTRING::from(CAPTIONS_WINDOW), None) }.ok().filter(|window| !window.0.is_null())?;
    let text = CAPTIONS_UIA.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_none() {
            *slot = UIAutomation::new().ok();
        }
        let window = match slot.as_ref()?.element_from_handle(uiautomation::types::Handle::from(handle.0 as isize)) {
            Ok(el) => el,
            Err(_) => {
                // Reinitialise thread-local UIA on COM error so subsequent ticks recover.
                *slot = UIAutomation::new().ok();
                slot.as_ref()?.element_from_handle(uiautomation::types::Handle::from(handle.0 as isize)).ok()?
            }
        };
        let condition = slot.as_ref()?.create_property_condition(UIProperty::AutomationId, Variant::from("CaptionsTextBlock"), None).ok()?;
        window.find_first(TreeScope::Descendants, &condition).ok()?.get_name().ok()
    })?;
    // From the window itself: it may sit off the screen, where the accessibility tree reports no bounds.
    let mut bounds = windows::Win32::Foundation::RECT::default();
    unsafe { windows::Win32::UI::WindowsAndMessaging::GetWindowRect(handle, &mut bounds) }.ok()?;
    let rect = Rect { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom };
    Some(super::Caption { text, rect })
}

fn captions_window() -> Option<HWND> {
    use windows::core::HSTRING;
    use windows::Win32::UI::WindowsAndMessaging::FindWindowW;
    unsafe { FindWindowW(&HSTRING::from(CAPTIONS_WINDOW), None) }.ok().filter(|window| !window.0.is_null())
}

/// Far enough to the left to be on no screen.
const CAPTIONS_AWAY: i32 = -30000;
/// Where the captions window was before `hide_live_captions` moved it away.
static CAPTIONS_HOME: parking_lot::Mutex<Option<(i32, i32)>> = parking_lot::Mutex::new(None);

/// Moves the captions window off the screen, where it keeps listening, or
/// back to where it was. Returns whether the window is now where asked.
pub fn hide_live_captions(hide: bool) -> bool {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, SWP_NOZORDER};
    let Some(window) = captions_window() else { return false };
    let mut home = CAPTIONS_HOME.lock();
    let mut rect = RECT::default();
    let target = unsafe {
        if GetWindowRect(window, &mut rect).is_err() {
            return false;
        }
        if hide {
            // Only the place it had before we first moved it counts.
            if home.is_none() {
                *home = Some((rect.left, rect.top));
            }
            (CAPTIONS_AWAY, rect.top)
        } else {
            match home.take() {
                Some(place) => place,
                None => return true,
            }
        }
    };
    unsafe { SetWindowPos(window, None, target.0, target.1, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE).is_ok() }
}

/// Closes the captions window.
pub fn close_live_captions() {
    use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
    if let Some(window) = captions_window() {
        unsafe {
            let _ = PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
}

const CAPTIONS_KEY: &str = r"HKCU\Software\Microsoft\LiveCaptions\UI";

/// The language Live Captions listens for ("en-US"), and the speech packs this user has.
pub fn caption_languages() -> (String, Vec<String>) {
    use std::os::windows::process::CommandExt;
    let current = std::process::Command::new("reg")
        .args(["query", CAPTIONS_KEY, "/v", "CaptionLanguage"])
        .creation_flags(0x0800_0000)
        .output()
        .ok()
        .and_then(|out| String::from_utf8_lossy(&out.stdout).split_whitespace().last().map(str::to_string))
        .filter(|lang| lang.contains('-'))
        .unwrap_or_default();
    let packages = std::env::var("LOCALAPPDATA").map(|dir| std::path::PathBuf::from(dir).join("Packages")).unwrap_or_default();
    let installed = std::fs::read_dir(packages)
        .map(|entries| {
            entries
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    name.strip_prefix("MicrosoftWindows.Speech.")?.split('.').next().map(str::to_string)
                })
                .collect()
        })
        .unwrap_or_default();
    (current, installed)
}

/// Makes Live Captions listen for `language`, closing it first when it runs with another one
/// (it reads the setting only when it starts). Returns whether the speech pack still has to be
/// downloaded: Live Captions then offers the download itself.
pub fn set_caption_language(language: &str) -> bool {
    use std::os::windows::process::CommandExt;
    let (current, installed) = caption_languages();
    if !current.eq_ignore_ascii_case(language) {
        if captions_window().is_some() {
            close_live_captions();
            for _ in 0..30 {
                if captions_window().is_none() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        }
        let _ = std::process::Command::new("reg")
            .args(["add", CAPTIONS_KEY, "/v", "CaptionLanguage", "/t", "REG_SZ", "/d", language, "/f"])
            .creation_flags(0x0800_0000)
            .status();
    }
    !installed.iter().any(|lang| lang.eq_ignore_ascii_case(language))
}

/// Opens Windows' live captions unless they are already on screen. Returns
/// whether they had to be opened.
pub fn start_live_captions() -> anyhow::Result<bool> {
    if captions_window().is_some() {
        return Ok(false);
    }
    let system = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
    std::process::Command::new(format!("{system}\\System32\\LiveCaptions.exe"))
        .spawn()
        .map_err(|_| anyhow::anyhow!("{}", crate::ui_format!("Máy này không có Live Captions (cần Windows 11 22H2 trở lên)", "Live Captions is unavailable (requires Windows 11 22H2 or later)")))?;
    Ok(true)
}

// --------------------------------------------------------------- clipboard

/// A number that changes whenever the clipboard does.
pub fn clipboard_change() -> u64 {
    unsafe { GetClipboardSequenceNumber() as u64 }
}

fn is_concealed_clipboard(exclude_monitor_present: bool, can_include_history: Option<u32>) -> bool {
    exclude_monitor_present || can_include_history == Some(0)
}

fn clipboard_dword(format: u32) -> Option<u32> {
    use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard};
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    unsafe {
        if format == 0 || !IsClipboardFormatAvailable(format).is_ok() {
            return None;
        }
        if !OpenClipboard(None).is_ok() {
            return None;
        }
        let value = GetClipboardData(format).ok().and_then(|handle| {
            let hglobal = windows::Win32::Foundation::HGLOBAL(handle.0);
            let size = GlobalSize(hglobal);
            if size < 4 {
                return None;
            }
            let ptr = GlobalLock(hglobal);
            if ptr.is_null() {
                return None;
            }
            let raw = std::slice::from_raw_parts(ptr as *const u8, 4);
            let dword = u32::from_ne_bytes([raw[0], raw[1], raw[2], raw[3]]);
            let _ = GlobalUnlock(hglobal);
            Some(dword)
        });
        let _ = CloseClipboard();
        value
    }
}

/// Whether the app that copied asked clipboard histories to leave this out
/// (password managers do).
pub fn clipboard_concealed() -> bool {
    use windows::core::w;
    use windows::Win32::System::DataExchange::{IsClipboardFormatAvailable, RegisterClipboardFormatW};
    unsafe {
        let exclude = RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing"));
        let exclude_present = exclude != 0 && IsClipboardFormatAvailable(exclude).is_ok();
        let history = RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory"));
        let history_flag = clipboard_dword(history);
        is_concealed_clipboard(exclude_present, history_flag)
    }
}

/// Whether the clipboard holds an image (bitmap, DIB, or PNG) rather than
/// text. The board saves a placeholder so the image can be pasted back.
pub fn clipboard_has_image() -> bool {
    use windows::Win32::System::DataExchange::IsClipboardFormatAvailable;
    use windows::Win32::System::Ole::{CF_BITMAP, CF_DIB, CF_DIBV5};
    // Also check PNG format registered by many apps (e.g. Snipping Tool).
    use windows::core::w;
    use windows::Win32::System::DataExchange::RegisterClipboardFormatW;
    unsafe {
        if IsClipboardFormatAvailable(CF_BITMAP.0 as u32).is_ok()
            || IsClipboardFormatAvailable(CF_DIB.0 as u32).is_ok()
            || IsClipboardFormatAvailable(CF_DIBV5.0 as u32).is_ok()
        {
            return true;
        }
        let png = RegisterClipboardFormatW(w!("PNG"));
        png != 0 && IsClipboardFormatAvailable(png).is_ok()
    }
}

/// Reads rich text (HTML) from the clipboard if available.
pub fn clipboard_html() -> Option<String> {
    use windows::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
    };
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize};
    use windows::core::w;
    unsafe {
        let format = RegisterClipboardFormatW(w!("HTML Format"));
        if format == 0 || !IsClipboardFormatAvailable(format).is_ok() {
            return None;
        }
        if !OpenClipboard(None).is_ok() {
            return None;
        }
        let handle = GetClipboardData(format);
        if handle.is_err() {
            let _ = CloseClipboard();
            return None;
        }
        let hglobal = windows::Win32::Foundation::HGLOBAL(handle.unwrap().0);
        let ptr = GlobalLock(hglobal);
        if ptr.is_null() {
            let _ = CloseClipboard();
            return None;
        }
        let bytes = std::slice::from_raw_parts(ptr as *const u8, GlobalSize(hglobal)).to_vec();
        let _ = windows::Win32::System::Memory::GlobalUnlock(hglobal);
        let _ = CloseClipboard();
        parse_clipboard_html(&bytes)
    }
}

fn parse_clipboard_html(bytes: &[u8]) -> Option<String> {
    let bytes = bytes.split(|byte| *byte == 0).next()?;
    let raw = std::str::from_utf8(bytes).ok()?;
    let html_start = raw.find('<')?;
    let header = &raw[..html_start];
    let offset = |key: &str| -> Option<usize> {
        header.lines().find_map(|line| line.strip_prefix(key)?.trim().parse().ok())
    };
    for (start, end) in [("StartFragment:", "EndFragment:"), ("StartHTML:", "EndHTML:")] {
        if let (Some(start), Some(end)) = (offset(start), offset(end)) {
            if start >= html_start && start < end {
                if let Some(fragment) = raw.get(start..end) {
                    return Some(fragment.to_owned());
                }
            }
        }
    }
    Some(raw[html_start..].to_owned())
}

/// Sets rich text (HTML) and plain text fallback to the clipboard.
pub fn set_clipboard_html(html: &str, text: &str) -> anyhow::Result<()> {
    let mut cb = arboard::Clipboard::new()?;
    cb.set_html(html, Some(text))?;
    Ok(())
}


/// The window in front, to come back to with `activate`.
pub fn foreground_handle() -> isize {
    unsafe { GetForegroundWindow().0 as isize }
}

/// Brings a window back in front. Windows only allows this while one of our
/// own windows is the one in front.
pub fn activate(handle: isize) {
    use windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
    if handle != 0 {
        unsafe {
            let _ = SetForegroundWindow(HWND(handle as *mut c_void));
        }
    }
}

/// Presses Ctrl+V in the window in front.
pub fn send_paste() {
    use windows::Win32::UI::Input::KeyboardAndMouse::VK_V;
    std::thread::sleep(Duration::from_millis(120));
    release_held_modifiers();
    let ctrl_held = key_down(VK_CONTROL);
    let mut inputs = Vec::with_capacity(4);
    if !ctrl_held {
        inputs.push(key_input(VK_CONTROL, false));
    }
    inputs.push(key_input(VK_V, false));
    inputs.push(key_input(VK_V, true));
    if !ctrl_held {
        inputs.push(key_input(VK_CONTROL, true));
    }
    send(&inputs);
}

#[cfg(test)]
mod caption_tests {
    /// Prints what the live captions show; needs them open and something speaking.
    #[test]
    #[ignore]
    fn reads_the_live_captions() {
        for _ in 0..12 {
            std::thread::sleep(std::time::Duration::from_millis(500));
            println!("{:?}", super::live_captions().map(|caption| (caption.text, caption.rect)));
        }
    }
}

#[cfg(test)]
mod ocr_tests {
    use super::*;

    #[test]
    fn small_pictures_are_magnified_within_the_limit() {
        assert_eq!(magnification(800, 600), 1);
        assert_eq!(magnification(90, 28), 4);
        assert_eq!(magnification(300, 100), 2);
        // A long thin strip may not grow past what the recogniser accepts.
        assert_eq!(magnification(3000, 30), 2);
        assert_eq!(magnification(7990, 20), 1);
    }

    #[test]
    fn enlarging_keeps_the_picture_inside_a_margin() {
        // Two pixels: black, then white, on a black corner.
        let pixels = [0, 0, 0, 255, 255, 255, 255, 255];
        let (out, width, height) = enlarge(&pixels, 2, 1, 4);
        assert_eq!((width, height), (8 + 2 * OCR_MARGIN, 4 + 2 * OCR_MARGIN));
        let at = |x: i32, y: i32| out[((y * width + x) * 4) as usize];
        assert_eq!(at(0, 0), 0);
        assert_eq!(at(OCR_MARGIN, OCR_MARGIN), 0);
        assert_eq!(at(OCR_MARGIN + 7, OCR_MARGIN + 3), 255);
        assert_eq!(at(width - 1, height - 1), 0);
    }

    /// Reads the screen rectangle given as `QT_OCR_RECT=left,top,right,bottom`.
    #[test]
    #[ignore]
    fn reads_a_screen_rectangle() {
        let numbers: Vec<i32> = std::env::var("QT_OCR_RECT").unwrap().split(',').map(|n| n.parse().unwrap()).collect();
        let rect = Rect { left: numbers[0], top: numbers[1], right: numbers[2], bottom: numbers[3] };
        println!("magnified {}x: {:?}", magnification(rect.right - rect.left, rect.bottom - rect.top), ocr_lines(rect, None).unwrap());
    }
}


pub fn start_live_captions_owned(_generation: u64) -> anyhow::Result<bool> { start_live_captions() }
pub fn close_live_captions_owned(_generation: u64) { close_live_captions(); }
pub fn live_captions_error(_generation: u64) -> Option<String> { None }

pub fn monitor_at(app: &tauri::AppHandle, x: i32, y: i32) -> (Rect, f64) {
    let monitor = app
        .monitor_from_point(x as f64, y as f64)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());
    match monitor {
        Some(m) => {
            let area = m.work_area();
            (
                Rect {
                    left: area.position.x,
                    top: area.position.y,
                    right: area.position.x + area.size.width as i32,
                    bottom: area.position.y + area.size.height as i32,
                },
                m.scale_factor(),
            )
        }
        None => (Rect { left: 0, top: 0, right: 1920, bottom: 1080 }, 1.0),
    }
}

pub fn monitor_full_at(app: &tauri::AppHandle, x: i32, y: i32) -> Option<(Rect, f64)> {
    let monitor = app
        .monitor_from_point(x as f64, y as f64)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let (position, size) = (*monitor.position(), *monitor.size());
    Some((
        Rect {
            left: position.x,
            top: position.y,
            right: position.x + size.width as i32,
            bottom: position.y + size.height as i32,
        },
        monitor.scale_factor(),
    ))
}

pub fn set_window_bounds(window: &tauri::WebviewWindow, rect: Rect) {
    let w = (rect.right - rect.left).max(1) as u32;
    let h = (rect.bottom - rect.top).max(1) as u32;
    let _ = window.set_size(tauri::PhysicalSize::new(w, h));
    let _ = window.set_position(tauri::PhysicalPosition::new(rect.left, rect.top));
}

pub fn set_window_pos(window: &tauri::WebviewWindow, x: i32, y: i32) {
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
}

pub fn window_bounds(window: &tauri::WebviewWindow) -> Option<Rect> {
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(Rect {
        left: position.x,
        top: position.y,
        right: position.x + size.width as i32,
        bottom: position.y + size.height as i32,
    })
}

pub fn screen_access_check() -> anyhow::Result<()> {
    Ok(())
}

pub fn permissions() -> super::Permissions {
    super::Permissions {
        accessibility: true,
        input_monitoring: true,
        screen_recording: true,
        speech_recognition: true,
    }
}

pub fn open_privacy_settings(_kind: &str) {}

pub fn prepare_capture_overlay(_window: &tauri::WebviewWindow) {}

pub fn show_clipboard_window(window: &tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.set_focus();
}

pub fn register_services(_app: &tauri::AppHandle) {}

pub fn apply_main_vibrancy(_window: &tauri::WebviewWindow) {}

pub fn save_export_file(app: &tauri::AppHandle, filename: &str, content: &str) -> anyhow::Result<Option<String>> {
    use tauri::Manager;
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().document_dir())
        .unwrap_or_else(|_| std::env::temp_dir());
    std::fs::create_dir_all(&dir)?;
    let safe = std::path::Path::new(filename)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("swipelate-export.txt");
    let path = dir.join(safe);
    let mut bytes = Vec::with_capacity(content.len() + 3);
    if safe.ends_with(".csv") && !content.starts_with('\u{FEFF}') {
        bytes.extend_from_slice(b"\xEF\xBB\xBF");
    }
    bytes.extend_from_slice(content.as_bytes());
    std::fs::write(&path, bytes)?;
    Ok(Some(path.display().to_string()))
}

#[cfg(test)]
mod clipboard_tests {
    use super::*;

    #[test]
    fn cf_html_never_returns_headers_or_splits_utf8() {
        assert_eq!(parse_clipboard_html(b"Version:0.9\r\nStartHTML:0\r\n<p>hello</p>"), Some("<p>hello</p>".into()));
        assert_eq!(parse_clipboard_html(b"Version:0.9\r\nStartFragment:0\r\nEndFragment:999"), None);
        let html = "<b>\u{1ebf}\u{4e2d}</b>";
        let header = "Version:0.9\r\nStartFragment:0000000000\r\nEndFragment:0000000000\r\n";
        let start = header.len();
        let raw = format!("Version:0.9\r\nStartFragment:{start:010}\r\nEndFragment:{:010}\r\n{html}", start + html.len());
        assert_eq!(parse_clipboard_html(raw.as_bytes()), Some(html.into()));
        let broken = raw.replace(&format!("StartFragment:{start:010}"), &format!("StartFragment:{:010}", start + 4));
        assert_eq!(parse_clipboard_html(broken.as_bytes()), Some(html.into()));
    }

    #[test]
    fn recognizes_concealed_and_history_excluded_formats() {
        assert!(is_concealed_clipboard(true, None));
        assert!(is_concealed_clipboard(true, Some(1)));
        assert!(is_concealed_clipboard(false, Some(0)));
        assert!(!is_concealed_clipboard(false, Some(1)));
        assert!(!is_concealed_clipboard(false, None));
    }

    #[test]
    #[ignore = "uses the system clipboard; run manually with no concurrent clipboard users"]
    fn writes_multibyte_cf_html_and_plain_text() {
        let text = "Ti\u{1ebf}ng Vi\u{1ec7}t \u{4e2d}\u{6587}";
        let html = format!("<b>{text}</b>");
        set_clipboard_html(&html, text).unwrap();
        assert_eq!(arboard::Clipboard::new().unwrap().get_text().unwrap(), text);
        // Reading the fragment uses CF_HTML byte offsets, not character counts.
        assert_eq!(clipboard_html().as_deref(), Some(html.as_str()));
    }
}

/// Read only when the user opts in to sharing the computer name.
pub fn computer_name() -> String { std::env::var("COMPUTERNAME").unwrap_or_default() }
