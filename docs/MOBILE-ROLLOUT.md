# Mobile rollout — Phase 3

Chuẩn bị ngày 2026-12-02 trên `feat/mobile-enable`. **Chỉ thay đổi repo, chưa
deploy hay chạy migration từ xa.** Các lệnh ghi bên dưới dành cho chủ dự án
hoặc Claude sau khi được chủ dự án cho phép rollout. Không push/tag trong
quy trình này. Đích là Worker `quick-translate-stats`, không phải Worker website.

## Quyết định cấu hình

Chỉ sửa cấu hình production `server/wrangler.toml`:

```toml
[[d1_databases]]
binding = "MOBILE_DB"
database_name = "swipelate-mobile-beta"
database_id = "eb845a8b-e49e-4045-afd9-849a13b76141"

# Trong [vars] hiện có:
MOBILE_API = "on"
MOBILE_POLISH = "off"
MOBILE_TRANSLATION_PROVIDER = "desktop-google"
MOBILE_TRANSLATION_DAILY_CHARS = "20000"
MOBILE_TRANSLATION_PER_NETWORK_CHARS = "5000"
```

Giữ `main = "src/index.js"`, `DB = quick-translate-stats`
(`87374570-04a7-4637-89c7-80f5255c3014`), các limiter, cron và biến desktop.
`MOBILE_TRANSLATION_LIMITER` đã có: namespace `1005`, 30 yêu cầu/phút/mạng.
Không cần binding mới khác. Không đổi code router hay thứ tự engine.

- Mở `GET /v1/mobile/languages`, `POST /v1/mobile/translate` và preflight.
- `/v1/mobile/polish` vẫn 404, kể cả `OPTIONS`/`HEAD`, trước auth/D1/AI.
- `/polish`, `/auth/*`, `/me`, billing, thống kê và admin giữ đường xử lý cũ.
- Provider Google không key giống beta; Flutter tiếp tục thử offline Anh ↔ Việt
  trên máy khi lỗi mạng/404/429/5xx và đã tải model. Action Extension iOS chỉ
  dịch online. Không bật Claude cho mobile trong phase này.
- Gate trong code vẫn mặc định đóng nếu biến thiếu hoặc khác chuỗi `"on"`.
  Việc bật ở đây là quyết định cấu hình cho lần deploy tiếp theo.

`server/wrangler.mobile-beta.toml` giữ nguyên: entrypoint `src/mobile-beta.js`,
API on, polish off, provider `desktop-google`, quota 10.000. **Không deploy
cấu hình beta lên production**: cùng tên Worker nhưng entrypoint beta chỉ cho
một số route, sẽ làm mất route desktop/admin. Beta dùng Version URL riêng.

## D1 và migration đã kiểm tra

Đã chạy `d1 list`, `SELECT ... FROM sqlite_schema` trên cả hai DB và
`secret list`; không đọc bản ghi người dùng, không đọc giá trị secret.
Hai truy vấn schema đều báo `changes = 0`, `rows_written = 0`,
`changed_db = false`.

| DB | Kết quả ngày 2026-12-02 | Migration cho phase này |
| --- | --- | --- |
| `swipelate-mobile-beta` | Đúng ID; đủ `senders(day,sender,n)`, `salts(day,salt)`, `mobile_translation_usage(day,bucket,chars)` và PK như SQL trong repo; có bảng nội bộ `_cf_KV` | `server/mobile-beta.sql` đã được phản ánh đầy đủ trong schema; **không còn migration bắt buộc** |
| `quick-translate-stats` | Đã có bảng auth, sessions, usage, Pro, billing, admin và các bảng cập nhật desktop; không có `mobile_translation_usage` | Không cần migration tài khoản/desktop để mở dịch mobile với binding riêng |

`d1 list` trả `num_tables: 0` dù DB có bảng; dùng kết quả `sqlite_schema` làm
căn cứ. Không có lịch sử migration được xác minh, kết luận trên dựa vào cấu
trúc bảng thực tế. Không chạy lại `schema.sql`, `pro-admin.sql`,
`pro-extras.sql`, `topup-credits.sql`, `visitors-name.sql`, `device-release.sql`,
`release-rollout.sql` hay `device-names.sql` chỉ để bật mobile. Đặc biệt,
`visitors-name.sql` là `ALTER TABLE`, không phải migration chạy lại tùy ý.

## Lệnh rollout theo thứ tự

Các lệnh sau dùng PowerShell, Node 24, Wrangler 4.170.0 và Git Bash đã có
trên máy này. Dừng nếu một lệnh thất bại; không tiếp tục deploy khi test/schema
không đúng. Không dùng `--remote` cho các bài test.

### 1. Kiểm tra checkout và chạy test cục bộ

