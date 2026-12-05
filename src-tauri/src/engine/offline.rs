//! On-device translation with Opus-MT (Marian) models in ONNX format, run by
//! ONNX Runtime. One model translates one direction; other pairs are routed
//! through English when both halves are installed.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{anyhow, bail, Context};
use futures_util::StreamExt;
use ort::session::Session;
use ort::value::{Tensor, TensorRef};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use tokenizers::Tokenizer;

use super::{lang, Translation};
use crate::settings::data_dir;

/// Directions that have a converted model in the `Xenova/opus-mt-*` repos.
const PAIRS: &[(&str, &str)] = &[
    ("en", "vi"),
    ("vi", "en"),
    ("ja", "en"),
    ("ko", "en"),
    ("zh", "en"),
    ("en", "zh"),
    ("fr", "en"),
    ("en", "fr"),
    ("de", "en"),
    ("en", "de"),
    ("es", "en"),
    ("en", "es"),
    ("ru", "en"),
    ("en", "ru"),
];

/// File in the repo, and its share of the download (for the progress bar).
const FILES: &[(&str, f64)] = &[
    ("config.json", 0.0),
    ("tokenizer.json", 0.05),
    ("onnx/encoder_model_quantized.onnx", 0.44),
    ("onnx/decoder_model_quantized.onnx", 0.51),
];
const READY_MARKER: &str = "ready";
const APPROX_SIZE_MB: u32 = 107;
const MAX_INPUT_TOKENS: usize = 256;

pub fn models_dir(app: &AppHandle) -> PathBuf {
    data_dir(app).join("models")
}

fn model_dir(root: &Path, from: &str, to: &str) -> PathBuf {
    root.join(format!("{from}-{to}"))
}

fn installed(root: &Path, from: &str, to: &str) -> bool {
    model_dir(root, from, to).join(READY_MARKER).exists()
}

// ------------------------------------------------------------------ models

struct Model {
    encoder: Session,
    decoder: Session,
    tokenizer: Tokenizer,
    start_token: i64,
    eos_token: i64,
    pad_token: i64,
}

use std::sync::LazyLock;
use std::time::{Duration, Instant};

struct CachedModel<T> {
    model: Arc<Mutex<T>>,
    last_used: Instant,
    active: usize,
}

struct ModelCache<T> {
    models: HashMap<PathBuf, CachedModel<T>>,
    loading: HashMap<PathBuf, Arc<Mutex<()>>>,
}

impl<T> Default for ModelCache<T> {
    fn default() -> Self {
        Self { models: HashMap::new(), loading: HashMap::new() }
    }
}

static MANAGER: LazyLock<Mutex<ModelCache<Model>>> = LazyLock::new(|| Mutex::new(ModelCache::default()));

struct ModelGuard<'a, T = Model> {
    cache: &'a Mutex<ModelCache<T>>,
    path: PathBuf,
}

impl<T> Drop for ModelGuard<'_, T> {
    fn drop(&mut self) {
        let mut mgr = self.cache.lock();
        if let Some(entry) = mgr.models.get_mut(&self.path) {
            entry.active = entry.active.saturating_sub(1);
            entry.last_used = Instant::now();
        }
    }
}

fn acquire_from_cache<'a, T>(
    cache: &'a Mutex<ModelCache<T>>,
    dir: &Path,
    load: impl FnOnce(&Path) -> anyhow::Result<T>,
) -> anyhow::Result<(Arc<Mutex<T>>, ModelGuard<'a, T>)> {
    let now = Instant::now();
    let load_lock = {
        let mut mgr = cache.lock();
        if let Some(entry) = mgr.models.get_mut(dir) {
            entry.active += 1;
            entry.last_used = now;
            return Ok((entry.model.clone(), ModelGuard { cache, path: dir.to_path_buf() }));
        }
        mgr.loading.entry(dir.to_path_buf()).or_insert_with(|| Arc::new(Mutex::new(()))).clone()
    };

    // Single-flight: only one thread loads a given model directory at a time.
    let _flight = load_lock.lock();
    {
        let mut mgr = cache.lock();
        if let Some(entry) = mgr.models.get_mut(dir) {
            entry.active += 1;
            entry.last_used = Instant::now();
            return Ok((entry.model.clone(), ModelGuard { cache, path: dir.to_path_buf() }));
        }
    }

    let loaded = load(dir);
    let mut mgr = cache.lock();
    if Arc::strong_count(&load_lock) == 2 {
        mgr.loading.remove(dir);
    }
    let model = match loaded {
        Ok(model) => Arc::new(Mutex::new(model)),
        Err(err) => return Err(err),
    };
    if let Some(entry) = mgr.models.get_mut(dir) {
        entry.active += 1;
        entry.last_used = Instant::now();
        return Ok((entry.model.clone(), ModelGuard { cache, path: dir.to_path_buf() }));
    }
    mgr.models.insert(
        dir.to_path_buf(),
        CachedModel { model: model.clone(), last_used: Instant::now(), active: 1 },
    );
    Ok((model, ModelGuard { cache, path: dir.to_path_buf() }))
}

