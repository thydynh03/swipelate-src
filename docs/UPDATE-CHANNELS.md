# Kênh cập nhật do chủ dự án kiểm soát / Owner-controlled updates

Mọi tag `v*`, kể cả `vX.Y.Z`, được build thành GitHub **prerelease** với `latest=false`. Repo phát hành là **thydynh03/swipelate**, đúng các hằng trong `src-tauri/src/updater.rs`. Chữ ký Ed25519 và SHA-256 không đổi.

## Quy trình / Owner flow

1. Đồng bộ version rồi chủ dự án đẩy tag: CI build bản thử nghiệm (beta), không đổi `/releases/latest`.
2. Admin → **Kênh cập nhật** liệt kê 30 release gần nhất: tag, ngày, prerelease/latest, tệp và chữ ký. Worker đọc API GitHub public, cache 30 giây. Chọn **Giao cho máy...**, tìm tên máy / biệt danh / mã máy trong danh sách phân trang, chọn máy và nhập lý do, rồi kiểm thử trên máy đã chọn.
3. Chọn **Phát hành cho tất cả**, đọc xác nhận trước/sau, nhập lý do rồi xác nhận. Worker đặt stable toàn cục. Chỉ định riêng của máy luôn được ưu tiên; chọn `stable` trong form thiết bị để bỏ chỉ định riêng.
4. Chọn **Thu hồi** ở release cũ hơn stable hiện tại (hoặc GitHub latest nếu chưa đặt stable), nhập lý do rồi xác nhận. App hỗ trợ channel được phép hạ phiên bản theo tag server; người dùng vẫn xác nhận cài. App cũ chỉ đề nghị phiên bản mới hơn, không tự hạ phiên bản.

Every pushed tag builds a prerelease, leaving GitHub latest unchanged. Assign it to selected device IDs, test it, then press **Release to everyone**. **Roll back** selects an older release. Device overrides take precedence; clearing an override returns it to global stable. Users still confirm installation.

## Migration và GitHub token / Migration and token

Chủ dự án tự chạy migration additive, rerunnable **`server/release-rollout.sql`**; `server/device-release.sql` đã triển khai. Migration mới tạo stable singleton, audit append-only và kết quả đồng bộ append-only. Trigger áp dụng stable cùng giao dịch ghi audit. Chưa có bảng mới: chỉ định máy vẫn hoạt động; nếu không có chỉ định thì trả `{}`, admin vô hiệu hóa phát hành toàn cục.

Owner-run migration: `server/release-rollout.sql`. It does not alter existing device assignments or audit. Missing rollout tables are tolerated; global controls remain disabled until migration.

Tạo fine-grained GitHub PAT chỉ cho repository **thydynh03/swipelate**, chỉ cấp **Contents: read and write** (Metadata read là quyền mặc định). Không cần quyền repo source hoặc Workflows. Chủ dự án tự nhập secret từ thư mục `server`:

```sh
npx wrangler secret put GITHUB_RELEASE_TOKEN --name quick-translate-stats
```

Có secret: Worker PATCH release với `prerelease: false`, `make_latest: "true"`. App 0.1.42 trở về trước và link tải website tiếp tục đọc GitHub latest. Không có secret: **chỉ đổi global stable**; app cũ không thấy cho tới khi chủ dự án tự bỏ prerelease và đánh dấu latest trên GitHub. Token không trả về browser, không ghi log hay D1.

Use a fine-grained token restricted to **thydynh03/swipelate**, with **Contents read/write only**. With the secret, promotion and rollback also mark the chosen GitHub release non-prerelease and latest. Without it, older clients require the owner to do that manually. See the [GitHub release API](https://docs.github.com/en/rest/releases/releases#update-a-release).

## API, audit và phục hồi / API, audit and recovery

`GET /update/channel?id=...`: chỉ định máy → stable toàn cục → `{}`. Chỉ trả tag, no-store, tối đa 10 lần/phút/mạng. ID không hợp lệ trả `{}`. App không nhận được channel hợp lệ sẽ fallback GitHub latest. Máy tắt telemetry và app cũ không hỏi channel; prerelease/latest gate vẫn bảo vệ chúng. Khi đã nhận tag nhưng không tải được release, app báo lỗi, không tự chọn release khác. Rollback vẫn kiểm chữ ký/checksum và kiểm tra lại chỉ định khi cài; dữ liệu cần tương thích ngược.

The channel response uses the same server-authorized tag for device and global selection. Only server assignment permits rollback. Telemetry-disabled and older clients use GitHub latest. A resolved tag whose release cannot be fetched is an error, not a fallback to another release.

Admin dùng Bearer session: `GET /admin/releases`, `POST /admin/release-rollout` với `tag`, `action` (`promote`/`rollback`), `reason`, `request_id`. API thiết bị giữ nguyên. Mọi thay đổi cần lý do. Audit lưu hash session, trước/sau, action, thời gian, request ID; admin hiển thị 50 dòng gần nhất. Retry cùng ID/nội dung không áp dụng lại; nội dung khác trả 409. Form giữ ID và nội dung khi retry lỗi mạng.

D1 và GitHub không có giao dịch chung: stable lưu trước, đồng bộ lỗi được ghi `failed` và hiển thị rõ. `manual`: chưa có token; `synced`: GitHub xác nhận PATCH; `pending`: chưa có kết quả. Pending chặn rollout khác để tránh đảo thứ tự. Nếu Worker dừng giữa chừng, chủ dự án kiểm tra GitHub và chắc chắn request cũ đã kết thúc, rồi thêm một dòng `failed` hoặc `synced` vào `release_rollout_result` cho request ID đó, không sửa audit. Sau đó gửi yêu cầu mới nếu cần thử lại.

D1 and GitHub updates are not atomic. Failed synchronization is explicit; interrupted pending operations require owner reconciliation before further rollouts. Duplicate requests never republish an older completed operation. The owner must verify native installation/rollback and live GitHub synchronization after deployment. This change does not run migrations, deploy, or publish releases.

## Tên máy / Device names

Chủ dự án tự chạy `server/device-names.sql` (additive, chạy lại được). Biệt danh chỉ dành cho API admin có xác thực, có audit append-only cùng giao dịch. Thiếu bảng: danh sách vẫn hoạt động, sửa biệt danh bị tắt. Danh sách lấy máy app từ visitors, mới nhất trước; ưu tiên biệt danh → tên máy báo về → mã rút gọn. Tên máy mặc định không gửi; bật tại Cài đặt → Giới thiệu → Gửi tên máy cho quản trị viên (cần bật thống kê). Mã máy có nút sao chép tại đó.

Owner runs `server/device-names.sql`; no migration is run automatically. Nicknames are admin-only and atomically audited. Missing tables disable nickname edits without blocking device selection. Search matches nickname, reported computer name and ID; devices are paginated newest first. Settings → About shows a copyable Device ID. Computer-name sharing is OFF by default and requires both explicit opt-in and usage statistics. Turning it off stops future name submissions; existing visitor records expire after 30 days.

Desktop release metadata: GET /update/release?tag=latest (or an exact valid vX.Y.Z / vX.Y.Z-beta.N tag) is public and uses a 300-second Worker Cache API cache. GITHUB_RELEASE_TOKEN is optional and remains a Worker secret; without it GitHub reads are anonymous. Only published release metadata is returned, including published_at; drafts return 404, other GitHub failures return 502. The app uses QT_STATS_URL for this route without a device ID, even when usage statistics are disabled, then falls back to the existing GitHub API URLs (and latest release page). Metadata can lag GitHub changes by up to five minutes. Installer SHA-256/Ed25519 verification is unchanged.
