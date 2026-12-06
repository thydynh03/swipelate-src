// Browser extension batch subtitle translation (POST /v1/extension/translate).
// Independent from MOBILE_API and MOBILE_DB: uses primary DB with an extension-specific
// daily usage counter (`extension_usage`) and daily-salted IP hash for free requests.
// Never logs or stores subtitle text (`items[].text` or `translated`) in D1 or console.log.

import { sessionUser } from "./account.js";
import { translateDesktop } from "./desktop-google.js";
import { missingTable } from "./plans.js";
import { isPro } from "./quota.js";
import { clientNetwork, dailySender, limited, minuteCounter, noStoreJson, readJson } from "./util.js";

export const MAX_ITEMS = 20;
export const MAX_CHARACTERS = 5000;
export const DEFAULT_FREE_DAILY_CHARS = 10000;
export const DEFAULT_PRO_DAILY_CHARS = 200000;
export const UPSTREAM_RETRY_AFTER_SECONDS = 60;

const MAX_BODY_BYTES = 64 * 1024;
const PER_MINUTE = 60;
const LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const GOOGLE_CLOUD_TRANSLATE = "https://translation.googleapis.com/language/translate/v2";

const perActor = minuteCounter(PER_MINUTE);
const prunedDay = new WeakMap();

const CREATE_EXTENSION_USAGE_SQL =
  "CREATE TABLE IF NOT EXISTS extension_usage (" +
  "day TEXT NOT NULL, " +
  "bucket TEXT NOT NULL, " +
  "chars INTEGER NOT NULL DEFAULT 0, " +
  "PRIMARY KEY (day, bucket))";

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

function errorResponse(status, body, retryAfter) {
  const response = noStoreJson({ ok: false, ...body }, status);
  if (retryAfter !== undefined) {
    response.headers.set("retry-after", String(retryAfter));
  }
  return response;
}

function parseRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const rawTarget = typeof body.target === "string" ? body.target.trim() : "";
  if (!rawTarget || rawTarget === "auto" || !LANGUAGE_RE.test(rawTarget)) return null;

  let source = "auto";
  if (body.source !== undefined && body.source !== null && body.source !== "") {
    if (typeof body.source !== "string") return null;
    const rawSource = body.source.trim();
    if (rawSource !== "auto" && !LANGUAGE_RE.test(rawSource)) return null;
    source = rawSource || "auto";
  }

  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_ITEMS) {
    return null;
  }

  const items = [];
  let chars = 0;
  for (const rawItem of body.items) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) return null;
    const validId =
      (typeof rawItem.id === "string" && rawItem.id.length > 0 && rawItem.id.length <= 128) ||
      (typeof rawItem.id === "number" && Number.isFinite(rawItem.id));
    if (!validId) return null;
    if (typeof rawItem.text !== "string" || !rawItem.text.trim()) return null;
    chars += [...rawItem.text].length;
    if (chars > MAX_CHARACTERS) return null;
    items.push({ id: rawItem.id, text: rawItem.text });
  }

  return { target: rawTarget, source, items, chars };
}

async function withExtensionTable(db, fn) {
  try {
    return await fn();
  } catch (error) {
    if (!missingTable(error)) throw error;
    await db.prepare(CREATE_EXTENSION_USAGE_SQL).run();
    return await fn();
  }
}

async function pruneOldDays(db, day) {
  if (prunedDay.get(db) === day) return;
  prunedDay.set(db, day);
  try {
    await db.prepare("DELETE FROM extension_usage WHERE day < ?").bind(day).run();
  } catch {
    // Non-fatal; never fail translation over retention cleanup.
  }
}

async function reserveExtensionQuota(db, day, bucket, chars, limit) {
  if (chars > limit) {
    const row = await withExtensionTable(db, () =>
      db.prepare("SELECT chars FROM extension_usage WHERE day = ? AND bucket = ?").bind(day, bucket).first(),
    );
    const used = row?.chars ?? 0;
    return { reserved: false, remaining: Math.max(0, limit - used) };
  }

  const [updateResult, selectResult] = await withExtensionTable(db, () =>
    db.batch([
      db.prepare(
        "INSERT INTO extension_usage(day, bucket, chars) VALUES (?1, ?2, ?3) " +
          "ON CONFLICT(day, bucket) DO UPDATE SET chars = chars + excluded.chars WHERE chars + excluded.chars <= ?4",
      ).bind(day, bucket, chars, limit),
      db.prepare("SELECT chars FROM extension_usage WHERE day = ?1 AND bucket = ?2").bind(day, bucket),
    ]),
  );

  const used = selectResult.results[0]?.chars ?? 0;
  return {
    reserved: updateResult.meta.changes === 1,
    remaining: Math.max(0, limit - used),
  };
}

