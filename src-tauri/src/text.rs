//! Shared sanitization at the popup boundary, preserving meaningful Unicode and layout.
fn keep_char(chars: &[char], i: usize) -> bool {
    let c = chars[i];
    if (c.is_control() && c != '\n' && c != '\t')
        || matches!(c, '\u{fffc}' | '\u{fffd}' | '\u{200b}' | '\u{feff}' | '\u{2060}' | '\u{00ad}')
    {
        return false;
    }
    if matches!(c, '\u{200c}' | '\u{200d}' | '\u{fe0e}' | '\u{fe0f}') {
        let before = i.checked_sub(1).and_then(|j| chars.get(j)).copied();
        let after = chars.get(i + 1).copied();
        let useful = |x: char| x.is_alphanumeric() || x as u32 >= 0x2600;
        if !before.is_some_and(useful) || (matches!(c, '\u{200c}' | '\u{200d}') && !after.is_some_and(useful)) {
            return false;
        }
    }
    true
}

pub fn clean(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let chars: Vec<char> = normalized.chars().collect();
    chars.iter().enumerate().filter(|&(i, _)| keep_char(&chars, i)).map(|(_, &c)| c).collect()
}

/// Applies the exact same character sanitization as `clean` across styled spans,
/// preserving boundary context (e.g. ZWJ/VS16 across adjacent runs) and merging equal styles.
pub fn clean_styled<T: Copy + PartialEq>(parts: &[(&str, T)]) -> Vec<(String, T)> {
    let mut chars = Vec::new();
    let mut tags = Vec::new();
    let mut pending_cr: Option<T> = None;
    for &(text, tag) in parts {
        for c in text.chars() {
            if let Some(cr_tag) = pending_cr.take() {
                if c == '\n' {
                    chars.push('\n');
                    tags.push(tag);
                    continue;
                }
                chars.push('\n');
                tags.push(cr_tag);
            }
            if c == '\r' {
                pending_cr = Some(tag);
            } else {
                chars.push(c);
                tags.push(tag);
            }
        }
    }
    if let Some(cr_tag) = pending_cr {
        chars.push('\n');
        tags.push(cr_tag);
    }

    let mut out: Vec<(String, T)> = Vec::new();
    for (i, (&c, &tag)) in chars.iter().zip(&tags).enumerate() {
        if !keep_char(&chars, i) {
            continue;
        }
        if let Some((last_text, last_tag)) = out.last_mut() {
            if *last_tag == tag {
                last_text.push(c);
                continue;
            }
        }
        let mut s = String::new();
        s.push(c);
        out.push((s, tag));
    }
    out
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