```powershell
Set-Location E:\Templates\quick-translate
git branch --show-current
git status --short
git diff -- server/wrangler.toml
node --test server/test/*.test.mjs
if ($LASTEXITCODE -ne 0) { throw 'Node tests failed' }
$env:WRANGLER_SEND_METRICS = 'false'
& 'E:/Git_Lab211/Git/bin/bash.exe' server/test/run.sh
if ($LASTEXITCODE -ne 0) { throw 'Local Worker tests failed' }
```

Đảm bảo checkout chứa commit Phase 3 đã review. Test Worker tạo cả hai D1
**local** tạm; không gọi Google thật. Kiểm tra cấu hình vẫn có bốn giá trị
mobile ở trên và entrypoint production trước khi tiếp tục.

### 2. Xác minh lại remote và lưu mốc deployment hiện tại

```powershell
Set-Location E:\Templates\quick-translate\server
npx wrangler@4.170.0 whoami
npx wrangler@4.170.0 deployments list --config wrangler.toml
npx wrangler@4.170.0 d1 list --config wrangler.toml --json
npx wrangler@4.170.0 d1 execute swipelate-mobile-beta --config wrangler.toml --remote --command "SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name" --json
npx wrangler@4.170.0 secret list --config wrangler.toml
```

Kiểm tra đúng tài khoản, tên và ID DB trước mọi lệnh ghi. Ghi lại version
đang phục vụ để đối chiếu sự cố; snapshot đọc được khi chuẩn bị là
`20ffba01-7ad9-4324-8aed-77949f60509e` (100%, 2026-12-02 07:06:53 UTC),
không coi ID này là hiện trạng vĩnh viễn.

### 3. Migration — bỏ qua nếu schema vẫn khớp snapshot

Với trạng thái đã xác minh, **không chạy SQL nào**. Nếu một trong ba bảng
mobile chưa tồn tại trong DB đích, chủ dự án chạy đúng file này, rồi lặp lại
SELECT ở bước 2:

```powershell
# Chỉ khi thiếu bảng; lệnh này GHI remote và chưa được chạy trong Phase 3.
npx wrangler@4.170.0 d1 execute swipelate-mobile-beta --config wrangler.toml --remote --file mobile-beta.sql
if ($LASTEXITCODE -ne 0) { throw 'Mobile migration failed' }
```

File chỉ có `CREATE TABLE IF NOT EXISTS`, không xoá counter. Nếu bảng đã có
nhưng sai cột/PK, dừng để lập migration riêng: chạy lại file này không sửa
được schema sai. Không tạo DB mới hay đổi ID để tránh lỗi thiếu binding.

### 4. Secrets và cấu hình vận hành

**Không cần đặt secret mới cho dịch mobile ở cấu hình đã chọn.** Tại thời
điểm kiểm tra, Worker có tên secret `ADMIN_PIN`, `ANTHROPIC_KEY`, `RESEND_KEY`,
`GITHUB_RELEASE_TOKEN`; sự hiện diện không chứng minh key còn hợp lệ.

- `GOOGLE_TRANSLATION_KEY` chưa có, không cần với `desktop-google`. Nếu sau
  này chuyển sang Google Cloud Translation, chủ dự án phải tự bật dịch vụ,
  thiết lập giới hạn phía nhà cung cấp, đặt key bằng lệnh dưới và đổi provider
  khỏi `desktop-google`; đánh giá lại chi phí trước deploy.
- Muốn mở `MOBILE_POLISH` trong phase khác: kiểm tra Anthropic/Pro trước,
  chủ dự án tự đặt `ANTHROPIC_KEY` nếu thiếu/hết hiệu lực; `MOBILE_API` vẫn
  phải on. Không dùng phase này để mở trau chuốt.
- Auth dùng `RESEND_KEY` và domain gửi email đã xác minh. Không thay key hiện có.
- `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY` không xuất hiện
  trong kết quả `secret list`. Đây là mục cấu hình thanh toán cần chủ dự án
  kiểm tra trước khi thử mua Pro, không phải điều kiện để dịch mobile.
  Chưa xác minh thanh toán thật; không tự điền secret hay kích hoạt thanh toán
  trong rollout này.

Các lệnh sau chỉ dành cho chủ dự án, **chỉ chạy secret thực sự cần**;
`secret put` có thể thay đổi Worker đang chạy, không phải bước đọc:

```powershell
npx wrangler@4.170.0 secret put GOOGLE_TRANSLATION_KEY --config wrangler.toml
npx wrangler@4.170.0 secret put ANTHROPIC_KEY --config wrangler.toml
npx wrangler@4.170.0 secret put RESEND_KEY --config wrangler.toml
npx wrangler@4.170.0 secret put PAYOS_CLIENT_ID --config wrangler.toml
npx wrangler@4.170.0 secret put PAYOS_API_KEY --config wrangler.toml
npx wrangler@4.170.0 secret put PAYOS_CHECKSUM_KEY --config wrangler.toml
```

