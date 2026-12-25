//! Swipelate account (email OTP) and Swipelate Pro, which polishes through
//! `server/` with the owner's Claude key. The session token goes in a header,
//! never in a URL.

use std::time::Duration;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::writing::{Change, Polished};
use crate::settings::Settings;

const DEFAULT_BASE: &str = "https://api.swipelate.com";

fn is_valid_account_url(raw: &str, allow_local_http: bool) -> bool {
    let Ok(url) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    if url.host_str().is_none() {
        return false;
    }
    if url.scheme() == "https" {
        return true;
    }
    allow_local_http
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1" | "[::1]"))
}

fn resolve_base(runtime: Option<&str>, compiled: Option<&str>, debug: bool) -> String {
    let chosen = if debug { runtime.or(compiled) } else { compiled };
    chosen
        .map(str::trim)
        .filter(|url| !url.is_empty() && is_valid_account_url(url, debug))
        .unwrap_or(DEFAULT_BASE)
        .trim_end_matches('/')
        .to_string()
}

/// The worker in `server/`; QT_ACCOUNT_URL overrides it at build time, and at
/// run time only in debug builds (for testing against `wrangler dev`).
pub fn base() -> String {
    let runtime = if cfg!(debug_assertions) {
        std::env::var("QT_ACCOUNT_URL").ok()
    } else {
        None
    };
    resolve_base(runtime.as_deref(), option_env!("QT_ACCOUNT_URL"), cfg!(debug_assertions))
}

/// Error text the popup recognises: no Pro left, offer to upgrade.
pub const LIMIT: &str = "PRO_LIMIT";

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Account {
    pub email: String,
    /// "free" or "pro".
    pub plan: String,
    /// End of the paid period, as an ISO date; empty when never paid.
    pub pro_until: String,
    /// Set for 3 days after Pro ends, while a few calls a day are left.
    pub grace_until: String,
    pub trial_left: u32,
    /// Pro calls left this month (or trial calls left on the free plan).
    pub remaining: u32,
    /// 3,000 plus the calls bought this month.
    pub monthly_limit: u32,
    /// Calls bought this month on top of the 3,000.
    pub topup: u32,
    pub daily_limit: u32,
    pub daily_left: u32,
    /// When this month's calls start again, as an ISO date.
    pub resets_at: String,
    /// Texts longer than this many characters cost 2 calls.
    pub long_chars: u32,
    pub max_devices: u32,
    /// Sessions on other devices this sign-in ended (only right after signing in).
    pub signed_out: u32,
    pub pro_only: ProOnly,
}

/// `vi` or `en` text for the interface language `ui`.
pub fn tr<'a>(ui: &str, vi: &'a str, en: &'a str) -> &'a str {
    if ui == "en" {
        en
    } else {
        vi
    }
}

/// The server's message for an error answer, by status.
fn failure(status: u16, json: &Value, ui: &str) -> anyhow::Error {
    let message = json.get("error").and_then(Value::as_str).unwrap_or_default().to_string();
    match status {
        401 => anyhow::anyhow!(tr(
            ui,
            "Phiên đăng nhập Swipelate đã hết hạn, hoặc tài khoản vừa đăng nhập trên thiết bị khác. Đăng nhập lại trong Cài đặt → Tài khoản.",
            "Your Swipelate session has ended, or the account was signed in on another device. Sign in again in Settings → Account."
        )),
        402 => anyhow::anyhow!("{LIMIT}: {message}"),
        _ if !message.is_empty() => anyhow::anyhow!(message),
        _ => anyhow::anyhow!("{} {status}", tr(ui, "Máy chủ Swipelate trả về lỗi", "The Swipelate server answered with error")),
    }
}

/// Calls the worker, which writes its error messages in `ui` ("vi" or "en").
async fn call_raw(path: &str, token: Option<&str>, body: Option<Value>, ui: &str) -> anyhow::Result<(u16, Value)> {
    let url = format!("{}{path}", base());
    let client = super::http();
    let mut request = match &body {
        Some(body) => client.post(&url).json(body),
        None => client.get(&url),
    }
    .timeout(Duration::from_secs(45))
    .header("accept-language", tr(ui, "vi", "en"));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request.send().await?;
    let status = response.status().as_u16();
    let json: Value = response.json().await.unwrap_or(Value::Null);
    Ok((status, json))
}

async fn call(path: &str, token: Option<&str>, body: Option<Value>, ui: &str) -> anyhow::Result<Value> {
    let (status, json) = call_raw(path, token, body, ui).await?;
    if !(200..300).contains(&status) {
        return Err(failure(status, &json, ui));
    }
    Ok(json)
}