fn try_evict_from_cache<T>(cache: &Mutex<ModelCache<T>>, dir: &Path) -> Result<(), String> {
    let mut mgr = cache.lock();
    if mgr.models.get(dir).is_some_and(|entry| entry.active > 0) {
        return Err(crate::i18n::text(
            "Model đang được dùng để dịch, thử xoá lại sau giây lát",
            "This model is currently in use for translation; try removing it again shortly",
        ).into());
    }
    mgr.models.remove(dir);
    mgr.loading.remove(dir);
    Ok(())
}

/// Unloads any offline model that has not been used for `max_idle` and has no active inference.
pub fn prune_idle_models(max_idle: Duration) {
    let mut mgr = MANAGER.lock();
    let now = Instant::now();
    mgr.models.retain(|path, entry| {
        let is_idle = entry.active == 0 && now.duration_since(entry.last_used) >= max_idle;
        if is_idle {
            crate::log(format!("offline: unloaded idle model {}", path.display()));
            false
        } else {
            true
        }
    });
}

fn acquire_model(dir: &Path) -> anyhow::Result<(Arc<Mutex<Model>>, ModelGuard<'static, Model>)> {
    acquire_from_cache(&MANAGER, dir, |dir| {
        prune_idle_models(Duration::from_secs(300));
        let config: Value = serde_json::from_str(&fs::read_to_string(dir.join("config.json"))?)?;
        let id = |key: &str| config.get(key).and_then(Value::as_i64).ok_or_else(|| anyhow!("{}", crate::ui_format!("config.json thiếu {key}", "config.json is missing {key}")));
        let env = super::ort_env()?;
        let session = |file: &str| -> anyhow::Result<Session> {
            let model_path = dir.join(file);
            #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
            {
                if let Ok(builder) = Session::builder(&env) {
                    if let Ok(mut builder) = builder.with_execution_providers([
                        ort::ep::CoreML::default().build(),
                    ]) {
                        if let Ok(sess) = builder.commit_from_file(&model_path) {
                            return Ok(sess);
                        }
                    }
                }
            }
            Session::builder(&env)
                .map_err(|e| anyhow!("{e}"))?
                .commit_from_file(&model_path)
                .map_err(|e| anyhow!("{}", crate::ui_format!("Không nạp được {file}: {e}", "Could not load {file}: {e}")))
        };
        Ok(Model {
            encoder: session("encoder_model_quantized.onnx")?,
            decoder: session("decoder_model_quantized.onnx")?,
            tokenizer: load_tokenizer(&dir.join("tokenizer.json"))?,
            start_token: id("decoder_start_token_id")?,
            eos_token: id("eos_token_id")?,
            pad_token: id("pad_token_id")?,
        })
    })
}

fn encoder_width(shape: &[i64], data_len: usize, seq_len: usize) -> anyhow::Result<usize> {
    if shape.len() < 3 || shape[2] <= 0 {
        bail!("Invalid encoder output shape: {shape:?}");
    }
    let width = usize::try_from(shape[2]).map_err(|_| anyhow!("Invalid encoder hidden width"))?;
    let expected = seq_len.checked_mul(width).ok_or_else(|| anyhow!("Encoder output size overflow"))?;
    if data_len < expected {
        bail!("Encoder output too short: got {data_len}, expected at least {expected}");
    }
    Ok(width)
}

