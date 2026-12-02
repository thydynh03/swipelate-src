//! Google Translate through the keyless web endpoint. Unofficial: it can be
//! rate-limited or change shape, so every field is read defensively.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::Value;

use super::{lang, DictEntry, Translation};

const ENDPOINT: &str = "https://translate.googleapis.com/translate_a/single";
/// A second keyless endpoint with its own quota, for when the first one
/// refuses. It returns the translation only: no dictionary, no reading.
const SPARE: &str = "https://clients5.google.com/translate_a/t";
/// Requests that do not look like a browser are limited much sooner.
/// Until when (in `uptime` seconds) the main endpoint is left alone after refusing.
static REFUSED_UNTIL: AtomicU64 = AtomicU64::new(0);
const REFUSAL_SECS: u64 = 600;

/// Where `warm` opens the connection to.
pub(crate) const HOST: &str = "https://translate.googleapis.com/";
const AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

pub async fn translate(text: &str, from: &str, to: &str) -> anyhow::Result<Translation> {
    // QT_GOOGLE_ENDPOINT lets a test point the engine at an unreachable host.
    let endpoint = std::env::var("QT_GOOGLE_ENDPOINT").unwrap_or_else(|_| ENDPOINT.to_string());
    translate_with_endpoints(&endpoint, SPARE, &REFUSED_UNTIL, text, from, to).await
}

async fn translate_with_endpoints(
    endpoint: &str,
    spare_endpoint: &str,
    refused_until: &AtomicU64,
    text: &str,
    from: &str,
    to: &str,
) -> anyhow::Result<Translation> {
    let mut url = format!("{endpoint}?client=gtx&sl={from}&tl={to}&dt=t&dt=rm");
    if lang::is_single_word(text) {
        url.push_str("&dt=bd");
    }
    let body = format!("q={}", urlencoding::encode(text));

    let client = super::http();
    // Whether the main endpoint answered with a refusal, as opposed to not answering.
    let refused = std::sync::atomic::AtomicBool::new(false);
    let main = || async {
        let response = client
            .post(&url)
            .timeout(Duration::from_secs(12))
            .header("Content-Type", "application/x-www-form-urlencoded;charset=utf-8")
            .header("User-Agent", AGENT)
            .body(body.clone())
            .send()
            .await?;
        super::google_used();
        if !response.status().is_success() {
            refused.store(true, Ordering::Relaxed);
            anyhow::bail!("{}", crate::ui_format!("Google Translate trả về lỗi {}", "Google Translate returned error {}", response.status()));
        }
        parse(&response.json().await?, from, to)
    };
    let spare = || async {
        let response = client
            .post(format!("{spare_endpoint}?client=dict-chrome-ex&sl={from}&tl={to}"))
            .timeout(Duration::from_secs(12))
            .header("Content-Type", "application/x-www-form-urlencoded;charset=utf-8")
            .header("User-Agent", AGENT)
            .body(body.clone())
            .send()
            .await?;
        if !response.status().is_success() {
            anyhow::bail!("{}", crate::ui_format!("Google Translate trả về lỗi {}", "Google Translate returned error {}", response.status()));
        }
        parse_spare(&response.json().await?, from, to)
    };

    // The main endpoint refuses a network address that has used up its share
    // (429, often after a redirect to a challenge page) for a good while. The
    // spare endpoint counts separately, so it answers first until then.
    let now = super::uptime();
    if refused_until.load(Ordering::Relaxed) > now {
        if let Ok(translation) = spare().await {
            return Ok(translation);
        }
        return main().await;
    }
    match main().await {
        Ok(translation) => Ok(translation),
        Err(error) => {
            let answer = spare().await;
            if answer.is_ok() && refused.load(Ordering::Relaxed) {
                crate::log(format!("google: main endpoint refused ({}), using the spare one for {REFUSAL_SECS} s", crate::safe_error(error.as_ref())));
                refused_until.store(now + REFUSAL_SECS, Ordering::Relaxed);
            }
            answer.map_err(|_| error)
        }
    }
}

