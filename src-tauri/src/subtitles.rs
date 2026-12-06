//! Subtitle files: every line of an .srt or .vtt file is translated ahead of
//! time and written next to the original, so the player shows the translation
//! with no delay at all.

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::engine;
use crate::settings::Settings;

static OUTPUT_LOCK: Mutex<()> = Mutex::new(());
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Lines sent in one request: enough for the engine to see the conversation,
/// small enough for every engine to accept.
const BATCH_LINES: usize = 40;
const BATCH_CHARS: usize = 1800;
/// Short pause between single-line fallback requests to avoid rate-limiting (429).
const LINE_FALLBACK_DELAY: Duration = Duration::from_millis(150);

#[derive(Debug, PartialEq)]
pub enum Part {
    /// Kept as it is: the WEBVTT header, notes, cues without text.
    Raw(String),
    /// `head` is everything up to and including the timing line.
    Cue { head: String, text: String },
}

/// Removes well-formed inline markup (`<i>`, `</font>`, `{\an8}`, WebVTT cue
/// timestamps `<00:01:02.000>`) on a single line without swallowing plain text
/// after unclosed `<` or `{` (such as `"x < y"`).
fn strip_line_tags(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(c) = rest.chars().next() {
        let next = &rest[c.len_utf8()..];
        if c == '<' {
            let looks_like_tag = next
                .chars()
                .next()
                .is_some_and(|ch| ch.is_ascii_alphabetic() || ch == '/' || ch.is_ascii_digit());
            if looks_like_tag {
                if let Some(end) = next.find('>') {
                    let inside = &next[..end];
                    if !inside.is_empty() && !inside.contains('<') {
                        rest = &next[end + 1..];
                        continue;
                    }
                }
            }
            out.push(c);
            rest = next;
        } else if c == '{' {
            if let Some(end) = next.find('}') {
                let inside = &next[..end];
                if !inside.is_empty() && !inside.contains('{') {
                    rest = &next[end + 1..];
                    continue;
                }
            }
            out.push(c);
            rest = next;
        } else {
            out.push(c);
            rest = next;
        }
    }
    out
}

/// Removes markup such as `<i>` and `{\an8}`, and joins the lines of a cue.
fn plain(lines: &[&str]) -> String {
    lines
        .iter()
        .map(|line| strip_line_tags(line))
        .collect::<Vec<_>>()
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn parse(source: &str) -> Vec<Part> {
    let source = source.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    // A line holding only spaces separates cues like an empty one.
    let lines: Vec<&str> = source.lines().collect();
    lines
        .split(|line| line.trim().is_empty())
        .filter(|block| !block.is_empty())
        .map(|block| block.join("\n"))
        .map(|block| {
            let block = block.as_str();
            let lines: Vec<&str> = block.lines().collect();
            let Some(timing) = lines.iter().position(|line| line.contains("-->")) else {
                return Part::Raw(block.to_string());
            };
            let text = plain(&lines[timing + 1..]);
            if text.is_empty() {
                return Part::Raw(block.to_string());
            }
            Part::Cue { head: lines[..=timing].join("\n"), text }
        })
        .collect()
}

/// The file again, with the text of the n-th cue replaced by `texts[n]`.
pub fn render(parts: &[Part], texts: &[String]) -> String {
    let mut texts = texts.iter();
    let mut out = String::new();
    for part in parts {
        match part {
            Part::Raw(block) => out.push_str(block),
            Part::Cue { head, text } => {
                out.push_str(head);
                out.push('\n');
                out.push_str(texts.next().unwrap_or(text));
            }
        }
        out.push_str("\n\n");
    }
    out
}

/// Consecutive runs of `texts` that fit one request each.
pub fn batches(texts: &[String]) -> Vec<std::ops::Range<usize>> {
    let mut out = Vec::new();
    let (mut start, mut chars) = (0, 0);
    for (index, text) in texts.iter().enumerate() {
        let length = text.chars().count() + 1;
        if index > start && (index - start >= BATCH_LINES || chars + length > BATCH_CHARS) {
            out.push(start..index);
            (start, chars) = (index, 0);
        }
        chars += length;
    }
    if start < texts.len() {
        out.push(start..texts.len());
    }
    out
}

/// Recognized ISO 639-1 / 639-2 subtitle language suffixes so non-language
/// segments like `.sub.` or `.web.` in `movie.sub.srt` are preserved.
const KNOWN_LANG_CODES: &[&str] = &[
    "af", "ar", "ara", "az", "bg", "bn", "ben", "bs", "bul", "ca", "cat", "chi", "cs", "ces",
    "cze", "da", "dan", "de", "deu", "ger", "el", "ell", "gre", "en", "eng", "es", "spa", "et",
    "est", "eu", "fa", "fas", "per", "fi", "fin", "fil", "fr", "fra", "fre", "gl", "he", "heb",
    "hi", "hin", "hr", "hrv", "hu", "hun", "hy", "id", "ind", "is", "isl", "ice", "it", "ita",
    "ja", "jpn", "ka", "kk", "km", "khm", "ko", "kor", "lo", "lao", "lt", "lit", "lv", "lav",
    "mk", "mn", "ms", "msa", "may", "my", "mya", "bur", "nb", "ne", "nl", "nld", "dut", "nn",
    "no", "nor", "pl", "pol", "pt", "por", "ro", "ron", "rum", "ru", "rus", "si", "sk", "slk",
    "sl", "slv", "sq", "sr", "srp", "sv", "swe", "sw", "ta", "tam", "te", "tel", "th", "tha",
    "tl", "tgl", "tr", "tur", "uk", "ukr", "ur", "urd", "uz", "vi", "vie", "zh", "zho",
];

fn is_known_lang_code(code: &str, target_lang: &str) -> bool {
    code.eq_ignore_ascii_case(target_lang)
        || KNOWN_LANG_CODES.iter().any(|known| code.eq_ignore_ascii_case(known))
}

fn validate_subtitle_path(path: &Path) -> anyhow::Result<()> {
    let ok = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("srt") || ext.eq_ignore_ascii_case("vtt"));
    anyhow::ensure!(
        ok,
        "{}",
        crate::ui_format!(
            "Chỉ hỗ trợ file phụ đề .srt hoặc .vtt",
            "Only .srt or .vtt subtitle files are supported"
        )
    );
    Ok(())
}

