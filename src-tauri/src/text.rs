//! Shared sanitization at the popup boundary, preserving meaningful Unicode and layout.
pub fn clean(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let chars: Vec<char> = normalized.chars().collect();
    chars.iter().enumerate().filter_map(|(i, &c)| {
        if (c.is_control() && c != '\n' && c != '\t') || matches!(c, '\u{fffc}' | '\u{fffd}' | '\u{200b}' | '\u{feff}' | '\u{2060}' | '\u{00ad}') { return None; }
        if matches!(c, '\u{200c}' | '\u{200d}' | '\u{fe0e}' | '\u{fe0f}') {
            let before = i.checked_sub(1).and_then(|j| chars.get(j)).copied();
            let after = chars.get(i + 1).copied();
            let useful = |x: char| x.is_alphanumeric() || x as u32 >= 0x2600;
            if !before.is_some_and(useful) || (matches!(c, '\u{200c}' | '\u{200d}') && !after.is_some_and(useful)) { return None; }
        }
        Some(c)
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn removes_objects_and_controls_preserves_layout() {
        assert_eq!(clean("  - a\r\n\r\n\t\u{fffc}b\0\u{fffd}\u{200b}"), "  - a\n\n\tb");
        assert!(clean("\u{fffc}\u{fffd}\u{200b}\u{200d}\u{fe0f}").trim().is_empty());
    }
    #[test] fn preserves_script_and_emoji_joiners() {
        for text in ["?????", "??", "??????", "????"] { assert_eq!(clean(text), text); }
    }
}
