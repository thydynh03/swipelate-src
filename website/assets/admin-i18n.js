// Owner dashboard copy only. Server-provided content is never interpreted as HTML.
(() => {
  const pairs = {
    'Tất cả':'All','Hết hạn':'Expired','Trước':'Previous','Sau':'Next','ID tài khoản':'Account ID','Thao tác':'Action',
    'Cấp Pro':'Grant Pro','Gia hạn Pro':'Extend Pro','Đăng xuất mọi thiết bị':'Sign out all devices','Thu hồi Pro':'Revoke Pro',
    'Ghi chú hoàn tiền (không chuyển tiền)':'Refund note (no transfer)','Số ngày':'Days','ID thanh toán (ghi chú hoàn tiền)':'Payment ID (refund note)',
    'Lý do bắt buộc':'Required reason','Áp dụng':'Apply','Cấp / gia hạn cộng ngày từ hạn hiện tại hoặc hôm nay. Hoàn tiền chỉ lưu ghi chú.':'Grant / extend adds days from the current expiry or today. Refunds only record a note.',
    'Tài khoản đã đăng ký':'Registered accounts','Tất cả gói':'All plans','Đang Pro':'Active Pro','Hết hạn Pro':'Expired Pro','Miễn phí':'Free',
    'Doanh thu VND đã thanh toán, theo tháng UTC':'Paid revenue in VND, by UTC month','Đã thanh toán':'Paid','Chờ thanh toán':'Pending','Lọc':'Filter',
    'Giá gói Pro':'Pro pricing','Gói':'Plan','Giá':'Price','Giá VND':'Price in VND','Số tháng':'Months','Lý do':'Reason','Lưu giá':'Save price',
    'Mã khuyến mãi':'Promo codes','Mã':'Code','Số ngày Pro':'Pro days','Tối đa lượt (0 = không giới hạn)':'Max uses (0 = unlimited)',
    'Bắt đầu':'Starts','Đang bật':'Enabled','Ghi chú':'Note','Lưu mã':'Save code','Nhập mới':'New code',
    'Các mã (bấm một dòng để sửa, bấm số người dùng để xem danh sách)':'Codes (select a row to edit, or a user count to see the list)',
    'Tất cả trạng thái':'All statuses','Đang dùng được':'Available','Không hoạt động':'Inactive','Người đã dùng mã':'Code redemptions',
    'Mỗi máy mỗi ngày một dòng, giữ 30 ngày':'One row per device per day, retained for 30 days',
    'Dòng tô màu: máy lạ. Bấm "Máy tôi" để đánh dấu máy của bạn, kể cả khi đổi mạng':'Highlighted rows: other devices. Select "My device" to mark yours, even when changing networks',
    'App và web':'App and web','Chỉ app':'App only','Chỉ web':'Web only','Chỉ máy lạ':'Other devices only','Đã gỡ app':'Uninstalled',
    'Quay lại sau khi gỡ':'Returned after uninstall','Ngừng dùng':'Inactive','Nhật ký AI':'AI logs',
    'Các lần Trau chuốt qua máy chủ: tài khoản, thời gian và số token; không lưu nội dung':'Server polish calls: account, time and token counts; content is not stored',
    'Tìm':'Search','Xem thêm':'Load more','Lượt Trau chuốt mỗi ngày, theo nhật ký còn lưu (mặc định 7 ngày)':'Daily polish calls from retained logs (7 days by default)',
    'Hộp thư liên hệ':'Contact inbox','Tin gửi từ trang Liên hệ, giữ 180 ngày':'Contact messages, retained for 180 days','Chưa xử lý':'Open','Đã xử lý':'Resolved',
    'Trạng thái AI':'AI health','Chỉ hiển thị cấu hình và kết quả gần nhất; không kiểm tra key bằng một lần gọi AI mới.':'Shows configuration and the latest result; does not make a new AI call to test the key.',
    'Làm mới':'Refresh','Tài khoản':'Account','Gọi AI tháng này':'AI calls this month','Chi phí AI tháng này':'AI cost this month',
    'Chức năng cần Pro':'Features requiring Pro','Tắt: miễn phí cho mọi người. Bật: phải có Pro mới dùng được. App nhận thay đổi trong khoảng 1 phút đến 30 phút.':'Off: free for everyone. On: Pro required. The app receives changes within 1 to 30 minutes.',
    'Chỉ định phiên bản cho từng thiết bị hoặc trở về kênh stable.':'Assign a release to each device or return to stable.',
    'Phiên bản theo thiết bị':'Per-device releases','Chọn mã máy trong danh sách truy cập hoặc dán mã. Chọn stable để trở về cập nhật mặc định.':'Select a device ID from visitors or paste it. Choose stable to restore default updates.',
    'Mã thiết bị':'Device ID','Phiên bản':'Version','Lưu chỉ định':'Save assignment','Lịch sử quản trị Pro':'Pro admin history','Lịch sử giá và thiết bị':'Price and device history',
    'Đang tải dữ liệu…':'Loading data…','Chưa có dữ liệu.':'No data yet.','Chưa có dữ liệu':'No data yet','Hiển thị':'Show','Số dòng mỗi trang':'Rows per page',
    'Thời gian':'Time','Trạng thái':'Status','Hạn Pro':'Pro expiry','Lượt thử':'Trial credits','Chọn':'Select','Số tiền':'Amount','Ngày trả':'Paid at',
    'Ghi chú hoàn tiền':'Record refund note','Tháng UTC':'UTC month','Thanh toán':'Payments','Doanh thu VND':'Revenue in VND','Hạn trước':'Previous expiry','Hạn sau':'New expiry',
    'Không có bản ghi khớp.':'No matching records.','Đối tượng':'Target','Tháng':'Months','Cập nhật':'Updated','Ngày':'Date','Lượt':'Calls','Người dùng':'Users',
    'Chưa có lượt nào.':'No activity yet.','Ngày Pro':'Pro days','Đã dùng':'Used','Lần cuối':'Last used','Không có mã khuyến mãi phù hợp.':'No matching promo codes.',
    'Đã tắt':'Disabled','Chưa tới ngày':'Not started','Hết lượt':'Exhausted','Mở lại':'Reopen','Mới':'New','Không để lại email':'No email provided','Trả lời':'Reply',
    'Chủ đề':'Topic','Người gửi':'Sender','Nội dung':'Message','Không có tin nào.':'No messages.','Token vào':'Input tokens','Token ra':'Output tokens','Tổng token':'Total tokens',
    'Không tìm thấy.':'No results.','Lúc':'Time','Tên máy (app < 0.1.43) / mẫu máy':'Computer name (app < 0.1.43) / model','Thiết bị':'Device','Vị trí':'Location','Nhà mạng':'Network','Mã máy':'Device ID',
    'Máy của bạn':'Your device','Máy lạ':'Other device','Bỏ đánh dấu':'Unmark','Máy tôi':'My device','Chưa có tài khoản nào.':'No accounts yet.',
    'Hệ thống ổn định':'System healthy','Không có mục cần xử lý ngay.':'Nothing needs immediate attention.','Chưa có hoạt động gần đây.':'No recent activity.',
    'cần xem xét':'needs review','không có tin mới':'no new messages','Đã lưu chỉ định phiên bản.':'Release assignment saved.'
  };
  const en = () => window.SwipelateI18n?.getActiveLang() === 'en';
  window.adminText = text => en() ? (pairs[text] || text) : text;
  // Capture only authored markup, before data is loaded. Preserve input values and event listeners.
  const entries = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const text = n.textContent.trim();
    if (pairs[text] && !n.parentElement.closest('script,[data-i18n]')) entries.push([n, n.textContent, text]);
  }
  function update() {
    for (const [node, original, text] of entries) node.textContent = en() ? original.replace(text, pairs[text]) : original;
  }
  window.addEventListener('swipelate-lang-changed', update);
  update();
})();
