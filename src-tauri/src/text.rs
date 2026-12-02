//! Shared sanitization at the popup boundary, preserving meaningful Unicode and layout.

fn is_stripped(c: char) -> bool {
    (c.is_control() && c != '\n' && c != '\t')
        || matches!(c, '\u{fffc}' | '\u{fffd}' | '\u{200b}' | '\u{feff}' | '\u{2060}' | '\u{00ad}')
}

fn is_joiner(c: char) -> bool {
    matches!(c, '\u{200c}' | '\u{200d}')
}

fn is_vs(c: char) -> bool {
    matches!(c, '\u{fe0e}' | '\u{fe0f}')
}

pub(crate) fn is_combining_mark(c: char) -> bool {
    let u = c as u32;
    matches!(
        u,
        0x0300..=0x036f
            | 0x0483..=0x0489
            | 0x0591..=0x05c7
            | 0x0610..=0x061a
            | 0x064b..=0x065f
            | 0x0670
            | 0x06d6..=0x06ed
            | 0x0711
            | 0x0730..=0x074a
            | 0x07a6..=0x07b0
            | 0x0900..=0x0963
            | 0x0966..=0x0dff
            | 0x0e31
            | 0x0e34..=0x0e3a
            | 0x0e47..=0x0e4e
            | 0x0eb1
            | 0x0eb4..=0x0ebc
            | 0x0ec8..=0x0ecd
            | 0x0f18..=0x0f19
            | 0x0f35
            | 0x0f37
            | 0x0f39
            | 0x0f71..=0x0f87
            | 0x0f8d..=0x0fbc
            | 0x102b..=0x103e
            | 0x1056..=0x1059
            | 0x105e..=0x1060
            | 0x1062..=0x1064
            | 0x1067..=0x106d
            | 0x1071..=0x1074
            | 0x1082..=0x108d
            | 0x1712..=0x1715
            | 0x1732..=0x1734
            | 0x1752..=0x1753
            | 0x1772..=0x1773
            | 0x17b4..=0x17d3
            | 0x17dd
            | 0x1ab0..=0x1aff
            | 0x1dc0..=0x1dff
            | 0x20d0..=0x20ff
            | 0xfe20..=0xfe2f
            | 0x11000..=0x11fff
    ) && !c.is_alphanumeric()
}

fn is_useful_base(c: char) -> bool {
    if is_stripped(c) || is_joiner(c) || is_vs(c) {
        return false;
    }
    let u = c as u32;
    if (0xfe00..=0xfe0f).contains(&u) || (0xfff0..=0xffff).contains(&u) {
        return false;
    }
    c.is_alphanumeric() || u >= 0x2600
}

fn keep_char(chars: &[char], i: usize) -> bool {
    let c = chars[i];
    if is_stripped(c) {
        return false;
    }
    if is_vs(c) {
        let before = i.checked_sub(1).and_then(|j| chars.get(j)).copied();
        return before.is_some_and(|b| is_useful_base(b) || matches!(b, '#' | '*'));
    }
    if is_joiner(c) {
        let mut j = i;
        let mut before = None;
        while let Some(prev_idx) = j.checked_sub(1) {
            let prev = chars[prev_idx];
            if is_vs(prev) || is_combining_mark(prev) {
                j = prev_idx;
                continue;
            }
            before = Some(prev);
            break;
        }
        let after = chars.get(i + 1).copied();
        return before.is_some_and(is_useful_base) && after.is_some_and(is_useful_base);
    }
    true
}

fn sanitize_chars(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let chars: Vec<char> = normalized.chars().collect();
    chars.iter().enumerate().filter(|&(i, _)| keep_char(&chars, i)).map(|(_, &c)| c).collect()
}

/// Trims outer blank lines and trailing whitespace at the popup boundary while keeping
/// first-line indentation of multi-line text and interior layout; single-line text is fully trimmed.
fn trim_boundary(text: &str) -> String {
    let mut lines: Vec<&str> = text.split('\n').collect();
    let first = lines.iter().position(|line| !line.trim().is_empty()).unwrap_or(lines.len());
    lines.drain(..first);
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    if lines.is_empty() {
        return String::new();
    }
    if lines.len() == 1 {
        return lines[0].trim().to_string();
    }
    if let Some(last) = lines.last_mut() {
        *last = last.trim_end();
    }
    lines.join("\n")
}

pub fn clean(text: &str) -> String {
    trim_boundary(&sanitize_chars(text))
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

    #[test]
    fn removes_objects_and_controls_preserves_layout() {
        assert_eq!(clean("  - a\r\n\r\n\t\u{fffc}b\0\u{fffd}\u{200b}"), "  - a\n\n\tb");
        assert!(clean("\u{fffc}\u{fffd}\u{200b}\u{200d}\u{fe0f}").trim().is_empty());
    }

    #[test]
    fn preserves_script_and_emoji_joiners() {
        let persian_zwnj = "\u{0645}\u{06cc}\u{200c}\u{062e}\u{0648}\u{0627}\u{0647}\u{0645}";
        let devanagari_zwj = "\u{0915}\u{094d}\u{200d}\u{0937}";
        let family_zwj = "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}\u{200d}\u{1f466}";
        let skin_tone_zwj = "\u{1f469}\u{1f3fd}\u{200d}\u{1f4bb}";
        let heart_vs16 = "\u{2764}\u{fe0f}";
        let heart_vs16_zwj = "\u{2764}\u{fe0f}\u{200d}\u{1f525}";

        for text in [persian_zwnj, devanagari_zwj, family_zwj, skin_tone_zwj, heart_vs16, heart_vs16_zwj] {
            assert_eq!(clean(text), text);
        }

        // Orphan VS16 / ZWJ without a valid base or target are still stripped.
        assert_eq!(clean(" \u{fe0f}\u{200d}\u{1f525}"), "\u{1f525}");
        assert_eq!(clean("\u{200d}a\u{200d}"), "a");
    }

    #[test]
    fn trims_outer_blank_lines_and_trailing_ws_keeping_multiline_indent() {
        // Single-line selections (even with outer blank lines) are fully trimmed.
        assert_eq!(clean("word "), "word");
        assert_eq!(clean("  hello world  "), "hello world");
        assert_eq!(clean("\n\n  word \t \n\n"), "word");
        assert_eq!(clean("   \n\t  \n "), "");

        // Multi-line selections keep first-line indentation and interior layout,
        // while trimming outer blank lines and trailing whitespace at the boundary.
        assert_eq!(clean("\n \n  - First\n\t\n  Second \t \n \n"), "  - First\n\t\n  Second");
        assert_eq!(clean("  line 1\nline 2  "), "  line 1\nline 2");
    }
}