/// Reads the polish answer of the server.
pub fn parse(json: &Value, ui: &str) -> anyhow::Result<Polished> {
    let text = json.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    anyhow::ensure!(!text.is_empty(), "{}", tr(ui, "Máy chủ Swipelate không trả về bản đã sửa", "The Swipelate server sent no polished text"));
    let changes = serde_json::from_value::<Vec<Change>>(json.get("changes").cloned().unwrap_or(json!([]))).unwrap_or_default();
    let warning = json.get("warning").and_then(Value::as_str).map(str::trim).filter(|w| !w.is_empty()).map(str::to_string);
    let remaining = json.get("remaining").and_then(Value::as_u64).map(|n| n as u32);
    let weight = json.get("weight").and_then(Value::as_u64).map(|n| n as u32);
    Ok(Polished { text, changes, warning, remaining, weight, engine: "pro".into(), ..Default::default() })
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
    let ui = settings.app_language.as_str();
    parse(&call("/polish", Some(settings.account_token.trim()), Some(body), ui).await?, ui)
}

/// Sends the one-time code to `email`.
pub async fn start(email: &str, ui: &str) -> anyhow::Result<()> {
    call("/auth/start", None, Some(json!({ "email": email.trim() })), ui).await.map(|_| ())
}

/// Checks the code; answers with the session token and how many other
/// devices were signed out to keep within the limit.
pub async fn verify(email: &str, code: &str, ui: &str) -> anyhow::Result<(String, u32)> {
    let device = format!("Swipelate {} ({})", env!("CARGO_PKG_VERSION"), std::env::consts::OS);
    let json = call("/auth/verify", None, Some(json!({ "email": email.trim(), "code": code.trim(), "device": device })), ui).await?;
    let signed_out = json.get("signed_out").and_then(Value::as_u64).unwrap_or(0) as u32;
    json.get("token")
        .and_then(Value::as_str)
        .map(|token| (token.to_string(), signed_out))
        .ok_or_else(|| anyhow::anyhow!("{}", tr(ui, "Máy chủ Swipelate không trả về phiên đăng nhập", "The Swipelate server sent no session")))
}

/// Which features need Pro right now; the owner switches them in the admin page.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ProOnly {
    pub polish: bool,
    pub live: bool,
}

pub async fn features(ui: &str) -> anyhow::Result<ProOnly> {
    let json = call("/features", None, None, ui).await?;
    Ok(serde_json::from_value(json.get("pro_only").cloned().unwrap_or(json!({})))?)
}

pub async fn me(token: &str, ui: &str) -> anyhow::Result<Account> {
    Ok(serde_json::from_value(call("/me", Some(token), None, ui).await?)?)
}

pub async fn logout(token: &str, ui: &str) -> anyhow::Result<()> {
    call("/auth/logout", Some(token), Some(json!({})), ui).await.map(|_| ())
}

