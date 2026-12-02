# Mobile UX audit — A1, A3, B1 (2026-12-02)

## Phạm vi và bằng chứng

- Tiếp tục phần thay đổi dở dang trên `feat/mobile-ux-a`, gốc `main` tại `1ef9c63`. Server mobile đã live; phiên này không deploy, không đổi API/engine hay gửi OTP.
- `flutter emulators` báo không có emulator; `emulator -list-avds` không có kết quả trong môi trường shell hiện tại. Tuy nhiên `adb devices -l` tìm thấy `emulator-5554` đã chạy từ phiên trước. `adb -s emulator-5554 emu avd name` xác nhận `Swipelate_Pixel_7_API_35`; Android API 35, màn hình 1080×2400, 420 dpi (khoảng 411×914 dp), font scale 1.0.
- SDK trên PATH là `E:/Android/Sdk`; `ANDROID_HOME` và `mobile/android/local.properties` trỏ tới `C:/Users/ASUS/AppData/Local/Android/Sdk`. Process emulator dùng SDK thứ hai, headless/SwiftShader. Dùng thiết bị đang chạy, không tạo thêm AVD hay thay cấu hình máy.
- Đã chạy lại `flutter run -d emulator-5554 --no-pub` trong `mobile/`: build APK, cài và mở app thành công. Chuyển đủ ba tab, đổi chế độ hệ thống bằng `adb shell cmd uimode night no/yes`; không gặp crash, màn hình lỗi Flutter hay tràn bố cục ở các màn hình được chụp. Log có skipped frames khi khởi động debug/khởi tạo WebView; cần đo profile trên thiết bị thật ở D3, chưa kết luận hiệu năng production.
- Ảnh `before-*.png` giữ từ lần chạy bị ngắt, đã xem lại và đối chiếu theme cũ trong `main.dart` tại commit gốc. Ảnh `after-*.png` chụp lại trong phiên hoàn thiện này bằng `adb -s emulator-5554 exec-out screencap -p`, ghi stdout dạng bytes qua Python để tránh PowerShell làm hỏng PNG.
- Ảnh trước: [Dịch](mobile-ux-a/before-translate.png), [Đọc web](mobile-ux-a/before-reader.png), [Trau chuốt](mobile-ux-a/before-writing.png).
- Ảnh sau, sáng: [Dịch](mobile-ux-a/after-light-translate.png), [Đọc web](mobile-ux-a/after-light-reader.png), [Trau chuốt](mobile-ux-a/after-light-writing.png).
- Ảnh sau, tối: [Dịch](mobile-ux-a/after-dark-translate.png), [Đọc web](mobile-ux-a/after-dark-reader.png), [Trau chuốt](mobile-ux-a/after-dark-writing.png).
- Giới hạn: kiểm tra trực quan trạng thái đầu của ba tab, chưa đăng nhập, tải model, OCR ảnh thật, gửi share-in hay dịch trang thật. Chưa kiểm thử TalkBack, font 200%, landscape, iOS hoặc toàn bộ trạng thái bàn phím. Test API dùng mock; không coi đây là kiểm thử server production.

## Đã xử lý trong A3/B1

