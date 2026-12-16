# Contributing to Swipelate

Thanks for helping improve Swipelate. Issues and pull requests in English or Vietnamese are both welcome.

## Reporting bugs and ideas

Open a GitHub issue with:

- Your OS and version, and the Swipelate version (Settings → About).
- What you did, what you expected and what happened.
- The relevant lines of the log file (`%TEMP%\swipelate.log` on Windows, `$TMPDIR/swipelate.log` on macOS). Remove any personal text first.

## Development setup

Requirements: Node 24+, pnpm, Rust stable; on Windows, MSVC Build Tools and WebView2.

```bash
pnpm install
pnpm tauri dev
```

## Before opening a pull request

Run the checks that apply to your change:

| Area | Command |
|---|---|
| Frontend (`src/`) | `pnpm build` |
| Rust (`src-tauri/`) | `cd src-tauri && cargo test` |
| Server (`server/`) | `cd server && npm test` |
| Website and scripts | `node --test website/test/*.test.mjs scripts/*.test.mjs` |

## Ground rules

- Keep OS-specific code inside `src-tauri/src/platform/`. `windows.rs` and `macos.rs` must expose the same public functions.
- Keep the translation engine order: Google (default) → offline → Claude/DeepL/OpenAI-compatible when a key is set.
- Do not scrape dictionary websites. Use public APIs or open links.
- Never commit API keys or secrets. Server secrets go through `wrangler secret put`.
- The server must not log or store user text.
- Website content must match the real features. If a feature is missing on macOS, say so.
- Keep pull requests focused: one fix or feature per PR, with tests where practical.

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
