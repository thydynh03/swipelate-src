# Swipelate

> Repo mã nguồn **riêng tư** (`swipelate-src`). Bộ cài phát hành công khai ở repo `thydynh03/swipelate` (chỉ có README và Releases). Không đưa link tới repo này lên web hay app.

Ứng dụng desktop chạy nền: bôi đen văn bản ở bất kỳ phần mềm nào, bản dịch hiện trong popup ngay tại vùng bôi đen. Mặc định dịch Anh ↔ Việt.

Trước bản 0.1.22 app có tên **Quick Translate**. Bản cài cũ tự cập nhật lên Swipelate và giữ nguyên cài đặt; trên macOS, kéo Swipelate vào Applications rồi xoá "Quick Translate" cũ.

**Trang giới thiệu và tải về:** https://swipelate.com/ · [Tài liệu](https://swipelate.com/docs.html) · [Giấy phép](https://swipelate.com/license.html)

## Tải về

| Hệ điều hành | Tệp | Ghi chú |
|---|---|---|
| Windows 10/11 x64 | [Swipelate-Setup-x64.exe](https://github.com/thydynh03/swipelate/releases/latest/download/Swipelate-Setup-x64.exe) | Đầy đủ tính năng |
| macOS 11+ (Apple Silicon) | [Swipelate-macOS-AppleSilicon.dmg](https://github.com/thydynh03/swipelate/releases/latest/download/Swipelate-macOS-AppleSilicon.dmg) | Đầy đủ tính năng (OCR Vision, hover, nghe tiếng macOS 13+, Services, Shortcuts) |
| macOS 11+ (Intel) | [Swipelate-macOS-Intel.dmg](https://github.com/thydynh03/swipelate/releases/latest/download/Swipelate-macOS-Intel.dmg) | Hỗ trợ máy Mac chip Intel x64 |

Nếu bộ cài chưa ký số Developer ID / chứng chỉ Windows, hệ điều hành sẽ cảnh báo khi mở lần đầu; xem hướng dẫn trong trang tài liệu.

## Cách dùng

| Thao tác (Windows / macOS) | Kết quả |
|---|---|
| Bôi đen (kéo chuột, double-click, triple-click) rồi bấm biểu tượng nhỏ cạnh con trỏ | Dịch vùng bôi đen (hoặc dịch ngay nếu bật Instant Translate) |
| `Alt+Q` / `Control+Option+Q` | Dịch vùng bôi đen, không cần bấm biểu tượng |
| `Alt+W` / `Control+Option+W` rồi kéo một hình chữ nhật | Dịch chữ trong vùng màn hình (OCR), dùng cho ảnh, PDF scan |
| `Alt+E` / `Control+Option+E` | Dịch cả cửa sổ đang mở, bản dịch phủ lên từng đoạn chữ |
| `Alt+R` / `Control+Option+R` | Dịch thời gian thực: (1) toàn màn hình, (2) chọn vùng với nền mờ, (3) **Nghe tiếng** (Windows Live Captions / macOS 13+ ScreenCaptureKit + Apple Speech) |
| `Alt+T` / `Control+Option+T` | **Trau chuốt** văn bản đang bôi đen (sửa ngữ pháp, viết lại theo giọng văn, thay thế tại chỗ) |
| `Alt+X` / `Control+Option+X` | Thoát nhanh ứng dụng |
| `Cmd+Shift+V` (macOS; tắt sẵn trên Windows) | **Bảng clipboard** kiểu Spotlight: dán lại, ghim hoặc dịch các đoạn đã sao chép |
| Bấm một từ trong phần văn bản gốc của popup | Tra riêng từ đó |
| Giữ `Ctrl` (Windows) / `⌃ Control` (macOS) và rê chuột lên văn bản | Dịch từ hoặc cả câu dưới con trỏ |
| Tab **Phụ đề** trong Cài đặt | Kéo thả tệp `.srt` / `.vtt` để dịch phụ đề theo lô |
| Chuột phải → **Services** (macOS) hoặc `swipelate://translate?text=...` | Gọi Dịch / Trau chuốt trực tiếp từ menu chuột phải hệ thống, Apple Shortcuts, Raycast |
| Biểu tượng ở khay hệ thống (Windows) / thanh menu (macOS) | Mở Cài đặt, bật/tắt tự hiện biểu tượng, kiểm tra cập nhật, thoát |

Tra một từ tiếng Anh thì popup có thêm nghĩa theo từ loại, phiên âm, định nghĩa tiếng Anh và nút mở từ điển Cambridge / Oxford.

## Engine dịch

1. **Google** (mặc định): không cần key, cần mạng.
2. **Offline**: model Opus-MT chạy trên máy (hỗ trợ CoreML trên Apple Silicon với dự phòng CPU), không cần mạng hay key. Tải model trong Cài đặt → Engine dịch (khoảng 107 MB mỗi chiều). Khi engine chính lỗi (ví dụ mất mạng), ứng dụng tự chuyển sang offline.
3. **Claude, DeepL, AI qua OpenAI API** (ChatGPT, Gemini, Ollama, LM Studio): chỉ dùng khi bạn cấu hình; là dự phòng sau offline.

Offline dịch câu tốt. Từ đơn tiếng Anh được tra trong từ điển Anh–Việt đóng gói sẵn (hơn 107.000 từ từ Wiktionary, CC BY-SA, xem `src-tauri/data/NOTICE.md`; tạo lại bằng `scripts/build-dictionary.py`), kể cả dạng biến đổi như “leveraging”. Từ không có trong từ điển thì chuyển sang nguồn online khi có mạng.

## Phát triển

Cần Node 20+, pnpm, Rust (stable) và trên Windows là MSVC Build Tools + WebView2.

```bash
pnpm install
```

```bash
pnpm tauri dev
```

```bash
pnpm tauri build
```

Test:

```bash
cd src-tauri && cargo test
```

Test dịch offline thật (tải khoảng 210 MB model vào thư mục tạm):

```bash
cd src-tauri && cargo test offline_end_to_end -- --ignored --nocapture
```

Xem web cục bộ (`website/`):

```bash
cd website && npx wrangler dev
```

## Cấu trúc

- `src-tauri/src/platform/`: phần riêng từng hệ điều hành (`windows.rs`, `macos.rs` cùng tập hàm public: đọc vùng bôi đen, hook chuột, cửa sổ nổi, OCR, nghe tiếng, Services, bảng clipboard).
- `src-tauri/src/engine/`: các engine dịch, trau chuốt và từ điển.
- `src-tauri/src/popup.rs`, `trigger.rs`, `capture.rs`, `clipboard.rs`, `subtitles.rs`, `vocab.rs`: popup, nhận diện thao tác bôi đen, chọn vùng/dịch trực tiếp, clipboard, phụ đề, từ vựng.
- `src/`: giao diện React (popup, lớp chọn vùng, bảng clipboard, cài đặt).
- `website/`: trang giới thiệu tĩnh chạy trên **Cloudflare Workers static assets** (`website/wrangler.jsonc`, `website/worker.js`), tự triển khai khi đẩy `main` (xem `docs/private-source.md`).
- `server/`: Cloudflare Worker + D1 cho thống kê, tài khoản Pro, proxy trau chuốt, thanh toán PayOS và form liên hệ.
- `.github/workflows/`: `build` (test trên Windows + macOS), `release` (đẩy tag `v*` để dựng bộ cài Windows x64, macOS Apple Silicon & Intel và đăng lên Releases của repo công khai `thydynh03/swipelate`).
- `docs/PLAN.md`, `docs/memory/`: kế hoạch, tiến độ, bài học, quyết định.

## Giới hạn hiện tại

- Trên macOS cần cấp quyền **Accessibility**, **Input Monitoring** (bôi đen/hook chuột), **Screen Recording** (OCR/nghe tiếng) và **Speech Recognition** (nghe tiếng macOS 13+). Có thể xem trạng thái và mở nhanh trong Cài đặt → Chung.
- Trong một số app Electron/Chromium chưa bật đầy đủ Accessibility, popup có thể đặt theo vị trí con trỏ thay vì toạ độ chính xác của vùng bôi đen.
- Trên Windows, không hoạt động trên cửa sổ chạy quyền admin trừ khi Swipelate cũng chạy quyền admin.
- Trên Windows, OCR tiếng Việt cần tải model `ocr-vi` (VietOCR); trên macOS, Apple Vision đọc tiếng Việt trực tiếp.
- API key lưu dạng văn bản thường trong thư mục dữ liệu ứng dụng (`%APPDATA%\com.quicktranslate.app\settings.json` trên Windows, `~/Library/Application Support/com.quicktranslate.app/settings.json` trên macOS).

## Giấy phép

© 2026 thydynh03, phần mềm miễn phí, mã nguồn không công khai từ bản 0.1.33; các bản đến 0.1.32 theo MIT. Xem [LICENSE](LICENSE). Dữ liệu từ điển Anh–Việt lấy từ Wiktionary (CC BY-SA), xem `src-tauri/data/NOTICE.md`.
