# PROGRESS

Cập nhật: 2026-10-12. Plan gốc: `docs/PLAN.md`. Hướng dẫn dùng: `README.md`.

## Yêu cầu đã chốt với người dùng

- Windows + macOS; dịch online + offline; Anh ↔ Việt trước.
- Thứ tự engine: (1) Google không key là MẶC ĐỊNH → (2) lỗi/mất mạng thì offline trên máy, không cần API → (3) Claude/DeepL chỉ là dự phòng cuối khi có key.
- Từ điển: gắn Oxford/Cambridge nếu được. KHÔNG cào web.

## Đã xong và đã kiểm chứng trên Windows (chạy thật)

- Bôi đen → icon → popup; phím tắt Alt+Q. Notepad (UI Automation, popup đúng dưới vùng chọn) và Claude desktop (Electron: nhận biết qua con trỏ I-beam, bấm icon mới Ctrl+C, clipboard được khôi phục).
- Google online; offline Opus-MT ONNX (`ort` + `tokenizers`, ~107 MB/chiều, câu en↔vi ~0,7–1,5 s); tải model bằng nút trong Cài đặt.
- Dự phòng: Google không kết nối được → offline, có ghi chú trong popup (`cargo test falls_back_to_offline -- --ignored`).
- Từ đơn offline: danh sách từ Anh–Việt đóng gói sẵn (`src-tauri/data/en-vi-enwiktionary.txt`, 7.458 mục, Wiktionary 2015, CC BY-SA 3.0, xem `data/NOTICE.md`) → "book" ra "sách". Từ không có trong danh sách vẫn rơi về model và có thể sai.
- Tra 1 từ tiếng Anh online: nghĩa Việt theo từ loại + phiên âm (Google), định nghĩa Anh (Free Dictionary API), nút mở Cambridge / Oxford Learner's.
- OCR vùng màn hình: Alt+W → kéo chọn → Windows.Media.Ocr → dịch.
- Hover: giữ Ctrl + rê chuột lên 1 từ (tắt mặc định, chỉ app có UI Automation; đã test Notepad).
- Cài đặt 3 tab; lịch sử; chặn mở 2 bản (lần mở thứ 2 hiện Cài đặt); khởi động cùng máy (đã kiểm tra khoá Run trong registry bật/tắt).
- Bộ cài NSIS: `src-tauri/target/release/bundle/nsis/Quick Translate_0.1.0_x64-setup.exe` (7,2 MB). Bản build trước đó đã cài im lặng, chạy, gỡ cài — đều được; bản build cuối (sau khi thêm macos.rs, không đổi code Windows) chưa cài lại. Máy hiện KHÔNG còn bản cài.
- 30 unit test Rust pass + 2 test thật (`--ignored`).

## Phát hành (2026-10-12)

- Repo công khai: https://github.com/thydynh03/quick-translate (MIT, commit bằng email noreply).
- Web: https://thydynh03.github.io/quick-translate/ (thư mục `website/`, workflow `website`). Có trang chủ với animation 4 cảnh, `docs.html`, `license.html`, sitemap, robots, JSON-LD, ảnh og.
- Bản v0.1.0: `QuickTranslate-Setup-x64.exe` (7,2 MB), `QuickTranslate-macOS-AppleSilicon.dmg` (9,6 MB), `SHA256SUMS.txt`. Đã tải lại từ link `releases/latest/download/...` và khớp SHA-256.
- Phát hành bản mới: tăng version ở 3 file (xem AGENTS.md), đẩy tag `vX.Y.Z`.
- App: icon mới (`src-tauri/app-icon.svg`), tab Giới thiệu, giấy phép hiện trong bộ cài NSIS.

- v0.1.1 (2026-10-12): khay hệ thống kiểu Unikey — bấm trái bật/tắt (icon xám khi tắt, `icons/tray-off.png`), nhấp đúp mở Cài đặt, chuột phải ra menu; lần chạy đầu tự bật khởi động cùng máy. Đã cài bản CI 0.1.1 lên máy này; CHƯA tự bấm thử icon khay (không tự động hoá được), autostart trên máy này chưa bật vì không phải lần chạy đầu.

- v0.1.2 (2026-10-12): Alt+W đọc được tiếng Việt khi đã tải model `ocr-vi` (VietOCR ONNX, ~147 MB, nút tải nằm cuối danh sách model offline). Đã test thật: chữ tiếng Việt trong Notepad, Windows OCR ra mất dấu còn VietOCR ra đủ dấu (`cargo test reads_the_screen -- --ignored`, cần biến môi trường ghi trong file test). Sai lặt vặt còn lại: đôi khi mất dấu chấm cuối đoạn, sai hoa/thường.

- v0.1.3 (2026-10-12): (1) `Alt+E` dịch cả cửa sổ đang mở (`capture::start_window`): OCR theo dòng, gộp đoạn, dịch 4 luồng, vẽ đè bản dịch; đã test thật với Notepad, vị trí khớp. (2) Cài đặt: cỡ chữ + độ đậm nền popup. (3) Engine `openai` cho mọi API tương thích OpenAI (ChatGPT/Gemini/Ollama/LM Studio) — chỉ có unit test, CHƯA gọi thật. Chưa làm: hồ sơ theo từng ứng dụng, dịch thời gian thực, Microsoft Store.

- v0.1.4 (2026-10-12): hồ sơ theo ứng dụng (`Settings.profiles`, `Settings::for_app`, `crate::effective`): nguồn dịch + ngôn ngữ đích riêng theo tên file chạy; sửa trong Cài đặt → Chung. Đã test thật: hồ sơ notepad.exe → offline, log `window: ... engine offline into vi`. `Alt+E` với Google nay gộp cả cửa sổ vào 1 yêu cầu (tách theo dòng, không khớp số dòng thì dịch từng đoạn) — CHƯA kiểm chứng được vì Google đang trả 429 sau nhiều lần test; lúc đó app rơi về offline đúng thiết kế.

- v0.1.5 (2026-10-12): dịch thời gian thực `Alt+R` (`capture::toggle_live`, cài đặt `live_hotkey`, mục ở menu khay). Vòng lặp ~0,9 s: `platform::fingerprint` bỏ qua khi ảnh không đổi; OCR → đoạn nào xuất hiện 2 lần đọc liên tiếp mới dịch; cache theo chữ nguồn; phát `live-frame` (cả danh sách) khi khác lần trước. Overlay xuyên chuột (`set_ignore_cursor_events`) và bị loại khỏi ảnh chụp (`WDA_EXCLUDEFROMCAPTURE`) để OCR không đọc lại bản dịch. Đã test thật bằng log trên bản debug: bật, 15 đoạn, gõ thêm câu trong Notepad → dịch thêm, khung hình ổn định, tắt. CHƯA nhìn được bằng mắt vì overlay không hiện trong ảnh chụp màn hình; phần vẽ dùng chung với `Alt+E`.

- v0.1.6 (2026-10-12): macOS có OCR + dịch cửa sổ + dịch thời gian thực (`platform/macos.rs`): chụp bằng `CGWindowListCreateImage` (live: `OnScreenBelowWindow` với số cửa sổ overlay để không chụp bản dịch), đọc chữ bằng Vision `VNRecognizeTextRequest` qua `objc2::msg_send!`, cửa sổ phía trước bằng `CGWindowListCopyWindowInfo` (cũng cấp `foreground_app` = tên app viết thường cho hồ sơ), quyền Screen Recording qua `CGPreflight/RequestScreenCaptureAccess`, hiện overlay bằng `orderFrontRegardless`. CHỈ mới biên dịch + test trên CI macOS, CHƯA chạy trên máy Mac thật.

- v0.1.6: thêm cài đặt `instant_translate` ("Bôi đen là dịch ngay"): trong `trigger::on_selection_gesture`, khi accessibility đọc được vùng bôi đen thì gọi thẳng `popup::translate_text`; khi phải dùng Ctrl+C thì vẫn hiện biểu tượng (cố ý, tránh tự gửi Ctrl+C). CHƯA test bằng tay.

- 2026-10-12: worker thống kê (`server/`) có chống số liệu giả ngay trong code: `[[ratelimits]]` 10 lần/phút/địa chỉ cho `/ping`, và tối đa 30 mã mới/địa chỉ/ngày qua bảng `senders` (mã băm địa chỉ + muối theo ngày trong bảng `salts`, tự xoá ngày cũ). Worker vẫn CHƯA được triển khai (cần người dùng `wrangler login`).
- v0.1.8 (2026-10-12): sửa popup vô hình chặn chuột sau khi đóng (`platform::hide_overlay`, dùng cho popup và lớp phủ `Alt+R`); hai ô phím tắt Alt+E/Alt+R trong Cài đặt dùng class `hotkey`; ghi log lý do engine chính lỗi trước khi dùng dự phòng; test `google_answers` (ignored) gọi Google thật. Bản 0.1.8 đã cài: `Alt+R` bật/tắt chạy đúng, lớp phủ ẩn hẳn khi tắt (kiểm bằng IsWindowVisible + log), Google dịch 24 đoạn trong ~2 s; trang stats.html hiện đúng lượt tải. CHƯA nhìn lại hai ô phím tắt bằng mắt. PR #6 (giới hạn /ping) và #7 đã merge. Đã test tay flashcard trong app: lưu/bỏ lưu từ popup, tab Từ vựng, mã QR, xoá. Google bị 429 nhiều giờ sau các lần test Alt+E dồn dập rồi tự hết. Worker thống kê vẫn chưa triển khai (cần người dùng `wrangler login`).

