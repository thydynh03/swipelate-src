// No cron is configured. Every request drains a bounded batch using the at index,
// including requests that fail authentication or never call the AI provider.
export function logDays(env) {
  const days = Number(env.LOG_DAYS);
  return Number.isFinite(days) && days > 0 ? days : 7;
}

export async function cleanupPolishLogs(env, now = Date.now()) {
  await env.DB.prepare(
    "DELETE FROM polish_logs WHERE id IN (SELECT id FROM polish_logs WHERE at < ? ORDER BY at, id LIMIT 100)",
  ).bind(now - logDays(env) * 86400000).run();
}
