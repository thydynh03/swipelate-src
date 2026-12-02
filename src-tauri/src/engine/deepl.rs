use std::time::Duration;

use serde_json::{json, Value};

use super::Translation;

fn endpoint_for(key: &str) -> &'static str {
    // Free-plan keys end in ":fx" and live on a separate host.
    if key.trim().ends_with(":fx") {
        "https://api-free.deepl.com/v2/translate"
    } else {
        "https://api.deepl.com/v2/translate"
    }
}

fn request_body(text: &str, from: &str, to: &str) -> Value {
    let mut body = json!({ "text": [text], "target_lang": to.to_uppercase(), "preserve_formatting": true });
    if from != "auto" {
        body["source_lang"] = json!(from.to_uppercase());
    }
    body
}

fn parse_response(json: &Value, from: &str, to: &str) -> anyhow::Result<Translation> {
    let first = json
        .get("translations")
        .and_then(|t| t.get(0))
        .ok_or_else(|| anyhow::anyhow!("{}", crate::ui_format!("DeepL không trả về bản dịch", "DeepL returned no translation")))?;
    let translated = first.get("text").and_then(Value::as_str).unwrap_or_default().to_string();
    anyhow::ensure!(
        !translated.trim().is_empty(),
        "{}",
        crate::ui_format!("DeepL không trả về bản dịch", "DeepL returned no translation")
    );
    let detected = first
        .get("detected_source_language")
        .and_then(Value::as_str)
        .map(str::to_lowercase)
        .unwrap_or_else(|| from.to_string());

    Ok(Translation {
        text: translated,
        from: detected,
        to: to.to_string(),
        engine: "deepl".into(),
        ..Default::default()
    })
}

async fn translate_at(endpoint: &str, key: &str, text: &str, from: &str, to: &str) -> anyhow::Result<Translation> {
    let key = key.trim();
    if key.is_empty() {
        anyhow::bail!("{}", crate::ui_format!("Chưa nhập DeepL API key trong Cài đặt", "Enter a DeepL API key in Settings"));
    }
    let body = request_body(text, from, to);
    let response = super::http()
        .post(endpoint)
        .timeout(Duration::from_secs(15))
        .header("Authorization", format!("DeepL-Auth-Key {key}"))
        .json(&body)
        .send()
        .await?;
    if !response.status().is_success() {
        anyhow::bail!("{}", crate::ui_format!("DeepL trả về lỗi {}", "DeepL returned error {}", response.status()));
    }
    parse_response(&response.json().await?, from, to)
}

pub async fn translate(key: &str, text: &str, from: &str, to: &str) -> anyhow::Result<Translation> {
    translate_at(endpoint_for(key), key, text, from, to).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn chooses_free_or_pro_endpoint_and_builds_request_body() {
        assert_eq!(endpoint_for("abc:fx"), "https://api-free.deepl.com/v2/translate");
        assert_eq!(endpoint_for("abc:fx "), "https://api-free.deepl.com/v2/translate");
        assert_eq!(endpoint_for("pro-key"), "https://api.deepl.com/v2/translate");

        let auto_body = request_body("Hello", "auto", "vi");
        assert!(auto_body.get("source_lang").is_none());
        assert_eq!(auto_body["target_lang"], "VI");

        let explicit_body = request_body("Hello", "en", "vi");
        assert_eq!(explicit_body["source_lang"], "EN");
        assert_eq!(explicit_body["target_lang"], "VI");
    }

    #[test]
    fn parses_translation_and_rejects_empty_answers() {
        let parsed = parse_response(
            &json!({ "translations": [{ "text": "Xin chào", "detected_source_language": "EN" }] }),
            "auto",
            "vi",
        )
        .unwrap();
        assert_eq!(parsed.text, "Xin chào");
        assert_eq!(parsed.from, "en");
        assert_eq!(parsed.to, "vi");
        assert_eq!(parsed.engine, "deepl");

        assert!(parse_response(&json!({ "translations": [] }), "auto", "vi").is_err());
        assert!(parse_response(&json!({ "translations": [{ "text": "   " }] }), "auto", "vi").is_err());
    }

    #[test]
    fn mock_http_sends_auth_header_and_handles_http_errors() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            for idx in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap();
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(req.contains("Authorization: DeepL-Auth-Key test-key:fx") || req.contains("authorization: DeepL-Auth-Key test-key:fx"));
                let resp = if idx == 0 {
                    let body = r#"{"translations":[{"text":"Xin chao","detected_source_language":"EN"}]}"#;
                    format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                } else {
                    "HTTP/1.1 456 Quota Exceeded\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                };
                stream.write_all(resp.as_bytes()).unwrap();
            }
        });

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let url = format!("http://{addr}/v2/translate");
        assert!(rt.block_on(translate_at(&url, "   ", "Hello", "auto", "vi")).is_err());

        let ok = rt.block_on(translate_at(&url, "test-key:fx", "Hello", "auto", "vi")).unwrap();
        assert_eq!(ok.text, "Xin chao");
        assert_eq!(ok.from, "en");

        let err = rt.block_on(translate_at(&url, "test-key:fx", "Hello", "auto", "vi"));
        assert!(err.is_err());
        server.join().unwrap();
    }
}
