//! New versions: the latest GitHub release is compared with this build; the
//! installer is downloaded, checked against SHA256SUMS.txt and started.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use crate::{log, AppState};

const LATEST: &str = "https://api.github.com/repos/thydynh03/swipelate/releases/latest";
/// The release page of the newest version; it redirects to `…/releases/tag/vX`.
const LATEST_PAGE: &str = "https://github.com/thydynh03/swipelate/releases/latest";
const CHECKSUMS: &str = "SHA256SUMS.txt";
// Public key only: 32 raw Ed25519 bytes encoded as base64, pinned at build time.
const SIGNING_KEY: Option<&str> = option_env!("SWIPELATE_UPDATER_PUBLIC_KEY");

static INSTALLING: AtomicBool = AtomicBool::new(false);
static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct InstallGuard;
impl Drop for InstallGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::Release);
    }
}

const ALLOWED_DOWNLOAD_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "github-releases.githubusercontent.com",
];

fn configured_key(key: Option<&str>) -> Option<&str> {
    key.map(str::trim).filter(|key| !key.is_empty())
}

fn require_signing_key() -> bool {
    !cfg!(debug_assertions) || option_env!("QT_STATS_URL").is_some_and(|s| !s.trim().is_empty())
}

pub fn validate_github_url(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() || parsed.port().is_some() {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    ALLOWED_DOWNLOAD_HOSTS.iter().any(|allowed| *allowed == host).then(|| parsed.into())
}

fn validate_release_page_url(url: &str) -> Option<String> {
    let valid = validate_github_url(url)?;
    let parsed = reqwest::Url::parse(&valid).ok()?;
    (parsed.host_str()?.eq_ignore_ascii_case("github.com")).then_some(valid)
}

fn verify_manifest_with_policy(
    key: Option<&str>,
    bytes: &[u8],
    signature: Option<&[u8]>,
    require_key: bool,
) -> anyhow::Result<()> {
    use base64::Engine;
    let Some(key) = configured_key(key) else {
        if require_key {
            anyhow::bail!("{}", crate::i18n::text("Bản dựng thiếu khóa công khai xác thực cập nhật", "This build is missing the updater signing public key"));
        }
        return Ok(());
    };
    let raw = base64::engine::general_purpose::STANDARD.decode(key.trim())?;
    let raw: [u8; 32] = raw.try_into().map_err(|_| anyhow::anyhow!("{}", crate::i18n::text("Khóa công khai cập nhật không hợp lệ", "Invalid updater public key")))?;
    let key = ed25519_dalek::VerifyingKey::from_bytes(&raw)?;
    let signature = ed25519_dalek::Signature::from_slice(signature.ok_or_else(|| anyhow::anyhow!("{}", crate::i18n::text("Thiếu chữ ký cập nhật", "Missing updater signature")))?)?;
    key.verify_strict(bytes, &signature).map_err(|_| anyhow::anyhow!("{}", crate::i18n::text("Chữ ký cập nhật không hợp lệ", "Invalid updater signature")))
}

fn verify_manifest(key: Option<&str>, bytes: &[u8], signature: Option<&[u8]>) -> anyhow::Result<()> {
    verify_manifest_with_policy(key, bytes, signature, !cfg!(debug_assertions))
}

#[cfg(windows)]
const ASSET: &str = "Swipelate-Setup-x64.exe";
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const ASSET: &str = "Swipelate-macOS-AppleSilicon.dmg";
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const ASSET: &str = "Swipelate-macOS-Intel.dmg";
#[cfg(not(any(windows, all(target_os = "macos", any(target_arch = "aarch64", target_arch = "x86_64")))))]
const ASSET: &str = "";

#[derive(Clone, Debug, Default, Serialize)]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    pub available: bool,
    pub assigned: bool,
    pub notes: String,
    pub published: String,
    pub page: String,
    /// Download of the installer for this system, when the release has one.
    #[serde(skip)]
    pub installer: Option<String>,
    #[serde(skip)]
    pub checksums: Option<String>,
    #[serde(skip)]
    pub signature: Option<String>,
}

/// The last check, for the tray and the settings window.
pub struct UpdateState(pub Mutex<Option<UpdateInfo>>);

fn parse_version(text: &str) -> Option<semver::Version> {
    let text = text.trim().trim_start_matches('v');
    // Preserve support for the old two-component version notation.
    let normalized = if text.split('.').count() == 2 && !text.contains('-') { format!("{text}.0") } else { text.to_string() };
    semver::Version::parse(&normalized).ok()
}

pub fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

fn valid_tag(tag: &str) -> bool {
    if tag.len() > 100 || !tag.starts_with('v') { return false; }
    let Ok(v) = semver::Version::parse(&tag[1..]) else { return false; };
    v.build.is_empty() && (v.pre.is_empty() || v.pre.as_str().strip_prefix("beta.")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit())))
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ChannelAssignment {
    tag: String,
    locked: bool,
}

/// Device overrides and global stable both arrive as a server-authorized tag.
fn channel_assignment(value: Option<&Value>) -> Option<ChannelAssignment> {
    let value = value?;
    let tag = value.get("tag")?.as_str().filter(|tag| valid_tag(tag))?.to_string();
    let locked = value.get("locked").and_then(Value::as_bool).unwrap_or(false);
    Some(ChannelAssignment { tag, locked })
}

#[cfg(test)]
fn channel_tag(value: Option<&Value>) -> Option<String> {
    channel_assignment(value).map(|assignment| assignment.tag)
}