/// The spare endpoint answers `["text"]` when the source language was given
/// and `[["text", "detected language"]]` when it was not.
pub(crate) fn parse_spare(json: &Value, from: &str, to: &str) -> anyhow::Result<Translation> {
    let first = json.get(0);
    let text = first.and_then(Value::as_str).or_else(|| first.and_then(|pair| pair.get(0)).and_then(Value::as_str));
    let detected = first.and_then(|pair| pair.get(1)).and_then(Value::as_str).unwrap_or(from);
    match text.filter(|text| !text.trim().is_empty()) {
        Some(text) => Ok(Translation {
            text: text.to_string(),
            from: detected.to_string(),
            to: to.to_string(),
            engine: "google".into(),
            ..Default::default()
        }),
        None => anyhow::bail!("{}", crate::ui_format!("Google Translate không trả về bản dịch", "Google Translate returned no translation")),
    }
}

pub(crate) fn parse(json: &Value, from: &str, to: &str) -> anyhow::Result<Translation> {
    let segments = json.get(0).and_then(Value::as_array);
    let mut text = String::new();
    let mut phonetic = None;
    for segment in segments.into_iter().flatten() {
        if let Some(part) = segment.get(0).and_then(Value::as_str) {
            text.push_str(part);
        } else if let Some(source_reading) = segment.get(3).and_then(Value::as_str) {
            // The romanisation row: [null, null, target reading, source reading].
            phonetic = Some(source_reading.to_string());
        }
    }
    if text.trim().is_empty() {
        anyhow::bail!("{}", crate::ui_format!("Google Translate không trả về bản dịch", "Google Translate returned no translation"));
    }

    let dict = json
        .get(1)
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| {
                    let pos = entry.get(0)?.as_str()?.to_string();
                    let terms: Vec<String> = entry
                        .get(1)?
                        .as_array()?
                        .iter()
                        .filter_map(|t| t.as_str().map(str::to_string))
                        .take(8)
                        .collect();
                    (!terms.is_empty()).then_some(DictEntry { pos, terms })
                })
                .collect()
        })
        .unwrap_or_default();

    let detected = json.get(2).and_then(Value::as_str).unwrap_or(from).to_string();
    Ok(Translation {
        text,
        from: detected,
        to: to.to_string(),
        engine: "google".into(),
        phonetic,
        dict,
        definitions: Vec::new(),
        note: None,
        context: None,
        rich: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_both_shapes_of_the_spare_endpoint() {
        let known = parse_spare(&serde_json::json!(["tổ chức"]), "en", "vi").unwrap();
        assert_eq!((known.text.as_str(), known.from.as_str()), ("tổ chức", "en"));
        let detected = parse_spare(&serde_json::json!([["Xin chào.", "en"]]), "auto", "vi").unwrap();
        assert_eq!((detected.text.as_str(), detected.from.as_str()), ("Xin chào.", "en"));
        assert!(parse_spare(&serde_json::json!([]), "en", "vi").is_err());
    }

    /// Prints how long a cold and a warm request take; the warm one reuses the connection.
    #[test]
    #[ignore]
    fn times_a_cold_and_a_warm_request() {
        tauri::async_runtime::block_on(async {
            for text in ["The meeting was moved to Thursday.", "Please send me the report.", "institution"] {
                let start = std::time::Instant::now();
                let result = translate(text, "en", "vi").await;
                println!("{:?} {:?}", start.elapsed(), result.map(|found| found.text));
            }
        });
    }

    /// The spare endpoint answers a real request, as it must when the main one refuses.
    #[test]
    #[ignore]
    fn spare_endpoint_answers() {
        let client = reqwest::Client::new();
        let result = tauri::async_runtime::block_on(async {
            let response = client
                .post(format!("{SPARE}?client=dict-chrome-ex&sl=auto&tl=vi"))
                .header("Content-Type", "application/x-www-form-urlencoded;charset=utf-8")
                .header("User-Agent", AGENT)
                .body("q=Good%20morning.")
                .send()
                .await
                .unwrap();
            parse_spare(&response.json().await.unwrap(), "auto", "vi")
        });
        println!("{result:?}");
        assert_eq!(result.unwrap().from, "en");
    }

    /// The main endpoint answers 429 (simulated), so the spare one must answer.
    /// Run alone: cargo test survives_a_429 -- --ignored --nocapture
    #[test]
    #[ignore]
    fn survives_a_429() {
        unsafe { std::env::set_var("QT_GOOGLE_ENDPOINT", "https://httpbin.org/status/429") };
        let result = tauri::async_runtime::block_on(translate("The meeting has been moved to Thursday.", "auto", "vi"));
        println!("{result:?}");
        let translation = result.unwrap();
        assert_eq!(translation.engine, "google");
        assert!(translation.dict.is_empty());
    }

    /// Calls the real service: run with `cargo test -- --ignored google_answers`.
    #[test]
    #[ignore]
    fn google_answers() {
        let result = tauri::async_runtime::block_on(translate("meeting", "en", "vi"));
        println!("{result:?}");
        assert!(result.is_ok());
    }
    use serde_json::json;

    #[test]
    fn parses_sentence() {
        let raw = json!([[["Xin chào ", "Hello ", null, null, 10], ["thế giới", "world", null, null, 10]], null, "en"]);
        let t = parse(&raw, "auto", "vi").unwrap();
        assert_eq!(t.text, "Xin chào thế giới");
        assert_eq!(t.from, "en");
        assert!(t.dict.is_empty());
    }

    #[test]
    fn parses_word_with_dictionary_and_reading() {
        let raw = json!([
            [["sách", "book", null, null, 10], [null, null, null, "bo͝ok"]],
            [["noun", ["sách", "quyển sách"], [], "book", 1], ["verb", ["đặt chỗ"], [], "book", 2]],
            "en"
        ]);
        let t = parse(&raw, "auto", "vi").unwrap();
        assert_eq!(t.text, "sách");
        assert_eq!(t.phonetic.as_deref(), Some("bo͝ok"));
        assert_eq!(t.dict.len(), 2);
        assert_eq!(t.dict[0].terms, vec!["sách", "quyển sách"]);
    }

    #[test]
    fn empty_is_an_error() {
        assert!(parse(&json!([null, null, "en"]), "auto", "vi").is_err());
    }

    #[test]
    fn mock_429_falls_back_to_spare_and_prefers_spare_during_cooldown() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::{Arc, atomic::AtomicUsize};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let main_hits = Arc::new(AtomicUsize::new(0));
        let spare_hits = Arc::new(AtomicUsize::new(0));
        let mh = main_hits.clone();
        let sh = spare_hits.clone();

        let server = std::thread::spawn(move || {
            // Expect 4 requests:
            // 1) /main -> 429
            // 2) /spare -> 200 [["Xin chao","en"]]
            // 3) /spare (cooldown skips /main!) -> 200 [["Tam biet","en"]]
            // 4) /spare -> 500, then 5) /main -> 200 fallback
            for _ in 0..5 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap();
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let resp = if first_line.contains("POST /main") {
                    let hit = mh.fetch_add(1, Ordering::SeqCst);
                    if hit == 0 {
                        "HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                    } else {
                        let body = r#"[[["Quay lai","Back",null,null,10]],null,"en"]"#;
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                    }
                } else {
                    let hit = sh.fetch_add(1, Ordering::SeqCst);
                    if hit == 0 {
                        let body = r#"[["Xin chao","en"]]"#;
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                    } else if hit == 1 {
                        let body = r#"[["Tam biet","en"]]"#;
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                    } else {
                        "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                    }
                };
                stream.write_all(resp.as_bytes()).unwrap();
            }
        });

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let main_url = format!("http://{addr}/main");
        let spare_url = format!("http://{addr}/spare");
        let refused_until = AtomicU64::new(0);

        // Call 1: main returns 429 -> spare succeeds & sets cooldown.
        let r1 = rt.block_on(translate_with_endpoints(&main_url, &spare_url, &refused_until, "Hello", "auto", "vi")).unwrap();
        assert_eq!(r1.text, "Xin chao");
        assert_eq!(main_hits.load(Ordering::SeqCst), 1);
        assert_eq!(spare_hits.load(Ordering::SeqCst), 1);
        assert!(refused_until.load(Ordering::SeqCst) > super::super::uptime());

        // Call 2: during cooldown, spare answers directly without hitting main again.
        let r2 = rt.block_on(translate_with_endpoints(&main_url, &spare_url, &refused_until, "Bye", "auto", "vi")).unwrap();
        assert_eq!(r2.text, "Tam biet");
        assert_eq!(main_hits.load(Ordering::SeqCst), 1);
        assert_eq!(spare_hits.load(Ordering::SeqCst), 2);

        // Call 3: spare returns 500 -> falls back to main which succeeds.
        let r3 = rt.block_on(translate_with_endpoints(&main_url, &spare_url, &refused_until, "Back", "auto", "vi")).unwrap();
        assert_eq!(r3.text, "Quay lai");
        assert_eq!(main_hits.load(Ordering::SeqCst), 2);
        assert_eq!(spare_hits.load(Ordering::SeqCst), 3);

        server.join().unwrap();
    }
}
