# Flashcard Data Model, SM-2, and Sync Merge Specification

Canonical shared specification across Desktop (Rust + TypeScript), Worker/D1 (JavaScript), Web PWA (`learn.js`), and Mobile (Dart).

## 1. Card Identifier (`key`)

```
key = `${to.trim().toLowerCase()}|${front.trim().toLowerCase()}`
```

Matches legacy `src-tauri/src/vocab.rs` (`same()`) and `website/assets/learn.js` (`keyOf()`).

## 2. Card Schema (Unix milliseconds)

```json
{
  "key": "vi|serendipity",
  "front": "serendipity",
  "back": "tình cờ may mắn",
  "detail": "noun: fortunate accident",
  "from": "en",
  "to": "vi",
  "created_at": 1700000000000,
  "updated_at": 1700000000000,
  "deleted_at": null,
  "srs": null
}
```

### Backward Compatibility (`vocab.json` v0.1.44)
- Legacy entries `{ at, front, back, detail, from, to }` default to:
  - `created_at = at * 1000`
  - `updated_at = at * 1000`
  - `deleted_at = null`
  - `srs = null`
  - `dirty = false` (local-only flag on clients, never sent to server)

## 3. SM-2 Spaced Repetition (`srs`)

`srs` is `null` for an unstudied card, or:

```json
{
  "algo": "sm2",
  "reps": 2,
  "ivl": 3.0,
  "ease": 2.5,
  "due": 1700259200000,
  "lapses": 0,
  "last_reviewed_at": 1700000000000
}
```

Constants:
- `DAY_MS = 86_400_000`
- `MIN_EASE = 1.3`
- `MAX_EASE = 5.0`
- `DEFAULT_EASE = 2.5`
- `NEW_PER_DAY = 20` (default user preference)
- `MASTERED_IVL_DAYS = 21` (interval >= 21 days counts as mastered)

Given current `srs` (defaulting to `{ reps: 0, ivl: 0, ease: 2.5, lapses: 0 }`), `grade ∈ {0, 1, 2, 3}`, and timestamp `now` (Unix ms):

| Grade | Label (VI / EN) | `reps` | `ivl` (days, rounded to 0.1) | `ease` (rounded to 0.01) | `due` | `lapses` |
|---|---|---|---|---|---|---|
| `0` | Quên / Again | `0` | `0` | `max(1.3, ease - 0.2)` | `now + 60_000` | `lapses + 1` |
| `1` | Khó / Hard | `reps + 1` | `round1(max(1, ivl * 1.2))` | `max(1.3, ease - 0.15)` | `now + round(ivl * DAY_MS)` | `lapses` |
| `2` | Nhớ / Good | `reps + 1` | `reps === 0 ? 1 : reps === 1 ? 3 : round1(ivl * ease)` | `ease` | `now + round(ivl * DAY_MS)` | `lapses` |
| `3` | Dễ / Easy | `reps + 1` | `reps === 0 ? 4 : round1(max(ivl * ease * 1.3, 4))` | `min(5.0, ease + 0.15)` | `now + round(ivl * DAY_MS)` | `lapses` |

Always set `algo = "sm2"` and `last_reviewed_at = now`.

## 4. Conflict Resolution (Two-Way Merge)

Merging card `local` and card `remote` with the same `key`:
1. **Text & tombstone (`front`, `back`, `detail`, `from`, `to`, `deleted_at`)**:
   - Last-Write-Wins by `updated_at`: whichever side has strictly higher `updated_at` wins.
   - Tie-breaker when `remote.updated_at === local.updated_at`: if one has `deleted_at != null` and the other does not, the deletion wins; if both deleted, larger `deleted_at` wins; otherwise keep `local`.
2. **`created_at`**: smallest non-zero `created_at` of the two.
3. **`updated_at`**: `max(local.updated_at, remote.updated_at)`.
4. **SM-2 progress (`srs`)**: merged independently of text edits:
   - If only one side is non-null, keep it.
   - If both non-null, pick the one with larger `last_reviewed_at`.
   - If `last_reviewed_at` is equal, pick higher `reps`; if still equal, pick higher `lapses`.

## 5. Daily Statistics Merge (`vocab_stats`)

Each day (`YYYY-MM-DD`, local or UTC string sent by client) stores `{ day, reviewed, correct, new_learned, updated_at }`.
When merging stats from multiple devices for the same day:
- Use `max(existing.reviewed, incoming.reviewed)`, `max(existing.correct, incoming.correct)`, `max(existing.new_learned, incoming.new_learned)` (monotonic per-day counters so sync retries are idempotent and never double-count), clamping `correct <= reviewed`.

## 6. Test Vectors

Shared golden vectors live in `shared/flashcard-vectors.json` and are verified automatically in JS/TS (`scripts/flashcard-vectors.test.mjs`, `server/test/vocab.test.mjs`) and Rust (`src-tauri/src/vocab.rs`).
