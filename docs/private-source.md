# Chuyển mã nguồn sang private

Mục tiêu: repo mã nguồn `thydynh03/swipelate-src` là **private**; repo `thydynh03/swipelate` là **public** nhưng chỉ có README và Releases; web `swipelate.com` chạy trên Cloudflare. Link tải `github.com/thydynh03/swipelate/releases/latest/download/<tên>` và bộ cập nhật trong app (`api.github.com/repos/thydynh03/swipelate/releases/latest`) không đổi, nên các bản đã cài vẫn tự cập nhật.

Làm **đúng thứ tự** dưới đây: web và link tải không lúc nào bị sập. Mỗi bước có lệnh kiểm tra; chưa đạt thì dừng, đừng làm bước sau.

Lệnh `gh`, `curl`, `git` chạy trong Git Bash.

## 0. Trước khi bắt đầu

- Branch `chore/private-source` đã có: gỡ mọi link tới mã nguồn khỏi web, app, README; trang `contact.html` + endpoint `POST /contact`; `website/wrangler.jsonc` + `website/worker.js` cho Cloudflare; `release.yml` đăng lên repo public.
- Duyệt nội dung giấy phép mới: `website/license.html` và `LICENSE` (bộ cài Windows hiện file này). Các bản đến 0.1.32 vẫn theo MIT; từ 0.1.33 là giấy phép dùng miễn phí, không công khai mã nguồn.

## 1. Máy chủ: bảng `contact_messages` và route `/contact`

Form liên hệ gửi về Worker sẵn có (`server/`). Phải làm trước khi web mới lên, nếu không form báo lỗi.

```bash
cd server && npx wrangler d1 execute quick-translate-stats --remote --file schema.sql
```

```bash
cd server && npx wrangler deploy
```

`schema.sql` chỉ có `CREATE TABLE IF NOT EXISTS` và `INSERT OR IGNORE`, chạy lại không mất dữ liệu. Tuỳ chọn: muốn nhận email khi có tin mới thì bỏ dấu `#` ở dòng `CONTACT_NOTIFY` trong `server/wrangler.toml`, điền email của bạn rồi deploy lại (dùng Resend sẵn có).

Kiểm tra (phải ra `{"ok":true}`; tin này hiện trong trang quản trị, bấm "Đánh dấu đã xử lý"):

```bash
curl -s -X POST https://quick-translate-stats.request-desk.workers.dev/contact -H "content-type: application/json" -d '{"topic":"other","message":"Thử form liên hệ sau khi deploy","elapsed":9000}'
```

## 2. Đưa web mới lên (vẫn trên GitHub Pages)

Merge `chore/private-source` vào `main` và đẩy lên. Workflow `website` cập nhật GitHub Pages như mọi khi.

Kiểm tra: https://swipelate.com/contact.html gửi được tin; trang chủ, chân trang không còn chữ "Mã nguồn" hay link `github.com/thydynh03/swipelate` nào ngoài link tải.

## 3. Web sang Cloudflare

Vì sao không dùng Cloudflare **Pages**: Pages luôn chuyển `/docs.html` sang `/docs` (không tắt được), nên `google59c0ec488f146fc5.html` (file xác minh Google Search Console), canonical và sitemap đều bị chuyển hướng. Thay vào đó dùng **Workers static assets** (cùng mục *Workers & Pages*, cũng miễn phí và tự deploy khi đẩy `main`): `website/wrangler.jsonc` đặt `html_handling: "none"` để giữ nguyên mọi URL `.html`, `website/worker.js` lo `/`, đường dẫn không đuôi (`/docs`) và trang 404, giống GitHub Pages.

### 3a. Tạo Worker từ GitHub

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Import a repository** (Workers, không phải Pages).
2. Kết nối GitHub nếu được hỏi. Ở bước cấp quyền cho ứng dụng Cloudflare trên GitHub, chọn **Only select repositories** → chọn repo mã nguồn (`swipelate`, sau này là `swipelate-src`).
3. Chọn repo đó, rồi điền:
   - Project name: `swipelate-site` (khớp `name` trong `website/wrangler.jsonc`)
   - Production branch: `main`
   - Root directory (Advanced settings → Path): `website`
   - Build command: để trống
   - Deploy command: `npx wrangler deploy`
   - Build watch paths (nếu có): Include `website/*` để đẩy code app không kích hoạt build web.