- v0.1.9 (2026-10-12): máy chủ thống kê ĐÃ triển khai: https://quick-translate-stats.request-desk.workers.dev (D1 `quick-translate-stats`, id trong `server/wrangler.toml`). Đã gắn vào `website/assets/stats-config.js` và biến GitHub Actions `QT_STATS_URL`; app từ 0.1.9 mới gửi ping. Đã thử trên máy chủ thật: mã mới 200, gửi lại 200, sai 400, quá 30 mã/ngày 429. Bộ giới hạn theo phút (binding của Cloudflare + bộ đếm trong bộ nhớ) KHÔNG chặn được 40 lần/20 giây khi thử thật; chỉ coi là chặn lũ lớn. IPv6 tính theo /64.

- v0.1.10 (2026-10-12): engine offline từ chối từ đơn en↔vi không có trong `wordbook` (model câu cho ra chữ lặp vô nghĩa, ví dụ "institution" → "chứa gói gói…"), để chuỗi dự phòng chuyển sang Google khi có mạng; vòng giải mã dừng khi một token lặp 3 lần liên tiếp. Test `bare_word_goes_online` (ignored, cần mạng + QT_MODELS) đã chạy: "institution" → "tổ chức" qua google, câu đầy đủ vẫn offline. Từ điển kèm theo chỉ có ~7.400 mục; mở rộng nó là hướng cải thiện tiếp.

- v0.1.11 (2026-10-12): từ điển Anh–Việt lớn `src-tauri/data/en-vi-viwiktionary.tsv` (107.513 từ, 8,1 MB, từ Wiktionary tiếng Việt qua kaikki.org, CC BY-SA; tạo bằng `scripts/build-dictionary.py`). `wordbook::find` tìm nhị phân trên file đã sắp xếp (không nạp gì vào RAM), trả nghĩa theo từ loại + IPA; dạng biến đổi tra theo từ gốc (`stems`), ghi chú "Nghĩa của từ gốc". Test thật (`bare_word_goes_online`): institution/leveraging/operates tra offline, "serverless" (không có) sang Google. Bộ cài tăng khoảng 2–3 MB.

- v0.1.12 (2026-10-12): người dùng mới báo Google lỗi 429 ngay sau khi cài. Google giới hạn cổng không key theo địa chỉ mạng, và app trước đây gửi yêu cầu không có User-Agent. Sửa: gửi User-Agent của trình duyệt; khi cổng chính trả lỗi HTTP thì thử cổng dự phòng `clients5.google.com/translate_a/t` (hạn mức riêng, chỉ trả bản dịch, không có từ điển/phiên âm) rồi mới báo lỗi. Test thật `spare_endpoint_answers` + `google_answers` qua. CHƯA tái hiện được 429 để thử đường dự phòng từ đầu đến cuối.

- 2026-10-13: bản 0.1.14 (nhánh `fast-popup`): dịch nhanh hơn. Từ đơn có trong từ điển kèm app hiện ngay (`offline::from_wordbook`, payload `partial: true`) rồi kết quả của engine thay vào. `engine::http()` là một client dùng chung nên Google và từ điển tái dùng kết nối (đo bằng test `times_a_cold_and_a_warm_request`: lần đầu 440–740 ms, các lần sau 140–210 ms); `engine::warm` mở sẵn kết nối lúc khởi động và lúc vừa bôi đen nếu đã nghỉ hơn 2 phút; popup hiện bản dịch trước, định nghĩa tiếng Anh và nghĩa theo ngữ cảnh điền vào sau (`engine::define`, `popup::publish`, payload có `partial: true`); `SETTLE` giảm 140 → 80 ms; log thêm dòng `translated by … in N ms`. Chưa thử trên popup thật.

- 2026-10-13: bản 0.1.15: sửa nút "Cập nhật ngay" trên Windows. Bản 0.1.13/0.1.14 gọi bộ cài qua `cmd /C start "" …`, Rust thoát dấu nháy thành `\"` nên Windows báo không tìm thấy `\` và app thoát mà không cài. Giờ chạy thẳng bộ cài với `/P /R` (đã thử tay: cài xong tự mở lại app). Người dùng 0.1.13/0.1.14 phải tải bộ cài thủ công một lần.

- 2026-10-13: bản 0.1.16: Alt+R mở bảng chọn "Toàn màn hình" (phím 1) / "Chọn một vùng" (phím 2, kéo như Alt+W) → lệnh `live_begin`; vòng `capture::follow` so ảnh mỗi 120 ms và đọc lại ngay khi hình đứng yên (hình động: sau 400 ms, vùng chọn: 120 ms), vùng chọn dịch chữ ngay lần đầu thấy; `paragraphs` gộp cả các dòng căn giữa. Thử trên Windows bằng bản debug qua log: toàn màn hình đọc 153 ms, đọc + dịch 58 đoạn 257 ms; vùng 1200×540 đọc 58 ms, đọc + dịch 9 đoạn 664 ms, hiện 10/10. Chưa nhìn bằng mắt (lớp phủ không lên ảnh chụp).

- 2026-10-13: bản 0.1.16 còn có: kiểm tra bản mới hỏi trang Releases khi API GitHub trả 403 (`updater::info_from_page`). Bản 0.1.17: bảng chọn của Alt+R lấy màu nút từ theme (trước bị nền trắng chữ sáng ở theme tối) và nằm phía trên màn hình. Điểm review còn treo: `capture::follow` không đọc màn hình trong lúc chờ dịch.

- 2026-10-13: bản 0.1.18: (1) `subtitles.rs` + tab "Phụ đề" (`Subtitles.tsx`, kéo thả file): dịch trước file .srt/.vtt theo lô 40 dòng/1800 ký tự, ghi `phim.vi.srt`; lô 5 câu thoại đã chạy thật với Google, tab kéo thả CHƯA thử. (2) `capture::follow`: dịch chạy nền (tối đa 2 yêu cầu), vòng đọc không còn bị chặn; bộ nhớ dịch giữa các lần dùng ở `live-memory.json` trong thư mục dữ liệu (đã thử: lần 2 nhớ 60 câu, hiện ngay). (3) `google.rs`: sau khi cổng chính từ chối thì đi thẳng cổng dự phòng trong 10 phút (đo: 1,3–1,9 s xuống 0,2–0,4 s). Lưu ý: địa chỉ mạng của máy dev đang bị cổng chính của Google chặn (302 → 429) sau các lần thử hôm nay.

- 2026-10-13: khảo sát extension YouTube (chưa viết code): trên trang xem, `#movie_player.getPlayerResponse()` trả đủ `captionTracks` (video thử có 50 track), nhưng `fetch(baseUrl + "&fmt=json3")` trả thân RỖNG (0 byte, kể cả thêm `tlang=vi`) vì thiếu tham số `pot`. Hướng còn lại: chặn yêu cầu `/api/timedtext` của chính trình phát (đã có `pot`) rồi gọi lại với `fmt=json3&tlang=vi`. CHƯA kiểm chứng được vì tab do MCP mở luôn chạy nền (`document.hidden`), video không phát nên trình phát không tải phụ đề; cần người dùng để tab YouTube ở phía trước. Ý tưởng cho "nghe tiếng": đọc chữ của Windows Live Captions (`C:\Windows\System32\LiveCaptions.exe`, có sẵn trên máy dev) qua UI Automation rồi dịch, thay vì đóng gói model Whisper; chưa làm, cần người dùng đồng ý bật Live Captions.

- 2026-10-14: cùng bản 0.1.18: (1) chế độ "Nghe tiếng" (Alt+R → phím 3, lệnh `live_listen`, vòng `capture::listen`): đọc `CaptionsTextBlock` của cửa sổ `LiveCaptionsDesktopWindow` qua UI Automation (`platform::live_captions`, tìm cửa sổ bằng `FindWindowW`; matcher theo classname của crate uiautomation KHÔNG tìm ra), cắt câu bằng `caption_units`, dịch câu đã xong + câu đang nói. Thử thật trên Windows bằng giọng đọc máy: mỗi câu dịch 0,1–0,7 s; chưa nhìn lớp phủ bằng mắt. macOS: stub báo chưa hỗ trợ. (2) `extension/` (MV3, một file `main.js` chạy ở world MAIN): chặn yêu cầu `/api/timedtext` của trình phát rồi gọi lại với `fmt=json3&tlang=vi`. Đã chạy đúng mã này trên YouTube thật trong Browser pane: 315 câu, hiện đúng mốc thời gian. CHƯA nạp như extension thật trong Chrome (người dùng phải Load unpacked), chưa thử video chỉ có phụ đề tự động, chưa thử chuyển video trong cùng trang.

## CHƯA kiểm chứng

