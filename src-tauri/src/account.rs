//! The Swipelate account in the settings window: sign in with an emailed code,
//! show the plan, sign out, open the payment page. The session token stays in
//! the Rust side; the settings window only ever sees the email.

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::engine::pro::{self, tr};
use crate::{settings, AppState};

/// The interface language, so server and app errors match it.
fn ui(app: &AppHandle) -> String {
    app.state::<AppState>().settings.read().app_language.clone()
}

fn token(app: &AppHandle) -> Result<String, String> {
    let token = app.state::<AppState>().settings.read().account_token.trim().to_string();
    if token.is_empty() {
        return Err(tr(&ui(app), "Chưa đăng nhập tài khoản Swipelate", "Not signed in to Swipelate").into());
    }
    Ok(token)
}

/// Stores (or clears) the session and tells every window.
fn remember(app: &AppHandle, email: &str, token: &str) -> Result<(), String> {
    let _guard = crate::vocab::LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let updated = {
        let state = app.state::<AppState>();
        let mut current = state.settings.write();
        current.account_email = email.to_string();
        current.account_token = token.to_string();
        current.clone()
    };
    crate::vocab::account_changed();
    let _ = app.emit("vocab-changed", ());
    settings::save(app, &updated).map_err(|e| e.to_string())?;
    crate::features::forget();
    let _ = app.emit("settings-changed", ());
    Ok(())
}

