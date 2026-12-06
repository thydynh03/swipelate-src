//! Local loopback HTTP bridge for the Swipelate browser extension.
//!
//! Runs strictly on `127.0.0.1:43123` on Windows only (macOS returns
//! `supported: false` and never binds a listening socket). Protected by:
//! - strict `Host` header verification (`127.0.0.1:<port>` or `localhost:<port>`)
//! - strict browser-extension `Origin` verification (`chrome-extension://`, `extension://`, `moz-extension://`)
//! - one-time 6-digit pairing code (5 min TTL, constant-time validation, single use)
//! - 256-bit bearer token bound to the paired extension origin (stored hashed in `extension-bridge.json`)
//! - 32 KB body limit, 20-item / 5,000-char translation batch limit, and per-minute rate limiting.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub const BRIDGE_PORT: u16 = 43123;
pub const MAX_BODY_BYTES: usize = 32 * 1024;
pub const MAX_BATCH_ITEMS: usize = 20;
pub const MAX_BATCH_CHARS: usize = 5_000;

const PAIRING_CODE_TTL_SECS: u64 = 300;
const MAX_PAIR_ATTEMPTS: u8 = 5;
const RATE_LIMIT_WINDOW_SECS: u64 = 60;
const RATE_LIMIT_MAX_REQUESTS: usize = 60;
const MAX_HEADER_BYTES: usize = 8 * 1024;
const REQUEST_READ_TIMEOUT_SECS: u64 = 5;
#[cfg(target_os = "windows")]
const MAX_CONCURRENT_CONNECTIONS: usize = 16;
const BRIDGE_STATE_FILE: &str = "extension-bridge.json";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct BridgeStatus {
    pub supported: bool,
    pub running: bool,
    pub paired: bool,
    pub port: u16,
    pub pairing_code: Option<String>,
    pub expires_in_secs: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PairingCodeInfo {
    pub code: String,
    pub expires_in_secs: u64,
    pub port: u16,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct PersistedPairing {
    token_hash: String,
    origin: String,
    paired_at: u64,
}

#[derive(Clone, Debug)]
struct ActivePairingCode {
    code: String,
    expires_at: Instant,
    failed_attempts: u8,
}

#[derive(Clone, Debug)]
struct PairedClient {
    token_hash: [u8; 32],
    origin: String,
}

#[derive(Debug)]
struct RateLimiter {
    max_requests: usize,
    window: Duration,
    window_start: Instant,
    count: usize,
}

impl RateLimiter {
    fn new(max_requests: usize, window: Duration) -> Self {
        Self {
            max_requests: max_requests.max(1),
            window,
            window_start: Instant::now(),
            count: 0,
        }
    }

    fn check_and_record(&mut self, now: Instant) -> bool {
        if now.duration_since(self.window_start) >= self.window {
            self.window_start = now;
            self.count = 0;
        }
        if self.count >= self.max_requests {
            return false;
        }
        self.count += 1;
        true
    }
}

#[derive(Debug)]
struct BridgeData {
    active_code: Option<ActivePairingCode>,
    paired: Option<PairedClient>,
    rate_limiter: RateLimiter,
}

#[derive(Debug)]
struct BridgeInner {
    supported: bool,
    running: AtomicBool,
    storage_path: Option<PathBuf>,
    data: Mutex<BridgeData>,
}

#[derive(Clone, Debug)]
pub struct BridgeState {
    inner: Arc<BridgeInner>,
}

impl BridgeState {
    /// Loads persisted pairing metadata from the app data directory.
    /// On non-Windows targets, `supported` is always `false` and persisted
    /// state is left inactive.
    pub fn load(app: &AppHandle) -> Self {
        let supported = cfg!(target_os = "windows");
        let path = crate::settings::data_dir(app).join(BRIDGE_STATE_FILE);
        let paired = if supported { load_persisted_pairing(&path) } else { None };
        Self {
            inner: Arc::new(BridgeInner {
                supported,
                running: AtomicBool::new(false),
                storage_path: Some(path),
                data: Mutex::new(BridgeData {
                    active_code: None,
                    paired,
                    rate_limiter: RateLimiter::new(
                        RATE_LIMIT_MAX_REQUESTS,
                        Duration::from_secs(RATE_LIMIT_WINDOW_SECS),
                    ),
                }),
            }),
        }
    }

    /// Creates an isolated in-memory or temp-backed bridge state for unit tests.
    pub fn with_options(
        supported: bool,
        storage_path: Option<PathBuf>,
        rate_limit_max_requests: usize,
    ) -> Self {
        let paired = if supported {
            storage_path.as_deref().and_then(load_persisted_pairing)
        } else {
            None
        };
        Self {
            inner: Arc::new(BridgeInner {
                supported,
                running: AtomicBool::new(false),
                storage_path,
                data: Mutex::new(BridgeData {
                    active_code: None,
                    paired,
                    rate_limiter: RateLimiter::new(
                        rate_limit_max_requests,
                        Duration::from_secs(RATE_LIMIT_WINDOW_SECS),
                    ),
                }),
            }),
        }
    }

    pub fn is_supported(&self) -> bool {
        self.inner.supported
    }

    pub fn is_running(&self) -> bool {
        self.inner.running.load(Ordering::Acquire)
    }

    pub fn set_running(&self, running: bool) {
        self.inner.running.store(running, Ordering::Release);
    }

    pub fn status(&self) -> BridgeStatus {
        if !self.inner.supported {
            return BridgeStatus {
                supported: false,
                running: false,
                paired: false,
                port: BRIDGE_PORT,
                pairing_code: None,
                expires_in_secs: None,
            };
        }
        let now = Instant::now();
        let mut data = self.inner.data.lock();
        prune_expired_code(&mut data, now);
        let (pairing_code, expires_in_secs) = match &data.active_code {
            Some(active) => {
                let remaining = active.expires_at.saturating_duration_since(now).as_secs().max(1);
                (Some(active.code.clone()), Some(remaining))
            }
            None => (None, None),
        };
        BridgeStatus {
            supported: true,
            running: self.is_running(),
            paired: data.paired.is_some(),
            port: BRIDGE_PORT,
            pairing_code,
            expires_in_secs,
        }
    }

    pub fn generate_code(&self) -> Result<PairingCodeInfo, String> {
        self.generate_code_with_ttl(Duration::from_secs(PAIRING_CODE_TTL_SECS))
    }

    fn generate_code_with_ttl(&self, ttl: Duration) -> Result<PairingCodeInfo, String> {
        if !self.inner.supported {
            return Err(crate::i18n::text(
                "Kết nối trực tiếp với tiện ích mở rộng chỉ hỗ trợ trên Windows.",
                "Direct extension connection is only supported on Windows.",
            )
            .to_string());
        }
        let code = generate_six_digit_code();
        let now = Instant::now();
        let ttl_secs = ttl.as_secs().max(1);
        let mut data = self.inner.data.lock();
        data.active_code = Some(ActivePairingCode {
            code: code.clone(),
            expires_at: now + ttl,
            failed_attempts: 0,
        });
        Ok(PairingCodeInfo {
            code,
            expires_in_secs: ttl_secs,
            port: BRIDGE_PORT,
        })
    }

    pub fn revoke(&self) -> BridgeStatus {
        {
            let mut data = self.inner.data.lock();
            data.paired = None;
            data.active_code = None;
        }
        if let Some(path) = &self.inner.storage_path {
            clear_persisted_pairing(path);
        }
        self.status()
    }

    fn check_rate_limit(&self) -> bool {
        let mut data = self.inner.data.lock();
        data.rate_limiter.check_and_record(Instant::now())
    }

    fn try_pair(&self, code: &str, origin: &str) -> Result<String, PairFailure> {
        if !self.inner.supported {
            return Err(PairFailure::Unsupported);
        }
        let now = Instant::now();
        let token = {
            let mut data = self.inner.data.lock();
            prune_expired_code(&mut data, now);
            let Some(active) = data.active_code.as_mut() else {
                return Err(PairFailure::InvalidOrExpired);
            };
            let provided_digest = sha256_bytes(code.trim().as_bytes());
            let expected_digest = sha256_bytes(active.code.as_bytes());
            if !constant_time_eq(&provided_digest, &expected_digest) {
                active.failed_attempts = active.failed_attempts.saturating_add(1);
                if active.failed_attempts >= MAX_PAIR_ATTEMPTS {
                    data.active_code = None;
                }
                return Err(PairFailure::InvalidOrExpired);
            }
            // One-time use: consume immediately.
            data.active_code = None;
            generate_bearer_token()
        };

        let token_hash = sha256_bytes(token.as_bytes());
        let paired_at = unix_secs();
        let persisted = PersistedPairing {
            token_hash: hex_encode(&token_hash),
            origin: origin.to_string(),
            paired_at,
        };
        if let Some(path) = &self.inner.storage_path {
            let Ok(bytes) = serde_json::to_vec_pretty(&persisted) else {
                return Err(PairFailure::PersistFailed);
            };
            if crate::settings::write_private_file(path, &bytes).is_err() {
                return Err(PairFailure::PersistFailed);
            }
        }
        let mut data = self.inner.data.lock();
        data.paired = Some(PairedClient {
            token_hash,
            origin: origin.to_string(),
        });
        Ok(token)
    }

    fn verify_bearer(&self, auth_header: Option<&str>, origin: &str) -> bool {
        if !self.inner.supported {
            return false;
        }
        let Some(token) = parse_bearer_token(auth_header) else {
            return false;
        };
        let candidate_hash = sha256_bytes(token.as_bytes());
        let data = self.inner.data.lock();
        let Some(paired) = &data.paired else {
            return false;
        };
        paired.origin == origin && constant_time_eq(&candidate_hash, &paired.token_hash)
    }
}

enum PairFailure {
    Unsupported,
    InvalidOrExpired,
    PersistFailed,
}

fn prune_expired_code(data: &mut BridgeData, now: Instant) {
    if let Some(active) = &data.active_code {
        if now >= active.expires_at {
            data.active_code = None;
        }
    }
}

fn load_persisted_pairing(path: &Path) -> Option<PairedClient> {
    let raw = std::fs::read_to_string(path).ok()?;
    let persisted: PersistedPairing = serde_json::from_str(&raw).ok()?;
    let origin = validate_extension_origin(&persisted.origin)?;
    let token_hash = hex_decode_32(&persisted.token_hash)?;
    Some(PairedClient {
        token_hash,
        origin,
    })
}

fn clear_persisted_pairing(path: &Path) {
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => {
            let _ = crate::settings::write_private_file(path, b"{}");
        }
    }
}

// ---------------------------------------------------------------- Tauri IPC

#[tauri::command]
pub fn extension_bridge_status(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, BridgeState>,
) -> Result<BridgeStatus, String> {
    crate::require_window(&window, &["main"])?;
    Ok(state.status())
}

#[tauri::command]
pub fn extension_bridge_generate_code(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, BridgeState>,
) -> Result<PairingCodeInfo, String> {
    crate::require_window(&window, &["main"])?;
    state.generate_code()
}

#[tauri::command]
pub fn extension_bridge_revoke(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, BridgeState>,
) -> Result<BridgeStatus, String> {
    crate::require_window(&window, &["main"])?;
    Ok(state.revoke())
}

// ---------------------------------------------------------------- Loopback server

pub async fn bind_loopback(port: u16) -> std::io::Result<TcpListener> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    TcpListener::bind(addr).await
}

