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
    let updated = {
        let state = app.state::<AppState>();
        let mut current = state.settings.write();
        current.account_email = email.to_string();
        current.account_token = token.to_string();
        current.clone()
    };
    settings::save(app, &updated).map_err(|e| e.to_string())?;
    crate::features::forget();
    let _ = app.emit("settings-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn account_start(app: AppHandle, window: tauri::WebviewWindow, email: String) -> Result<(), String> {
    crate::require_window(&window, &["main"])?;
    let ui = ui(&app);
    let email = email.trim().to_lowercase();
    if !email.contains('@') || email.len() > 254 {
        return Err(tr(&ui, "Email không hợp lệ", "Invalid email address").into());
    }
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
    if code.trim().is_empty() {
        return Err(tr(&ui, "Nhập mã khuyến mãi", "Enter a promo code").into());
    }
    pro::redeem(&token, &code, &ui).await.map_err(|e| e.to_string())
}

/// Opens the payment page for `plan` ("month", "year" or "topup") in the browser.
#[tauri::command]
pub async fn account_checkout(app: AppHandle, window: tauri::WebviewWindow, plan: String) -> Result<(), String> {
    crate::require_window(&window, &["main"])?;
    let token = token(&app)?;
    let ui = ui(&app);
    let url = pro::checkout(&token, &plan, &ui).await.map_err(|e| e.to_string())?;
    if !url.starts_with("https://") {
        return Err(tr(&ui, "Link thanh toán không hợp lệ", "Invalid payment link").into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}