4. **Create and deploy**. Đợi build xong.

### 3b. Kiểm tra bản `*.workers.dev` trước khi trỏ tên miền

Thay `<địa-chỉ>` bằng địa chỉ dashboard hiện (dạng `swipelate-site.<tài-khoản>.workers.dev`). Mọi dòng phải là `200`, trừ dòng cuối là `404`:

```bash
for p in / /docs.html /docs /license.html /privacy.html /terms.html /pricing.html /contact.html /stats.html /learn.html /sitemap.xml /robots.txt /google59c0ec488f146fc5.html /assets/site.css /khong-co; do echo "$(curl -s -o /dev/null -w '%{http_code}' https://<địa-chỉ>$p) $p"; done
```

Mở `https://<địa-chỉ>/contact.html` trên trình duyệt, gửi thử một tin.

### 3c. Trỏ swipelate.com sang Worker (không gián đoạn)

Hiện tại `swipelate.com` có 4 bản ghi A tới GitHub (`185.199.108–111.153`, đám mây xám) và `www` là CNAME. Cách dưới đây không xoá bản ghi DNS nào, nên không có lúc nào tên miền trỏ vào khoảng trống.

1. **SSL/TLS** → Overview: đặt chế độ **Full (strict)** (GitHub Pages có chứng chỉ hợp lệ cho swipelate.com).
2. **DNS** → Records: bật **Proxied** (đám mây cam) cho 4 bản ghi A của `swipelate.com` và bản ghi `www`. Lúc này web vẫn do GitHub Pages phục vụ, chỉ đi qua Cloudflare. Kiểm tra `https://swipelate.com/` vẫn 200.
3. **Rules** → **Redirect Rules** → Create → mẫu **Redirect from WWW to root** (301, giữ đường dẫn và query). Thay cho chuyển hướng www của GitHub.
4. **Workers & Pages** → `swipelate-site` → **Settings** → **Domains & Routes** → **Add** → **Route**: `swipelate.com/*`, zone `swipelate.com`. Từ giây này Worker phục vụ web.
5. Kiểm tra: header `server` phải là `cloudflare` và không còn `x-github-request-id`:

```bash
curl -sI https://swipelate.com/ | grep -iE "^(HTTP|server|x-github)"
```

```bash
for p in / /sitemap.xml /google59c0ec488f146fc5.html /contact.html; do echo "$(curl -s -o /dev/null -w '%{http_code}' https://swipelate.com$p) $p"; done
```

```bash
curl -sI https://www.swipelate.com/docs.html | grep -iE "^(HTTP|location)"
```

6. Đợi ít nhất 15 phút rồi mới gỡ GitHub Pages: repo → **Settings** → **Pages** → Custom domain: **Remove**, rồi **Unpublish site** (hoặc Source: None). Sau đó xoá `.github/workflows/pages.yml` (commit riêng). Bốn bản ghi A cứ để nguyên (Proxied): route của Worker nhận hết yêu cầu, không yêu cầu nào tới GitHub nữa.
7. Google Search Console: mở thuộc tính swipelate.com, kiểm tra vẫn ở trạng thái đã xác minh; gửi lại `https://swipelate.com/sitemap.xml`.

## 4. Repo công khai cho bộ cài

Cách làm dưới đây dùng tên tạm để không có lúc nào link tải hay bộ cập nhật trả 404.

### 4a. Tải bộ cài của bản mới nhất về máy

```bash
mkdir -p ~/swipelate-releases && cd ~/swipelate-releases && gh release download v0.1.32 --repo thydynh03/swipelate --dir v0.1.32 && gh release view v0.1.32 --repo thydynh03/swipelate --json body -q .body > v0.1.32/notes.md && ls -l v0.1.32
```