/// "film.srt" -> "film.vi.srt"; a known language code already in the name is
/// replaced ("film.en.srt" -> "film.vi.srt"), while non-language suffixes like
/// "movie.sub.srt" become "movie.sub.vi.srt".
pub fn output_path(source: &Path, lang: &str) -> PathBuf {
    let extension = source.extension().and_then(|e| e.to_str()).unwrap_or("srt");
    let stem = source.file_stem().and_then(|s| s.to_str()).unwrap_or("subtitles");
    let base = match stem.rsplit_once('.') {
        Some((base, code)) if is_known_lang_code(code, lang) => base,
        _ => stem,
    };
    source.with_file_name(format!("{base}.{lang}.{extension}"))
}

fn normalize_case_for_platform(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

fn normalized_path_key(path: &Path) -> PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return normalize_case_for_platform(&canon);
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        let parent_dir = if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        };
        if let Ok(canon_parent) = std::fs::canonicalize(parent_dir) {
            return normalize_case_for_platform(&canon_parent.join(name));
        }
    }
    normalize_case_for_platform(path)
}

fn same_path(a: &Path, b: &Path) -> bool {
    normalized_path_key(a) == normalized_path_key(b)
}

pub fn ensure_distinct_output(source: &Path, lang: &str) -> anyhow::Result<PathBuf> {
    let output = output_path(source, lang);
    // "film.vi.srt" (or "film.VI.srt" on Windows) would be written over itself.
    anyhow::ensure!(
        !same_path(&output, source),
        "{}",
        crate::ui_format!(
            "File này đã mang tên của bản dịch ({})",
            "This file already has the translated filename ({})",
            lang
        )
    );
    Ok(output)
}

fn indexed_output_path(base: &Path, index: usize) -> PathBuf {
    if index <= 1 {
        return base.to_path_buf();
    }
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("subtitles");
    let file_name = match base.extension().and_then(|e| e.to_str()) {
        Some(ext) => format!("{stem} ({index}).{ext}"),
        None => format!("{stem} ({index})"),
    };
    base.with_file_name(file_name)
}

