import { dailySender } from "./util.js";
import { TRIAL, day } from "./quota.js";
import { missingTable } from "./plans.js";

const DAY = 86400000;
export const DEFAULT_TRIAL_NETWORK_CAP = 3;
export const DEFAULT_OTP_DAILY_CAP = 200;
export const SHORT_RETENTION_DAYS = 2;

export function intSetting(value, fallback, { min = 0, max = 100000 } = {}) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

/**
 * Canonical Gmail identity (strips dots, +aliases, normalizes googlemail.com -> gmail.com).
 * Used only for trial eligibility of NEW accounts; never merges or alters login addresses.
 */
export function canonicalGmail(email) {
  const normalized = String(email ?? "").trim().toLowerCase();
  const at = normalized.indexOf("@");
  if (at <= 0) return null;
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (domain !== "gmail.com" && domain !== "googlemail.com") return null;
  const plus = local.indexOf("+");
  const base = (plus === -1 ? local : local.slice(0, plus)).replace(/\./g, "");
  return base ? `${base}@gmail.com` : null;
}

/** Reserves one global OTP slot for today; tolerates unapplied migration. */
export async function reserveOtpGlobal(env, now = Date.now()) {
  const cap = intSetting(env?.OTP_DAILY_CAP, DEFAULT_OTP_DAILY_CAP);
  if (cap <= 0) return false;
  const today = day(now);
  const cutoff = day(now - SHORT_RETENTION_DAYS * DAY);
  try {
    const res = await env.DB.prepare(
      "INSERT INTO otp_daily (day, count) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET count = count + 1 WHERE count < ?",
    )
      .bind(today, cap)
      .run();
    if (res.meta?.changes !== 1) return false;
    await env.DB.prepare("DELETE FROM otp_daily WHERE day < ?").bind(cutoff).run().catch(() => {});
    return true;
  } catch (error) {
    if (missingTable(error)) return true;
    throw error;
  }
}

async function hasExistingGmailUser(env, canonical, excludeEmail = "") {
  const row = await env.DB.prepare(
    "SELECT 1 FROM users WHERE lower(email) != ? AND (lower(email) LIKE '%@gmail.com' OR lower(email) LIKE '%@googlemail.com') " +
      "AND replace(CASE WHEN instr(substr(lower(email), 1, instr(email, '@') - 1), '+') > 0 " +
      "THEN substr(lower(email), 1, instr(substr(lower(email), 1, instr(email, '@') - 1), '+') - 1) " +
      "ELSE substr(lower(email), 1, instr(email, '@') - 1) END, '.', '') || '@gmail.com' = ? LIMIT 1",
  )
    .bind(excludeEmail.trim().toLowerCase(), canonical)
    .first();
  return !!row;
}

/**
 * Determines and reserves trial credits (`TRIAL` or `0`) for a NEW user account.
 * Tolerates unapplied migration by falling back to `TRIAL`.
 */
export async function claimNewTrial(env, email, network, now = Date.now()) {
  const cap = intSetting(env?.TRIAL_DAILY_NETWORK_CAP, DEFAULT_TRIAL_NETWORK_CAP);
  if (cap <= 0) return 0;

  const canon = canonicalGmail(email);
  const today = day(now);
  const cutoff = day(now - SHORT_RETENTION_DAYS * DAY);

  try {
    if (canon) {
      const seen = await env.DB.prepare("SELECT 1 FROM trial_claims WHERE canonical = ?").bind(canon).first();
      if (seen) return 0;
      if (await hasExistingGmailUser(env, canon, email)) {
        await env.DB.prepare("INSERT OR IGNORE INTO trial_claims (canonical, created_at) VALUES (?, ?)").bind(canon, now).run();
        return 0;
      }
    }

    const netHash = await dailySender(env.DB, today, network);
    const reserved = await env.DB.prepare(
      "INSERT INTO trial_networks (day, network, count) VALUES (?, ?, 1) ON CONFLICT (day, network) DO UPDATE SET count = count + 1 WHERE count < ?",
    )
      .bind(today, netHash, cap)
      .run();
    if (reserved.meta?.changes !== 1) return 0;

    await env.DB.prepare("DELETE FROM trial_networks WHERE day < ?").bind(cutoff).run().catch(() => {});

    if (canon) {
      const claimed = await env.DB.prepare("INSERT OR IGNORE INTO trial_claims (canonical, created_at) VALUES (?, ?)")
        .bind(canon, now)
        .run();
      if (claimed.meta?.changes !== 1) {
        await env.DB.prepare("UPDATE trial_networks SET count = MAX(count - 1, 0) WHERE day = ? AND network = ?")
          .bind(today, netHash)
          .run()
          .catch(() => {});
        return 0;
      }
    }
    return TRIAL;
  } catch (error) {
    if (missingTable(error)) return TRIAL;
    throw error;
  }
}

export async function releaseOtpGlobal(env, now) {
  try {
    await env.DB.prepare("UPDATE otp_daily SET count = MAX(0, count - 1) WHERE day = ?").bind(day(now)).run();
  } catch (error) {
    if (!missingTable(error)) throw error;
  }
}