Phải có `Swipelate-Setup-x64.exe`, `Swipelate-macOS-AppleSilicon.dmg`, `SHA256SUMS.txt`, các bản `QuickTranslate-*` và `Swipelate-0.1.32-*`, tiện ích YouTube. Kiểm SHA-256: `cd v0.1.32 && sha256sum -c SHA256SUMS.txt`. Muốn chép thêm bản cũ thì lặp lại với tag khác.

### 4b. Tạo repo public bằng tên tạm, đăng bản 0.1.32

1. GitHub → **New repository**: tên `swipelate-releases`, **Public**, tích **Add a README file**. Không thêm .gitignore, không thêm license.
2. Sửa README của repo đó: dán nội dung `docs/public-repo/README.md` (link trong đó đã ghi `thydynh03/swipelate`, đúng sau khi đổi tên ở 4c).
3. Đăng release (tag tạo trên `main` của repo public, nên mục "Source code" tự sinh của GitHub chỉ chứa README):

```bash
cd ~/swipelate-releases/v0.1.32 && gh release create v0.1.32 --repo thydynh03/swipelate-releases --target main --title "Swipelate 0.1.32" --notes-file notes.md --latest $(ls | grep -v '^notes.md$')
```

Kiểm tra: `gh release view v0.1.32 --repo thydynh03/swipelate-releases` liệt kê đủ tệp.

### 4c. Đổi tên hai repo, liền nhau

1. Repo mã nguồn `swipelate` → **Settings** → General → Repository name: `swipelate-src` → **Rename**. Lúc này link cũ được GitHub chuyển tiếp sang `swipelate-src` (vẫn public), nên tải và cập nhật vẫn chạy.
2. Ngay sau đó, repo `swipelate-releases` → Settings → Repository name: `swipelate` → Rename. Repo mới mang đúng tên cũ thì GitHub bỏ chuyển tiếp; mọi link `thydynh03/swipelate` giờ trỏ vào repo chỉ có README và Releases.

Kiểm tra (phải ra `v0.1.32` và hai dòng `302`):

```bash
curl -s https://api.github.com/repos/thydynh03/swipelate/releases/latest | grep '"tag_name"'
```

```bash
for f in Swipelate-Setup-x64.exe Swipelate-macOS-AppleSilicon.dmg; do curl -s -o /dev/null -w "%{http_code} $f\n" https://github.com/thydynh03/swipelate/releases/latest/download/$f; done
```

```bash
curl -s https://api.github.com/repos/thydynh03/swipelate | grep -E '"(full_name|private|size)"'
```

### 4d. Cầu nối cho bản 0.1.13–0.1.21 (tên cũ Quick Translate)

Các bản này kiểm cập nhật ở `thydynh03/quick-translate`. Tên đó đang được GitHub chuyển tiếp tới repo mã nguồn, nên khi repo đó private, các bản này hết tự cập nhật. Tạo thêm một repo public `quick-translate` (chỉ README, dán cùng nội dung) và đăng cùng bản 0.1.32 (đã có sẵn các tệp `QuickTranslate-*` mà các bản cũ tìm):

```bash
cd ~/swipelate-releases/v0.1.32 && gh release create v0.1.32 --repo thydynh03/quick-translate --target main --title "Swipelate 0.1.32" --notes-file notes.md --latest $(ls | grep -v '^notes.md$')
```

Cập nhật một lần lên bản mới, các máy đó chuyển sang kiểm ở `thydynh03/swipelate`. Không cần đăng thêm bản nào vào repo này.

### 4e. Token cho workflow phát hành

1. GitHub → avatar → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
   - Name: `swipelate release`; Expiration: tuỳ bạn (đặt lịch nhắc đổi trước khi hết hạn).
   - Repository access: **Only select repositories** → `thydynh03/swipelate` (repo public).
   - Permissions → Repository permissions → **Contents: Read and write**. Không cấp gì khác.
2. Repo `swipelate-src` → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**: tên `RELEASE_TOKEN`, dán token. Không dán token vào file, chat hay commit nào.
3. Biến `QT_STATS_URL` và các biến `MSIX_*` vẫn giữ nguyên khi đổi tên repo.

## 5. Chuyển `swipelate-src` sang private

Chỉ làm khi bước 3 (web đã ở Cloudflare, GitHub Pages đã gỡ) và bước 4 đã kiểm tra xong. Gói GitHub Free không chạy GitHub Pages cho repo private.

