//! System audio live captions on macOS 13+: ScreenCaptureKit audio stream
//! fed directly into Apple's Speech framework (`SFSpeechRecognizer`).

use super::*;
use block2::RcBlock;
use objc2::runtime::{AnyClass, ClassBuilder, Sel};
use parking_lot::Mutex;
use std::sync::{OnceLock, mpsc};

const SC_STREAM_OUTPUT_TYPE_AUDIO: isize = 1;
const TASK_ROTATE_AFTER: Duration = Duration::from_secs(48);
const COMMITTED_MAX_CHARS: usize = 600;

#[repr(C)]
#[derive(Clone, Copy)]
struct CMTime {
    value: i64,
    timescale: i32,
    flags: u32,
    epoch: i64,
}

unsafe impl Encode for CMTime {
    const ENCODING: Encoding = Encoding::Struct(
        "CMTime",
        &[Encoding::LongLong, Encoding::Int, Encoding::UInt, Encoding::LongLong],
    );
}

#[repr(C)]
struct OpaqueCMSampleBuffer {
    _private: [u8; 0],
}

unsafe impl RefEncode for OpaqueCMSampleBuffer {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("opaqueCMSampleBuffer", &[]));
}

#[link(name = "CoreMedia", kind = "framework")]
unsafe extern "C" {
    fn CMSampleBufferIsValid(sbuf: *mut OpaqueCMSampleBuffer) -> u8;
    fn CMSampleBufferDataIsReady(sbuf: *mut OpaqueCMSampleBuffer) -> u8;
}

unsafe extern "C" {
    fn dlopen(path: *const c_char, mode: i32) -> *mut c_void;
}

fn available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| unsafe {
        let sc = !dlopen(c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit".as_ptr(), 1).is_null();
        let sp = !dlopen(c"/System/Library/Frameworks/Speech.framework/Speech".as_ptr(), 1).is_null();
        let req_cls = AnyClass::get(c"SFSpeechAudioBufferRecognitionRequest");
        let supports_audio_cap = AnyClass::get(c"SCStreamConfiguration")
            .is_some_and(|c| msg_send![c, instancesRespondToSelector: sel!(setCapturesAudio:)]);
        let supports_sample_buf = req_cls
            .is_some_and(|c| msg_send![c, instancesRespondToSelector: sel!(appendAudioSampleBuffer:)]);
        sc && sp
            && supports_audio_cap
            && supports_sample_buf
            && AnyClass::get(c"SCShareableContent").is_some()
            && AnyClass::get(c"SCContentFilter").is_some()
            && AnyClass::get(c"SCStream").is_some()
            && AnyClass::get(c"SFSpeechRecognizer").is_some()
    })
}

fn normalize_locale(raw: &str) -> String {
    raw.trim().replace('_', "-")
}

unsafe fn nsstring_to_string(ns: *mut AnyObject) -> String {
    if ns.is_null() {
        return String::new();
    }
    let utf8: *const c_char = msg_send![ns, UTF8String];
    if utf8.is_null() {
        String::new()
    } else {
        CStr::from_ptr(utf8).to_string_lossy().into_owned()
    }
}

unsafe fn nserror_message(error: *mut AnyObject, fallback: &str) -> String {
    if error.is_null() {
        return fallback.into();
    }
    let desc: *mut AnyObject = msg_send![error, localizedDescription];
    let text = nsstring_to_string(desc);
    if text.is_empty() {
        let code: isize = msg_send![error, code];
        format!("{fallback} ({code})")
    } else {
        text
    }
}

unsafe fn has_speech_usage_description() -> bool {
    let bundle: *mut AnyObject = msg_send![class!(NSBundle), mainBundle];
    if bundle.is_null() {
        return false;
    }
    let key = CFString::new("NSSpeechRecognitionUsageDescription");
    let value: *mut AnyObject = msg_send![bundle, objectForInfoDictionaryKey: key.as_concrete_TypeRef() as *mut AnyObject];
    !value.is_null()
}