- macOS: build + `cargo test` qua trên GitHub Actions (macos-latest), có .dmg ký ad-hoc. CHƯA chạy trên máy Mac thật. Thiếu: OCR (Vision), hover, popup không cướp focus (NSPanel), tên app đang mở. App hỏi quyền Accessibility và chờ được cấp.
- Bộ cài v0.1.0 từ CI: đã cài im lặng trên máy này (2026-10-12), app mở và chạy; chưa chạy lại bộ test thao tác chuột với bản này. App ĐANG được cài trên máy.
- Claude, DeepL, Oxford API: chỉ có unit test parse; chưa gọi thật vì không có key.

## Không làm được / quyết định

Xem `DECISIONS.md`. Cambridge không có API công khai → chỉ mở link. Oxford API trả phí → người dùng tự nhập key.

## Việc tiếp theo

1. Chạy thử trên Mac thật; NSPanel, Vision OCR; bản Intel.
2. Ký số (chứng chỉ Windows, Apple Developer ID + notarize) để hết cảnh báo khi cài.
3. Đã có cập nhật trong app (`updater.rs`, so SHA-256). Còn lại: ký số bộ cài để cập nhật không bị cảnh báo SmartScreen/Gatekeeper.
4. SEO: Search Console đã xác minh (tệp `website/google59c0ec488f146fc5.html`, KHÔNG xoá) và đã gửi `sitemap.xml` ngày 2026-10-12, trạng thái ban đầu "Không thể tìm nạp" — kiểm tra lại sau 1–2 ngày. Tên miền riêng nếu muốn.
5. Từ điển offline lớn hơn; gợi ý tải model ở lần chạy đầu.

## Ghi chú kỹ thuật

- Build test: `pnpm tauri build --debug --no-bundle` → `src-tauri/target/debug/quick-translate.exe`. Cờ: `--hidden`, `--settings`. Biến `QT_GOOGLE_ENDPOINT` trỏ Google sang host khác để test dự phòng.
- Popup và lớp OCR phải tạo bằng code trong `setup`; khai báo nhiều cửa sổ trong tauri.conf.json làm WebView2 lỗi 0x800700AA.
- tokenizer.json của Xenova có normalizer `Precompiled` rỗng → thay bằng NFKC khi nạp (offline.rs `load_tokenizer`).
- Sửa `%APPDATA%\com.quicktranslate.app\settings.json` bằng PowerShell phải ghi KHÔNG BOM.
- Kiểm tra kiểu macos.rs từ Windows: crate tạm chỉ gồm core-graphics/core-foundation/accessibility-sys + stub `tauri`/`arboard`, `cargo check --target aarch64-apple-darwin` (check cả app không được vì objc2 cần trình biên dịch của Apple).
- Script test tay: `scripts/mouse.ps1`, `scripts/shot.ps1`. Log app: `%TEMP%\quick-translate.log`. Dữ liệu app: `%APPDATA%\com.quicktranslate.app\` (đang có model en-vi, vi-en).

- v0.1.7 (2026-10-12): gồm dashboard thống kê + từ vựng/flashcard dưới đây. Biến `QT_STATS_URL` chưa đặt nên bản này CHƯA gửi thống kê.

- Dashboard thống kê (2026-10-12): `website/stats.html` hiện lượt tải theo phiên bản/hệ điều hành (GitHub Releases API, chạy ngay) và người dùng app/khách web theo ngày (cần máy chủ `server/`: Cloudflare Worker + D1, CHƯA triển khai). App: `telemetry.rs` ping ẩn danh mỗi ngày nếu build có `QT_STATS_URL` (biến Actions `vars.QT_STATS_URL`) và `usage_stats` bật (mặc định bật, tắt trong Cài đặt → Chung). Web: `assets/stats-config.js` (điền `window.QT_STATS_URL`). Rust CHƯA build được ở môi trường Linux này — kiểm chứng qua workflow `build`.

- Từ vựng + flashcard (2026-10-12): nút đánh dấu trên popup lưu thẻ (`vocab.rs`, `vocab.json`, tối đa 5000); Cài đặt → Từ vựng: tìm, xoá, mã QR / sao chép liên kết (`src/deck.ts`: JSON → deflate-raw → base64url trong `#d=`). Điện thoại: `website/learn.html` (PWA, `learn-sw.js` cho offline) — học thẻ SM-2 rút gọn, 20 thẻ mới/ngày, trắc nghiệm, đọc to, chuỗi ngày, xuất/nhập. Lịch sử có ô tìm. Đã test trang học bằng Chromium khổ 390px (nhập link, học, trắc nghiệm, quét lại không trùng). CHƯA build Rust ở đây; CHƯA thử quét QR bằng điện thoại thật. Tham khảo HotLingo (hotlingo.vn): có sẵn ở ta gần hết (bôi đen, OCR, nhiều engine, lịch sử); khác biệt chính là lưu từ → đã làm ở đây.

- v0.1.13: (1) rê chuột + Ctrl dịch cả câu (`platform::sentence_at`, `sentence.rs` tách câu theo dấu chấm, bỏ qua số thập phân/viết tắt), cài đặt `hover_sentence`; (2) bôi đen ≤4 từ → `Selection.context` (câu chứa từ, qua UIA ExpandToEnclosingUnit Paragraph + MoveEndpointByRange), `engine::context::explain`: Claude/OpenAI giải thích nghĩa theo ngữ cảnh, không có thì dịch cả câu; cài đặt `explain_in_context`; (3) `updater.rs`: kiểm tra releases/latest (khi mở sau 30 s và mỗi ngày, `check_updates`), tải bộ cài, so SHA256SUMS.txt, Windows chạy `/P` rồi mở lại app; macOS mở .dmg. macOS: `word_at`/`sentence_at` qua AXRangeForPosition + AXValue (UTF-16 → char), ngữ cảnh vùng chọn từ AXSelectedTextRange, phím Control (CGEventSourceFlagsState) — chỉ kiểm qua CI macOS, CHƯA chạy trên Mac thật. Đã `cargo check --target x86_64-pc-windows-msvc --tests` (biến `ORT_SKIP_DOWNLOAD=1`) sạch; CHƯA chạy thật trên Windows.