fn last_token_logits<'a>(shape: &[i64], logits: &'a [f32], step: usize) -> anyhow::Result<&'a [f32]> {
    if step == 0 || shape.len() < 3 || shape[2] <= 0 {
        bail!("Invalid decoder logits shape: {shape:?}");
    }
    let vocab = usize::try_from(shape[2]).map_err(|_| anyhow!("Invalid decoder vocab size"))?;
    let start = (step - 1).checked_mul(vocab).ok_or_else(|| anyhow!("Decoder logits offset overflow"))?;
    let end = step.checked_mul(vocab).ok_or_else(|| anyhow!("Decoder logits slice overflow"))?;
    logits.get(start..end).ok_or_else(|| anyhow!("Decoder logits too short: got {}, expected at least {end}", logits.len()))
}

/// The converted repos ship a SentencePiece "Precompiled" normalizer with an
/// empty character map, which the tokenizers crate rejects. NFKC is what that
/// map encodes for these models, so use it instead.
fn load_tokenizer(path: &Path) -> anyhow::Result<Tokenizer> {
    let mut json: Value = serde_json::from_str(&fs::read_to_string(path)?)?;
    let empty_precompiled = json
        .get("normalizer")
        .is_some_and(|n| n.get("type").and_then(Value::as_str) == Some("Precompiled") && n["precompiled_charsmap"].is_null());
    if empty_precompiled {
        json["normalizer"] = serde_json::json!({ "type": "NFKC" });
    }
    Tokenizer::from_bytes(serde_json::to_vec(&json)?).map_err(|e| anyhow!("tokenizer: {e}"))
}

impl Model {
    /// Greedy decoding of one sentence.
    fn translate_sentence(&mut self, sentence: &str) -> anyhow::Result<String> {
        let encoding = self.tokenizer.encode(sentence, true).map_err(|e| anyhow!("tokenizer: {e}"))?;
        let mut input: Vec<i64> = encoding.get_ids().iter().map(|&id| id as i64).collect();
        if input.len() > MAX_INPUT_TOKENS {
            input.truncate(MAX_INPUT_TOKENS - 1);
            input.push(self.eos_token);
        }
        if input.last() != Some(&self.eos_token) {
            input.push(self.eos_token);
        }
        let n = input.len();
        let mask = vec![1i64; n];

        let (hidden, width) = {
            let outputs = self
                .encoder
                .run(ort::inputs![
                    "input_ids" => Tensor::from_array(([1usize, n], input))?,
                    "attention_mask" => Tensor::from_array(([1usize, n], mask.clone()))?,
                ])
                .map_err(|e| anyhow!("encoder: {e}"))?;
            let (shape, data) = outputs[0].try_extract_tensor::<f32>().map_err(|e| anyhow!("{e}"))?;
            let width = encoder_width(shape, data.len(), n)?;
            (data.to_vec(), width)
        };

        let max_new = (n * 2 + 16).min(400);
        let mut output: Vec<i64> = vec![self.start_token];
        for _ in 0..max_new {
            let t = output.len();
            let outputs = self
                .decoder
                .run(ort::inputs![
                    "input_ids" => Tensor::from_array(([1usize, t], output.clone()))?,
                    "encoder_attention_mask" => TensorRef::from_array_view(([1usize, n], mask.as_slice()))?,
                    "encoder_hidden_states" => TensorRef::from_array_view(([1usize, n, width], hidden.as_slice()))?,
                ])
                .map_err(|e| anyhow!("decoder: {e}"))?;
            let (shape, logits) = outputs[0].try_extract_tensor::<f32>().map_err(|e| anyhow!("{e}"))?;
            let last = last_token_logits(shape, logits, t)?;
            // An empty translation is never right: no end-of-sentence first.
            let banned: &[usize] = if t == 1 { &[self.pad_token as usize, self.eos_token as usize] } else { &[self.pad_token as usize] };
            let next = argmax(last, banned) as i64;
            if next == self.eos_token {
                break;
            }
            // The same token three times in a row is the model stuck in a loop:
            // keep one and stop instead of filling the answer with it.
            if output.len() >= 3 && output[output.len() - 2..] == [next, next] {
                output.pop();
                break;
            }
            output.push(next);
        }

        let ids: Vec<u32> = output[1..].iter().map(|&id| id as u32).collect();
        let text = self.tokenizer.decode(&ids, true).map_err(|e| anyhow!("tokenizer: {e}"))?;
        Ok(text.trim().to_string())
    }
}