struct Obj(usize);
impl Drop for Obj {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe {
                let _: () = msg_send![self.0 as *mut AnyObject, release];
            }
        }
    }
}

fn retain_obj(ptr: *mut AnyObject) -> Obj {
    if !ptr.is_null() {
        unsafe {
            let _: *mut AnyObject = msg_send![ptr, retain];
        }
    }
    Obj(ptr as usize)
}

struct LiveSession {
    session_gen: u64,
    stream: Obj,
    _output: Obj,
    recognizer: Obj,
    request: Obj,
    task: Obj,
    task_started: Instant,
    committed: String,
    current: String,
    rect: Rect,
}

static LANGUAGE: Mutex<String> = Mutex::new(String::new());
static ERROR: Mutex<Option<(u64, String)>> = Mutex::new(None);
static STATE: Mutex<Option<LiveSession>> = Mutex::new(None);

fn append_committed(committed: &mut String, piece: &str) {
    let piece = piece.trim();
    if piece.is_empty() {
        return;
    }
    if !committed.is_empty() {
        committed.push(' ');
    }
    committed.push_str(piece);
    if committed.chars().count() > COMMITTED_MAX_CHARS {
        let skip = committed.chars().count() - COMMITTED_MAX_CHARS;
        let tail: String = committed.chars().skip(skip).collect();
        if let Some(pos) = tail.find(' ') {
            *committed = tail[pos + 1..].to_string();
        } else {
            *committed = tail;
        }
    }
}

fn combine_transcript(committed: &str, current: &str) -> String {
    let (a, b) = (committed.trim(), current.trim());
    match (a.is_empty(), b.is_empty()) {
        (true, true) => String::new(),
        (false, true) => a.to_string(),
        (true, false) => b.to_string(),
        (false, false) => format!("{a} {b}"),
    }
}

unsafe fn start_recognition_task(recognizer: *mut AnyObject, session_gen: u64) -> Option<(Obj, Obj)> {
    let req_cls = AnyClass::get(c"SFSpeechAudioBufferRecognitionRequest")?;
    let request_ptr: *mut AnyObject = msg_send![req_cls, new];
    if request_ptr.is_null() {
        return None;
    }
    let request = Obj(request_ptr as usize);
    let _: () = msg_send![request_ptr, setShouldReportPartialResults: true];
    let adds_punct: bool = msg_send![request_ptr, respondsToSelector: sel!(setAddsPunctuation:)];
    if adds_punct {
        let _: () = msg_send![request_ptr, setAddsPunctuation: true];
    }
    let supports_on_device: bool = msg_send![recognizer, respondsToSelector: sel!(supportsOnDeviceRecognition)]
        && msg_send![recognizer, supportsOnDeviceRecognition];
    if supports_on_device {
        let can_set: bool = msg_send![request_ptr, respondsToSelector: sel!(setRequiresOnDeviceRecognition:)];
        if can_set {
            let _: () = msg_send![request_ptr, setRequiresOnDeviceRecognition: true];
        }
    }

    let task_slot = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let task_slot_cb = task_slot.clone();
    let handler = RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
        let my_task = task_slot_cb.load(std::sync::atomic::Ordering::Acquire);
        let old_task = {
            let mut guard = STATE.lock();
            let Some(session) = guard.as_mut() else { return };

            if session.session_gen != session_gen || session.task.0 != my_task {
                return;
            }
            if !result.is_null() {
                let best: *mut AnyObject = msg_send![result, bestTranscription];
                let formatted: *mut AnyObject = if best.is_null() { ptr::null_mut() } else { msg_send![best, formattedString] };
                let text = nsstring_to_string(formatted);
                let is_final: bool = msg_send![result, isFinal];
                if is_final {
                    append_committed(&mut session.committed, &text);
                    session.current.clear();
                    Some(std::mem::replace(&mut session.task, Obj(0)))
                } else {
                    session.current = text;
                    None
                }
            } else if !error.is_null() {
                let piece = std::mem::take(&mut session.current);
                append_committed(&mut session.committed, &piece);
                Some(std::mem::replace(&mut session.task, Obj(0)))
            } else {
                None
            }
        };
        drop(old_task);
    });

    let task_ptr: *mut AnyObject = msg_send![recognizer, recognitionTaskWithRequest: request_ptr, resultHandler: &*handler];
    if task_ptr.is_null() {
        return None;
    }
    let task = retain_obj(task_ptr);
    task_slot.store(task.0, std::sync::atomic::Ordering::Release);
    Some((request, task))
}