fn assigned_info(release: &Value, current: &str, tag: &str) -> Option<UpdateInfo> {
    if !valid_tag(tag) || release.get("tag_name")?.as_str()? != tag || release["draft"] == true { return None; }
    let mut info = info_from_release(release, current);
    info.assigned = true;
    info.available = info.installer.is_some() && parse_version(&info.latest) != parse_version(current);
    Some(info)
}

/// Chooses between an assigned release and the latest stable release.
/// Locked rollbacks stay pinned; unlocked pins automatically upgrade when
/// a newer stable release becomes available.
fn select_update(
    current: &str,
    assigned: Option<(UpdateInfo, bool)>,
    latest_stable: Option<UpdateInfo>,
) -> Option<UpdateInfo> {
    let Some((assigned_info, locked)) = assigned else {
        return latest_stable;
    };
    if !locked {
        if let Some(stable) = latest_stable {
            if stable.available
                && is_newer(&stable.latest, current)
                && is_newer(&stable.latest, &assigned_info.latest)
            {
                return Some(stable);
            }
        }
    }
    Some(assigned_info)
}

async fn assigned_channel(app: &AppHandle) -> Option<ChannelAssignment> {
    let (url, id) = crate::telemetry::channel_request(app)?;
    request_channel_assignment(&url, id.as_deref()).await
}

async fn assigned_tag(app: &AppHandle) -> Option<String> {
    assigned_channel(app).await.map(|assignment| assignment.tag)
}

async fn request_channel_assignment(url: &str, id: Option<&str>) -> Option<ChannelAssignment> {
    let url = match id {
        Some(id) if !id.is_empty() => format!("{url}?id={}", urlencoding::encode(id)),
        _ => url.to_string(),
    };
    let response = client().ok()?.get(url)
        .timeout(Duration::from_secs(5)).send().await.ok()?.error_for_status().ok()?;
    let value: Value = response.json().await.ok()?;
    channel_assignment(Some(&value))
}

#[cfg(test)]
async fn request_channel(url: &str, id: &str) -> Option<String> {
    request_channel_assignment(url, Some(id)).await.map(|assignment| assignment.tag)
}

fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("Swipelate/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        // A stalled connection must end in an error, not a stuck button.
        .read_timeout(Duration::from_secs(60))
        .timeout(Duration::from_secs(30 * 60))
        .build()
}

fn download_client() -> reqwest::Result<reqwest::Client> {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 10 {
            attempt.error("Too many redirects")
        } else if validate_github_url(attempt.url().as_str()).is_some() {
            attempt.follow()
        } else {
            attempt.error("Untrusted update redirect host")
        }
    });
    reqwest::Client::builder()
        .user_agent(concat!("Swipelate/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .timeout(Duration::from_secs(30 * 60))
        .redirect(policy)
        .build()
}

fn asset_url(release: &Value, name: &str) -> Option<String> {
    release.get("assets")?.as_array()?.iter().find_map(|asset| {
        (asset.get("name")?.as_str()? == name)
            .then(|| asset.get("browser_download_url")?.as_str().and_then(validate_github_url))?
    })
}

pub fn info_from_release(release: &Value, current: &str) -> UpdateInfo {
    let field = |name: &str| release.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
    let latest = field("tag_name").trim_start_matches('v').to_string();
    let installer = if ASSET.is_empty() { None } else { asset_url(release, ASSET) };
    let page = validate_release_page_url(&field("html_url")).unwrap_or_default();
    UpdateInfo {
        current: current.to_string(),
        // Only offer what this system can install.
        available: !latest.is_empty() && is_newer(&latest, current) && installer.is_some(),
        latest,
        assigned: false,
        notes: field("body"),
        published: field("published_at"),
        page,
        installer,
        checksums: asset_url(release, CHECKSUMS),
        signature: asset_url(release, "SHA256SUMS.txt.sig"),
    }
}

/// What can be told from the address of the newest release alone
/// (`…/releases/tag/v0.1.16`): everything but the notes and the date.
pub fn info_from_page(page: &str, current: &str) -> Option<UpdateInfo> {
    let page = validate_release_page_url(page)?;
    let (base, tag) = page.split_once("/releases/tag/")?;
    let tag = tag.split(['?', '#', '/']).next().filter(|tag| !tag.is_empty())?;
    let latest = tag.trim_start_matches('v').to_string();
    let file = |name: &str| validate_github_url(&format!("{base}/releases/download/{tag}/{name}"));
    let installer = (!ASSET.is_empty()).then(|| file(ASSET)).flatten();
    let checksums = file(CHECKSUMS);
    let signature = file("SHA256SUMS.txt.sig");
    Some(UpdateInfo {
        current: current.to_string(),
        available: is_newer(&latest, current) && installer.is_some(),
        latest,
        page,
        installer,
        checksums,
        signature,
        ..Default::default()
    })
}

/// Same build-time Worker base as /update/channel, without a device ID or telemetry opt-in.
fn release_proxy_url(base: Option<&str>, tag: &str) -> Option<String> {
    let base = base.map(str::trim).filter(|base| !base.is_empty())?;
    Some(format!("{}/update/release?tag={}", base.trim_end_matches('/'), urlencoding::encode(tag)))
}

async fn fetch_release(client: &reqwest::Client, url: &str, tag: &str) -> anyhow::Result<Value> {
    let release: Value = client.get(url).header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(20)).send().await?.error_for_status()?.json().await?;
    let actual = release["tag_name"].as_str().unwrap_or_default();
    anyhow::ensure!(valid_tag(actual) && release["assets"].is_array() && release["draft"] != true &&
        (if tag == "latest" { release["prerelease"] != true } else { actual == tag }), "Invalid release metadata");
    Ok(release)
}

