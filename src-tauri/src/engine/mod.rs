//! Translation engines. `translate` picks the direction, calls the engine the
//! user chose and falls back to the offline model when that fails.

use std::path::Path;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::settings::Settings;

pub mod claude;
pub mod context;
pub mod deepl;
pub mod dictionary;
pub mod google;
pub mod lang;
pub mod layout;
pub mod languagetool;
pub mod ocr_vi;
pub mod offline;
pub mod openai;
pub mod pro;
pub mod rich;
pub mod wordbook;
pub mod writing;

/// One client for HTTP requests, so that a translation reuses the open
/// connection instead of paying for a new TLS handshake every time.
pub(crate) fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            // Preserve the model downloader's connection limit without a total download deadline.
            .connect_timeout(Duration::from_secs(20))
            .pool_idle_timeout(Duration::from_secs(240))
            .build()
            .unwrap_or_default()
    })
}

/// Shared ONNX Runtime environment for all offline translation and OCR sessions.
pub(crate) fn ort_env() -> anyhow::Result<ort::environment::Environment> {
    static ENV: parking_lot::Mutex<Option<ort::environment::Environment>> = parking_lot::Mutex::new(None);
    let mut guard = ENV.lock();
    if let Some(env) = guard.as_ref() {
        return Ok(env.clone());
    }
    let env = ort::init().build().map_err(|e| anyhow::anyhow!("{e}"))?;
    *guard = Some(env.clone());
    Ok(env)
}

/// Seconds since the app started.
pub(crate) fn uptime() -> u64 {
    static START: OnceLock<std::time::Instant> = OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_secs()
}

/// When the connection to Google was last used, in `uptime` seconds, plus one.
static GOOGLE_USED: AtomicU64 = AtomicU64::new(0);

pub(crate) fn google_used() {
    GOOGLE_USED.store(uptime() + 1, Ordering::Relaxed);
}

