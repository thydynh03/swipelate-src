// Use the desktop fallback endpoint for this beta. The main endpoint returns 429 from the Worker.
const endpoint = "https://clients5.google.com/translate_a/t";

// Match the languages offered in the desktop picker. Use Google's specific
// script codes for outgoing Chinese translations.
export const desktopLanguages = Object.entries({
  vi: "Tiếng Việt", en: "Tiếng Anh", ja: "Tiếng Nhật", ko: "Tiếng Hàn",
  "zh-CN": "Tiếng Trung (Giản thể)", "zh-TW": "Tiếng Trung (Phồn thể)",
  fr: "Tiếng Pháp", de: "Tiếng Đức", es: "Tiếng Tây Ban Nha", pt: "Tiếng Bồ Đào Nha",
  it: "Tiếng Ý", ru: "Tiếng Nga", th: "Tiếng Thái", id: "Tiếng Indonesia", ms: "Tiếng Mã Lai",
  hi: "Tiếng Hindi", ar: "Tiếng Ả Rập", tr: "Tiếng Thổ Nhĩ Kỳ", nl: "Tiếng Hà Lan",
  pl: "Tiếng Ba Lan", uk: "Tiếng Ukraina",
}).map(([language, name]) => ({ language, name }));

export class DesktopGoogleThrottled extends Error {}

async function translate(text, source, target) {
  if (source === target) return { text, source, target };
  const url = new URL(endpoint);
  url.search = new URLSearchParams({ client: "dict-chrome-ex", sl: source, tl: target });
  const response = await fetch(url, {
    method: "POST",
    redirect: "manual",
    headers: { "User-Agent": "Mozilla/5.0", "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
    body: new URLSearchParams({ q: text }),
    signal: AbortSignal.timeout(9000),
  });
  if (response.status === 429 || response.status === 302) throw new DesktopGoogleThrottled();
  if (!response.ok) throw new Error("Google web translation unavailable");
  const [first] = await response.json();
  const translated = Array.isArray(first) ? first[0] : first;
  const detected = Array.isArray(first) ? first[1] : null;
  if (typeof translated !== "string" || !translated.trim()) throw new Error("Google web translation response is empty");
  return { text: translated, source: typeof detected === "string" ? detected : source, target };
}

export async function translateDesktop(items, source, target) {
  const output = [];
  // Keep a small concurrency limit for the keyless beta endpoint.
  for (let index = 0; index < items.length; index += 4) {
    const batch = await Promise.all(items.slice(index, index + 4).map(async text => {
      const destination = target === "auto" ? (source === "vi" ? "en" : "vi") : target;
      const first = await translate(text, source, destination);
      return source === "auto" && target === "auto" && first.source === "vi"
        ? translate(text, "vi", "en") : first;
    }));
    output.push(...batch);
  }
  return output;
}

