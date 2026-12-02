# PR 118 review follow-up

2026-12-02. Budget: nine minutes. 60 fixed; 0 declined; 0 not reached. The final nine were completed in a second nine-minute session on fix/pr118-rest from 52eea27. Numbers follow the supplied review file in order. No review threads were posted or resolved.


## Remaining-nine verification (2026-12-02)

All nine findings were verified as real and fixed; none declined. No review data was executed and no review threads were posted or resolved.

- `CARGO_TARGET_DIR=E:/Templates/swipelate-pr118-rest/target cargo test --locked`: 165 passed, 20 ignored, 0 failed (final source).
- `pnpm build`: passed. Dependencies installed with `pnpm install --frozen-lockfile`.
- `node --experimental-strip-types --test scripts/*.test.mjs scripts/*.test.mts server/test/*.test.mjs website/test/*.test.mjs`: 120 passed, 0 failed.
- `bash server/test/run.sh`: 11 admin tests and 127 integration assertions passed, ALL OK; local-only Wrangler, isolated ports 8891/8899.
- `flutter analyze`: no issues; `flutter test`: 8 passed.
- Existing line endings preserved, including the mixed-ending beta entrypoint; changed text decodes as UTF-8 without BOM. CRLF is intentionally retained (`git -c core.whitespace=cr-at-eol diff --check`).
- Native iOS launch/linking and real GUI tray/settings concurrency were not exercised; the latter is covered by frontend and Rust regression tests. Rust still reports the pre-existing unused translate_in_context helper.
- No push, tag, release, deploy, remote Wrangler, or main merge. The requested local target/ build output is left in place; test transcripts are in ignored review-*.log files.

The earlier verification paragraph below describes the first session, not this worktree's final test run.

Vietnamese repaired first in 7ee681e. Scanned all 202 changed UTF-8 text files against origin/main, regardless of extension. Remaining question-mark candidates are intentional regression fixtures and the allowlisted JavaScript ternary. The tracked-product-file guard covers website/, src/, server/src/ and mobile/lib/. Dynamic prices retain VI/EN switching and have a behavior test. Existing newline styles and UTF-8 without BOM verified for all modified existing files.

Verification: cargo test --locked with CARGO_TARGET_DIR=E:/Templates/quick-translate/src-tauri/target: 164 passed, 20 ignored; pnpm build passed; Node suites: 112 passed plus the subsequently added reader behavior test passed (113 total); flutter analyze: no issues; flutter test: 8 passed. bash server/test/run.sh: 11 admin tests plus local integration suite (ALL OK). All checks ran in foreground tool sessions.

Unverified: native iOS linking/simulator build, Android compilation and real share intents, macOS build/runtime, real GUI pause/capture/Back/copy interactions, network-dependent ignored Rust tests. One existing public helper became unused (translate_in_context); cargo reports a dead-code warning. No tag, release, deploy, remote Wrangler, or main merge. Pre-existing out-setup/ left untouched.

