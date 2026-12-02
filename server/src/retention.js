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