/// Index of the largest value outside anned.
fn argmax(values: &[f32], banned: &[usize]) -> usize {
    let mut best = 0usize;
    let mut best_value = f32::NEG_INFINITY;
    for (index, &value) in values.iter().enumerate() {
        if value > best_value && !banned.contains(&index) {
            best = index;
            best_value = value;
        }
    }
    best
}

/// Splits text into sentences, keeping each sentence's end punctuation.
/// The models were trained on single sentences.
pub fn sentences(line: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut current = String::new();
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        current.push(c);
        let ends = matches!(c, '.' | '!' | '?' | '。' | '！' | '？');
        let boundary = match chars.peek() {
            None => true,
            Some(next) => next.is_whitespace() || matches!(c, '。' | '！' | '？'),
        };
        if ends && boundary && current.trim().chars().count() > 1 {
            result.push(current.trim().to_string());
            current.clear();
        }
    }
    if !current.trim().is_empty() {
        result.push(current.trim().to_string());
    }
    result
}

fn translate_with(dir: &Path, text: &str) -> anyhow::Result<String> {
    let (model, _guard) = acquire_model(dir)?;
    let mut model = model.lock();
    let mut lines = Vec::new();
    for line in text.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)) {
        if line.trim().is_empty() {
            lines.push(line.to_string());
            continue;
        }
        let parts: Result<Vec<String>, _> =
            sentences(super::layout::prefix(line).1).iter().map(|sentence| model.translate_sentence(sentence)).collect();
        lines.push(super::layout::restore(line, &parts?.join(" ")).unwrap_or_else(|| line.to_string()));
    }
    Ok(lines.join("\n"))
}

/// Model folders to run in order for a direction: direct, or through English.
pub fn route(root: &Path, from: &str, to: &str) -> Option<Vec<PathBuf>> {
    if installed(root, from, to) {
        Some(vec![model_dir(root, from, to)])
    } else if from != "en" && to != "en" && installed(root, from, "en") && installed(root, "en", to) {
        Some(vec![model_dir(root, from, "en"), model_dir(root, "en", to)])
    } else {
        None
    }
}

/// Blocking; call from a worker thread.
pub fn translate(root: &Path, text: &str, from: &str, to: &str) -> anyhow::Result<Translation> {
    // Without a network detector, unmarked Latin text is taken as English.
    let from = if from == "auto" { lang::guess(text).unwrap_or_else(|| "en".into()) } else { from.to_string() };
    if from == to {
        bail!("{}", crate::ui_format!("Văn bản đã ở ngôn ngữ đích", "The text is already in the target language"));
    }
    // Bare words: the bundled word list beats the sentence model.
    if let Some(found) = from_wordbook(text, &from, to) {
        return Ok(found);
    }
    // The sentence models turn a lone word into nonsense ("institution" came
    // out as one word repeated twenty times). Failing here lets an online
    // engine answer when there is a network.
    if lang::is_single_word(text) && [from.as_str(), to].iter().all(|code| ["en", "vi"].contains(code)) {
        bail!("{}", crate::ui_format!("Từ này không có trong từ điển offline; cần mạng để tra", "This word is not in the offline dictionary; an internet connection is required"));
    }
    let steps = route(root, &from, to)
        .ok_or_else(|| anyhow!("{}", crate::ui_format!("Chưa tải model offline {} → {}", "The offline model {} → {} has not been downloaded", from.to_uppercase(), to.to_uppercase())))?;
    let mut current = text.to_string();
    for dir in &steps {
        current = translate_with(dir, &current).with_context(|| format!("model {}", dir.display()))?;
    }
    Ok(Translation {
        text: current,
        from,
        to: to.to_string(),
        engine: "offline".into(),
        note: (steps.len() > 1).then(|| crate::i18n::text("Dịch qua trung gian tiếng Anh.", "Translated via English.").to_string()),
        ..Default::default()
    })
}

// ---------------------------------------------------------------- download

#[derive(Serialize, Clone)]
pub struct ModelInfo {
    id: String,
    from: String,
    to: String,
    size_mb: u32,
    installed: bool,
}