- P2 — Theme cũ dùng nền kem, tiêu đề serif 40 px và các vùng Material sinh từ seed; lệch phong cách desktop đã chốt. Thay bằng nền trung tính, sans serif hệ thống, tiêu đề 32 px, accent từ logo. Màu bề mặt khai báo rõ thay vì `ColorScheme.fromSeed`: `mobile/lib/theme/tokens.dart:3`, `mobile/lib/theme/tokens.dart:51`, `mobile/lib/theme/tokens.dart:75`. Cả ba tab sáng/tối đã được kiểm tra bằng ảnh.
- P2 — Màu, khoảng cách, bo góc và kiểu chữ rải trong các view khiến khó giữ nhất quán. Gom vào `AppColors`, `AppSpacing`, `AppRadius`, `AppTypography`; áp dụng cho navigation, form, button, chip, sheet, kết quả và lớp bản dịch chèn vào reader: `mobile/lib/theme/tokens.dart:28`, `mobile/lib/theme/tokens.dart:43`, `mobile/lib/theme/tokens.dart:233`, `mobile/assets/reader.js:8`.
- Lấy mẫu trực tiếp `src-tauri/icons/icon.png` (512×512, chỉ pixel alpha 255): coral `#ff5f6d` có 2.516 pixel, peach `#ffb199` có 4.721 pixel. `website/assets/icon.svg:2` xác nhận coral/amber `#ffc371` là hai đầu gradient; amber không xuất hiện nguyên giá trị trong raster đã nội suy. Dùng coral nguyên cho dấu hiệu thương hiệu, coral tối `#b8444e` (72% trên đen) cho chữ/nút sáng, peach cho accent tối; kiểm tra tương phản chữ/accent tối thiểu 4,5:1. Nền/border/text lấy từ `src/styles.css:1` và `src/styles.css:26`, không lấy accent xanh desktop.
- A3 — `main.dart` chỉ khởi tạo; `app.dart` nối theme và root; bốn màn trong `screens/`; language picker, photo sheet, offline settings, kết quả, attribution, copy feedback và wordmark trong `widgets/`; cache/failed-image tracking ở `services/reader_cache.dart`. Giữ logic dịch, OCR, auth, share, reader và các khóa lưu trữ; thay import và chuyển khai báo private thành public khi cần qua file: `mobile/lib/main.dart:9`, `mobile/lib/app.dart:9`, `mobile/lib/screens/home_screen.dart:16`.
- B1 — Theo sáng/tối của hệ thống, không mất tab/bản nháp khi đổi theme: `mobile/lib/app.dart:25`. Đã kiểm tra trên emulator và bổ sung widget test cho đổi brightness khi đang ở tab Trau chuốt rồi quay lại bản nháp Dịch: `mobile/test/widget_test.dart:15`.

## Còn lại cho các giai đoạn sau

- P2 / C1 — Gõ và Dán chỉ xóa kết quả cũ; phải bấm Dịch để chạy. Mũi tên giữa hai ngôn ngữ là icon tĩnh, chưa có swap; kết quả chưa có nghe/chia sẻ/lịch sử. Đây là hành vi hiện có, giữ nguyên trong A3: `mobile/lib/screens/translate_screen.dart:250`, `mobile/lib/screens/translate_screen.dart:266`, `mobile/lib/screens/translate_screen.dart:231`, `mobile/lib/widgets/translation_result.dart:44`.
- P2 / C1 — Giới hạn 5.000 ký tự chỉ báo sau khi bấm dịch, không có bộ đếm/giới hạn ở ô nhập: `mobile/lib/screens/translate_screen.dart:97`, `mobile/lib/screens/translate_screen.dart:246`.
- P2 / C2 — Chọn ảnh hiện mở thư viện, chưa có camera trực tiếp hay kéo khung crop. PhotoSheet cho chọn vùng OCR có sẵn và sửa chữ: `mobile/lib/screens/translate_screen.dart:147`, `mobile/lib/widgets/photo_sheet.dart:139`.
- P2 / C3 — Reader yêu cầu URL có `https://`; mặc định không có allowlist host nên chỉ chương mẫu bật được dịch khi cuộn. Thông báo hạn chế chỉ xuất hiện sau tải trang, còn mô tả đầu tab dễ khiến người dùng hiểu mọi trang đều dịch được. Giữ allowlist, cần cải thiện hướng dẫn: `mobile/lib/screens/reader_screen.dart:19`, `mobile/lib/screens/reader_screen.dart:86`, `mobile/lib/screens/reader_screen.dart:152`, `mobile/lib/screens/reader_screen.dart:527`, `mobile/lib/screens/reader_screen.dart:550`.
- P2 / C3 — Có cờ page loaded nhưng chưa có thanh tiến trình tải trang hoặc điều khiển back/forward trong UI: `mobile/lib/screens/reader_screen.dart:105`, `mobile/lib/screens/reader_screen.dart:408`.
- P2 / C4 — Trau chuốt vẫn dẫn vào đăng nhập dù mobile polish đang tắt. Chỉ khi gọi endpoint mới nhận thông báo API lỗi; nên thông báo trạng thái tính năng sớm. Không gửi mã hay thay gate trong phiên này: `mobile/lib/screens/writing_screen.dart:321`, `mobile/lib/screens/writing_screen.dart:351`, `mobile/lib/screens/writing_screen.dart:237`.
- P2 / B3 — Rủi ro cần đo tiếp: settings sheet dùng Column không cuộn trong sheet chiều cao mặc định; language picker có chiều cao cố định theo tỷ lệ viewport; OCR marker khai báo minimumSize 34×34. Chưa xác nhận hit box thực tế hoặc overflow ở chữ 200%/bàn phím: `mobile/lib/screens/home_screen.dart:97`, `mobile/lib/widgets/offline_settings.dart:48`, `mobile/lib/widgets/language_button.dart:60`, `mobile/lib/widgets/photo_sheet.dart:188`.
- P3 / C6 — Offline settings có trạng thái tải/sẵn sàng nhưng chưa có dung lượng, tiến độ tải chi tiết, danh sách gói hay xóa gói: `mobile/lib/widgets/offline_settings.dart:44`.

