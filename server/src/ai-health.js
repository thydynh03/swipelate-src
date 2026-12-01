import { adminOnly } from './admin.js';
import { json } from './util.js';

export const category = (status) => status === 401 || status === 403 ? 'auth_failed' : status === 429 ? 'rate_limited' : 'other';
export function providerError(status) {
  const error = new Error('AI provider unavailable');
  error.status = status;
  return error;
}
export async function recordHealth(env, result) {
  // Only an allowlisted category and completion timestamp; never provider bodies.
  const value = ['ok','auth_failed','rate_limited','other'].includes(result) ? result : 'other';
  try {
    await env.DB.prepare('INSERT INTO ai_health (id,category,at) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET category=excluded.category,at=excluded.at WHERE excluded.at >= ai_health.at').bind(value,Date.now()).run();
  } catch { console.log('AI health storage unavailable'); }
}
export const health = adminOnly(async (_request, env) => json({
  secret_set: Boolean(env.ANTHROPIC_KEY),
  last_result: await env.DB.prepare('SELECT category,at FROM ai_health WHERE id=1').first(),
}));
export const unavailable = (request) => /\ben\b/i.test(request.headers.get('accept-language') || '')
  ? 'AI polishing is temporarily unavailable. Please try again later.'
  : 'AI trau chuốt tạm thời không khả dụng. Vui lòng thử lại sau.';
