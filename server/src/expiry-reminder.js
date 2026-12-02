import { expiryReminderMessage, sendMail } from "./mail.js";
import { missingTable } from "./plans.js";

const DAY = 86400000;
export const REMINDER_DAYS = 3;
export const DEFAULT_REMINDER_LIMIT = 50;
export const MAX_REMINDER_LIMIT = 200;

export const expiryReminderEnabled = (env) => String(env?.EXPIRY_REMINDER ?? "").trim() === "1";

export function reminderLimit(env) {
  const n = Math.trunc(Number(env?.EXPIRY_REMINDER_LIMIT));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_REMINDER_LIMIT) : DEFAULT_REMINDER_LIMIT;
}

/** Sends at most one Vietnamese reminder email per (user, pro_until) within 3 days before expiry. */
export async function sendExpiryReminders(env, now = Date.now()) {
  if (!expiryReminderEnabled(env)) return { enabled: false, sent: 0 };
  const limit = reminderLimit(env);
  const horizon = now + REMINDER_DAYS * DAY;
  let candidates;
  try {
    const res = await env.DB.prepare(
      "SELECT u.id, u.email, u.pro_until FROM users u " +
        "WHERE u.pro_until > ? AND u.pro_until <= ? " +
        "AND NOT EXISTS (SELECT 1 FROM expiry_reminders r WHERE r.user_id = u.id AND r.pro_until = u.pro_until) " +
        "ORDER BY u.pro_until ASC, u.id ASC LIMIT ?",
    )
      .bind(now, horizon, limit)
      .all();
    candidates = res.results ?? [];
  } catch (error) {
    if (missingTable(error)) return { enabled: true, sent: 0, skipped: "missing_table" };
    throw error;
  }

  let sent = 0;
  for (const user of candidates) {
    if (!user?.email || !String(user.email).includes("@")) continue;
    const claimed = await env.DB.prepare(
      "INSERT OR IGNORE INTO expiry_reminders (user_id, pro_until, sent_at) VALUES (?, ?, ?)",
    )
      .bind(user.id, user.pro_until, now)
      .run();
    if (claimed.meta?.changes !== 1) continue;
    try {
      await sendMail(env, expiryReminderMessage(user.email, user.pro_until, env.PUBLIC_SITE));
      sent += 1;
    } catch {
      console.log("Expiry reminder mail failed");
      await env.DB.prepare("DELETE FROM expiry_reminders WHERE user_id = ? AND pro_until = ?")
        .bind(user.id, user.pro_until)
        .run()
        .catch(() => {});
    }
  }

  // Bounded cleanup of reminders whose pro_until expired more than 30 days ago.
  await env.DB.prepare(
    "DELETE FROM expiry_reminders WHERE rowid IN (SELECT rowid FROM expiry_reminders WHERE pro_until < ? LIMIT 100)",
  )
    .bind(now - 30 * DAY)
    .run()
    .catch(() => {});

  return { enabled: true, sent };
}
