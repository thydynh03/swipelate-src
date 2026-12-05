import { DesktopGoogleThrottled, desktopLanguages, translateDesktop } from "./desktop-google.js";
import { say } from "./messages.js";
import { clientNetwork, dailySender, json, limited, readJson } from "./util.js";

const GOOGLE = "https://translation.googleapis.com/language/translate/v2";
const LANGUAGE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const MAX_ITEMS = 20;
const MAX_CHARACTERS = 5000;
let languages;
let languagesUntil = 0;

async function google(env, path, body) {
  const url = new URL(GOOGLE + path);
  if (!body) url.searchParams.set("target", "vi");
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GOOGLE_TRANSLATION_KEY },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) throw new Error("Google Cloud Translation unavailable");
  return (await response.json()).data;
}

const unavailable = () => json({ error: "Dịch trực tuyến đang tạm ngưng." }, 503);

export async function mobileLanguages(request, env) {
  const desktop = env.MOBILE_TRANSLATION_PROVIDER === "desktop-google";
  if (!desktop && !env.GOOGLE_TRANSLATION_KEY) return unavailable();
  if (await limited(env.MOBILE_TRANSLATION_LIMITER, clientNetwork(request))) {
    return json({ error: "Vui lòng thử lại sau." }, 429);
  }
  if (desktop) return json({ languages: desktopLanguages });
  try {
    if (!languages || Date.now() >= languagesUntil) {
      languages = (await google(env, "/languages")).languages;
      languagesUntil = Date.now() + 86400000;
    }
    return json({ languages });
  } catch {
    return unavailable();
  }
}

function parse(body) {
  const source = body?.source ?? "auto";
  const target = body?.target ?? "auto";
  const items = body?.items;
  if (typeof source !== "string" || !(source === "auto" || LANGUAGE.test(source)) ||
      typeof target !== "string" || !(target === "auto" || LANGUAGE.test(target)) ||
      !Array.isArray(items) || items.length < 1 || items.length > MAX_ITEMS) return null;
  if (items.some(item => typeof item !== "string" || !item.trim())) return null;
  const chars = items.reduce((sum, item) => sum + [...item].length, 0);
  return chars <= MAX_CHARACTERS ? { source, target, items, chars } : null;
}

async function reserve(database, day, bucket, amount, ceiling) {
  if (amount > ceiling) return false;
  const result = await database.prepare(
    "INSERT INTO mobile_translation_usage(day, bucket, chars) VALUES (?1, ?2, ?3) " +
    "ON CONFLICT(day, bucket) DO UPDATE SET chars = chars + excluded.chars WHERE chars + excluded.chars <= ?4",
  ).bind(day, bucket, amount, ceiling).run();
  return result.meta.changes === 1;
}

export async function mobileTranslate(request, env) {
  const ceiling = Number(env.MOBILE_TRANSLATION_DAILY_CHARS);
  const desktop = env.MOBILE_TRANSLATION_PROVIDER === "desktop-google";
  if ((!desktop && !env.GOOGLE_TRANSLATION_KEY) || !Number.isSafeInteger(ceiling) || ceiling < 1) return unavailable();
  const configuredNetworkCeiling = Number(env.MOBILE_TRANSLATION_PER_NETWORK_CHARS);
  const networkCeiling =
    Number.isSafeInteger(configuredNetworkCeiling) && configuredNetworkCeiling > 0 && configuredNetworkCeiling < ceiling
      ? configuredNetworkCeiling
      : Math.min(5000, Math.floor(ceiling / 2));
  const address = clientNetwork(request);
  const input = parse(await readJson(request, 32768));
  if (!input) return json({ error: "Văn bản hoặc ngôn ngữ không hợp lệ." }, 400);
  if (await limited(env.MOBILE_TRANSLATION_LIMITER, address)) {
    return json({ error: "Bạn đang dịch quá nhanh. Vui lòng thử lại sau." }, 429);
  }

  const { items, source, target, chars } = input;
  const detect = source === "auto" && target === "auto";
  const day = new Date().toISOString().slice(0, 10);
  const database = env.MOBILE_DB ?? env.DB;
  const network = await dailySender(database, day, address);
  const cost = chars * (detect ? 2 : 1);
  const held = [];
  const refund = () => held.length ? database.batch(held.map(bucket => database.prepare(
    "UPDATE mobile_translation_usage SET chars = MAX(0, chars - ?) WHERE day = ? AND bucket = ?",
  ).bind(cost, day, bucket))) : Promise.resolve();
  let reserved = false;
  try {
    if (!await reserve(database, day, network, cost, networkCeiling)) {
      const code = "mobile_network_quota";
      return json({ code, error: say(request, code) }, 429);
    }
    held.push(network);
    if (await reserve(database, day, "total", cost, ceiling)) {
      held.push("total");
      reserved = true;
    }
  } catch (error) {
    await refund();
    throw error;
  }
  if (!reserved) {
    await refund();
    const code = "mobile_global_quota";
    return json({ code, error: say(request, code) }, 429);
  }

  try {
    if (desktop) return json({ translations: await translateDesktop(items, source, target) });
    const detected = detect
      ? (await google(env, "/detect", { q: items })).detections.map(matches => matches[0]?.language)
      : [];
    const groups = new Map();
    for (const [index, text] of items.entries()) {
      const identified = source === "auto" ? detected[index] : source;
      const from = !identified || identified === "und" ? undefined : identified;
      const to = target === "auto" ? (from === "vi" ? "en" : "vi") : target;
      const key = JSON.stringify([from ?? null, to]);
      const group = groups.get(key) ?? { from, to, entries: [] };
      group.entries.push({ index, text });
      groups.set(key, group);
    }
    const output = [];
    await Promise.all([...groups.values()].map(async ({ from, to, entries }) => {
      if (from === to) {
        for (const { index, text } of entries) output[index] = { text, source: from, target: to };
        return;
      }
      const payload = await google(env, "", {
        q: entries.map(entry => entry.text),
        ...(from ? { source: from } : {}),
        target: to,
        format: "text",
      });
      if (payload.translations.length !== entries.length) throw new Error("Unexpected translation count");
      for (const [offset, { index }] of entries.entries()) {
        const result = payload.translations[offset];
        output[index] = { text: result.translatedText, source: from ?? result.detectedSourceLanguage, target: to };
      }
    }));
    return json({ translations: output });
  } catch (error) {
    await refund();
    if (error instanceof DesktopGoogleThrottled) {
      return json({ error: "Google đang giới hạn dịch trực tuyến. Hãy thử lại sau." }, 429);
    }
    return unavailable();
  }
}

