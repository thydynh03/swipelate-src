# Microsoft Store analytics / Thống kê Microsoft Store

## Tiếng Việt

Chủ dự án tự cấu hình; không gửi key vào chat, app hoặc repo.

1. Mở **Partner Center > Account settings > User management > Azure AD applications** (tên mới: **Microsoft Entra applications**). Liên kết tenant với tài khoản Partner Center nếu chưa có.
2. Tạo hoặc thêm ứng dụng Azure AD dùng cho Worker. Chọn role **Manager**. Nếu dùng **Developer**, cần kiểm tra quyền xem analytics của Swipelate; tài liệu Analytics API của Microsoft yêu cầu Manager, nên đổi sang Manager nếu Developer trả 403.
3. Mở ứng dụng vừa thêm, sao chép **Tenant ID**, **Client ID**. Chọn **Add new key**, lưu **Key value** ngay (không phải Key ID); đây là `STORE_CLIENT_SECRET`. Ghi nhớ hạn key để thay trước khi hết hạn.
4. Store product ID của Swipelate là **`9NWX2CTRQ2RX`**, lấy từ `docs/store/listing.md`. Dùng giá trị này cho `STORE_APP_ID`, không dùng Client ID của Azure AD. Worker vẫn yêu cầu đủ cả bốn biến, không gán mặc định trong code.
5. Từ thư mục `server`, chủ dự án chạy riêng từng lệnh và nhập giá trị ở lời nhắc:

```powershell
cd server
npx wrangler secret put STORE_TENANT_ID --name quick-translate-stats
npx wrangler secret put STORE_CLIENT_ID --name quick-translate-stats
npx wrangler secret put STORE_CLIENT_SECRET --name quick-translate-stats
npx wrangler secret put STORE_APP_ID --name quick-translate-stats
```

Sau khi chủ dự án triển khai code Worker/web, đăng nhập trang quản trị, mở **Truy cập > Người dùng** và bấm **Làm mới**. Thiếu biến: “Chưa kết nối” kèm tooltip. Sai key/quyền hoặc Microsoft lỗi: “Không tải được”; kiểm tra cấu hình và thử lại. Không cần migration D1.

`GET /admin/store-stats` yêu cầu phiên admin. Kết quả `{configured,total,last30,daily:[{date,count}]}` được cache tại Worker trong 6 giờ; trình duyệt nhận `Cache-Control: no-store`. `total` cộng tháng từ **2025-01-01**; `last30` cộng 30 ngày UTC gồm hôm nay. Ngày không có dòng dữ liệu được điền 0. Dữ liệu Microsoft có thể cập nhật trễ. Thiếu cấu hình trả HTTP 200 `{configured:false}`; lỗi upstream trả 502, không cache lỗi hay token.

“Tải từ Microsoft Store” là **acquisitions** do Microsoft cung cấp, không phải số máy đang hoạt động. “Tải từ GitHub” cộng `download_count` của tệp Setup `.exe` và `.dmg` qua mọi trang Releases, gồm prerelease, bỏ draft và tệp checksum/chữ ký; số này có thể gồm tải lặp hoặc bot, không phải người dùng duy nhất. Trường `downloads_total` mới của `/admin/releases` dùng cache inventory hiện có 30 giây.

## English

The owner configures these values; never paste keys into chat, the app or the repository.

1. Open **Partner Center > Account settings > User management > Azure AD applications** (now **Microsoft Entra applications**). Associate the Partner Center account with its tenant if needed.
2. Create/add an application for the Worker and assign **Manager**. If choosing **Developer**, verify its Swipelate analytics permissions; Microsoft's Analytics API instructions require Manager, so switch to Manager if Developer returns 403.
3. Copy **Tenant ID** and **Client ID**, then select **Add new key**. Save the **Key value**, not its ID, as `STORE_CLIENT_SECRET`; rotate it before expiry.
4. Set `STORE_APP_ID` to **`9NWX2CTRQ2RX`**, the product ID recorded in `docs/store/listing.md`. All four variables are required; there is no code fallback.
5. From `server`, run each command above separately and enter its value at the prompt. These commands update production secrets; only the owner should run them.

After the owner deploys the Worker/web code, sign into the dashboard and open **Visitors > Users**, then **Refresh**. Missing configuration shows “Not connected” with a tooltip; upstream/key/permission failures show “Unavailable”. No D1 migration is required.

The admin-only endpoint caches successful aggregates for six hours, never tokens or failures. Totals start on **2025-01-01**; the last 30 days include today in UTC, with absent dates filled with zero. Microsoft reporting may lag. Acquisitions are not active devices; GitHub totals count Setup EXE/DMG downloads across all published releases (including prereleases), not unique users. The browser response is not cached.

## Microsoft references

- [Analytics API prerequisites and client credentials](https://learn.microsoft.com/en-us/windows/uwp/monetize/access-analytics-data-using-windows-store-services)
- [App acquisitions fields, grouping and pagination](https://learn.microsoft.com/en-us/windows/uwp/monetize/get-app-acquisitions)
