import { sessionUser } from "./account.js";
import { say } from "./messages.js";
import { limited, noStoreJson, readJson } from "./util.js";

const LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const ALLOWED = new Set(["target_language", "excluded_apps"]);

export async function accountPreferences(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return noStoreJson({ error: say(request, "not_signed_in") }, 401);
  if (await limited(env.AUTH_LIMITER, `preferences:${user.id}`)) {
    return noStoreJson({ error: say(request, "too_fast") }, 429);
  }

  if (request.method === "POST") {
    const payload = await readJson(request, 32768);
    if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
        Object.keys(payload).length === 0 || Object.keys(payload).some(key => !ALLOWED.has(key))) {
      return noStoreJson({ error: say(request, "bad_request") }, 400);
    }
    const target = payload.target_language;
    const excluded = payload.excluded_apps;
    if (("target_language" in payload &&
          (typeof target !== "string" || target === "auto" || target.length > 20 || !LANGUAGE.test(target))) ||
        ("excluded_apps" in payload &&
          (!Array.isArray(excluded) || excluded.length > 100 ||
            excluded.some(value => typeof value !== "string" || !value.trim() || value.length > 96 || /[\p{Cc}]/u.test(value))))) {
      return noStoreJson({ error: say(request, "bad_request") }, 400);
    }
    await env.DB.prepare(
      "INSERT INTO account_preferences (user_id, target_language, excluded_apps) VALUES (?, ?, ?) " +
      "ON CONFLICT(user_id) DO UPDATE SET " +
      "target_language = COALESCE(excluded.target_language, account_preferences.target_language), " +
      "excluded_apps = COALESCE(excluded.excluded_apps, account_preferences.excluded_apps)",
    ).bind(user.id, target ?? null, excluded ? JSON.stringify([...new Set(excluded.map(s => s.trim()))]) : null).run();
  }

  const row = await env.DB.prepare(
    "SELECT target_language, excluded_apps FROM account_preferences WHERE user_id = ?",
  ).bind(user.id).first();
  return noStoreJson({
    target_language: row?.target_language ?? null,
    excluded_apps: row?.excluded_apps ? JSON.parse(row.excluded_apps) : null,
  });
}
