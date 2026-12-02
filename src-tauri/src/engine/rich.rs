//! Local HTML-to-runs parsing and neutral inline marker round-tripping for `Translation.rich`.

use super::Run;

const MAX_HTML_BYTES: usize = 256 * 1024;
const MAX_TAG_DEPTH: usize = 256;

type Style = (bool, bool, bool);

fn style_of(run: &Run) -> Style {
    (run.bold, run.italic, run.underline)
}

fn has_format(s: Style) -> bool {
    s.0 || s.1 || s.2
}

fn merge_runs(runs: impl IntoIterator<Item = Run>) -> Vec<Run> {
    let mut out: Vec<Run> = Vec::new();
    for run in runs {
        if run.text.is_empty() {
            continue;
        }
        if let Some(last) = out.last_mut() {
            if style_of(last) == style_of(&run) {
                last.text.push_str(&run.text);
                continue;
            }
        }
        out.push(run);
    }
    out
}

pub fn has_formatting(runs: &[Run]) -> bool {
    runs.iter().any(|r| has_format(style_of(r)))
}

pub fn validate_rich(source: &[Run], cleaned_source: &str, result: &[Run], result_text: &str) -> bool {
    !source.is_empty()
        && !result.is_empty()
        && has_formatting(source)
        && has_formatting(result)
        && joined_text(source) == cleaned_source
        && joined_text(result) == result_text
}

pub fn joined_text(runs: &[Run]) -> String {
    let mut out = String::new();
    for run in runs {
        out.push_str(&run.text);
    }
    out
}

/// Parses clipboard HTML locally into styled runs, cleans identically to `text::clean`,
/// and guarantees joined runs equal `cleaned_source` (or returns `None`).
pub fn parse_html(html: &str, cleaned_source: &str) -> Option<Vec<Run>> {
    if html.len() > MAX_HTML_BYTES {
        return None;
    }
    let raw_spans = parse_html_spans(html)?;
    if raw_spans.is_empty() {
        return None;
    }
    let refs: Vec<(&str, Style)> = raw_spans.iter().map(|(t, s)| (t.as_str(), *s)).collect();
    let cleaned = crate::text::clean_styled(&refs);
    let runs = merge_runs(cleaned.into_iter().map(|(text, (bold, italic, underline))| Run { text, bold, italic, underline }));
    if !runs.iter().any(|r| has_format(style_of(r))) {
        return None;
    }
    if joined_text(&runs) == cleaned_source {
        return Some(runs);
    }
    align_whitespace(&runs, cleaned_source)
}

/// When `CF_UNICODETEXT` and `HTML Format` differ only in whitespace (e.g. `<p>` -> `\n` vs `\n\n`,
/// or `&nbsp;` -> `' '` vs `\u{00a0}`), aligns the runs to `cleaned_source` character-by-character.
fn align_whitespace(runs: &[Run], cleaned_source: &str) -> Option<Vec<Run>> {
    let nonws: Vec<(char, Style)> = runs
        .iter()
        .flat_map(|r| {
            let s = style_of(r);
            r.text.chars().filter(|c| !c.is_whitespace()).map(move |c| (c, s))
        })
        .collect();
    let mut iter = nonws.iter().copied().peekable();
    let mut prev_style: Option<Style> = None;
    let mut out: Vec<(String, Style)> = Vec::new();

    for c in cleaned_source.chars() {
        let style = if c.is_whitespace() {
            let next_style = iter.peek().map(|&(_, s)| s);
            if c != '\n' && prev_style.is_some() && prev_style == next_style {
                prev_style.unwrap()
            } else {
                (false, false, false)
            }
        } else {
            let (rc, rs) = iter.next()?;
            if rc != c {
                return None;
            }
            prev_style = Some(rs);
            rs
        };
        if let Some((last_text, last_style)) = out.last_mut() {
            if *last_style == style {
                last_text.push(c);
                continue;
            }
        }
        let mut s = String::new();
        s.push(c);
        out.push((s, style));
    }
    if iter.next().is_some() {
        return None;
    }
    let merged = merge_runs(out.into_iter().map(|(text, (bold, italic, underline))| Run { text, bold, italic, underline }));
    if !merged.iter().any(|r| has_format(style_of(r))) {
        return None;
    }
    (joined_text(&merged) == cleaned_source).then_some(merged)
}

