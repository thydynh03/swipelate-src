# Swipelate cho YouTube

Tiện ích mở rộng cho Chrome / Edge: hiển thị phụ đề dịch và song ngữ tức thì trên YouTube (`/watch`, Shorts và trình phát nhúng), kèm tra từ điển, lưu flashcard, bản chép lời tương tác và tuỳ chọn giao diện.

## Cài đặt (Load unpacked)

1. Mở `chrome://extensions` trên Chrome (hoặc `edge://extensions` trên Edge).
2. Bật **Developer mode** (Chế độ dành cho nhà phát triển).
3. Bấm **Load unpacked**, chọn thư mục `extension` này.
4. Mở một video YouTube có phụ đề để sử dụng ngay.

## Cách sử dụng

- **Popup tiện ích**: Bấm biểu tượng Swipelate trên thanh công cụ trình duyệt để:
  - Chọn ngôn ngữ đích (`vi`, `en`, `ja`, `ko`, `zh-Hans`, `zh-Hant`, `fr`, `de`, `es`, `ru`, `th`) và kênh phụ đề nguồn.
  - Bật/tắt phụ đề dịch cho tab hiện tại hoặc bật tự động cho video mới.
  - Chọn chế độ cài sẵn (**Xem hiểu** hoặc **Học ngoại ngữ**), chế độ hiển thị (**Song ngữ**, **Chỉ bản dịch**, **Chỉ phụ đề gốc**), thứ tự dòng, cỡ chữ, độ mờ nền và vị trí neo.
  - Chuyển ngôn ngữ giao diện **VI / EN**, quản lý đồng bộ trình duyệt hoặc mở trang **Tài khoản & Thẻ** để đăng nhập đồng bộ từ vựng.
- **Nút trên trình phát YouTube**:
  - Nút bật/tắt một chạm (`VI` / `SW:OFF`) để bật hoặc tắt nhanh trên video đang xem.
  - Nút bánh răng (`⚙`) mở bảng tuỳ chọn nhanh (đổi chế độ hiển thị, ngôn ngữ đích, kênh phụ đề, chế độ học, khoá/đặt lại vị trí, xem lại hướng dẫn).
  - Nút **Lời thoại** mở bảng bản chép lời tương tác (tìm kiếm có hỗ trợ bỏ dấu tiếng Việt, bấm mốc thời gian để tua, xuất `.srt`/`.vtt`/`.txt`).
  - Nắm tay kéo thả ở phía trên khung phụ đề để di chuyển khung phụ đề trong vùng an toàn của trình phát.
- **Chế độ học & Tra từ**:
  - Bật tra từ khi bấm/rê chuột lên từ ở dòng phụ đề gốc để xem nghĩa, phiên âm, phát âm, mở Cambridge/Oxford và lưu thành flashcard.
  - Hỗ trợ làm mờ bản dịch, tạm dừng khi rê chuột, tự dừng sau mỗi câu thoại và lặp câu.
- **Phím tắt mặc định trên trình phát**:
  - `Alt+Shift+S`: Bật / tắt phụ đề dịch
  - `Alt+Shift+Left`: Lùi về câu thoại trước
  - `Alt+Shift+R`: Nghe lại câu thoại hiện tại
  - `Alt+Shift+P`: Bật / tắt tự dừng sau mỗi câu thoại

## Cách hoạt động & Tuỳ chọn dự phòng

- Mặc định tiện ích chạy độc lập ngay trên trình duyệt: đọc yêu cầu phụ đề `/api/timedtext` của trình phát YouTube và tải bản dịch (cùng bản gốc nếu bật song ngữ) mà không gửi nội dung video ra ngoài.
- **Dịch dự phòng qua máy chủ Swipelate (tuỳ chọn)**: Chỉ hoạt động khi bạn chọn hoặc cho phép rõ ràng trong phần **Nguồn dịch & Dự phòng** của popup (áp dụng hạn mức theo tài khoản).
- **Kết nối ứng dụng Swipelate Desktop trên Windows (tuỳ chọn)**: Có thể ghép nối qua mã 6 số với ứng dụng Swipelate Desktop đang chạy ở `http://127.0.0.1:43123` (chỉ xin quyền truy cập cục bộ khi bạn bấm ghép nối) để dịch bằng engine trên máy. Nếu ứng dụng Desktop chưa chạy hoặc mất kết nối, tiện ích giữ nguyên trạng thái rõ ràng và chỉ chuyển sang dự phòng trực tuyến nếu bạn đã cho phép.

## Giới hạn & Liên hệ

- Video không có bất kỳ kênh phụ đề nào (kể cả phụ đề tự động) thì không có nội dung để dịch.
- Một số trình phát nhúng bên thứ ba có thể bị giới hạn quyền truy cập iframe; khi đó tiện ích hiển thị liên kết **Mở trên YouTube**.
- Nếu gặp lỗi hoặc cần góp ý, vui lòng gửi thông tin qua trang liên hệ của Swipelate: https://swipelate.com/contact.html