#[cfg(target_os = "windows")]
struct ConnGuard(Arc<AtomicUsize>);

#[cfg(target_os = "windows")]
impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

#[cfg(target_os = "windows")]
pub fn start_server(app: AppHandle, state: BridgeState) {
    tauri::async_runtime::spawn(async move {
        let listener = match bind_loopback(BRIDGE_PORT).await {
            Ok(listener) => listener,
            Err(err) => {
                crate::log(format!(
                    "extension_bridge: bind 127.0.0.1:{BRIDGE_PORT} failed: {}",
                    crate::safe_error(&err)
                ));
                return;
            }
        };
        state.set_running(true);
        crate::log(format!("extension_bridge: listening on 127.0.0.1:{BRIDGE_PORT}"));
        let active_conns = Arc::new(AtomicUsize::new(0));
        loop {
            let (stream, _peer) = match listener.accept().await {
                Ok(conn) => conn,
                Err(err) => {
                    crate::log(format!(
                        "extension_bridge: accept error: {}",
                        crate::safe_error(&err)
                    ));
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                }
            };
            if active_conns
                .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                    (n < MAX_CONCURRENT_CONNECTIONS).then_some(n + 1)
                })
                .is_err()
            {
                drop(stream);
                continue;
            }
            let guard = ConnGuard(active_conns.clone());
            let app = app.clone();
            let state = state.clone();
            tauri::async_runtime::spawn(async move {
                let _guard = guard;
                serve_stream(stream, &state, BRIDGE_PORT, |job| {
                    let app = app.clone();
                    async move { translate_with_desktop_engine(&app, job).await }
                })
                .await;
            });
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn start_server(_app: AppHandle, _state: BridgeState) {
    // Direct loopback bridge is supported only on Windows.
}

#[cfg(target_os = "windows")]
async fn translate_with_desktop_engine(
    app: &AppHandle,
    job: TranslateJob,
) -> Result<TranslatedItem, TranslateError> {
    let base_settings = app.state::<crate::AppState>().settings.read().clone();
    if job.text.trim().is_empty() {
        return Ok(TranslatedItem {
            id: job.id,
            translated: String::new(),
            engine: base_settings.engine,
        });
    }
    if crate::engine::lang::guess(&job.text).as_deref() == Some(job.target.as_str()) {
        return Ok(TranslatedItem {
            id: job.id,
            translated: job.text,
            engine: base_settings.engine,
        });
    }

    let models_dir = crate::engine::offline::models_dir(app);
    let mut req_settings = base_settings;
    // Keep the user's configured engine order (default Google -> offline -> Claude/DeepL)
    // while routing translation into the requested target language.
    req_settings.primary_lang = job.target.clone();
    req_settings.secondary_lang = job.target;

    match crate::engine::translate_text(&req_settings, &models_dir, &job.text).await {
        Ok(translation) => Ok(TranslatedItem {
            id: job.id,
            translated: translation.text,
            engine: translation.engine,
        }),
        Err(err) => {
            crate::log(format!(
                "extension_bridge: translate failed: {}",
                crate::safe_error(err.as_ref())
            ));
            Err(TranslateError {
                code: "translation_failed".to_string(),
            })
        }
    }
}

// ---------------------------------------------------------------- HTTP/1.1 handling

#[derive(Clone, Debug)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct HttpResponse {
    pub status: u16,
    pub reason: &'static str,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct TranslateJob {
    pub id: serde_json::Value,
    pub text: String,
    pub source: Option<String>,
    pub target: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct TranslatedItem {
    pub id: serde_json::Value,
    pub translated: String,
    pub engine: String,
}

#[derive(Clone, Debug)]
pub struct TranslateError {
    pub code: String,
}

#[derive(Debug, Deserialize)]
struct PairRequest {
    code: String,
}

#[derive(Debug, Deserialize)]
struct TranslateRequest {
    target: String,
    #[serde(default)]
    source: Option<String>,
    items: Vec<TranslateRequestItem>,
}

#[derive(Debug, Deserialize)]
struct TranslateRequestItem {
    id: serde_json::Value,
    text: String,
}

pub async fn serve_stream<F, Fut>(
    mut stream: TcpStream,
    state: &BridgeState,
    expected_port: u16,
    translate_fn: F,
) where
    F: FnMut(TranslateJob) -> Fut,
    Fut: std::future::Future<Output = Result<TranslatedItem, TranslateError>>,
{
    let response = match read_http_request(&mut stream, expected_port).await {
        Ok(req) => handle_http_request(state, expected_port, req, translate_fn).await,
        Err(resp) => resp,
    };
    let wire = encode_http_response(&response);
    let _ = tokio::time::timeout(
        Duration::from_secs(REQUEST_READ_TIMEOUT_SECS),
        stream.write_all(&wire),
    )
    .await;
    let _ = stream.shutdown().await;
}

async fn read_http_request(
    stream: &mut TcpStream,
    expected_port: u16,
) -> Result<HttpRequest, HttpResponse> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(REQUEST_READ_TIMEOUT_SECS);
    let mut buf = Vec::with_capacity(1024);
    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Err(json_response(
                431,
                "Request Header Fields Too Large",
                serde_json::json!({ "ok": false, "error": "headers_too_large" }),
                None,
                None,
            ));
        }
        let mut chunk = [0u8; 2048];
        let read_res = tokio::time::timeout_at(deadline, stream.read(&mut chunk)).await;
        match read_res {
            Ok(Ok(0)) => {
                return Err(json_response(
                    400,
                    "Bad Request",
                    serde_json::json!({ "ok": false, "error": "incomplete_request" }),
                    None,
                    None,
                ));
            }
            Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
            Ok(Err(_)) | Err(_) => {
                return Err(json_response(
                    408,
                    "Request Timeout",
                    serde_json::json!({ "ok": false, "error": "request_timeout" }),
                    None,
                    None,
                ));
            }
        }
    };

    let head_str = std::str::from_utf8(&buf[..header_end]).map_err(|_| {
        json_response(
            400,
            "Bad Request",
            serde_json::json!({ "ok": false, "error": "invalid_utf8_headers" }),
            None,
            None,
        )
    })?;

    let mut lines = head_str.split("\r\n");
    let request_line = lines.next().ok_or_else(|| {
        json_response(
            400,
            "Bad Request",
            serde_json::json!({ "ok": false, "error": "missing_request_line" }),
            None,
            None,
        )
    })?;
    let mut parts = request_line.split(' ');
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("");
    let version = parts.next().unwrap_or("");
    if method.is_empty()
        || raw_target.is_empty()
        || parts.next().is_some()
        || !matches!(version, "HTTP/1.1" | "HTTP/1.0")
        || !raw_target.starts_with('/')
    {
        return Err(json_response(
            400,
            "Bad Request",
            serde_json::json!({ "ok": false, "error": "invalid_request_line" }),
            None,
            None,
        ));
    }

    let path = raw_target.split('?').next().unwrap_or(raw_target).to_string();
    let mut headers = Vec::new();
    let mut host_count = 0usize;
    let mut origin_count = 0usize;
    let mut content_length_count = 0usize;
    let mut auth_count = 0usize;
    let mut has_transfer_encoding = false;
    let mut content_length: Option<usize> = None;

    for line in lines {
        if line.is_empty() {
            continue;
        }
        if line.starts_with(' ') || line.starts_with('\t') {
            return Err(json_response(
                400,
                "Bad Request",
                serde_json::json!({ "ok": false, "error": "invalid_header_fold" }),
                None,
                None,
            ));
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(json_response(
                400,
                "Bad Request",
                serde_json::json!({ "ok": false, "error": "malformed_header" }),
                None,
                None,
            ));
        };
        let name = name.trim();
        let value = value.trim();
        if name.is_empty()
            || name.bytes().any(|b| b <= 0x20 || b >= 0x7f)
            || value.bytes().any(|b| b < 0x20 && b != b'\t' || b == 0x7f)
        {
            return Err(json_response(
                400,
                "Bad Request",
                serde_json::json!({ "ok": false, "error": "invalid_header_chars" }),
                None,
                None,
            ));
        }

        if name.eq_ignore_ascii_case("host") {
            host_count += 1;
        } else if name.eq_ignore_ascii_case("origin") {
            origin_count += 1;
        } else if name.eq_ignore_ascii_case("content-length") {
            content_length_count += 1;
            let parsed = value.parse::<usize>().map_err(|_| {
                json_response(
                    400,
                    "Bad Request",
                    serde_json::json!({ "ok": false, "error": "invalid_content_length" }),
                    None,
                    None,
                )
            })?;
            content_length = Some(parsed);
        } else if name.eq_ignore_ascii_case("authorization") {
            auth_count += 1;
        } else if name.eq_ignore_ascii_case("transfer-encoding") {
            has_transfer_encoding = true;
        }
        headers.push((name.to_string(), value.to_string()));
    }

    if host_count > 1 || origin_count > 1 || content_length_count > 1 || auth_count > 1 || has_transfer_encoding {
        return Err(json_response(
            400,
            "Bad Request",
            serde_json::json!({ "ok": false, "error": "invalid_header_set" }),
            None,
            None,
        ));
    }

    // Reject foreign/missing Host and Origin BEFORE reading any large body.
    let valid_origin = check_host_and_origin(&headers, expected_port)?;

    let body_start = header_end + 4;
    let mut body = buf[body_start..].to_vec();
    if let Some(len) = content_length {
        if len > MAX_BODY_BYTES || body.len() > MAX_BODY_BYTES {
            return Err(json_response(
                413,
                "Payload Too Large",
                serde_json::json!({ "ok": false, "error": "payload_too_large" }),
                Some(&valid_origin),
                None,
            ));
        }
        if body.len() > len {
            body.truncate(len);
        }
        while body.len() < len {
            let mut chunk = vec![0u8; (len - body.len()).min(8192)];
            match tokio::time::timeout_at(deadline, stream.read(&mut chunk)).await {
                Ok(Ok(0)) => {
                    return Err(json_response(
                        400,
                        "Bad Request",
                        serde_json::json!({ "ok": false, "error": "truncated_body" }),
                        Some(&valid_origin),
                        None,
                    ));
                }
                Ok(Ok(n)) => body.extend_from_slice(&chunk[..n]),
                Ok(Err(_)) | Err(_) => {
                    return Err(json_response(
                        408,
                        "Request Timeout",
                        serde_json::json!({ "ok": false, "error": "body_timeout" }),
                        Some(&valid_origin),
                        None,
                    ));
                }
            }
        }
    } else if body.len() > MAX_BODY_BYTES {
        return Err(json_response(
            413,
            "Payload Too Large",
            serde_json::json!({ "ok": false, "error": "payload_too_large" }),
            Some(&valid_origin),
            None,
        ));
    }

    Ok(HttpRequest {
        method: method.to_ascii_uppercase(),
        path,
        headers,
        body,
    })
}