fn parse_html_spans(html: &str) -> Option<Vec<(String, Style)>> {
    let mut out: Vec<(String, Style)> = Vec::new();
    let mut stack: Vec<(String, Style)> = Vec::new();
    let mut style: Style = (false, false, false);
    let mut skip_until: Option<&str> = None;
    let mut pre_depth: usize = 0;
    let mut rest = html;

    let push_text = |out: &mut Vec<(String, Style)>, text: &str, s: Style| {
        if text.is_empty() {
            return;
        }
        if let Some((last, ls)) = out.last_mut() {
            if *ls == s {
                last.push_str(text);
                return;
            }
        }
        out.push((text.to_string(), s));
    };

    let ends_with_newline = |out: &[(String, Style)]| out.last().is_some_and(|(t, _)| t.ends_with('\n'));
    let has_content = |out: &[(String, Style)]| out.iter().any(|(t, _)| !t.is_empty());

    while !rest.is_empty() {
        if let Some(end_tag) = skip_until {
            if let Some(pos) = find_ascii_ci(rest, end_tag) {
                rest = &rest[pos + end_tag.len()..];
                skip_until = None;
            } else {
                break;
            }
            continue;
        }
        if let Some(lt) = rest.find('<') {
            let text_chunk = &rest[..lt];
            if !text_chunk.is_empty() {
                let decoded = decode_entities(text_chunk);
                let normalized = if pre_depth > 0 {
                    decoded
                } else {
                    collapse_html_ws(&decoded, ends_with_newline(&out) || !has_content(&out))
                };
                push_text(&mut out, &normalized, style);
            }
            rest = &rest[lt..];
            if rest.starts_with("<!--") {
                if let Some(end) = rest.find("-->") {
                    rest = &rest[end + 3..];
                } else {
                    break;
                }
                continue;
            }
            let Some(gt) = find_tag_end(rest) else { break };
            let tag_raw = &rest[1..gt];
            rest = &rest[gt + 1..];
            let trimmed = tag_raw.trim();
            if trimmed.is_empty() || trimmed.starts_with('!') || trimmed.starts_with('?') {
                continue;
            }
            if let Some(closing) = trimmed.strip_prefix('/') {
                let name = closing.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
                if name == "pre" {
                    pre_depth = pre_depth.saturating_sub(1);
                }
                if is_block_tag(&name) && has_content(&out) && !ends_with_newline(&out) {
                    push_text(&mut out, "\n", (false, false, false));
                }
                if let Some(pos) = stack.iter().rposition(|(n, _)| n == &name) {
                    style = stack[pos].1;
                    stack.truncate(pos);
                }
                continue;
            }
            let self_closing = trimmed.ends_with('/');
            let tag_body = trimmed.strip_suffix('/').unwrap_or(trimmed).trim();
            let (name, attrs) = split_tag_name_attrs(tag_body);
            let name_lc = name.to_ascii_lowercase();
            match name_lc.as_str() {
                "script" if !self_closing => {
                    skip_until = Some("</script>");
                    continue;
                }
                "style" if !self_closing => {
                    skip_until = Some("</style>");
                    continue;
                }
                "head" if !self_closing => {
                    skip_until = Some("</head>");
                    continue;
                }
                "br" => {
                    push_text(&mut out, "\n", style);
                    continue;
                }
                "hr" => {
                    if has_content(&out) && !ends_with_newline(&out) {
                        push_text(&mut out, "\n", (false, false, false));
                    }
                    continue;
                }
                _ => {}
            }
            if is_void_tag(&name_lc) || self_closing {
                continue;
            }
            if is_block_tag(&name_lc) && has_content(&out) && !ends_with_newline(&out) {
                push_text(&mut out, "\n", (false, false, false));
            }
            if name_lc == "pre" {
                pre_depth += 1;
            }
            if stack.len() >= MAX_TAG_DEPTH {
                return None;
            }
            let prev = style;
            stack.push((name_lc.clone(), prev));
            style = apply_element_style(prev, &name_lc, attrs);
        } else {
            let decoded = decode_entities(rest);
            let normalized = if pre_depth > 0 {
                decoded
            } else {
                collapse_html_ws(&decoded, ends_with_newline(&out) || !has_content(&out))
            };
            push_text(&mut out, &normalized, style);
            break;
        }
    }
    Some(out)
}

