//! Preserve source layout after a whole-text translation, without guessing soft wraps.
pub fn prefix(line: &str) -> (&str, &str) {
    let indent = line.len() - line.trim_start_matches([' ', '\t']).len();
    let rest = &line[indent..];
    let bullet = ["- ", "* ", "\u{2022} ", "\u{2013} ", "\u{25e6} "]
        .iter()
        .find(|b| rest.starts_with(**b))
        .map_or(0, |b| b.len());
    let numbered = if bullet == 0 {
        rest.find(['.', ')'])
            .filter(|&i| i > 0 && rest[..i].chars().all(|c| c.is_ascii_digit()) && rest[i + 1..].starts_with(' '))
            .map_or(0, |i| i + 2)
    } else {
        0
    };
    line.split_at(indent + bullet + numbered)
}

pub fn restore(source: &str, translated: &str) -> Option<String> {
    let source: Vec<_> = source.split('\n').collect();
    let translated: Vec<_> = translated.split('\n').collect();
    if source.len() != translated.len() {
        return None;
    }
    source
        .iter()
        .zip(translated)
        .map(|(s, t)| {
            if s.trim().is_empty() {
                return t.trim().is_empty().then(|| s.to_string());
            }
            if t.trim().is_empty() {
                return None;
            }
            let (p, _) = prefix(s);
            let (_, body) = prefix(t);
            let trailing = &s[s.trim_end_matches([' ', '\t']).len()..];
            Some(format!("{p}{}{trailing}", body.trim()))
        })
        .collect::<Option<Vec<_>>>()
        .map(|lines| lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_blank_lines_bullets_indent_and_trailing_newline() {
        assert_eq!(
            restore("  - Hello\n\t\n1. World\n", "- Xin chào\n\nThế giới\n").unwrap(),
            "  - Xin chào\n\t\n1. Thế giới\n"
        );
        assert!(restore("one\ntwo", "một hai").is_none());
        assert!(restore("one\n\ntwo", "một\nsai\nhai").is_none());
    }

    #[test]
    fn keeps_soft_wrapped_text_together_when_engine_preserves_lines() {
        assert_eq!(
            restore("A sentence that\ncontinues here", "Một câu\ntiếp tục ở đây").unwrap(),
            "Một câu\ntiếp tục ở đây"
        );
    }

    #[test]
    fn recognises_supported_bullets_and_rejects_question_mark() {
        for b in ["- ", "* ", "\u{2022} ", "\u{2013} ", "\u{25e6} "] {
            let line = format!("  {b}Item");
            let (p, body) = prefix(&line);
            assert_eq!(p, format!("  {b}"));
            assert_eq!(body, "Item");

            let src = format!("  {b}Hello");
            let dst = format!("{b}Xin chào");
            assert_eq!(restore(&src, &dst).unwrap(), format!("  {b}Xin chào"));
        }

        assert_eq!(prefix("? Why"), ("", "? Why"));
        assert_eq!(prefix("  ? Why"), ("  ", "? Why"));
        assert_eq!(restore("? Why", "Tại sao").unwrap(), "Tại sao");
        assert_eq!(restore("  ? Why", "? Tại sao").unwrap(), "  ? Tại sao");
    }
}