pub async fn handle_http_request<F, Fut>(
    state: &BridgeState,
    expected_port: u16,
    req: HttpRequest,
    mut translate_fn: F,
) -> HttpResponse
where
    F: FnMut(TranslateJob) -> Fut,
    Fut: std::future::Future<Output = Result<TranslatedItem, TranslateError>>,
{
    let origin = match check_host_and_origin(&req.headers, expected_port) {
        Ok(origin) => origin,
        Err(resp) => return resp,
    };

    if req.body.len() > MAX_BODY_BYTES {
        return json_response(
            413,
            "Payload Too Large",
            serde_json::json!({ "ok": false, "error": "payload_too_large" }),
            Some(&origin),
            None,
        );
    }

    let method = req.method.to_ascii_uppercase();
    if method == "OPTIONS" {
        return HttpResponse {
            status: 204,
            reason: "No Content",
            headers: preflight_headers(&origin),
            body: Vec::new(),
        };
    }

    if !state.check_rate_limit() {
        return json_response(
            429,
            "Too Many Requests",
            serde_json::json!({ "ok": false, "error": "rate_limited" }),
            Some(&origin),
            Some(&[("Retry-After", "60")]),
        );
    }

    match (method.as_str(), req.path.as_str()) {
        ("GET", "/health") => {
            let status = state.status();
            json_response(
                200,
                "OK",
                serde_json::json!({
                    "ok": true,
                    "version": env!("CARGO_PKG_VERSION"),
                    "platform": std::env::consts::OS,
                    "supported": status.supported,
                    "paired": status.paired,
                }),
                Some(&origin),
                None,
            )
        }
        ("POST", "/pair") => {
            let parsed: PairRequest = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(_) => {
                    return json_response(
                        400,
                        "Bad Request",
                        serde_json::json!({ "ok": false, "error": "invalid_json" }),
                        Some(&origin),
                        None,
                    );
                }
            };
            match state.try_pair(&parsed.code, &origin) {
                Ok(token) => json_response(
                    200,
                    "OK",
                    serde_json::json!({
                        "ok": true,
                        "token": token,
                        "version": env!("CARGO_PKG_VERSION"),
                        "platform": std::env::consts::OS,
                    }),
                    Some(&origin),
                    None,
                ),
                Err(PairFailure::Unsupported) => json_response(
                    403,
                    "Forbidden",
                    serde_json::json!({ "ok": false, "error": "unsupported_platform" }),
                    Some(&origin),
                    None,
                ),
                Err(PairFailure::InvalidOrExpired) => json_response(
                    401,
                    "Unauthorized",
                    serde_json::json!({ "ok": false, "error": "invalid_or_expired_code" }),
                    Some(&origin),
                    None,
                ),
                Err(PairFailure::PersistFailed) => json_response(
                    500,
                    "Internal Server Error",
                    serde_json::json!({ "ok": false, "error": "persist_failed" }),
                    Some(&origin),
                    None,
                ),
            }
        }
        ("POST", "/unpair") => {
            let auth = header_value(&req.headers, "authorization");
            if !state.verify_bearer(auth, &origin) {
                return json_response(
                    401,
                    "Unauthorized",
                    serde_json::json!({ "ok": false, "error": "unauthorized" }),
                    Some(&origin),
                    None,
                );
            }
            state.revoke();
            json_response(
                200,
                "OK",
                serde_json::json!({ "ok": true }),
                Some(&origin),
                None,
            )
        }
        ("POST", "/translate") => {
            let auth = header_value(&req.headers, "authorization");
            if !state.verify_bearer(auth, &origin) {
                return json_response(
                    401,
                    "Unauthorized",
                    serde_json::json!({ "ok": false, "error": "unauthorized" }),
                    Some(&origin),
                    None,
                );
            }
            let parsed: TranslateRequest = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(_) => {
                    return json_response(
                        400,
                        "Bad Request",
                        serde_json::json!({ "ok": false, "error": "invalid_json" }),
                        Some(&origin),
                        None,
                    );
                }
            };
            if let Err(err_code) = validate_translate_request(&parsed) {
                return json_response(
                    400,
                    "Bad Request",
                    serde_json::json!({ "ok": false, "error": err_code }),
                    Some(&origin),
                    None,
                );
            }

            let target = parsed.target.trim().to_string();
            let source = parsed
                .source
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            let mut out_items = Vec::with_capacity(parsed.items.len());
            for item in parsed.items {
                let job = TranslateJob {
                    id: item.id,
                    text: item.text,
                    source: source.clone(),
                    target: target.clone(),
                };
                match translate_fn(job).await {
                    Ok(translated) => out_items.push(translated),
                    Err(err) => {
                        return json_response(
                            502,
                            "Bad Gateway",
                            serde_json::json!({ "ok": false, "error": err.code }),
                            Some(&origin),
                            None,
                        );
                    }
                }
            }

            json_response(
                200,
                "OK",
                serde_json::json!({
                    "ok": true,
                    "provider": "desktop",
                    "items": out_items,
                }),
                Some(&origin),
                None,
            )
        }
        (_, "/health" | "/pair" | "/unpair" | "/translate") => json_response(
            405,
            "Method Not Allowed",
            serde_json::json!({ "ok": false, "error": "method_not_allowed" }),
            Some(&origin),
            None,
        ),
        _ => json_response(
            404,
            "Not Found",
            serde_json::json!({ "ok": false, "error": "not_found" }),
            Some(&origin),
            None,
        ),
    }
}

