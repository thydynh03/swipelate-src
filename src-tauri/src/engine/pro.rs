//! Swipelate account (email OTP) and Swipelate Pro, which polishes through
//! `server/` with the owner's Claude key. The session token goes in a header,
//! never in a URL.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::writing::{Change, Polished};
use crate::settings::Settings;

/// The worker in `server/`; QT_ACCOUNT_URL overrides it (at build time for a
/// release, at run time to test against `wrangler dev`).
pub fn base() -> String {
    std::env::var("QT_ACCOUNT_URL")
        .ok()
        .or_else(|| option_env!("QT_ACCOUNT_URL").map(str::to_string))
        .filter(|url| !url.trim().is_empty())
        .unwrap_or_else(|| "https://quick-translate-stats.request-desk.workers.dev".into())
        .trim_end_matches('/')
        .to_string()
}

/// Error text the popup recognises: no Pro left, offer to upgrade.
pub const LIMIT: &str = "PRO_LIMIT";

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Account {
    pub email: String,
    /// "free" or "pro".
    pub plan: String,
    /// End of the paid period, as an ISO date; empty when never paid.
    pub pro_until: String,
    pub trial_left: u32,
    /// Pro calls left this month (or trial calls left on the free plan).
    pub remaining: u32,
    pub monthly_limit: u32,
}

/// The server's message for an error answer, by status.
fn failure(status: u16, json: &Value) -> anyhow::Error {
    let message = json.get("error").and_then(Value::as_str).unwrap_or_default().to_string();
    match status {
        401 => anyhow::anyhow!("Phiên đăng nhập Swipelate đã hết hạn. Đăng nhập lại trong Cài đặt → Tài khoản."),
        402 => anyhow::anyhow!("{LIMIT}: {message}"),
        _ if !message.is_empty() => anyhow::anyhow!(message),
        _ => anyhow::anyhow!("Máy chủ Swipelate trả về lỗi {status}"),
    }
}

async fn call(path: &str, token: Option<&str>, body: Option<Value>) -> anyhow::Result<Value> {
    let url = format!("{}{path}", base());
    let client = super::http();
    let mut request = match &body {
        Some(body) => client.post(&url).json(body),
        None => client.get(&url),
    }
    .timeout(Duration::from_secs(45));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request.send().await?;
    let status = response.status().as_u16();
    let json: Value = response.json().await.unwrap_or(Value::Null);
    if !(200..300).contains(&status) {
        return Err(failure(status, &json));
    }
    Ok(json)
}

/// Reads the polish answer of the server.
pub fn parse(json: &Value) -> anyhow::Result<Polished> {
    let text = json.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    anyhow::ensure!(!text.is_empty(), "Máy chủ Swipelate không trả về bản đã sửa");
    let changes = serde_json::from_value::<Vec<Change>>(json.get("changes").cloned().unwrap_or(json!([]))).unwrap_or_default();
    let warning = json.get("warning").and_then(Value::as_str).map(str::trim).filter(|w| !w.is_empty()).map(str::to_string);
    let remaining = json.get("remaining").and_then(Value::as_u64).map(|n| n as u32);
    Ok(Polished { text, changes, warning, remaining, engine: "pro".into(), ..Default::default() })
}

pub async fn polish(
    settings: &Settings,
    text: &str,
    source: Option<&str>,
    tone: &str,
    lang: &str,
    previous: Option<&str>,
) -> anyhow::Result<Polished> {
    let body = json!({
        "text": text,
        "source": source,
        "tone": tone,
        "lang": lang,
        "ui": settings.app_language,
        "previous": previous,
    });
    parse(&call("/polish", Some(settings.account_token.trim()), Some(body)).await?)
}

/// Sends the one-time code to `email`.
pub async fn start(email: &str) -> anyhow::Result<()> {
    call("/auth/start", None, Some(json!({ "email": email.trim() }))).await.map(|_| ())
}

/// Checks the code; answers with the session token.
pub async fn verify(email: &str, code: &str) -> anyhow::Result<String> {
    let device = format!("Swipelate {} ({})", env!("CARGO_PKG_VERSION"), std::env::consts::OS);
    let json = call("/auth/verify", None, Some(json!({ "email": email.trim(), "code": code.trim(), "device": device }))).await?;
    json.get("token")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| anyhow::anyhow!("Máy chủ Swipelate không trả về phiên đăng nhập"))
}

pub async fn me(token: &str) -> anyhow::Result<Account> {
    Ok(serde_json::from_value(call("/me", Some(token), None).await?)?)
}

pub async fn logout(token: &str) -> anyhow::Result<()> {
    call("/auth/logout", Some(token), Some(json!({}))).await.map(|_| ())
}

/// Applies a promo code (e.g. days of Pro); answers with the updated account.
pub async fn redeem(token: &str, code: &str) -> anyhow::Result<Account> {
    Ok(serde_json::from_value(call("/redeem", Some(token), Some(json!({ "code": code.trim() }))).await?)?)
}

/// A payment link for `plan` ("month" or "year"), to open in the browser.
pub async fn checkout(token: &str, plan: &str) -> anyhow::Result<String> {
    let json = call("/billing/checkout", Some(token), Some(json!({ "plan": plan }))).await?;
    json.get("url")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| anyhow::anyhow!("Máy chủ Swipelate không trả về link thanh toán"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_server_answer() {
        let polished = parse(&json!({
            "text": " Could you send me the report? ",
            "changes": [{ "from": "send to me", "to": "send me", "why": "x" }],
            "warning": "",
            "remaining": 2990
        }))
        .unwrap();
        assert_eq!(polished.text, "Could you send me the report?");
        assert_eq!(polished.changes.len(), 1);
        assert_eq!(polished.warning, None);
        assert_eq!(polished.remaining, Some(2990));
        assert_eq!(polished.engine, "pro");
        assert!(parse(&json!({ "text": "" })).is_err());
    }

    #[test]
    fn no_pro_left_is_recognisable() {
        let error = failure(402, &json!({ "error": "Hết lượt dùng thử" }));
        assert!(error.to_string().starts_with(LIMIT));
        assert!(failure(401, &Value::Null).to_string().contains("Đăng nhập lại"));
        assert_eq!(failure(500, &Value::Null).to_string(), "Máy chủ Swipelate trả về lỗi 500");
    }
}
