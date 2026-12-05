//! OS-specific pieces: reading the selection, the global mouse hook and the
//! non-activating overlay window. Each OS module exposes the same functions.

pub(crate) mod diagnostics;

use serde::Serialize;

/// A screen capture returned no image. Live capture may retry this briefly;
/// permission and OCR errors must still be reported immediately.
#[derive(Debug)]
pub(crate) struct CaptureUnavailable;

impl std::fmt::Display for CaptureUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(crate::i18n::text("không chụp được màn hình", "could not capture the screen"))
    }
}

impl std::error::Error for CaptureUnavailable {}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::*;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use self::macos::*;

/// Screen rectangle in physical pixels.
#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub fn point(x: i32, y: i32) -> Self {
        Rect { left: x, top: y, right: x, bottom: y }
    }

    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    pub fn union(&self, other: &Rect) -> Rect {
        Rect {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }
}

/// Speech the system recognised, and where its captions are on screen.
#[derive(Clone, Debug)]
pub struct Caption {
    pub text: String,
    pub rect: Rect,
}

#[derive(Clone, Debug)]
pub struct Selection {
    pub text: String,
    /// Bounding box of the selected text, when the app exposes it.
    pub rect: Option<Rect>,
    /// The sentence around a short selection, for explaining a word in context.
    pub context: Option<String>,
}

/// Text and optional HTML captured from the clipboard via the copy fallback.
#[derive(Clone, Debug)]
pub struct Copied {
    pub text: String,
    pub html: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Permissions {
    pub accessibility: bool,
    pub input_monitoring: bool,
    pub screen_recording: bool,
    pub speech_recognition: bool,
}

#[derive(Clone, Copy, Debug)]
pub enum MouseEvent {
    LeftDown { x: i32, y: i32 },
    LeftUp { x: i32, y: i32 },
    OtherDown { x: i32, y: i32 },
    Wheel { x: i32, y: i32 },
}

pub(crate) fn non_empty_selection(text: String, rect: Option<Rect>, context: Option<String>) -> Option<Selection> {
    (!crate::text::clean(&text).is_empty()).then_some(Selection { text, rect, context })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitespace_or_invisible_selection_is_none() {
        assert!(non_empty_selection("".into(), None, None).is_none());
        assert!(non_empty_selection("   \t\r\n ".into(), None, None).is_none());
        assert!(non_empty_selection("\u{fffc}\u{200b}".into(), None, None).is_none());

        let kept = non_empty_selection("word ".into(), None, None).unwrap();
        assert_eq!(kept.text, "word ");
    }

    #[test]
    fn windows_and_macos_expose_same_public_functions() {
        use std::collections::BTreeSet;
        let extract = |src: &str| -> BTreeSet<String> {
            src.lines()
                .filter_map(|line| {
                    let rest = line.trim_start().strip_prefix("pub fn ")?;
                    let name = rest.split(|c: char| !c.is_alphanumeric() && c != '_').next()?;
                    (!name.is_empty()).then(|| name.to_string())
                })
                .collect()
        };
        let win = extract(include_str!("windows.rs"));
        let mac = extract(include_str!("macos.rs"));
        let only_win: Vec<_> = win.difference(&mac).collect();
        let only_mac: Vec<_> = mac.difference(&win).collect();
        assert!(
            only_win.is_empty() && only_mac.is_empty(),
            "Platform parity mismatch! only in windows.rs: {only_win:?}; only in macos.rs: {only_mac:?}"
        );
    }
}
