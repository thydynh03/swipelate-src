# DECISIONS

| Ngày | Quyết định | Lý do |
|---|---|---|
| 2026-10 | Tauri 2 thay vì Electron | Bộ cài khoảng 7 MB, gọi được API hệ điều hành từ Rust |
| 2026-10 | Engine: Google → offline → Claude/DeepL | Yêu cầu của chủ dự án: đa số người dùng không có API key AI |
| 2026-10 | Offline dùng Opus-MT ONNX, tải khi cần | Không cần key; giữ bộ cài nhỏ |
| 2026-10 | Cambridge, Oxford Learner's: chỉ mở link | Cambridge không có API công khai; không cào web |
| 2026-10 | Oxford API: tuỳ chọn, người dùng tự nhập key | API trả phí |
| 2026-10-12 | Giấy phép MIT, repo công khai | Cần công khai để tải từ web và dùng GitHub Pages miễn phí (thay bằng quyết định 2026-10-18 bên dưới) |
| 2026-10-12 | Web tĩnh trong `website/`, GitHub Pages | Không tốn phí, tải nhanh, dễ SEO (chuyển sang Cloudflare ngày 2026-10-18) |
| 2026-10-12 | Bộ cài chưa ký số; macOS ký ad-hoc | Chứng chỉ ký là tài nguyên trả phí của chủ dự án |
| 2026-10-12 | Commit dùng email noreply của GitHub | Không công khai email cá nhân |
| 2026-10-14 | Quản lý linh hoạt Lịch sử & Từ vựng | Caching in-memory `vocab_has` (0 ms, zero disk I/O); tự động prune lịch sử theo số ngày & dung lượng; thêm công cụ dọn dẹp, sao lưu/phục hồi JSON và xuất CSV Anki; phân trang lazy loading giảm tải DOM. |
| 2026-10-18 | Trau chuốt (viết lại theo giọng): thứ tự engine riêng là key Claude của người dùng → engine kiểu OpenAI của người dùng → Swipelate Pro → LanguageTool (chỉ Sửa lỗi) | Thứ tự engine dịch không đổi; viết lại theo giọng bắt buộc cần mô hình AI. Chi tiết: `docs/plan-writing-assist.md` mục 4 |
| 2026-10-18 | Không xoay vòng nhiều key Gemini miễn phí | Trái điều khoản Google, dễ bị khoá cả loạt; bản miễn phí được dùng dữ liệu để cải thiện sản phẩm, không hợp với nội dung công việc của người dùng |
| 2026-10-18 | Proxy trả phí dùng Claude Haiku 5.5, không dùng Gemini hay Sonnet 5.5 | Haiku 5.5 ($0,10/$0,50 mỗi triệu token) rẻ nhất trong các model đời mới; Gemini 3.x Flash-Lite đắt gấp 3–4 lần; Sonnet 5.5 đắt gấp 20 lần, chậm hơn cho popup. Sonnet chỉ là tuỳ chọn khi người dùng tự gắn key Claude |
| 2026-10-18 | Hai lối dùng AI: người dùng tự gắn key (miễn phí với key Gemini của họ hoặc Ollama), hoặc nâng cấp tài khoản Pro | Chủ dự án không trả tiền AI cho người không trả phí; dịch vẫn miễn phí. Chi tiết: `docs/plan-writing-assist.md` mục 11 |
| 2026-10-18 | Tài khoản đăng nhập bằng email OTP, không mật khẩu; key Anthropic của proxy chỉ nằm trong secret của Worker | Server không lưu mật khẩu; key không lộ qua app hay repo |
| 2026-10-18 | Gói Pro: 39.000 đ/tháng hoặc 390.000 đ/năm, 3.000 lượt/tháng, câu tối đa 1.000 ký tự, 30 lượt thử cho mỗi email mới | Chi phí AI chỉ khoảng $0,10/tháng cho người dùng nhiều; giá thấp để dễ được thị trường Việt Nam chấp nhận |
| 2026-10-18 | Thanh toán qua PayOS (VietQR), đăng ký tư cách cá nhân; dự phòng là chuyển khoản VietQR và kích hoạt bằng tay | Đa số người dùng là người Việt; chưa xác minh PayOS nhận cá nhân, chủ dự án kiểm trước M7 |
| 2026-10-18 | Dùng LanguageTool public API cho chế độ Sửa lỗi khi không có key và không có Pro | Có đường miễn phí, không cần key; ghi vào privacy.html |
| 2026-10-18 | Phím tắt Trau chuốt mặc định `Alt+T` (macOS `Option+T`) | Ngắn, nối tiếp dãy Alt+Q/W/E/R sẵn có; "T" là Trau chuốt |
| 2026-10-18 | Mã khuyến mãi lưu trong bảng D1 `promo_codes` (seed `swipelate2026` = Pro 3 ngày), mỗi tài khoản dùng mỗi mã một lần | Chủ dự án yêu cầu; thêm/khoá mã bằng một câu SQL, không cần deploy. Mã nằm trong `schema.sql` (repo công khai) nên ai đọc repo cũng biết; nếu cần mã kín thì thêm thẳng vào D1, không ghi vào repo |
| 2026-10-18 | Mã nguồn private (`swipelate-src`); repo public `swipelate` chỉ có README + Releases | Chủ dự án muốn giấu mã nguồn. Giữ đúng tên `swipelate` cho repo public để link tải `releases/latest/download/<tên>` và bộ cập nhật của các bản đã cài không đổi. Các bản đến 0.1.32 vẫn theo MIT; từ 0.1.33 là giấy phép dùng miễn phí (`LICENSE`, `license.html`) |
| 2026-10-18 | Web `website/` trên Cloudflare Workers static assets (`html_handling: "none"` + `worker.js`), không phải Cloudflare Pages | GitHub Pages không chạy cho repo private ở gói Free. Pages ép `/x.html` → `/x` (không tắt được), làm hỏng file xác minh Google, canonical, sitemap |
| 2026-10-18 | Liên hệ / báo lỗi bằng form trên web (`POST /contact`, bảng D1 `contact_messages`, giữ 180 ngày), thay GitHub Issues | Repo mã nguồn private nên không còn Issues công khai; tin nhắn riêng tư hợp với câu hỏi thanh toán, tài khoản |
| 2026-10-18 | Hạn mức Pro: câu dài hơn 400 ký tự tính 2 lượt; tối đa 200 lượt/ngày; tối đa 2 máy mỗi tài khoản (máy thứ 3 đăng xuất máy dùng lâu nhất); 3 ngày ân hạn với 20 lượt/ngày; gói thêm 1.000 lượt giá 15.000 đ cho tháng thanh toán; trần chi phí ẩn $0,80/tháng; dịch thường không giới hạn | Chủ dự án chốt. Đếm theo lần gọi thì câu dài làm gói lỗ (xấu nhất ~$1,50/tháng); dịch thường không qua server nên giới hạn không tiết kiệm gì. Chi tiết: plan-writing-assist mục 12 |
| 2026-10-18 | Công tắc trong trang quản trị cho `polish` (Trau chuốt qua server) và `live` (dịch thời gian thực): tắt là miễn phí, bật là cần Pro; mặc định tắt | Chủ dự án muốn hiện tại miễn phí hết, bật Pro khi cần mà không phát hành bản mới |
| 2026-12-01 | Live OCR chỉ thử lại lỗi chụp trả ảnh rỗng: tối đa 3 lần thêm, cách 120 ms; lỗi quyền/OCR vẫn báo ngay. Phiên đã huỷ không được hiện lỗi hoặc tắt phiên mới. | Một lỗi chụp đơn lẻ trước đây kết thúc cả phiên; chưa xác định nguyên nhân CGImage null trên macOS. Không tự chuyển sang chụp cả màn hình vì có thể đọc lại overlay. |