| # | Location and finding | Status | Commit / reason |
|---|---|---|---|
| 1 | mobile/ios/Flutter/Release.xcconfig:1 — P1: Release builds omit CocoaPods' generated linker and framework-search settings, which can prevent the native Flutter plugins from linking. Include `Pods-Runner.release.xcconfig` before `Generated.xcconfig`. | fixed | 33ee7e7 |
| 2 | website/assets/theme-i18n.js:336 — P2: This policy promises these IP, location, and browser records are deleted after 30 days, but `/ping` attempts cleanup only on a random 2% of new visitor inserts, with no scheduled visitor cleanup; low-traffic deployments can retain records longer. Add scheduled retention cleanup or disclose that deletion may be delayed. | fixed | c8dc7e5; Scheduled visitor deletion; tested with no incoming pings. |
| 3 | src-tauri/src/lib.rs:166 — P2: Pausing during an Alt+W region selection leaves the full-screen capture overlay active: `capture::start` does not set `LIVE` or `CHOOSING`, so `capture::stop` does nothing. Cancel the capture session here instead. | fixed | 8ec33bc |
| 4 | src-tauri/src/trigger.rs:133 — P2: This return suppresses the selection icon while paused, contrary to `lib.rs`'s pause contract. Keep the icon path available and gate only instant translation on `PAUSED`. | fixed | 8ec33bc |
| 5 | src-tauri/src/engine/rich.rs:573 — P2: The `?` skips the plain retry whenever the marked request errors, so marker overhead or a marker-specific rejection can fail or switch engines even when plain input would work. Retry with `run_plain` before propagating the error. | fixed | 83a74e4 / 265b21f |
| 6 | src-tauri/src/capture.rs:389 — P2: `stop` misses listener startup: `live_listen` clears `CHOOSING` before starting captions but sets `LIVE` only afterward, so a pause during startup is ignored. Track or cancel the in-flight startup and verify its session before enabling `LIVE`. | fixed | df84c3c |
| 7 | website/assets/pricing.js:25 — P2: Removing `data-i18n` opts the live price out of the site's language switch, so English users see Vietnamese after the API succeeds and cannot switch it back. Keep the price tied to the active locale and update it when the language changes. | fixed | 7ee681e / 6e54004 |
| 8 | website/assets/pricing.js:26 — P2: The live price templates contain literal `?` placeholders, so successful API responses display corrupted Vietnamese and currency symbols for both Pro and top-up prices. Replace them with the intended UTF-8 labels and `đ` currency symbol. | fixed | 7ee681e / 6e54004 |
| 9 | mobile/ios/Runner/Assets.xcassets/LaunchImage.imageset/Contents.json:5 — P2: These entries bind `LaunchImage` to 1×1 transparent PNGs, so the launch storyboard's centered image is invisible and iOS shows only a white screen. Replace the placeholder PNGs with the intended splash artwork. | fixed | 8efbbb7; Reused existing branded mobile artwork at 60/120/180 pixels; PNG dimensions checked and 3x artwork visually inspected. Native iOS launch not run. |
| 10 | mobile/test/store_policy_test.dart:27 — P2: This test never reaches `/v1/mobile/polish`: the language stays `en`, so polishing first calls `/v1/mobile/translate`, which the mock also answers with 402. Change the requested language on activation so the test exercises the actual polish quota response. | fixed | 4620dee |
| 11 | server/src/desktop-google.js:24 — P2: `google.rs` documents that keyless Google requests without a browser `User-Agent` are limited sooner, and its spare-endpoint request sends one. Add that header here; otherwise Worker translations can still hit the throttling this fallback is meant to avoid. | fixed | abc73d5 |
| 12 | server/README.md:92 — P2: These instructions do not initialize the beta's separate quota database, and its configured `desktop-google` provider does not need `GOOGLE_TRANSLATION_KEY`; without `mobile-beta.sql` on `MOBILE_DB`, translation fails on the quota-table queries. Document the migration for `swipelate-mobile-beta` and clarify that the key is only needed for Google Cloud Translation. | fixed | 28dcbaf |
| 13 | mobile/ios/TranslateAction/TranslateViewController.swift:56 — P2: Setting `accessibilityLabel` on `result` replaces the translated text that VoiceOver reads, so users hear only "Bản dịch". Use `accessibilityHint` for the description so the label still reads the translation. | fixed | 38fd111 |
| 14 | mobile/ios/Podfile:38 — P2: This excludes arm64 from every pod on the iOS simulator, preventing native simulator builds on Apple Silicon. Remove the arm64 exclusion unless a specific pod requires it; otherwise, limit it to that pod. | fixed | 395b11d |
| 15 | scripts/offline-models.test.mjs:4 — P2: This regression test is not run by CI, so future changes can reintroduce this bug without failing a PR check. Add it to the desktop test job or a test command that CI runs. | fixed | 0e0bc01 |
| 16 | src-tauri/src/text.rs:114 — P2: Removing index 0 shifts every remaining line, making `clean` quadratic for selections with many leading blank lines. Find the first nonblank line and slice once; large uncapped macOS selections can otherwise stall popup handling. | fixed | 4ad4f8a |
| 17 | package.json:8 — P2: The sanitizer test cannot run on the documented Node 20+ setup: Node 20 lacks `--experimental-strip-types`, and the added jsdom version requires Node 22.22.2 or newer. Keep the test stack compatible with Node 20 or raise the documented minimum runtime. | fixed | a104f42 |
| 18 | server/src/mobile.js:59 — P2: This table is never pruned, so it retains a row per network per day indefinitely; quota-refused requests also leave zero-character rows. Delete old usage rows (and empty buckets) during daily cleanup to prevent unbounded D1 growth. | fixed | ce2521b / 50a7b95; Daily deletion of old/empty quota buckets using MOBILE_DB when bound; beta scheduled handler and cron configured; separate-database regression passes. |
| 19 | website/stats.html:189 — P2: The plan-pricing section is mojibake: the heading, field labels, save button, and history summary all show `?` in place of diacritics. Replace these lines with the correct Vietnamese text (Giá gói Pro, Gói, Giá VND, Số tháng, Lý do, Lưu giá, Lịch sử giá và thiết bị). | fixed | 7ee681e |
| 20 | mobile/lib/writing.dart:249 — P2: The reply field stays editable while an alternative is pending, but this guard lets the response overwrite any edits made during that wait. Also require the current result to still match `previous` before applying the response. | fixed | 80896f4 |
| 21 | server/test/database.mjs:23 — P2: Concurrent `DB.batch` calls share this connection, so the second call throws at `BEGIN` while the first transaction is active. Serialize batch transactions with a queue or mutex so concurrent requests do not fail. | fixed | 31b1bce |
| 22 | src-tauri/src/popup.rs:292 — P2: This clears the original selection target for every lookup, including Back to the saved original result. After looking up a word and returning, the original result loses its Replace action; restore the saved target when restoring a trail entry. | fixed | 0124163 |
| 23 | website/assets/admin.js:255 — P2: This says no text is stored, but existing D1 rows still contain pre-0.1.43 content until the scheduled retention cleanup expires them. Qualify this as applying to new calls or remove the legacy content first. | fixed | 655c28e |
| 24 | src-tauri/src/lib.rs:167 — P2: An already queued selection can reopen the popup after pause. `trigger::on_selection_gesture` checks `PAUSED` before its 80 ms delay, then publishes without rechecking; this path leaves its gesture id valid. Invalidate pending gestures and recheck pause before publishing. | fixed | 8ec33bc |
| 25 | server/src/retention.js:8 — P2: This cap deletes at most 10,000 rows per daily run; above that expired-log volume, the backlog never shrinks and legacy content remains past `LOG_DAYS`. Make cleanup resumable across runs or ensure its daily capacity exceeds peak writes. | fixed | 2fa19bd / 5b48ede / 5802440; Replaced the 10000-row ceiling with one indexed expired-row DELETE; 10001-row regression passes. Copy updated to match. Production D1 execution limits were not load-tested. |
| 26 | mobile/lib/services.dart:113 — P2: With `MOBILE_API=off`, the Worker returns 404 and this guard skips `_offline`, so users with downloaded models cannot translate offline. Let this 404 try `_offline`; when models are absent, the existing catch still returns the specific service-disabled error. | fixed | 5637e38 |
| 27 | website/test/website.test.mjs:69 — P2: This regex can pass when the account-deletion item has no link because it scans into later contact links on the page. Match and assert within that `<li>` only. | fixed | bb9ae1f |
| 28 | src/sanitizeClipboardHtml.ts:20 — P2: `html` is not bounded before this full DOM parse, so a large clipboard payload can stall the preview; cap its size and fall back to the item's plain text. | fixed | ffdd202 |
| 29 | src/Popup.tsx:511 — P2: Image-copy failures are reported as card-save failures because this catch writes to `saveError`, which the shared renderer prefixes with “Could not save card.” Use a separate image-copy error state/message so the popup identifies the failed action. | fixed | ac4a1ec |
| 30 | mobile/lib/reader.dart:260 — P2: Failed images remain in the 18-item collection cap, so 18 such images can prevent later paragraphs from ever being collected for translation. Exclude failed image IDs from future collections or otherwise mark them handled until retry. | fixed | cb766b4 / eed04b2 |
| 31 | website/test/learn-sw.test.mjs:25 — P2: This check passes even when the fetch handler never calls `respondWith`, because `pending` still contains the fulfilled activation promise. Use a fresh per-asset response variable and assert it was assigned before awaiting it. | fixed | e2f4e43 |
| 32 | website/test/learn-sw.test.mjs:10 — P2: This loop passes when a page drops either shared asset reference because `matchAll` can yield zero matches. Assert that both `site.css` and `theme-i18n.js` are present on each page before checking their versions. | fixed | b4deb79 |
| 33 | src-tauri/src/trigger.rs:133 — P2: A gesture can pass this check, then the pause hotkey can fire during `SETTLE`; with `instant_translate` enabled, the spawned task still translates after pause. Recheck `PAUSED` after the sleep before automatic translation. | fixed | 8ec33bc |
| 34 | src-tauri/src/engine/offline.rs:280 — P2: CRLF input becomes mixed line endings: `restore` drops `\r` from translated lines, but the blank-line branch preserves it. Strip the terminal `\r` from each segment before restoration so the output consistently uses LF. | fixed | 855c400 |
| 35 | mobile/android/app/src/main/kotlin/com/swipelate/swipelate_mobile/MainActivity.kt:65 — P2: An image share is delivered asynchronously, but a later text share reaches Flutter immediately; the older image can therefore arrive last and replace the newer share. Preserve intent order or discard image work when a newer intent supersedes it. | fixed | 76d3efc |
| 36 | website/assets/pro-admin.js:87 — P2: The new Pro admin renders several Vietnamese labels as literal `?`, including the sign-out confirmation and plan/audit headings. Restore the intended UTF-8 text so administrators can understand these actions and tables. | fixed | 7ee681e |
| 37 | server/src/account.js:85 — P2: A failed `sendMail` permanently consumes this daily slot; after enough provider errors, new-account OTP requests are rejected for the rest of the UTC day even though no emails were sent. Release the reservation when delivery fails. | fixed | 06622ec; Failed mail refunds the reservation against its original UTC day; mocked provider failure regression passes. |
| 38 | docs/PRO-ADMIN.md:120 — P2: `?` leaves both allowed ranges ambiguous, and the sign-out action is mojibake; restore the ranges and the UTF-8 label `Đăng xuất mọi thiết bị`. | fixed | 7ee681e |
| 39 | scripts/account.test.mjs:5 — P2: These Account regressions are never exercised by CI. Add this file to the CI test command so failures catch future regressions. | fixed | 0e0bc01 |
| 40 | src-tauri/src/lib.rs:182 — P2: The quit hotkey no longer quits. It now calls `toggle_pause`, and the old `app.exit(0)` path is removed. If pause is the intended behavior, the quit hotkey needs its own setting or an explicit migration note. Otherwise restore the quit handler. | fixed | 07c8a8c |
| 41 | website/test/website.test.mjs:52 — P2: These checks only reject outdated phrases; deleting the polish-retention and `/ping` retention disclosures entirely still passes. Assert that the updated retention claims appear in the relevant copy. | fixed | 8d59fe9; Positive assertions cover scoped polish/IP retention claims and matching HTML disclosure items. |
| 42 | src/sanitizeClipboardHtml.ts:4 — P2: Class-based clipboard formatting disappears because this drops `<style>` and the rebuilt elements omit `class`; preserve safe resolved styles before discarding source rules. | fixed | b69d710; Inlines allowlisted values from up to 200 simple class/compound-class rules; tests cover specificity, important, inline overrides and unsafe URLs. Complex selectors, at-rules and external CSS remain intentionally unsupported. |
| 43 | mobile/assets/story/index.html:15 — P2: This Japanese paragraph inherits `lang="en"`, so screen readers may pronounce it with an English voice. Mark the paragraph `lang="ja"`. | fixed | bf592be |
| 44 | scripts/speaker-languages.test.mts:5 — P2: CI never runs this regression test: the desktop job only builds, and the scripts test command targets `ci-paths.test.mjs`; `test:sanitizer` excludes this file. Add it to a test script and run that script in CI. | fixed | 0e0bc01 |
| 45 | scripts/clipboard-preview.test.mjs:20 — P2: These regression tests are not run by the repository’s test script or CI, so they cannot catch a future preview regression. Add this file to a test command that CI runs. | fixed | 0e0bc01 |
| 46 | src/OfflineModels.tsx:52 — P2: A retained failure is reapplied on every later progress update, so starting or completing another model's download restores a cleared, stale error banner. Surface the error from the current failure event or clear stale per-model errors before deriving the banner. | fixed | 0eb25a3 |
| 47 | scripts/i18n.test.mts:5 — P2: This test is not run by CI, so future dictionary parity regressions can pass the build unnoticed. Add it to a package test script and invoke that script in the workflow. | fixed | 0e0bc01 |
| 48 | mobile/assets/reader.js:82 — P2: `reset()` removes the markers but leaves this generated wrapper, so images stay in a forced block layout after OCR reset (including when the new OCR result has no regions). Track and unwrap generated `.sl-image` containers during reset. | fixed | ece13a9 / eed04b2 |
| 49 | mobile/ios/TranslateAction/TranslateViewController.swift:236 — P2: The OCR callback overwrites `editor.text` even if the user has started entering a correction while recognition runs. Apply OCR only while the editor is still untouched, or disable editing until recognition finishes. | fixed | 0cbad56 |
| 50 | website/stats.html:163 — P2: `admin.js` now writes accounts to `#accounts-table`, but this page still requests `admin.js?v=0.1.42`; cached browsers can run the old loader, which targets `#users-table`. Bump the query versions for both modified scripts, `stats.js` and `admin.js`. | fixed | 7ee681e |
| 51 | scripts/settings-sync.test.mts:3 — P2: This regression test is not run by any npm script or CI job. Add a `test:settings-sync` script to `package.json` (mirroring `test:sanitizer`) and call it from the CI workflow, or the audit-fix coverage can silently regress. | fixed | 0e0bc01 |
| 52 | src/settingsSync.ts:13 — P2: This drops `settings-changed` refreshes while a write is pending, so a concurrent tray toggle can be overwritten by the queued whole-settings snapshot. Rebase pending patches against current settings or serialize tray mutations through the same write path. | fixed | 33989df / a6e7a68; Frontend sends edited fields; backend merges under the settings write lock, and tray persistence uses that lock too. Queued-write/tray regression and backend validation test pass. |
| 53 | mobile/lib/services.dart:82 — P2: `translate` discards the offline failure: `on Exception` also matches `ApiError`, so `throw error` always rethrows the server error. The offline message "Cần tải gói Anh ↔ Việt." never reaches the user, who sees only the server error with no hint to download the offline pack. Rethrow `ApiError`s from `_offline` and fall back to the server error only for other exceptions. | fixed | 5637e38 |
| 54 | src-tauri/src/platform/macos/live_audio.rs:274 — P2: This user-facing fallback message is hard-coded English, while the rest of this PR localizes these strings. Wrap it in `crate::i18n::text` so Vietnamese users see a Vietnamese message. | fixed | 22dc7a5 |
| 55 | src-tauri/src/engine/context.rs:114 — P2: This accepts a match ending before a Unicode combining mark, so decomposed accented text can receive a partial-grapheme highlight. Treat Unicode marks as word characters in the boundary check. | fixed | 4fa7728 |
| 56 | server/src/contact.js:35 — P2: Add the contact messages to the `MESSAGES` catalog in `server/src/messages.js` and read them with `text(ui, key)`, instead of adding a `localized(ui, vi, en)` helper here. Reuse `too_fast`, `bad_request`, and `email_invalid` where the meaning matches. Otherwise the same error text gets maintained in two places and the English wording drifts. | fixed | f8bfe4f / 4eb6af7 / 48fdfdd; Contact errors use the shared catalog, including too_fast, bad_request and email_invalid; bilingual validation and limiter tests pass. |
| 57 | server/test/pro-admin.test.mjs:134 — P2: This assertion can't tell whether a network failure was recorded: the previous test already left `ai_health` at `'other'`, so it passes even if nothing is written. Reset the row (e.g. `UPDATE ai_health SET category='ok', at=0`) before the network failure, and also assert that `at` advanced. | fixed | 683a200 |
| 58 | server/src/mail.js:55 — P2: HTML-escape `email` before inserting it here; the account validator accepts quoted local-parts containing tags, which this template emits as markup. | fixed | a62e3de |
| 59 | mobile/assets/reader.js:32 — P2: For a `<p>` that contains an image, the marker buttons and the answer text are part of `innerText`. The next `collect` sees a changed value and re-translates the paragraph, including the marker digits and OCR text. Read the text from the paragraph's own text nodes, or exclude `[data-swipelate]` descendants before reading it. | fixed | 5f08d2d / eed04b2 |
| 60 | docs/plan-popup-ux.md:12 — P3: `ContextMeaning` is not the payload type: Rust serializes `engine::context::Context`, while the frontend declares `TranslationContext`. Name the actual `Translation.context` shape here so this contract does not direct future changes to a nonexistent type. | fixed | 602b632 |