unsafe extern "C-unwind" fn did_output(
    _this: *mut AnyObject,
    _sel: Sel,
    _stream: *mut AnyObject,
    sample_buffer: *mut OpaqueCMSampleBuffer,
    output_type: isize,
) {
    if output_type != SC_STREAM_OUTPUT_TYPE_AUDIO || sample_buffer.is_null() {
        return;
    }
    if CMSampleBufferIsValid(sample_buffer) == 0 || CMSampleBufferDataIsReady(sample_buffer) == 0 {
        return;
    }
    autoreleasepool(|_| {
        let (retired_req, retired_task) = {
            let mut guard = STATE.lock();
            let Some(session) = guard.as_mut() else { return };
            if session.stream.0 != _stream as usize { return; }
            let mut retired = (Obj(0), Obj(0));
            if session.task.0 == 0 || session.task_started.elapsed() >= TASK_ROTATE_AFTER {
                let piece = std::mem::take(&mut session.current);
                append_committed(&mut session.committed, &piece);
                let old_req = std::mem::replace(&mut session.request, Obj(0));
                let old_task = std::mem::replace(&mut session.task, Obj(0));
                retired = (old_req, old_task);
                if let Some((request, task)) = start_recognition_task(session.recognizer.0 as *mut AnyObject, session.session_gen) {
                    session.request = request;
                    session.task = task;
                    session.task_started = Instant::now();
                }
            }
            if session.request.0 != 0 {
                let _: () = msg_send![session.request.0 as *mut AnyObject, appendAudioSampleBuffer: sample_buffer];
            }
            retired
        };
        if retired_req.0 != 0 {
            let _: () = msg_send![retired_req.0 as *mut AnyObject, endAudio];
        }
        if retired_task.0 != 0 {
            let _: () = msg_send![retired_task.0 as *mut AnyObject, finish];
        }
        drop(retired_req);
        drop(retired_task);
    });
}

unsafe extern "C-unwind" fn did_stop(
    _this: *mut AnyObject,
    _sel: Sel,
    _stream: *mut AnyObject,
    error: *mut AnyObject,
) {
    let retired = {
        let mut guard = STATE.lock();
        if !guard.as_ref().is_some_and(|session| session.stream.0 == _stream as usize) { return; }
        let session = guard.take().unwrap();
        let message = nserror_message(error, crate::i18n::text("Đã dừng thu âm thanh hệ thống", "System audio capture stopped"));
        *ERROR.lock() = Some((session.session_gen, message));
        session
    };
    // Dispose outside STATE; Speech cancellation may call back into STATE.
    std::thread::spawn(move || dispose(retired));
}

fn output_class() -> Option<&'static AnyClass> {
    static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
    *CLASS.get_or_init(|| {
        let mut builder = ClassBuilder::new(c"SwipelateAudioOutput", class!(NSObject))?;
        unsafe {
            builder.add_method(
                sel!(stream:didOutputSampleBuffer:ofType:),
                did_output as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut OpaqueCMSampleBuffer, isize),
            );
            builder.add_method(
                sel!(stream:didStopWithError:),
                did_stop as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject),
            );
        }
        Some(builder.register())
    })
}

pub(super) fn speech_authorized() -> bool {
    if !available() {
        return false;
    }
    autoreleasepool(|_| unsafe {
        let Some(cls) = AnyClass::get(c"SFSpeechRecognizer") else {
            return false;
        };
        let status: isize = msg_send![cls, authorizationStatus];
        status == 3
    })
}