#[derive(Serialize, Clone)]
pub struct Progress {
    id: String,
    done: u64,
    total: u64,
    error: Option<String>,
    finished: bool,
}

static DOWNLOADS: LazyLock<Mutex<HashMap<String, Progress>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn try_begin_download(id: &str) -> bool {
    let mut active = DOWNLOADS.lock();
    if active.contains_key(id) {
        return false;
    }
    active.insert(
        id.to_string(),
        Progress {
            id: id.to_string(),
            done: 0,
            total: 0,
            error: None,
            finished: false,
        },
    );
    true
}

fn record_download_progress(progress: &Progress) {
    let mut active = DOWNLOADS.lock();
    if !progress.finished {
        active.insert(progress.id.clone(), progress.clone());
    }
}

fn finish_download(id: &str) {
    DOWNLOADS.lock().remove(id);
}

struct DownloadGuard(String);

impl Drop for DownloadGuard {
    fn drop(&mut self) {
        finish_download(&self.0);
    }
}

fn active_downloads() -> Vec<Progress> {
    DOWNLOADS.lock().values().cloned().collect()
}

#[tauri::command]
pub fn offline_downloads(window: tauri::WebviewWindow) -> Result<Vec<Progress>, String> {
    crate::require_window(&window, &["main"])?;
    Ok(active_downloads())
}

#[tauri::command]
pub fn offline_models(app: AppHandle, window: tauri::WebviewWindow) -> Result<Vec<ModelInfo>, String> {
    crate::require_window(&window, &["main"])?;
    let root = models_dir(&app);
    #[allow(unused_mut)]
    let mut models: Vec<ModelInfo> = PAIRS
        .iter()
        .map(|(from, to)| ModelInfo {
            id: format!("{from}-{to}"),
            from: from.to_string(),
            to: to.to_string(),
            size_mb: APPROX_SIZE_MB,
            installed: installed(&root, from, to),
        })
        .collect();
    // macOS uses Apple Vision natively for Vietnamese OCR; VietOCR (147 MB) is Windows-only.
    #[cfg(not(target_os = "macos"))]
    models.push(ModelInfo {
        id: super::ocr_vi::ID.to_string(),
        from: "ocr".to_string(),
        to: "vi".to_string(),
        size_mb: super::ocr_vi::APPROX_SIZE_MB,
        installed: super::ocr_vi::installed(&root),
    });
    Ok(models)
}

fn pair_of(id: &str) -> Result<(&'static str, &'static str), String> {
    if id == super::ocr_vi::ID {
        return Ok(("ocr", "vi"));
    }
    PAIRS
        .iter()
        .copied()
        .find(|(from, to)| format!("{from}-{to}") == id)
        .ok_or_else(|| crate::ui_format!("Không có model {id}", "No model named {id}"))
}

/// Downloads one model's files into `dir`, reporting progress in permille.
pub async fn download(dir: &Path, from: &str, to: &str, progress: impl FnMut(u64)) -> anyhow::Result<()> {
    download_files(dir, &format!("https://huggingface.co/Xenova/opus-mt-{from}-{to}/resolve/main"), FILES, progress).await
}

/// Downloads `files` (name, share of the total size) from `base` into `dir`.
pub async fn download_files(
    dir: &Path,
    base_url: &str,
    files: &[(&str, f64)],
    mut progress: impl FnMut(u64),
) -> anyhow::Result<()> {
    fs::create_dir_all(dir)?;
    // The shared client bounds connection setup; large downloads have no total deadline.
    let client = super::http();
    let mut base = 0.0;
    for (file, share) in files {
        let url = format!("{base_url}/{file}");
        let response = client.get(&url).send().await?;
        if !response.status().is_success() {
            bail!("{}", crate::ui_format!("Tải {file} lỗi {}", "Downloading {file} failed: {}", response.status()));
        }
        let length = response.content_length().unwrap_or(0);
        let name = file.rsplit('/').next().unwrap_or(file);
        let partial = dir.join(format!("{name}.part"));
        let mut out = fs::File::create(&partial)?;
        let mut received = 0u64;
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            std::io::Write::write_all(&mut out, &chunk)?;
            received += chunk.len() as u64;
            if length > 0 {
                progress(((base + share * received as f64 / length as f64) * 1000.0) as u64);
            }
        }
        drop(out);
        if length > 0 && received != length {
            bail!("{}", crate::ui_format!("Tải {file} bị ngắt giữa chừng", "Downloading {file} was interrupted"));
        }
        crate::file_move::replace(&partial, &dir.join(name))?;
        base += share;
    }
    fs::write(dir.join(READY_MARKER), "")?;
    Ok(())
}