Commit history for this task:

```text
eed04b2 test(reader): cover failed image cap and reset cleanup
07c8a8c docs: explain migration from quit shortcut to pause
bb9ae1f test: constrain account deletion link check to its list item
b4deb79 test: require shared assets on every site page except verification
28dcbaf docs: document separate mobile beta quota migration
76d3efc fix(android): discard image shares superseded by newer intents
4fa7728 fix: keep combining marks inside highlighted words
655c28e docs: qualify metadata-only logs for legacy records
df84c3c fix: serialize caption startup with capture cancellation
e2f4e43 test: require service worker to respond to every cached asset
0eb25a3 fix: avoid resurfacing stale model download errors
31b1bce test(server): serialize concurrent mock D1 transactions
a62e3de fix(server): escape email in expiry reminder HTML
683a200 test(server): prove network failures update AI health
abc73d5 fix(server): send browser user agent to Google fallback
6e54004 test: verify live prices survive bilingual switches
855c400 fix: normalize CRLF in offline line restoration
22dc7a5 fix(macos): localize system audio stopped message
602b632 docs: correct popup context payload type
bf592be fix: label Japanese story text for screen readers
395b11d fix(ios): allow arm64 simulator pod builds
0cbad56 fix(ios): preserve user text while OCR completes
38fd111 fix(ios): let VoiceOver read the translated result
a104f42 docs: require Node 24 for the current test toolchain
5f08d2d fix(reader): exclude OCR controls from paragraph input
ece13a9 fix(reader): unwrap generated image containers on reset
cb766b4 fix(reader): mark failed images handled until explicit retry
0124163 fix(popup): restore selection target when navigating back
265b21f test: make plain retry regression fixture self contained
0e0bc01 ci: run all desktop script regression tests
ffdd202 fix: bound clipboard HTML before parsing and fall back to plain text
4ad4f8a fix: trim leading blank lines in linear time
5637e38 fix(mobile): try offline when service is disabled and preserve offline errors
4620dee test(mobile): exercise polish quota endpoint explicitly
80896f4 fix(mobile): preserve edits made while an alternative is pending
83a74e4 fix: retry plain translation after marked request errors
ac4a1ec fix(popup): report image copy errors separately
8ec33bc fix: cancel capture and queued selections when paused
33ee7e7 fix(ios): include CocoaPods release configuration
7ee681e fix: restore Vietnamese copy and bilingual live prices
```
