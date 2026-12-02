# Swipelate Mobile

Flutter cho Android 7+ và iOS 15.5+. Giao diện tiếng Việt có ba tab **Dịch**, **Đọc web** và **Trau chuốt**. Dịch văn bản qua Google Translate, có thể tải mô hình Anh ↔ Việt trong **Cài đặt** để dùng ngoại tuyến trong app chính. [Cloud Translation API](https://cloud.google.com/translate)

## Chạy cục bộ

API mặc định trỏ `https://quick-translate-stats.request-desk.workers.dev`.
Hướng dẫn bật dịch trên Worker production và rollback:
[MOBILE-ROLLOUT.md](../docs/MOBILE-ROLLOUT.md). Phase 3 chuẩn bị mở dịch Google
không key, giữ Trau chuốt mobile tắt; chưa deploy chỉ bằng việc sửa repo.

```sh
flutter pub get
flutter analyze
flutter test
flutter run --dart-define=SWIPELATE_API=https://worker-cua-ban.example
```

Android có thể build APK thử qua `flutter build apk --debug`. Nếu Pub Cache và repo nằm trên hai ổ Windows khác nhau, tắt Kotlin incremental trong cấu hình Gradle cục bộ hoặc đưa Pub Cache về cùng ổ.

Trên macOS, chạy `flutter pub get`, cài CocoaPods và mở `ios/Runner.xcworkspace`. Chọn cùng một Apple Developer Team cho **Runner** và **TranslateAction**. Khi dùng Worker staging, đặt `SWIPELATE_API_URL` trên target **TranslateAction** và truyền cùng URL qua `--dart-define=SWIPELATE_API=...` cho app chính. Swift Action Extension dùng Vision OCR và dịch trực tuyến. TestFlight cần bản ký với quyền của chủ dự án.

## Đọc web thử nghiệm

Vào **Đọc web → Mở chương mẫu → Dịch khi cuộn**. Chương mẫu có văn bản và một ô thoại tiếng Nhật tải theo cuộn. Để mở rộng sau khi kiểm thử, truyền danh sách hostname chính xác qua `SWIPELATE_READER_HOSTS`. Dùng `SWIPELATE_READER_IMAGE_HOSTS` cho CDN hình ảnh đã kiểm chứng. Đọc web hỗ trợ đoạn văn và ảnh thông thường trong phần nội dung chính. Hình ảnh được nhận diện trên thiết bị, chỉ phần chữ được gửi để dịch. Các website đòi đăng nhập hoặc chặn truy xuất ảnh có thể dùng luồng chia sẻ chữ hay ảnh chụp.

## Nghiệm thu beta

- Chia sẻ chữ từ trình duyệt hoặc email, chia sẻ ảnh chụp và chọn một vùng OCR. Kiểm tra màn hình kết quả, sao chép và đóng trên cả hai nền tảng.
- Đọc chương mẫu rồi cuộn khỏi đoạn chữ và ảnh đã dịch. Cuộn lại, đổi **Gốc / Song ngữ** và mở lại chương. Dùng proxy thử nghiệm đếm yêu cầu dịch và xác nhận các mục đã có trong bộ nhớ đệm không gọi lại. Kiểm thử riêng chữ Nhật dọc trước khi công bố hỗ trợ.
- Tải gói offline, bật chế độ máy bay và thử cả hai chiều Anh ↔ Việt. Thử chuyển ngôn ngữ khi kết quả đang tải.
- Đăng nhập bằng tài khoản Pro trên Worker thử nghiệm. Dùng tình huống trả lời có giá, mã đơn và ngày giao. Kiểm tra cảnh báo, bản đối chiếu tiếng Việt, sao chép và hành vi hết lượt.
- Trong beta kín, so sánh ba luồng với công cụ quen dùng của 8–12 người mỗi nhóm. Ghi thời gian hoàn thành, số lần rời chương, lượt sao chép, lỗi và lượt dùng lại trong 7 ngày bằng quan sát và theo dõi tự nguyện.

Ảnh chụp và OCR được xử lý trên thiết bị. Dịch trực tuyến gửi chữ đã chọn đến Google qua Worker. Trau chuốt gửi bản nháp đến Anthropic qua Worker, dữ liệu sử dụng chỉ dùng để tính hạn mức. Bản dịch truyện được lưu cục bộ trên thiết bị.



## IPA beta qua MobAI

Trên máy macOS có Flutter, Xcode và CocoaPods, chạy bash ios/build-beta-ipa.sh từ thư mục mobile. Script đặt cùng URL beta cho Flutter và Action Extension, kiểm tra extension trong gói rồi in đường dẫn Swipelate-beta-unsigned.ipa. Có thể truyền SWIPELATE_BETA_URL khi dùng Worker khác. IPA này cần ký lại cho iPhone trước khi cài.