async fn request_release(client: &reqwest::Client, proxy: Option<&str>, github: &str, tag: &str) -> anyhow::Result<Value> {
    if let Some(url) = proxy {
        match fetch_release(client, url, tag).await {
            Ok(release) => return Ok(release),
            Err(_) => log("update: release proxy unavailable, asking GitHub API"),
        }
    }
    fetch_release(client, github, tag).await
}

/// Prefer the cached Worker; retain GitHub API and release-page fallbacks.
async fn latest(current: &str) -> anyhow::Result<UpdateInfo> {
    let client = client()?;
    let proxy = release_proxy_url(option_env!("QT_STATS_URL"), "latest");
    let refused = match request_release(&client, proxy.as_deref(), LATEST, "latest").await {
        Ok(release) => return Ok(info_from_release(&release, current)),
        Err(error) => error.to_string(),
    };
    log(format!("update: api refused ({refused}), asking the release page"));
    let response = client.get(LATEST_PAGE).send().await?;
    anyhow::ensure!(response.status().is_success(), "{}", crate::ui_format!("GitHub trả lỗi {}", "GitHub returned error {}", response.status()));
    info_from_page(response.url().as_str(), current).ok_or_else(|| anyhow::anyhow!("{refused}"))
}

pub async fn check(app: &AppHandle) -> anyhow::Result<UpdateInfo> {
    let current = app.package_info().version.to_string();
    let info = if let Some(assignment) = assigned_channel(app).await {
        let url = format!("https://api.github.com/repos/thydynh03/swipelate/releases/tags/{}", assignment.tag);
        let proxy = release_proxy_url(option_env!("QT_STATS_URL"), &assignment.tag);
        let release = request_release(&client()?, proxy.as_deref(), &url, &assignment.tag).await?;
        let assigned = assigned_info(&release, &current, &assignment.tag)
            .ok_or_else(|| anyhow::anyhow!("Assigned release tag mismatch"))?;
        let stable = if assignment.locked { None } else { latest(&current).await.ok() };
        select_update(&current, Some((assigned, assignment.locked)), stable)
            .ok_or_else(|| anyhow::anyhow!("Unable to resolve update"))?
    } else { latest(&current).await? };
    *app.state::<UpdateState>().0.lock() = Some(info.clone());
    if info.available {
        crate::show_update_in_tray(app, &info.latest);
        let _ = app.emit("update-available", &info);
    }
    Ok(info)
}

/// Label of the small window that offers a newer version when the app starts.
pub const PROMPT: &str = "update";

/// Whether the check made at start offers the new version in its own window.
/// Nothing is remembered: "Later" only closes it, so the next start asks again.
/// The Store build never asks, as the Store updates it, and a version reaches
/// the Store only after its review, later than GitHub.
pub fn offer_on_start(info: &UpdateInfo, packaged: bool) -> bool {
    info.available && !packaged
}

fn show_prompt(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(PROMPT) {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let built = tauri::WebviewWindowBuilder::new(app, PROMPT, tauri::WebviewUrl::App("index.html".into()))
        .title("Swipelate")
        .inner_size(440.0, 320.0)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .center()
        // At sign-in other apps open too; it must not end up behind them.
        .always_on_top(true)
        .focused(true)
        .build();
    if let Err(error) = built {
        log(format!("update: prompt window failed: {error}"));
    }
}

/// Checks shortly after start and then once a day, unless turned off. A newer
/// version found at start is offered in a small window, later ones only in the
/// tray and the settings window.
pub fn start(app: AppHandle) {
    // The Store keeps its own copy up to date.
    if crate::store::packaged() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(10)).await;
        // At sign-in the network may not be up yet: one more try for the offer.
        let mut tries_at_start = 2;
        loop {
            let mut retry = false;
            if app.state::<AppState>().settings.read().check_updates {
                match check(&app).await {
                    Ok(info) => {
                        log(format!("update: latest {} (current {})", info.latest, info.current));
                        if tries_at_start > 0 && offer_on_start(&info, crate::store::packaged()) {
                            show_prompt(&app);
                        }
                    }
                    Err(error) => {
                        log(format!("update: check failed: {error:#}"));
                        retry = tries_at_start > 1;
                    }
                }
            }
            tries_at_start = if retry { tries_at_start - 1 } else { 0 };
            let wait = if retry { 120 } else { 24 * 3600 };
            tokio::time::sleep(Duration::from_secs(wait)).await;
        }
    });
}

/// The last check, for the window that offers it.
#[tauri::command]
pub fn update_latest(window: tauri::WebviewWindow, state: tauri::State<UpdateState>) -> Result<Option<UpdateInfo>, String> {
    crate::require_window(&window, &["main", "update"])?;
    Ok(state.0.lock().clone())
}

/// The digest listed for `name` in a SHA256SUMS file ("<hex>  <name>" lines).
pub fn listed_digest(sums: &str, name: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let digest = parts.next()?;
        let file = parts.next()?.trim_start_matches('*');
        (file == name).then(|| digest.to_lowercase())
    })
}

fn unique_download_paths(dir: &Path, asset: &str) -> (PathBuf, PathBuf) {
    let pid = std::process::id();
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let prefix = format!("{pid}-{nanos:x}-{seq}");
    let part = dir.join(format!("{prefix}-{asset}.part"));
    let final_path = dir.join(format!("{prefix}-{asset}"));
    (part, final_path)
}

fn prune_stale_installers(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() {
            let _ = std::fs::remove_file(&p);
        }
    }
}

