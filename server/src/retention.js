export function logDays(env) {
  const days = Number(env.LOG_DAYS);
  return Number.isFinite(days) && days > 0 ? days : 7;
}

export async function cleanupPolishLogs(env, now = Date.now()) {
  // At most 100 batches of 100 rows per daily run.
  for (let batch = 0; batch < 100; batch++) {
    const result = await env.DB.prepare(
      "DELETE FROM polish_logs WHERE id IN (SELECT id FROM polish_logs WHERE at < ? ORDER BY at, id LIMIT 100)",
    ).bind(now - logDays(env) * 86400000).run();
    if (result.meta.changes < 100) break;
  }
}

export async function cleanupMobileUsage(env, now = Date.now()) {
  const database = env.MOBILE_DB ?? env.DB;
  await database.prepare("DELETE FROM mobile_translation_usage WHERE day < ? OR chars = 0")
    .bind(new Date(now).toISOString().slice(0, 10)).run();
}
