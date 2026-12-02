//! Anonymous usage ping: one request per day with a random install id, the version and the OS.
//! Off when the build has no `QT_STATS_URL` or the user turns off `usage_stats`.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::{settings, AppState};

const ENDPOINT: Option<&str> = option_env!("QT_STATS_URL");

/// A random id stored next to the settings; created on first use. A copy kept in the
/// registry on Windows survives an uninstall that deletes the app data, so a reinstall
/// keeps the id and counts as the same machine coming back.
fn install_id(app: &AppHandle) -> String {
    let path = settings::data_dir(app).join("install-id");
    let saved = std::fs::read_to_string(&path).ok().map(|id| id.trim().to_string()).filter(|id| valid_id(id));
    let backup = backup_id();
    let id = saved.clone().or_else(|| backup.clone()).unwrap_or_else(new_id);
    if saved.as_deref() != Some(id.as_str()) {
        let _ = std::fs::write(&path, &id);
    }
    if backup.as_deref() != Some(id.as_str()) {
        store_backup_id(&id);
    }
    id
}

#[cfg(windows)]
const BACKUP_KEY: &str = r"HKCU\Software\SwipelateStats";

#[cfg(windows)]
fn backup_id() -> Option<String> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("reg")
        .args(["query", BACKUP_KEY, "/v", "InstallId"])
        .creation_flags(0x0800_0000)
        .output()
        .ok()?;
    String::from_utf8_lossy(&out.stdout).split_whitespace().last().map(str::to_string).filter(|id| valid_id(id))
}

#[cfg(windows)]
fn store_backup_id(id: &str) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("reg")
        .args(["add", BACKUP_KEY, "/v", "InstallId", "/t", "REG_SZ", "/d", id, "/f"])
        .creation_flags(0x0800_0000)
        .status();
}

// On macOS the app is removed by dragging it to the Trash, which keeps the data folder.
#[cfg(not(windows))]
fn backup_id() -> Option<String> {
    None
}

#[cfg(not(windows))]
fn store_backup_id(_id: &str) {}

/// Channel endpoint plus an optional install ID; no identifier is created or sent
/// when usage statistics are disabled, while global stable rollout still works.
pub(crate) fn channel_request(app: &AppHandle) -> Option<(String, Option<String>)> {
    let endpoint = ENDPOINT.map(str::trim).filter(|s| !s.is_empty())?;
    let id = app.state::<AppState>().settings.read().usage_stats.then(|| install_id(app));
    Some((format!("{}/update/channel", endpoint.trim_end_matches('/')), id))
}

fn new_id() -> String {
    // RandomState is seeded from the OS; two hashers give 128 random bits.
    (0..2)
        .map(|_| {
            let mut hasher = RandomState::new().build_hasher();
            hasher.write_u128(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos(),
            );
            format!("{:016x}", hasher.finish())
        })
        .collect()
}

fn valid_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

#[tauri::command]
pub fn device_id(app: AppHandle, window: tauri::WebviewWindow) -> Result<String, String> {
    crate::require_window(&window, &["main"])?;
    Ok(install_id(&app))
}

fn body(id: &str, share_name: bool, name: impl FnOnce() -> String) -> serde_json::Value {
    let mut value = serde_json::json!({
        "kind": "app",
        "id": id,
        "version": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
    });
    if share_name {
        value["name"] = name().chars().filter(|c| !c.is_control()).take(64).collect::<String>().into();
    }
    value
}

/// Pings 10 minutes after start, so a first run can turn it off before anything is sent,
/// then every 24 hours; a failed ping is retried after an hour.
pub fn start(app: AppHandle) {
    let Some(endpoint) = ENDPOINT.map(str::trim).filter(|url| !url.is_empty()) else {
        return;
    };
    let url = format!("{}/ping", endpoint.trim_end_matches('/'));
    tauri::async_runtime::spawn(async move {
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
        {
            Ok(client) => client,
            Err(_) => return,
        };
        tokio::time::sleep(Duration::from_secs(600)).await;
        loop {
            let mut wait = 24 * 3600;
            let enabled = app.state::<AppState>().settings.read().usage_stats;
            if enabled {
                let id = install_id(&app);
                let share_name = app.state::<AppState>().settings.read().send_computer_name;
                let sent = client.post(&url).json(&body(&id, share_name, crate::platform::computer_name)).send().await;
                match sent.and_then(|response| response.error_for_status()) {
                    Ok(_) => {}
                    Err(error) => {
                        crate::log(format!("stats: {error}"));
                        wait = 3600;
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(wait)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computer_name_requires_opt_in() {
        let defaults: settings::Settings = serde_json::from_str("{}").unwrap();
        assert!(!defaults.send_computer_name);
        let value = body("abcdef0123456789", true, || "Owner PC".into());
        assert_eq!(value["name"], "Owner PC");
        assert_eq!(value.as_object().unwrap().len(), 5);
    }

    #[test]
    fn ids_are_random_and_valid() {
        let (a, b) = (new_id(), new_id());
        assert_ne!(a, b);
        assert!(valid_id(&a) && a.len() == 32);
    }

    #[test]
    fn body_has_only_the_expected_fields() {
        let value = body("abcdef0123456789", false, || panic!("must not read computer name when disabled"));
        let keys: Vec<_> = value.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["id", "kind", "os", "version"]);
        assert_eq!(value["kind"], "app");
    }
}