fn validate_translate_request(req: &TranslateRequest) -> Result<(), &'static str> {
    let target = req.target.trim();
    if target.is_empty()
        || target.len() > 16
        || !target
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("invalid_target");
    }
    if let Some(source) = &req.source {
        let s = source.trim();
        if s.len() > 16
            || (!s.is_empty()
                && !s
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
        {
            return Err("invalid_source");
        }
    }
    if req.items.is_empty() || req.items.len() > MAX_BATCH_ITEMS {
        return Err("invalid_batch_size");
    }
    let mut total_chars = 0usize;
    for item in &req.items {
        let valid_id = match &item.id {
            serde_json::Value::String(s) => !s.is_empty() && s.len() <= 128,
            serde_json::Value::Number(_) => true,
            _ => false,
        };
        if !valid_id {
            return Err("invalid_item_id");
        }
        total_chars = total_chars.saturating_add(item.text.chars().count());
        if total_chars > MAX_BATCH_CHARS {
            return Err("batch_too_large");
        }
    }
    Ok(())
}

fn check_host_and_origin(
    headers: &[(String, String)],
    expected_port: u16,
) -> Result<String, HttpResponse> {
    let host = header_value(headers, "host").unwrap_or("");
    if !is_valid_host(host, expected_port) {
        return Err(json_response(
            403,
            "Forbidden",
            serde_json::json!({ "ok": false, "error": "forbidden_host" }),
            None,
            None,
        ));
    }
    let origin = header_value(headers, "origin").unwrap_or("");
    let Some(normalized) = validate_extension_origin(origin) else {
        return Err(json_response(
            403,
            "Forbidden",
            serde_json::json!({ "ok": false, "error": "forbidden_origin" }),
            None,
            None,
        ));
    };
    Ok(normalized)
}