/// Opens the connection to Google ahead of the translation when it has been
/// idle long enough to have been closed. Call when a translation is likely,
/// e.g. while the selection is still being read.
pub fn warm(settings: &Settings) {
    const IDLE: u64 = 120;
    if settings.engine != "google" {
        return;
    }
    let (now, last) = (uptime() + 1, GOOGLE_USED.load(Ordering::Relaxed));
    if last != 0 && now.saturating_sub(last) < IDLE {
        return;
    }
    google_used();
    tauri::async_runtime::spawn(async {
        // A failed attempt opened nothing: let the next selection try again.
        if http().head(google::HOST).timeout(Duration::from_secs(5)).send().await.is_err() {
            GOOGLE_USED.store(0, Ordering::Relaxed);
        }
    });
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct DictEntry {
    /// Part of speech ("noun", "verb"…), as reported by the engine.
    pub pos: String,
    pub terms: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Run {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct RichTranslation {
    pub source: Vec<Run>,
    pub result: Vec<Run>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Translation {
    pub text: String,
    pub from: String,
    pub to: String,
    pub engine: String,
    /// Pronunciation of the source text, for single words.
    pub phonetic: Option<String>,
    /// Dictionary senses, for single words.
    pub dict: Vec<DictEntry>,
    /// English definitions of a single English word (Free Dictionary API).
    pub definitions: Vec<DictEntry>,
    /// Extra information for the user, e.g. that a fallback engine answered.
    pub note: Option<String>,
    /// The word explained through the sentence it was selected in.
    #[serde(default)]
    pub context: Option<context::Context>,
    /// Inline formatting runs when source had formatting and markers survived cleanly.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rich: Option<RichTranslation>,
}

/// Source and target language for `text` under the user's language pair.
/// Source is "auto" unless the text is recognisably some language.
pub fn direction(settings: &Settings, text: &str) -> (String, String) {
    let guess = lang::guess(text);
    if guess.as_deref() == Some(settings.primary_lang.as_str()) {
        (settings.primary_lang.clone(), settings.secondary_lang.clone())
    } else {
        (guess.unwrap_or_else(|| "auto".into()), settings.primary_lang.clone())
    }
}

pub(crate) async fn run_offline(models: &Path, text: &str, from: &str, to: &str) -> anyhow::Result<Translation> {
    let (models, text, from, to) = (models.to_path_buf(), text.to_string(), from.to_string(), to.to_string());
    tauri::async_runtime::spawn_blocking(move || offline::translate(&models, &text, &from, &to))
        .await
        .map_err(|e| anyhow::anyhow!("offline: {e}"))?
}

async fn run_engine_raw(
    name: &str,
    settings: &Settings,
    models: &Path,
    text: &str,
    from: &str,
    to: &str,
) -> anyhow::Result<Translation> {
    match name {
        "google" => google::translate(text, from, to).await,
        "deepl" => deepl::translate(&settings.deepl_key, text, from, to).await,
        "claude" => claude::translate(&settings.anthropic_key, text, from, to).await,
        "offline" => run_offline(models, text, from, to).await,
        "openai" => {
            openai::translate(&settings.openai_base, &settings.openai_key, &settings.openai_model, text, from, to).await
        }
        other => anyhow::bail!("{}", crate::ui_format!("Engine \"{other}\" chưa được hỗ trợ", "Engine \"{other}\" is not supported")),
    }
}

fn is_free_engine(name: &str) -> bool {
    matches!(name, "google" | "offline")
}

async fn run_engine_with<F, Fut>(name: &str, text: &str, mut translate_fn: F) -> anyhow::Result<Translation>
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<Translation>>,
{
    const MAX_PER_LINE_FALLBACK: usize = 12;

    let mut result = translate_fn(text.to_string()).await?;
    if let Some(restored) = layout::restore(text, &result.text) {
        result.text = restored;
        return Ok(result);
    }
    if !is_free_engine(name) {
        return Ok(result);
    }
    let non_empty = text
        .split('\n')
        .filter(|line| !layout::prefix(line).1.trim().is_empty())
        .count();
    if non_empty == 0 || non_empty > MAX_PER_LINE_FALLBACK {
        return Ok(result);
    }

    let mut lines = Vec::new();
    for line in text.split('\n') {
        let (prefix, body) = layout::prefix(line);
        if body.trim().is_empty() {
            lines.push(line.to_string());
            continue;
        }
        let Ok(translated) = translate_fn(body.trim().to_string()).await else {
            return Ok(result);
        };
        let trailing = &line[line.trim_end_matches([' ', '\t']).len()..];
        let joined = translated.text.split_whitespace().collect::<Vec<_>>().join(" ");
        if joined.is_empty() {
            return Ok(result);
        }
        lines.push(format!("{prefix}{joined}{trailing}"));
    }
    result.text = lines.join("\n");
    Ok(result)
}

async fn run_engine(name: &str, settings: &Settings, models: &Path, text: &str, from: &str, to: &str) -> anyhow::Result<Translation> {
    run_engine_with(name, text, |chunk| async move {
        run_engine_raw(name, settings, models, &chunk, from, to).await
    })
    .await
}

/// Translates, then adds English definitions for a single English word.
pub async fn translate(settings: &Settings, models: &Path, text: &str) -> anyhow::Result<Translation> {
    let mut translation = translate_text(settings, models, text).await?;
    define(settings, text, &mut translation).await;
    Ok(translation)
}

/// Whether `define` has anything to look up for this translation.
pub fn wants_definitions(settings: &Settings, text: &str, translation: &Translation) -> bool {
    settings.english_definitions && translation.from == "en" && lang::is_single_word(text)
}

/// Adds English definitions for a single English word. Slower than the
/// translation itself, so the popup shows the translation first.
pub async fn define(settings: &Settings, text: &str, translation: &mut Translation) {
    if wants_definitions(settings, text, translation) && translation.from == "en" && lang::is_single_word(text) {
        // Oxford when the user has credentials, the free dictionary otherwise.
        let has_oxford = !settings.oxford_app_id.trim().is_empty() && !settings.oxford_app_key.trim().is_empty();
        let mut found = Err(anyhow::anyhow!("no oxford credentials"));
        if has_oxford {
            found = dictionary::lookup_oxford(&settings.oxford_app_id, &settings.oxford_app_key, text).await;
        }
        if found.is_err() {
            found = dictionary::lookup(text).await;
        }
        if let Ok(found) = found {
            translation.definitions = found.definitions;
            if translation.phonetic.is_none() {
                translation.phonetic = found.phonetic;
            }
        }
    }
}

async fn run_primary_with<F, Fut>(
    secondary_lang: &str,
    from: &mut String,
    to: &mut String,
    mut call: F,
) -> anyhow::Result<Translation>
where
    F: FnMut(String, String) -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<Translation>>,
{
    let mut result = call(from.clone(), to.clone()).await?;
    // Text that is already in the primary language but was not recognised
    // locally (e.g. Vietnamese typed without diacritics): flip the direction.
    if result.from == *to && *to != secondary_lang {
        *from = to.clone();
        *to = secondary_lang.to_string();
        result = call(from.clone(), to.clone()).await?;
    }
    Ok(result)
}

async fn run_fallbacks(
    settings: &Settings,
    models: &Path,
    text: &str,
    from: &str,
    to: &str,
    first_error: anyhow::Error,
) -> anyhow::Result<Translation> {
    if !settings.fallback_offline {
        return Err(first_error);
    }
    crate::log(format!("engine {} failed: {}", settings.engine, crate::safe_error(first_error.as_ref())));
    for name in fallbacks(settings) {
        if let Ok(mut translation) = run_engine(name, settings, models, text, from, to).await {
            translation.note = Some(crate::i18n::text("Nguồn dịch chính không dịch được; đã dùng nguồn dự phòng.", "The primary translation engine failed; a fallback was used.").to_string());
            return Ok(translation);
        }
    }
    // Why the chosen engine failed is the most useful thing to show.
    Err(first_error)
}

/// `models` is the folder that holds the downloaded offline models.
pub async fn translate_text(settings: &Settings, models: &Path, text: &str) -> anyhow::Result<Translation> {
    let (mut from, mut to) = direction(settings, text);
    match run_primary_with(&settings.secondary_lang, &mut from, &mut to, |from, to| async move {
        run_engine(&settings.engine, settings, models, text, &from, &to).await
    })
    .await
    {
        Ok(translation) => Ok(translation),
        Err(first_error) => run_fallbacks(settings, models, text, &from, &to, first_error).await,
    }
}

/// Translates `text`, preserving `source_runs` via neutral inline markers when
/// the active engine supports them; falls back to plain translation on failure.
pub async fn translate_text_rich(
    settings: &Settings,
    models: &Path,
    text: &str,
    source_runs: Option<&[Run]>,
) -> anyhow::Result<Translation> {
    let valid_runs = source_runs.filter(|runs| {
        !runs.is_empty() && rich::joined_text(runs) == text && rich::has_formatting(runs)
    });
    let supports_markers = settings.engine != "offline";
    if !supports_markers || valid_runs.and_then(rich::encode_markers).is_none() {
        return translate_text(settings, models, text).await;
    }
    let (from, to) = direction(settings, text);
    let effective_dir = parking_lot::Mutex::new((from, to));
    let dir_ref = &effective_dir;
    match rich::resolve_marked(
        text,
        valid_runs,
        true,
        |marked| async move {
            let (mut from, mut to) = dir_ref.lock().clone();
            let marked_ref = &marked;
            let res = run_primary_with(&settings.secondary_lang, &mut from, &mut to, |from, to| async move {
                run_engine(&settings.engine, settings, models, marked_ref, &from, &to).await
            })
            .await;
            *dir_ref.lock() = (from, to);
            res
        },
        || translate_text(settings, models, text),
    )
    .await
    {
        Ok(translation) => Ok(translation),
        Err(first_error) => {
            let (from, to) = effective_dir.lock().clone();
            run_fallbacks(settings, models, text, &from, &to, first_error).await
        }
    }
}

/// Engines to try, in order, after the chosen one fails: the on-device model
/// first (no network, no key), then the paid APIs the user has a key for.
pub fn fallbacks(settings: &Settings) -> Vec<&'static str> {
    let mut order = vec!["offline"];
    if !settings.anthropic_key.trim().is_empty() {
        order.push("claude");
    }
    if !settings.deepl_key.trim().is_empty() {
        order.push("deepl");
    }
    if openai::configured(settings) {
        order.push("openai");
    }
    order.push("google");
    order.retain(|name| *name != settings.engine);
    order
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_order_is_offline_then_keyed_apis() {
        let mut settings = Settings::default();
        assert_eq!(fallbacks(&settings), ["offline"]);
        settings.anthropic_key = "k".into();
        assert_eq!(fallbacks(&settings), ["offline", "claude"]);
        settings.engine = "offline".into();
        assert_eq!(fallbacks(&settings), ["claude", "google"]);
    }

    /// Google unreachable (as with no network) must end in an offline
    /// translation. Needs the models from `offline_end_to_end` in the temp dir.
    /// Run with: cargo test falls_back_to_offline -- --ignored --nocapture
    #[test]
    #[ignore]
    fn falls_back_to_offline_when_google_is_unreachable() {
        unsafe { std::env::set_var("QT_GOOGLE_ENDPOINT", "https://unreachable.invalid/translate") };
        let models = std::env::temp_dir().join("qt-offline-test");
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let settings = Settings::default();
        let result = runtime.block_on(translate(&settings, &models, "The weather is beautiful today.")).unwrap();
        println!("{} | {:?}", result.text, result.note);
        assert_eq!(result.engine, "offline");
        assert!(result.note.is_some());

        let no_fallback = Settings { fallback_offline: false, ..Settings::default() };
        assert!(runtime.block_on(translate(&no_fallback, &models, "Hello there.")).is_err());
    }

    /// With the offline engine chosen, the bundled lists answer the words they
    /// know, and a word outside them is
    /// answered by Google instead of the sentence model. Needs a network and
    /// QT_MODELS pointing at a folder with the en-vi model.
    /// Run with: cargo test bare_word_goes_online -- --ignored --nocapture
    #[test]
    #[ignore]
    fn bare_word_goes_online() {
        let models = std::path::PathBuf::from(std::env::var("QT_MODELS").unwrap());
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let settings = Settings { engine: "offline".into(), ..Settings::default() };
        for known in ["institution", "leveraging", "operates"] {
            let found = runtime.block_on(translate_text(&settings, &models, known)).unwrap();
            println!("{known}: {} | {} | {:?} | {:?} | {:?}", found.text, found.engine, found.phonetic, found.note, found.dict);
            assert_eq!(found.engine, "offline");
        }
        let word = runtime.block_on(translate_text(&settings, &models, "serverless")).unwrap();
        println!("{} | {} | {:?}", word.text, word.engine, word.note);
        assert_eq!(word.engine, "google");
        let sentence = runtime.block_on(translate_text(&settings, &models, "A large financial institution operates a data center.")).unwrap();
        println!("{} | {}", sentence.text, sentence.engine);
        assert_eq!(sentence.engine, "offline");
    }

    #[test]
    fn direction_follows_the_language_pair() {
        let settings = Settings::default();
        assert_eq!(direction(&settings, "Hello world"), ("auto".to_string(), "vi".to_string()));
        assert_eq!(direction(&settings, "Xin chào thế giới, tôi đang học"), ("vi".to_string(), "en".to_string()));
        assert_eq!(direction(&settings, "こんにちは"), ("ja".to_string(), "vi".to_string()));
    }

    #[test]
    fn translation_serializes_rich_only_when_present() {
        let plain = Translation { text: "Xin chào".into(), from: "en".into(), to: "vi".into(), engine: "google".into(), ..Default::default() };
        let plain_json = serde_json::to_string(&plain).unwrap();
        assert!(!plain_json.contains("rich"));

        let with_rich = Translation {
            rich: Some(RichTranslation {
                source: vec![Run { text: "Hello".into(), bold: true, italic: false, underline: false }],
                result: vec![Run { text: "Xin chào".into(), bold: true, italic: false, underline: false }],
            }),
            ..plain
        };
        let rich_json = serde_json::to_value(&with_rich).unwrap();
        assert_eq!(rich_json["rich"]["source"][0]["bold"], true);
        assert_eq!(rich_json["rich"]["result"][0]["text"], "Xin chào");
    }

    #[test]
    fn run_engine_fallback_respects_engine_cap_error_and_metadata() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();

        let make_tr = |text: &str, engine: &str, from: &str, note: Option<&str>| Translation {
            text: text.to_string(),
            from: from.to_string(),
            to: "vi".to_string(),
            engine: engine.to_string(),
            phonetic: Some("first-phonetic".to_string()),
            note: note.map(str::to_string),
            ..Default::default()
        };

        // 1. Paid/AI engines (including "pro") never issue extra per-line requests even on line-count mismatch.
        for paid in ["pro", "claude", "deepl", "openai"] {
            let calls = AtomicUsize::new(0);
            let res = rt.block_on(run_engine_with(paid, "  - One\nTwo", |_| {
                let n = calls.fetch_add(1, Ordering::SeqCst);
                async move {
                    if n == 0 {
                        Ok(make_tr("Mot Hai", paid, "en", Some("meta")))
                    } else {
                        panic!("paid engine must not issue extra requests")
                    }
                }
            })).unwrap();
            assert_eq!(calls.load(Ordering::SeqCst), 1);
            assert_eq!(res.text, "Mot Hai");
            assert_eq!(res.engine, paid);
            assert_eq!(res.note.as_deref(), Some("meta"));
        }

        // 2. Free engine caps at 12 non-empty lines: 12 non-empty + blank lines runs per-line and keeps first metadata.
        let twelve = (1..=12).map(|i| format!("  - Line {i}")).collect::<Vec<_>>().join("\n\n");
        let calls_12 = AtomicUsize::new(0);
        let res_12 = rt.block_on(run_engine_with("google", &twelve, |chunk| {
            let n = calls_12.fetch_add(1, Ordering::SeqCst);
            async move {
                if n == 0 {
                    Ok(Translation {
                        text: "collapsed".into(),
                        from: "en".into(),
                        to: "vi".into(),
                        engine: "google".into(),
                        phonetic: Some("keep-me".into()),
                        dict: vec![DictEntry { pos: "n".into(), terms: vec!["t".into()] }],
                        note: Some("first-note".into()),
                        ..Default::default()
                    })
                } else {
                    // Per-line response has different metadata that must not overwrite the first result's metadata.
                    Ok(Translation {
                        text: format!("D\u{00f2}ng {chunk}"),
                        from: "fr".into(),
                        to: "ja".into(),
                        engine: "other".into(),
                        phonetic: Some("wrong".into()),
                        note: Some("wrong-note".into()),
                        ..Default::default()
                    })
                }
            }
        })).unwrap();
        assert_eq!(calls_12.load(Ordering::SeqCst), 13);
        assert_eq!(res_12.from, "en");
        assert_eq!(res_12.to, "vi");
        assert_eq!(res_12.engine, "google");
        assert_eq!(res_12.phonetic.as_deref(), Some("keep-me"));
        assert_eq!(res_12.dict.len(), 1);
        assert_eq!(res_12.note.as_deref(), Some("first-note"));
        assert!(res_12.text.starts_with("  - D\u{00f2}ng Line 1\n\n  - D\u{00f2}ng Line 2"));

        // 3. Free engine with 13 non-empty lines exceeds cap: only 1 request, original full translation kept.
        let thirteen = (1..=13).map(|i| format!("Line {i}")).collect::<Vec<_>>().join("\n");
        let calls_13 = AtomicUsize::new(0);
        let res_13 = rt.block_on(run_engine_with("google", &thirteen, |_| {
            calls_13.fetch_add(1, Ordering::SeqCst);
            async { Ok(make_tr("full translation", "google", "en", Some("orig"))) }
        })).unwrap();
        assert_eq!(calls_13.load(Ordering::SeqCst), 1);
        assert_eq!(res_13.text, "full translation");
        assert_eq!(res_13.note.as_deref(), Some("orig"));

        // 4. Error on a per-line request keeps the original full translation and its metadata.
        let calls_err = AtomicUsize::new(0);
        let res_err = rt.block_on(run_engine_with("google", "First\nSecond\nThird", |_| {
            let n = calls_err.fetch_add(1, Ordering::SeqCst);
            async move {
                match n {
                    0 => Ok(make_tr("Full first translation", "google", "en", Some("keep"))),
                    1 => Ok(make_tr("Dau", "google", "en", None)),
                    _ => anyhow::bail!("network blip"),
                }
            }
        })).unwrap();
        assert_eq!(calls_err.load(Ordering::SeqCst), 3);
        assert_eq!(res_err.text, "Full first translation");
        assert_eq!(res_err.note.as_deref(), Some("keep"));
    }

    #[test]
    fn flipped_direction_persists_when_second_primary_call_fails() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let mut from = "auto".to_string();
        let mut to = "vi".to_string();
        let mut seen = Vec::new();
        let res = rt.block_on(run_primary_with("en", &mut from, &mut to, |f, t| {
            seen.push((f.to_string(), t.to_string()));
            let call_n = seen.len();
            async move {
                if call_n == 1 {
                    Ok(Translation { text: "hom nay".into(), from: "vi".into(), to: "vi".into(), ..Default::default() })
                } else {
                    anyhow::bail!("flipped call failed")
                }
            }
        }));
        assert!(res.is_err());
        assert_eq!(seen, vec![("auto".to_string(), "vi".to_string()), ("vi".to_string(), "en".to_string())]);
        assert_eq!((from.as_str(), to.as_str()), ("vi", "en"));
    }
}