async fn download(app: &AppHandle, url: &str, path: &Path) -> anyhow::Result<String> {
    let url = validate_github_url(url)
        .ok_or_else(|| anyhow::anyhow!("{}", crate::i18n::text("Liên kết tải bộ cài không hợp lệ", "Untrusted installer download URL")))?;
    let response = download_client()?.get(&url).send().await?;
    anyhow::ensure!(response.status().is_success(), "{}", crate::ui_format!("Tải bộ cài lỗi {}", "Installer download failed: {}", response.status()));
    let total = response.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(path).await?;
    let mut hasher = Sha256::new();
    let mut done = 0u64;
    let mut shown = u64::MAX;
    let mut stream = response.bytes_stream();
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        hasher.update(&chunk);
        file.write_all(&chunk).await?;
        done += chunk.len() as u64;
        // One event per percent, not per chunk.
        let percent = if total > 0 { done * 100 / total } else { done >> 20 };
        if percent != shown {
            shown = percent;
            let _ = app.emit("update-progress", serde_json::json!({ "done": done, "total": total }));
        }
    }
    file.flush().await?;
    Ok(format!("{:x}", hasher.finalize()))
}

/// Downloads the installer, verifies it, starts it and quits so the files can be replaced.
pub async fn install(app: &AppHandle) -> anyhow::Result<&'static str> {
    if INSTALLING.swap(true, Ordering::AcqRel) {
        anyhow::bail!("{}", crate::i18n::text("Đang tải bản cập nhật…", "An update download is already in progress"));
    }
    let _guard = InstallGuard;
    let info = match app.state::<UpdateState>().0.lock().clone() {
        Some(info) if info.available => info,
        _ => anyhow::bail!("{}", crate::ui_format!("Chưa có bản mới để cài", "No new version is available to install")),
    };
    if info.assigned {
        let tag = format!("v{}", info.latest);
        anyhow::ensure!(assigned_tag(app).await.as_deref() == Some(tag.as_str()), "Release assignment is no longer active; check for updates again");
    }
    let url = info.installer.as_deref()
        .and_then(validate_github_url)
        .ok_or_else(|| anyhow::anyhow!("{}", crate::ui_format!("Bản phát hành không có bộ cài cho hệ điều hành này", "This release has no installer for this operating system")))?;
    let sums_url = info.checksums.as_deref()
        .and_then(validate_github_url)
        .ok_or_else(|| anyhow::anyhow!("{}", crate::ui_format!("Bản phát hành thiếu SHA256SUMS.txt", "This release is missing SHA256SUMS.txt")))?;
    let http = download_client()?;
    let response = http.get(&sums_url).send().await?;
    anyhow::ensure!(response.status().is_success(), "{}", crate::ui_format!("Tải SHA256SUMS.txt lỗi {}", "Downloading SHA256SUMS.txt failed: {}", response.status()));
    let sums = response.bytes().await?;
    let require_sig = require_signing_key();
    let signature = if require_sig || configured_key(SIGNING_KEY).is_some() {
        if configured_key(SIGNING_KEY).is_none() {
            anyhow::bail!("{}", crate::i18n::text("Bản dựng thiếu khóa công khai xác thực cập nhật", "This build is missing the updater signing public key"));
        }
        let sig_url = info.signature.as_deref()
            .and_then(validate_github_url)
            .ok_or_else(|| anyhow::anyhow!("{}", crate::i18n::text("Thiếu SHA256SUMS.txt.sig", "Missing SHA256SUMS.txt.sig")))?;
        Some(http.get(&sig_url).send().await?.error_for_status()?.bytes().await?)
    } else { None };
    verify_manifest_with_policy(SIGNING_KEY, &sums, signature.as_deref(), require_sig)?;
    let sums = std::str::from_utf8(&sums)?;
    let expected = listed_digest(&sums, ASSET).ok_or_else(|| anyhow::anyhow!("{}", crate::ui_format!("SHA256SUMS.txt không có {ASSET}", "SHA256SUMS.txt does not list {ASSET}")))?;

    let dir: PathBuf = std::env::temp_dir().join("swipelate-update");
    tokio::fs::create_dir_all(&dir).await?;
    prune_stale_installers(&dir);
    let (part_path, path) = unique_download_paths(&dir, ASSET);
    let actual = match download(app, &url, &part_path).await {
        Ok(digest) => digest,
        Err(err) => {
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(err);
        }
    };
    if actual != expected {
        let _ = tokio::fs::remove_file(&part_path).await;
        anyhow::bail!("{}", crate::ui_format!("Bộ cài tải về không khớp mã SHA-256, đã huỷ", "The downloaded installer does not match its SHA-256 checksum; cancelled"));
    }
    tokio::fs::rename(&part_path, &path).await?;
    log(format!("update: installing {} from {}", info.latest, path.display()));
    launch(app, &path)
}

#[cfg(windows)]
fn launch(app: &AppHandle, installer: &Path) -> anyhow::Result<&'static str> {
    // The installer's own switches: /P shows only a progress bar, /R starts
    // the new version when it is done. Going through `cmd` broke on quoting.
    std::process::Command::new(installer).args(["/P", "/R"]).spawn()?;
    app.exit(0);
    Ok("installing")
}

#[cfg(target_os = "macos")]
fn installed_app_bundle(exe: &Path) -> Option<PathBuf> {
    let macos_dir = exe.parent().filter(|p| p.file_name().is_some_and(|n| n == "MacOS"))?;
    let contents_dir = macos_dir.parent().filter(|p| p.file_name().is_some_and(|n| n == "Contents"))?;
    let bundle = contents_dir.parent().filter(|p| p.extension().is_some_and(|e| e == "app"))?;
    if bundle.starts_with("/Volumes")
        || bundle.components().any(|c| c.as_os_str() == "AppTranslocation")
    {
        return None;
    }
    Some(bundle.to_path_buf())
}