pub fn is_valid_host(host: &str, expected_port: u16) -> bool {
    let h = host.trim();
    h.eq_ignore_ascii_case(&format!("127.0.0.1:{expected_port}"))
        || h.eq_ignore_ascii_case(&format!("localhost:{expected_port}"))
}

pub fn validate_extension_origin(origin: &str) -> Option<String> {
    let trimmed = origin.trim();
    if trimmed != origin || trimmed.is_empty() {
        return None;
    }
    let (scheme, id) = if let Some(rest) = strip_prefix_ignore_ascii_case(trimmed, "chrome-extension://") {
        ("chrome-extension", rest)
    } else if let Some(rest) = strip_prefix_ignore_ascii_case(trimmed, "extension://") {
        ("extension", rest)
    } else if let Some(rest) = strip_prefix_ignore_ascii_case(trimmed, "moz-extension://") {
        ("moz-extension", rest)
    } else {
        return None;
    };

    if id.is_empty() || id.len() > 128 {
        return None;
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return None;
    }
    if id.starts_with('.') || id.ends_with('.') || id.contains("..") {
        return None;
    }
    Some(format!("{scheme}://{id}"))
}

fn strip_prefix_ignore_ascii_case<'a>(input: &'a str, prefix: &str) -> Option<&'a str> {
    let head = input.get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix) {
        Some(&input[prefix.len()..])
    } else {
        None
    }
}

fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

fn parse_bearer_token(header: Option<&str>) -> Option<&str> {
    let raw = header?.trim();
    let rest = strip_prefix_ignore_ascii_case(raw, "Bearer ")?;
    let token = rest.trim();
    if token.is_empty() || token.len() > 256 || token.chars().any(char::is_whitespace) {
        return None;
    }
    Some(token)
}

fn preflight_headers(origin: &str) -> Vec<(String, String)> {
    vec![
        ("Access-Control-Allow-Origin".into(), origin.to_string()),
        ("Access-Control-Allow-Methods".into(), "GET, POST, OPTIONS".into()),
        (
            "Access-Control-Allow-Headers".into(),
            "Content-Type, Authorization".into(),
        ),
        ("Access-Control-Max-Age".into(), "300".into()),
        ("Vary".into(), "Origin".into()),
        ("Cache-Control".into(), "no-store".into()),
    ]
}