- Mobile Flutter Android/iOS có ba luồng dịch nhanh, đọc web và Trau chuốt. Truyện trong app khác dùng ảnh chụp. Dịch web dùng cache theo chương trên máy. Tài khoản Pro dùng chung, đường Trau chuốt mobile chỉ ghi dữ liệu vận hành và hạn mức.

- 2026-12-01 (v0.1.43): Keep seven-day metadata retention with a bounded 03:00 UTC daily cron; never persist polish input/context/output. Keep clamped UTC calendar-month billing semantics and idempotent transactional payment credit. Fresh schema includes additive Pro admin migration objects; owner guide lives at docs/PRO-ADMIN.md. Release builds use repository variable SWIPELATE_UPDATER_PUBLIC_KEY; empty keys preserve checksum-only updates, configured releases require a detached manifest signature. Signing key provisioning remains owner-managed.
- 2026-12-01: macOS cursor fallback uses public currentSystemCursor on the main thread with bounded waiting and exact standard I-beam image/hotspot matching. Unknown or 1x1 placeholders return false; no currentCursor fallback and no clipboard access before icon click.

- 2026-12-01 (`feat/mobile-switch`): Gate all `/v1/mobile/*` routes centrally at the top of `server/src/index.js` via `MOBILE_API` (default `"off"`; only `"on"` enables) and `/v1/mobile/polish` additionally via `MOBILE_POLISH` (default `"off"`; requires `MOBILE_API = "on"` too). Normalizes path variants (trailing slashes, case, percent-encoding, dot segments) and runs before `OPTIONS`, auth, D1, rate limiters, or AI calls, returning the exact 404 response of an unknown route. Desktop/web/admin and shared non-mobile routes remain untouched. `server/wrangler.toml` sets both `"off"`; `server/wrangler.mobile-beta.toml` sets `MOBILE_API = "on"` and `MOBILE_POLISH = "off"`.

- 2026-12-02 (refs #76): Keep the existing settings IPC contract; serialize writes in the settings window, publish edits immediately, and refresh after the queue drains. Newer external field values replace pending local drafts; acknowledgements of this field's own saves preserve ongoing typing.

- 2026-12-02 (refs #83): Backend download guards own active-slot cleanup, including errors; the UI shares a listener across tab switches, waits for it before starting, and reconciles backend snapshots only where no newer local event exists. Failed starts return to a retryable state.