Không ghi key vào TOML, Flutter, lệnh có giá trị inline, commit hoặc log.

### 5. Build kiểm tra, rồi deploy production

```powershell
npx wrangler@4.170.0 deploy --config wrangler.toml --dry-run
if ($LASTEXITCODE -ne 0) { throw 'Worker bundle failed' }
# Chủ dự án/Claude chỉ chạy sau khi được cho phép rollout:
npx wrangler@4.170.0 deploy --config wrangler.toml --keep-vars
if ($LASTEXITCODE -ne 0) { throw 'Production deploy failed' }
npx wrangler@4.170.0 deployments list --config wrangler.toml
```

`--keep-vars` giữ các biến dashboard ngoài repo (ví dụ Store analytics);
các biến khai báo trong TOML vẫn cập nhật theo file. Secret hiện có được giữ.
Lệnh deploy thay Worker đang phục vụ, không phải upload beta. Không dùng
`wrangler.mobile-beta.toml`, không deploy `website/`, không tạo release/tag.

### 6. Smoke test sau deploy

```powershell
$mobileOrigin = 'https://quick-translate-stats.request-desk.workers.dev'
curl.exe -i "$mobileOrigin/v1/mobile/languages"
curl.exe -i -X OPTIONS "$mobileOrigin/v1/mobile/translate"
curl.exe -i -X OPTIONS "$mobileOrigin/v1/mobile/polish"
curl.exe -i -X POST "$mobileOrigin/v1/mobile/polish"
curl.exe -i "$mobileOrigin/features"
curl.exe -i "$mobileOrigin/me"
curl.exe -i "$mobileOrigin/admin/overview"
```

Mong đợi lần lượt: 200 với danh sách `vi`/`en`, 200, 404, 404, 200, 401,
401 khi chưa đăng nhập. Dùng một câu mẫu không chứa dữ liệu thật để thử dịch:

```powershell
$sampleTranslation = @{ items = @('Hello'); source = 'en'; target = 'vi' } | ConvertTo-Json -Compress
Invoke-RestMethod "$mobileOrigin/v1/mobile/translate" -Method Post -ContentType 'application/json' -Body $sampleTranslation
npx wrangler@4.170.0 d1 execute swipelate-mobile-beta --config wrangler.toml --remote --command "SELECT day, chars FROM mobile_translation_usage WHERE bucket = 'total' ORDER BY day DESC LIMIT 7" --json
```

Lệnh dịch trên **gọi Google và ghi quota remote**, chỉ chạy sau deploy được
duyệt; chưa chạy trong Phase 3. Mong đợi 200 và bản dịch, counter tổng tăng 5.
Nếu 429/503, kiểm tra quota/provider; không tăng quota để che lỗi. Kiểm tra
app desktop với tài khoản sẵn có và một lần Trau chuốt nếu chủ dự án muốn
nghiệm thu thực tế (có tiêu thụ lượt). Test cục bộ đã bao phủ desktop,
auth, billing, stats và admin khi mobile bật.

## URL trong bản mobile

`mobile/lib/services.dart` mặc định production origin ở trên;
`--dart-define=SWIPELATE_API=...` ghi đè lúc build. Target TranslateAction
trong `mobile/ios/Runner.xcodeproj/project.pbxproj` cũng mặc định origin này
qua `SWIPELATE_API_URL`; Swift đọc `SwipelateAPI` trong Info.plist. Không cần
sửa URL mặc định hay rebuild bản đã trỏ production chỉ vì server bật gate.

`mobile/ios/build-beta-ipa.sh` vẫn mặc định URL alias **mobile-beta**. Bản đã
build theo alias không tự chuyển production. Trên macOS, muốn dùng script
đó đóng gói bản thử trỏ production cho cả app và extension:

```sh
cd mobile
SWIPELATE_BETA_URL=https://quick-translate-stats.request-desk.workers.dev bash ios/build-beta-ipa.sh
```

IPA vẫn chưa ký; chủ dự án ký/cài theo quy trình iOS hiện có. Android từ
thư mục `mobile`:

```sh
flutter build apk --release --dart-define=SWIPELATE_API=https://quick-translate-stats.request-desk.workers.dev
```

Không cấu hình key provider trong app. QA offline thực
tế và native iOS/Android không được thực hiện trong phase cấu hình này.

## Rollback