fn ensure_speech_permission() -> anyhow::Result<()> {
    unsafe {
        let cls = AnyClass::get(c"SFSpeechRecognizer").ok_or_else(|| anyhow::anyhow!("{}", crate::ui_format!("Thiếu Speech.framework", "Speech.framework is missing")))?;
        let status: isize = msg_send![cls, authorizationStatus];
        // 3 = Authorized, 0 = NotDetermined
        let final_status = if status == 0 {
            let (tx, rx) = mpsc::sync_channel(1);
            let block = RcBlock::new(move |s: isize| {
                let _ = tx.send(s);
            });
            let _: () = msg_send![cls, requestAuthorization: &*block];
            rx.recv_timeout(Duration::from_secs(60))
                .map_err(|_| anyhow::anyhow!("{}", crate::ui_format!("Hết thời gian chờ cấp quyền Nhận dạng giọng nói", "Speech Recognition permission request timed out")))?
        } else {
            status
        };
        anyhow::ensure!(
            final_status == 3,
            "{}", crate::ui_format!("Hãy cấp quyền Nhận dạng giọng nói (Speech Recognition) cho Swipelate trong System Settings → Privacy & Security", "Allow Speech Recognition for Swipelate in System Settings → Privacy & Security"
        ));
        Ok(())
    }
}

pub(super) fn caption_languages() -> (String, Vec<String>) {
    if !available() {
        return (String::new(), Vec::new());
    }
    autoreleasepool(|_| unsafe {
        let Some(cls) = AnyClass::get(c"SFSpeechRecognizer") else {
            return (String::new(), Vec::new());
        };
        let locales: *mut AnyObject = msg_send![cls, supportedLocales];
        let mut supported = Vec::new();
        if !locales.is_null() {
            let objects: *mut AnyObject = msg_send![locales, allObjects];
            let count: usize = if objects.is_null() { 0 } else { msg_send![objects, count] };
            for i in 0..count {
                let loc: *mut AnyObject = msg_send![objects, objectAtIndex: i];
                let id_ns: *mut AnyObject = msg_send![loc, localeIdentifier];
                let id = normalize_locale(&nsstring_to_string(id_ns));
                if !id.is_empty() {
                    supported.push(id);
                }
            }
        }
        supported.sort();
        supported.dedup();

        let chosen = LANGUAGE.lock().clone();
        let current = if !chosen.is_empty() {
            chosen
        } else {
            let sys: *mut AnyObject = msg_send![class!(NSLocale), currentLocale];
            let id_ns: *mut AnyObject = if sys.is_null() { ptr::null_mut() } else { msg_send![sys, localeIdentifier] };
            let id = normalize_locale(&nsstring_to_string(id_ns));
            if supported.iter().any(|s| s == &id) {
                id
            } else {
                "en-US".to_string()
            }
        };
        (current, supported)
    })
}

pub(super) fn set_caption_language(language: &str) -> bool {
    *LANGUAGE.lock() = normalize_locale(language);
    false
}

