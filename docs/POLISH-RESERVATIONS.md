# Polish quota reservation migration

Before deploying the #152 Worker change, the owner must apply
`server/polish-reservations.sql` once to the primary account database. It adds
`usage.reserved_cost` with a zero default and preserves existing usage. Fresh
databases already include the column in `server/schema.sql`. Do not run the
ALTER again if `PRAGMA table_info(usage)` already lists the column. No remote
migration or deployment was performed as part of this fix.

Pro, Grace and Open calls reserve their weighted daily/monthly calls and an
in-flight cost allowance atomically before contacting Claude. The allowance
uses the serialized request's UTF-8 byte count plus 1,024 input tokens of
protocol overhead and the request's maximum output tokens. This conservative
estimate can reject a request close to the cost cap even when its eventual
answer would have cost less. Actual token counters change only on success.
Upstream failures, invalid answers and the 60-second request timeout return
the held calls and cost allowance. Completion uses the original UTC day/month,
including requests that finish after midnight.

As with the existing trial reservation, abrupt isolate termination between
reservation and settlement can leave credits held. This change does not add a
background reconciliation job; the monthly cost hold expires with the month.
