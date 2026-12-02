# Phiên bản theo thiết bị

Chủ dự án chạy migration D1 `server/device-release.sql` trước khi dùng. Migration thêm bảng chỉ định và audit bất biến; mỗi lần ghi audit áp dụng thay đổi trong cùng giao dịch. Chưa chạy migration: mọi thiết bị vẫn dùng stable, admin chỉ đọc danh sách rỗng và không thể lưu.

Để phát hành beta, đồng bộ version trong package.json, src-tauri/Cargo.toml, src-tauri/tauri.conf.json (và Cargo.lock), ví dụ 0.1.44-beta.1. Khi chủ dự án chủ động tạo và đẩy tag v0.1.44-beta.1, workflow release tạo prerelease và không đánh dấu latest. Các tag chứa dấu '-' đều được workflow xử lý như prerelease. Không dùng beta làm bản stable.

Trong stats.html, đăng nhập quản trị, bấm mã máy ở bảng khách truy cập (app) hoặc dán toàn bộ mã telemetry vào phần “Phiên bản theo thiết bị”. Nhập tag chính xác và lý do, rồi lưu. Tag được chấp nhận: vX.Y.Z hoặc vX.Y.Z-beta.N, không có số 0 thừa ở đầu. Tag phải có bản phát hành và bộ cài tương ứng. List giới hạn 1.000 chỉ định gần nhất.

Để rollback, chỉ định tag cũ. App ghi rõ “Phiên bản do quản trị viên chỉ định” và phiên bản hiện tại → phiên bản đích; người dùng vẫn bấm cài. SHA-256 và cơ chế chữ ký Ed25519 hiện có áp dụng như cũ. Nhập stable để xóa chỉ định; stable chỉ đề nghị bản mới hơn, nên máy đang ở beta cao hơn có thể cần chỉ định một tag stable cụ thể để hạ phiên bản.

GET /update/channel?id= chỉ trả {tag} hoặc {} và không cache; giới hạn 10 lần/phút/mạng (bộ đếm Worker và binding hiện có với khóa riêng). ID không hợp lệ, không có chỉ định hoặc bảng chưa tồn tại trả {}. Lỗi truy vấn channel khiến app im lặng dùng stable. Khi đã nhận tag nhưng không tải được release tương ứng, app báo lỗi thay vì tự chọn bản khác.

API quản trị: GET /admin/device-release; POST cùng đường dẫn với device_id, tag (hoặc stable để clear), reason và request_id duy nhất. Cùng cơ chế Bearer session như admin khác; audit lưu hash session, lý do, trước/sau. Gửi lại request_id cùng nội dung không ghi thêm; nội dung khác trả 409.

Thiết bị tắt thống kê sử dụng hoặc đang chạy bản trước tính năng này không thể nhắm đến. Không có đăng nhập hay xác minh quyền sở hữu trên endpoint công khai: mã ẩn danh là khóa tra cứu, ai biết mã có thể đọc tag của mã đó; không trả metadata hay danh sách máy. Việc hạ phiên bản giữ dữ liệu người dùng, nên định dạng settings và dữ liệu phải tương thích ngược. Bản cũ thiếu chữ ký phù hợp sẽ bị cơ chế xác minh hiện có từ chối. Chưa triển khai migration hay phát hành trong thay đổi này.