pub(super) fn start(session_gen: u64) -> anyhow::Result<bool> {
    anyhow::ensure!(available(), "{}", crate::ui_format!("Dịch theo tiếng trên macOS cần macOS 13 trở lên", "Audio translation requires macOS 13 or later"));
    unsafe {
        anyhow::ensure!(
            has_speech_usage_description(),
            "{}", crate::ui_format!("Cần chạy Swipelate từ gói ứng dụng (.app) để dùng nhận dạng giọng nói", "Run Swipelate from its application bundle (.app) to use speech recognition"
        ));
    }
    super::screen_access()?;
    ensure_speech_permission()?;

    close();
    *ERROR.lock() = None;

    let (current_lang, _) = caption_languages();
    autoreleasepool(|_| unsafe {
        let locale_id = CFString::new(if current_lang.is_empty() { "en-US" } else { &current_lang });
        let locale: *mut AnyObject = msg_send![class!(NSLocale), localeWithLocaleIdentifier: locale_id.as_concrete_TypeRef() as *mut AnyObject];
        let sp_cls = AnyClass::get(c"SFSpeechRecognizer").unwrap();
        let alloc: *mut AnyObject = msg_send![sp_cls, alloc];
        let recognizer_ptr: *mut AnyObject = if !locale.is_null() {
            msg_send![alloc, initWithLocale: locale]
        } else {
            msg_send![alloc, init]
        };
        anyhow::ensure!(!recognizer_ptr.is_null(), "{}", crate::ui_format!("Không khởi tạo được bộ nhận dạng giọng nói cho {current_lang}", "Could not initialize speech recognition for {current_lang}"));
        let recognizer = Obj(recognizer_ptr as usize);
        let ready: bool = msg_send![recognizer_ptr, isAvailable];
        anyhow::ensure!(ready, "{}", crate::ui_format!("Bộ nhận dạng giọng nói hiện chưa sẵn sàng (kiểm tra kết nối mạng hoặc ngôn ngữ đã chọn)", "Speech recognition is unavailable (check the connection or selected language)"));

        let queue: *mut AnyObject = msg_send![class!(NSOperationQueue), new];
        if !queue.is_null() {
            let _: () = msg_send![queue, setMaxConcurrentOperationCount: 1isize];
            let _: () = msg_send![recognizer_ptr, setQueue: queue];
            let _: () = msg_send![queue, release];
        }

        // Fetch shareable content to build an SCContentFilter for system audio.
        let (tx, rx) = mpsc::sync_channel(1);
        let completed = RcBlock::new(move |content: *mut AnyObject, error: *mut AnyObject| {
            let result = if content.is_null() {
                Err(nserror_message(error, crate::i18n::text("ScreenCaptureKit không lấy được danh sách màn hình", "ScreenCaptureKit could not list displays")))
            } else {
                Ok(retain_obj(content))
            };
            let _ = tx.send(result);
        });
        let shareable = AnyClass::get(c"SCShareableContent").unwrap();
        let _: () = msg_send![shareable, getShareableContentExcludingDesktopWindows: false, onScreenWindowsOnly: true, completionHandler: &*completed];
        let content = rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| anyhow::anyhow!("{}", crate::ui_format!("ScreenCaptureKit: quá hạn lấy danh sách màn hình", "ScreenCaptureKit: timed out listing displays")))?
            .map_err(anyhow::Error::msg)?;
        let content_ptr = content.0 as *mut AnyObject;
        let displays: *mut AnyObject = msg_send![content_ptr, displays];
        let count: usize = if displays.is_null() { 0 } else { msg_send![displays, count] };
        anyhow::ensure!(count > 0, "{}", crate::ui_format!("Không tìm thấy màn hình để thu âm thanh hệ thống", "No display was found for system audio capture"));
        let (cx, cy) = super::cursor_pos();
        let mut display: *mut AnyObject = msg_send![displays, objectAtIndex: 0usize];
        let mut frame: VisionRect = msg_send![display, frame];
        for i in 0..count {
            let cand: *mut AnyObject = msg_send![displays, objectAtIndex: i];
            let f: VisionRect = msg_send![cand, frame];
            if (cx as f64) >= f.x && (cx as f64) < f.x + f.width && (cy as f64) >= f.y && (cy as f64) < f.y + f.height {
                display = cand;
                frame = f;
                break;
            }
        }

        let mut excluded = Vec::new();
        let applications: *mut AnyObject = msg_send![content_ptr, applications];
        let app_count: usize = if applications.is_null() { 0 } else { msg_send![applications, count] };
        for i in 0..app_count {
            let app_obj: *mut AnyObject = msg_send![applications, objectAtIndex: i];
            let pid: i32 = msg_send![app_obj, processID];
            if pid as u32 == std::process::id() {
                excluded.push(CFType::wrap_under_get_rule(app_obj as CFTypeRef));
            }
        }
        let excluded_cf = CFArray::from_CFTypes(&excluded);
        let empty: *mut AnyObject = msg_send![class!(NSArray), array];
        let filter_alloc: *mut AnyObject = msg_send![AnyClass::get(c"SCContentFilter").unwrap(), alloc];
        let filter_ptr: *mut AnyObject = msg_send![filter_alloc, initWithDisplay: display, excludingApplications: excluded_cf.as_concrete_TypeRef() as *mut AnyObject, exceptingWindows: empty];
        anyhow::ensure!(!filter_ptr.is_null(), "{}", crate::ui_format!("Không tạo được SCContentFilter", "Could not create SCContentFilter"));
        let filter = Obj(filter_ptr as usize);

        let config_ptr: *mut AnyObject = msg_send![AnyClass::get(c"SCStreamConfiguration").unwrap(), new];
        anyhow::ensure!(!config_ptr.is_null(), "{}", crate::ui_format!("Không tạo được SCStreamConfiguration", "Could not create SCStreamConfiguration"));
        let config = Obj(config_ptr as usize);
        let _: () = msg_send![config_ptr, setCapturesAudio: true];
        let excl_audio: bool = msg_send![config_ptr, respondsToSelector: sel!(setExcludesCurrentProcessAudio:)];
        if excl_audio {
            let _: () = msg_send![config_ptr, setExcludesCurrentProcessAudio: true];
        }
        let _: () = msg_send![config_ptr, setSampleRate: 48000isize];
        let _: () = msg_send![config_ptr, setChannelCount: 1isize];
        let _: () = msg_send![config_ptr, setWidth: 2usize];
        let _: () = msg_send![config_ptr, setHeight: 2usize];
        let interval = CMTime { value: 5, timescale: 1, flags: 1, epoch: 0 };
        let _: () = msg_send![config_ptr, setMinimumFrameInterval: interval];
        let _: () = msg_send![config_ptr, setQueueDepth: 3isize];

        let out_cls = output_class().ok_or_else(|| anyhow::anyhow!("{}", crate::ui_format!("Không tạo được lớp nhận âm thanh", "Could not create the audio receiver class")))?;
        let output_ptr: *mut AnyObject = msg_send![out_cls, new];
        let output = Obj(output_ptr as usize);

        let stream_alloc: *mut AnyObject = msg_send![AnyClass::get(c"SCStream").unwrap(), alloc];
        let stream_ptr: *mut AnyObject = msg_send![stream_alloc, initWithFilter: filter.0 as *mut AnyObject, configuration: config.0 as *mut AnyObject, delegate: output_ptr];
        anyhow::ensure!(!stream_ptr.is_null(), "{}", crate::ui_format!("Không khởi tạo được SCStream", "Could not initialize SCStream"));
        let stream = Obj(stream_ptr as usize);

        let mut add_err: *mut AnyObject = ptr::null_mut();
        let added: bool = msg_send![stream_ptr, addStreamOutput: output_ptr, type: SC_STREAM_OUTPUT_TYPE_AUDIO, sampleHandlerQueue: ptr::null_mut::<AnyObject>(), error: &mut add_err];
        if !added {
            anyhow::bail!("{}", nserror_message(add_err, crate::i18n::text("Không gắn được đầu ra âm thanh SCStream", "Could not attach SCStream audio output")));
        }

        // Compute a bottom-centered subtitle anchor matching Windows `listen_hide_captions`.
        let disp_left = frame.x.round() as i32;
        let disp_top = frame.y.round() as i32;
        let disp_w = frame.width.round() as i32;
        let disp_h = frame.height.round() as i32;
        let inset = disp_w * 15 / 100;
        let sub_top = disp_top + disp_h - disp_h * 18 / 100 + 96 + 6;
        let rect = Rect {
            left: disp_left + inset,
            top: sub_top,
            right: disp_left + disp_w - inset,
            bottom: sub_top + 1,
        };

        let (request, task) = start_recognition_task(recognizer_ptr, session_gen)
            .ok_or_else(|| anyhow::anyhow!("{}", crate::ui_format!("Không tạo được phiên nhận dạng giọng nói", "Could not create a speech recognition session")))?;

        *STATE.lock() = Some(LiveSession {
            session_gen,
            stream,
            _output: output,
            recognizer,
            request,
            task,
            task_started: Instant::now(),
            committed: String::new(),
            current: String::new(),
            rect,
        });

        let (tx, rx) = mpsc::sync_channel(1);
        let started_block = RcBlock::new(move |error: *mut AnyObject| {
            let res = if error.is_null() {
                Ok(())
            } else {
                Err(nserror_message(error, crate::i18n::text("Không bắt đầu được thu âm thanh hệ thống", "Could not start system audio capture")))
            };
            let _ = tx.send(res);
        });
        let _: () = msg_send![stream_ptr, startCaptureWithCompletionHandler: &*started_block];
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(true),
            Ok(Err(msg)) => {
                close_owned(session_gen);
                anyhow::bail!("{msg}");
            }
            Err(_) => {
                close_owned(session_gen);
                anyhow::bail!("{}", crate::ui_format!("ScreenCaptureKit: quá hạn bật thu âm thanh", "ScreenCaptureKit: starting audio capture timed out"));
            }
        }
    })
}

