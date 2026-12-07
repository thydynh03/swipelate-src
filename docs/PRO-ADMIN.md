# Owner guide: Pro administration

Fresh databases use `server/schema.sql`; existing databases use `server/pro-admin.sql` followed by `server/pro-audit-privacy.sql`.

## One-time setup (owner runs manually)

Apply the additive migration before deploying the new Worker. From the repository's
`server` directory, using the owner's authenticated Wrangler account:

```sh
npx wrangler d1 execute quick-translate-stats --remote --config wrangler.toml --file pro-admin.sql
npx wrangler d1 execute quick-translate-stats --remote --config wrangler.toml --file pro-audit-privacy.sql
```

It creates only `admin_audit`, its triggers, and `ai_health`. Existing `users`,
`payments`, `promo_codes` and `features` are reused. Re-running is safe. The audit
table rejects updates/deletes; its insert trigger changes the user's Pro expiry
inside the same SQLite statement. Back up the database before any manual migration.

No migration, deployment, production request, or real secret entry was performed
as part of this implementation.

## Using stats.html

Sign in through the existing PIN gate. In **Quản lý Pro**, search an email and
filter by status, then choose a user. Select a required reason code, action, and days.
Grant and extend both add days from the later of now or the current expiry;
neither shortens an existing subscription. Revoke asks for confirmation, resets
expiry to zero, and removes paid access and the three-day grace period. Existing
trial credits remain, and free feature switches still apply.

Statuses: **pro** has an expiry in the future; **expired** has a nonzero past
expiry; otherwise **trial** has trial credits and **free** has none. All status
filters include the actual expiry. Pagination defaults to 25, maximum 100.

The mutation request includes a client `request_id`. Retry the same request ID
with exactly the same input after a network error; the original result is returned
without applying days twice. Reusing an ID with different input returns 409.
The page retains the ID for a failed submission while that page remains open.
After reloading during an uncertain result, inspect audit history before repeating.
Audit records contain session-hash actor, timestamp, reason code, action and old/new
expiry; all actions, including refund notes, are appended.

**Thanh toán** lists payments by status, user refund requests (`refund_requests`, additive migration `server/refund-requests.sql`) with uploaded bank QR preview and status updates (`pending` / `approved` / `completed` / `rejected`), and summarizes paid VND revenue by the
UTC month of `paid_at`. Pending/non-VND payments are excluded from revenue.
**Ghi chú hoàn tiền** records a note against the payment and user only. It does
not change payment status, subtract revenue, revoke Pro or call a PayOS refund.
Handle actual money movement separately through the owner's established process.

**Trạng thái AI** reports whether the secret exists and the most recent provider
result: `ok`, `auth_failed` (401/403), `rate_limited` (429), or `other`, with a
completion timestamp. It makes no diagnostic AI request. A set secret does not
prove validity; the last result can be stale. Provider/network failures return a clear temporary
unavailability message, restoring any trial credits reserved for that call.
Only category and timestamp are stored by this health feature, never user text,
provider response bodies or a key. There is no key read/write endpoint.

All `/admin/pro/*` routes require the existing `isAdmin` session check:
`GET users`, `GET payments`, `GET audit`, `GET ai-health`, and `POST change`.
The POST body is `{user_id, action, days, reason, request_id}`; `refund_note`
also requires `payment_id`. Query parameters: `page`, `limit`, and `email` /
`status` on users or `status` on payments. All dates are Unix milliseconds.

## Audit privacy migration and erasure

Before deploying this API/UI, pause Pro admin writes, back up D1, run the two
migrations above in order, and verify completion before resuming writes. Do not
roll back to an older API that writes free-text reasons. The privacy migration
is rerunnable and temporarily replaces the audit UPDATE guard solely to redact
legacy reasons; it does not replay payment or entitlement actions. Fresh schema
already includes it. This migration has only been tested locally, not applied remotely.

The API accepts `support_request`, `billing_correction`, `refund_requested`,
`refund_completed` or `other` as `reason`. It rejects free text and `support_note`;
never paste recipient names, banks or account numbers into immutable logs. Handle
recipient details through the bank/payment provider. No new support text is collected
by the Pro-change form. A refund reason code remains bookkeeping, not a money transfer.

Recent legacy reasons move to `admin_support_notes`, restricted to authenticated
admins. They expire 30 days after their original timestamp. Older reasons are
erased during migration. Every legacy audit reason becomes `legacy_redacted`,
preserving IDs, actor, action, payment reference, timestamps and before/after expiry.
The daily retention task erases expired support text; expired text is excluded
from the read API even before that task runs.

For an authenticated erasure request received through `website/contact.html`, an
owner uses `GET /admin/pro/support-notes?page=1&limit=100` (paginate as needed) to
identify matching account/payment records, then `POST /admin/pro/redact-note`
with `{ "audit_id": 123 }` for each note. Both routes require the existing admin
Bearer session. Deletion and a content-free `admin_note_redactions` record are
atomic; retries are safe and migration reruns cannot restore deleted text. The
record retains audit ID, hashed admin session (or retention/migration actor),
reason code and time. Financial audit and erasure metadata have no scheduled
expiry. Owner-held backups may still contain old text and must be managed
separately; this operation only removes it from the active database.

## Replace the expired AI key: exact place and command

The secret name is **ANTHROPIC_KEY**, read by `server/src/polish.js` and sent in
Anthropic's `x-api-key` header. `server/wrangler.toml` sets the Worker name to
**quick-translate-stats** and lists that secret in its secret-setup comment.
This is the backend Worker, not the website Worker.

Owner: open a terminal in `E:\Templates\quick-translate\server` and run:

```sh
npx wrangler secret put ANTHROPIC_KEY --name quick-translate-stats --config wrangler.toml
```

Paste the replacement only at Wrangler's hidden prompt. Never put it in command
arguments, the app, Git, a dashboard field, a test fixture or a support message.
This command changes the live Worker secret; only the owner should run it.
Then perform an authorized owner test and inspect the health timestamp/category.

## Before charging customers

- Confirm `SEPAY_BANK`, `SEPAY_ACCOUNT`, `SEPAY_HOLDER` in `server/wrangler.toml`
  and `SEPAY_WEBHOOK_SECRET` as a Worker secret (`npx wrangler secret put SEPAY_WEBHOOK_SECRET`),
  then register `https://quick-translate-stats.request-desk.workers.dev/billing/sepay-webhook`
  in SePay (`my.sepay.vn/webhooks`) with API Key auth matching `SEPAY_WEBHOOK_SECRET`.
  (Legacy PayOS keys `PAYOS_*` remain supported if `SEPAY_WEBHOOK_SECRET` is not set or `PAYMENT_PROVIDER="payos"`.)
- Confirm prices in `server/src/billing.js` (`PLANS`): month 39,000 VND,
  year 390,000 VND, top-up 15,000 VND for 1,000 calls; ensure checkout and public
  pricing agree. Administrative grants do not create revenue or paid orders.
- Publish/review terms, subscription duration, limits, cancellation conditions,
  support contact and refund policy; explain how customers request refunds and
  who approves/processes the actual transfer.
- Review existing `features` switches `polish` and `live` in stats. Off means
  free to everyone eligible; on means Pro access rules apply. Confirm intended
  trial behavior and test both states before charging.
- Check `POLISH_PAUSED`, `COST_CAP_USD`, current provider/model availability and
  a fresh successful AI health result. A configured secret alone is insufficient.
- Confirm `MOBILE_API` and `MOBILE_POLISH` in `server/wrangler.toml` remain `"off"`
  unless intentionally enabling mobile endpoints (both default off in router and
  `wrangler.toml`; `MOBILE_POLISH = "on"` also requires `MOBILE_API = "on"`). When
  off, `/v1/mobile/*` returns 404 across all methods (including `OPTIONS`/`HEAD`)
  and path variants before any auth, D1 access, or AI call. Desktop/web/admin
  and shared `/auth/*` or `/me` routes are unaffected. `server/wrangler.mobile-beta.toml`
  sets `MOBILE_API = "on"` and `MOBILE_POLISH = "off"`.
- Apply migration, test admin authentication, grant/extend/revoke and payment
  reconciliation, then approve deployment separately. Verify the companion
  server-audit branch's removal of existing polish content logging before release.

## Local verification

```sh
bash server/test/run.sh
```

Run from repository root. New tests use real in-memory SQLite, dummy sessions
and mocked provider responses; the existing integration suite uses throwaway
local D1, local Anthropic/PayOS mocks and dummy keys. Requires Node 22.13+ for
`node:sqlite`, bash, and Wrangler. No tests require real secrets.

## Pro extras
Apply `server/pro-extras.sql` (additive, rerunnable) before enabling extras. Fresh databases include it in schema.sql. Admin prices use `/admin/pro/plans`, public prices `/billing/plans`; amounts are VND integers 1,000–100,000,000, durations 1–36 months (top-up 0). Orders capture amount and months atomically; legacy orders retain original durations. Missing migration keeps static checkout prices and disables admin edits (503). Price audit is separate and append-only.

Select a user and “Đăng xuất mọi thiết bị”, enter a reason and confirm. `POST /admin/pro/sign-out-devices` requires `{user_id, reason, confirm:true, request_id}`. An append-only extras audit trigger deletes sessions atomically. Retrying the same request never signs out newly created sessions. Pro, credits, login addresses and other users remain unchanged.

### Expiry reminders

Daily cron (`scheduled` in `server/src/index.js`) runs `sendExpiryReminders` in an isolated `try/catch` separate from `cleanupPolishLogs`. It is **OFF by default** (`EXPIRY_REMINDER = "0"` in `server/wrangler.toml`); set `EXPIRY_REMINDER = "1"` to enable. When enabled, it sends at most one Vietnamese email via `mail.js` per `(user_id, pro_until)` when `pro_until` is within 3 days (`now < pro_until <= now + 3 days`), bounded per run (`EXPIRY_REMINDER_LIMIT`, default 50, max 200). Renewing `pro_until` allows one reminder for the new expiry. Missing `expiry_reminders` table is tolerated cleanly without sending un-deduped emails.

### Trial abuse and OTP limits

- **Canonical Gmail identity**: `canonicalGmail` strips dots and `+alias` in the local part and maps `googlemail.com` to `gmail.com` solely to check trial eligibility (`trial_claims`) for **new** accounts. Login addresses are never merged or rewritten, and existing users' trials/plans are untouched. `server/pro-extras.sql` safely backfills `trial_claims` from existing Gmail users on migration.
- **Per-network daily trial cap**: `TRIAL_DAILY_NETWORK_CAP` (safe default `3`, stored in `trial_networks` keyed by UTC day and daily salted truncated SHA-256 of `/64`-truncated IPv6 or IPv4; rows older than 2 days are pruned). Accounts created beyond the cap still sign in normally with `trial_left = 0`.
- **Global OTP cap**: `OTP_DAILY_CAP` (safe default `200`, stored in `otp_daily` with 2-day retention) caps total daily OTP emails across all IPs and addresses (`429`).
- Missing `trial_claims`, `trial_networks`, or `otp_daily` tables are tolerated cleanly so un-migrated deployments continue functioning.