async function refundExtensionQuota(db, day, bucket, chars) {
  try {
    await db.prepare(
      "UPDATE extension_usage SET chars = MAX(0, chars - ?) WHERE day = ? AND bucket = ?",
    ).bind(chars, day, bucket).run();
  } catch {
    // Best-effort refund; never mask upstream error response.
  }
}

async function translateCloud(env, texts, source, target) {
  const response = await fetch(GOOGLE_CLOUD_TRANSLATE, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.GOOGLE_TRANSLATION_KEY,
    },
    body: JSON.stringify({
      q: texts,
      ...(source !== "auto" ? { source } : {}),
      target,
      format: "text",
    }),
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) throw new Error("Google Cloud Translation unavailable");
  const data = (await response.json())?.data;
  if (!Array.isArray(data?.translations) || data.translations.length !== texts.length) {
    throw new Error("Unexpected translation count");
  }
  return data.translations.map((entry) => ({
    text: entry.translatedText,
    source: source === "auto" ? entry.detectedSourceLanguage : source,
    target,
  }));
}

async function translateBatch(env, texts, source, target) {
  const useDesktopGoogle = !env?.GOOGLE_TRANSLATION_KEY || env?.EXTENSION_TRANSLATION_PROVIDER === "desktop-google";
  if (useDesktopGoogle) {
    return await translateDesktop(texts, source, target);
  }
  return await translateCloud(env, texts, source, target);
}

/** POST /v1/extension/translate */
export async function extensionTranslate(request, env) {
  const authHeader = request.headers.get("authorization");
  let user = null;
  if (authHeader !== null && authHeader.trim() !== "") {
    user = await sessionUser(env, request);
    if (!user) {
      return errorResponse(401, { error: "unauthorized", message: "Invalid or expired session token." });
    }
  }

  const parsed = parseRequest(await readJson(request, MAX_BODY_BYTES));
  if (!parsed) {
    return errorResponse(400, {
      error: "invalid_request",
      message: `Invalid request. Provide target and 1-${MAX_ITEMS} items within ${MAX_CHARACTERS} total characters.`,
    });
  }

  const now = Date.now();
  const address = clientNetwork(request);
  const rateKey = user ? `user:${user.id}` : `ip:${address}`;
  const perMinuteLimit = positiveInt(env?.EXTENSION_PER_MINUTE, PER_MINUTE);
  const rateBlocked =
    perMinuteLimit !== PER_MINUTE
      ? await limited(env?.EXTENSION_LIMITER, rateKey)
      : perActor(rateKey, now) || (await limited(env?.EXTENSION_LIMITER, rateKey));
  if (rateBlocked) {
    const retryAfter = 60;
    return errorResponse(
      429,
      {
        error: "rate_limited",
        retry_after: retryAfter,
        reset_at: new Date(now + retryAfter * 1000).toISOString(),
        message: "Too many translation requests. Please retry shortly.",
      },
      retryAfter,
    );
  }

  const pro = Boolean(user && isPro(user, now));
  const limit = positiveInt(
    pro ? env?.EXTENSION_PRO_DAILY_CHARS : env?.EXTENSION_FREE_DAILY_CHARS,
    pro ? DEFAULT_PRO_DAILY_CHARS : DEFAULT_FREE_DAILY_CHARS,
  );

  const d = new Date(now);
  const day = d.toISOString().slice(0, 10);
  const resetAtMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  const resetAt = new Date(resetAtMs).toISOString();
  const retryAfter = Math.max(1, Math.ceil((resetAtMs - now) / 1000));

  const bucket = user ? `user:${user.id}` : `ip:${await dailySender(env.DB, day, address)}`;
  const reservation = await reserveExtensionQuota(env.DB, day, bucket, parsed.chars, limit);
  if (!reservation.reserved) {
    return errorResponse(
      429,
      {
        error: "quota_exceeded",
        retry_after: retryAfter,
        reset_at: resetAt,
        remaining: reservation.remaining,
        limit,
        message: "Daily translation quota exceeded.",
      },
      retryAfter,
    );
  }

  await pruneOldDays(env.DB, day);

  try {
    const results = await translateBatch(
      env,
      parsed.items.map((item) => item.text),
      parsed.source,
      parsed.target,
    );
    return noStoreJson({
      ok: true,
      provider: "swipelate_server",
      items: parsed.items.map((item, idx) => ({
        id: item.id,
        translated: results[idx].text,
      })),
      remaining: reservation.remaining,
      limit,
      reset_at: resetAt,
    });
  } catch {
    await refundExtensionQuota(env.DB, day, bucket, parsed.chars);
    return errorResponse(
      503,
      {
        error: "upstream_unavailable",
        retry_after: UPSTREAM_RETRY_AFTER_SECONDS,
        message: "Translation service temporarily unavailable.",
      },
      UPSTREAM_RETRY_AFTER_SECONDS,
    );
  }
}
