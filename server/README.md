# Máy chủ thống kê

Đang chạy tại https://quick-translate-stats.request-desk.workers.dev (triển khai 2026-10-12, tài khoản Cloudflare của chủ dự án).

Cloudflare Worker + D1 (gói miễn phí đủ dùng). Đếm số máy dùng app và số trình duyệt vào web mỗi ngày.
Mỗi máy/trình duyệt có một mã ngẫu nhiên; không lưu IP, không lưu nội dung dịch.
Để giới hạn số liệu giả, máy chủ chỉ giữ một mã băm của địa chỉ mạng trong đúng ngày đó (xem "Chống số liệu giả").

Lượt tải không cần máy chủ: dashboard (`website/stats.html`) đọc thẳng `download_count` từ GitHub Releases API.

## Triển khai (một lần)

```sh
cd server
npx wrangler login
npx wrangler d1 create quick-translate-stats      # chép database_id vào wrangler.toml
npx wrangler d1 execute quick-translate-stats --remote --file schema.sql
npx wrangler deploy                                # in ra https://quick-translate-stats.<tên>.workers.dev
```

Sau đó:

1. `website/assets/stats-config.js`: điền `window.QT_STATS_URL` = địa chỉ worker, rồi đẩy lên (web + dashboard bắt đầu đếm).
2. GitHub → Settings → Secrets and variables → Actions → **Variables**: tạo `QT_STATS_URL` = địa chỉ worker.
   Bản app phát hành sau đó mới gửi ping (địa chỉ được gắn lúc build).

## Chống số liệu giả

Chạy ngay trong worker, nên dùng được cả ở địa chỉ `workers.dev` (rule của WAF chỉ áp cho tên miền riêng).

- Mỗi địa chỉ mạng gọi `/ping` tối đa 10 lần mỗi phút (`[[ratelimits]]` trong `wrangler.toml`, cộng một bộ đếm trong bộ nhớ worker). Lớp này chỉ chặn được lũ lớn: khi thử thật 40 lần trong 20 giây vẫn lọt, vì yêu cầu rải qua nhiều máy chủ của Cloudflare. Lớp chặn chắc chắn là mức theo ngày bên dưới.
- Địa chỉ IPv6 được tính theo mạng (64 bit đầu), vì một mạng có vô số địa chỉ.
- Mỗi địa chỉ mạng chỉ thêm được 30 mã mới mỗi ngày (`DAILY_NEW_IDS` trong `src/index.js`). Mã đã được tính trong ngày thì gửi lại không tốn lượt.
- Vượt mức thì nhận mã 429. App tự thử lại sau một giờ.
- Bảng `senders` giữ mã băm SHA-256 của địa chỉ trộn với muối ngẫu nhiên của ngày; muối và các dòng này bị xoá khi worker nhận lượt gửi đầu tiên của ngày sau. Địa chỉ IP không được ghi lại.
- Không chặn được người có rất nhiều địa chỉ mạng khác nhau; khi đó cần tên miền riêng và WAF.

Đã triển khai bản cũ thì chạy lại `npx wrangler d1 execute quick-translate-stats --remote --file schema.sql` rồi `npx wrangler deploy`.

## API

- `POST /ping` `{ "kind": "app" | "web", "id": "...", "version": "0.1.6", "os": "windows" }`
  Trả 429 khi vượt giới hạn.
- `GET /stats?days=30` → `daily`, `totals` (theo `kind`: `total` từ trước tới nay, `period` trong khoảng), `versions`, `systems`.

## Tài khoản và Swipelate Pro (Trau chuốt)

Quản trị Pro, migration và vận hành: [hướng dẫn chủ dự án](../docs/PRO-ADMIN.md).

Cùng worker, thêm các route (chi tiết: `docs/plan-writing-assist.md` mục 11):