## Kiểm tra

- `flutter analyze`: không có issue.
- `flutter test --no-pub`: 10 test pass, bao gồm tương phản cả hai theme, đổi theme giữ state, dịch → phản hồi, giới hạn/chức năng Trau chuốt, iOS purchase policy và reader cache/failed images.
- Không đổi thứ tự engine; không emoji mới; icon UI dùng Material Icons. Chỉ commit cục bộ, không push/deploy.

## Đã sửa — B2/B3, C1/C5 (2026-12-02)

- Tiếp tục diff của phiên bị ngắt trên `feat/mobile-ux-c`; commit code sớm tại `f37c882`. Dùng lại theme tokens, nền trung tính và màu logo làm accent.
- B2/B3: có nút, ô nhập, thanh ngôn ngữ, thẻ kết quả, toast và trạng thái rỗng/đang tải/lỗi dùng chung. Nút và OCR marker tối thiểu 48dp, thêm nhãn semantics; settings cuộn được, thanh ngôn ngữ xếp dọc khi chữ lớn, picker tránh bàn phím. Attribution Google có nền sáng riêng để đọc được trong theme tối; thay ký hiệu hai chiều bị Android hiển thị thành emoji bằng chữ.
- C1: tự dịch sau 450ms, chờ IME hoàn tất, bỏ kết quả request cũ; dán, đổi chiều một chạm, copy/chia sẻ/nghe đọc Android. Đếm và giới hạn 5.000 Unicode code point; lưu tối đa 20 bản dịch trên thiết bị (hiện 5 mục gần nhất, có xóa), đưa 6 ngôn ngữ gần đây lên đầu.
- C5: `QuickTranslateActivity` trong suốt, launch mode standard, sheet gọn trên app nguồn; text share và PROCESS_TEXT không dựng HomeScreen. Có copy, đóng/quay lại, mở trong app; chỉ PROCESS_TEXT cho sửa mới có Thay thế và trả `RESULT_OK`/`EXTRA_PROCESS_TEXT`. Giữ luồng chia sẻ ảnh qua OCR.
- Audit P2: sửa hướng dẫn phạm vi reader; kiểm tra trạng thái polish bằng OPTIONS trước đăng nhập, hiển thị rõ khi server chưa bật. Camera/crop, tiến trình reader và quản lý dung lượng gói offline vẫn thuộc C2/C3/C6.
- Kiểm tra lại: `flutter analyze` không issue; `flutter test` **23 pass**, gồm debounce/IME, stale response, paste/swap/history, giới hạn Unicode, retry, compact entry, nhãn và vùng chạm, bố cục 200% cả hai theme và bàn phím. `flutter build apk --debug --no-pub` thành công, đã cài lại trên `emulator-5554` (API 35).
- Chụp bản cuối bằng `adb exec-out screencap -p` qua Python ghi bytes. Đã thử PROCESS_TEXT từ app probe có sẵn: Hello → Xin chào, app nguồn nhận result code -1; readonly ẩn Thay thế, đóng trả code 0. Share text mở sheet, copy hiện clipboard preview. Không có lỗi overflow/Flutter exception trong log kiểm tra.