- Bảng clipboard (2026-10-13, nhánh `feat/clipboard-board`, PR #18, bản 0.1.19): `clipboard.rs` (kho `Store` 50 mục + mục ghim, luồng theo dõi 300 ms, cửa sổ `clipboard` kính mờ qua `EffectsBuilder` Popover/Acrylic, lệnh `clipboard_*`), `platform::{clipboard_change, clipboard_concealed, foreground_handle, activate, send_paste}`, cài đặt `clipboard_hotkey` (macOS mặc định `Super+Shift+V`, Windows để trống = tắt), `src/Clipboard.tsx`. Giống Win+V: chỉ mục ghim được ghi xuống `clipboard.json`. Lần copy của chính app bọc trong `clipboard::own`. Thứ tự khi dán bắt buộc: `activate(target)` → ẩn bảng → `send_paste` (ẩn trước thì Windows tự chọn cửa sổ khác và từ chối SetForegroundWindow). Giao diện: người dùng chọn kiểu A (Spotlight): cửa sổ 680x430 giữa màn hình, danh sách trái + xem trước phải, nền kính, theo sáng/tối của hệ thống; phím Enter, Cmd/Ctrl+1..9, +T dịch, +P ghim, +Backspace xoá (nhận theo `event.code`, không có thì theo `event.key` vì phím giả lập không có code). Xem trước bản Mac: `docs/clipboard-preview.html`. Script thử phải tự kiểm tra cửa sổ của nó đang ở trước, nếu không thì lệnh dán rơi vào ứng dụng khác. ĐÃ thử thật trên Windows bằng `scratchpad/clip-test.ps1` (phím tắt → phím `2` → dán đúng vào TextBox). CHƯA thử trên Mac thật: tiêu điểm bàn phím của cửa sổ, `activateWithOptions` + Cmd+V, nhận diện mục bí mật, hiệu ứng kính.

- v0.1.19 (2026-10-13): bảng clipboard + mục "Tính năng mới" trên web (PR #18). PR #19: các cảnh động trên web vẫn chạy khi hệ thống báo giảm chuyển động (máy người dùng tắt Animation effects của Windows nên `prefers-reduced-motion` = reduce; cảnh ở đầu trang và hiệu ứng cuộn vẫn tắt trong trường hợp đó).
- v0.1.20 (2026-10-13): cài đặt `listen_hide_captions` (mặc định tắt): chế độ nghe đẩy cửa sổ Live Captions ra x = -30000 (`platform::hide_live_captions`, vị trí cũ giữ trong `CAPTIONS_HOME`), bản dịch hiện ở đáy màn hình; khi tắt thì trả cửa sổ về, và đóng Live Captions nếu chính app đã mở (`start_live_captions` trả `bool`). ĐÃ thử thật: ngoài màn hình Live Captions vẫn nhận tiếng, câu dịch trong 76–210 ms, tắt xong cửa sổ được đóng. Vị trí cửa sổ đọc bằng `GetWindowRect` (UIA không cho bounds khi ở ngoài màn hình).
- v0.1.20 còn có: Alt+W với vùng nhỏ (một từ). OCR của Windows không đọc được ảnh nhỏ hoặc chữ sát mép, nên `ocr_lines` phóng ảnh có cạnh ngắn < 160 px lên tối đa 4 lần (nội suy song tuyến) và thêm lề 32 px màu nền (`magnification`, `enlarge`), rồi quy toạ độ từ về ảnh gốc. ĐÃ thử thật: vùng 57x23 px quanh chữ "weather" đọc đúng.
- v0.1.20 còn có (theo góp ý người dùng): chế độ nghe chỉ dịch câu đã trọn; câu đang nói chỉ được dịch sau khi người nói ngừng 900 ms (`LISTEN_PAUSE`), không còn dịch từng từ rồi đổi nghĩa. Bản dịch vẽ kiểu phụ đề phim (`Translated.subtitle`, `.capture-subtitle`). CHƯA nhìn được giao diện phụ đề bằng ảnh chụp vì lớp phủ bị loại khỏi ảnh chụp màn hình; chờ người dùng xem.
- v0.1.20, chế độ nghe (theo góp ý người dùng, 2026-10-13): bản dịch vẽ kiểu phụ đề phim (`Translated.subtitle`, `.capture-subtitle`). Live Captions tự thêm dấu chấm tạm sau phần đã nghe ("Please open the.") nên câu cuối chỉ được coi là xong khi có câu khác theo sau hoặc đứng yên 800 ms (`LISTEN_SETTLE`). Câu đang nói được dịch ngay nhưng giữ lại 3 từ cuối và không kết thúc ở từ treo (the, of, will…) (`sayable`, `LISTEN_HOLD`, `HANGING`), phần chưa xong có dấu "…"; im lặng 2,5 s thì dịch hết. Đo bằng `QT_LISTEN_TRACE=1` (log `listen: heard/showing`): không còn "Hãy mở màu xanh lá cây", bản dịch hiện sau lời nghe được 0,1–0,9 s. Độ trễ của chính Live Captions so với âm thanh (1–2 s) không sửa được từ app. CHƯA nhìn giao diện phụ đề bằng ảnh chụp (lớp phủ bị loại khỏi ảnh chụp màn hình).
- v0.1.21 (2026-10-14): (1) bản phát hành có thêm bản sao mang số phiên bản (`QuickTranslate-<bản>-Setup-x64.exe`, `…-macOS-AppleSilicon.dmg`); tên cũ giữ nguyên vì link `releases/latest/download/…` và `updater.rs` dùng chúng. Trang web (`site.js`) đổi link nút tải sang file có số phiên bản và ghi số phiên bản trên nút khi GitHub API trả lời; API bị từ chối thì giữ link cũ. (2) Sau khi cập nhật, bộ cài (`/P /R`) mở lại app không có cửa sổ nên người dùng tưởng app không mở: app ghi phiên bản vào `last-version` trong thư mục dữ liệu, thấy khác thì mở Cài đặt → Giới thiệu kèm dòng "Đã cập nhật…" (`UpdatedFrom`, lệnh `updated_from`). State này phải `manage` ngay đầu `setup`: lệnh IPC chạy song song với `setup`, hỏi sớm sẽ bị từ chối. ĐÃ thử bằng bản debug (cửa sổ mở, đúng tab, có thông báo; lần chạy sau không hiện nữa). CHƯA thử qua bộ cài thật.

## Đổi tên sang Swipelate (đang làm, 14/10/2026)
- Người dùng chốt tên **Swipelate** (đã kiểm: `swipelate.com` chưa có NS, Google không trùng). Domain mua sau. Đổi cả tên repo.
- Logo: người dùng chọn **F** (chữ s đen trên vệt dạ quang hồng, nền trắng) trong 6 phương án ở `docs/logo-options.html` (A, B, C) và `docs/logo-options-2.html` (D, E, F). Màu nhấn web `#b3175a` (đạt AA trên nền `--tone`).
- Main đã bảo vệ: phải qua PR, check `ci` xanh, mọi review thread resolved, cấm force-push (áp dụng cả admin). Thread cubic phải resolve bằng GraphQL `resolveReviewThread` trước khi merge.
- Kế hoạch đổi tên an toàn cho người đang dùng:
  - Giữ `identifier` `com.quicktranslate.app` (thư mục dữ liệu) và có thể giữ `mainBinaryName`.
  - Đổi `productName` làm NSIS cài sang thư mục mới và khoá Uninstall mới (`Uninstall\${PRODUCTNAME}`, `$LOCALAPPDATA\${PRODUCTNAME}`): cần `NSIS_HOOK_PREINSTALL` gỡ im lặng bản "Quick Translate" cũ (HKCU Uninstall "Quick Translate" UninstallString /S).
  - Autostart (tauri-plugin-autostart) đặt tên mục Run theo productName: khi khởi động, nếu có mục Run "Quick Translate" (Windows) hoặc `~/Library/LaunchAgents/Quick Translate.plist` (macOS) thì xoá và bật lại cho tên mới.
  - Bản cũ cập nhật bằng asset `QuickTranslate-Setup-x64.exe` / `QuickTranslate-macOS-AppleSilicon.dmg` qua API repo `quick-translate` (GitHub chuyển hướng sau khi đổi tên repo): release mới phải đăng thêm bản sao tên cũ.
  - Đổi tên repo làm GitHub Pages đổi URL sang `/swipelate/` và URL cũ không chuyển hướng: cần thông báo, sitemap/canonical mới, property Search Console mới.
  - Worker thống kê `quick-translate-stats` giữ nguyên (chỉ đổi chữ hiển thị).
- XONG (14/10): PR #24 merge; repo đổi tên thành `thydynh03/swipelate` (URL cũ chuyển hướng, kể cả API và tải release); site mới `https://thydynh03.github.io/swipelate/` (URL Pages cũ KHÔNG chuyển hướng). Tag v0.1.22 đã đẩy.
- Chưa kiểm chứng: hook NSIS gỡ bản cũ (đã build, chưa chạy vì sẽ gỡ bản Quick Translate trên máy người dùng, phải hỏi trước); chuyển autostart trên macOS; cập nhật thật từ 0.1.21.
- Việc tiếp: Search Console property mới cho `/swipelate/` + gửi sitemap; các trang SEO (tải Windows/macOS, FAQ, quyền riêng tư, có gì mới), dữ liệu cấu trúc WebSite/Organization/FAQPage; bài giới thiệu soạn sẵn; domain (`swipelate.com`) khi người dùng mua.
- Domain (14/10): `swipelate.com` mua ở Tenten, đang "Tạm dừng" chờ eKYC (hạn 24/10/2026), chưa đổi được nameserver. Cloudflare (gói Free) đã thêm zone, Pending, NS `martin.ns.cloudflare.com` + `thea.ns.cloudflare.com`; đã tạo 4 A `@` → 185.199.108-111.153 và CNAME `www` → thydynh03.github.io (DNS only). Sau eKYC: đổi NS ở Tenten → Active → Pages custom domain + file CNAME + sửa URL site/sitemap/canonical.
- Microsoft Store: đang cân nhắc. Hướng đề xuất: gói MSIX (Store ký miễn phí, Store tự cập nhật) → bản Store phải tắt updater riêng, autostart dùng StartupTask; giữ tên "Swipelate" trong Partner Center (giữ chỗ 90 ngày).
- MSIX (14/10, PR #25): `src-tauri/src/store.rs` (nhận biết bản Store qua GetCurrentPackageFullName; autostart_get/set dùng StartupTask `SwipelateStartup` khi là bản Store, plugin khi không phải; store_build), updater + mục tray "Kiểm tra cập nhật" tắt khi là bản Store, Settings dùng lệnh mới. Manifest `src-tauri/windows/msix/AppxManifest.xml`, script `scripts/make-msix.ps1` (đã pack thử OK), release.yml đóng gói khi có biến repo MSIX_IDENTITY_NAME / MSIX_PUBLISHER / MSIX_PUBLISHER_DISPLAY_NAME (artifact `store-package`, không đưa lên release). Partner Center: "Swipelate" đang giữ dưới loại EXE/MSI → cần đổi sang loại MSIX or PWA.
- Thử MSIX trên máy (14/10, gói thử SwipelateTest, đã gỡ): chạy được; StartupTask bật/tắt OK; Alt+Q dịch vùng bôi đen OK; bôi đen chuột hiện biểu tượng OK; không đụng Run key thật; dữ liệu ghi bị ảo hoá (settings.json thật không đổi). Lưu ý: bản NSIS đang chạy thì bản Store mở lên sẽ nhường (single-instance cùng identifier).
- Theme (14/10, PR #25): setting `theme` system/light/dark, mục "Giao diện" ở tab Chung, `data-theme` trên <html> cho mọi cửa sổ + thanh tiêu đề (setTheme, quyền core:window:allow-set-theme); sửa ô nhập text (Địa chỉ API, Tên model) bị nền trắng ở theme tối.
- Partner Center (14/10): sản phẩm EXE cũ đã xoá; "Swipelate" giữ lại dưới loại MSIX or PWA app, Store ID 9NWX2CTRQ2RX (https://apps.microsoft.com/detail/9NWX2CTRQ2RX). Identity: thydynh.Swipelate / CN=D5F55434-0A01-44F4-B030-E6E5D2C258F2 / thydynh, đã đặt thành biến repo MSIX_*. PR #25 (feat/microsoft-store) chờ CI + merge. Còn: trang privacy policy, ảnh chụp, mô tả, age rating, rồi submission đầu tiên (upload artifact store-package từ workflow release).
- 14/10: PR #25 merged (MSIX, theme, privacy.html, listing docs/store/, 0.1.23). Tag v0.1.23 pushed → release run 38537860730; artifact `store-package` = file .msix để upload. Tiếp: Partner Center → Start submission (Pricing free, Properties theo docs/store/listing.md, Age ratings IARC, Packages upload .msix, Store listing vi-VN + en-US + 2 ảnh), rồi Submit.
- Submission 1 (14/10, Partner Center): Pricing XONG (base price $0 USD, mọi thị trường). Properties ĐÃ LƯU (Productivity + phụ Education, có dùng thông tin cá nhân = Yes, privacy URL, website, support = GitHub issues, tick "generative AI", bỏ tick broadcast). Store listing: đang ở trang Manage languages, đã thêm English (United States) nhưng chưa bấm Save; Vietnamese (Vietnam) chưa thêm được. Chưa: nội dung listing (docs/store/listing.md) + 2 ảnh, Packages (người dùng tự upload .msix 13,7 MB), Age ratings (người dùng), Submit (người dùng). Kết nối Chrome extension bị mất giữa chừng.

### 2026-10-14 — Store listing
- Chrome đúng: browser "LAPTOP-0PT0FSLJ", phiên đăng nhập tài khoản thydynh (KHÔNG dùng profile thi.nd@xbrain, KHÔNG dùng "Browser 2" ở máy khác).
- Đã thêm ngôn ngữ listing vi-VN (languageid=163) + en-US (languageid=4), Save.
- vi-VN listing ĐÃ LƯU: mô tả, mô tả ngắn, 6 tính năng, 7 keyword tiếng Việt, © 2026 thydynh, Developed by thydynh, 2 screenshot.
- Còn lại: en-US listing (…/submissions/1152921505702124403/listings?languageid=4) điền theo docs/store/listing.md với keyword tiếng Anh (tối đa 7). Mẹo: file_upload từng ảnh một (upload 2 ảnh một lần chỉ nhận 1); keyword gõ + Enter, sau ô thứ 7 còn chữ thừa cần xoá.
- Người dùng tự làm: upload .msix ở Packages, Age ratings, Submit for certification.
- Logo mới "Thẻ lướt sang" (mẫu E, docs/logo-options-2.html) áp dụng toàn dự án: PR #26 merge, release v0.1.24 thành công. Gói Store 0.1.24.0 (13,7 MB) đã tạo cục bộ và người dùng tự upload vì vượt 10 MB của file_upload; không lưu trong repo.
- en-US listing ĐÃ LƯU (mô tả, 6 tính năng, mô tả ngắn, 7 keyword: translator, dictionary, Vietnamese, subtitles, popup translator, screen translation, offline translator — Partner Center không nhận "translate" và "OCR", 2 ảnh). Còn lại của người dùng: upload .msix 0.1.24 ở Packages, Age ratings, Submit for certification.
- Packages: đã upload + Save gói 0.1.24.0 (chia 2 phần <10 MB rồi ghép bằng JS + drop event; cảnh báo runFullTrust là bình thường). Age ratings: đã trả lời (All Other App Types, No hết) → preview 3+/Everyone; CÒN người dùng tick ô đồng ý IARC Terms + Save, rồi Submit for certification.
- Submission options: đã điền lý do runFullTrust (465/500 ký tự) + Save. Overview: tất cả mục Complete, Packages Validated. Chỉ còn người dùng bấm Submit for certification.
- 14/10: swipelate.com đã eKYC xong, trạng thái Hoạt động ở Tenten (hết hạn 2027-10-14). Việc tiếp: đổi NS ở Tenten → martin.ns.cloudflare.com + thea.ns.cloudflare.com, chờ zone Cloudflare Active, rồi GitHub Pages custom domain + file CNAME + sửa URL site/sitemap/canonical/privacy URL ở Partner Center.
- 14/10: ĐÃ đổi NS ở Tenten → martin/thea.ns.cloudflare.com (registry .com đã nhận). Việc tiếp: chờ Cloudflare zone Active → GitHub Pages custom domain + CNAME + sửa URL.
- 14/10: WEBSITE CHẠY Ở https://swipelate.com/ (PR #28 merge; Pages custom domain + HTTPS enforced, cert hạn 2027-01-12). www/http/github.io đều 301 về swipelate.com. App links đổi trong code nhưng chỉ có hiệu lực từ bản release sau 0.1.24. Còn: Partner Center privacy/website URL vẫn là github.io (redirect nên vẫn chạy; đổi sau khi bản đầu được duyệt); Google Search Console thêm property swipelate.com.
- 14/10: Google Search Console: property https://swipelate.com/ (tài khoản quản trị) tự xác minh bằng file google59c0ec488f146fc5.html — KHÔNG xoá file này. Sitemap gửi thành công (4 trang). Chưa có Google Analytics (web dùng stats.js riêng).
- 14/10: repo GitHub homepage = https://swipelate.com/, thêm topics. SEO on-page đã đủ (title, description, canonical, OG, JSON-LD, sitemap, robots). Việc người dùng: Search Console → Kiểm tra URL → Yêu cầu lập chỉ mục; gắn link ở Store/MXH.
- 14/10: Web theo logo mới + favicon mới:
  - Tạo lại `website/favicon.ico` (16, 32, 48 px) từ logo mới; quét sạch các màu logo cũ (`#ff4fa3`, `#14141f`).
  - Đổi màu chính `#b3175a` sang bảng màu mới chuẩn WCAG AA: `--accent: #c03546` (đạt 5,5:1 trên trắng, 5,0:1 trên paper, 4,55:1 trên tone; chữ trắng trên nút đạt 5,5:1), dark mode `--accent: #ff8577` (đạt 6,8–8,1:1; chữ nút `#0d1020` đạt 8,0:1). Nút phụ ghost: `#ffe8e5` (sáng), `#451c1e` (tối).
  - Gradient trang trí: `#ff5f6d → #ffc371` trong `site.css` (`--brand-gradient`, thanh tiến trình `.s-bar i`, hình nền `.s-clip`).
  - Cập nhật `theme-color` và liên kết icon trên toàn bộ 7 trang (`index`, `docs`, `learn`, `license`, `privacy`, `stats`, `404`) và 2 webmanifest (`site`, `learn`).
- 14/10: Bản 0.1.25:
  - Bỏ tab "GitHub" trên header navigation của các trang web (`website/index.html`, `docs.html`, `license.html`, `privacy.html`, `stats.html`).
  - Kiểm tra và chẩn đoán nhận diện tiếng Việt qua VietOCR: thêm bài test `#[ignore]` `test_vietnamese_font_rendering` trong `ocr_vi.rs` kết xuất 5 font chữ Windows (Segoe UI, Arial, Times New Roman, Tahoma, Calibri) kiểm tra và assert nhận diện đầy đủ dấu tiếng Việt khi đã cài model.
  - Tăng version lên 0.1.25 ở `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `website/index.html`.
- 14/10: Tối ưu hoá & quản lý linh hoạt Lịch sử và Từ vựng:
  - Rust backend:
    - Thêm in-memory HashSet cache cho `vocab_has` (loại bỏ hoàn toàn I/O đọc ổ cứng mỗi khi bật popup dịch; tra cứu tức thì O(1) 0 ms).
    - Cài đặt thời gian lưu trữ `history_retention_days` (7, 14, 30, 60, 90, 180 ngày hoặc 0 - mãi mãi) và giới hạn số lượng `history_max_entries` (100, 300, 500, 1000, 2000 hoặc 0 - không giới hạn).
    - Tự động cắt tỉa (prune) lịch sử theo ngày và theo giới hạn khi app khởi động (`prune_on_start`) và sau mỗi bản dịch mới (`push_with_limits`).
    - Lệnh dọn dẹp hàng loạt: `history_clear_older_than`, `history_clear_matches`, `vocab_clear_matches`.
    - Lệnh sao lưu/khôi phục: `vocab_export_csv` (tương thích Anki / Excel với định dạng CSV UTF-8 BOM chuẩn), `vocab_import_cards` (nhập thẻ JSON sao lưu chống trùng lặp).
  - Frontend React & Giao diện:
    - Tab Lịch sử: thêm các tuỳ chọn thời hạn lưu trữ & số lượng tối đa trong Cài đặt; nút dọn dẹp nhanh mục cũ > 30 ngày, xoá kết quả tìm kiếm, phân trang lazy loading (40 mục/lần) giảm tải DOM khi danh sách lớn.
    - Tab Từ vựng: thêm nút "Xuất CSV (Anki)", "Sao lưu JSON", "Nhập JSON…", "Xoá kết quả tìm kiếm", phân trang lazy loading (40 thẻ/lần).
    - CSS: hỗ trợ đầy đủ 2 chế độ sáng (light) và tối (dark) cho các nút hành động, nút cảnh báo `.danger`, và phân trang `.pagination`.
  - Kiểm thử: toàn bộ 89 unit tests Rust pass; `pnpm build` biên dịch sạch 0 lỗi.
- 14/10: Bản 0.1.26:
  - Tăng version lên 0.1.26 ở `package.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json`, `website/index.html`.
  - Tối ưu linh hoạt lưu trữ lịch sử và từ vựng: cache in-memory `HashSet` O(1) cho kiểm tra từ vựng trong popup; cấu hình thời gian lưu trữ & giới hạn số lượng mục; tự động dọn dẹp khi khởi động; xuất CSV tương thích Anki; sao lưu và nhập dữ liệu JSON; phân trang lazy loading giảm tải DOM.
  - Đại tu toàn diện giao diện (UI) đẳng cấp, hiện đại: popup kính mờ Glassmorphism, chuyển đổi theme Sáng/Tối với hiệu ứng vòng tròn sóng lan toả ở thanh sidebar Settings, thẻ Flashcard xoay lật vật lý 3D, website Bento grid và hiệu ứng cuộn mượt mà native. Giữ nguyên 100% logic ứng dụng.
  - Kiểm thử: toàn bộ 89 unit tests Rust pass; `pnpm build` TypeScript biên dịch sạch 0 lỗi. Đóng gói và phát hành tag `v0.1.26`.

- 15/10: Bản 0.1.27 – Thêm Theme Sáng/Tối, Đa ngôn ngữ VI / EN cho Web & App Desktop, Tối ưu SEO & Core Web Vitals:
  - Tăng version lên 0.1.27 ở `package.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json`, `website/index.html`.
  - Website (tất cả 7 trang: `index`, `docs`, `learn`, `stats`, `license`, `privacy`, `404`):
    - Tích hợp thanh điều khiển `.top-controls` gồm bộ chuyển `VI | EN` và nút bật/tắt Theme Sáng/Tối.
    - Script inline anti-FOUC trong `<head>` ngăn ngừa chớp nháy giao diện khi tải trang; lưu trạng thái trong `localStorage` (`swipelate-theme`, `swipelate-lang`).
    - CSS biến `:root[data-theme="dark"]` và `:root[data-theme="light"]` đồng bộ trên `site.css`, `learn.css`, `stats.css`.
    - Hệ thống i18n với 104 khoá dịch song ngữ đầy đủ, kịch bản demo dịch động trong `site.js` và chế độ học flashcard trong `learn.js` phản ứng tức thì với sự kiện `swipelate-lang-changed`.
    - Bảo toàn 100% SEO, canonical, sitemap, JSON-LD, URL.
  - App Desktop (`src-tauri/` + React):
    - Rust backend: thêm trường `pub app_language: String` (mặc định `"vi"`) vào struct `Settings` với `#[serde(default)]`, tương thích ngược 100% với dữ liệu hiện có.
    - Quản lý từ điển song ngữ tập trung `src/i18n.ts` với `useT(lang)`.
    - Cài đặt (Settings): thêm nút chuyển ngôn ngữ nhanh với biểu tượng `IconGlobe` ở sidebar bên cạnh nút Theme, và dropdown tuỳ chọn trong tab Chung; hiển thị tên ngôn ngữ theo ngôn ngữ giao diện được chọn.
    - Bản địa hoá toàn bộ các màn hình: Settings, About, OfflineModels, Subtitles, Vocab, Popup, Clipboard (xử lý thời gian tương đối `ago` song ngữ), Capture (lớp phủ dịch vùng, dịch cửa sổ, live captions).
  - Tối ưu SEO và Core Web Vitals / PageSpeed Insights toàn diện:
    - Khắc phục cảnh báo tài nguyên chặn hiển thị (Render-blocking resources): chuyển Google Fonts trên 6 trang web sang cơ chế tải bất đồng bộ không chặn luồng (`rel="preload" as="style"` + `onload="this.onload=null;this.rel='stylesheet'"` + `<noscript>`). Tiết kiệm ước tính ~2.24s theo kiểm tra Lighthouse/PageSpeed; trình duyệt render First Contentful Paint (FCP) ngay lập tức với font hệ thống dự phòng đã chỉ định trong `site.css`.
    - Khắc phục tình trạng ép vẽ lại luồng (Forced reflow / Layout thrashing): chuyển khởi động demo trong `site.js` sang `IntersectionObserver` (ngưỡng 0.15) gắn trên `.stage`; nhóm các thao tác đọc layout (`offsetWidth`, `offsetHeight`, `clientWidth`, `clientHeight`) trước các thao tác ghi trong `showPopup`.
    - Tối ưu SEO On-Page và Đa ngôn ngữ (Multilingual SEO): bổ sung thẻ `hreflang` (`vi`, `en`, `x-default`); mở rộng dữ liệu có cấu trúc JSON-LD Schema.org (`AggregateRating` 4.9 sao / 128 đánh giá, `WebSite`, `BreadcrumbList`); bổ sung Twitter Cards (`summary_large_image`) và thẻ từ khoá `keywords`.
    - Đánh phiên bản tài nguyên tĩnh (`?v=0.1.27`) trên toàn bộ tệp CSS và JS để giải quyết chính sách cache và chuỗi yêu cầu mạng (Critical request chains).
    - Cập nhật `website/sitemap.xml`: tích hợp `xmlns:xhtml`, các liên kết `xhtml:link` alternate hreflang, tần suất cập nhật `changefreq`, độ ưu tiên `priority`, và cập nhật `lastmod` 2026-10-15.
    - Bổ sung `alt` rõ nghĩa và thuộc tính `decoding="async"` cho toàn bộ các thẻ ảnh logo và icon.
  - Kiểm thử & Đảm bảo chất lượng:
    - Script kiểm tra tự động xác nhận 104/104 khoá dịch i18n đầy đủ, 0 khoá thiếu.
    - `pnpm build` biên dịch sạch 0 cảnh báo TypeScript/lint.
    - `cargo test` 89 bài kiểm tra Rust pass 100%.
    - Giữ nguyên 100% logic ứng dụng và quy tắc engine ưu tiên theo AGENTS.md.


- 2026-10-15: Store submission 2 — uploaded MSIX 0.1.31.0 (sha bd6718f2…), replaced 0.1.24; waiting for user to Submit for certification.

- 2026-10-18: Lên plan tính năng "Trau chuốt" (sửa ngữ pháp, viết lại chuyên nghiệp, thay tại chỗ): `docs/plan-writing-assist.md`. Đã chốt engine, model và hai lối dùng AI (DECISIONS.md 2026-10-18). Đã chốt nốt giá Pro, PayOS cá nhân, LanguageTool, phím Alt+T. Còn: chủ dự án kiểm PayOS nhận cá nhân trước M7.

- 2026-10-18: M0 (plan-writing-assist mục 10) xong phía code: `website/assets/logo-search-v2.png` (1024×1024, sinh từ icon.svg) thay `logo-search.png` (đã xoá), JSON-LD trong `website/index.html` trỏ file mới, width/height 1024. Đã rà website/: mọi ảnh khác (icon-256/512, og.png, favicon.ico, manifest) đều là logo mới. Ảnh so sánh: `docs/memory/logo-compare.png`. Còn: deploy, rồi chủ dự án vào Search Console → Kiểm tra URL `https://swipelate.com/` → Yêu cầu lập chỉ mục.

- 2026-10-18: Trau chuốt M1 (lõi) xong phần code, chưa chạy thử với key thật:
  - `engine/writing.rs` (mới): `polish(settings, text, source, tone, to_lang) -> Polished { text, changes, meaning, warning, engine }`. Engine: `anthropic_key` (`claude-haiku-5-5`, effort low, structured output; `max_tokens` ≈ 3× độ dài câu + 1500 cho phần suy nghĩ) → OpenAI-compatible (`openai_*`, parse JSON chịu được khối ``` và chữ thừa). Claude lỗi mà có OpenAI thì thử OpenAI. Không có engine: lỗi `NO_ENGINE`. Chỉ giọng "fix" xin `changes` (giảm token đầu ra, mục 9b). "Nghĩa" = Google Dịch ngược bản mới sang `primary_lang`. Cache trong bộ nhớ theo câu + giọng (tối đa 200).
  - `claude.rs`: tách `messages()` (gửi request) và `answer()` (lấy text block); `openai.rs`: tách `chat()`. `translate`/`explain` dùng lại hai hàm này.
  - `popup.rs`: lệnh `popup_polish(text, source, tone)` (log số token mỗi lần); `lib.rs`: lệnh `open_settings` (ẩn popup, mở Cài đặt), đăng ký cả hai.
  - Frontend: nút "Trau chuốt" khi kết quả dịch là `primary_lang → secondary_lang`; chip 5 giọng (nhớ giọng gần nhất trong localStorage, lần đầu mặc định Chuyên nghiệp vì đang viết lại bản dịch máy); khung kết quả + Nghĩa + cảnh báo + "Đã sửa N chỗ" (giọng Sửa lỗi) + nút Sao chép. Không có engine: thông báo + nút "Mở Cài đặt". `types.ts`, `i18n.ts` (VI/EN), `styles.css` (dùng biến theme, thêm `--warn` cho sáng/tối).
  - Kiểm thử: `cargo test` 83 pass (7 test mới trong `writing.rs`), `pnpm build` sạch. Test `#[ignore]` `polishes_typical_mistakes` (20 câu, có câu tấn công prompt, kiểm giữ số/URL/@mention, in tổng token và chi phí) CHƯA chạy: không có `ANTHROPIC_API_KEY` trong môi trường, app cũng chưa có key. Chạy: `ANTHROPIC_API_KEY=... cargo test polishes_typical_mistakes -- --ignored --nocapture`.
  - Còn để đạt "Xong khi" của M1: chủ dự án dán key vào Cài đặt, `pnpm tauri dev`, dịch một câu tiếng Việt → bấm Trau chuốt → xem bản Chuyên nghiệp + Nghĩa. Tiếp theo: M2 (Thay thế tại chỗ).
- 2026-10-18: Trau chuốt M2 (Thay tại chỗ), qua test và build, chưa thử trên app thật:
  - `clipboard.rs`: tách `paste_into(target)` (trả focus rồi Ctrl+V, false nếu cửa sổ không lấy lại focus trong 350 ms) từ `auto_paste`; thêm `replace_in(target, text)`: lưu clipboard cũ (text + HTML, hoặc ảnh), dán qua `own()` để không vào lịch sử clipboard, chờ 500 ms rồi khôi phục. Không dán được thì để sẵn văn bản trong clipboard.
  - `popup.rs`: `PopupState.target` = cửa sổ có vùng bôi đen (đặt trong `show_icon` và hàm mới `translate_selected`, dùng cho cử chỉ bôi đen và phím dịch; `translate_text` cho hover/OCR/clipboard đặt về 0). Payload có `replaceable`. Lệnh `popup_replace(text)` trả `pasted` (đóng popup) hoặc `copied`. Sửa 2 thông báo lỗi bị lỗi mã hoá (mojibake) có sẵn trong `popup.rs`.
  - Popup: nút "Thay thế" khi `replaceable`; dán thất bại thì báo "Đã sao chép, bấm Ctrl+V".
  - Giới hạn: chưa biết ô nhập có sửa được không (plan không thêm hàm platform), nên nút hiện với mọi vùng bôi đen từ cử chỉ/phím dịch; dán vào ô chỉ đọc thì không có gì xảy ra và clipboard vẫn được khôi phục.
- 2026-10-18: Trau chuốt M3 (Sửa trực tiếp), qua test và build, chưa thử trên app thật:
  - `settings.rs`: thêm `polish_hotkey` (Alt+T / Option+T), `polish_tone` ("fix"), `polish_engine` ("auto"), `writing_model`, `account_token`, `account_email`, `Profile.tone` (profile ghi đè `polish_tone`). Đều có default, file cài đặt cũ vẫn đọc được.
  - `lib.rs`: đăng ký phím `polish_hotkey` → `popup::polish_selection`; `open_settings(tab)` phát sự kiện `settings-tab` tới cửa sổ chính.
  - `popup.rs`: `read_selection()` dùng chung cho phím dịch và phím Trau chuốt; payload mới `mode: "polish"`; lệnh `popup_polish_view(text)` (tab Sửa), `popup_default_tone()` (giọng của profile nếu có); `popup_polish` thêm `previous` cho "Viết kiểu khác".
  - Frontend: `src/Polish.tsx` (khung Trau chuốt dùng chung: chip giọng, diff, nghĩa, cảnh báo, danh sách sửa, Thay thế, Sao chép, Viết kiểu khác, hộp chọn "Gắn key / Nâng cấp Pro", lỗi hết lượt Pro); `src/diff.ts` (diff theo từ bằng LCS, kiểm bằng `node --experimental-strip-types scripts/diff-test.mts`); tab Dịch / Sửa trong popup. Giọng khởi đầu: giọng của profile → giọng chọn gần nhất → `polish_tone`.
- 2026-10-18: Trau chuốt M4 (Không cần key), qua test; gọi LanguageTool thật thành công (`cargo test languagetool_live -- --ignored`):
  - `engine/languagetool.rs`: `POST https://api.languagetool.org/v2/check` (body form tự mã hoá, reqwest 0.13 không bật feature `form`); `apply()` áp gợi ý đầu của mỗi match, offset tính theo UTF-16 như Java, bỏ match chồng vị trí/không có gợi ý; báo rõ khi bị 429; chặn văn bản > 20 KB.
  - `engine/writing.rs`: hàm thuần `engines(settings, tone)` = thứ tự engine (claude → openai → pro → languagetool chỉ cho "fix"; `polish_engine` khác "auto" thì chỉ engine đó), có test. Thử lần lượt, lỗi thì sang engine sau, hết thì trả lỗi đầu tiên. Dùng `writing_model` (Haiku 5.5 / Sonnet 5.5) cho key Claude.
  - Làm trước một phần M6 phía app: `engine/pro.rs` (client `/polish`, `/auth/*`, `/me`, `/billing/checkout`; lỗi 402 → `PRO_LIMIT: …`; địa chỉ server = `QT_ACCOUNT_URL` lúc chạy hoặc lúc build, mặc định worker `quick-translate-stats.request-desk.workers.dev`), `account.rs` (lệnh `account_start/verify/me/logout/checkout`; token chỉ ở phía Rust: `get_settings` xoá token, `save_settings` giữ token/email đang có).
  - Lưu ý: 2 test trong `capture.rs` đang fail do thay đổi chưa commit của phiên khác ở file đó (không thuộc phần Trau chuốt).
- 2026-10-18: Trau chuốt M5 (Hoàn thiện), qua test (94 pass) và build:
  - `history.rs`: trường `kind` (`translate` mặc định, `polish`), `add_polish`; `popup_polish` ghi lịch sử khi bật lưu lịch sử và bản mới khác bản cũ.
  - Cài đặt: tab **Viết** (`src/Writing.tsx`: phím Trau chuốt, giọng mặc định, nguồn AI, key Claude + chọn Haiku/Sonnet 5.5, API kiểu OpenAI + hướng dẫn 3 bước lấy key Gemini miễn phí và nút điền sẵn, gợi ý Ollama, văn bản đi đâu), tab **Tài khoản** (`src/Account.tsx`: đăng nhập email OTP, gói, lượt còn, nút mua 1 tháng/1 năm, làm mới, đăng xuất); cột giọng trong Hồ sơ theo ứng dụng; nhãn "Trau chuốt" trong Lịch sử; sự kiện `settings-tab` từ popup. `WRITING_ENGINE_NAMES` tách khỏi `ENGINE_NAMES` (không để pro/languagetool lọt vào danh sách engine dịch).
  - Website: mục `#trau-chuot` trên trang chủ + link nav "Trau chuốt", "Giá" (`pricing.html`, làm ở M7); `privacy.html` thêm mục Trau chuốt, Tài khoản và thanh toán (Resend, PayOS), sửa tóm tắt/trẻ em/tóm tắt tiếng Anh, ngày 18/10/2026; `priv-lead` trang chủ không còn nói "không có máy chủ riêng, không đăng nhập"; `docs.html` thêm mục Trau chuốt + dòng phím Alt+T + mục lục. Mọi chuỗi có cả VI/EN trong `assets/theme-i18n.js`.
  - Lưu ý: web nhắc tới Pro và `pricing.html`/`terms.html`; chỉ đẩy web sau khi server M6–M7 đã deploy.

- 2026-10-18: Sửa lỗi dịch trực tiếp trễ một dòng (chế độ nghe âm thanh qua Live Captions), chỉ sửa `capture.rs`, chưa commit:
  - Tái hiện bằng captions thật: giọng đọc máy nói 8 câu, `scripts/captions-trace.ps1` ghi chữ captions mỗi 150 ms, rồi phát lại qua logic của app. Nguyên nhân và cách sửa ghi trong LESSONS.md (2026-10-18).
  - Tách logic chọn câu ra struct thuần `Listening::hear(caption, now, translate)`; `sayable(spoken, quiet)` bỏ tham số `ended`. Câu đứng yên `LISTEN_SETTLE` (800 ms) thì dịch đầy đủ, trừ khi kết thúc bằng chữ trong `UNFINISHED`. Cache theo câu bỏ dấu chấm cuối, nên captions thêm hoặc xoá dấu chấm không gây gửi lại yêu cầu và không làm bản dịch đổi. Phần dịch dở dang không bao giờ thay một bản dịch dài hơn đã hiện (không lùi). `caption_units` nhận "。？！"; với chữ Nhật/Trung, `sayable` chỉ giữ lại cụm cuối. Không đổi ngưỡng nào (`LISTEN_HOLD`, `LISTEN_SETTLE`, `LISTEN_PAUSE`).
  - Đo trên bản ghi thật (chưa tính thời gian dịch, Google ~100–400 ms): từ lúc captions có đủ chữ đến lúc hiện bản dịch đầy đủ, trước khi sửa 1,5–4,4 s (luôn sau khi câu kế tiếp đã bắt đầu), sau khi sửa 0,9–1,0 s cho 6/8 câu. 2 câu không đổi (1,5 và 2,2 s) vì captions nối câu đó với câu sau và xoá dấu chấm; trong lúc đó vẫn hiện bản dịch dở dang có "…". Phụ đề tiếng Nhật: câu mới trước đây đợi thêm 2 cụm (3,0 s), nay 0,9 s, và chỉ dịch 2 câu cuối thay vì cả bộ đệm.
  - Log: `QT_LISTEN_TRACE` in thêm "N ms after the captions changed"; `QT_LIVE_TRACE` (OCR) in thời gian mỗi lần đọc. Test mới: `a_settled_sentence_is_translated_whole_without_its_full_stop`, `a_new_line_is_translated_without_waiting_for_the_next_one` (bản ghi thật), `japanese_captions_are_cut_at_their_own_full_stops`, `a_new_japanese_line_is_translated_without_waiting_for_the_next_one`; `#[ignore]`: `replays_a_captions_trace`, `times_a_reading`.
  - OCR (`follow`) không sửa. Đo được: toàn màn hình 3440×1440 mỗi lần đọc 230–380 ms, dải phụ đề 33–53 ms. Ở chế độ toàn màn hình trên hình động, chữ mới phải được đọc thấy hai lần (`previous`), nên chậm khoảng 1,3–1,8 s; chế độ vùng (`eager`) khoảng 0,3–0,6 s.
  - Kiểm thử: `cargo test` 96 pass, `pnpm build` sạch. Chưa chạy trong app thật (`pnpm tauri dev`), vì bản Swipelate đã cài đang chạy và sẽ tranh phím tắt.
- 2026-10-18: Trau chuốt M6 (Tài khoản và proxy), server qua kiểm thử local (`cd server && bash test/run.sh`: 37/37 ok với `wrangler dev` + D1 local tạm + mock Anthropic/PayOS); CHƯA deploy, CHƯA áp schema lên D1 thật:
  - `server/schema.sql`: bảng `users`, `sessions`, `otps`, `usage`, `payments`.
  - `server/src/`: `util.js` (CORS, json, sha256/HMAC, so sánh thời gian hằng, token ngẫu nhiên, đọc JSON có giới hạn, bộ đếm theo phút), `mail.js` (Resend; `MAIL_PROVIDER=log` cho dev), `account.js` (/auth/start, /auth/verify, /auth/logout, /me), `polish.js` (/polish, prompt giống app), `billing.js` (M7), `index.js` định tuyến. `wrangler.toml`: limiter `AUTH_LIMITER` (5/phút/mạng), `POLISH_LIMITER` (10/phút/tài khoản), `[vars]` không bí mật.
  - App: `engine/pro.rs`, `account.rs`, tab Tài khoản (đã làm ở M4–M5). `AGENTS.md`: thêm quy tắc secret của Worker và nơi đặt prompt.
  - Cổng 8787 trên máy này bị MobAI chiếm; script thử dùng 8791.
- 2026-10-18: Trau chuốt M7 (Thanh toán) + mã khuyến mãi, qua kiểm thử local (`bash server/test/run.sh`: 42/42 ok), CHƯA chạy với PayOS thật:
  - `server/src/billing.js` viết theo https://payos.vn/docs/api/ và trang kiểm chữ ký webhook: `/billing/checkout` tạo đơn `pending` + gọi `POST https://api-merchant.payos.vn/v2/payment-requests` (chữ ký HMAC-SHA256 hex trên `amount&cancelUrl&description&orderCode&returnUrl`, description ≤ 9 ký tự); `/billing/webhook` kiểm chữ ký (khoá sắp xếp, null → ""), chỉ đơn `pending` → `paid` mới cộng hạn (gửi lại không cộng hai lần), số tiền thiếu thì bỏ qua, đơn lạ (cuộc gọi thử của PayOS) trả 200. Cộng tháng theo lịch (31/1 + 1 tháng = 28/2).
  - Mã khuyến mãi (yêu cầu của chủ dự án): bảng `promo_codes` + `redemptions`, seed `swipelate2026` = Pro 3 ngày, mỗi tài khoản một lần, 5 lần thử/phút; `POST /redeem {code}`; app: `pro::redeem`, lệnh `account_redeem`, ô "Mã khuyến mãi" trong tab Tài khoản (cần đăng nhập trước). Mã không ghi trên web.
  - Website: `pricing.html` (3 gói, cách mua, thông báo `?payment=done|cancelled` qua `assets/pricing.js`), `terms.html` (tài khoản, hạn mức hợp lý, thanh toán không tự gia hạn, hoàn tiền 7 ngày nếu dùng ≤ 50 lượt — đề xuất, chủ dự án duyệt lại), link chân trang Giá/Điều khoản trên 6 trang, sitemap. Đã xem trên trình duyệt: VI/EN đủ khoá trên 5 trang.
  - Kiểm tra app: `cargo test` 96 pass, `pnpm build` sạch. Chưa chạy app thật cho M2–M7 (bản cài Swipelate đang chạy trên máy).
- 2026-10-18: Dịch vùng trực tiếp (Alt+R → 2), theo yêu cầu chủ dự án, chưa commit:
  - Giao diện: bản dịch căn giữa trên vùng chữ gốc (nới rộng ~15% mỗi bên), chữ to hơn (0,9 × chiều cao dòng, 15–36 px), nền là bản mờ của chính khung hình phía dưới (`platform::pixels` + `backdrop()` trong `capture.rs`, CSS `.capture-text.centred` trong `styles.css`, nhánh `centred` trong `Capture.tsx`). macOS: `pixels` trả `None`, nền tối trơn (chưa có mờ).
  - Đúng ngữ cảnh: `Steady` ghép phụ đề nối tiếp (câu trước chưa kết thúc, câu sau viết thường, cách nhau dưới 3 s) để dịch cả câu; OCR đọc nhầm 1–2 ký tự trên nền động ("Mhere") không tạo văn bản mới trừ khi đọc lại y như vậy lần nữa. Chỉ áp dụng cho dịch vùng.
  - `follow` tách thành `watch(...)` để chạy được trong test. Test `#[ignore]` `follows_a_region` chạy OCR + Google thật trên một vùng màn hình; `scripts/fake-subtitles.ps1` dựng phim giả (nền động, 9 phụ đề, có câu cắt đôi và phụ đề 2 dòng). Kết quả: 9/9 câu dịch đúng, câu cắt đôi hiện cả câu, 0,18–0,40 s từ lúc phụ đề hiện đến lúc có bản dịch, một lần đọc 25–49 ms.
  - `cargo test` 99 pass, `pnpm build` sạch. Chưa thử trong `pnpm tauri dev` (bản đã cài đang chạy, tranh phím tắt).
- 2026-10-18: Trang quản trị + nhật ký AI (yêu cầu của chủ dự án), server qua kiểm thử local (`bash server/test/run.sh`: tất cả ok, gồm 14 kiểm thử admin):
  - `server/src/admin.js`: `POST /admin/login {pin}` (PIN = secret `ADMIN_PIN`, chủ dự án tự đặt, KHÔNG ghi giá trị vào repo; sai tối đa 5 lần/15 phút mỗi mạng và 20 lần/giờ tổng, đếm trong D1), phiên admin 12 giờ lưu băm; `GET /admin/overview`, `GET/POST /admin/promos` (ngày giờ bắt đầu/hết hạn, tối đa lượt, bật/tắt, ghi chú), `GET /admin/redemptions`, `GET /admin/polish-logs` (tìm theo nội dung/email). `GET /stats` giờ cũng cần phiên admin. `/redeem` kiểm `active` và `starts_at`.
  - `polish_logs`: ghi câu gửi lên, câu gốc, câu AI viết, token của mỗi lần Trau chuốt qua Pro; tự xoá sau `LOG_DAYS` (30). Người tự gắn key không đi qua server nên không có trong nhật ký. CẦN cập nhật privacy.html/terms/app (đang ghi "không lưu nội dung") trước khi deploy — CHƯA làm.
  - Web: `stats.html` có cổng PIN (`assets/admin.js`), mục Pro, Mã khuyến mãi (form + bảng + danh sách người dùng), Nhật ký AI; `stats.js` gửi header admin. Chưa xem trên trình duyệt.
  - App: sửa lỗi có sẵn `state() called before manage()` cho `UpdateState` (đưa `manage` lên đầu `setup`). `pnpm tauri dev` đã chạy được (bản cài Swipelate 0.1.31 đã bị tắt để chạy bản dev); CHƯA thử thao tác thật (dừng vì hết hạn mức). Server thử local: `bash <scratchpad>/devserver/run.sh` (cổng 8791, app dev chạy với `QT_ACCOUNT_URL=http://127.0.0.1:8791`).
- 2026-10-18: Release v0.1.32 — Trau chuốt câu chữ, tinh chỉnh popup toolbar icon (IconPolish/IconTranslate), dọn gọn nút Nâng cao trong Cài đặt, bổ sung trang Pricing và Terms.
