//! Translation through any OpenAI-compatible chat completions API: OpenAI,
//! Gemini's compatible endpoint, or a local server such as Ollama or LM Studio.

use std::time::Duration;

use serde_json::{json, Value};

use super::Translation;
use crate::settings::Settings;

fn is_local_url(url: &reqwest::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1" | "[::1]"))
}

fn is_local(base: &str) -> bool {
    reqwest::Url::parse(base.trim()).map(|url| is_local_url(&url)).unwrap_or(false)
}

/// Validates an OpenAI-compatible base URL. Remote hosts must use HTTPS whenever
/// an API key is supplied so Bearer credentials are never sent in plaintext.
fn validate_base(base: &str, has_key: bool) -> anyhow::Result<reqwest::Url> {
    let url = reqwest::Url::parse(base.trim()).map_err(|_| {
        anyhow::anyhow!(
            "{}",
            crate::ui_format!("Địa chỉ API không hợp lệ", "Invalid API address")
        )
    })?;
    anyhow::ensure!(
        matches!(url.scheme(), "http" | "https") && url.host_str().is_some(),
        "{}",
        crate::ui_format!("Địa chỉ API phải bắt đầu bằng http:// hoặc https://", "API address must start with http:// or https://")
    );
    if !is_local_url(&url) && has_key && url.scheme() != "https" {
        anyhow::bail!(
            "{}",
            crate::ui_format!(
                "Địa chỉ API từ xa phải dùng https:// khi gửi khóa API",
                "Remote API addresses must use https:// when sending an API key"
            )
        );
    }
    Ok(url)
}

/// A base URL and model are required; a key only for remote services.
pub fn configured(settings: &Settings) -> bool {
    let base = settings.openai_base.trim();
    let key = settings.openai_key.trim();
    if base.is_empty() || settings.openai_model.trim().is_empty() {
        return false;
    }
    let Ok(url) = validate_base(base, !key.is_empty()) else {
        return false;
    };
    is_local_url(&url) || !key.is_empty()
}

pub(crate) fn language(code: &str) -> &str {
    match code {
        "vi" => "Vietnamese",
        "en" => "English",
        "ja" => "Japanese",
        "ko" => "Korean",
        "zh" => "Chinese",
        "fr" => "French",
        "de" => "German",
        "es" => "Spanish",
        "ru" => "Russian",
        other => other,
    }
}

pub fn parse(json: &Value) -> anyhow::Result<String> {
    let text = json
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    anyhow::ensure!(!text.is_empty(), "{}", crate::ui_format!("API không trả về bản dịch", "The API returned no translation"));
    Ok(text.to_string())
}

pub async fn translate(base: &str, key: &str, model: &str, text: &str, from: &str, to: &str) -> anyhow::Result<Translation> {
    let (base, key, model) = (base.trim().trim_end_matches('/'), key.trim(), model.trim());
    anyhow::ensure!(!base.is_empty() && !model.is_empty(), "{}", crate::ui_format!("Chưa nhập địa chỉ API và tên model trong Cài đặt", "Enter an API address and model name in Settings"));
    let parsed = validate_base(base, !key.is_empty())?;
    let source = if from == "auto" { "the language it is written in" } else { language(from) };
    let system = format!(
        "You are a translation engine. Translate the user's text from {source} into {}. \
         Preserve all newlines, blank lines, indentation, bullets and inline markers exactly. Reply with the translation only: no quotes, no notes, no explanations.",
        language(to)
    );
    let body = json!({
        "model": model,
        "messages": [{ "role": "system", "content": system }, { "role": "user", "content": text }],
    });

    // Local models can take a while to load.
    let timeout = Duration::from_secs(if is_local_url(&parsed) { 90 } else { 30 });
    let mut request = super::http().post(format!("{base}/chat/completions")).timeout(timeout).json(&body);
    if !key.is_empty() {
        request = request.bearer_auth(key);
    }
    let response = request.send().await?;
    if !response.status().is_success() {
        anyhow::bail!("{}", crate::ui_format!("API trả về lỗi {}", "The API returned error {}", response.status()));
    }
    Ok(Translation {
        text: parse(&response.json().await?)?,
        from: from.to_string(),
        to: to.to_string(),
        engine: "openai".into(),
        ..Default::default()
    })
}