| Màn hình | Sáng | Tối |
| --- | --- | --- |
| Dịch | [Ảnh](mobile-ux-c/final-light-translate.png) | [Ảnh](mobile-ux-c/final-dark-translate.png) |
| Ngôn ngữ | [Ảnh](mobile-ux-c/final-light-languages.png) | [Ảnh](mobile-ux-c/final-dark-languages.png) |
| Cài đặt | [Ảnh](mobile-ux-c/final-light-settings.png) | [Ảnh](mobile-ux-c/final-dark-settings.png) |
| Đọc web | [Ảnh](mobile-ux-c/final-light-reader.png) | [Ảnh](mobile-ux-c/final-dark-reader.png) |
| Trau chuốt | [Ảnh](mobile-ux-c/final-light-writing.png) | [Ảnh](mobile-ux-c/final-dark-writing.png) |
| PROCESS_TEXT | [Ảnh](mobile-ux-c/final-light-quick-process.png) | [Ảnh](mobile-ux-c/final-dark-quick-process.png) |
| Share text | [Đang dịch](mobile-ux-c/final-light-quick-share.png) | [Kết quả](mobile-ux-c/final-dark-quick-share.png) |
| OCR ảnh chia sẻ | [Đang nhận diện](mobile-ux-c/final-light-photo.png) | [Hai vùng chữ](mobile-ux-c/final-dark-photo.png) |

Ảnh 200% của ba tab và settings: `mobile-ux-c/final-{light,dark}-200-*.png`. [Kết quả trả về app nguồn](mobile-ux-c/final-process-result.png), [readonly](mobile-ux-c/final-light-quick-readonly.png), [copy](mobile-ux-c/final-light-copy-toast.png), [mở trong app giữ văn bản nguồn](mobile-ux-c/final-open-in-app.png). OCR ảnh thử nhận đúng hai vùng chữ; đã mở app từ sheet và xác nhận bản dịch. Ảnh không có tiền tố `final-` là bằng chứng trung gian giữ từ phiên trước, có thể chưa chứa các sửa cuối.

Giới hạn: semantics/touch target được kiểm tra tự động; chưa nghe và duyệt bằng TalkBack thật, chưa xác nhận âm thanh TTS, iOS, landscape hay hiệu năng production. Không tải lại model, không gửi OTP và không thay engine/server.

## Completed C4/C6 (2026-12-02)

- C4: tone chips, labeled before/after comparison, copy and apply to draft. Initial requested language is honored. A late polish POST 404 switches to feature-off guidance, keeps the draft and permits availability retry without prompting another login.
- C6: Anh-Viet pack size is explicitly approximate (30 MB), with download activity, ready state, delete confirmation and retry after failures. English is built into ML Kit; only the Vietnamese remote model is managed. Shared results, reader cache and writing back-translation display offline notices. Online translation remains the first attempt and resumes on the next successful request.
- Validation: flutter analyze clean; flutter test 32 passed. C4 widgets cover tone payload, comparison, clipboard, apply and 404 recovery. C6 widgets/native-channel mocks cover 200% text in both themes, download/delete/cancel/retry, network fallback, recovery and cached reader notices; service tests cover quota/outage, missing packs and unsupported languages. No new emulator screenshots, real model downloads or live polish calls in this session.

- 2026-12-02 (feat/mobile-d, D2): Completed interrupted network/quota/camera handling. HTTP 429 and 5xx are classified before JSON decoding; network/quota causes survive missing offline packs. Quota guidance states 20,000 characters/day and offers offline recovery. Camera denial explains system settings and gallery alternative. flutter analyze clean; flutter test 37 passed, including non-JSON 429, network failure without a pack, and denied-camera/gallery recovery. Emulator validation is grouped with D4/D3 below; no production calls, push or changes to out-setup.

## Completed D4 (2026-12-02)