pub(super) fn live_captions() -> Option<super::super::Caption> {
    let guard = STATE.lock();
    let session = guard.as_ref()?;
    let text = combine_transcript(&session.committed, &session.current);
    Some(super::super::Caption { text, rect: session.rect })
}

pub(super) fn take_error(generation: u64) -> Option<String> {
    let mut error = ERROR.lock();
    if error.as_ref().is_some_and(|(owner, _)| *owner == generation) {
        error.take().map(|(_, message)| message)
    } else { None }
}

pub(super) fn close_owned(generation: u64) {
    let session = {
        let mut state = STATE.lock();
        if !state.as_ref().is_some_and(|s| s.session_gen == generation) { return; }
        state.take()
    };
    if let Some(session) = session { dispose(session); }
}

pub(super) fn close() {
    let session = STATE.lock().take();
    if let Some(session) = session { dispose(session); }
}

fn dispose(session: LiveSession) {
    autoreleasepool(|_| unsafe {
        if session.request.0 != 0 {
            let _: () = msg_send![session.request.0 as *mut AnyObject, endAudio];
        }
        if session.task.0 != 0 {
            let _: () = msg_send![session.task.0 as *mut AnyObject, cancel];
        }
        if session.stream.0 != 0 {
            let _: () = msg_send![session.stream.0 as *mut AnyObject, stopCaptureWithCompletionHandler: ptr::null_mut::<AnyObject>()];
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_apple_locales() {
        assert_eq!(normalize_locale("en_US"), "en-US");
        assert_eq!(normalize_locale(" vi_VN "), "vi-VN");
    }

    #[test]
    fn combines_committed_and_current_transcript() {
        assert_eq!(combine_transcript("", ""), "");
        assert_eq!(combine_transcript("Hello world.", ""), "Hello world.");
        assert_eq!(combine_transcript("", "How are"), "How are");
        assert_eq!(combine_transcript("Hello world.", "How are you"), "Hello world. How are you");
    }

    #[test]
    fn bounds_committed_transcript_length() {
        let mut committed = String::new();
        for _ in 0..40 {
            append_committed(&mut committed, "This is a moderately long test sentence.");
        }
        assert!(committed.chars().count() <= COMMITTED_MAX_CHARS);
        assert!(!committed.starts_with(' '));
    }

    #[test]
    fn registers_audio_output_class() {
        let cls = output_class().expect("SwipelateAudioOutput");
        unsafe {
            let responds_output: bool = msg_send![cls, instancesRespondToSelector: sel!(stream:didOutputSampleBuffer:ofType:)];
            let responds_stop: bool = msg_send![cls, instancesRespondToSelector: sel!(stream:didStopWithError:)];
            assert!(responds_output);
            assert!(responds_stop);
        }
    }

    #[test]
    fn lists_supported_speech_locales() {
        let (current, supported) = caption_languages();
        assert!(!current.is_empty());
        assert!(supported.iter().any(|l| l == "en-US"), "{supported:?}");
        assert!(supported.iter().any(|l| l == "vi-VN"), "{supported:?}");
    }
}