fn json_response(
    status: u16,
    reason: &'static str,
    payload: serde_json::Value,
    cors_origin: Option<&str>,
    extra_headers: Option<&[(&str, &str)]>,
) -> HttpResponse {
    let body = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());
    let mut headers = vec![
        ("Content-Type".into(), "application/json; charset=utf-8".into()),
        ("Cache-Control".into(), "no-store".into()),
        ("X-Content-Type-Options".into(), "nosniff".into()),
    ];
    if let Some(origin) = cors_origin {
        headers.push(("Access-Control-Allow-Origin".into(), origin.to_string()));
        headers.push(("Vary".into(), "Origin".into()));
    }
    if let Some(extra) = extra_headers {
        for (k, v) in extra {
            headers.push(((*k).to_string(), (*v).to_string()));
        }
    }
    HttpResponse {
        status,
        reason,
        headers,
        body,
    }
}

fn encode_http_response(resp: &HttpResponse) -> Vec<u8> {
    let mut out = Vec::with_capacity(256 + resp.body.len());
    out.extend_from_slice(format!("HTTP/1.1 {} {}\r\n", resp.status, resp.reason).as_bytes());
    for (k, v) in &resp.headers {
        out.extend_from_slice(format!("{k}: {v}\r\n").as_bytes());
    }
    out.extend_from_slice(format!("Content-Length: {}\r\n", resp.body.len()).as_bytes());
    out.extend_from_slice(b"Connection: close\r\n\r\n");
    out.extend_from_slice(&resp.body);
    out
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

// ---------------------------------------------------------------- Crypto & utils

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(input);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn hex_decode_32(hex: &str) -> Option<[u8; 32]> {
    let bytes = hex.as_bytes();
    if bytes.len() != 64 {
        return None;
    }
    let nibble = |b: u8| -> Option<u8> {
        match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            b'A'..=b'F' => Some(b - b'A' + 10),
            _ => None,
        }
    };
    let mut out = [0u8; 32];
    for i in 0..32 {
        let hi = nibble(bytes[i * 2])?;
        let lo = nibble(bytes[i * 2 + 1])?;
        out[i] = (hi << 4) | lo;
    }
    Some(out)
}

fn unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn fill_random_bytes(buf: &mut [u8]) {
    #[cfg(windows)]
    {
        #[link(name = "bcrypt")]
        unsafe extern "system" {
            fn BCryptGenRandom(
                h_algorithm: *mut core::ffi::c_void,
                pb_buffer: *mut u8,
                cb_buffer: u32,
                dw_flags: u32,
            ) -> i32;
        }
        const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
        // SAFETY: `buf` is valid for `buf.len()` writable bytes and `h_algorithm`
        // is null as required when `BCRYPT_USE_SYSTEM_PREFERRED_RNG` is passed.
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                buf.as_mut_ptr(),
                buf.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status == 0 {
            return;
        }
    }

    #[cfg(unix)]
    {
        use std::io::Read;
        if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
            if file.read_exact(buf).is_ok() {
                return;
            }
        }
    }

    // Fallback mixing OS-seeded RandomState + timestamps through SHA-256.
    let mut offset = 0usize;
    let mut counter = 0u64;
    while offset < buf.len() {
        let mut hasher = Sha256::new();
        for _ in 0..4 {
            let mut sip = RandomState::new().build_hasher();
            sip.write_u64(counter);
            sip.write_u128(
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos(),
            );
            hasher.update(sip.finish().to_le_bytes());
            counter = counter.wrapping_add(1);
        }
        let digest = hasher.finalize();
        let take = (buf.len() - offset).min(digest.len());
        buf[offset..offset + take].copy_from_slice(&digest[..take]);
        offset += take;
    }
}

fn generate_six_digit_code() -> String {
    const LIMIT: u32 = (u32::MAX / 1_000_000) * 1_000_000;
    loop {
        let mut bytes = [0u8; 4];
        fill_random_bytes(&mut bytes);
        let value = u32::from_le_bytes(bytes);
        if value < LIMIT {
            return format!("{:06}", value % 1_000_000);
        }
    }
}

fn generate_bearer_token() -> String {
    let mut bytes = [0u8; 32];
    fill_random_bytes(&mut bytes);
    hex_encode(&bytes)
}

