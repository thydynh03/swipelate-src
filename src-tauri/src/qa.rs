//! Opt-in native smoke-test controls. Compiled out of release builds.
//! Launch with SWIPELATE_QA_DIR pointing to a disposable directory, then send
//! --qa=<action> through the single-instance command line. No keys/user data.
use crate::{AppState, capture, clipboard, platform, popup};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

fn write_json(dir: &Path, name: &str, payload: &serde_json::Value) {
    let path = dir.join(name);
    match serde_json::to_vec_pretty(payload) {
        Ok(bytes) => {
            if let Err(error) = std::fs::write(&path, bytes) {
                crate::log(format!("qa: failed to write {}: {error}", path.display()));
            }
        }
        Err(error) => crate::log(format!("qa: failed to serialize {name}: {error}")),
    }
}

pub fn data_dir() -> Option<PathBuf> {
    std::env::var_os("SWIPELATE_QA_DIR").map(PathBuf::from)
}

pub fn dispatch(app: &AppHandle, args: &[String]) -> bool {
    let Some(dir) = data_dir() else { return false };
    let Some(action) = args.iter().find_map(|a| a.strip_prefix("--qa=")) else { return false };
    match action {
        "live" => capture::toggle_live(app),
        "ocr" => capture::start(app),
        "window" => capture::start_window(app),
        "selection" => popup::translate_selection(app),
        "polish" => popup::polish_selection(app),
        "dictionary" => popup::translate_text(app, "meeting".into(), None),
        "translate" => popup::translate_text(app, "The meeting has been moved to Thursday.".into(), None),
        "clipboard" => clipboard::toggle(app),
        "focus" => {
            if let Some(pid) = args.iter().find_map(|a| a.strip_prefix("--qa-target=")).and_then(|p| p.parse().ok()) {
                platform::activate(pid);
            }
        }
        "stop" => {
            capture::capture_cancel(app.clone());
            popup::hide(app);
            clipboard::clipboard_hide(app.clone());
        }
        "status" => {
            let payload = json!({
                "popup": popup::popup_state(app.clone()),
                "capture_visible": app.get_webview_window("capture").and_then(|w| w.is_visible().ok()),
                "history_count": crate::history::history_list(app.clone()).len(),
                "engine": app.state::<AppState>().settings.read().engine,
            });
            write_json(&dir, "status.json", &payload);
        }
        "probe" | "stress" => {
            let stress = action == "stress";
            let numbers: Vec<i32> = args.iter().find_map(|a| a.strip_prefix("--qa-region="))
                .unwrap_or("8,240,600,90").split(',').filter_map(|n| n.parse().ok()).collect();
            if let [x, y, width, height] = numbers.as_slice() {
                let rect = platform::Rect { left: *x, top: *y, right: x + width, bottom: y + height };
                std::thread::spawn(move || {
                    let start = Instant::now();
                    let mut failures = Vec::new();
                    let mut frames = 0;
                    let mut ocr_checks = 0;
                    let mut sample_seen = false;
                    for index in 0..if stress { 500 } else { 1 } {
                        if platform::fingerprint(rect).is_some() { frames += 1; }
                        else { failures.push(format!("frame {index}: no image")); }
                        if index % 40 == 0 {
                            match platform::ocr_lines(rect, None) {
                                Ok(lines) => {
                                    ocr_checks += 1;
                                    sample_seen |= lines.iter().any(|(_, s)| s.contains("Thursday") || s.contains("attendance"));
                                }
                                Err(error) => failures.push(format!("OCR {index}: {error:#}")),
                            }
                        }
                        if stress { std::thread::sleep(Duration::from_millis(120)); }
                    }
                    let payload = json!({"frames": frames, "ocr_checks": ocr_checks, "sample_seen": sample_seen,
                        "failures": failures, "elapsed_ms": start.elapsed().as_millis()});
                    write_json(&dir, if stress { "stress.json" } else { "probe.json" }, &payload);
                });
            }
        }
        _ => return false,
    }
    true
}
