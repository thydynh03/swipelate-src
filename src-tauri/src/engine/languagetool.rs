//! Grammar and spelling fixes through the public LanguageTool API: free, no
//! key, about 20 requests a minute and 20 KB a request. Only the "fix" tone
//! can use it; rewriting in a tone needs a language model.

use std::time::Duration;

use serde_json::Value;

use super::writing::Change;

const ENDPOINT: &str = "https://api.languagetool.org/v2/check";
/// The public API refuses longer texts.
const MAX_BYTES: usize = 20_000;

fn language(code: &str) -> &str {
    match code {
        "en" => "en-US",
        "de" => "de-DE",
        "pt" => "pt-PT",
        "" | "auto" => "auto",
        other => other,
    }
}

/// Explanations stay short in the popup.
fn short(message: &str) -> String {
    let words: Vec<&str> = message.split_whitespace().collect();
    if words.len() <= 15 {
        words.join(" ")
    } else {
        format!("{}…", words[..15].join(" "))
    }
}

/// Applies the first suggestion of every match to `text`. Offsets count UTF-16
/// code units, as in Java. A match that overlaps one already applied is skipped.
pub fn apply(text: &str, json: &Value) -> (String, Vec<Change>) {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut matches: Vec<(usize, usize, String, String)> = json
        .get("matches")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let offset = m.get("offset")?.as_u64()? as usize;
            let length = m.get("length")?.as_u64()? as usize;
            let replacement = m.pointer("/replacements/0/value")?.as_str()?.to_string();
            let why = m
                .get("shortMessage")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .or_else(|| m.get("message").and_then(Value::as_str))
                .unwrap_or_default();
            (offset + length <= units.len()).then(|| (offset, length, replacement, short(why)))
        })
        .collect();
    matches.sort_by_key(|m| m.0);

    let mut out: Vec<u16> = Vec::with_capacity(units.len());
    let mut changes = Vec::new();
    let mut at = 0;
    for (offset, length, replacement, why) in matches {
        if offset < at {
            continue;
        }
        let from = String::from_utf16_lossy(&units[offset..offset + length]);
        if from == replacement {
            continue;
        }
        out.extend_from_slice(&units[at..offset]);
        out.extend(replacement.encode_utf16());
        changes.push(Change { from, to: replacement, why });
        at = offset + length;
    }
    out.extend_from_slice(&units[at..]);
    (String::from_utf16_lossy(&out), changes)
}

pub async fn check(text: &str, lang: &str) -> anyhow::Result<(String, Vec<Change>)> {
    anyhow::ensure!(text.len() <= MAX_BYTES, "{}", crate::ui_format!("Văn bản quá dài cho LanguageTool (tối đa 20 KB)", "The text is too long for LanguageTool (maximum 20 KB)"));
    let response = super::http()
        .post(ENDPOINT)
        .timeout(Duration::from_secs(15))
        .header("Content-Type", "application/x-www-form-urlencoded;charset=utf-8")
        .body(format!("text={}&language={}", urlencoding::encode(text), language(lang)))
        .send()
        .await?;
    let status = response.status();
    if status.as_u16() == 429 {
        anyhow::bail!("{}", crate::ui_format!("LanguageTool đang giới hạn số lần gọi, thử lại sau một phút", "LanguageTool is rate limiting requests; try again in a minute"));
    }
    anyhow::ensure!(status.is_success(), "{}", crate::ui_format!("LanguageTool trả về lỗi {}", "LanguageTool returned error {}", status.as_u16()));
    Ok(apply(text, &response.json().await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn hit(offset: u64, length: u64, value: &str, message: &str) -> Value {
        json!({ "offset": offset, "length": length, "shortMessage": message, "replacements": [{ "value": value }, { "value": "other" }] })
    }

    #[test]
    fn applies_every_suggestion() {
        let text = "He don't know abot it.";
        let json = json!({ "matches": [hit(14, 4, "about", "Spelling"), hit(3, 5, "doesn't", "Agreement")] });
        let (fixed, changes) = apply(text, &json);
        assert_eq!(fixed, "He doesn't know about it.");
        assert_eq!(changes.len(), 2);
        assert_eq!((changes[0].from.as_str(), changes[0].to.as_str()), ("don't", "doesn't"));
    }

    #[test]
    fn skips_overlapping_matches_and_ones_without_suggestions() {
        let text = "I very like it";
        let json = json!({ "matches": [
            hit(2, 9, "really like", "Word order"),
            hit(7, 4, "love", "Style"),
            { "offset": 0, "length": 1, "message": "No idea", "replacements": [] }
        ] });
        let (fixed, changes) = apply(text, &json);
        assert_eq!(fixed, "I really like it");
        assert_eq!(changes.len(), 1);
    }

    #[test]
    fn offsets_count_utf16_units() {
        // "😀" is two UTF-16 units; "é" is one.
        let text = "😀 Café is god";
        let json = json!({ "matches": [hit(11, 3, "good", "Spelling")] });
        assert_eq!(apply(text, &json).0, "😀 Café is good");
    }

    #[test]
    fn out_of_range_matches_are_ignored() {
        let json = json!({ "matches": [hit(10, 5, "x", "y")] });
        assert_eq!(apply("short", &json), ("short".to_string(), vec![]));
    }

    #[test]
    fn long_messages_are_cut() {
        assert_eq!(short("one two"), "one two");
        assert!(short(&"word ".repeat(30)).ends_with('…'));
    }

    /// Run with: cargo test languagetool_live -- --ignored --nocapture
    #[test]
    #[ignore]
    fn languagetool_live() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let (fixed, changes) = runtime.block_on(check("He don't know abot the meeting tomorow.", "en")).unwrap();
        println!("{fixed}\n{changes:?}");
        assert!(fixed.contains("about") && fixed.contains("tomorrow"));
    }
}