/// Meaning of `word` inside `sentence` and the sentence's translation, both in `to`.
pub async fn explain(settings: &Settings, word: &str, sentence: &str, to: &str) -> anyhow::Result<super::context::Explained> {
    let system = super::context::prompt(language(to));
    let messages = json!([
        { "role": "system", "content": system },
        { "role": "user", "content": super::context::question(word, sentence) }
    ]);
    super::context::parse_answer(&parse(&chat(settings, messages).await?)?)
}

/// Sends one chat completions request with the user's API settings; answers
/// with the response JSON.
pub(crate) async fn chat(settings: &Settings, messages: Value) -> anyhow::Result<Value> {
    let base = settings.openai_base.trim().trim_end_matches('/');
    let key = settings.openai_key.trim();
    let parsed = validate_base(base, !key.is_empty())?;
    let body = json!({ "model": settings.openai_model.trim(), "messages": messages });
    // Local models can take a while to load.
    let timeout = Duration::from_secs(if is_local_url(&parsed) { 90 } else { 30 });
    let mut request = super::http().post(format!("{base}/chat/completions")).timeout(timeout).json(&body);
    if !key.is_empty() {
        request = request.bearer_auth(key);
    }
    let response = request.send().await?;
    anyhow::ensure!(response.status().is_success(), "{}", crate::ui_format!("API trả về lỗi {}", "The API returned error {}", response.status()));
    Ok(response.json().await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_first_choice() {
        let json = json!({ "choices": [{ "message": { "role": "assistant", "content": " Xin chào \n" } }] });
        assert_eq!(parse(&json).unwrap(), "Xin chào");
    }

    #[test]
    fn empty_reply_is_an_error() {
        assert!(parse(&json!({ "choices": [] })).is_err());
    }

    #[test]
    fn local_server_needs_no_key() {
        let mut settings =
            Settings { openai_base: "http://localhost:11434/v1".into(), openai_model: "gemma3".into(), ..Default::default() };
        assert!(configured(&settings));
        settings.openai_base = "http://127.0.0.1:1234/v1".into();
        assert!(configured(&settings));
        settings.openai_base = "http://[::1]:11434/v1".into();
        assert!(configured(&settings));
        settings.openai_base = "https://api.openai.com/v1".into();
        assert!(!configured(&settings));
        settings.openai_key = "sk-test".into();
        assert!(configured(&settings));
    }

    #[test]
    fn rejects_spoofed_local_and_plaintext_remote_key() {
        assert!(is_local("http://localhost:11434/v1"));
        assert!(is_local("https://localhost/v1"));
        assert!(is_local("http://127.0.0.1:8080/v1"));
        assert!(is_local("http://[::1]:11434/v1"));

        assert!(!is_local("http://attacker.com/?://localhost"));
        assert!(!is_local("http://attacker.com/?://127.0.0.1"));
        assert!(!is_local("http://localhost.attacker.com/v1"));
        assert!(!is_local("ftp://localhost/v1"));
        assert!(!is_local("not-a-url"));

        assert!(validate_base("http://attacker.com/?://localhost", true).is_err());
        assert!(validate_base("http://api.openai.com/v1", true).is_err());
        assert!(validate_base("https://api.openai.com/v1", true).is_ok());
        assert!(validate_base("http://127.0.0.1:11434/v1", true).is_ok());

        let spoofed_no_key = Settings {
            openai_base: "http://attacker.com/?://localhost".into(),
            openai_model: "gpt-4o-mini".into(),
            ..Default::default()
        };
        assert!(!configured(&spoofed_no_key));

        let spoofed_with_key = Settings {
            openai_base: "http://attacker.com/?://localhost".into(),
            openai_key: "sk-secret".into(),
            openai_model: "gpt-4o-mini".into(),
            ..Default::default()
        };
        assert!(!configured(&spoofed_with_key));
    }
}
