# Bộ nội dung Google Play — Swipelate Android

Hướng dẫn ký, Data safety và phát hành: [docs/PLAY-STORE.md](../../docs/PLAY-STORE.md). Chỉ chuẩn bị file cục bộ; chưa tải lên Play Console.

## Văn bản

Chép nội dung file vào trường tương ứng, không chép tên file:

| Locale Play | Thư mục | Title | Short | Full |
| --- | --- | --- | --- | --- |
| Vietnamese (`vi`) | `vi/` | 29/30 | 70/80 | 2.000/4.000 |
| English (United States) (`en-US`) | `en-US/` | 26/30 | 76/80 | 2.263/4.000 |

Số ký tự bỏ newline cuối file. Nội dung phản ánh bản mobile: gói offline chỉ Anh–Việt, đọc web chỉ dịch nội dung được hỗ trợ, quota beta dùng chung, Trau chuốt đang tắt. Kiểm tra lại listing nếu đổi cờ server. Không dùng mô tả desktop cho bản Android.

## Ảnh điện thoại

Ảnh PNG 1080×1920, giao diện sáng, cỡ chữ hệ thống 100%, chụp Flutter UI đang chạy trên Pixel 7 emulator Android API 35. Mỗi ngôn ngữ có sáu ảnh theo thứ tự:

1. `01-welcome.png`: giới thiệu lần đầu.
2. `02-translate.png`: câu tiếng Anh và bản dịch tiếng Việt.
3. `03-offline.png`: cài đặt giao diện và quản lý gói offline, trạng thái model thật của emulator.
4. `04-web-reader.png`: màn vào Đọc web và phạm vi hỗ trợ, không giả lập kết quả website ngoài.
5. `05-selected-text.png`: màn dịch nhanh dùng chung với Android PROCESS_TEXT/SEND.
6. `06-photo-ocr.png`: nhận diện chữ thật bằng ML Kit từ ảnh mẫu tạo cục bộ.

Ảnh VI ở `screenshots/vi/`, EN ở `screenshots/en/` (chọn cho locale `en-US` trong Console). Icon Play đã có ở `icon-512.png`; feature graphic 1024×500 chưa thuộc bộ ảnh điện thoại này, chủ dự án cần bổ sung trước khi gửi.

### Chụp lại

Từ repo, có một emulator Android đang chạy:

```powershell
adb devices
adb -s emulator-5554 shell wm size 1080x1920
adb -s emulator-5554 shell cmd uimode night no
adb -s emulator-5554 shell settings put system font_scale 1.0
Set-Location mobile
flutter drive --driver=test_driver/play_screenshots.dart --target=integration_test/play_screenshots_test.dart -d emulator-5554 --dart-define=SCREENSHOT_LOCALE=vi
flutter drive --driver=test_driver/play_screenshots.dart --target=integration_test/play_screenshots_test.dart -d emulator-5554 --dart-define=SCREENSHOT_LOCALE=en
Set-Location ..
python store/play/prepare_screenshots.py
```

Ghi lại kích thước/theme/font trước khi thay và khôi phục giá trị ban đầu sau khi xong (`wm size reset` chỉ khi trước đó không có override). Driver ghi trực tiếp vào `store/play/screenshots/`; không dùng dịch vụ upload. Test dùng app/widget thật và native ML Kit OCR, nhưng mock HTTP, preferences và đầu vào intent để ảnh nhất quán, không dùng dữ liệu cá nhân, tài khoản hay quota production. Đây là ảnh tính năng với dữ liệu mẫu, không phải bằng chứng API production hoặc Android intent đã được kiểm tra end-to-end. Màn share dùng widget thật nhưng không có ứng dụng khác nằm phía sau. Không tải model trong bài test.

Sau mỗi lần chụp, xem đủ sáu ảnh: không bàn phím, không lỗi, không nội dung bị cắt ngoài ý muốn, đúng locale, đúng theme và kích thước. Không đưa ảnh có thông báo Trau chuốt thành quảng cáo tính năng đã mở. Bản cài của `flutter drive` là bản kiểm thử: build lại `lib/main.dart` bằng release command trong hướng dẫn trước khi tạo AAB phát hành.
