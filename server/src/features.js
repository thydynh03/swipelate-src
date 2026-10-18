// Feature switches the owner flips in the admin page (website/stats.html):
// off, the feature is free for everyone; on, it needs Pro.
//   polish  Trau chuốt through this server. Enforced here, in polish.js.
//   live    Live translation. It runs on the user's computer, so the app
//           enforces it (src-tauri/src/features.rs) from GET /features.

import { json, readJson } from "./util.js";

export const FEATURES = ["polish", "live"];

// Each Cloudflare isolate rereads the table at most every 30 seconds.
let cached = null;
let cachedAt = 0;

/** { polish: boolean, live: boolean }: true when the feature needs Pro. */
export async function proOnly(env, now = Date.now()) {
  if (cached && now - cachedAt < 30000) return cached;
  const { results } = await env.DB.prepare("SELECT name, pro_only FROM features").all();
  const flags = Object.fromEntries(FEATURES.map((name) => [name, false]));
  for (const row of results) if (FEATURES.includes(row.name)) flags[row.name] = !!row.pro_only;
  cached = flags;
  cachedAt = now;
  return flags;
}

/** GET /features: public, so the app knows what needs Pro. */
export async function list(_request, env) {
  return json({ pro_only: await proOnly(env) });
}

/** GET /admin/features */
export async function adminList(_request, env) {
  const { results } = await env.DB.prepare("SELECT name, pro_only, updated_at FROM features").all();
  return json({ features: FEATURES.map((name) => results.find((r) => r.name === name) ?? { name, pro_only: 0, updated_at: 0 }) });
}

/** POST /admin/features {name, pro_only} */
export async function adminSave(request, env) {
  const body = await readJson(request, 1024);
  if (!FEATURES.includes(body?.name) || typeof body?.pro_only !== "boolean") return json({ error: "Chức năng không hợp lệ" }, 400);
  await env.DB.prepare(
    "INSERT INTO features (name, pro_only, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET pro_only = excluded.pro_only, updated_at = excluded.updated_at",
  )
    .bind(body.name, body.pro_only ? 1 : 0, Date.now())
    .run();
  cached = null;
  return adminList(request, env);
}