- Finished the interrupted VI/EN migration using `flutter gen-l10n`, complete ARB catalogs and generated delegates. First launch follows the system's supported language, with English fallback. Settings offers System default / Vietnamese / English, persists the choice and preserves the current draft/tab. API error guidance, language names, onboarding, accessibility labels, photo and writing controls use the catalogs.
- Android shares error codes for Flutter to localize and receives the localized chooser title. Native intent labels, iOS permission descriptions and the native iOS action extension strings are generated by `python tool/generate_native_l10n.py`. The separate iOS extension and OS-owned permission/intent UI follow system language; the Flutter setting controls app UI. iOS compilation/runtime remains unverified on this Windows host.
- `flutter analyze` clean; `flutter test --no-pub`: **45 passed**. New tests cover ARB/placeholder parity, system changes, override persistence/restart, draft preservation, unsupported locale fallback, English quota guidance/request header, and VI/EN settings at 200% in both themes. The narrower 390dp test found a 12px app-bar wordmark overflow; a flexible scale-down wordmark fixes it without reducing body text or touch targets.
- Debug APK built and installed on the existing API 35 emulator. Observed system English, switched to Vietnamese in Settings, and checked scrollable settings at 200% in both themes: [English translate](mobile-ux-d/d4-en-translate-200.png), [English settings](mobile-ux-d/d4-en-settings-200.png), [Vietnamese dark settings](mobile-ux-d/d4-vi-settings-dark-200.png). These captures precede only the narrow-wordmark fix, verified by the new tests. Older `d4-current.png` is an interrupted-session capture, not final evidence.

## Completed D3 flow tests (2026-12-02)

- Continued the partial D3 changes after D4 commit `a01941b`; no app UI or engine changes. Added the Flutter SDK integration-test dependency, two share-in widget regressions and three Android integration scenarios. Existing translate/photo widget tests remain part of the full suite.
- Share regressions check that a new share discards an older pending result, clears PROCESS_TEXT replacement permission, stores only the current history entry and bypasses onboarding; an invalid-image error is localized and clears when a new text share arrives.
- Device scenarios cover typing/debounce, HTTP payload/result, native clipboard, language swap/history; compact share copy and replace/open-in-app payloads; and generated-image decoding/cropping, real Latin ML Kit OCR, region selection/reselection, translation and use-text return. HTTP, preferences and external intent delivery are fixtures; this does not validate real Android activity result delivery, disk persistence, production translation or iOS. Commands and boundaries are in `mobile/integration_test/README.md`.
- Validation: `flutter analyze` clean; `flutter test`: **47 passed**; `flutter test integration_test/main_flows_test.dart -d emulator-5554 --no-pub`: **3 passed** on the existing Android 15/API 35 x64 emulator. The successful integration run took **27 s** after build/install (Gradle **18.4 s**, install **2.009 s**). These are test/build durations, not startup latency.
- The first device run exposed test-harness assumptions: the lazy translation list had disposed the offscreen swap control, and a copy snackbar covered the next share action. The harness now scrolls the lazy list, centers controls, waits for snackbar dismissal and treats missed taps as failures. All three scenarios passed after these fixes.
- Profile startup: `flutter run --profile -d emulator-5554 --no-pub --trace-startup` completed on the same API 35 x64/headless emulator. One launch measured **506.558 ms** to framework initialization, **1,348.427 ms** to the first built frame and **1,603.722 ms** to the first rasterized frame, relative to Flutter engine entry. Raw summary: [d3-startup-info.json](mobile-ux-d/d3-startup-info.json). This sample is below 2 s for engine-to-frame timing, but excludes Android process/activity startup before engine entry and does not establish end-to-end cold-start acceptance. The emulator logged 42 skipped frames during launch. Reader scrolling/frame budgets and physical-device repeated cold launches remain unmeasured.
- Profile build took **86.7 s**, then installed in **1.101 s**. Kotlin incremental compilation reported the existing Windows C:/Pub-cache versus E:/repo root mismatch and recovered via its compiler fallback; the profile build and startup trace still exited successfully. No build configuration was changed. No production translation, OTP, push or deploy was performed.