#[cfg(target_os = "macos")]
fn find_app_in_dir(dir: &Path) -> Option<PathBuf> {
    let mut fallback = None;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        if path.is_dir() && path.extension().is_some_and(|e| e == "app") {
            if path.file_name().is_some_and(|n| n == "Swipelate.app") {
                return Some(path);
            }
            if fallback.is_none() {
                fallback = Some(path);
            }
        }
    }
    fallback
}

#[cfg(target_os = "macos")]
fn open_dmg(installer: &Path) -> anyhow::Result<&'static str> {
    std::process::Command::new("open").arg(installer).spawn()?;
    Ok("opened_dmg")
}

#[cfg(target_os = "macos")]
fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".swipelate-update-probe-{}", std::process::id()));
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "macos")]
fn launch(app: &AppHandle, installer: &Path) -> anyhow::Result<&'static str> {
    let Some(target) = std::env::current_exe().ok().and_then(|exe| installed_app_bundle(&exe)) else {
        return open_dmg(installer);
    };
    if !target.parent().is_some_and(dir_writable) {
        return open_dmg(installer);
    }

    let mount = std::env::temp_dir().join(format!("swipelate-mount-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&mount);
    let mounted = std::process::Command::new("hdiutil")
        .arg("attach")
        .arg(installer)
        .args(["-nobrowse", "-readonly", "-mountpoint"])
        .arg(&mount)
        .status()
        .is_ok_and(|s| s.success());
    if !mounted {
        let _ = std::fs::remove_dir(&mount);
        return open_dmg(installer);
    }

    let Some(source_app) = find_app_in_dir(&mount) else {
        let _ = std::process::Command::new("hdiutil").arg("detach").arg(&mount).arg("-quiet").status();
        let _ = std::fs::remove_dir(&mount);
        return open_dmg(installer);
    };

    let log_file = std::env::temp_dir().join("swipelate.log");
    let script = r#"
pid="$1"; src="$2"; target="$3"; mount="$4"; dmg="$5"; logfile="$6"
waited=0
while kill -0 "$pid" 2>/dev/null; do
  sleep 0.1
  waited=$((waited + 1))
  if [ "$waited" -ge 150 ]; then
    echo "update: timed out waiting for old process $pid to exit" >> "$logfile"
    break
  fi
done
# Brief pause so single-instance lock file is fully released before relaunch.
sleep 0.3
backup="${target}.old"
rm -rf "$backup"
if mv "$target" "$backup"; then
  if ditto "$src" "$target"; then
    rm -rf "$backup"
  else
    echo "update: ditto failed copying $src to $target; restoring backup" >> "$logfile"
    rm -rf "$target"
    mv "$backup" "$target"
  fi
else
  echo "update: failed moving $target to $backup" >> "$logfile"
fi
hdiutil detach "$mount" -quiet 2>/dev/null || true
rmdir "$mount" 2>/dev/null || true
rm -f "$dmg" 2>/dev/null || true
open -n "$target"
"#;
    let spawned = std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg("swipelate-updater")
        .arg(std::process::id().to_string())
        .arg(&source_app)
        .arg(&target)
        .arg(&mount)
        .arg(installer)
        .arg(&log_file)
        .spawn();
    if spawned.is_err() {
        let _ = std::process::Command::new("hdiutil").arg("detach").arg(&mount).arg("-quiet").status();
        let _ = std::fs::remove_dir(&mount);
        return open_dmg(installer);
    }
    app.exit(0);
    Ok("installing")
}

#[cfg(not(any(windows, target_os = "macos")))]
fn launch(_app: &AppHandle, _installer: &Path) -> anyhow::Result<&'static str> {
    anyhow::bail!("{}", crate::ui_format!("Hệ điều hành này không hỗ trợ tự cập nhật", "This operating system does not support automatic updates"))
}

