import { adminOnly } from "./admin.js";
import { json, sha256 } from "./util.js";

const RESOURCE = "https://manage.devcenter.microsoft.com";
const ENDPOINT = `${RESOURCE}/v1.0/my/analytics/appacquisitions`;
const DAY = 86400000;
const TTL = 6 * 60 * 60;
const reply = (body, status = 200) => {
  const response = json(body, status);
  response.headers.set("cache-control", "no-store");
  return response;
};

async function acquisitions(token, app, startDate, endDate, aggregationLevel) {
  const rows = [];
  // Build every page locally: never forward the bearer token to a next-link URL.
  for (let page = 0; page < 100; page++) {
    const query = new URLSearchParams({ applicationId: app, startDate, endDate,
      aggregationLevel, groupby: "date", top: "10000", skip: String(rows.length) });
    const response = await fetch(`${ENDPOINT}?${query}`, {
      headers: { Authorization: `Bearer ${token}` }, redirect: "manual", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("Store unavailable");
    const data = await response.json();
    if (!Array.isArray(data.Value)) throw new Error("Invalid Store response");
    for (const row of data.Value) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
          !Number.isSafeInteger(row.acquisitionQuantity) || row.acquisitionQuantity < 0 ||
          (row.applicationId && row.applicationId !== app)) throw new Error("Invalid Store row");
      rows.push(row);
    }
    if (!data["@nextLink"]) return rows;
    if (!data.Value.length) throw new Error("Invalid Store pagination");
  }
  throw new Error("Store pagination limit");
}

export const storeStats = adminOnly(async (request, env) => {
  const keys = ["STORE_TENANT_ID", "STORE_CLIENT_ID", "STORE_CLIENT_SECRET", "STORE_APP_ID"];
  if (keys.some(key => typeof env[key] !== "string" || !env[key].trim())) return reply({ configured: false });

  // Auth and configuration checks always precede cache lookup. No credentials in cache keys/bodies.
  const scope = await sha256(JSON.stringify([env.STORE_TENANT_ID, env.STORE_CLIENT_ID, env.STORE_APP_ID]));
  const cacheKey = new Request(`${new URL(request.url).origin}/__store-stats/v1/${scope}`);
  const cache = globalThis.caches?.default;
  try {
    const hit = await cache?.match(cacheKey);
    if (hit) return reply(await hit.json());
  } catch { /* A cache outage must not disable analytics. */ }

  try {
    const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(env.STORE_TENANT_ID)}/oauth2/token`, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: env.STORE_CLIENT_ID,
        client_secret: env.STORE_CLIENT_SECRET, resource: RESOURCE }).toString(),
    });
    if (!response.ok) throw new Error("Store authentication failed");
    const { access_token: token } = await response.json();
    if (typeof token !== "string" || !token) throw new Error("Missing Store token");
    const now = Date.now();
    const end = new Date(now).toISOString().slice(0, 10);
    const start = new Date(now - 29 * DAY).toISOString().slice(0, 10);
    const [recent, all] = await Promise.all([
      acquisitions(token, env.STORE_APP_ID, start, end, "day"),
      acquisitions(token, env.STORE_APP_ID, "2025-01-01", end, "month"),
    ]);
    const counts = new Map();
    for (const row of recent) counts.set(row.date, (counts.get(row.date) || 0) + row.acquisitionQuantity);
    const daily = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(Date.parse(start) + i * DAY).toISOString().slice(0, 10);
      return { date, count: counts.get(date) || 0 };
    });
    const result = { configured: true, total: all.reduce((sum, row) => sum + row.acquisitionQuantity, 0),
      last30: daily.reduce((sum, row) => sum + row.count, 0), daily };
    try {
      await cache?.put(cacheKey, new Response(JSON.stringify(result), {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${TTL}` },
      }));
    } catch { /* Return fresh data even if caching fails. */ }
    return reply(result);
  } catch {
    // Provider errors can contain credentials; never log or return their bodies/messages.
    return reply({ configured: true, error: "Store analytics unavailable" }, 502);
  }
});
