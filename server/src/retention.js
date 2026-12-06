export function logDays(env) {
  const days = Number(env.LOG_DAYS);
  return Number.isFinite(days) && days > 0 ? days : 7;
}

export async function cleanupPolishLogs(env, now = Date.now()) {
  await env.DB.prepare("DELETE FROM polish_logs WHERE at < ?")
    .bind(now - logDays(env) * 86400000).run();
}

export async function cleanupMobileUsage(env, now = Date.now()) {
  const database = env.MOBILE_DB ?? env.DB;
  await database.prepare("DELETE FROM mobile_translation_usage WHERE day < ? OR chars = 0")
    .bind(new Date(now).toISOString().slice(0, 10)).run();
}

export async function cleanupExpiredTables(env, now = Date.now()) {
  const usageCutoff = new Date(now - 7 * 86400000).toISOString().slice(0, 10);
  const contactCutoff = now - 180 * 86400000;
  const sessionCutoff = now - 90 * 86400000;
  const tasks = [
    ["admin_support_notes", () => env.DB.prepare(`INSERT INTO admin_note_redactions(audit_id,actor,reason,at)
      SELECT audit_id,'retention','expired',? FROM admin_support_notes WHERE expires_at <= ?
      ON CONFLICT(audit_id) DO NOTHING`).bind(now,now).run()],
    ["usage_daily", () => env.DB.prepare("DELETE FROM usage_daily WHERE day < ?").bind(usageCutoff).run()],
    ["admin_sessions", () => env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at < ?").bind(now).run()],
    ["otps", () => env.DB.prepare("DELETE FROM otps WHERE expires_at < ?").bind(now).run()],
    ["contact_messages", () => env.DB.prepare("DELETE FROM contact_messages WHERE at < ?").bind(contactCutoff).run()],
    ["sessions", () => env.DB.prepare("DELETE FROM sessions WHERE last_seen < ?").bind(sessionCutoff).run()],
  ];
  for (const [name, run] of tasks) {
    try {
      await run();
    } catch {
      console.log(`Retention cleanup failed: ${name}`);
    }
  }
}