fn find_ascii_ci(haystack: &str, needle: &str) -> Option<usize> {
    let hb = haystack.as_bytes();
    let nb = needle.as_bytes();
    if nb.is_empty() || hb.len() < nb.len() {
        return None;
    }
    hb.windows(nb.len()).position(|w| w.eq_ignore_ascii_case(nb))
}

fn find_tag_end(s: &str) -> Option<usize> {
    let mut quote: Option<u8> = None;
    for (i, &b) in s.as_bytes().iter().enumerate().skip(1) {
        match (quote, b) {
            (Some(q), b) if b == q => quote = None,
            (Some(_), _) => {}
            (None, b'"' | b'\'') => quote = Some(b),
            (None, b'>') => return Some(i),
            (None, _) => {}
        }
    }
    None
}

fn split_tag_name_attrs(body: &str) -> (&str, &str) {
    match body.find(|c: char| c.is_ascii_whitespace()) {
        Some(i) => (&body[..i], body[i..].trim_start()),
        None => (body, ""),
    }
}

fn is_void_tag(name: &str) -> bool {
    matches!(name, "area" | "base" | "col" | "embed" | "img" | "input" | "link" | "meta" | "param" | "source" | "track" | "wbr")
}

fn is_block_tag(name: &str) -> bool {
    matches!(
        name,
        "p" | "div" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "tr" | "blockquote" | "pre" | "section" | "article" | "header" | "footer"
    )
}

fn apply_element_style(mut style: Style, name: &str, attrs: &str) -> Style {
    match name {
        "b" | "strong" => style.0 = true,
        "i" | "em" => style.1 = true,
        "u" | "ins" => style.2 = true,
        _ => {}
    }
    if let Some(inline_css) = extract_attr(attrs, "style") {
        let css = decode_entities(&inline_css);
        for decl in css.split(';') {
            let Some((prop, val)) = decl.split_once(':') else { continue };
            let prop = prop.trim().to_ascii_lowercase();
            let val = val.trim().to_ascii_lowercase();
            let val = val.strip_suffix("!important").unwrap_or(&val).trim();
            match prop.as_str() {
                "font-weight" => {
                    if val == "bold" || val == "bolder" {
                        style.0 = true;
                    } else if val == "normal" || val == "lighter" {
                        style.0 = false;
                    } else if let Ok(num) = val.parse::<u32>() {
                        style.0 = num >= 600;
                    }
                }
                "font-style" => {
                    if val == "italic" || val == "oblique" {
                        style.1 = true;
                    } else if val == "normal" {
                        style.1 = false;
                    }
                }
                "text-decoration" | "text-decoration-line" => {
                    if val.split_whitespace().any(|w| w == "underline") {
                        style.2 = true;
                    } else if val == "none" {
                        style.2 = false;
                    }
                }
                _ => {}
            }
        }
    }
    style
}

fn extract_attr(attrs: &str, target: &str) -> Option<String> {
    let mut rest = attrs.trim_start();
    while !rest.is_empty() {
        let name_end = rest.find(|c: char| c.is_ascii_whitespace() || c == '=').unwrap_or(rest.len());
        let name = &rest[..name_end];
        rest = rest[name_end..].trim_start();
        if !rest.starts_with('=') {
            continue;
        }
        rest = rest[1..].trim_start();
        let (val, next) = if let Some(after_q) = rest.strip_prefix('"') {
            let end = after_q.find('"').unwrap_or(after_q.len());
            (&after_q[..end], after_q.get(end + 1..).unwrap_or(""))
        } else if let Some(after_q) = rest.strip_prefix('\'') {
            let end = after_q.find('\'').unwrap_or(after_q.len());
            (&after_q[..end], after_q.get(end + 1..).unwrap_or(""))
        } else {
            let end = rest.find(|c: char| c.is_ascii_whitespace()).unwrap_or(rest.len());
            (&rest[..end], &rest[end..])
        };
        if name.eq_ignore_ascii_case(target) {
            return Some(val.to_string());
        }
        rest = next.trim_start();
    }
    None
}

