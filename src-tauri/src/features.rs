//! Feature switches the owner sets in the admin page (`server/src/features.js`):
//! a switched-on feature needs Swipelate Pro. Trau chuốt is enforced by the
//! server; live translation runs on this computer, so it is checked here.
//! The switches and the plan are cached for 30 minutes and fetched again
//! before saying no, so a user who has just paid is not turned away.
//! When the server cannot be reached and nothing is known yet, it is allowed.

use std::time::{Duration, Instant};

use parking_lot::Mutex;
use tauri::{AppHandle, Manager};

use crate::engine::pro::{self, tr};
use crate::{popup, AppState};

const FRESH: Duration = Duration::from_secs(30 * 60);

#[derive(Clone, Copy)]
struct Known {
    live_pro_only: bool,
    /// Pro, or within the days of grace after it.
    pro: bool,
    at: Instant,
}

static KNOWN: Mutex<Option<Known>> = Mutex::new(None);

fn allowed(known: &Known) -> bool {
    !known.live_pro_only || known.pro
}

/// Fetches the switches and, when live needs Pro, the plan.
async fn refresh(app: &AppHandle) {
    let (token, ui) = {
        let state = app.state::<AppState>();
        let settings = state.settings.read();
        (settings.account_token.trim().to_string(), settings.app_language.clone())
    };
    let previous = *KNOWN.lock();
    let known = match pro::features(&ui).await {
        Ok(flags) => {
            let pro = if flags.live && !token.is_empty() {
                match pro::me(&token, &ui).await {
                    Ok(account) => account.plan == "pro" || !account.grace_until.is_empty(),
                    Err(error) => {
                        crate::log(format!("features: account: {error:#}"));
                        previous.is_some_and(|k| k.pro)
                    }
                }
            } else {
                false
            };
            Known { live_pro_only: flags.live, pro, at: Instant::now() }
        }
        Err(error) => {
            crate::log(format!("features: {error:#}"));
            // Keep what was known; with nothing known, allow. Fresh either way,
            // so the next attempt does not wait on the network again.
            let k = previous.unwrap_or(Known { live_pro_only: false, pro: false, at: Instant::now() });
            Known { at: Instant::now(), ..k }
        }
    };
    *KNOWN.lock() = Some(known);
}

/// Fetched once at start, so the first use does not wait.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move { refresh(&app).await });
}

/// The account changed (signed in, out, or paid): ask again next time.
pub fn forget() {
    KNOWN.lock().take();
}

/// Whether live translation may start now. When the answer is not known
/// fresh, it is fetched and `then` runs on the main thread if it is allowed;
/// otherwise the user is told why.
pub fn live_allowed(app: &AppHandle, then: fn(&AppHandle)) -> bool {
    if let Some(known) = *KNOWN.lock() {
        if known.at.elapsed() < FRESH && allowed(&known) {
            return true;
        }
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        refresh(&app).await;
        let known = (*KNOWN.lock()).expect("set by refresh");
        if allowed(&known) {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || then(&handle));
        } else {
            let ui = app.state::<AppState>().settings.read().app_language.clone();
            let message = tr(
                &ui,
                "Dịch thời gian thực cần gói Swipelate Pro. Đăng nhập hoặc nâng cấp trong Cài đặt → Tài khoản.",
                "Live translation needs Swipelate Pro. Sign in or upgrade in Settings → Account.",
            );
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || popup::show_error(&handle, message, None));
        }
    });
    false
}
