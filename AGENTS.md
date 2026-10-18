# AGENTS.md

Quy tắc cho mọi AI làm việc trong repo này. Đọc `docs/memory/PROGRESS.md` trước khi bắt đầu.

## Dự án

Swipelate: app desktop Tauri 2 (Rust + React/TypeScript). Bôi đen văn bản ở bất kỳ ứng dụng nào, bản dịch hiện trong popup tại vùng bôi đen. Windows đầy đủ; macOS thử nghiệm.

## Lệnh

- Cài: `pnpm install`
- Chạy dev: `pnpm tauri dev`
- Kiểm tra kiểu frontend: `pnpm build`
- Test Rust: `cd src-tauri && cargo test`
- Build bộ cài Windows: `pnpm tauri build --bundles nsis`
- Xem web: `python -m http.server 4173 --directory website` (giống bản thật hơn: `cd website && npx wrangler dev`)

## Quy tắc

- Thứ tự engine là yêu cầu của chủ dự án: Google (mặc định) → offline trên máy → Claude/DeepL khi có key. Không đổi.
- Không cào web từ điển. Chỉ dùng API công khai hoặc mở link.
- Phần riêng hệ điều hành chỉ nằm trong `src-tauri/src/platform/`. Hai file `windows.rs` và `macos.rs` phải có cùng tập hàm public.
- Popup và lớp OCR tạo bằng code trong `setup`, không khai báo trong `tauri.conf.json`.
- Nội dung web (`website/`) phải khớp với tính năng thật. Tính năng chưa có trên macOS thì ghi rõ.
- Mã nguồn không công khai. Repo này là `thydynh03/swipelate-src` (private); repo public `thydynh03/swipelate` chỉ có README và Releases. Không đưa link tới repo mã nguồn, chữ "mã nguồn mở / open source" hay link GitHub Issues lên web, app, README công khai hay SEO (JSON-LD). Liên hệ và báo lỗi đi qua `website/contact.html` (`POST /contact` của Worker, đọc trong `stats.html`). Chi tiết: `docs/private-source.md`.
- Web `website/` chạy trên Cloudflare Workers static assets (`website/wrangler.jsonc`, `website/worker.js`), tự deploy khi đẩy `main`. Không dùng Cloudflare Pages: Pages đổi `/x.html` thành `/x`, làm hỏng file xác minh Google và canonical.
- Tên tệp phát hành cố định (`Swipelate-Setup-x64.exe`, `Swipelate-macOS-AppleSilicon.dmg`): web liên kết tới `github.com/thydynh03/swipelate/releases/latest/download/<tên>` và app kiểm cập nhật ở `api.github.com/repos/thydynh03/swipelate/releases/latest`. Workflow `release` đăng lên repo public bằng secret `RELEASE_TOKEN`.
- Phát hành: tăng version ở `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, rồi đẩy tag `vX.Y.Z`.
- Commit, push, tạo tag: chỉ khi chủ dự án yêu cầu. Không nhập API key hay secret thay người dùng.
- Key Anthropic của proxy Pro (và key Resend, PayOS) chỉ nằm trong secret của Worker (`wrangler secret put`), không bao giờ nằm trong app hay repo. Server không ghi nội dung văn bản người dùng vào log hay D1.
- Trau chuốt có thứ tự engine riêng (key Claude → API kiểu OpenAI → Swipelate Pro → LanguageTool), không đổi thứ tự engine dịch. Prompt nằm ở hai nơi: `src-tauri/src/engine/writing.rs` và `server/src/polish.js`; sửa cả hai.
- Lỗi đã gặp ghi vào `docs/memory/LESSONS.md`; quyết định ghi vào `docs/memory/DECISIONS.md`.