fn validate_email(raw: &str, ui: &str) -> Result<String, String> {
    let email = raw.trim().to_lowercase();
    let valid = !email.is_empty()
        && email.len() <= 254
        && !email.chars().any(char::is_whitespace)
        && matches!(email.split_once('@'), Some((local, domain)) if !local.is_empty() && !domain.is_empty() && !domain.contains('@') && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.'));
    if !valid {
        return Err(tr(ui, "Email không hợp lệ", "Invalid email address").into());
    }
    Ok(email)
}

fn validate_promo_code(raw: &str, ui: &str) -> Result<String, String> {
    let code = raw.trim().to_string();
    if code.is_empty() {
        return Err(tr(ui, "Nhập mã khuyến mãi", "Enter a promo code").into());
    }
    Ok(code)
}

fn validate_checkout_url(raw: &str, ui: &str) -> Result<String, String> {
    let url = raw.trim();
    let parsed = reqwest::Url::parse(url).ok();
    let ok = parsed
        .as_ref()
        .is_some_and(|u| u.scheme() == "https" && u.host_str().is_some());
    if !ok {
        return Err(tr(ui, "Link thanh toán không hợp lệ", "Invalid payment link").into());
    }
    Ok(url.to_string())
}

#[tauri::command]
pub async fn account_start(app: AppHandle, window: tauri::WebviewWindow, email: String) -> Result<(), String> {
    crate::require_window(&window, &["main"])?;
    let ui = ui(&app);
    let email = validate_email(&email, &ui)?;
    pro::start(&email, &ui).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn account_verify(app: AppHandle, window: tauri::WebviewWindow, email: String, code: String) -> Result<pro::Account, String> {
    crate::require_window(&window, &["main"])?;
    let ui = ui(&app);
    let email = email.trim().to_lowercase();
    let (token, signed_out) = pro::verify(&email, &code, &ui).await.map_err(|e| e.to_string())?;
    remember(&app, &email, &token)?;
    let mut account = pro::me(&token, &ui).await.map_err(|e| e.to_string())?;
    account.signed_out = signed_out;
    Ok(account)
}

#[tauri::command]
pub async fn account_me(app: AppHandle, window: tauri::WebviewWindow) -> Result<pro::Account, String> {
    crate::require_window(&window, &["main"])?;
    let token = token(&app)?;
    // Refreshing the account (after paying, for one) also refreshes what it may use.
    crate::features::forget();
    pro::me(&token, &ui(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn account_preferences(
    app: AppHandle,
    window: tauri::WebviewWindow,
    upload: bool,
) -> Result<serde_json::Value, String> {
    crate::require_window(&window, &["main"])?;
    let token = token(&app)?;
    let payload = upload.then(|| {
        let state = app.state::<AppState>();
        let settings = state.settings.read();
        serde_json::json!({
            "target_language": settings.primary_lang,
            "excluded_apps": settings.excluded_apps,
        })
    });
    pro::account_preferences(&token, payload, &ui(&app))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn account_logout(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    crate::require_window(&window, &["main"])?;
    if let Ok(token) = token(&app) {
        // Signed out here even when the server cannot be reached.
        if let Err(error) = pro::logout(&token, &ui(&app)).await {
            crate::log(format!("logout: {}", crate::safe_error(error.as_ref())));
        }
    }
    remember(&app, "", "")
}

/// Applies a promo code such as "swipelate2026" (3 days of Pro).
#[tauri::command]
pub async fn account_redeem(app: AppHandle, window: tauri::WebviewWindow, code: String) -> Result<pro::Account, String> {
    crate::require_window(&window, &["main"])?;
    let token = token(&app)?;
    let ui = ui(&app);
    let code = validate_promo_code(&code, &ui)?;
    pro::redeem(&token, &code, &ui).await.map_err(|e| e.to_string())
}

/// Fetches the live Pro pricing catalogue from `GET /billing/plans`.
#[tauri::command]
pub async fn account_plans(app: AppHandle, window: tauri::WebviewWindow) -> Result<pro::PlansResponse, String> {
    crate::require_window(&window, &["main"])?;
    pro::plans(&ui(&app)).await.map_err(|e| e.to_string())
}

/// Starts checkout for `plan` ("month", "year" or "topup").
/// For SePay, returns full transfer details + base64 QR data URL for in-app desktop payment
/// (leaving `qr_data_url` empty on image fetch failure so the user can retry or copy the bank details).
/// For legacy PayOS, opens the checkout URL in the default browser.
/// Returns `CheckoutResponse::PlanChanged` when pricing changed so the UI can refresh and confirm.
#[tauri::command]
pub async fn account_checkout(
    app: AppHandle,
    window: tauri::WebviewWindow,
    plan: String,
    expected_amount: Option<i64>,
    expected_months: Option<i64>,
) -> Result<pro::CheckoutResponse, String> {
    crate::require_window(&window, &["main"])?;
    let token = token(&app)?;
    let ui = ui(&app);
    match pro::checkout_session(&token, &plan, expected_amount, expected_months, &ui)
        .await
        .map_err(|e| e.to_string())?
    {
        pro::CheckoutStatus::PlanChanged(changed) => Ok(pro::CheckoutResponse::PlanChanged {
            ok: false,
            error: "plan_changed".into(),
            plan: changed,
        }),
        pro::CheckoutStatus::Session(mut session) => {
            if session.provider == "sepay" {
                if !session.qr_url.is_empty() {
                    match pro::fetch_qr_data_url(&session.qr_url, &ui).await {
                        Ok(data_url) => session.qr_data_url = data_url,
                        Err(error) => crate::log(format!("qr fetch: {}", crate::safe_error(error.as_ref()))),
                    }
                }
            } else {
                session.url = validate_checkout_url(&session.url, &ui)?;
                app.opener().open_url(&session.url, None::<&str>).map_err(|e| e.to_string())?;
            }
            Ok(pro::CheckoutResponse::Session(session))
        }
    }
}

/// Retries loading a VietQR image as a `data:image/...;base64,...` URI.
#[tauri::command]
pub async fn account_fetch_qr(app: AppHandle, window: tauri::WebviewWindow, qr_url: String) -> Result<String, String> {
    crate::require_window(&window, &["main"])?;
    pro::fetch_qr_data_url(&qr_url, &ui(&app)).await.map_err(|e| e.to_string())
}

/// Polls public SePay order status (`pending` / `paid`).
#[tauri::command]
pub async fn account_order_status(
    app: AppHandle,
    window: tauri::WebviewWindow,
    order_code: String,
) -> Result<pro::OrderStatus, String> {
    crate::require_window(&window, &["main"])?;
    pro::order_status(&order_code, &ui(&app)).await.map_err(|e| e.to_string())
}

/// Lists the signed-in user's paid orders and refund requests.
#[tauri::command]
pub async fn account_my_payments(app: AppHandle, window: tauri::WebviewWindow) -> Result<pro::MyPayments, String> {
    crate::require_window(&window, &["main"])?;
    let token = token(&app)?;
    pro::my_payments(&token, &ui(&app)).await.map_err(|e| e.to_string())
}

/// Submits a refund request to the server (notifies admin email + shows on admin dashboard).
#[tauri::command]
pub async fn account_request_refund(
    app: AppHandle,
    window: tauri::WebviewWindow,
    input: pro::RefundRequestInput,
) -> Result<pro::RefundRequestItem, String> {
    crate::require_window(&window, &["main"])?;
    let token = token(&app)?;
    pro::request_refund(&token, &input, &ui(&app)).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_normalizes_email() {
        assert_eq!(validate_email("  Alice@Example.COM ", "en").unwrap(), "alice@example.com");
        assert!(validate_email("", "vi").unwrap_err().contains("không hợp lệ"));
        assert!(validate_email("no-at-sign.com", "en").unwrap_err().contains("Invalid"));
        assert!(validate_email("user@localhost", "en").is_err());
        assert!(validate_email("user @example.com", "en").is_err());
        assert!(validate_email(&format!("{}@example.com", "a".repeat(250)), "en").is_err());
    }

    #[test]
    fn validates_promo_code_and_checkout_url() {
        assert_eq!(validate_promo_code("  SWIPELATE2026 ", "en").unwrap(), "SWIPELATE2026");
        assert!(validate_promo_code("   ", "vi").unwrap_err().contains("khuyến mãi"));
        assert!(validate_promo_code("", "en").unwrap_err().contains("promo code"));

        assert_eq!(
            validate_checkout_url("https://pay.payos.vn/web/abc", "en").unwrap(),
            "https://pay.payos.vn/web/abc"
        );
        assert!(validate_checkout_url("http://pay.payos.vn/web/abc", "en").is_err());
        assert!(validate_checkout_url("javascript:alert(1)", "vi").is_err());
        assert!(validate_checkout_url("https://", "en").is_err());
    }
}