- `POST /auth/start {email}`: gửi mã 6 số (hết hạn 10 phút; mỗi email một lần mỗi phút; mỗi mạng 5 lần mỗi phút).
- `POST /auth/verify {email, code, device}` → `{token}`. Sai 5 lần thì khoá mã. D1 chỉ lưu SHA-256 của mã và token.
- `GET /me`, `POST /auth/logout` (header `Authorization: Bearer <token>`).
- `POST /polish {text, source, tone, lang, ui, previous}` → `{text, changes, warning, remaining}`. Kiểm token → độ dài (≤ 1.000 ký tự) → 10 lần/phút → còn Pro (3.000 lượt/tháng) hoặc còn lượt thử (30) → gọi `claude-haiku-5-5` bằng secret `ANTHROPIC_KEY`. Hết lượt trả 402. Không ghi nội dung, chỉ đếm lượt và token (bảng `usage`). Prompt giống `src-tauri/src/engine/writing.rs`.
- `POST /billing/checkout {plan: "month"|"year"|"topup"}` → tạo đơn thanh toán (SePay VietQR là mặc định khi có `SEPAY_WEBHOOK_SECRET`, dự phòng PayOS khi cấu hình `PAYOS_*`), trả `{url, orderCode, ...}`.
- `GET /billing/order?ref=SWP...`: trạng thái đơn và thông tin VietQR (không chứa email/PII) cho trang `pricing.html?pay=...` và popup thanh toán trong app.
- `GET /billing/my-payments`, `POST /billing/refund-request`: người dùng xem các đơn đã thanh toán của mình và gửi yêu cầu hoàn tiền (kèm lý do + ảnh mã QR ngân hàng hoặc thông tin STK/ngân hàng/chủ TK). Máy chủ lưu vào bảng `refund_requests` (migration `server/refund-requests.sql`), gửi email báo cho `CONTACT_NOTIFY` (đính kèm ảnh QR nếu có) và hiện danh sách trong `stats.html#/payments` (`GET/POST /admin/pro/refund-requests`).
- `POST /billing/sepay-webhook`: SePay báo giao dịch tiền vào. Xác thực header `Authorization: Apikey <SEPAY_WEBHOOK_SECRET>`, kiểm tra đúng số tài khoản `SEPAY_ACCOUNT`, `transferType = "in"`, số tiền `>= amount`, tách mã đơn `SWP...` từ `code`/`content`/`description`, cộng hạn/top-up một lần duy nhất trong giao dịch D1 nguyên tử, trả HTTP 200 `{"success": true}`. Giao dịch cá nhân không khớp đơn trả 200 và bỏ qua.
- `POST /contact {topic, message, email, name, version, lang, website, elapsed}`: form liên hệ trên web (`src/contact.js`). Ô bẫy `website` có chữ hoặc gửi chưa đủ 3 giây sau khi mở trang thì trả `ok` nhưng không lưu. Nội dung 10–4.000 ký tự, tối đa 3 link; 3 lần/phút (`CONTACT_LIMITER` + bộ đếm trong bộ nhớ), 5 tin/ngày mỗi mạng, 200 tin/ngày tổng. Lưu ở bảng `contact_messages` 180 ngày; trang quản trị đọc qua `GET /admin/contact`, đánh dấu bằng `POST /admin/contact {id, status}`. Đặt biến `CONTACT_NOTIFY` (email) để nhận thư báo khi có tin mới.
- `POST /billing/webhook`: webhook PayOS (giữ tương thích ngược). Kiểm chữ ký HMAC-SHA256 bằng `PAYOS_CHECKSUM_KEY`; mỗi đơn chỉ cộng hạn một lần; đơn lạ trả 200 và bỏ qua.

Gửi email nằm trong `src/mail.js` (`MAIL_PROVIDER`: `resend` mặc định, `log` để thử cục bộ). Đổi dịch vụ chỉ cần thêm một hàm ở đó.

### Thử cục bộ (không đụng D1 thật, Anthropic hay PayOS)

```sh
cd server
bash test/run.sh
```

Script tạo D1 local tạm, chạy `test/mock.mjs` (giả Anthropic và PayOS) và `wrangler dev` cổng 8791 (8787 thường bị ứng dụng khác chiếm), rồi chạy `test/e2e.mjs`: OTP sai 5 lần bị khoá, mã chỉ dùng một lần, token giả bị từ chối, câu quá dài bị chặn trước khi gọi Anthropic, hết lượt trả 402, webhook sai chữ ký bị từ chối, webhook gửi hai lần chỉ cộng hạn một lần.

### Bật lên máy thật (chủ dự án tự chạy)

```sh
cd server
npx wrangler d1 execute quick-translate-stats --remote --file schema.sql   # thêm bảng mới, bảng cũ giữ nguyên
npx wrangler secret put ANTHROPIC_KEY
npx wrangler secret put RESEND_KEY          # và xác minh tên miền gửi thư swipelate.com trong Resend
npx wrangler secret put SEPAY_WEBHOOK_SECRET # khóa API Key khớp với mục Bảo mật trên my.sepay.vn
npx wrangler deploy
```

