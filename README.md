<div align="center">

<img src="website/assets/icon-256.png" width="96" alt="Swipelate logo">

# Swipelate

**Select text in any app. The translation appears right where you are.**

A lightweight desktop translator for Windows and macOS: online, offline, OCR and live captions, with English ↔ Vietnamese as the default pair.

[![Release](https://img.shields.io/github/v/release/thydynh03/swipelate?label=release&color=ff7a59)](https://github.com/thydynh03/swipelate/releases/latest)
[![GitHub downloads](https://img.shields.io/github/downloads/thydynh03/swipelate/total?label=GitHub%20downloads&color=2ea44f)](https://github.com/thydynh03/swipelate/releases)
[![Microsoft Store](https://img.shields.io/badge/Microsoft%20Store-Get%20it-0078d4?logo=microsoft)](https://apps.microsoft.com/detail/9NWX2CTRQ2RX)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%2010%2F11%20%7C%20macOS%2011%2B-lightgrey)

[Website](https://swipelate.com/) · [Documentation](https://swipelate.com/docs.html) · [Download](#download) · [Tiếng Việt](README.vi.md)

<img src="docs/images/hero.png" alt="Swipelate website: select text and the translation appears in place" width="860">

</div>

## Why Swipelate

Reading an email, a PDF or a chat in another language usually means copying text into a browser tab. Swipelate removes that step: highlight the text and a small popup shows the translation next to it, in any application, without switching windows.

### Adoption

<p align="center"><img src="docs/images/growth.svg" alt="Swipelate growth: cumulative downloads and active devices" width="820"></p>

| Metric (as of Dec 2026) | Count |
|---|---|
| Installs from Microsoft Store | **113** (93 in the last 30 days) |
| Installer downloads from GitHub | **225** |
| Devices active in the last 30 days | **184** |
| Devices that have ever used the app | **196** |

Figures come from the project's anonymous usage counter (no text or personal data is collected) and the Microsoft Store dashboard.

## Features

| | |
|---|---|
| **Select to translate** | Drag, double-click or triple-click, then click the small icon (or enable instant translate). |
| **Hotkeys** | `Alt+Q` translate selection · `Alt+W` OCR a screen region · `Alt+E` translate a whole window · `Alt+R` live translation (screen, region or system audio) · `Alt+T` polish writing · `Alt+X` pause/resume. On macOS: `Control+Option+…`. |
| **Offline mode** | On-device Opus-MT models (CoreML on Apple Silicon). Automatic fallback when the network drops. |
| **Built-in dictionary** | 107,000+ English–Vietnamese entries from Wiktionary, with parts of speech and phonetics. |
| **OCR & live captions** | Windows OCR / VietOCR and Apple Vision; live captions from system audio. |
| **Writing polish** | Fix grammar and rewrite in a chosen tone, replaced in place. |
| **Vocabulary & flashcards** | Save words, sync across desktop, web and mobile, review with spaced repetition. |
| **Clipboard panel** | Spotlight-style history to paste again, pin or translate. |
| **Subtitles** | Drag in `.srt` / `.vtt` files to translate them in batch. |
| **macOS integration** | Services menu, `swipelate://` URL scheme for Shortcuts and Raycast. |

### Translation engines

1. **Google** (default, no key required).
2. **Offline** Opus-MT running on your machine.
3. **Claude, DeepL or any OpenAI-compatible API** (ChatGPT, Gemini, Ollama, LM Studio) when you add your own key.

## Download

| Platform | Download | Notes |
|---|---|---|
| Windows 10/11 x64 | [Microsoft Store](https://apps.microsoft.com/detail/9NWX2CTRQ2RX) | Recommended: no SmartScreen warning, automatic updates |
| Windows 10/11 x64 | [Swipelate-Setup-x64.exe](https://github.com/thydynh03/swipelate/releases/latest/download/Swipelate-Setup-x64.exe) | Built-in updater |
| macOS 11+ (Apple Silicon) | [Swipelate-macOS-AppleSilicon.dmg](https://github.com/thydynh03/swipelate/releases/latest/download/Swipelate-macOS-AppleSilicon.dmg) | Needs Accessibility and Screen Recording permissions |

Every release ships `SHA256SUMS.txt` for verifying installers.

<p align="center"><img src="docs/images/docs.png" alt="Swipelate documentation page" width="760"></p>

## Building from source

Requirements: Node 24+, pnpm, Rust stable; on Windows, MSVC Build Tools and WebView2.

```bash
pnpm install
pnpm tauri dev                      # run in development
pnpm build                          # type-check and build the frontend
cd src-tauri && cargo test          # Rust tests
pnpm tauri build --bundles nsis     # Windows installer
```

Server tests: `cd server && npm test`. Website and script tests: `node --test website/test/*.test.mjs scripts/*.test.mjs`.

## Project structure

| Path | Contents |
|---|---|
| `src-tauri/` | Rust core (Tauri 2): selection detection, popup, OCR, engines, updater |
| `src-tauri/src/platform/` | OS-specific code; `windows.rs` and `macos.rs` expose the same API |
| `src/` | React UI: popup, capture overlay, clipboard panel, settings |
| `server/` | Cloudflare Worker + D1: anonymous stats, accounts, Pro, payments |
| `website/` | swipelate.com (Cloudflare Workers static assets) |
| `mobile/` | Mobile app |
| `docs/` | Plans, specs and project memory |

## Contributing

Bug reports, ideas and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first, and report security issues privately as described in [SECURITY.md](SECURITY.md).

## Privacy

Translation text is sent only to the engine you choose, or stays on your device in offline mode. The usage counter is anonymous and never records text. Details: [privacy policy](https://swipelate.com/privacy.html).

## License

[MIT](LICENSE) © 2026 thydynh03. Dictionary data from Wiktionary is licensed CC BY-SA, see `src-tauri/data/NOTICE.md`.
