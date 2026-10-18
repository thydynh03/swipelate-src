//! The Swipelate account in the settings window: sign in with an emailed code,
//! show the plan, sign out, open the payment page. The session token stays in
//! the Rust side; the settings window only ever sees the email.

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::engine::pro;
use crate::{settings, AppState};

fn token(app: &AppHandle) -> Result<String, String> {
    let token = app.state::<AppState>().settings.read().account_token.trim().to_string();
    if token.is_empty() {
        return Err("Chưa đăng nhập tài khoản Swipelate".into());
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
    let _ = app.emit("settings-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn account_start(email: String) -> Result<(), String> {
    let email = email.trim().to_lowercase();
    if !email.contains('@') || email.len() > 254 {
        return Err("Email không hợp lệ".into());
    }
    pro::start(&email).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn account_verify(app: AppHandle, email: String, code: String) -> Result<pro::Account, String> {
    let email = email.trim().to_lowercase();
    let token = pro::verify(&email, &code).await.map_err(|e| e.to_string())?;
    remember(&app, &email, &token)?;
    pro::me(&token).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn account_me(app: AppHandle) -> Result<pro::Account, String> {
    let token = token(&app)?;
    match pro::me(&token).await {
        Ok(account) => Ok(account),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub async fn account_logout(app: AppHandle) -> Result<(), String> {
    if let Ok(token) = token(&app) {
        // Signed out here even when the server cannot be reached.
        if let Err(error) = pro::logout(&token).await {
            crate::log(format!("logout: {error:#}"));
        }
    }
    remember(&app, "", "")
}

/// Applies a promo code such as "swipelate2026" (3 days of Pro).
#[tauri::command]
pub async fn account_redeem(app: AppHandle, code: String) -> Result<pro::Account, String> {
    let token = token(&app)?;
    if code.trim().is_empty() {
        return Err("Nhập mã khuyến mãi".into());
    }
    pro::redeem(&token, &code).await.map_err(|e| e.to_string())
}

/// Opens the payment page for `plan` ("month" or "year") in the browser.
#[tauri::command]
pub async fn account_checkout(app: AppHandle, plan: String) -> Result<(), String> {
    let token = token(&app)?;
    let url = pro::checkout(&token, &plan).await.map_err(|e| e.to_string())?;
    if !url.starts_with("https://") {
        return Err("Link thanh toán không hợp lệ".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}
