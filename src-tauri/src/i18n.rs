//! UI language for native messages, including blocking engine workers.
use std::sync::atomic::{AtomicBool, Ordering};
static ENGLISH: AtomicBool = AtomicBool::new(false);
pub fn set_language(ui: &str) { ENGLISH.store(ui == "en", Ordering::Relaxed); }
pub fn text<'a>(vi: &'a str, en: &'a str) -> &'a str {
    crate::engine::pro::tr(if ENGLISH.load(Ordering::Relaxed) { "en" } else { "vi" }, vi, en)
}
#[macro_export]
macro_rules! ui_format {
    ($vi:literal, $en:literal $(, $args:expr)* $(,)?) => {
        $crate::i18n::text(&format!($vi $(, $args)*), &format!($en $(, $args)*)).to_string()
    };
}
