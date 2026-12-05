//! ScreenCaptureKit on macOS 14+. Load at runtime to keep macOS 11–13 working.
//! Excluding the app explicitly avoids depending on the overlay's window order.

use super::*;
use block2::RcBlock;
use objc2::runtime::AnyClass;
use std::sync::{OnceLock, mpsc};

unsafe extern "C" {
    fn dlopen(path: *const c_char, mode: i32) -> *mut c_void;
    fn CGImageRetain(image: *mut CGImageOpaque) -> *mut CGImageOpaque;
}

fn available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| unsafe {
        // Keep the framework loaded for the process lifetime. No link dependency
        // on a framework that does not exist on the oldest supported macOS.
        !dlopen(c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit".as_ptr(), 1).is_null()
            && AnyClass::get(c"SCScreenshotManager").is_some()
    })
}

unsafe fn error_message(error: *mut AnyObject) -> String {
    if error.is_null() {
        return crate::i18n::text("ScreenCaptureKit không trả ảnh", "ScreenCaptureKit returned no image").into();
    }
    let description: *mut AnyObject = msg_send![error, localizedDescription];
    let utf8: *const c_char = msg_send![description, UTF8String];
    let code: isize = msg_send![error, code];
    if utf8.is_null() { crate::ui_format!("ScreenCaptureKit lỗi {code}", "ScreenCaptureKit error {code}") }
    else { format!("ScreenCaptureKit ({code}): {}", CStr::from_ptr(utf8).to_string_lossy()) }
}

struct Content(usize);
impl Drop for Content {
    fn drop(&mut self) { unsafe { let _: () = msg_send![self.0 as *mut AnyObject, release]; } }
}

/// Owns a reference to an immutable CGImage, transferred from the callback.
struct Image(usize);
impl Drop for Image {
    fn drop(&mut self) { unsafe { CGImageRelease(self.0 as *mut CGImageOpaque); } }
}

struct CachedFrame {
    rect: Rect,
    captured: Rect,
    exclude: bool,
    max_dim: Option<usize>,
    at: Instant,
    image: Image,
}

fn vision_rect_to_rect(r: VisionRect) -> Rect {
    let left = r.x.round() as i32;
    let top = r.y.round() as i32;
    let right = (r.x + r.width).round() as i32;
    let bottom = (r.y + r.height).round() as i32;
    Rect {
        left,
        top,
        right: right.max(left + 1),
        bottom: bottom.max(top + 1),
    }
}

fn clip_to_display(bounds: VisionRect, frame: VisionRect) -> Option<VisionRect> {
    let left = bounds.x.max(frame.x);
    let top = bounds.y.max(frame.y);
    let right = (bounds.x + bounds.width).min(frame.x + frame.width);
    let bottom = (bounds.y + bounds.height).min(frame.y + frame.height);
    let width = right - left;
    let height = bottom - top;
    (width >= 1.0 && height >= 1.0).then_some(VisionRect { x: left, y: top, width, height })
}

fn output_dimensions(clipped: VisionRect, display_scale: f64, max_dim: Option<usize>) -> (usize, usize) {
    let scale = if display_scale.is_finite() && display_scale >= 1.0 { display_scale } else { 1.0 };
    let mut w = (clipped.width * scale).round().max(1.0);
    let mut h = (clipped.height * scale).round().max(1.0);
    if let Some(limit) = max_dim.filter(|&m| m > 0) {
        let limit = limit as f64;
        let longest = w.max(h);
        if longest > limit {
            let ratio = limit / longest;
            w = (w * ratio).round().max(1.0);
            h = (h * ratio).round().max(1.0);
        }
    }
    (w as usize, h as usize)
}

pub(super) fn capture(
    rect: Rect,
    bounds: VisionRect,
    display_scale: f64,
    exclude: bool,
    max_dim: Option<usize>,
) -> Option<anyhow::Result<(*mut CGImageOpaque, Rect)>> {
    if !available() { return None; }
    // ocr_lines() and pixels() immediately following it reuse the same full-res frame.
    // CGImages are immutable; the cache owns one reference and each caller gets
    // its own reference. usize only transports ownership, never a borrowed image.
    static FRAME: parking_lot::Mutex<Option<CachedFrame>> = parking_lot::Mutex::new(None);
    let mut cache = FRAME.lock();
    let usable = cache.as_ref().filter(|f| {
        f.rect == rect
            && f.exclude == exclude
            && f.at.elapsed() < Duration::from_millis(180)
            && (f.max_dim == max_dim || f.max_dim.is_none())
    });
    if let Some(frame) = usable {
        return Some(Ok((unsafe { CGImageRetain(frame.image.0 as *mut CGImageOpaque) }, frame.captured)));
    }
    let result = autoreleasepool(|_| unsafe { capture_new(bounds, display_scale, exclude, max_dim) });
    Some(result.map(|(image, captured)| {
        *cache = Some(CachedFrame { rect, captured, exclude, max_dim, at: Instant::now(), image: Image(image as usize) });
        (unsafe { CGImageRetain(image) }, captured)
    }))
}

