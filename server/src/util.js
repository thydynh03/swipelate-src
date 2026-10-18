// Helpers shared by the stats, account, polish and billing routes.

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
};

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });

/** Một mạng IPv6 có vô số địa chỉ, nên tính theo 64 bit đầu; IPv4 giữ nguyên. */
export function network(address) {
  if (!address.includes(":")) return address;
  const groups = address.split("::")[0].split(":");
  while (groups.length < 4) groups.push("0");
  return groups.slice(0, 4).join(":");
}

export const clientNetwork = (request) => network(request.headers.get("cf-connecting-ip") || "unknown");

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256(text) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

export async function hmacSha256(key, text) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(text)));
}

/** Compares two strings in time that does not depend on where they differ. */
export function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 32 random bytes, base64url. */
export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The JSON body, or null when it is missing, too large or not JSON. */
export async function readJson(request, maxBytes) {
  if (Number(request.headers.get("content-length")) > maxBytes) return null;
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/** A small in-memory per-key counter per minute; a first layer before the Cloudflare limiters. */
export function minuteCounter(limit) {
  const slots = new Map();
  return (key, now = Date.now()) => {
    const slot = slots.get(key);
    if (!slot || now - slot.start >= 60000) {
      if (slots.size > 5000) slots.clear();
      slots.set(key, { start: now, count: 1 });
      return false;
    }
    slot.count += 1;
    return slot.count > limit;
  };
}

/** Whether the Cloudflare rate limiter `binding` (if configured) refuses `key`. */
export async function limited(binding, key) {
  if (!binding) return false;
  const { success } = await binding.limit({ key });
  return !success;
}