Sau đó trong my.sepay.vn → Tích hợp Webhooks → Thêm Webhook:
- URL nhận webhook: `https://quick-translate-stats.request-desk.workers.dev/billing/sepay-webhook`
- Loại giao dịch: **Tiền vào**
- Định dạng dữ liệu: **JSON (`application/json`)**
- Tự động gửi lại khi server trả lỗi: **Bật**
- Bảo mật: **API Key**, dán đúng giá trị `SEPAY_WEBHOOK_SECRET` đã đặt ở Worker.

Đặt giới hạn chi tiêu hằng tháng trong Anthropic Console.

## API cho Swipelate Mobile

Rollout production, trạng thái D1 đã kiểm tra, lệnh deploy và rollback:
[MOBILE-ROLLOUT.md](../docs/MOBILE-ROLLOUT.md). Cấu hình Phase 3 trong repo
chuẩn bị bật dịch với `desktop-google`, trần chung 20.000 ký tự/ngày UTC và
`MOBILE_DB` riêng; Trau chuốt mobile vẫn tắt. Thay đổi repo chưa có nghĩa đã deploy.

- GET /v1/mobile/languages trả danh sách mã và tên ngôn ngữ tiếng Việt từ Google.
- POST /v1/mobile/translate nhận {items, source, target}, tối đa 20 mục và 5.000 ký tự mỗi lần. Dùng auto làm đích để chọn Việt → Anh hoặc ngoại ngữ → Việt. Ngân sách UTC hằng ngày chỉ lưu số ký tự.
- POST /v1/mobile/polish dùng mã phiên, quyền Pro và hạn mức của endpoint desktop. Nhật ký mobile chỉ giữ dữ liệu vận hành và hạn mức.

Schema hạn mức mobile nằm trong `mobile-beta.sql`; kiểm tra bảng trước khi áp dụng theo runbook, không chạy lại schema tài khoản chỉ để bật mobile. Chỉ provider Google Cloud Translation cần secret `GOOGLE_TRANSLATION_KEY`; `desktop-google` không cần key. `MOBILE_TRANSLATION_PER_NETWORK_CHARS` đặt trần theo mạng trên cùng bộ đếm. `MOBILE_TRANSLATION_DAILY_CHARS = "0"` làm endpoint dịch trả 503, không đóng toàn bộ API; dùng `MOBILE_API = "off"` để đóng gate.

Cơ sở dữ liệu tài khoản đã có sẵn cần áp dụng `account-preferences.sql` trước khi triển khai tính năng lưu ngôn ngữ đích và danh sách ứng dụng loại trừ vào tài khoản. Dữ liệu chỉ được ghi khi người dùng chọn lưu cài đặt. Lịch sử dịch không đi qua API này.

Công tắc đường dẫn mobile trong `src/index.js` (code mặc định đóng nếu thiếu biến; cấu hình production Phase 3 đặt API on, polish off):
- `MOBILE_API`: chỉ giá trị `"on"` mới bật các route `/v1/mobile/*`; mọi giá trị khác hoặc chưa đặt đều trả 404 (như route không tồn tại) ngay tại router cho mọi phương thức gồm `OPTIONS`/`HEAD` và mọi biến thể đường dẫn (dấu `/` cuối, chữ hoa/thường, mã hoá phần trăm), trước khi chạm auth, D1 hay AI.
- `MOBILE_POLISH`: chỉ giá trị `"on"` (và `MOBILE_API = "on"`) mới bật `/v1/mobile/polish`; mặc định `"off"` (404). Các route desktop/web/admin và route dùng chung (`/auth/*`, `/me`) không bị ảnh hưởng.

Kiểm tra API bằng Node 24 từ thư mục repo với node --test server/test/mobile.test.mjs.


### Worker mobile beta

Beta dùng Version URL của quick-translate-stats. Upload với cấu hình wrangler.mobile-beta.toml và alias mobile-beta. `wrangler.mobile-beta.toml` đặt `MOBILE_API = "on"` và `MOBILE_POLISH = "off"`. Production tiếp tục chạy phiên bản đã triển khai. MOBILE_DB có schema mobile-beta.sql cho hạn mức dịch. DB dùng chung tài khoản và hạn mức Pro với desktop.

Beta dùng Google Translate không cần khóa như desktop. Sau khi upload, thử cả GET /v1/mobile/languages và POST /v1/mobile/translate. Trần beta hiện tại là 10.000 ký tự tính hạn mức mỗi ngày UTC. Cấu hình Google Cloud Translation áp dụng khi chuyển sang API chính thức.