unsafe fn capture_new(
    bounds: VisionRect,
    display_scale: f64,
    exclude: bool,
    max_dim: Option<usize>,
) -> anyhow::Result<(*mut CGImageOpaque, Rect)> {
    let (tx, rx) = mpsc::sync_channel(1);
    let completed = RcBlock::new(move |content: *mut AnyObject, error: *mut AnyObject| {
        let result = if content.is_null() { Err(error_message(error)) } else {
            let _: *mut AnyObject = msg_send![content, retain];
            Ok(Content(content as usize))
        };
        // A timeout drops the receiver; the returned owner then releases itself.
        let _ = tx.send(result);
    });
    let shareable = AnyClass::get(c"SCShareableContent").expect("loaded ScreenCaptureKit");
    // Use onScreenWindowsOnly: false when excluding Swipelate so our process is still
    // present in `applications` even if the overlay has not finished orderFrontRegardless yet.
    let on_screen_only = !exclude;
    let _: () = msg_send![shareable, getShareableContentExcludingDesktopWindows: false, onScreenWindowsOnly: on_screen_only, completionHandler: &*completed];
    let content = rx.recv_timeout(Duration::from_secs(5)).map_err(|_| anyhow::anyhow!("{}", crate::ui_format!("ScreenCaptureKit: quá hạn lấy danh sách màn hình", "ScreenCaptureKit: timed out listing displays")))?
        .map_err(anyhow::Error::msg)?;
    let content_ptr = content.0 as *mut AnyObject;
    let displays: *mut AnyObject = msg_send![content_ptr, displays];
    let count: usize = msg_send![displays, count];
    let mut selected: Option<(*mut AnyObject, VisionRect, VisionRect, f64)> = None;
    for index in 0..count {
        let display: *mut AnyObject = msg_send![displays, objectAtIndex: index];
        let frame: VisionRect = msg_send![display, frame];
        if let Some(clipped) = clip_to_display(bounds, frame) {
            let area = clipped.width * clipped.height;
            if selected.is_none_or(|(_, _, _, best)| area > best) {
                selected = Some((display, frame, clipped, area));
            }
        }
    }
    let (display, frame, clipped, _) = selected.ok_or_else(|| anyhow::anyhow!("{}", crate::ui_format!("vùng chụp không nằm trong một màn hình", "The capture region is not within a display")))?;
    let mut excluded = Vec::new();
    if exclude {
        let applications: *mut AnyObject = msg_send![content_ptr, applications];
        let count: usize = msg_send![applications, count];
        for index in 0..count {
            let application: *mut AnyObject = msg_send![applications, objectAtIndex: index];
            let pid: i32 = msg_send![application, processID];
            if pid as u32 == std::process::id() {
                excluded.push(CFType::wrap_under_get_rule(application as CFTypeRef));
            }
        }
        if excluded.is_empty() {
            return Err(crate::platform::CaptureUnavailable.into());
        }
    }
    let excluded = CFArray::from_CFTypes(&excluded);
    let empty: *mut AnyObject = msg_send![class!(NSArray), array];
    let filter: *mut AnyObject = msg_send![AnyClass::get(c"SCContentFilter").unwrap(), alloc];
    let filter: *mut AnyObject = msg_send![filter, initWithDisplay: display, excludingApplications: excluded.as_concrete_TypeRef() as *mut AnyObject, exceptingWindows: empty];
    let filter = Content(filter as usize);
    let config: *mut AnyObject = msg_send![AnyClass::get(c"SCStreamConfiguration").unwrap(), new];
    let config = Content(config as usize);
    let config_ptr = config.0 as *mut AnyObject;
    let source = VisionRect { x: clipped.x - frame.x, y: clipped.y - frame.y, width: clipped.width, height: clipped.height };
    let (out_w, out_h) = output_dimensions(clipped, display_scale, max_dim);
    let _: () = msg_send![config_ptr, setSourceRect: source];
    let _: () = msg_send![config_ptr, setWidth: out_w];
    let _: () = msg_send![config_ptr, setHeight: out_h];
    let _: () = msg_send![config_ptr, setShowsCursor: false];
    let (tx, rx) = mpsc::sync_channel(1);
    let completed = RcBlock::new(move |image: *mut CGImageOpaque, error: *mut AnyObject| {
        let result = if image.is_null() {
            Err(if error.is_null() { None } else { Some(error_message(error)) })
        } else {
            Ok(Image(CGImageRetain(image) as usize))
        };
        let _ = tx.send(result);
    });
    let _: () = msg_send![AnyClass::get(c"SCScreenshotManager").unwrap(), captureImageWithFilter: filter.0 as *mut AnyObject, configuration: config_ptr, completionHandler: &*completed];
    let image = rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| anyhow::anyhow!("{}", crate::ui_format!("ScreenCaptureKit: quá hạn chụp màn hình", "ScreenCaptureKit: screen capture timed out")))?
        .map_err(|error| match error {
            Some(msg) => anyhow::Error::msg(msg),
            None => crate::platform::CaptureUnavailable.into(),
        })?;
    let retained = CGImageRetain(image.0 as *mut CGImageOpaque);
    Ok((retained, vision_rect_to_rect(clipped)))
}