fn collapse_html_ws(text: &str, at_line_start: bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pending_space = false;
    let mut started = !at_line_start;
    for c in text.chars() {
        if matches!(c, ' ' | '\t' | '\n' | '\r') {
            if started {
                pending_space = true;
            }
        } else {
            if pending_space {
                out.push(' ');
                pending_space = false;
            }
            out.push(c);
            started = true;
        }
    }
    if pending_space {
        out.push(' ');
    }
    out
}

fn decode_entities(text: &str) -> String {
    if !text.contains('&') {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        if let Some(semi) = rest.find(';').filter(|&i| i <= 12) {
            let entity = &rest[1..semi];
            if let Some(ch) = decode_entity(entity) {
                out.push(ch);
                rest = &rest[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &rest[1..];
    }
    out.push_str(rest);
    out
}

fn decode_entity(entity: &str) -> Option<char> {
    if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
        return u32::from_str_radix(hex, 16).ok().and_then(char::from_u32);
    }
    if let Some(dec) = entity.strip_prefix('#') {
        return dec.parse::<u32>().ok().and_then(char::from_u32);
    }
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        "ndash" => Some('–'),
        "mdash" => Some('—'),
        "lsquo" => Some('‘'),
        "rsquo" => Some('’'),
        "ldquo" => Some('“'),
        "rdquo" => Some('”'),
        "hellip" => Some('…'),
        "bull" => Some('•'),
        _ => None,
    }
}

/// Source runs encoded with neutral inline markers (`⟦0⟧...⟦/0⟧`), keeping newlines and outer spaces outside.
pub struct MarkedSource {
    pub text: String,
    styles: Vec<Style>,
}

pub fn encode_markers(runs: &[Run]) -> Option<MarkedSource> {
    if runs.iter().any(|r| r.text.contains(['⟦', '⟧'])) {
        return None;
    }
    let mut text = String::new();
    let mut styles = Vec::new();
    for run in runs {
        let style = style_of(run);
        if !has_format(style) {
            text.push_str(&run.text);
            continue;
        }
        for (idx, seg) in run.text.split('\n').enumerate() {
            if idx > 0 {
                text.push('\n');
            }
            let lead = seg.len() - seg.trim_start().len();
            let trail = seg.trim_end().len();
            text.push_str(&seg[..lead]);
            if lead < trail {
                let id = styles.len();
                styles.push(style);
                text.push_str(&format!("⟦{id}⟧{}⟦/{id}⟧", &seg[lead..trail]));
            }
            if trail < seg.len() {
                text.push_str(&seg[trail..]);
            }
        }
    }
    (!styles.is_empty()).then_some(MarkedSource { text, styles })
}

/// Validates every marker is intact (`⟦id⟧` / `⟦/id⟧`), properly paired, non-overlapping,
/// and all expected marker IDs appear exactly once. Returns stripped runs whose joined text equals stripped text.
pub fn decode_markers(translated: &str, marked: &MarkedSource) -> Option<Vec<Run>> {
    let count = marked.styles.len();
    let mut seen = vec![false; count];
    let mut open: Option<usize> = None;
    let mut raw_runs: Vec<Run> = Vec::new();
    let mut rest = translated;

    while !rest.is_empty() {
        let next_open = rest.find('⟦');
        let next_close = rest.find('⟧');
        match (next_open, next_close) {
            (None, None) => {
                if open.is_some() {
                    return None;
                }
                raw_runs.push(Run { text: rest.to_string(), bold: false, italic: false, underline: false });
                break;
            }
            (None, Some(_)) => return None,
            (Some(o), Some(c)) if c < o => return None,
            (Some(_), None) => return None,
            (Some(o), Some(c)) => {
                let text_before = &rest[..o];
                if !text_before.is_empty() {
                    let (bold, italic, underline) = open.map_or((false, false, false), |id| marked.styles[id]);
                    raw_runs.push(Run { text: text_before.to_string(), bold, italic, underline });
                }
                let token = &rest[o + '⟦'.len_utf8()..c];
                if let Some(id_str) = token.strip_prefix('/') {
                    if id_str.is_empty() || !id_str.bytes().all(|b| b.is_ascii_digit()) {
                        return None;
                    }
                    let id: usize = id_str.parse().ok()?;
                    if open != Some(id) {
                        return None;
                    }
                    seen[id] = true;
                    open = None;
                } else {
                    if token.is_empty() || !token.bytes().all(|b| b.is_ascii_digit()) {
                        return None;
                    }
                    let id: usize = token.parse().ok()?;
                    if open.is_some() || id >= count || seen[id] {
                        return None;
                    }
                    open = Some(id);
                }
                rest = &rest[c + '⟧'.len_utf8()..];
            }
        }
    }

    if open.is_some() || seen.iter().any(|&s| !s) {
        return None;
    }
    let merged = merge_runs(raw_runs);
    has_formatting(&merged).then_some(merged)
}

/// Runs a marker-bearing translation when supported and valid, falling back once to
/// a plain translation (or stripping markers from the already-obtained response if
/// the plain retry fails) so markers never leak into visible text, history, or vocab.
pub async fn resolve_marked<F1, Fut1, F2, Fut2>(
    text: &str,
    source_runs: Option<&[Run]>,
    supports_markers: bool,
    run_marked: F1,
    run_plain: F2,
) -> anyhow::Result<super::Translation>
where
    F1: FnOnce(String) -> Fut1,
    Fut1: std::future::Future<Output = anyhow::Result<super::Translation>>,
    F2: FnOnce() -> Fut2,
    Fut2: std::future::Future<Output = anyhow::Result<super::Translation>>,
{
    let valid_runs = source_runs.filter(|runs| !runs.is_empty() && joined_text(runs) == text && has_formatting(runs));
    let marked = supports_markers.then(|| valid_runs.and_then(encode_markers)).flatten();
    let (Some(marked), Some(runs)) = (marked, valid_runs) else {
        let mut plain = run_plain().await?;
        plain.rich = None;
        return Ok(plain);
    };

    let mut translation = match run_marked(marked.text.clone()).await {
        Ok(translation) => translation,
        Err(_) => {
            let mut plain = run_plain().await?;
            plain.rich = None;
            return Ok(plain);
        }
    };
    if let Some(result_runs) = decode_markers(&translation.text, &marked) {
        let plain_text = joined_text(&result_runs);
        if !plain_text.trim().is_empty() && validate_rich(runs, text, &result_runs, &plain_text) {
            translation.text = plain_text;
            translation.rich = Some(super::RichTranslation {
                source: runs.to_vec(),
                result: result_runs,
            });
            return Ok(translation);
        }
    }

    match run_plain().await {
        Ok(mut plain) => {
            if plain.text.contains(['⟦', '⟧']) {
                plain.text = super::context::strip_marker_artifacts(&plain.text);
            }
            plain.rich = None;
            Ok(plain)
        }
        Err(err) => {
            let cleaned = super::context::strip_marker_artifacts(&translation.text);
            if !cleaned.trim().is_empty() {
                translation.text = cleaned;
                translation.rich = None;
                Ok(translation)
            } else {
                Err(err)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_html_tags_and_inline_styles_into_runs() {
        let html = "Hello <b>bold</b>, <i>italic</i>, <u>under</u> and <span style=\"font-weight: 700; font-style: italic\">both</span>!";
        let source = "Hello bold, italic, under and both!";
        let runs = parse_html(html, source).unwrap();
        assert_eq!(joined_text(&runs), source);
        assert_eq!(
            runs,
            vec![
                Run { text: "Hello ".into(), bold: false, italic: false, underline: false },
                Run { text: "bold".into(), bold: true, italic: false, underline: false },
                Run { text: ", ".into(), bold: false, italic: false, underline: false },
                Run { text: "italic".into(), bold: false, italic: true, underline: false },
                Run { text: ", ".into(), bold: false, italic: false, underline: false },
                Run { text: "under".into(), bold: false, italic: false, underline: true },
                Run { text: " and ".into(), bold: false, italic: false, underline: false },
                Run { text: "both".into(), bold: true, italic: true, underline: false },
                Run { text: "!".into(), bold: false, italic: false, underline: false },
            ]
        );
    }

    #[test]
    fn handles_google_docs_normal_weight_override_and_entities() {
        let html = "<b style=\"font-weight:normal\"><span style=\"font-weight:400\">A &amp; B </span><span style=\"font-weight:700\">C</span></b>";
        let source = "A & B C";
        let runs = parse_html(html, source).unwrap();
        assert_eq!(
            runs,
            vec![
                Run { text: "A & B ".into(), bold: false, italic: false, underline: false },
                Run { text: "C".into(), bold: true, italic: false, underline: false },
            ]
        );
    }

    #[test]
    fn cleans_runs_identically_to_source_including_zwj_boundaries() {
        let html = "<b>a\u{fffc}</b>b\u{200d}<b>c</b>";
        let raw_source = "a\u{fffc}b\u{200d}c";
        let cleaned = crate::text::clean(raw_source);
        let runs = parse_html(html, &cleaned).unwrap();
        assert_eq!(joined_text(&runs), cleaned);
        assert_eq!(cleaned, "ab\u{200d}c");
    }

    #[test]
    fn aligns_paragraph_whitespace_differences_or_drops_on_mismatch() {
        let html = "<p><b>First</b></p>\n<p>Second</p>";
        let source = "First\n\nSecond";
        let runs = parse_html(html, source).unwrap();
        assert_eq!(joined_text(&runs), source);
        assert!(runs[0].bold && runs[0].text == "First");

        assert_eq!(parse_html("<p>Plain only</p>", "Plain only"), None);
        assert_eq!(parse_html("<b>Different</b>", "Other"), None);
    }

    #[test]
    fn encodes_validates_and_strips_markers_cleanly() {
        let runs = vec![
            Run { text: "See ".into(), bold: false, italic: false, underline: false },
            Run { text: "red\ncar".into(), bold: true, italic: false, underline: false },
            Run { text: " fast".into(), bold: false, italic: true, underline: false },
        ];
        let marked = encode_markers(&runs).unwrap();
        assert_eq!(marked.text, "See ⟦0⟧red⟦/0⟧\n⟦1⟧car⟦/1⟧ ⟦2⟧fast⟦/2⟧");

        let ok = decode_markers("Xem ⟦0⟧đỏ⟦/0⟧\n⟦1⟧xe⟦/1⟧ ⟦2⟧nhanh⟦/2⟧", &marked).unwrap();
        assert_eq!(joined_text(&ok), "Xem đỏ\nxe nhanh");
        assert!(ok[1].bold && ok[3].bold && ok[5].italic);

        // Missing, swapped-broken, crossed, or mangled markers all fail validation.
        assert_eq!(decode_markers("Xem ⟦0⟧đỏ\n⟦1⟧xe⟦/1⟧ ⟦2⟧nhanh⟦/2⟧", &marked), None);
        assert_eq!(decode_markers("Xem ⟦0⟧đỏ ⟦1⟧xe⟦/0⟧ ⟦/1⟧ ⟦2⟧nhanh⟦/2⟧", &marked), None);
        assert_eq!(decode_markers("Xem ⟦/0⟧đỏ⟦0⟧ ⟦1⟧xe⟦/1⟧ ⟦2⟧nhanh⟦/2⟧", &marked), None);
        assert_eq!(decode_markers("Xem ⟦ 0 ⟧đỏ⟦/0⟧ ⟦1⟧xe⟦/1⟧ ⟦2⟧nhanh⟦/2⟧", &marked), None);
    }

    #[test]
    fn parses_strong_em_font_weights_br_p_li_and_entities() {
        let html = "<ul><li><strong>Item &quot;1&quot;</strong><br/><em>&lsquo;two&rsquo;</em> &ndash; <span style=\"font-weight: 600 !important\">six</span> &amp; <span style=\"font-weight: 500\">five</span></li><li><span style=\"text-decoration-line: underline\">end</span> &#39;&#x27;&hellip;&nbsp;ok</li></ul>";
        let source = "Item \"1\"\n‘two’ – six & five\nend ''… ok";
        let runs = parse_html(html, source).unwrap();
        assert_eq!(joined_text(&runs), source);
        assert!(runs.iter().any(|r| r.bold && r.text == "Item \"1\""));
        assert!(runs.iter().any(|r| r.italic && r.text == "‘two’"));
        assert!(runs.iter().any(|r| r.bold && r.text == "six"));
        assert!(runs.iter().any(|r| !r.bold && r.text.contains("five")));
        assert!(runs.iter().any(|r| r.underline && r.text == "end"));
    }

    #[test]
    fn enforces_hostile_html_size_and_depth_caps() {
        let huge_inner = "x".repeat(MAX_HTML_BYTES);
        let huge_html = format!("<b>{huge_inner}</b>");
        assert_eq!(parse_html(&huge_html, &huge_inner), None);

        let deep_open = "<span>".repeat(MAX_TAG_DEPTH + 10);
        let deep_close = "</span>".repeat(MAX_TAG_DEPTH + 10);
        let deep_html = format!("{deep_open}<b>hi</b>{deep_close}");
        assert_eq!(parse_html(&deep_html, "hi"), None);

        // Unclosed script or comment never hangs or leaks.
        assert_eq!(parse_html("<b>hi</b><script>alert(1)", "hi").unwrap().len(), 1);
        assert_eq!(parse_html("<b>hi</b><!-- unclosed", "hi").unwrap().len(), 1);
    }

    #[test]
    fn supports_valid_marker_reordering_and_rejects_crossing() {
        let runs = vec![
            Run { text: "The ".into(), bold: false, italic: false, underline: false },
            Run { text: "red".into(), bold: true, italic: false, underline: false },
            Run { text: " ".into(), bold: false, italic: false, underline: false },
            Run { text: "car".into(), bold: false, italic: true, underline: false },
        ];
        let marked = encode_markers(&runs).unwrap();
        assert_eq!(marked.text, "The ⟦0⟧red⟦/0⟧ ⟦1⟧car⟦/1⟧");

        let reordered = decode_markers("Chiếc ⟦1⟧xe⟦/1⟧ ⟦0⟧đỏ⟦/0⟧", &marked).unwrap();
        assert_eq!(joined_text(&reordered), "Chiếc xe đỏ");
        assert_eq!(
            reordered,
            vec![
                Run { text: "Chiếc ".into(), bold: false, italic: false, underline: false },
                Run { text: "xe".into(), bold: false, italic: true, underline: false },
                Run { text: " ".into(), bold: false, italic: false, underline: false },
                Run { text: "đỏ".into(), bold: true, italic: false, underline: false },
            ]
        );

        assert_eq!(decode_markers("Chiếc ⟦1⟧xe ⟦0⟧đỏ⟦/1⟧⟦/0⟧", &marked), None);
    }

    #[test]
    fn handles_literal_marker_like_text_in_source() {
        let html = "<b>Use</b> ⟦0⟧ and &lt;b&gt;[1]&lt;/b&gt;";
        let source = "Use ⟦0⟧ and <b>[1]</b>";
        let runs = parse_html(html, source).unwrap();
        assert_eq!(encode_markers(&runs).is_none(), true);

        // Escaped tag text & square brackets without marker delimiters round-trip normally.
        let safe_html = "<i>&lt;b&gt;[0]&lt;/b&gt;</i>";
        let safe_source = "<b>[0]</b>";
        let safe_runs = parse_html(safe_html, safe_source).unwrap();
        let marked = encode_markers(&safe_runs).unwrap();
        assert_eq!(marked.text, "⟦0⟧<b>[0]</b>⟦/0⟧");
        let decoded = decode_markers("⟦0⟧<b>[0]</b>⟦/0⟧", &marked).unwrap();
        assert_eq!(joined_text(&decoded), "<b>[0]</b>");
        assert!(decoded[0].italic);
    }

    #[test]
    fn resolve_marked_falls_back_cleanly_on_marker_loss_and_preserves_literal_delimiters() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        let make_tr = |text: &str| super::super::Translation {
            text: text.to_string(),
            from: "en".into(),
            to: "vi".into(),
            engine: "google".into(),
            ..Default::default()
        };

        // 1. Marker loss falls back to plain translation requested once, with no markers left.
        let runs = vec![
            Run { text: "See ".into(), bold: false, italic: false, underline: false },
            Run { text: "red".into(), bold: true, italic: false, underline: false },
        ];
        let plain_calls = AtomicUsize::new(0);
        let res = rt.block_on(resolve_marked(
            "See red",
            Some(&runs),
            true,
            |_| async { Ok(make_tr("Xem ⟦0⟧đỏ")) },
            || {
                plain_calls.fetch_add(1, Ordering::SeqCst);
                async { Ok(make_tr("Xem đỏ")) }
            },
        )).unwrap();
        assert_eq!(plain_calls.load(Ordering::SeqCst), 1);
        assert_eq!(res.text, "Xem đỏ");
        assert!(res.rich.is_none());

        // 2. When the plain retry fails, falls back to already-obtained response with markers stripped.
        let res2 = rt.block_on(resolve_marked(
            "See red",
            Some(&runs),
            true,
            |_| async { Ok(make_tr("Xem ⟦0⟧đỏ")) },
            || async { anyhow::bail!("rate limited") },
        )).unwrap();
        assert_eq!(res2.text, "Xem đỏ");
        assert!(!res2.text.contains(['⟦', '⟧']));
        assert!(res2.rich.is_none());

        // 3. Literal marker-like text in source skips marker encoding and preserves literal text.
        let lit_runs = vec![Run { text: "Use ⟦0⟧".into(), bold: true, italic: false, underline: false }];
        let marked_called = AtomicUsize::new(0);
        let res3 = rt.block_on(resolve_marked(
            "Use ⟦0⟧",
            Some(&lit_runs),
            true,
            |_| {
                marked_called.fetch_add(1, Ordering::SeqCst);
                async { Ok(make_tr("unused")) }
            },
            || async { Ok(make_tr("Dùng ⟦0⟧")) },
        )).unwrap();
        assert_eq!(marked_called.load(Ordering::SeqCst), 0);
        assert_eq!(res3.text, "Dùng ⟦0⟧");
        assert!(res3.rich.is_none());
    }

    #[test]
    fn retries_plain_after_marked_request_error() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let runs = vec![Run { text: "Hello".into(), bold: true, italic: false, underline: false }];
        let result = rt.block_on(resolve_marked("Hello", Some(&runs), true,
            |_| async { anyhow::bail!("marked request rejected") },
            || async { Ok(super::super::Translation { text: "Xin chào".into(), ..Default::default() }) })).unwrap();
        assert_eq!(result.text, "Xin chào");
        assert!(result.rich.is_none());
    }

    #[test]
    fn parses_html_against_boundary_trimmed_source() {
        // Double-click in Windows yields trailing space: "word " -> "word".
        let cleaned_single = crate::text::clean("word ");
        assert_eq!(cleaned_single, "word");
        let runs_single = parse_html("<b>word</b> ", &cleaned_single).unwrap();
        assert_eq!(joined_text(&runs_single), cleaned_single);
        assert_eq!(runs_single, vec![Run { text: "word".into(), bold: true, italic: false, underline: false }]);

        // Multi-line selection keeps first-line indentation and interior blank lines,
        // while trimming outer blank lines and trailing boundary whitespace.
        let raw_multi = "\n \n  - Hello\n\n  World  \n \n";
        let cleaned_multi = crate::text::clean(raw_multi);
        assert_eq!(cleaned_multi, "  - Hello\n\n  World");
        let html_multi = "<p></p><p>  <b>- Hello</b></p><p></p><p>  World  </p><p></p>";
        let runs_multi = parse_html(html_multi, &cleaned_multi).unwrap();
        assert_eq!(joined_text(&runs_multi), cleaned_multi);
        assert!(runs_multi.iter().any(|r| r.bold && r.text == "- Hello"));
    }
}