1. `swipelate-src` → **Settings** → cuối trang **Danger Zone** → **Change repository visibility** → **Make private**.
2. Cloudflare → `swipelate-site` → Settings → Build: repo vẫn hiện là `thydynh03/swipelate-src`. Nếu báo mất kết nối, bấm kết nối lại và chọn đúng repo (ứng dụng Cloudflare trên GitHub phải được cấp quyền cho repo này).
3. Trên máy, cập nhật remote (worktree dùng chung cấu hình nên chạy một lần):

```bash
git -C /e/Templates/quick-translate remote set-url origin https://github.com/thydynh03/swipelate-src.git && git -C /e/Templates/quick-translate fetch origin
```

4. Lưu ý gói Free: repo private không áp được branch protection / ruleset, nên kiểm tra bắt buộc `ci` trước khi merge không còn bị ép (workflow vẫn chạy, chỉ là không chặn merge).

## 6. Kiểm tra cuối

```bash
curl -s https://api.github.com/repos/thydynh03/swipelate/releases/latest | grep -E '"tag_name"|"name": "Swipelate-Setup-x64.exe"'
```

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://api.github.com/repos/thydynh03/swipelate-src
```

(phải là `404` khi không đăng nhập: repo đã private.)

```bash
for p in / /sitemap.xml /google59c0ec488f146fc5.html; do echo "$(curl -s -o /dev/null -w '%{http_code}' https://swipelate.com$p) $p"; done
```

```bash
curl -s https://swipelate.com/ https://swipelate.com/docs.html https://swipelate.com/license.html | grep -oE 'github\.com/thydynh03/[a-z-]+(/[a-z]+)?' | sort | uniq -c
```

(chỉ được còn `github.com/thydynh03/swipelate/releases`.)

Trong app 0.1.31/0.1.32: Cài đặt → Giới thiệu → **Kiểm tra cập nhật** phải báo đang dùng bản mới nhất (hoặc có bản mới nếu đã phát hành 0.1.33).

## Phát hành sau khi chuyển

Như cũ: tăng version ở 3 file rồi đẩy tag `vX.Y.Z` lên `swipelate-src`. Workflow `release` dựng bộ cài rồi đăng lên `thydynh03/swipelate` bằng `RELEASE_TOKEN`. Ghi chú phát hành lấy từ `docs/release-notes/vX.Y.Z.md` nếu có, không thì từ tiêu đề các commit kể từ tag trước (chỉ tiêu đề, không có mã).

### Chi phí GitHub Actions (repo private)

Repo public dùng runner miễn phí; repo private dùng hạn mức của gói Free: 2.000 phút/tháng, 500 MB lưu artifact. Giá vượt hạn mức (bảng giá GitHub, tháng 10/2026): Linux $0,006/phút, Windows $0,010/phút, macOS $0,062/phút; mỗi job làm tròn lên phút. Phút Windows và macOS tiêu hạn mức nhanh hơn Linux (trước nay hệ số 2× và 10×, khớp với tỉ lệ giá).

| Workflow | Thời gian đo (bản 0.1.30–0.1.32) | Quy đổi hạn mức (2×/10×) | Nếu trả tiền |
|---|---|---|---|
| `release`, mỗi lần phát hành | Windows 10–12 phút, macOS 8–10 phút, publish 1 phút | ~120 phút | ~$0,75 |
| `build`, mỗi lần push/PR có đổi code app | Windows 2–6 phút, macOS 2–4 phút, 2 job Linux 1 phút | ~25–55 phút | ~$0,15–0,32 |

Ví dụ một tháng 4 lần phát hành và 30 lần chạy `build`: khoảng 500 + 1.000–1.600 = 1.500–2.100 phút quy đổi, sát hoặc vượt 2.000. Không gắn thẻ thanh toán (hoặc đặt spending limit $0) thì khi hết hạn mức các job chỉ dừng, không bị trừ tiền. Muốn tiết kiệm: cho job macOS của `build` chỉ chạy khi push `main` hoặc chạy tay, không chạy trên mọi PR.