// ---------------------------------------------------------------- Tests

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    const TEST_ORIGIN: &str = "chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef";
    const OTHER_ORIGIN: &str = "chrome-extension://fedcbazyxwvutsrqponmlkjihgfedcba";

    fn test_state() -> BridgeState {
        BridgeState::with_options(true, None, 60)
    }

    fn req(method: &str, path: &str, host: &str, origin: Option<&str>, auth: Option<&str>, body: &[u8]) -> HttpRequest {
        let mut headers = vec![("Host".to_string(), host.to_string())];
        if let Some(o) = origin {
            headers.push(("Origin".to_string(), o.to_string()));
        }
        if let Some(a) = auth {
            headers.push(("Authorization".to_string(), a.to_string()));
        }
        HttpRequest {
            method: method.to_string(),
            path: path.to_string(),
            headers,
            body: body.to_vec(),
        }
    }

    fn json_body(resp: &HttpResponse) -> serde_json::Value {
        serde_json::from_slice(&resp.body).unwrap()
    }

    async fn echo_translator(job: TranslateJob) -> Result<TranslatedItem, TranslateError> {
        Ok(TranslatedItem {
            id: job.id,
            translated: format!("vi:{}", job.text),
            engine: "google".into(),
        })
    }

    #[test]
    fn binds_strictly_to_loopback_ipv4() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let listener = bind_loopback(0).await.unwrap();
            let addr = listener.local_addr().unwrap();
            assert!(addr.ip().is_loopback());
            assert_eq!(addr.ip(), std::net::IpAddr::V4(Ipv4Addr::LOCALHOST));
            assert_ne!(addr.ip(), std::net::IpAddr::V4(Ipv4Addr::UNSPECIFIED));
        });
    }

    #[test]
    fn rejects_foreign_origins_and_bad_hosts_over_real_loopback_tcp() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let listener = bind_loopback(0).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let state = test_state();

            let server = tokio::spawn({
                let state = state.clone();
                async move {
                    for _ in 0..4 {
                        let (stream, _) = listener.accept().await.unwrap();
                        serve_stream(stream, &state, port, echo_translator).await;
                    }
                }
            });

            let send_raw = |raw: String| async move {
                let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
                stream.write_all(raw.as_bytes()).await.unwrap();
                let mut resp = Vec::new();
                stream.read_to_end(&mut resp).await.unwrap();
                String::from_utf8_lossy(&resp).into_owned()
            };

            // 1. Foreign web origin (YouTube) -> 403 without CORS allow header.
            let r1 = send_raw(format!(
                "GET /health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://www.youtube.com\r\n\r\n"
            )).await;
            assert!(r1.starts_with("HTTP/1.1 403 Forbidden"), "got: {r1}");
            assert!(!r1.contains("Access-Control-Allow-Origin"));

            // 2. Evil origin -> 403.
            let r2 = send_raw(format!(
                "OPTIONS /translate HTTP/1.1\r\nHost: localhost:{port}\r\nOrigin: https://evil.com\r\n\r\n"
            )).await;
            assert!(r2.starts_with("HTTP/1.1 403 Forbidden"), "got: {r2}");

            // 3. Bad Host header (DNS rebinding attempt) -> 403.
            let r3 = send_raw(format!(
                "GET /health HTTP/1.1\r\nHost: evil.com:{port}\r\nOrigin: {TEST_ORIGIN}\r\n\r\n"
            )).await;
            assert!(r3.starts_with("HTTP/1.1 403 Forbidden"), "got: {r3}");

            // 4. Valid extension origin + localhost host -> 200.
            let r4 = send_raw(format!(
                "GET /health HTTP/1.1\r\nHost: localhost:{port}\r\nOrigin: {TEST_ORIGIN}\r\n\r\n"
            )).await;
            assert!(r4.starts_with("HTTP/1.1 200 OK"), "got: {r4}");
            assert!(r4.contains(&format!("Access-Control-Allow-Origin: {TEST_ORIGIN}")));
            assert!(!r4.contains("anthropic_key"));
            assert!(!r4.contains("account_token"));

            server.await.unwrap();
        });
    }

    #[test]
    fn validates_extension_origin_schemes_and_rejects_malformed() {
        assert!(validate_extension_origin(TEST_ORIGIN).is_some());
        assert!(validate_extension_origin("moz-extension://12345678-1234-1234-1234-123456789abc").is_some());
        assert!(validate_extension_origin("extension://com.swipelate.Safari").is_some());
        assert!(validate_extension_origin("https://www.youtube.com").is_none());
        assert!(validate_extension_origin("http://localhost:43123").is_none());
        assert!(validate_extension_origin("chrome-extension://").is_none());
        assert!(validate_extension_origin("chrome-extension://abc/extra").is_none());
        assert!(validate_extension_origin("chrome-extension://user@abc").is_none());
        assert!(validate_extension_origin("null").is_none());
    }

    #[test]
    fn pairing_code_is_one_time_rejects_wrong_code_and_expires() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let state = test_state();
            let info = state.generate_code().unwrap();
            assert_eq!(info.code.len(), 6);
            assert!(info.code.chars().all(|c| c.is_ascii_digit()));
            assert_eq!(info.expires_in_secs, PAIRING_CODE_TTL_SECS);

            // Wrong code fails with 401.
            let wrong_code = if info.code == "000000" { "000001" } else { "000000" };
            let r_wrong = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/pair", "127.0.0.1:43123", Some(TEST_ORIGIN), None, format!(r#"{{"code":"{wrong_code}"}}"#).as_bytes()),
                echo_translator,
            ).await;
            assert_eq!(r_wrong.status, 401);
            assert!(!state.status().paired);

            // Correct code succeeds once and returns token.
            let r_ok = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/pair", "127.0.0.1:43123", Some(TEST_ORIGIN), None, format!(r#"{{"code":"{}"}}"#, info.code).as_bytes()),
                echo_translator,
            ).await;
            assert_eq!(r_ok.status, 200);
            let body = json_body(&r_ok);
            assert_eq!(body["ok"], true);
            assert!(body["token"].as_str().unwrap().len() >= 64);
            assert!(state.status().paired);
            assert!(state.status().pairing_code.is_none());

            // Reusing the same code fails with 401 (one-time use).
            let r_reuse = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/pair", "127.0.0.1:43123", Some(TEST_ORIGIN), None, format!(r#"{{"code":"{}"}}"#, info.code).as_bytes()),
                echo_translator,
            ).await;
            assert_eq!(r_reuse.status, 401);

            // Expired code fails with 401.
            let expired = state.generate_code_with_ttl(Duration::from_nanos(1)).unwrap();
            tokio::time::sleep(Duration::from_millis(5)).await;
            assert!(state.status().pairing_code.is_none());
            let r_exp = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/pair", "127.0.0.1:43123", Some(TEST_ORIGIN), None, format!(r#"{{"code":"{}"}}"#, expired.code).as_bytes()),
                echo_translator,
            ).await;
            assert_eq!(r_exp.status, 401);
        });
    }

    #[test]
    fn translate_requires_valid_origin_bound_token_and_unpair_revokes_immediately() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let dir = std::env::temp_dir().join(format!("swipelate-bridge-test-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let state_file = dir.join(BRIDGE_STATE_FILE);
            let state = BridgeState::with_options(true, Some(state_file.clone()), 60);

            let sample_req = br#"{"target":"vi","source":"en","items":[{"id":"c1","text":"Hello"},{"id":2,"text":"World"}]}"#;

            // 1. Missing token -> 401.
            let r_no_auth = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(TEST_ORIGIN), None, sample_req),
                echo_translator,
            ).await;
            assert_eq!(r_no_auth.status, 401);

            // 2. Pair and obtain bearer token.
            let info = state.generate_code().unwrap();
            let pair_resp = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/pair", "127.0.0.1:43123", Some(TEST_ORIGIN), None, format!(r#"{{"code":"{}"}}"#, info.code).as_bytes()),
                echo_translator,
            ).await;
            let token = json_body(&pair_resp)["token"].as_str().unwrap().to_string();

            // Persisted file must NOT store raw bearer token.
            let saved = std::fs::read_to_string(&state_file).unwrap();
            assert!(!saved.contains(&token));

            // 3. Invalid token -> 401.
            let r_bad_tok = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(TEST_ORIGIN), Some("Bearer wrong-token"), sample_req),
                echo_translator,
            ).await;
            assert_eq!(r_bad_tok.status, 401);

            // 4. Token used by different extension origin -> 401.
            let auth = format!("Bearer {token}");
            let r_other_ext = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(OTHER_ORIGIN), Some(&auth), sample_req),
                echo_translator,
            ).await;
            assert_eq!(r_other_ext.status, 401);

            // 5. Valid token + matching origin -> 200 preserving IDs and never leaking secrets.
            let r_ok = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(TEST_ORIGIN), Some(&auth), sample_req),
                echo_translator,
            ).await;
            assert_eq!(r_ok.status, 200);
            let ok_json = json_body(&r_ok);
            assert_eq!(ok_json["ok"], true);
            assert_eq!(ok_json["provider"], "desktop");
            assert_eq!(ok_json["items"][0]["id"], "c1");
            assert_eq!(ok_json["items"][0]["translated"], "vi:Hello");
            assert_eq!(ok_json["items"][0]["engine"], "google");
            assert_eq!(ok_json["items"][1]["id"], 2);
            assert_eq!(ok_json["items"][1]["translated"], "vi:World");
            let raw_ok = ok_json.to_string();
            assert!(!raw_ok.contains(&token));
            assert!(!raw_ok.contains("anthropic_key"));
            assert!(!raw_ok.contains("account_token"));

            // 6. Reloaded state from disk still recognizes the paired token.
            let reloaded = BridgeState::with_options(true, Some(state_file.clone()), 60);
            assert!(reloaded.status().paired);
            let r_reloaded = handle_http_request(
                &reloaded,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(TEST_ORIGIN), Some(&auth), sample_req),
                echo_translator,
            ).await;
            assert_eq!(r_reloaded.status, 200);

            // 7. POST /unpair immediately revokes token.
            let r_unpair = handle_http_request(
                &reloaded,
                BRIDGE_PORT,
                req("POST", "/unpair", "127.0.0.1:43123", Some(TEST_ORIGIN), Some(&auth), b"{}"),
                echo_translator,
            ).await;
            assert_eq!(r_unpair.status, 200);
            assert!(!reloaded.status().paired);
            let r_after_unpair = handle_http_request(
                &reloaded,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(TEST_ORIGIN), Some(&auth), sample_req),
                echo_translator,
            ).await;
            assert_eq!(r_after_unpair.status, 401);

            // 8. Also test direct revoke() method.
            let info2 = reloaded.generate_code().unwrap();
            let pair2 = handle_http_request(
                &reloaded,
                BRIDGE_PORT,
                req("POST", "/pair", "127.0.0.1:43123", Some(TEST_ORIGIN), None, format!(r#"{{"code":"{}"}}"#, info2.code).as_bytes()),
                echo_translator,
            ).await;
            let token2 = json_body(&pair2)["token"].as_str().unwrap().to_string();
            let status_after_revoke = reloaded.revoke();
            assert!(!status_after_revoke.paired);
            let r_after_revoke = handle_http_request(
                &reloaded,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(TEST_ORIGIN), Some(&format!("Bearer {token2}")), sample_req),
                echo_translator,
            ).await;
            assert_eq!(r_after_revoke.status, 401);

            let _ = std::fs::remove_dir_all(&dir);
        });
    }

    #[test]
    fn enforces_body_size_batch_limits_and_rate_limit() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let state = BridgeState::with_options(true, None, 5);
            let info = state.generate_code().unwrap();
            let pair_resp = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/pair", "127.0.0.1:43123", Some(TEST_ORIGIN), None, format!(r#"{{"code":"{}"}}"#, info.code).as_bytes()),
                echo_translator,
            ).await;
            let auth = format!("Bearer {}", json_body(&pair_resp)["token"].as_str().unwrap());

            // 1. Oversized body (> 32 KB) -> 413.
            let big = vec![b'a'; MAX_BODY_BYTES + 1];
            let r_big = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(TEST_ORIGIN), Some(&auth), &big),
                echo_translator,
            ).await;
            assert_eq!(r_big.status, 413);

            // 2. > 20 items -> 400.
            let calls = Arc::new(AtomicUsize::new(0));
            let many_items: Vec<_> = (0..=MAX_BATCH_ITEMS)
                .map(|i| serde_json::json!({"id": i, "text": "hi"}))
                .collect();
            let many_body = serde_json::to_vec(&serde_json::json!({
                "target": "vi",
                "items": many_items,
            })).unwrap();
            let r_many = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(TEST_ORIGIN), Some(&auth), &many_body),
                |job| {
                    let calls = calls.clone();
                    async move {
                        calls.fetch_add(1, Ordering::SeqCst);
                        echo_translator(job).await
                    }
                },
            ).await;
            assert_eq!(r_many.status, 400);
            assert_eq!(calls.load(Ordering::SeqCst), 0);

            // 3. > 5000 total chars -> 400.
            let long_text = "x".repeat(MAX_BATCH_CHARS + 1);
            let long_body = serde_json::to_vec(&serde_json::json!({
                "target": "vi",
                "items": [{"id": "1", "text": long_text}],
            })).unwrap();
            let r_long = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("POST", "/translate", "127.0.0.1:43123", Some(TEST_ORIGIN), Some(&auth), &long_body),
                echo_translator,
            ).await;
            assert_eq!(r_long.status, 400);

            // 4. Rate limit exceeded -> 429 (limit was 5, we made 3 non-OPTIONS requests so far).
            let r4 = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("GET", "/health", "127.0.0.1:43123", Some(TEST_ORIGIN), None, b""),
                echo_translator,
            ).await;
            assert_eq!(r4.status, 200);
            let r5 = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("GET", "/health", "127.0.0.1:43123", Some(TEST_ORIGIN), None, b""),
                echo_translator,
            ).await;
            assert_eq!(r5.status, 200);
            let r6 = handle_http_request(
                &state,
                BRIDGE_PORT,
                req("GET", "/health", "127.0.0.1:43123", Some(TEST_ORIGIN), None, b""),
                echo_translator,
            ).await;
            assert_eq!(r6.status, 429);
        });
    }

    #[test]
    fn unsupported_platform_never_generates_code_or_claims_support() {
        let mac_state = BridgeState::with_options(false, None, 60);
        let status = mac_state.status();
        assert!(!status.supported);
        assert!(!status.running);
        assert!(!status.paired);
        assert!(status.pairing_code.is_none());
        assert!(mac_state.generate_code().is_err());
    }
}