Trong `server/wrangler.toml`, đổi **chỉ** `MOBILE_API = "off"`; giữ
`MOBILE_POLISH = "off"`, các binding, provider và quota. Từ thư mục `server`:

```powershell
npx wrangler@4.170.0 deploy --config wrangler.toml --keep-vars
if ($LASTEXITCODE -ne 0) { throw 'Mobile rollback deploy failed' }
curl.exe -i 'https://quick-translate-stats.request-desk.workers.dev/v1/mobile/languages'
curl.exe -i -X POST 'https://quick-translate-stats.request-desk.workers.dev/v1/mobile/translate'
curl.exe -i -X OPTIONS 'https://quick-translate-stats.request-desk.workers.dev/v1/mobile/translate'
curl.exe -i 'https://quick-translate-stats.request-desk.workers.dev/features'
```

Ba request mobile phải 404, features vẫn 200. Không xoá bảng/counter,
không rollback schema, không đổi `POLISH_PAUSED` (ảnh hưởng desktop).
Request đã bắt đầu trước khi tắt có thể hoàn tất. Ghi lại thay đổi off trong
repo để lần deploy sau không bật lại vô ý; các test cấu hình rollout cố ý
expect on, vì vậy sẽ cần cập nhật kỳ vọng nếu giữ trạng thái rollback lâu dài.

Rollback này chỉ tắt **production**. Version URL beta đang tồn tại có cấu
hình on riêng, không bị đóng bởi deploy production. Nếu cần dừng toàn bộ
mobile, phải xử lý beta/preview riêng qua một thay đổi được chủ dự án cho phép;
không tuyên bố đã khoá toàn dịch vụ chỉ bằng gate production.

## Chi phí, lạm dụng và theo dõi

- 20.000 là trần ký tự tính hạn mức cho **toàn bộ ngày UTC**, reset 00:00 UTC
  (07:00 Việt Nam), không phải mỗi người. `source=auto,target=auto` tính gấp
  đôi: tối đa khoảng 10.000 ký tự nguồn/ngày nếu toàn bộ request ở chế độ này.
  Mỗi request tối đa 20 mục và 5.000 ký tự Unicode, trong phạm vi hạn mức còn lại.
  Mỗi mạng dùng tối đa 5.000 ký tự tính hạn mức mỗi ngày trên cả hai Worker.
- Beta và production dùng chung `MOBILE_DB` và bucket `total`; beta dừng
  ở 10.000, production ở 20.000 trên cùng counter, không cộng thành 30.000.
  Chưa reset hay xoá quota khi mở production.
- Dịch không yêu cầu đăng nhập; CORS `*` không phải kiểm soát truy cập.
  Bot có thể làm cạn quota; limiter 30/phút/mạng chỉ là một lớp bảo vệ,
  không phải trần request toàn cầu. GET languages cũng dùng limiter này.
- Google không key có thể trả 429/302 hoặc đổi định dạng; đây là beta có
  rủi ro khả dụng, không cam kết SLA. Chưa thử Google thật trong phase này.
  Provider lỗi hoàn quota; khi lỗi kéo dài, các lần thử lại vẫn tốn Worker,
  D1 và lưu lượng dù counter không tăng. Quota ký tự không phải trần hoá đơn.
- Mobile polish tắt nên không mở thêm lưu lượng Anthropic qua route mobile;
  `/polish` desktop và `/auth/*` dùng chung vẫn mở theo chính sách cũ.
  Theo dõi Worker request/error, D1 reads/writes, quota tổng và gửi OTP;
  đóng gate nếu lạm dụng tăng. Không bật log request body để chẩn đoán.
- D1 mobile lưu ngày, bucket băm mạng và số ký tự, không lưu nội dung dịch.
  Chữ được gửi Google; ảnh/OCR ở thiết bị. Cron 03:00 UTC xoá quota ngày cũ
  và bucket 0; salts/senders ngày cũ được dọn khi tạo salt ngày mới.
- Nếu chuyển Google Cloud Translation hoặc mở polish sau này, đặt ngân sách,
  quota phía provider và xem giá hiện hành trước khi triển khai. Không suy ra
  mức tiền bảo đảm từ 20.000 ký tự vì retry/refund và dịch vụ khác vẫn phát sinh.

## Kiểm chứng Phase 3

`node --test server/test/*.test.mjs`: 114 pass. `bash server/test/run.sh`:
11 admin tests và 130 integration checks pass. Các bài test dùng mock provider,
kiểm tra cấu hình production, migration mobile tối thiểu/idempotent, quota
toàn cục 20.000, tách D1, gate polish, rollback và các route desktop.
Không có `docs/*mobile*` sẵn trong checkout trước phase này; đã đối chiếu
`mobile/README.md`, `server/README.md`, cấu hình Flutter/iOS và memory.