#[tauri::command]
pub fn offline_download(app: AppHandle, window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    crate::require_window(&window, &["main"])?;
    let (from, to) = pair_of(&id)?;
    if !try_begin_download(&id) {
        return Ok(());
    }
    let dir = model_dir(&models_dir(&app), from, to);
    tauri::async_runtime::spawn(async move {
        let guard = DownloadGuard(id.clone());
        let emit = |done: u64, error: Option<String>, finished: bool| {
            let progress = Progress { id: id.clone(), done, total: 1000, error, finished };
            record_download_progress(&progress);
            let _ = app.emit("offline-progress", progress);
        };
        let mut last = 0;
        let report = |permille| {
            if permille != last {
                last = permille;
                emit(permille, None, false);
            }
        };
        let result = if from == "ocr" {
            download_files(&dir, super::ocr_vi::BASE_URL, super::ocr_vi::FILES, report).await
        } else {
            download(&dir, from, to, report).await
        };
        // Release before notifying: an immediate retry must not be removed by an old guard.
        drop(guard);
        match result {
            Ok(()) => emit(1000, None, true),
            Err(error) => {
                crate::log(format!("offline download {id}: {}", crate::safe_error(error.as_ref())));
                emit(0, Some(error.to_string()), true);
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn offline_remove(app: AppHandle, window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    crate::require_window(&window, &["main"])?;
    let (from, to) = pair_of(&id)?;
    let dir = model_dir(&models_dir(&app), from, to);
    try_evict_from_cache(&MANAGER, &dir)?;
    super::ocr_vi::unload();
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// What the bundled word lists say about a bare word. Needs no model and no
/// network, so the popup can show it while an online engine is still working.
pub fn from_wordbook(text: &str, from: &str, to: &str) -> Option<Translation> {
    let found = super::wordbook::find(text, from, to)?;
    let first = found.senses.first().and_then(|sense| sense.terms.first())?.clone();
    Some(Translation {
        text: first,
        from: from.to_string(),
        to: to.to_string(),
        engine: "offline".into(),
        phonetic: found.phonetic,
        note: found.stem.map(|stem| crate::ui_format!("Nghĩa của từ gốc “{stem}”.", "Meaning of the root word “{stem}”.")),
        dict: found.senses,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_sentences() {
        assert_eq!(sentences("Hello there. How are you? Fine!"), ["Hello there.", "How are you?", "Fine!"]);
        assert_eq!(sentences("No punctuation here"), ["No punctuation here"]);
        assert_eq!(sentences("Version 3.5 is out. Try it."), ["Version 3.5 is out.", "Try it."]);
        assert_eq!(sentences("今日は晴れ。散歩しよう。"), ["今日は晴れ。", "散歩しよう。"]);
    }

    #[test]
    fn argmax_skips_banned_tokens() {
        assert_eq!(argmax(&[0.1, 0.9, 5.0], &[2]), 1);
        assert_eq!(argmax(&[0.1, 0.9, 5.0], &[0]), 2);
        assert_eq!(argmax(&[0.1, 0.9, 5.0], &[1, 2]), 0);
    }

    #[test]
    fn routes_direct_then_through_english() {
        let root = std::env::temp_dir().join(format!("qt-route-{}", std::process::id()));
        let mark = |from: &str, to: &str| {
            let dir = model_dir(&root, from, to);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(READY_MARKER), "").unwrap();
        };
        assert!(route(&root, "ja", "vi").is_none());
        mark("ja", "en");
        assert!(route(&root, "ja", "vi").is_none());
        mark("en", "vi");
        assert_eq!(route(&root, "ja", "vi").unwrap().len(), 2);
        assert_eq!(route(&root, "en", "vi").unwrap().len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn failed_download_releases_slot_and_terminal_event_keeps_retry() {
        let id = "test-failed-download";
        assert!(try_begin_download(id));
        let guard = DownloadGuard(id.into());
        drop(guard);
        assert!(!active_downloads().iter().any(|p| p.id == id));
        assert!(try_begin_download(id));
        record_download_progress(&Progress {
            id: id.into(), done: 0, total: 1000,
            error: Some("download failed".into()), finished: true,
        });
        assert!(!try_begin_download(id));
        finish_download(id);
    }

    #[test]
    fn blocks_duplicate_concurrent_download() {
        let id = "test-dup-download";
        finish_download(id);
        assert!(try_begin_download(id));
        assert!(!try_begin_download(id));
        finish_download(id);
        assert!(try_begin_download(id));
        finish_download(id);
    }

    #[test]
    fn single_flight_loads_model_once_and_blocks_removal_while_active() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let cache: &'static Mutex<ModelCache<usize>> = Box::leak(Box::new(Mutex::new(ModelCache::default())));
        let loads = Arc::new(AtomicUsize::new(0));
        let path = PathBuf::from("en-vi-single-flight");
        let barrier = Arc::new(std::sync::Barrier::new(4));

        let handles: Vec<_> = (0..4)
            .map(|_| {
                let loads = loads.clone();
                let path = path.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    let (model, guard) = acquire_from_cache(cache, &path, |_| {
                        std::thread::sleep(Duration::from_millis(40));
                        Ok(loads.fetch_add(1, Ordering::SeqCst) + 1)
                    })
                    .unwrap();
                    let val = *model.lock();
                    // While a guard is held, removal must be refused.
                    assert!(try_evict_from_cache(cache, &path).is_err());
                    drop(guard);
                    val
                })
            })
            .collect();

        let values: Vec<usize> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        assert_eq!(loads.load(Ordering::SeqCst), 1);
        assert_eq!(values, [1, 1, 1, 1]);
        assert_eq!(cache.lock().models.get(&path).unwrap().active, 0);
        // Once all guards drop, removal succeeds cleanly.
        assert!(try_evict_from_cache(cache, &path).is_ok());
        assert!(!cache.lock().models.contains_key(&path));
    }

    #[test]
    fn validates_tensor_shapes_and_logit_bounds_without_panicking() {
        assert_eq!(encoder_width(&[1, 3, 512], 3 * 512, 3).unwrap(), 512);
        assert!(encoder_width(&[1, 3], 1024, 3).is_err());
        assert!(encoder_width(&[1, 3, 0], 1024, 3).is_err());
        assert!(encoder_width(&[1, 3, -4], 1024, 3).is_err());
        assert!(encoder_width(&[1, 3, 512], 512, 3).is_err());

        let logits = vec![0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
        assert_eq!(last_token_logits(&[1, 2, 3], &logits, 2).unwrap(), &[0.4, 0.5, 0.6]);
        assert!(last_token_logits(&[1, 2], &logits, 2).is_err());
        assert!(last_token_logits(&[1, 2, 0], &logits, 1).is_err());
        assert!(last_token_logits(&[1, 2, -3], &logits, 1).is_err());
        assert!(last_token_logits(&[1, 2, 3], &logits, 0).is_err());
        assert!(last_token_logits(&[1, 3, 3], &logits, 3).is_err());
    }

    /// Downloads the real en→vi and vi→en models (about 210 MB) and translates.
    /// Run with: cargo test offline_end_to_end -- --ignored --nocapture
    #[test]
    #[ignore]
    fn offline_end_to_end() {
        let root = std::env::temp_dir().join("qt-offline-test");
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        for (from, to) in [("en", "vi"), ("vi", "en")] {
            if !installed(&root, from, to) {
                runtime.block_on(download(&model_dir(&root, from, to), from, to, |_| {})).unwrap();
            }
        }
        let cases = [
            ("The weather is beautiful today. Let's go for a walk in the park.", "auto", "vi"),
            ("Tôi đang học lập trình để xây dựng phần mềm dịch.", "vi", "en"),
            ("book", "en", "vi"),
        ];
        // A word outside the bundled list is refused, so an online engine can take over.
        assert!(translate(&root, "qzxv", "en", "vi").is_err());
        for (text, from, to) in cases {
            let started = std::time::Instant::now();
            let result = translate(&root, text, from, to).unwrap();
            println!("[{} ms] {} -> {}", started.elapsed().as_millis(), text, result.text);
            assert!(!result.text.trim().is_empty());
        }
    }
}
