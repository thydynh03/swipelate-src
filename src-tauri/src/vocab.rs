//! Saved words and sentences for flashcards, newest first, kept in `vocab.json`,
//! with SM-2 spaced repetition, soft-delete tombstones, 30-day statistics, and
//! two-way sync via `POST /v1/vocab/sync`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::engine::pro;
use crate::settings::data_dir;
use crate::AppState;

const MAX_CARDS: usize = 5000;
const SYNC_BATCH_SIZE: usize = 200;
const DAY_MS: u64 = 86_400_000;
const TOMBSTONE_TTL_MS: u64 = 90 * DAY_MS;
const MASTERED_IVL_DAYS: f64 = 21.0;

pub(crate) static LOCK: Mutex<()> = Mutex::new(());
type VocabCache = parking_lot::Mutex<Option<HashSet<(String, String)>>>;
static CACHE: OnceLock<VocabCache> = OnceLock::new();

fn cache() -> &'static VocabCache {
    CACHE.get_or_init(|| parking_lot::Mutex::new(None))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn warm_cache(cards: &[Card]) {
    let mut set = HashSet::with_capacity(cards.len());
    for c in cards {
        if c.deleted_at.is_none() {
            set.insert((c.front.trim().to_lowercase(), c.to.trim().to_lowercase()));
        }
    }
    *cache().lock() = Some(set);
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SrsState {
    pub algo: String,
    pub reps: u32,
    pub ivl: f64,
    pub ease: f64,
    pub due: u64,
    pub lapses: u32,
    pub last_reviewed_at: u64,
}

impl Default for SrsState {
    fn default() -> Self {
        Self {
            algo: "sm2".into(),
            reps: 0,
            ivl: 0.0,
            ease: 2.5,
            due: 0,
            lapses: 0,
            last_reviewed_at: 0,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Card {
    /// Legacy Unix timestamp in seconds (kept for backward compatibility).
    pub at: u64,
    /// The text the user selected.
    pub front: String,
    /// Its translation.
    pub back: String,
    /// Phonetic and dictionary senses, one line each; empty for sentences.
    pub detail: String,
    pub from: String,
    pub to: String,
    /// Unix timestamp in milliseconds when first saved.
    pub created_at: u64,
    /// Unix timestamp in milliseconds of the last text/tombstone/SRS mutation.
    pub updated_at: u64,
    /// Soft-delete tombstone timestamp in milliseconds (`None` = active card).
    pub deleted_at: Option<u64>,
    /// SM-2 review progress (`None` = unstudied new card).
    pub srs: Option<SrsState>,
    /// Local-only dirty flag: true when unpushed changes wait for `/v1/vocab/sync`.
    pub dirty: bool,
}

impl Card {
    pub fn key(&self) -> String {
        card_key(&self.front, &self.to)
    }

    fn normalize_loaded(&mut self) {
        if self.created_at == 0 && self.at > 0 {
            self.created_at = self.at.saturating_mul(1000);
        }
        if self.updated_at == 0 {
            self.updated_at = self.created_at;
        }
        if self.at == 0 && self.created_at > 0 {
            self.at = self.created_at / 1000;
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DailyStat {
    pub day: String,
    pub reviewed: u32,
    pub correct: u32,
    pub new_learned: u32,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct VocabMeta {
    last_sync_at: u64,
    stats: Vec<DailyStat>,
    new_per_day: u32,
    reverse: bool,
    prefs_updated_at: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct VocabStatsSummary {
    pub total: usize,
    pub new_count: usize,
    pub due_count: usize,
    pub learning_count: usize,
    pub mastered_count: usize,
    pub streak_current: u32,
    pub streak_longest: u32,
    pub retention_7d: Option<u32>,
    pub retention_30d: Option<u32>,
    pub today: DailyStat,
    pub history: Vec<DailyStat>,
    pub last_sync_at: u64,
    pub pending_dirty: usize,
    pub signed_in: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VocabSyncResult {
    pub synced_at: u64,
    pub pushed: usize,
    pub pulled: usize,
}

pub fn card_key(front: &str, to: &str) -> String {
    format!("{}|{}", to.trim().to_lowercase(), front.trim().to_lowercase())
}

fn round1(n: f64) -> f64 {
    (n * 10.0).round() / 10.0
}

fn round2(n: f64) -> f64 {
    (n * 100.0).round() / 100.0
}

/// Canonical SM-2 step matching `docs/flashcard-spec.md` and `shared/flashcard-vectors.json`.
pub fn sm2_next(srs: Option<&SrsState>, grade: u8, now: u64) -> SrsState {
    let reps = srs.map_or(0, |s| s.reps);
    let mut ivl = srs.map_or(0.0, |s| s.ivl);
    let mut ease = srs.map_or(2.5, |s| s.ease);
    let lapses = srs.map_or(0, |s| s.lapses);

    if grade == 0 {
        return SrsState {
            algo: "sm2".into(),
            reps: 0,
            ivl: 0.0,
            ease: round2((ease - 0.2).max(1.3)),
            due: now.saturating_add(60_000),
            lapses: lapses.saturating_add(1),
            last_reviewed_at: now,
        };
    }

    match grade {
        1 => {
            ivl = round1((ivl * 1.2).max(1.0));
            ease = round2((ease - 0.15).max(1.3));
        }
        2 => {
            ivl = if reps == 0 {
                1.0
            } else if reps == 1 {
                3.0
            } else {
                round1(ivl * ease)
            };
            ease = round2(ease);
        }
        _ => {
            ivl = if reps == 0 { 4.0 } else { round1((ivl * ease * 1.3).max(4.0)) };
            ease = round2((ease + 0.15).min(5.0));
        }
    }

    SrsState {
        algo: "sm2".into(),
        reps: reps.saturating_add(1),
        ivl,
        ease,
        due: now.saturating_add((ivl * DAY_MS as f64).round() as u64),
        lapses,
        last_reviewed_at: now,
    }
}

pub fn merge_srs(a: Option<&SrsState>, b: Option<&SrsState>) -> Option<SrsState> {
    match (a, b) {
        (None, None) => None,
        (Some(x), None) => Some(x.clone()),
        (None, Some(y)) => Some(y.clone()),
        (Some(x), Some(y)) => {
            if y.last_reviewed_at != x.last_reviewed_at {
                Some(if y.last_reviewed_at > x.last_reviewed_at { y.clone() } else { x.clone() })
            } else if y.reps != x.reps {
                Some(if y.reps > x.reps { y.clone() } else { x.clone() })
            } else if y.lapses > x.lapses {
                Some(y.clone())
            } else {
                Some(x.clone())
            }
        }
    }
}

pub fn merge_card(local: &Card, remote: &Card) -> Card {
    let remote_wins_text = remote.updated_at > local.updated_at
        || (remote.updated_at == local.updated_at
            && remote.deleted_at.is_some()
            && local.deleted_at.map_or(true, |ld| remote.deleted_at.unwrap_or(0) > ld));

    let winner = if remote_wins_text { remote } else { local };
    let created_at = match (local.created_at, remote.created_at) {
        (0, r) => r,
        (l, 0) => l,
        (l, r) => l.min(r),
    };
    let updated_at = local.updated_at.max(remote.updated_at);
    let at = if winner.at > 0 { winner.at } else { created_at / 1000 };

    Card {
        at,
        front: winner.front.clone(),
        back: winner.back.clone(),
        detail: winner.detail.clone(),
        from: winner.from.clone(),
        to: winner.to.clone(),
        created_at,
        updated_at,
        deleted_at: winner.deleted_at,
        srs: merge_srs(local.srs.as_ref(), remote.srs.as_ref()),
        dirty: false,
    }
}

// Legacy files remain the signed-out library; never implicitly upload them.
fn scoped_path(root: PathBuf, email: &str, token: &str, meta: bool) -> PathBuf {
    use sha2::{Digest, Sha256};
    let suffix = if meta { "-meta" } else { "" };
    if token.trim().is_empty() || email.trim().is_empty() {
        return root.join(format!("vocab{suffix}.json"));
    }
    let owner = format!("{:x}", Sha256::digest(email.trim().to_lowercase().as_bytes()));
    root.join(format!("vocab-{owner}{suffix}.json"))
}

fn storage_path(app: &AppHandle, meta: bool) -> PathBuf {
    let state = app.state::<AppState>();
    let settings = state.settings.read();
    scoped_path(data_dir(app), &settings.account_email, &settings.account_token, meta)
}

pub(crate) fn account_changed() {
    *cache().lock() = None;
    SESSION.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}

static SESSION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn check_session(expected: u64) -> Result<(), String> {
    if SESSION.load(std::sync::atomic::Ordering::SeqCst) != expected {
        return Err("Account changed during vocabulary sync; retry".into());
    }
    Ok(())
}

/// A missing file is an empty list; a damaged one is an error, so it is never overwritten.
fn read(app: &AppHandle) -> Result<Vec<Card>, String> {
    read_file(storage_path(app, false))
}

fn read_file(path: PathBuf) -> Result<Vec<Card>, String> {
    match fs::read_to_string(path) {
        Ok(raw) => {
            let mut cards: Vec<Card> = serde_json::from_str(&raw)
                .map_err(|e| crate::ui_format!("vocab.json bị hỏng: {e}", "vocab.json is damaged: {e}"))?;
            for c in &mut cards {
                c.normalize_loaded();
            }
            Ok(cards)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.to_string()),
    }
}

fn write(app: &AppHandle, cards: &[Card]) -> Result<(), String> {
    let raw = serde_json::to_string(cards).map_err(|e| e.to_string())?;
    fs::write(storage_path(app, false), raw).map_err(|e| e.to_string())
}

fn read_meta(app: &AppHandle) -> VocabMeta {
    read_meta_file(storage_path(app, true))
}

fn read_meta_file(path: PathBuf) -> VocabMeta {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_else(|| VocabMeta { new_per_day: 20, ..Default::default() })
}

fn write_meta(app: &AppHandle, meta: &VocabMeta) -> Result<(), String> {
    let raw = serde_json::to_string(meta).map_err(|e| e.to_string())?;
    fs::write(storage_path(app, true), raw).map_err(|e| e.to_string())
}

fn same(a: &Card, front: &str, to: &str) -> bool {
    a.to.eq_ignore_ascii_case(to.trim()) && a.front.trim().to_lowercase() == front.trim().to_lowercase()
}

/// Prunes synced tombstones older than 90 days; dirty tombstones stay until synced.
fn prune_old_tombstones(cards: &mut Vec<Card>, now: u64) {
    cards.retain(|c| match c.deleted_at {
        Some(del_at) if !c.dirty => now.saturating_sub(del_at) < TOMBSTONE_TTL_MS,
        _ => true,
    });
}

fn active_count(cards: &[Card]) -> usize {
    cards.iter().filter(|c| c.deleted_at.is_none()).count()
}

/// Puts `card` first, replacing an older card for the same text (preserving SRS & created_at),
/// rejecting additions at `MAX_CARDS` without discarding any saved or pending data.
pub fn push(cards: &mut Vec<Card>, mut card: Card) -> Result<(), String> {
    let index = cards.iter().position(|c| same(c, &card.front, &card.to));
    let replaces_active = index.is_some_and(|i| cards[i].deleted_at.is_none());
    if !replaces_active && active_count(cards) >= MAX_CARDS {
        return Err(crate::i18n::text(
            "Đã đạt giới hạn 5.000 thẻ. Hãy xoá một thẻ trước khi lưu từ mới.",
            "The 5,000-card limit has been reached. Delete a card before saving a new word.",
        ).into());
    }
    let existing = index.map(|i| cards.remove(i));
    if let Some(old) = existing {
        if card.created_at == 0 {
            card.created_at = old.created_at;
        } else if old.created_at > 0 {
            card.created_at = card.created_at.min(old.created_at);
        }
        card.srs = merge_srs(old.srs.as_ref(), card.srs.as_ref());
    }
    card.deleted_at = None;
    cards.insert(0, card);
    Ok(())
}

/// Soft-deletes cards matching predicate, setting tombstone `deleted_at` and `dirty = true`.
fn soft_delete_where(cards: &mut [Card], now: u64, mut pred: impl FnMut(&Card) -> bool) -> usize {
    let mut removed = 0;
    for c in cards.iter_mut() {
        if c.deleted_at.is_none() && pred(c) {
            c.deleted_at = Some(now);
            c.updated_at = now;
            c.dirty = true;
            removed += 1;
        }
    }
    removed
}

/// Imports `new_cards` preserving their input order (newest first in input stays newest first).
/// Matching tombstones are revived and updated in place so re-importing never creates duplicate keys.
fn import_into(cards: &mut Vec<Card>, new_cards: Vec<Card>, now: u64) -> usize {
    let mut to_prepend = Vec::new();
    let mut revived = 0usize;
    let mut current_active = active_count(cards);
    for mut card in new_cards {
        if current_active >= MAX_CARDS {
            break;
        }
        card.front = card.front.trim().to_string();
        if card.front.is_empty() {
            continue;
        }
        if cards.iter().any(|c| c.deleted_at.is_none() && same(c, &card.front, &card.to))
            || to_prepend.iter().any(|c: &Card| same(c, &card.front, &card.to))
        {
            continue;
        }
        let at = if card.at > 0 { card.at } else { now / 1000 };
        let created_at = if card.created_at > 0 { card.created_at } else { at.saturating_mul(1000) };

        if let Some(pos) = cards.iter().position(|c| c.deleted_at.is_some() && same(c, &card.front, &card.to)) {
            let existing = &mut cards[pos];
            let merged_created = if existing.created_at > 0 && created_at > 0 {
                existing.created_at.min(created_at)
            } else if existing.created_at > 0 {
                existing.created_at
            } else {
                created_at
            };
            existing.at = at;
            existing.front = card.front;
            existing.back = card.back;
            existing.detail = card.detail;
            existing.from = card.from;
            existing.to = card.to;
            existing.created_at = merged_created;
            existing.updated_at = now;
            existing.deleted_at = None;
            existing.srs = merge_srs(existing.srs.as_ref(), card.srs.as_ref());
            existing.dirty = true;
            // Drop any extra duplicate tombstones for the same canonical key if corrupted data existed.
            let key = existing.key();
            let mut idx = 0usize;
            cards.retain(|c| {
                let keep = idx == pos || c.key() != key;
                idx += 1;
                keep
            });
            revived += 1;
            current_active += 1;
            continue;
        }

        card.at = at;
        card.created_at = created_at;
        card.updated_at = now;
        card.deleted_at = None;
        card.dirty = true;
        to_prepend.push(card);
        current_active += 1;
    }
    let added = to_prepend.len() + revived;
    if !to_prepend.is_empty() {
        to_prepend.append(cards);
        *cards = to_prepend;
    }
    added
}

/// Deduplicates `cards` by canonical key (preferring active over tombstone, then newer `updated_at`)
/// and returns the key -> index map for sync merging.
fn deduplicate_cards(cards: &mut Vec<Card>) -> HashMap<String, usize> {
    let mut deduped: Vec<Card> = Vec::with_capacity(cards.len());
    let mut by_key: HashMap<String, usize> = HashMap::with_capacity(cards.len());
    for card in cards.drain(..) {
        let key = card.key();
        if let Some(&idx) = by_key.get(&key) {
            let cur = &deduped[idx];
            let card_wins = match (cur.deleted_at.is_none(), card.deleted_at.is_none()) {
                (false, true) => true,
                (true, false) => false,
                _ => card.updated_at > cur.updated_at,
            };
            let winner = if card_wins { &card } else { cur };
            let created_at = match (cur.created_at, card.created_at) {
                (0, x) | (x, 0) => x,
                (x, y) => x.min(y),
            };
            deduped[idx] = Card {
                created_at,
                srs: merge_srs(cur.srs.as_ref(), card.srs.as_ref()),
                dirty: cur.dirty || card.dirty,
                ..winner.clone()
            };
        } else {
            by_key.insert(key, deduped.len());
            deduped.push(card);
        }
    }
    *cards = deduped;
    by_key
}

fn record_daily_stat(stats: &mut Vec<DailyStat>, day: &str, correct: bool, is_new: bool, now: u64) {
    if let Some(entry) = stats.iter_mut().find(|s| s.day == day) {
        entry.reviewed = entry.reviewed.saturating_add(1);
        if correct {
            entry.correct = entry.correct.saturating_add(1).min(entry.reviewed);
        }
        if is_new {
            entry.new_learned = entry.new_learned.saturating_add(1);
        }
        entry.updated_at = now;
    } else {
        stats.push(DailyStat {
            day: day.to_string(),
            reviewed: 1,
            correct: u32::from(correct),
            new_learned: u32::from(is_new),
            updated_at: now,
        });
        stats.sort_by(|a, b| a.day.cmp(&b.day));
        if stats.len() > 400 {
            let drain = stats.len() - 400;
            stats.drain(0..drain);
        }
    }
}

fn merge_daily_stats(local: &mut Vec<DailyStat>, remote: &[DailyStat]) {
    let mut by_day: HashMap<String, DailyStat> = local.drain(..).map(|s| (s.day.clone(), s)).collect();
    for r in remote {
        if r.day.len() != 10 {
            continue;
        }
        by_day
            .entry(r.day.clone())
            .and_modify(|cur| {
                cur.reviewed = cur.reviewed.max(r.reviewed);
                cur.correct = cur.correct.max(r.correct).min(cur.reviewed);
                cur.new_learned = cur.new_learned.max(r.new_learned);
                cur.updated_at = cur.updated_at.max(r.updated_at);
            })
            .or_insert_with(|| r.clone());
    }
    let mut merged: Vec<DailyStat> = by_day.into_values().collect();
    merged.sort_by(|a, b| a.day.cmp(&b.day));
    if merged.len() > 400 {
        let drain = merged.len() - 400;
        merged.drain(0..drain);
    }
    *local = merged;
}

fn parse_day_days_since_epoch(day: &str) -> Option<i64> {
    let mut parts = day.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let d: i64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Howard Hinnant's civil-from-days inverse.
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146097 + doe - 719468)
}

fn days_to_date(days: i64) -> String {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

fn chrono_like_date(unix_secs: u64) -> String {
    days_to_date((unix_secs / 86400) as i64)
}

pub fn compute_stats_summary(
    cards: &[Card],
    stats: &[DailyStat],
    now: u64,
    today_override: Option<&str>,
    last_sync_at: u64,
    signed_in: bool,
) -> VocabStatsSummary {
    let today_day = today_override
        .filter(|d| parse_day_days_since_epoch(d).is_some())
        .map(str::to_string)
        .unwrap_or_else(|| chrono_like_date(now / 1000));
    let today_num = parse_day_days_since_epoch(&today_day).unwrap_or((now / DAY_MS) as i64);

    let (mut total, mut new_count, mut due_count, mut learning_count, mut mastered_count, mut pending_dirty) =
        (0, 0, 0, 0, 0, 0);
    for c in cards {
        if c.dirty {
            pending_dirty += 1;
        }
        if c.deleted_at.is_some() {
            continue;
        }
        total += 1;
        match &c.srs {
            None => new_count += 1,
            Some(srs) => {
                if srs.due <= now {
                    due_count += 1;
                }
                if srs.ivl >= MASTERED_IVL_DAYS {
                    mastered_count += 1;
                } else {
                    learning_count += 1;
                }
            }
        }
    }

    let by_day: HashMap<&str, &DailyStat> = stats.iter().map(|s| (s.day.as_str(), s)).collect();
    let mut studied_nums: Vec<i64> = stats
        .iter()
        .filter(|s| s.reviewed > 0)
        .filter_map(|s| parse_day_days_since_epoch(&s.day))
        .collect();
    studied_nums.sort_unstable();
    studied_nums.dedup();
    let studied_set: HashSet<i64> = studied_nums.iter().copied().collect();

    let mut streak_current = 0u32;
    let mut cursor = if studied_set.contains(&today_num) { today_num } else { today_num - 1 };
    while studied_set.contains(&cursor) {
        streak_current += 1;
        cursor -= 1;
    }

    let mut streak_longest = 0u32;
    let mut run = 0u32;
    let mut prev_num: Option<i64> = None;
    for d in studied_nums {
        if prev_num == Some(d - 1) {
            run += 1;
        } else {
            run = 1;
        }
        streak_longest = streak_longest.max(run);
        prev_num = Some(d);
    }

    let mut history = Vec::with_capacity(30);
    let (mut rev7, mut cor7, mut rev30, mut cor30) = (0u64, 0u64, 0u64, 0u64);
    for offset in (0..30).rev() {
        let day_str = days_to_date(today_num - offset);
        let entry = by_day
            .get(day_str.as_str())
            .map(|s| (*s).clone())
            .unwrap_or_else(|| DailyStat { day: day_str, ..Default::default() });
        rev30 += entry.reviewed as u64;
        cor30 += entry.correct as u64;
        if offset < 7 {
            rev7 += entry.reviewed as u64;
            cor7 += entry.correct as u64;
        }
        history.push(entry);
    }

    let today = by_day
        .get(today_day.as_str())
        .map(|s| (*s).clone())
        .unwrap_or_else(|| DailyStat { day: today_day, ..Default::default() });

    VocabStatsSummary {
        total,
        new_count,
        due_count,
        learning_count,
        mastered_count,
        streak_current,
        streak_longest,
        retention_7d: (rev7 > 0).then(|| ((cor7 as f64 / rev7 as f64) * 100.0).round() as u32),
        retention_30d: (rev30 > 0).then(|| ((cor30 as f64 / rev30 as f64) * 100.0).round() as u32),
        today,
        history,
        last_sync_at,
        pending_dirty,
        signed_in,
    }
}

#[tauri::command]
pub fn vocab_add(app: AppHandle, window: tauri::WebviewWindow, mut card: Card) -> Result<(), String> {
    crate::require_window(&window, &["main", "popup"])?;
    card.front = card.front.trim().to_string();
    if card.front.is_empty() {
        return Err(crate::i18n::text("Không có nội dung để lưu", "There is no content to save").into());
    }
    let now = now_ms();
    card.at = now / 1000;
    if card.created_at == 0 {
        card.created_at = now;
    }
    card.updated_at = now;
    card.deleted_at = None;
    card.dirty = true;

    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cards = read(&app)?;
    push(&mut cards, card.clone())?;
    write(&app, &cards)?;
    let key = (card.front.to_lowercase(), card.to.trim().to_lowercase());
    if let Some(set) = cache().lock().as_mut() {
        set.insert(key);
    }
    let _ = app.emit_to("main", "vocab-changed", ());
    Ok(())
}

#[tauri::command]
pub fn vocab_list(app: AppHandle, window: tauri::WebviewWindow) -> Result<Vec<Card>, String> {
    crate::require_window(&window, &["main"])?;
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let cards = read(&app)?;
    if cache().lock().is_none() {
        warm_cache(&cards);
    }
    Ok(cards.into_iter().filter(|c| c.deleted_at.is_none()).collect())
}

#[tauri::command]
pub fn vocab_remove(app: AppHandle, window: tauri::WebviewWindow, front: String, to: String) -> Result<(), String> {
    crate::require_window(&window, &["main", "popup"])?;
    let now = now_ms();
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cards = read(&app)?;
    soft_delete_where(&mut cards, now, |c| same(c, &front, &to));
    prune_old_tombstones(&mut cards, now);
    write(&app, &cards)?;
    let key = (front.trim().to_lowercase(), to.trim().to_lowercase());
    if let Some(set) = cache().lock().as_mut() {
        set.remove(&key);
    }
    let _ = app.emit_to("main", "vocab-changed", ());
    Ok(())
}

#[tauri::command]
pub fn vocab_has(app: AppHandle, window: tauri::WebviewWindow, front: String, to: String) -> Result<bool, String> {
    crate::require_window(&window, &["main", "popup"])?;
    let key = (front.trim().to_lowercase(), to.trim().to_lowercase());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    {
        let cache_guard = cache().lock();
        if let Some(set) = cache_guard.as_ref() {
            return Ok(set.contains(&key));
        }
    }
    let cards = read(&app)?;
    warm_cache(&cards);
    Ok(cards.iter().any(|c| c.deleted_at.is_none() && same(c, &key.0, &key.1)))
}

#[tauri::command]
pub fn vocab_clear_matches(app: AppHandle, window: tauri::WebviewWindow, query: String) -> Result<usize, String> {
    crate::require_window(&window, &["main"])?;
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(0);
    }
    let now = now_ms();
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cards = read(&app)?;
    let removed = soft_delete_where(&mut cards, now, |c| {
        c.front.to_lowercase().contains(&needle) || c.back.to_lowercase().contains(&needle)
    });
    if removed > 0 {
        prune_old_tombstones(&mut cards, now);
        write(&app, &cards)?;
        warm_cache(&cards);
        let _ = app.emit_to("main", "vocab-changed", ());
    }
    Ok(removed)
}

#[tauri::command]
pub fn vocab_review(
    app: AppHandle,
    window: tauri::WebviewWindow,
    key: String,
    grade: u8,
    day: Option<String>,
) -> Result<Card, String> {
    crate::require_window(&window, &["main"])?;
    if grade > 3 {
        return Err("Invalid grade".into());
    }
    let now = now_ms();
    let day_str = day
        .filter(|d| parse_day_days_since_epoch(d).is_some())
        .unwrap_or_else(|| chrono_like_date(now / 1000));

    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cards = read(&app)?;
    let card = cards
        .iter_mut()
        .find(|c| c.deleted_at.is_none() && c.key() == key)
        .ok_or_else(|| crate::i18n::text("Không tìm thấy thẻ từ vựng", "Vocabulary card not found").to_string())?;
    let was_new = card.srs.is_none();
    card.srs = Some(sm2_next(card.srs.as_ref(), grade, now));
    card.updated_at = now;
    card.dirty = true;
    let updated = card.clone();
    write(&app, &cards)?;

    let mut meta = read_meta(&app);
    record_daily_stat(&mut meta.stats, &day_str, grade > 0, was_new, now);
    write_meta(&app, &meta)?;

    let _ = app.emit_to("main", "vocab-changed", ());
    Ok(updated)
}

#[tauri::command]
pub fn vocab_record_quiz(
    app: AppHandle,
    window: tauri::WebviewWindow,
    correct: bool,
    day: Option<String>,
) -> Result<(), String> {
    crate::require_window(&window, &["main"])?;
    let now = now_ms();
    let day_str = day
        .filter(|d| parse_day_days_since_epoch(d).is_some())
        .unwrap_or_else(|| chrono_like_date(now / 1000));
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut meta = read_meta(&app);
    record_daily_stat(&mut meta.stats, &day_str, correct, false, now);
    write_meta(&app, &meta)?;
    let _ = app.emit_to("main", "vocab-changed", ());
    Ok(())
}

#[tauri::command]
pub fn vocab_stats(
    app: AppHandle,
    window: tauri::WebviewWindow,
    today: Option<String>,
) -> Result<VocabStatsSummary, String> {
    crate::require_window(&window, &["main"])?;
    let signed_in = !app.state::<AppState>().settings.read().account_token.trim().is_empty();
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let cards = read(&app)?;
    let meta = read_meta(&app);
    Ok(compute_stats_summary(
        &cards,
        &meta.stats,
        now_ms(),
        today.as_deref(),
        meta.last_sync_at,
        signed_in,
    ))
}

#[derive(Deserialize)]
struct SyncResponse {
    server_now: u64,
    #[serde(default)]
    cards: Vec<RemoteCard>,
    #[serde(default)]
    stats: Vec<DailyStat>,
    #[serde(default)]
    has_more: bool,
}

#[derive(Deserialize)]
struct RemoteCard {
    front: String,
    back: String,
    #[serde(default)]
    detail: String,
    #[serde(default)]
    from: String,
    #[serde(default)]
    to: String,
    #[serde(default)]
    created_at: u64,
    #[serde(default)]
    updated_at: u64,
    #[serde(default)]
    deleted_at: Option<u64>,
    #[serde(default)]
    srs: Option<SrsState>,
}

impl From<RemoteCard> for Card {
    fn from(r: RemoteCard) -> Self {
        Card {
            at: r.created_at / 1000,
            front: r.front,
            back: r.back,
            detail: r.detail,
            from: r.from,
            to: r.to,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
            srs: r.srs,
            dirty: false,
        }
    }
}

/// Acknowledge only the exact uploaded snapshot. Edits made during HTTP stay
/// pending, even if the server stamped its older echo after the local edit.
fn apply_sync_cards(cards: &mut Vec<Card>, sent: &[Card], remote: Vec<Card>, synced_at: u64) {
    let sent: HashMap<String, &Card> = sent.iter().map(|c| (c.key(), c)).collect();
    for card in cards.iter_mut() {
        if sent.get(&card.key()).is_some_and(|snapshot| *snapshot == card) {
            card.dirty = false;
        }
    }
    let mut by_key = deduplicate_cards(cards);
    for remote in remote {
        let key = remote.key();
        if let Some(&idx) = by_key.get(&key) {
            if cards[idx].dirty {
                // This local revision has not been acknowledged. Rebase its
                // text/tombstone timestamp over the echo so the next upload wins.
                cards[idx].updated_at = cards[idx].updated_at.max(remote.updated_at.saturating_add(1));
            } else {
                cards[idx] = merge_card(&cards[idx], &remote);
            }
        } else {
            by_key.insert(key, cards.len());
            cards.push(remote);
        }
    }
    cards.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    prune_old_tombstones(cards, synced_at);
}

struct SyncDownload {
    cards: Vec<Card>,
    stats: Vec<DailyStat>,
    watermark: u64,
}

/// Complete a delta before returning any watermark to the caller. A failed or
/// non-progressing page leaves local cards, dirty flags and metadata untouched.
async fn download_pages<F, Fut>(mut payload: serde_json::Value, mut request: F) -> Result<SyncDownload, String>
where
    F: FnMut(serde_json::Value) -> Fut,
    Fut: std::future::Future<Output = Result<SyncResponse, String>>,
{
    let mut result = SyncDownload { cards: Vec::new(), stats: Vec::new(), watermark: u64::MAX };
    let mut cursor = (payload["since"].as_u64().unwrap_or(0), String::new());
    loop {
        let response = request(payload).await?;
        // Keep the earliest request boundary, including same-millisecond writes
        // that can commit after this response's query.
        result.watermark = result.watermark.min(response.server_now.saturating_sub(1));
        let more = response.has_more;
        if more {
            let last = response.cards.last().ok_or("Empty vocabulary continuation page")?;
            let next = (last.updated_at, card_key(&last.front, &last.to));
            if next <= cursor {
                return Err("Vocabulary cursor did not advance".into());
            }
            cursor = next;
        }
        result.cards.extend(response.cards.into_iter().map(Card::from));
        result.stats.extend(response.stats);
        if !more {
            return Ok(result);
        }
        payload = json!({ "since": cursor.0, "since_key": cursor.1, "cards": [] });
    }
}

#[tauri::command]
pub async fn vocab_sync(app: AppHandle, window: tauri::WebviewWindow) -> Result<VocabSyncResult, String> {
    crate::require_window(&window, &["main"])?;
    let (token, ui, session, dirty_cards, stats_to_send, since) = {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let state = app.state::<AppState>();
        let s = state.settings.read();
        let token = s.account_token.trim().to_string();
        let ui = s.app_language.clone();
        drop(s);
        if token.is_empty() {
            return Err(pro::tr(&ui, "Chưa đăng nhập tài khoản Swipelate", "Not signed in to Swipelate").into());
        }

        let cards = read(&app)?;
        let meta = read_meta(&app);
        let dirty: Vec<Card> = cards.into_iter().filter(|c| c.dirty).collect();
        let mut recent_stats: Vec<DailyStat> = meta
            .stats
            .iter()
            .filter(|s| s.updated_at >= meta.last_sync_at || meta.last_sync_at == 0)
            .cloned()
            .collect();
        recent_stats.sort_by(|a, b| a.day.cmp(&b.day));
        (token, ui, SESSION.load(std::sync::atomic::Ordering::SeqCst), dirty, recent_stats, meta.last_sync_at)
    };

    let mut pushed = 0usize;
    let mut pulled = 0usize;
    let mut synced_at = u64::MAX;
    let mut all_remote_cards: Vec<Card> = Vec::new();
    let mut all_remote_stats: Vec<DailyStat> = Vec::new();

    // Send dirty cards in chunks of SYNC_BATCH_SIZE and stats in chunks of 90
    // so every pending day is synced before advancing `last_sync_at`.
    let card_chunks: Vec<&[Card]> = dirty_cards.chunks(SYNC_BATCH_SIZE).collect();
    let stat_chunks: Vec<&[DailyStat]> = stats_to_send.chunks(90).collect();
    let total_batches = card_chunks.len().max(stat_chunks.len()).max(1);

    for idx in 0..total_batches {
        let chunk = card_chunks.get(idx).copied().unwrap_or(&[]);
        let stats_chunk = stat_chunks.get(idx).copied().unwrap_or(&[]);
        let cards_json: Vec<_> = chunk
            .iter()
            .map(|c| {
                json!({
                    "key": c.key(),
                    "front": c.front,
                    "back": c.back,
                    "detail": c.detail,
                    "from": c.from,
                    "to": c.to,
                    "created_at": c.created_at,
                    "updated_at": c.updated_at,
                    "deleted_at": c.deleted_at,
                    "srs": c.srs,
                })
            })
            .collect();
        let payload = json!({
            "since": since,
            "cards": cards_json,
            "stats": serde_json::to_value(stats_chunk).unwrap_or_else(|_| json!([])),
        });
        let download = download_pages(payload, |payload| {
            let token = &token;
            let ui = &ui;
            async move {
                check_session(session)?;
                let raw = pro::vocab_sync(token, payload, ui).await.map_err(|e| e.to_string())?;
                serde_json::from_value(raw).map_err(|e| e.to_string())
            }
        }).await?;
        pushed += chunk.len();
        synced_at = synced_at.min(download.watermark);
        pulled += download.cards.len();
        all_remote_cards.extend(download.cards);
        all_remote_stats.extend(download.stats);
    }

    {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        check_session(session)?;
        let mut cards = read(&app)?;
        apply_sync_cards(&mut cards, &dirty_cards, all_remote_cards, synced_at);
        write(&app, &cards)?;
        warm_cache(&cards);

        let mut meta = read_meta(&app);
        merge_daily_stats(&mut meta.stats, &all_remote_stats);
        meta.last_sync_at = synced_at;
        write_meta(&app, &meta)?;
    }

    let _ = app.emit_to("main", "vocab-changed", ());
    Ok(VocabSyncResult { synced_at, pushed, pulled })
}

/// Exports active cards to CSV format suitable for Anki, Quizlet, or Excel.
#[tauri::command]
pub async fn vocab_save_export(
    app: AppHandle,
    window: tauri::WebviewWindow,
    filename: String,
    content: String,
) -> Result<Option<String>, String> {
    crate::require_window(&window, &["main"])?;
    tauri::async_runtime::spawn_blocking(move || crate::platform::save_export_file(&app, &filename, &content))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn vocab_export_csv(app: AppHandle, window: tauri::WebviewWindow) -> Result<String, String> {
    crate::require_window(&window, &["main"])?;
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let cards = read(&app)?;
    let mut csv = String::from("Front,Back,Detail,From,To,Date\n");
    for card in cards.into_iter().filter(|c| c.deleted_at.is_none()) {
        let escape = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
        let date = chrono_like_date(card.at);
        csv.push_str(&format!(
            "{},{},{},{},{},{}\n",
            escape(&card.front),
            escape(&card.back),
            escape(&card.detail),
            escape(&card.from),
            escape(&card.to),
            escape(&date)
        ));
    }
    Ok(csv)
}

#[tauri::command]
pub fn vocab_import_cards(app: AppHandle, window: tauri::WebviewWindow, new_cards: Vec<Card>) -> Result<usize, String> {
    crate::require_window(&window, &["main"])?;
    if new_cards.is_empty() {
        return Ok(0);
    }
    let now = now_ms();
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cards = read(&app)?;
    let added = import_into(&mut cards, new_cards, now);
    if added > 0 {
        write(&app, &cards)?;
        warm_cache(&cards);
        let _ = app.emit_to("main", "vocab-changed", ());
    }
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn card(front: &str, at: u64) -> Card {
        Card {
            at,
            front: front.into(),
            back: "x".into(),
            to: "vi".into(),
            created_at: at * 1000,
            updated_at: at * 1000,
            ..Default::default()
        }
    }

    #[test]
    fn edits_reviews_and_deletes_during_http_remain_pending_until_next_sync() {
        for mutation in ["edit", "review", "delete"] {
            let mut snapshot = card("word", 1);
            snapshot.dirty = true;
            let mut current = snapshot.clone();
            // Deliberately reuse the same timestamp: full revision comparison
            // must catch multiple mutations in a single millisecond too.
            match mutation {
                "edit" => current.back = "edited while waiting".into(),
                "review" => current.srs = Some(sm2_next(None, 2, 1000)),
                _ => current.deleted_at = Some(1000),
            }
            let mut echo = snapshot.clone();
            echo.dirty = false;
            echo.updated_at = 2000; // server timestamp later than the local edit
            let mut cards = vec![current.clone()];
            apply_sync_cards(&mut cards, &[snapshot], vec![echo.clone()], 0);
            assert!(cards[0].dirty, "{mutation}");
            assert_eq!(cards[0].back, current.back);
            assert_eq!(cards[0].srs, current.srs);
            assert_eq!(cards[0].deleted_at, current.deleted_at);
            assert!(cards[0].updated_at > echo.updated_at);
            let next_upload: Vec<_> = cards.iter().filter(|c| c.dirty).cloned().collect();
            assert_eq!(next_upload.len(), 1);
            let server = merge_card(&echo, &next_upload[0]);
            assert_eq!(server.back, current.back);
            assert_eq!(server.srs, current.srs);
            assert_eq!(server.deleted_at, current.deleted_at);
            apply_sync_cards(&mut cards, &next_upload, vec![server], 0);
            assert!(!cards[0].dirty);
        }
    }

    #[test]
    fn sync_does_not_acknowledge_cards_created_during_http() {
        let mut new = card("new while waiting", 1);
        new.dirty = true;
        let mut cards = vec![new.clone()];
        apply_sync_cards(&mut cards, &[], vec![], 0);
        assert_eq!(cards, vec![new]);
    }

    #[test]
    fn downloads_all_timestamp_ties_and_keeps_a_safe_watermark() {
        for count in [201, 401] {
            let remote: Vec<Card> = (0..count).map(|i| card(&format!("word-{i:04}"), 1)).collect();
            let request = |payload: serde_json::Value| {
                let since = payload["since"].as_u64().unwrap();
                let key = payload["since_key"].as_str();
                let delta: Vec<_> = remote.iter().filter(|c| c.updated_at > since
                    || (c.updated_at == since && key.is_some_and(|key| c.key().as_str() > key))).collect();
                std::future::ready(Ok(serde_json::from_value(json!({
                    "server_now": 2000, "has_more": delta.len() > SYNC_BATCH_SIZE,
                    "cards": delta.into_iter().take(SYNC_BATCH_SIZE).collect::<Vec<_>>()
                })).unwrap()))
            };
            let result = tauri::async_runtime::block_on(download_pages(json!({ "since": 0 }), request)).unwrap();
            assert_eq!(result.cards.len(), count);
            assert_eq!(result.cards.iter().map(Card::key).collect::<HashSet<_>>().len(), count);
            assert_eq!(result.watermark, 1999);
            let next = tauri::async_runtime::block_on(download_pages(json!({ "since": result.watermark }), request)).unwrap();
            assert!(next.cards.is_empty());
        }
    }

    #[test]
    fn incomplete_or_nonadvancing_pages_cannot_commit_a_watermark() {
        for empty in [false, true] {
            let result = tauri::async_runtime::block_on(download_pages(json!({ "since": 0 }), |_| {
                std::future::ready(Ok(serde_json::from_value(json!({
                    "server_now": 2000, "has_more": true,
                    "cards": if empty { vec![] } else { vec![card("same", 1)] }
                })).unwrap()))
            }));
            assert!(result.is_err());
        }
        let mut calls = 0;
        let result = tauri::async_runtime::block_on(download_pages(json!({ "since": 0 }), |_| {
            calls += 1;
            std::future::ready(if calls == 1 {
                Ok(serde_json::from_value(json!({ "server_now": 2000, "has_more": true, "cards": [card("first", 1)] })).unwrap())
            } else { Err("network failure".into()) })
        }));
        assert!(result.is_err());
    }

    #[test]
    fn account_libraries_and_cursors_are_isolated() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/vocab-account-test");
        fs::create_dir_all(&root).unwrap();
        let a = scoped_path(root.clone(), "a@example.com", "a-token", false);
        let b = scoped_path(root.clone(), "b@example.com", "b-token", false);
        let guest = scoped_path(root.clone(), "", "", false);
        let mut private = card("private A", 1);
        private.dirty = true;
        fs::write(&a, serde_json::to_vec(&vec![private]).unwrap()).unwrap();
        fs::write(&b, "[]").unwrap();
        fs::write(&guest, "[]").unwrap();
        let am = scoped_path(root.clone(), "a@example.com", "a-token", true);
        fs::write(&am, r#"{"last_sync_at":999999}"#).unwrap();
        assert!(read_file(guest).unwrap().is_empty());
        assert!(read_file(b.clone()).unwrap().is_empty());
        assert_eq!(read_meta_file(scoped_path(root.clone(), "b@example.com", "b-token", true)).last_sync_at, 0);
        assert_eq!(read_file(a.clone()).unwrap()[0].front, "private A");
        assert_eq!(a, scoped_path(root, " A@EXAMPLE.COM ", "renewed", false));
        let _guard = LOCK.lock().unwrap();
        let old_session = SESSION.load(std::sync::atomic::Ordering::SeqCst);
        account_changed(); // logout
        account_changed(); // B login
        let late_response = || -> Result<(), String> {
            check_session(old_session)?;
            fs::write(&b, serde_json::to_vec(&vec![card("private A", 1)]).unwrap()).unwrap();
            Ok(())
        };
        assert!(late_response().is_err());
        assert!(read_file(b).unwrap().is_empty());
        assert!(cache().lock().is_none());
        assert!(check_session(SESSION.load(std::sync::atomic::Ordering::SeqCst)).is_ok());
    }

    #[test]
    fn newest_first_and_case_insensitive() {
        let mut list = Vec::new();
        push(&mut list, card("word", 1)).unwrap();
        push(&mut list, card("other", 2)).unwrap();
        push(&mut list, card("Word", 3)).unwrap();
        assert_eq!(list.iter().map(|c| c.front.as_str()).collect::<Vec<_>>(), ["Word", "other"]);
        assert_eq!(list[0].at, 3);
    }

    #[test]
    fn full_library_rejects_new_cards_without_losing_synced_or_pending_data() {
        for dirty in [false, true] {
            let mut cards: Vec<Card> = (0..MAX_CARDS).map(|i| {
                let mut c = card(&format!("word{i}"), i as u64 + 1);
                c.dirty = dirty;
                c
            }).collect();
            let mut deleted = card("deleted", 1);
            deleted.deleted_at = Some(2000);
            deleted.dirty = true;
            cards.push(deleted);
            let before = serde_json::to_value(&cards).unwrap();
            for front in ["new word", "deleted"] {
                let error = push(&mut cards, card(front, 9999)).unwrap_err();
                assert!(error.contains("5.000") || error.contains("5,000"));
                assert_eq!(serde_json::to_value(&cards).unwrap(), before);
            }

            // Enriching an existing card still works at capacity.
            let mut updated = card("WORD0", 9999);
            updated.back = "new meaning".into();
            updated.dirty = true;
            push(&mut cards, updated).unwrap();
            assert_eq!(active_count(&cards), MAX_CARDS);
            assert_eq!(cards[0].back, "new meaning");
            assert_eq!(cards[0].created_at, 1000);
            assert!(cards[0].dirty);

            // An explicit deletion frees a slot and retains its sync tombstone.
            soft_delete_where(&mut cards, 9999000, |c| same(c, "word1", "vi"));
            push(&mut cards, card("new word", 9999)).unwrap();
            assert_eq!(active_count(&cards), MAX_CARDS);
            let removed = cards.iter().find(|c| c.front == "word1").unwrap();
            assert_eq!(removed.deleted_at, Some(9999000));
            assert!(removed.dirty);
        }
    }

    #[test]
    fn old_files_without_detail_still_load() {
        let raw = r#"[{"at": 100, "front": "hello", "back": "xin chào", "from": "en", "to": "vi"}]"#;
        let mut cards: Vec<Card> = serde_json::from_str(raw).unwrap();
        cards[0].normalize_loaded();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].detail, "");
        assert_eq!(cards[0].created_at, 100_000);
        assert_eq!(cards[0].updated_at, 100_000);
        assert_eq!(cards[0].deleted_at, None);
        assert_eq!(cards[0].srs, None);
        assert!(!cards[0].dirty);
    }

    #[test]
    fn formats_date_correctly() {
        // 1792022400 is 2026-10-15 00:00:00 UTC
        let date = chrono_like_date(1792022400);
        assert_eq!(date, "2026-10-15");
    }

    #[test]
    fn matches_shared_flashcard_vectors_json() {
        let raw = include_str!("../../shared/flashcard-vectors.json");
        let vectors: Value = serde_json::from_str(raw).unwrap();

        for v in vectors["keys"].as_array().unwrap() {
            assert_eq!(
                card_key(v["front"].as_str().unwrap(), v["to"].as_str().unwrap()),
                v["expected"].as_str().unwrap()
            );
        }

        for v in vectors["sm2"].as_array().unwrap() {
            let name = v["name"].as_str().unwrap();
            let now = v["now"].as_u64().unwrap();
            let grade = v["grade"].as_u64().unwrap() as u8;
            let srs: Option<SrsState> = serde_json::from_value(v["srs"].clone()).unwrap();
            let expected: SrsState = serde_json::from_value(v["expected"].clone()).unwrap();
            assert_eq!(sm2_next(srs.as_ref(), grade, now), expected, "{name}");
        }

        for v in vectors["merge"].as_array().unwrap() {
            let name = v["name"].as_str().unwrap();
            let local: Card = serde_json::from_value(v["local"].clone()).unwrap();
            let remote: Card = serde_json::from_value(v["remote"].clone()).unwrap();
            let expected: Card = serde_json::from_value(v["expected"].clone()).unwrap();
            let merged = merge_card(&local, &remote);
            assert_eq!(merged.front, expected.front, "{name}");
            assert_eq!(merged.back, expected.back, "{name}");
            assert_eq!(merged.detail, expected.detail, "{name}");
            assert_eq!(merged.created_at, expected.created_at, "{name}");
            assert_eq!(merged.updated_at, expected.updated_at, "{name}");
            assert_eq!(merged.deleted_at, expected.deleted_at, "{name}");
            assert_eq!(merged.srs, expected.srs, "{name}");
        }
    }

    #[test]
    fn soft_delete_tombstone_and_pruning_behave_safely() {
        let mut cards = vec![card("alpha", 1), card("beta", 2)];
        let t1 = 1_700_000_000_000;
        let removed = soft_delete_where(&mut cards, t1, |c| same(c, "alpha", "vi"));
        assert_eq!(removed, 1);
        assert_eq!(active_count(&cards), 1);
        assert_eq!(cards[0].deleted_at, Some(t1));
        assert!(cards[0].dirty);

        // Dirty tombstones are NEVER pruned even past 90 days until synced.
        let t_future = t1 + TOMBSTONE_TTL_MS + 1000;
        prune_old_tombstones(&mut cards, t_future);
        assert_eq!(cards.len(), 2);

        // Once synced (dirty = false), tombstones older than 90 days are pruned.
        cards[0].dirty = false;
        prune_old_tombstones(&mut cards, t_future);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].front, "beta");
    }

    #[test]
    fn import_preserves_order_and_skips_duplicates() {
        let mut existing = vec![card("old", 1)];
        let incoming = vec![card("first", 10), card("second", 9), card("old", 8)];
        let added = import_into(&mut existing, incoming, 20_000);
        assert_eq!(added, 2);
        let fronts: Vec<&str> = existing.iter().map(|c| c.front.as_str()).collect();
        assert_eq!(fronts, ["first", "second", "old"]);
        assert!(existing[0].dirty && existing[1].dirty);
    }

    #[test]
    fn computes_streaks_retention_and_mastered_stats() {
        let now = 1_796_212_800_000; // 2026-12-02 12:00:00 UTC
        let mut c1 = card("new", 1);
        c1.srs = None;
        let mut c2 = card("due", 2);
        c2.srs = Some(SrsState { reps: 2, ivl: 3.0, due: now - 1000, ..Default::default() });
        let mut c3 = card("mastered", 3);
        c3.srs = Some(SrsState { reps: 6, ivl: 25.0, due: now + DAY_MS * 10, ..Default::default() });
        let mut deleted = card("gone", 4);
        deleted.deleted_at = Some(now);
        deleted.dirty = true;

        let stats = vec![
            DailyStat { day: "2026-11-30".into(), reviewed: 10, correct: 8, new_learned: 2, updated_at: now },
            DailyStat { day: "2026-12-01".into(), reviewed: 10, correct: 10, new_learned: 3, updated_at: now },
            DailyStat { day: "2026-12-02".into(), reviewed: 5, correct: 4, new_learned: 1, updated_at: now },
        ];

        let summary = compute_stats_summary(&[c1, c2, c3, deleted], &stats, now, Some("2026-12-02"), 500, true);
        assert_eq!(summary.total, 3);
        assert_eq!(summary.new_count, 1);
        assert_eq!(summary.due_count, 1);
        assert_eq!(summary.learning_count, 1);
        assert_eq!(summary.mastered_count, 1);
        assert_eq!(summary.streak_current, 3);
        assert_eq!(summary.streak_longest, 3);
        assert_eq!(summary.retention_7d, Some(88));
        assert_eq!(summary.history.len(), 30);
        assert_eq!(summary.pending_dirty, 1);
        assert!(summary.signed_in);
    }

    #[test]
    fn reimporting_deleted_card_revives_tombstone_without_duplicate_after_sync() {
        let mut initial = card("hello", 10);
        initial.back = "xin chào".into();
        let mut cards = vec![initial];

        let t_del = 20_000;
        assert_eq!(soft_delete_where(&mut cards, t_del, |c| same(c, "hello", "vi")), 1);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].deleted_at, Some(t_del));

        let t_import = 30_000;
        let mut reimported = card("Hello", 15);
        reimported.back = "chào bạn".into();
        reimported.detail = "/həˈloʊ/".into();
        let added = import_into(&mut cards, vec![reimported], t_import);
        assert_eq!(added, 1);
        assert_eq!(cards.len(), 1);
        assert_eq!(active_count(&cards), 1);
        assert_eq!(cards[0].deleted_at, None);
        assert_eq!(cards[0].updated_at, t_import);
        assert_eq!(cards[0].back, "chào bạn");
        assert!(cards[0].dirty);

        // Apply sync returning the active card from server.
        let mut remote = card("Hello", 15);
        remote.back = "chào bạn".into();
        remote.updated_at = t_import;
        remote.deleted_at = None;
        let sent = vec![cards[0].clone()];
        apply_sync_cards(&mut cards, &sent, vec![remote], t_import + 1000);

        assert_eq!(cards.len(), 1);
        assert_eq!(active_count(&cards), 1);
        assert_eq!(cards[0].deleted_at, None);
        let keys: HashSet<String> = cards.iter().map(Card::key).collect();
        assert_eq!(keys.len(), 1);
    }

    #[test]
    fn sync_deduplicates_corrupted_duplicate_keys_preferring_active_and_newer() {
        let mut active_old = card("hello", 10);
        active_old.back = "old".into();
        active_old.updated_at = 10_000;

        let mut tombstone = card("Hello", 10);
        tombstone.deleted_at = Some(20_000);
        tombstone.updated_at = 20_000;

        let mut active_new = card("HELLO", 12);
        active_new.back = "newest".into();
        active_new.updated_at = 30_000;

        let mut cards = vec![tombstone, active_old, active_new];
        let mut remote = card("hello", 12);
        remote.back = "newest".into();
        remote.updated_at = 25_000;

        apply_sync_cards(&mut cards, &[], vec![remote], 40_000);

        assert_eq!(cards.len(), 1);
        assert_eq!(active_count(&cards), 1);
        assert_eq!(cards[0].back, "newest");
        assert_eq!(cards[0].deleted_at, None);
    }
}