/// Applies a promo code (e.g. days of Pro); answers with the updated account.
pub async fn redeem(token: &str, code: &str, ui: &str) -> anyhow::Result<Account> {
    Ok(serde_json::from_value(call("/redeem", Some(token), Some(json!({ "code": code.trim() })), ui).await?)?)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CheckoutSession {
    pub provider: String,
    pub url: String,
    pub order_code: String,
    pub amount: u64,
    pub description: String,
    pub bank: String,
    pub account: String,
    pub holder: String,
    pub qr_url: String,
    pub qr_data_url: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct OrderStatus {
    #[serde(rename = "ref")]
    pub order_ref: String,
    pub plan: String,
    pub months: u32,
    pub amount: u64,
    pub currency: String,
    pub status: String,
    pub bank: String,
    pub account: String,
    pub holder: String,
    pub qr_url: String,
    pub paid_at: Option<u64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UserPayment {
    pub id: u64,
    pub provider: String,
    pub provider_ref: String,
    pub plan: String,
    pub amount: u64,
    pub currency: String,
    pub created_at: u64,
    pub paid_at: Option<u64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RefundRequestItem {
    pub id: Option<u64>,
    pub payment_id: Option<u64>,
    pub order_ref: String,
    pub reason: String,
    pub bank_name: String,
    pub bank_account: String,
    pub bank_holder: String,
    pub has_qr: bool,
    pub status: String,
    pub admin_note: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct MyPayments {
    pub payments: Vec<UserPayment>,
    pub refunds: Vec<RefundRequestItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RefundRequestInput {
    pub payment_id: Option<u64>,
    pub order_ref: String,
    pub reason: String,
    pub bank_name: String,
    pub bank_account: String,
    pub bank_holder: String,
    pub qr_image: String,
}

const MAX_QR_IMAGE_BYTES: usize = 512 * 1024;

pub fn is_allowed_qr_url(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    url.scheme() == "https" && matches!(url.host_str(), Some("vietqr.app" | "img.vietqr.io"))
}

/// Downloads a VietQR image from an allowlisted HTTPS host and returns a `data:image/...;base64,...` URI
/// so the settings window can display it without relaxing its strict `img-src 'self' data: blob:` CSP.
pub async fn fetch_qr_data_url(qr_url: &str, ui: &str) -> anyhow::Result<String> {
    anyhow::ensure!(
        is_allowed_qr_url(qr_url),
        "{}",
        tr(ui, "Đường dẫn mã QR không hợp lệ", "Invalid QR image URL")
    );
    let response = super::http()
        .get(qr_url.trim())
        .timeout(Duration::from_secs(10))
        .send()
        .await?;
    anyhow::ensure!(
        response.status().is_success(),
        "{}",
        tr(ui, "Không tải được ảnh mã QR", "Could not load the QR image")
    );
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match mime.as_str() {
        "image/png" => "image/png",
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/webp" => "image/webp",
        _ => anyhow::bail!("{}", tr(ui, "Ảnh mã QR không đúng định dạng", "Unexpected QR image format")),
    };
    let bytes = response.bytes().await?;
    anyhow::ensure!(
        !bytes.is_empty() && bytes.len() <= MAX_QR_IMAGE_BYTES,
        "{}",
        tr(ui, "Ảnh mã QR không hợp lệ", "Invalid QR image size")
    );
    Ok(format!("data:{mime};base64,{}", BASE64.encode(&bytes)))
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PlanTerms {
    pub amount: u64,
    pub months: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credits: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PlansCatalog {
    pub month: PlanTerms,
    pub year: PlanTerms,
    pub topup: PlanTerms,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PlansResponse {
    pub plans: PlansCatalog,
    pub editable: bool,
}

pub fn parse_plans(json: &Value, ui: &str) -> anyhow::Result<PlansResponse> {
    let parsed: PlansResponse = serde_json::from_value(json.clone())?;
    anyhow::ensure!(
        parsed.plans.month.amount > 0
            && parsed.plans.month.months > 0
            && parsed.plans.year.amount > 0
            && parsed.plans.year.months > 0
            && parsed.plans.topup.amount > 0,
        "{}",
        tr(ui, "Không đọc được bảng giá từ máy chủ", "Could not read pricing from server")
    );
    Ok(parsed)
}

/// Fetches the live Pro pricing catalogue from `GET /billing/plans`.
pub async fn plans(ui: &str) -> anyhow::Result<PlansResponse> {
    let json = call("/billing/plans", None, None, ui).await?;
    parse_plans(&json, ui)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChangedPlan {
    pub id: String,
    pub amount: u64,
    pub months: u32,
    pub credits: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CheckoutStatus {
    Session(CheckoutSession),
    PlanChanged(ChangedPlan),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CheckoutResponse {
    PlanChanged {
        ok: bool,
        error: String,
        plan: ChangedPlan,
    },
    Session(CheckoutSession),
}

pub fn build_checkout_body(plan: &str, expected_amount: Option<i64>, expected_months: Option<i64>) -> Value {
    let mut body = json!({ "plan": plan });
    if let Some(amount) = expected_amount {
        body["expected_amount"] = json!(amount);
    }
    if let Some(months) = expected_months {
        body["expected_months"] = json!(months);
    }
    body
}

pub fn parse_checkout_response(status: u16, json: &Value, ui: &str) -> anyhow::Result<CheckoutStatus> {
    if status == 409 && json.get("error").and_then(Value::as_str) == Some("plan_changed") {
        let changed: ChangedPlan = serde_json::from_value(json.get("plan").cloned().unwrap_or(Value::Null))?;
        anyhow::ensure!(
            !changed.id.is_empty() && changed.amount > 0,
            "{}",
            tr(ui, "Bảng giá đã thay đổi, vui lòng làm mới.", "Pricing has changed, please refresh.")
        );
        return Ok(CheckoutStatus::PlanChanged(changed));
    }
    if !(200..300).contains(&status) {
        return Err(failure(status, json, ui));
    }
    let url = json.get("url").and_then(Value::as_str).unwrap_or("").to_string();
    let provider = json.get("provider").and_then(Value::as_str).unwrap_or("payos").to_string();
    if provider != "sepay" && url.is_empty() {
        anyhow::bail!(
            "{}",
            tr(
                ui,
                "Máy chủ Swipelate không trả về link thanh toán",
                "The Swipelate server sent no payment link"
            )
        );
    }
    let order_code = match json.get("orderCode") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    };
    Ok(CheckoutStatus::Session(CheckoutSession {
        provider,
        url,
        order_code,
        amount: json.get("amount").and_then(Value::as_u64).unwrap_or(0),
        description: json.get("description").and_then(Value::as_str).unwrap_or_default().to_string(),
        bank: json.get("bank").and_then(Value::as_str).unwrap_or_default().to_string(),
        account: json.get("account").and_then(Value::as_str).unwrap_or_default().to_string(),
        holder: json.get("holder").and_then(Value::as_str).unwrap_or_default().to_string(),
        qr_url: json.get("qrUrl").and_then(Value::as_str).unwrap_or_default().to_string(),
        qr_data_url: String::new(),
    }))
}

/// Creates a payment checkout session for `plan` ("month", "year" or "topup").
pub async fn checkout_session(
    token: &str,
    plan: &str,
    expected_amount: Option<i64>,
    expected_months: Option<i64>,
    ui: &str,
) -> anyhow::Result<CheckoutStatus> {
    let body = build_checkout_body(plan, expected_amount, expected_months);
    let (status, json) = call_raw("/billing/checkout", Some(token), Some(body), ui).await?;
    parse_checkout_response(status, &json, ui)
}

/// Polls public order status for a SePay order reference (`SWP...`).
pub async fn order_status(order_code: &str, ui: &str) -> anyhow::Result<OrderStatus> {
    let code = order_code.trim();
    anyhow::ensure!(
        !code.is_empty() && code.len() <= 32 && code.chars().all(|c| c.is_ascii_alphanumeric()),
        "{}",
        tr(ui, "Mã đơn không hợp lệ", "Invalid order code")
    );
    let path = format!("/billing/order?ref={}", urlencoding::encode(code));
    Ok(serde_json::from_value(call(&path, None, None, ui).await?)?)
}

/// Lists the signed-in account's paid orders and submitted refund requests.
pub async fn my_payments(token: &str, ui: &str) -> anyhow::Result<MyPayments> {
    Ok(serde_json::from_value(call("/billing/my-payments", Some(token), None, ui).await?)?)
}

/// Submits a refund request (with reason + optional QR image or bank details).
pub async fn request_refund(token: &str, input: &RefundRequestInput, ui: &str) -> anyhow::Result<RefundRequestItem> {
    let body = serde_json::to_value(input)?;
    let answer = call("/billing/refund-request", Some(token), Some(body), ui).await?;
    Ok(serde_json::from_value(answer.get("request").cloned().unwrap_or(Value::Null))?)
}

/// Two-way Flashcard sync with `POST /v1/vocab/sync`.
pub async fn vocab_sync(token: &str, payload: Value, ui: &str) -> anyhow::Result<Value> {
    call("/v1/vocab/sync", Some(token), Some(payload), ui).await
}

pub async fn account_preferences(token: &str, payload: Option<Value>, ui: &str) -> anyhow::Result<Value> {
    call("/v1/account/preferences", Some(token), payload, ui).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_server_answer() {
        let answer = json!({
            "text": " Could you send me the report? ",
            "changes": [{ "from": "send to me", "to": "send me", "why": "x" }],
            "warning": "",
            "remaining": 2990,
            "weight": 2
        });
        let polished = parse(&answer, "vi").unwrap();
        assert_eq!(polished.text, "Could you send me the report?");
        assert_eq!(polished.changes.len(), 1);
        assert_eq!(polished.warning, None);
        assert_eq!(polished.remaining, Some(2990));
        assert_eq!(polished.weight, Some(2));
        assert_eq!(polished.engine, "pro");
        assert!(parse(&json!({ "text": "" }), "vi").is_err());
    }

    #[test]
    fn no_pro_left_is_recognisable() {
        let error = failure(402, &json!({ "error": "Hết lượt dùng thử" }), "vi");
        assert!(error.to_string().starts_with(LIMIT));
        assert!(failure(401, &Value::Null, "vi").to_string().contains("Đăng nhập lại"));
        assert!(failure(401, &Value::Null, "en").to_string().contains("Sign in again"));
        assert_eq!(failure(500, &Value::Null, "vi").to_string(), "Máy chủ Swipelate trả về lỗi 500");
        assert_eq!(failure(500, &Value::Null, "en").to_string(), "The Swipelate server answered with error 500");
    }

    #[test]
    fn older_servers_still_parse() {
        let account: Account = serde_json::from_value(json!({ "email": "a@b.c", "plan": "pro", "remaining": 5 })).unwrap();
        assert_eq!(account.remaining, 5);
        assert_eq!(account.daily_limit, 0);
    }

    #[test]
    fn base_url_policy_blocks_runtime_env_in_release() {
        assert_eq!(
            resolve_base(Some("https://evil.example"), None, false),
            DEFAULT_BASE
        );
        assert_eq!(
            resolve_base(None, Some("http://insecure.example"), false),
            DEFAULT_BASE
        );
        assert_eq!(
            resolve_base(None, Some("https://api.swipelate.com/"), false),
            "https://api.swipelate.com"
        );
        assert_eq!(
            resolve_base(Some("http://127.0.0.1:8787/"), None, true),
            "http://127.0.0.1:8787"
        );
        assert_eq!(
            resolve_base(Some("http://evil.example"), None, true),
            DEFAULT_BASE
        );
    }

    #[test]
    fn qr_url_allowlist_blocks_untrusted_hosts() {
        assert!(is_allowed_qr_url(
            "https://vietqr.app/img?bank=MBBank&acc=0359731884&amount=39000&des=SWP23456789"
        ));
        assert!(is_allowed_qr_url("https://img.vietqr.io/image/MB-0359731884-compact.png"));
        assert!(!is_allowed_qr_url("http://vietqr.app/img"));
        assert!(!is_allowed_qr_url("https://evil.example/qr.png"));
        assert!(!is_allowed_qr_url("file:///C:/Windows/win.ini"));
    }

    #[test]
    fn parses_live_plans_and_rejects_empty_catalogue() {
        let payload = json!({
            "plans": {
                "month": { "amount": 59000, "months": 2 },
                "year": { "amount": 490000, "months": 12 },
                "topup": { "amount": 20000, "months": 0, "credits": 1000 }
            },
            "editable": true
        });
        let parsed = parse_plans(&payload, "vi").unwrap();
        assert_eq!(parsed.plans.month, PlanTerms { amount: 59000, months: 2, credits: None });
        assert_eq!(parsed.plans.year, PlanTerms { amount: 490000, months: 12, credits: None });
        assert_eq!(parsed.plans.topup, PlanTerms { amount: 20000, months: 0, credits: Some(1000) });
        assert!(parsed.editable);

        assert!(parse_plans(&json!({}), "en").is_err());
        assert!(parse_plans(&json!({ "plans": { "month": { "amount": 0, "months": 1 } } }), "vi").is_err());
    }

    #[test]
    fn handles_409_plan_changed_and_builds_expected_fields() {
        assert_eq!(build_checkout_body("month", None, None), json!({ "plan": "month" }));
        assert_eq!(
            build_checkout_body("month", Some(39000), Some(1)),
            json!({ "plan": "month", "expected_amount": 39000, "expected_months": 1 })
        );

        let conflict = json!({
            "ok": false,
            "error": "plan_changed",
            "plan": { "id": "month", "amount": 59000, "months": 2, "credits": null }
        });
        let status = parse_checkout_response(409, &conflict, "en").unwrap();
        assert_eq!(
            status,
            CheckoutStatus::PlanChanged(ChangedPlan {
                id: "month".into(),
                amount: 59000,
                months: 2,
                credits: None,
            })
        );

        let serialized = serde_json::to_value(CheckoutResponse::PlanChanged {
            ok: false,
            error: "plan_changed".into(),
            plan: ChangedPlan {
                id: "month".into(),
                amount: 59000,
                months: 2,
                credits: None,
            },
        })
        .unwrap();
        assert_eq!(serialized, conflict);

        assert!(parse_checkout_response(409, &json!({ "error": "other_conflict" }), "en").is_err());
        assert!(parse_checkout_response(409, &json!({ "error": "plan_changed", "plan": {} }), "en").is_err());

        let payos = json!({
            "url": "https://pay.payos.vn/web/abc",
            "orderCode": 123456
        });
        match parse_checkout_response(200, &payos, "vi").unwrap() {
            CheckoutStatus::Session(s) => {
                assert_eq!(s.url, "https://pay.payos.vn/web/abc");
                assert_eq!(s.order_code, "123456");
            }
            CheckoutStatus::PlanChanged(_) => panic!("expected session"),
        }
    }
}
