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

fn is_fresh_allowed(known: Option<Known>, now: Instant) -> bool {
    known.is_some_and(|k| now.saturating_duration_since(k.at) < FRESH && allowed(&k))
}

fn resolve_known(
    previous: Option<Known>,
    flags: Result<pro::ProOnly, ()>,
    account_pro: Option<Result<bool, ()>>,
    now: Instant,
) -> Known {
    match flags {
        Ok(flags) => {
            let pro = if flags.live {
                match account_pro {
                    Some(Ok(is_pro)) => is_pro,
                    Some(Err(())) => previous.is_some_and(|k| k.pro),
                    None => false,
                }
            } else {
                false
            };
            Known { live_pro_only: flags.live, pro, at: now }
        }
        Err(()) => {
            let k = previous.unwrap_or(Known { live_pro_only: false, pro: false, at: now });
            Known { at: now, ..k }
        }
    }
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
            let account_pro = if flags.live && !token.is_empty() {
                Some(match pro::me(&token, &ui).await {
                    Ok(account) => Ok(account.plan == "pro" || !account.grace_until.is_empty()),
                    Err(error) => {
                        crate::log(format!("features: account: {error:#}"));
                        Err(())
                    }
                })
            } else {
                None
            };
            resolve_known(previous, Ok(flags), account_pro, Instant::now())
        }
        Err(error) => {
            crate::log(format!("features: {error:#}"));
            resolve_known(previous, Err(()), None, Instant::now())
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
    if is_fresh_allowed(*KNOWN.lock(), Instant::now()) {
        return true;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_live_access_for_free_pro_and_network_errors() {
        let now = Instant::now();
        let open = resolve_known(None, Ok(pro::ProOnly { polish: false, live: false }), None, now);
        assert!(allowed(&open));
        assert!(is_fresh_allowed(Some(open), now + Duration::from_secs(60)));
        assert!(!is_fresh_allowed(Some(open), now + FRESH));

        // Live gated: anonymous or free user is blocked; Pro/Grace user is allowed.
        let blocked = resolve_known(None, Ok(pro::ProOnly { polish: false, live: true }), None, now);
        assert!(!allowed(&blocked));
        let pro_user = resolve_known(None, Ok(pro::ProOnly { polish: false, live: true }), Some(Ok(true)), now);
        assert!(allowed(&pro_user));

        // Transient /me failure preserves earlier Pro knowledge.
        let kept_pro = resolve_known(Some(pro_user), Ok(pro::ProOnly { polish: false, live: true }), Some(Err(())), now);
        assert!(allowed(&kept_pro));

        // /features network failure falls back to open when unknown, or keeps prior state when known.
        let fallback_open = resolve_known(None, Err(()), None, now);
        assert!(allowed(&fallback_open));
        let kept_blocked = resolve_known(Some(blocked), Err(()), None, now);
        assert!(!allowed(&kept_blocked));
    }

    #[test]
    fn forget_clears_cached_feature_state() {
        *KNOWN.lock() = Some(Known { live_pro_only: false, pro: false, at: Instant::now() });
        forget();
        assert!(KNOWN.lock().is_none());
    }
}