fn temp_file_for(base: &Path) -> io::Result<(PathBuf, std::fs::File)> {
    let parent = base
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let name = base.file_name().and_then(|n| n.to_str()).unwrap_or("subtitles");
    let pid = std::process::id();
    loop {
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let temp_path = parent.join(format!(".{name}.{pid}.{seq}.tmp"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
        {
            Ok(file) => return Ok((temp_path, file)),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
}

fn write_subtitle_output<F>(
    source: &Path,
    base_output: &Path,
    overwrite: bool,
    mut write_fn: F,
) -> anyhow::Result<PathBuf>
where
    F: FnMut(&mut dyn Write) -> io::Result<()>,
{
    let _guard = OUTPUT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (temp_path, mut temp_file) = temp_file_for(base_output)?;
    let write_res = (|| -> io::Result<()> {
        write_fn(&mut temp_file)?;
        temp_file.flush()?;
        Ok(())
    })();
    drop(temp_file);
    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&temp_path);
        return Err(err.into());
    }

    if overwrite {
        if let Err(err) = std::fs::rename(&temp_path, base_output) {
            let _ = std::fs::remove_file(&temp_path);
            return Err(err.into());
        }
        return Ok(base_output.to_path_buf());
    }

    for index in 1usize..10_000 {
        let candidate = indexed_output_path(base_output, index);
        if same_path(&candidate, source) {
            continue;
        }
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(placeholder) => {
                drop(placeholder);
                if let Err(err) = std::fs::rename(&temp_path, &candidate) {
                    let _ = std::fs::remove_file(&candidate);
                    let _ = std::fs::remove_file(&temp_path);
                    return Err(err.into());
                }
                return Ok(candidate);
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                let _ = std::fs::remove_file(&temp_path);
                return Err(err.into());
            }
        }
    }

    let _ = std::fs::remove_file(&temp_path);
    anyhow::bail!("Could not allocate a unique output subtitle filename")
}

async fn retry_with_backoff<T, F, Fut>(backoffs: &[Duration], mut operation: F) -> anyhow::Result<T>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<T>>,
{
    let mut attempt = 0;
    loop {
        match operation().await {
            Ok(value) => return Ok(value),
            Err(_error) if attempt < backoffs.len() => {
                let wait = backoffs[attempt];
                attempt += 1;
                if !wait.is_zero() {
                    tokio::time::sleep(wait).await;
                }
            }
            Err(error) => return Err(error),
        }
    }
}

async fn translate_lines_with<F, Fut>(lines: &[String], delay: Duration, mut translate_fn: F) -> anyhow::Result<Vec<String>>
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<String>>,
{
    let mut out = Vec::with_capacity(lines.len());
    for (index, line) in lines.iter().enumerate() {
        if index > 0 && !delay.is_zero() {
            tokio::time::sleep(delay).await;
        }
        out.push(translate_fn(line.clone()).await?);
    }
    Ok(out)
}

/// One request for the whole batch, so the engine sees the lines around each
/// line; line by line when it does not answer with as many lines.
async fn translate_batch(settings: &Settings, models: &Path, lines: &[String]) -> anyhow::Result<Vec<String>> {
    let joined = lines.join("\n");
    let whole = retry_with_backoff(&[Duration::from_secs(2), Duration::from_secs(5)], || {
        engine::translate_text(settings, models, &joined)
    })
    .await?;
    let parts: Vec<String> = whole.text.split('\n').map(|part| part.trim().to_string()).collect();
    if parts.len() == lines.len() && parts.iter().all(|part| !part.is_empty()) {
        return Ok(parts);
    }
    translate_lines_with(lines, LINE_FALLBACK_DELAY, |line| async move {
        let translated = retry_with_backoff(&[Duration::from_secs(1)], || {
            engine::translate_text(settings, models, &line)
        })
        .await?;
        Ok(translated.text)
    })
    .await
}

/// Subtitle files are UTF-8 or, from older Windows tools, UTF-16 with a byte order mark.
pub fn decode(bytes: &[u8]) -> String {
    let wide = |order: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = bytes[2..].chunks_exact(2).map(|pair| order([pair[0], pair[1]])).collect();
        String::from_utf16_lossy(&units)
    };
    match bytes {
        [0xff, 0xfe, ..] => wide(u16::from_le_bytes),
        [0xfe, 0xff, ..] => wide(u16::from_be_bytes),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

#[derive(Serialize, Clone)]
struct Progress {
    path: String,
    done: usize,
    total: usize,
}

/// Translates the subtitle file at `path` into the user's language and
/// returns where the translation was written.
pub async fn translate_file(app: &AppHandle, path: &Path) -> anyhow::Result<PathBuf> {
    validate_subtitle_path(path)?;
    let settings = app.state::<crate::AppState>().settings.read().clone();
    let base_output = ensure_distinct_output(path, &settings.primary_lang)?;
    let bytes = tokio::fs::read(path).await?;
    let parts = parse(&decode(&bytes));
    let texts: Vec<String> =
        parts.iter().filter_map(|part| if let Part::Cue { text, .. } = part { Some(text.clone()) } else { None }).collect();
    anyhow::ensure!(!texts.is_empty(), "{}", crate::ui_format!("Không tìm thấy dòng phụ đề nào trong file", "No subtitle lines were found in the file"));

    let models = engine::offline::models_dir(app);
    let shown = path.display().to_string();
    let mut translated: Vec<String> = Vec::with_capacity(texts.len());
    let _ = app.emit("subtitle-progress", Progress { path: shown.clone(), done: 0, total: texts.len() });
    for range in batches(&texts) {
        translated.extend(translate_batch(&settings, &models, &texts[range]).await?);
        let _ = app.emit("subtitle-progress", Progress { path: shown.clone(), done: translated.len(), total: texts.len() });
        // An online service must not take the run for an attack.
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let rendered = render(&parts, &translated);
    let source_path = path.to_path_buf();
    let output = tokio::task::spawn_blocking(move || {
        write_subtitle_output(&source_path, &base_output, false, |writer| {
            writer.write_all(rendered.as_bytes())
        })
    })
    .await??;
    crate::log(format!("subtitles: {} lines -> {}", translated.len(), output.display()));
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "\u{feff}1\r\n00:00:01,000 --> 00:00:03,000\r\n<i>I never said that</i>\r\nto anyone.\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\n{\\an8}Really?\r\n\r\n3\r\n00:00:06,000 --> 00:00:07,000\r\n\r\n";

    #[test]
    fn reads_cues_and_drops_markup() {
        let parts = parse(SAMPLE);
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0], Part::Cue { head: "1\n00:00:01,000 --> 00:00:03,000".into(), text: "I never said that to anyone.".into() });
        assert_eq!(parts[1], Part::Cue { head: "2\n00:00:04,000 --> 00:00:05,000".into(), text: "Really?".into() });
        assert!(matches!(parts[2], Part::Raw(_)));
    }

    #[test]
    fn writes_the_translation_under_the_same_timing() {
        let parts = parse(SAMPLE);
        let out = render(&parts, &["Tôi chưa từng nói vậy với ai.".to_string(), "Thật sao?".to_string()]);
        assert!(out.starts_with("1\n00:00:01,000 --> 00:00:03,000\nTôi chưa từng nói vậy với ai.\n\n2\n"));
        assert!(out.contains("00:00:04,000 --> 00:00:05,000\nThật sao?\n\n3\n00:00:06,000 --> 00:00:07,000\n\n"));
    }

    #[test]
    fn reads_utf16_and_cues_split_by_blank_looking_lines() {
        let mut bytes = vec![0xff, 0xfe];
        bytes.extend("1\n00:00:01,000 --> 00:00:02,000\nHi\n \n2\n00:00:03,000 --> 00:00:04,000\nBye".encode_utf16().flat_map(u16::to_le_bytes));
        let parts = parse(&decode(&bytes));
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[1], Part::Cue { head: "2\n00:00:03,000 --> 00:00:04,000".into(), text: "Bye".into() });
    }

    #[test]
    fn keeps_the_header_of_a_vtt_file() {
        let parts = parse("WEBVTT\n\n00:01.000 --> 00:02.000\nHello");
        assert_eq!(parts[0], Part::Raw("WEBVTT".into()));
        assert!(render(&parts, &["Xin chào".to_string()]).starts_with("WEBVTT\n\n00:01.000 --> 00:02.000\nXin chào"));
    }

    #[test]
    fn batches_cover_every_line_once() {
        let texts: Vec<String> = (0..95).map(|n| format!("line {n}")).collect();
        let ranges = batches(&texts);
        assert_eq!(ranges, vec![0..40, 40..80, 80..95]);
        let long: Vec<String> = (0..3).map(|_| "x".repeat(1000)).collect();
        assert_eq!(batches(&long), vec![0..1, 1..2, 2..3]);
        assert!(batches(&[]).is_empty());
    }

    #[test]
    fn names_the_output_after_the_language() {
        assert_eq!(output_path(Path::new("a/film.srt"), "vi"), Path::new("a/film.vi.srt"));
        assert_eq!(output_path(Path::new("a/film.en.srt"), "vi"), Path::new("a/film.vi.srt"));
        assert_eq!(output_path(Path::new("a/film.eng.srt"), "vi"), Path::new("a/film.vi.srt"));
        assert_eq!(output_path(Path::new("a/movie.sub.srt"), "vi"), Path::new("a/movie.sub.vi.srt"));
        assert_eq!(output_path(Path::new("a/movie.web.vtt"), "vi"), Path::new("a/movie.web.vi.vtt"));
        assert_eq!(output_path(Path::new("a/film.2019.vtt"), "vi"), Path::new("a/film.2019.vi.vtt"));
    }

    #[test]
    fn preserves_unclosed_angle_and_brace_characters() {
        assert_eq!(plain(&["x < y"]), "x < y");
        assert_eq!(plain(&["if x < y and y > z"]), "if x < y and y > z");
        assert_eq!(plain(&["a < b", "c > d"]), "a < b c > d");
        assert_eq!(plain(&["a <b"]), "a <b");
        assert_eq!(plain(&["a { b"]), "a { b");
        assert_eq!(plain(&["<font color=\"#fff\">Hello</font>"]), "Hello");
        assert_eq!(plain(&["<00:01:02.000>Word"]), "Word");
        assert_eq!(plain(&["{\\an8}Top line"]), "Top line");
    }

    #[test]
    fn validates_subtitle_extensions() {
        assert!(validate_subtitle_path(Path::new("movie.srt")).is_ok());
        assert!(validate_subtitle_path(Path::new("movie.SRT")).is_ok());
        assert!(validate_subtitle_path(Path::new("movie.vtt")).is_ok());
        assert!(validate_subtitle_path(Path::new("movie.txt")).is_err());
        assert!(validate_subtitle_path(Path::new("movie.ass")).is_err());
        assert!(validate_subtitle_path(Path::new("movie")).is_err());
    }

    #[test]
    fn retry_with_backoff_recovers_from_transient_errors() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let mut attempts = 0usize;
        let ok = rt
            .block_on(retry_with_backoff(&[Duration::ZERO, Duration::ZERO], || {
                attempts += 1;
                async move {
                    if attempts < 3 {
                        anyhow::bail!("429 too many requests");
                    }
                    Ok("translated")
                }
            }))
            .unwrap();
        assert_eq!(ok, "translated");
        assert_eq!(attempts, 3);

        let mut fail_attempts = 0usize;
        let err = rt.block_on(retry_with_backoff::<&str, _, _>(&[Duration::ZERO], || {
            fail_attempts += 1;
            async move { anyhow::bail!("still 429") }
        }));
        assert!(err.is_err());
        assert_eq!(fail_attempts, 2);
    }

    #[test]
    fn line_fallback_propagates_errors_and_paces_requests() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let lines = vec!["one".to_string(), "two".to_string(), "three".to_string()];

        let mut seen = Vec::new();
        let err = rt.block_on(translate_lines_with(&lines, Duration::ZERO, |line| {
            seen.push(line.to_string());
            async move {
                if line == "two" {
                    anyhow::bail!("rate limited");
                }
                Ok(format!("vi:{line}"))
            }
        }));
        assert!(err.is_err());
        assert_eq!(seen, vec!["one", "two"]);

        let started = std::time::Instant::now();
        let ok = rt
            .block_on(translate_lines_with(&lines, Duration::from_millis(20), |line| {
                let out = format!("vi:{line}");
                async move { Ok(out) }
            }))
            .unwrap();
        assert_eq!(ok, vec!["vi:one", "vi:two", "vi:three"]);
        assert!(started.elapsed() >= Duration::from_millis(30));
    }

    struct TestDir(PathBuf);

    impl TestDir {
        fn new() -> Self {
            static DIR_SEQ: AtomicU64 = AtomicU64::new(0);
            let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("swipelate-subtitles-test-{}-{seq}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn preserves_existing_manual_translation_when_translating_en() {
        let dir = TestDir::new();
        let source = dir.path().join("film.en.srt");
        let existing_vi = dir.path().join("film.vi.srt");
        std::fs::write(&source, "1\n00:00:01,000 --> 00:00:02,000\nHello\n").unwrap();
        std::fs::write(&existing_vi, "manual edited vi").unwrap();

        let base = ensure_distinct_output(&source, "vi").unwrap();
        let written = write_subtitle_output(&source, &base, false, |w| w.write_all(b"auto vi")).unwrap();

        assert_eq!(written, dir.path().join("film.vi (2).srt"));
        assert_eq!(std::fs::read_to_string(&existing_vi).unwrap(), "manual edited vi");
        assert_eq!(std::fs::read_to_string(&written).unwrap(), "auto vi");
    }

    #[test]
    fn distinct_sources_en_and_fr_do_not_clobber_even_concurrently() {
        let dir = TestDir::new();
        let en = dir.path().join("film.en.srt");
        let fr = dir.path().join("film.fr.srt");
        std::fs::write(&en, "en").unwrap();
        std::fs::write(&fr, "fr").unwrap();

        let base_en = ensure_distinct_output(&en, "vi").unwrap();
        let base_fr = ensure_distinct_output(&fr, "vi").unwrap();

        let (out_en, out_fr) = std::thread::scope(|scope| {
            let h1 = scope.spawn(|| write_subtitle_output(&en, &base_en, false, |w| w.write_all(b"from-en")).unwrap());
            let h2 = scope.spawn(|| write_subtitle_output(&fr, &base_fr, false, |w| w.write_all(b"from-fr")).unwrap());
            (h1.join().unwrap(), h2.join().unwrap())
        });

        assert_ne!(out_en, out_fr);
        assert_eq!(std::fs::read_to_string(&out_en).unwrap(), "from-en");
        assert_eq!(std::fs::read_to_string(&out_fr).unwrap(), "from-fr");
        assert_eq!(
            std::collections::HashSet::from([out_en.clone(), out_fr.clone()]),
            std::collections::HashSet::from([
                dir.path().join("film.vi.srt"),
                dir.path().join("film.vi (2).srt"),
            ])
        );
    }

    #[test]
    fn rejects_case_insensitive_self_overwrite_on_windows() {
        let dir = TestDir::new();
        let source = dir.path().join("film.VI.srt");
        std::fs::write(&source, "original vi content").unwrap();

        let res = ensure_distinct_output(&source, "vi");
        if cfg!(windows) {
            assert!(res.is_err(), "expected film.VI.srt -> film.vi.srt to be rejected on Windows");
        }
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "original vi content");
    }

    #[test]
    fn write_error_leaves_no_truncated_target_or_temp_files() {
        let dir = TestDir::new();
        let source = dir.path().join("film.en.srt");
        let base = dir.path().join("film.vi.srt");
        std::fs::write(&source, "en").unwrap();

        // New target: failed write must leave neither target nor leftover temp file.
        let err = write_subtitle_output(&source, &base, false, |w| {
            w.write_all(b"partial ")?;
            Err(io::Error::other("simulated disk full"))
        });
        assert!(err.is_err());
        assert!(!base.exists());
        let entries: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(entries, vec![std::ffi::OsString::from("film.en.srt")]);

        // Existing target with overwrite=true: failed write must preserve original intact.
        std::fs::write(&base, "intact original").unwrap();
        let err_overwrite = write_subtitle_output(&source, &base, true, |w| {
            w.write_all(b"partial ")?;
            Err(io::Error::other("simulated I/O error"))
        });
        assert!(err_overwrite.is_err());
        assert_eq!(std::fs::read_to_string(&base).unwrap(), "intact original");
        let names: std::collections::HashSet<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            names,
            std::collections::HashSet::from(["film.en.srt".to_string(), "film.vi.srt".to_string()])
        );
    }

    /// A real engine answers a batch with one line per line.
    #[test]
    #[ignore]
    fn a_batch_comes_back_line_for_line() {
        let lines: Vec<String> = ["Where were you last night?", "I told you, I was at home.", "Nobody saw you there.", "Then ask my sister.", "We already did."]
            .iter()
            .map(|line| line.to_string())
            .collect();
        let settings = Settings::default();
        let started = std::time::Instant::now();
        let out = tauri::async_runtime::block_on(translate_batch(&settings, Path::new("."), &lines)).unwrap();
        println!("{:?} {out:?}", started.elapsed());
        assert_eq!(out.len(), lines.len());
        assert!(out.iter().zip(&lines).all(|(translated, line)| translated != line));
    }
}
