# Security Policy

## Supported versions

Only the latest release receives security fixes. The app updates itself (or through the Microsoft Store), so please update before reporting.

## Reporting a vulnerability

Please do not open a public issue for security problems. Report them privately through [GitHub private vulnerability reporting](https://github.com/thydynh03/swipelate-src/security/advisories/new) or the contact form at https://swipelate.com/contact.html.

Include the affected version, steps to reproduce and the impact you expect. You should receive a reply within 7 days. Once a fix ships, we are happy to credit you in the release notes.

## Scope

- The desktop app (`src-tauri/`, `src/`), including the updater and the `swipelate://` URL scheme.
- The Cloudflare Worker (`server/`): accounts, payments and stats.
- The website (`website/`) and browser extension (`extension/`).
