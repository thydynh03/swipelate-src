# Kế hoạch hoàn thiện app mobile Swipelate (UX là ưu tiên số 1)

Hiện trạng (02/12/2026): Flutter 3.38, 5 file trong `mobile/lib` (~2.500 dòng). Có 3 tab Dịch / Đọc web / Trau chuốt, dịch offline (ML Kit), chụp ảnh để dịch (OCR), share-in. Server mobile đã chuẩn bị trên nhánh `feat/mobile-enable` (chưa deploy). Máy chưa có emulator/thiết bị nào kết nối.

Nguyên tắc: mỗi milestone đủ nhỏ để Codex làm xong trong khoảng 10 phút. Milestone nào làm đổi giao diện thì phải chụp màn hình trên emulator để kiểm tra, không chỉ chạy test. Icon chỉ dùng SVG hoặc Material Icons, không dùng emoji.

## Giai đoạn A: Nền tảng (làm trước, khoảng 1 phiên)
- A1. Dựng Android emulator (Pixel 7, API 35), chạy `flutter run`, chụp màn hình từng tab. Ghi các lỗi giao diện và lỗi crash đang có vào `docs/MOBILE-UX-AUDIT.md`.
- A2. Deploy server mobile (`feat/mobile-enable`, chờ bạn duyệt). Gọi thử API thật từ app.
- A3. Tách `main.dart` và các view lớn thành `screens/`, `widgets/`, `theme/` để các bước UX sau sửa dễ hơn. Không đổi hành vi.

## Giai đoạn B: Hệ thống thiết kế
- B1. Gom màu, chữ, khoảng cách, bo góc vào `theme/tokens.dart`, đồng bộ với desktop và web (minimal, màu trung tính, một màu nhấn). Có chế độ sáng và tối theo cài đặt máy.
- B2. Bộ component dùng chung: nút, ô nhập, thẻ kết quả, thanh chọn ngôn ngữ, toast, các trạng thái rỗng / đang tải / lỗi.
- B3. Hỗ trợ cỡ chữ lớn của hệ thống (text scale 200%), vùng chạm tối thiểu 48dp, nhãn cho TalkBack, độ tương phản đạt chuẩn AA.

## Giai đoạn C: UX từng luồng (trọng tâm)
- C1. **Dịch**: dán hoặc gõ thì dịch ngay (debounce), đổi chiều ngôn ngữ bằng một chạm, có copy / chia sẻ / nghe đọc, lịch sử gần đây, ngôn ngữ dùng gần nhất hiện lên đầu danh sách.
- C2. **Chụp ảnh**: mở camera nhanh, có khung chọn vùng chữ, hiện kết quả đè lên ảnh hoặc trong sheet bên dưới, chọn lại vùng được.
- C3. **Đọc web**: thanh địa chỉ gọn, bật/tắt "dịch khi cuộn" rõ ràng, có thanh tiến trình, xem song song bản gốc và bản dịch.
- C4. **Trau chuốt**: chọn giọng văn bằng chip, so sánh trước/sau, nút áp dụng / copy. Khi server tắt tính năng này thì hiện thông báo dễ hiểu.
- C5. **Share-in và chọn chữ** (Android `PROCESS_TEXT`): chọn chữ ở app khác, bấm "Swipelate" là dịch trong một bottom sheet nhỏ, không mở cả app. Đây là điểm mạnh nhất của app, ưu tiên cao.
- C6. **Offline**: quản lý gói ngôn ngữ (dung lượng, tải về, xóa), tự chuyển sang dịch offline khi mất mạng và có báo cho người dùng biết.

## Giai đoạn D: Lần đầu mở app và độ ổn định
- D1. Onboarding 3 màn: giá trị của app, cách chọn chữ để dịch, gói offline. Có nút bỏ qua.
- D2. Xử lý lỗi: mạng, hết hạn mức 20.000 ký tự/ngày (báo rõ và gợi ý dùng offline), không đủ quyền camera.
- D3. Hiệu năng: mở app nguội dưới 2 giây, không giật khi cuộn trang đọc web. Thêm widget test và integration test cho 3 luồng chính.
- D4. Đa ngôn ngữ giao diện (Việt / Anh) như bản desktop.

## Giai đoạn E: Thử thật rồi lên store
- E1. Nhờ 5–10 người dùng thật thử bản APK nội bộ. Gom góp ý về UX và sửa một vòng.
- E2. Google Play: icon, ảnh chụp màn hình, mô tả, chính sách quyền riêng tư (đã có trên web), mục Data safety, khóa ký app. Phát hành qua kênh Internal → Closed testing (tài khoản cá nhân mới phải có 12 người test trong 14 ngày) → Production.
- E3. App Store: cần máy Mac và tài khoản Apple Developer 99 USD/năm. Để sau khi bản Android ổn định.

## Thứ tự và ước lượng
A (1 phiên) → B (1–2 phiên) → C1, C5, C2 (UX quan trọng nhất) → C3, C4, C6 → D → E.
Mỗi phiên làm một giai đoạn. Kết quả ghi vào `docs/memory/PROGRESS.md`.

## Cần bạn quyết định
1. Deploy server mobile ngay (A2)?
2. Màu nhấn và phong cách: giữ giống desktop hay làm riêng cho mobile?
3. Lên Android trước và iOS sau, đồng ý không?

## Quyết định (02/12/2026)
- Deploy server mobile ngay.
- Phong cách giống desktop. Màu lấy theo logo; không dùng màu primary mặc định của Material làm nền giao diện.
- Android trước, iOS sau.