#[tauri::command]
pub async fn update_check(app: AppHandle, window: tauri::WebviewWindow) -> Result<UpdateInfo, String> {
    crate::require_window(&window, &["main"])?;
    if crate::store::packaged() {
        return Err(crate::i18n::text("Bản cài từ Microsoft Store được Store tự cập nhật.", "Microsoft Store installations are updated by the Store.").into());
    }
    check(&app).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_install(app: AppHandle, window: tauri::WebviewWindow) -> Result<String, String> {
    crate::require_window(&window, &["main", "update"])?;
    if crate::store::packaged() {
        return Err(crate::i18n::text("Bản cài từ Microsoft Store được Store tự cập nhật.", "Microsoft Store installations are updated by the Store.").into());
    }
    install(&app)
        .await
        .map(str::to_string)
        .map_err(|e| {
            log(format!("update: install failed: {e:#}"));
            e.to_string()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release_server(replies: Vec<(&'static str, &'static str, String)>) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for (path, status, body) in replies {
                let deadline = std::time::Instant::now() + Duration::from_secs(10);
                let mut socket = loop {
                    if let Ok((socket, _)) = listener.accept() { break socket; }
                    assert!(std::time::Instant::now() < deadline, "missing request: {path}");
                    std::thread::sleep(Duration::from_millis(5));
                };
                socket.set_nonblocking(false).unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut buffer = [0; 4096];
                let n = socket.read(&mut buffer).unwrap();
                assert!(String::from_utf8_lossy(&buffer[..n]).starts_with(&format!("GET {path} ")));
                write!(socket, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        (base, server)
    }

    #[test]
    fn release_proxy_precedes_github_for_latest_and_assigned_tags() {
        for tag in ["latest", "v0.1.44-beta.2"] {
            let actual = if tag == "latest" { "v0.1.43" } else { tag };
            let release = serde_json::json!({"tag_name":actual,"assets":[],"prerelease":tag != "latest"});
            let path = if tag == "latest" { "/update/release?tag=latest" } else { "/update/release?tag=v0.1.44-beta.2" };
            let (base, server) = release_server(vec![(path, "200 OK", release.to_string())]);
            let proxy = release_proxy_url(Some(&format!(" {base}/ ")), tag).unwrap();
            let result = tauri::async_runtime::block_on(request_release(&client().unwrap(), Some(&proxy), "http://127.0.0.1:1/must-not-call", tag)).unwrap();
            assert_eq!(result, release);
            server.join().unwrap();
        }
        assert!(release_proxy_url(None, "latest").is_none());
        assert!(release_proxy_url(Some("  "), "latest").is_none());
    }

    #[test]
    fn release_proxy_failures_fall_back_to_the_exact_github_endpoint() {
        let release = serde_json::json!({"tag_name":"v0.1.42","assets":[]});
        for tag in ["latest", "v0.1.42"] {
            for (status, body) in [
                ("403 Forbidden", "{}"), ("404 Not Found", "{}"), ("502 Bad Gateway", "{}"),
                ("200 OK", "not json"), ("200 OK", "{}"),
                ("200 OK", r#"{"tag_name":"v0.1.42","draft":true,"assets":[]}"#),
                ("200 OK", r#"{"tag_name":"v0.1.44-beta.2","prerelease":true,"assets":[]}"#),
            ] {
                let github_path = if tag == "latest" { "/releases/latest" } else { "/releases/tags/v0.1.42" };
                let (base, server) = release_server(vec![("/proxy", status, body.into()), (github_path, "200 OK", release.to_string())]);
                let result = tauri::async_runtime::block_on(request_release(&client().unwrap(), Some(&format!("{base}/proxy")), &format!("{base}{github_path}"), tag)).unwrap();
                assert_eq!(result, release);
                server.join().unwrap();
            }
        }
        // Builds without a Worker URL still use GitHub; errors remain errors.
        let (base, server) = release_server(vec![("/github", "403 Forbidden", "{}".into())]);
        assert!(tauri::async_runtime::block_on(request_release(&client().unwrap(), None, &format!("{base}/github"), "latest")).is_err());
        server.join().unwrap();
    }

    #[test]
    fn channel_http_failures_fall_back_to_stable() {
        use std::io::{Read, Write};
        for (status, body, expected) in [
            ("200 OK", r#"{"tag":"v0.1.43-beta.1"}"#, Some("v0.1.43-beta.1")),
            ("200 OK", "{}", None),
            ("200 OK", "invalid json", None),
            ("503 Unavailable", r#"{"tag":"v0.1.42"}"#, None),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/update/channel", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let mut buffer = [0; 4096];
                let n = socket.read(&mut buffer).unwrap();
                assert!(String::from_utf8_lossy(&buffer[..n]).starts_with("GET /update/channel?id=test-device-123 "));
                write!(socket, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            });
            let tag = tauri::async_runtime::block_on(request_channel(&url, "test-device-123"));
            assert_eq!(tag.as_deref(), expected);
            server.join().unwrap();
        }
    }

    #[test]
    fn channel_selection_and_rollback() {
        assert_eq!(channel_tag(None), None);
        for value in [serde_json::json!({}), serde_json::json!({"tag":"stable"}), serde_json::json!({"tag":"../bad"}), serde_json::json!({"tag":"v1.2.3-beta.01"})] {
            assert_eq!(channel_tag(Some(&value)), None);
        }
        assert_eq!(channel_tag(Some(&serde_json::json!({"tag":"v0.1.43-beta.1"}))).as_deref(), Some("v0.1.43-beta.1"));
        let r = serde_json::json!({"tag_name":"v0.1.42","assets":[{"name":ASSET,"browser_download_url":"https://github.com/thydynh03/swipelate/releases/download/v0.1.42/setup"}]});
        assert!(!info_from_release(&r, "0.1.43").available);
        assert!(assigned_info(&r, "0.1.43", "v0.1.41").is_none());
        let rollback = assigned_info(&r, "0.1.43", "v0.1.42").unwrap();
        assert!(rollback.assigned);
        assert_eq!(rollback.available, !ASSET.is_empty());
        assert!(!assigned_info(&r, "0.1.42", "v0.1.42").unwrap().available);
        assert!(is_newer("0.1.43", "0.1.43-beta.1"));
        assert!(is_newer("0.1.43-beta.10", "0.1.43-beta.2"));
        assert!(!is_newer("0.1.43-beta.1", "0.1.43"));
        assert!(!is_newer("invalid", "0.1.43"));
    }

    #[test]
    fn global_stable_uses_server_authorized_rollback() {
        let response = serde_json::json!({"tag":"v0.1.42"});
        let tag = channel_tag(Some(&response)).unwrap();
        let release = serde_json::json!({"tag_name":tag,"assets":[{"name":ASSET,"browser_download_url":"https://github.com/thydynh03/swipelate/releases/download/v0.1.42/setup"}]});
        assert!(!info_from_release(&release, "0.1.43").available);
        let selected = assigned_info(&release, "0.1.43", &tag).unwrap();
        assert!(selected.assigned);
        assert_eq!(selected.available, !ASSET.is_empty());
        assert!(!assigned_info(&release, "0.1.42", &tag).unwrap().available);
    }

    #[test]
    fn unlocked_pin_upgrades_to_newer_stable_while_locked_rollback_stays_pinned() {
        let make = |tag: &str| serde_json::json!({
            "tag_name": tag,
            "assets": [{ "name": ASSET, "browser_download_url": format!("https://github.com/thydynh03/swipelate/releases/download/{tag}/setup") }]
        });
        let unlocked = channel_assignment(Some(&serde_json::json!({"tag":"v0.1.41"}))).unwrap();
        assert!(!unlocked.locked);
        let locked = channel_assignment(Some(&serde_json::json!({"tag":"v0.1.41","locked":true}))).unwrap();
        assert!(locked.locked);

        let pin_41 = assigned_info(&make("v0.1.41"), "0.1.41", "v0.1.41").unwrap();
        let stable_44 = info_from_release(&make("v0.1.44"), "0.1.41");
        assert!(!pin_41.available);
        assert_eq!(stable_44.available, !ASSET.is_empty());

        // Unlocked pin on v0.1.41 upgrades to v0.1.44 stable.
        let chosen = select_update("0.1.41", Some((pin_41.clone(), false)), Some(stable_44.clone())).unwrap();
        if !ASSET.is_empty() {
            assert_eq!(chosen.latest, "0.1.44");
            assert!(chosen.available);
            assert!(!chosen.assigned);
        }

        // Explicitly locked rollback on v0.1.41 stays pinned despite v0.1.44 stable.
        let pinned_locked = select_update("0.1.41", Some((pin_41, true)), Some(stable_44.clone())).unwrap();
        assert_eq!(pinned_locked.latest, "0.1.41");
        assert!(!pinned_locked.available);
        assert!(pinned_locked.assigned);

        // Unlocked beta pin newer than stable stays on beta.
        let pin_beta = assigned_info(&make("v0.1.45-beta.1"), "0.1.41", "v0.1.45-beta.1").unwrap();
        let stayed_beta = select_update("0.1.41", Some((pin_beta, false)), Some(stable_44)).unwrap();
        assert_eq!(stayed_beta.latest, "0.1.45-beta.1");
        assert!(stayed_beta.assigned);
    }

    #[test]
    fn compares_versions_numerically() {
        assert!(is_newer("0.1.10", "0.1.9"));
        assert!(is_newer("v0.2.0", "0.1.99"));
        assert!(is_newer("1.0", "0.9.9"));
        assert!(!is_newer("0.1.10", "0.1.10"));
        assert!(!is_newer("0.1.9", "0.1.10"));
        assert!(!is_newer("0.1.10-beta", "0.1.10"));
    }

    #[test]
    fn reads_the_release() {
        let release = serde_json::json!({
            "tag_name": "v9.0.0",
            "body": "notes",
            "html_url": "https://github.com/thydynh03/swipelate/releases/tag/v9.0.0",
            "published_at": "2026-10-12T00:00:00Z",
            "assets": [
                { "name": "SHA256SUMS.txt", "browser_download_url": "https://objects.githubusercontent.com/sums" },
                { "name": ASSET, "browser_download_url": "https://github.com/thydynh03/swipelate/releases/download/v9.0.0/setup" }
            ]
        });
        let info = info_from_release(&release, "0.1.10");
        assert_eq!(info.available, !ASSET.is_empty());
        assert_eq!(info.latest, "9.0.0");
        assert_eq!(info.checksums.as_deref(), Some("https://objects.githubusercontent.com/sums"));
        if !ASSET.is_empty() {
            assert_eq!(info.installer.as_deref(), Some("https://github.com/thydynh03/swipelate/releases/download/v9.0.0/setup"));
        }
    }

    #[test]
    fn finds_the_digest_for_a_file() {
        let sums = "ABC123  Swipelate-Setup-x64.exe\ndef456 *Swipelate-macOS-AppleSilicon.dmg\n";
        assert_eq!(listed_digest(sums, "Swipelate-Setup-x64.exe").as_deref(), Some("abc123"));
        assert_eq!(listed_digest(sums, "Swipelate-macOS-AppleSilicon.dmg").as_deref(), Some("def456"));
        assert_eq!(listed_digest(sums, "other"), None);
    }

    #[test]
    fn reads_the_version_from_the_release_page() {
        let info = info_from_page("https://github.com/thydynh03/swipelate/releases/tag/v0.2.0", "0.1.16").unwrap();
        assert_eq!(info.latest, "0.2.0");
        assert_eq!(
            info.checksums.as_deref(),
            Some("https://github.com/thydynh03/swipelate/releases/download/v0.2.0/SHA256SUMS.txt")
        );
        #[cfg(windows)]
        assert!(info.available && info.installer.unwrap().ends_with("/v0.2.0/Swipelate-Setup-x64.exe"));
        assert!(!info_from_page("https://github.com/thydynh03/swipelate/releases/tag/v0.1.16", "0.1.16").unwrap().available);
        assert!(info_from_page("https://github.com/thydynh03/swipelate/releases", "0.1.16").is_none());
    }

    #[test]
    fn offers_a_newer_version_at_every_start() {
        let release = |tag: &str| {
            serde_json::json!({
                "tag_name": tag,
                "body": "notes",
                "assets": [{ "name": ASSET, "browser_download_url": "https://github.com/thydynh03/swipelate/releases/download/v0.1.33/setup" }]
            })
        };
        let newer = info_from_release(&release("v0.1.33"), "0.1.32");
        // Nothing is kept between starts, so the same answer comes every time.
        assert_eq!(offer_on_start(&newer, false), !ASSET.is_empty());
        assert_eq!(offer_on_start(&newer, false), !ASSET.is_empty());
        // The Store updates its own build.
        assert!(!offer_on_start(&newer, true));
        assert!(!offer_on_start(&info_from_release(&release("v0.1.32"), "0.1.32"), false));
        assert!(!offer_on_start(&info_from_release(&release("v0.1.31"), "0.1.32"), false));
        // A release without an installer for this system is not offered.
        let bare = serde_json::json!({ "tag_name": "v0.1.33", "assets": [] });
        assert!(!offer_on_start(&info_from_release(&bare, "0.1.32"), false));
        // Nor is anything after a failed or empty answer.
        assert!(!offer_on_start(&UpdateInfo::default(), false));
    }

    /// The release page answers without the API.
    #[test]
    #[ignore]
    fn release_page_answers() {
        let page = tauri::async_runtime::block_on(async { client().unwrap().get(LATEST_PAGE).send().await.unwrap().url().to_string() });
        println!("{page}");
        assert!(info_from_page(&page, "0.0.1").unwrap().available);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn resolves_installed_macos_app_bundle() {
        assert_eq!(
            installed_app_bundle(Path::new("/Applications/Swipelate.app/Contents/MacOS/swipelate")),
            Some(PathBuf::from("/Applications/Swipelate.app"))
        );
        assert_eq!(
            installed_app_bundle(Path::new("/Volumes/Swipelate/Swipelate.app/Contents/MacOS/swipelate")),
            None
        );
        assert_eq!(
            installed_app_bundle(Path::new("/private/var/folders/x/T/AppTranslocation/123/d/Swipelate.app/Contents/MacOS/swipelate")),
            None
        );
        assert_eq!(
            installed_app_bundle(Path::new("/Users/dev/swipelate-src/src-tauri/target/debug/swipelate")),
            None
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finds_app_bundle_in_mounted_dir() {
        let root = std::env::temp_dir().join(format!("swipelate-dmg-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Other.app")).unwrap();
        std::fs::create_dir_all(root.join("Swipelate.app")).unwrap();
        assert_eq!(find_app_in_dir(&root), Some(root.join("Swipelate.app")));
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod signature_tests {
    use super::*;
    #[test]
    fn verifies_rfc8032_vector_and_rejects_tampering() {
        use base64::Engine;
        fn hex(s: &str) -> Vec<u8> { (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i+2], 16).unwrap()).collect() }
        let public = hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
        let sig = hex("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
        let key = base64::engine::general_purpose::STANDARD.encode(public);
        assert!(verify_manifest(Some(&key), b"", Some(&sig)).is_ok());
        assert!(verify_manifest(Some(&key), b"tampered", Some(&sig)).is_err());
        assert!(verify_manifest(Some(&key), b"", None).is_err());
        assert!(verify_manifest(Some(""), b"legacy", None).is_ok());
        assert!(verify_manifest(Some("  "), b"legacy", None).is_ok());
        assert_eq!(configured_key(Some("")), None);
        assert!(verify_manifest(Some(&key), b"", Some(&sig[..63])).is_err());
        assert!(verify_manifest(None, b"legacy", None).is_ok());
        // Strict policy (used in release and proxy builds) refuses missing or blank public keys.
        assert!(verify_manifest_with_policy(None, b"manifest", None, true).is_err());
        assert!(verify_manifest_with_policy(Some(""), b"manifest", None, true).is_err());
        assert!(verify_manifest_with_policy(Some("   "), b"manifest", None, true).is_err());
        assert!(verify_manifest_with_policy(Some(&key), b"", Some(&sig), true).is_ok());
    }

    #[test]
    fn validates_github_urls_and_rejects_untrusted_hosts() {
        for ok in [
            "https://github.com/thydynh03/swipelate/releases/download/v0.1.44/Swipelate-Setup-x64.exe",
            "https://objects.githubusercontent.com/github-production-release-asset/123",
            "https://release-assets.githubusercontent.com/github-production-release-asset/123",
            "https://github-releases.githubusercontent.com/123",
        ] {
            assert!(validate_github_url(ok).is_some(), "expected valid: {ok}");
        }
        for bad in [
            "http://github.com/thydynh03/swipelate/releases/download/v0.1.44/setup.exe",
            "https://evil.example/setup.exe",
            "https://github.com.evil.example/setup.exe",
            "https://user:pass@github.com/thydynh03/swipelate/releases/tag/v0.1.44",
            "https://github.com:8443/thydynh03/swipelate/releases/tag/v0.1.44",
            "javascript:alert(1)",
            "file:///C:/Windows/calc.exe",
        ] {
            assert!(validate_github_url(bad).is_none(), "expected rejected: {bad}");
        }
        let untrusted = serde_json::json!({
            "tag_name": "v9.9.9",
            "html_url": "https://evil.example/releases/tag/v9.9.9",
            "assets": [
                { "name": ASSET, "browser_download_url": "https://evil.example/setup.exe" },
                { "name": "SHA256SUMS.txt", "browser_download_url": "http://github.com/sums" },
                { "name": "SHA256SUMS.txt.sig", "browser_download_url": "https://evil.example/sig" }
            ]
        });
        let info = info_from_release(&untrusted, "0.1.44");
        assert!(!info.available);
        assert_eq!(info.installer, None);
        assert_eq!(info.checksums, None);
        assert_eq!(info.signature, None);
        assert_eq!(info.page, "");
        assert!(info_from_page("http://github.com/thydynh03/swipelate/releases/tag/v9.9.9", "0.1.44").is_none());
        assert!(info_from_page("https://evil.example/thydynh03/swipelate/releases/tag/v9.9.9", "0.1.44").is_none());

        let (p1, f1) = unique_download_paths(Path::new("tmp"), "Swipelate-Setup-x64.exe");
        let (p2, f2) = unique_download_paths(Path::new("tmp"), "Swipelate-Setup-x64.exe");
        assert_ne!(p1, p2);
        assert_ne!(f1, f2);
        assert!(p1.to_string_lossy().ends_with(".part"));
        assert!(f1.to_string_lossy().ends_with("Swipelate-Setup-x64.exe"));
    }
}
