// End-to-end checks of accounts, /polish and the PayOS webhook against
// `wrangler dev` with a local D1 and test/mock.mjs. See server/README.md.
//   BASE      worker address (default http://127.0.0.1:8787)
//   MAIL_LOG  file holding wrangler dev's output, where MAIL_PROVIDER=log prints the codes
//   CHECKSUM  the PAYOS_CHECKSUM_KEY given to wrangler dev
import { readFileSync } from "node:fs";
import { createHash, createHmac } from "node:crypto";
import { execSync } from "node:child_process";
import { signedText, extend } from "../src/billing.js";
import { parseAnswer, validate } from "../src/polish.js";
import * as contactForm from "../src/contact.js";
import { inGrace, refusal, weight } from "../src/quota.js";
import { text } from "../src/messages.js";

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const CHECKSUM = process.env.CHECKSUM || "test-checksum";
let failed = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  (${extra})` : ""}`);
  if (!ok) failed += 1;
};
const call = async (method, path, body, token, ip) => {
  const response = await fetch(BASE + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(ip ? { "cf-connecting-ip": ip } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json().catch(() => null) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastCode = async (email) => {
  for (let i = 0; i < 20; i++) {
    const log = readFileSync(process.env.MAIL_LOG, "utf8");
    const found = [...log.matchAll(new RegExp(`\\[mail to ${email.replace(/[.+]/g, "\\$&")}\\][^\\n]*: (\\d{6})`, "g"))];
    if (found.length) return found[found.length - 1][1];
    await sleep(250);
  }
  return null;
};
const sign = (data) => createHmac("sha256", CHECKSUM).update(signedText(data)).digest("hex");
const mockCalls = async () => (await (await fetch(`http://127.0.0.1:${process.env.MOCK_PORT || 8799}/calls`)).json()).calls;
/** Changes the local D1 directly (only with PERSIST, as test/run.sh sets it). */
const sql = (command) =>
  execSync(`npx wrangler d1 execute quick-translate-stats --local --persist-to "${process.env.PERSIST}" --command "${command}"`, { stdio: "ignore" });

// Pure helpers first.
check("signedText sorts keys and blanks null", signedText({ b: 2, a: null, c: "x" }) === "a=&b=2&c=x");
check("extend keeps month ends", new Date(extend(Date.UTC(2026, 0, 31), 1, 0)).toISOString().startsWith("2026-02-28"));
check("extend counts from now when expired", extend(1000, 1, Date.UTC(2026, 4, 10)) === Date.UTC(2026, 5, 10));
check("parseAnswer reads fenced JSON", parseAnswer('```json\n{"text":"Hi","warning":"null"}\n```')?.warning === "");
check("validate refuses 1001 characters", validate({ text: "a".repeat(1001) }).status === 413);
check("validate counts emoji as one character", !validate({ text: "😀".repeat(1000) }).error);
check("contact: short message refused", contactForm.validate({ message: "hi" }).status === 400);
check("contact: 4001 characters refused", contactForm.validate({ message: "😀".repeat(4001) }).status === 413);
check("contact: 4000 emoji accepted", !contactForm.validate({ message: "😀".repeat(4000) }).error);
check("contact: bad email refused", contactForm.validate({ message: "Ứng dụng bị treo khi mở", email: "a@b" }).status === 400);
check("contact: four links refused", contactForm.validate({ message: "x http://a.vn https://b.vn www.c.vn http://d.vn" }).status === 400);
check("contact: unknown topic becomes other", contactForm.validate({ message: "Ứng dụng bị treo khi mở", topic: "<b>" }).message?.topic === "other");
check("contact: control characters removed", contactForm.validate({ message: "abc‮def ghi jkl" }).message?.message === "abcdef ghi jkl");
check("contact: honeypot looks automated", contactForm.looksAutomated({ website: "spam.example", elapsed: 9000 }));
check("contact: instant submit looks automated", contactForm.looksAutomated({ elapsed: 500 }) && contactForm.looksAutomated({}));
check("contact: a person is not automated", !contactForm.looksAutomated({ website: "", elapsed: 9000 }));
check("400 characters cost 1 call, 401 cost 2", weight("a".repeat(400)) === 1 && weight("😀".repeat(401)) === 2);
const q = { kind: "pro", month_used: 0, month_limit: 3000, extra: 0, day_used: 0, day_limit: 200, over_cost: false };
check("fresh Pro may call", refusal(q, 2) === null);
check("monthly allowance counts the weight", refusal({ ...q, month_used: 2999 }, 2)?.[0] === 402 && refusal({ ...q, month_used: 2999 }, 1) === null);
check("daily cap gives 429", refusal({ ...q, day_used: 200 }, 1)?.[0] === 429);
check("cost cap gives 402", refusal({ ...q, over_cost: true }, 1)?.[0] === 402);
const g = { ...q, kind: "grace", day_limit: 20, day_used: 19 };
check("grace allows 20 a day", refusal(g, 1) === null && refusal(g, 2)?.[0] === 402);
check("English messages", text("en", "day_over", 200).startsWith("You have used today's 200") && refusal(q, 1, 0, "en") === null);
check("English month message has English numbers", text("en", "month_over", 4000, 1000, Date.UTC(2026, 10, 1)).includes("4,000"));
const DAY = 86400000;
const t0 = Date.UTC(2026, 9, 18);
check(
  "grace lasts 3 days after Pro",
  inGrace({ pro_until: t0 - 2.9 * DAY }, t0) && !inGrace({ pro_until: t0 - 3.1 * DAY }, t0) && !inGrace({ pro_until: 0 }, t0) && !inGrace({ pro_until: t0 + 1 }, t0),
);

// The checks below expect Trau chuốt to need Pro (the trial is spent); the
// admin switch is tested at the end. Set before any request reads the switch.
if (process.env.PERSIST) sql("UPDATE features SET pro_only = 1 WHERE name = 'polish'");

const email = `t${Date.now()}@example.com`;
check("bad email refused", (await call("POST", "/auth/start", { email: "nope" })).status === 400);
check("start sends a code", (await call("POST", "/auth/start", { email })).status === 200);
check("second start within a minute refused", (await call("POST", "/auth/start", { email })).status === 429);
const code = await lastCode(email);
check("code reached the mail log", !!code);

const wrong = code === "000000" ? "111111" : "000000";
let last;
for (let i = 0; i < 5; i++) last = await call("POST", "/auth/verify", { email, code: wrong }, undefined, "198.51.100.7");
check("5 wrong codes lock the code", last.status === 429, last.data?.error);
// Probe from another network so the per-network limiter cannot be what refuses it.
check("right code refused after lock", (await call("POST", "/auth/verify", { email, code }, undefined, "198.51.100.8")).status === 429);

// A fresh code works once.
const email2 = `u${Date.now()}@example.com`;
await call("POST", "/auth/start", { email: email2 });
const code2 = await lastCode(email2);
const signed = await call("POST", "/auth/verify", { email: email2, code: code2, device: "e2e" }, undefined, "198.51.100.2");
const token = signed.data?.token;
check("right code gives a token", signed.status === 200 && typeof token === "string" && token.length >= 40);
check("code works only once", (await call("POST", "/auth/verify", { email: email2, code: code2 }, undefined, "198.51.100.2")).status === 400);

check("fake token refused by /me", (await call("GET", "/me", undefined, "x".repeat(43))).status === 401);
check("fake token refused by /polish", (await call("POST", "/polish", { text: "Hi" }, "x".repeat(43))).status === 401);
// Exercise the actual production config without contacting Google.
const mobileLanguages = await call("GET", "/v1/mobile/languages");
check("production mobile language gate is on",
  mobileLanguages.status === 200 && mobileLanguages.data?.languages.some(item => item.language === "vi"));
check("production mobile translation reaches validation",
  (await call("POST", "/v1/mobile/translate", { items: [] })).status === 400);
check("production mobile translation preflight is on",
  (await fetch(BASE + "/v1/mobile/translate", { method: "OPTIONS" })).status === 200);
check("production mobile polish stays off including preflight",
  (await call("POST", "/v1/mobile/polish", { text: "Hi" }, token)).status === 404 &&
  (await fetch(BASE + "/v1/mobile/polish", { method: "OPTIONS" })).status === 404);
const me = await call("GET", "/me", undefined, token);
check("new account has 30 trial calls", me.data?.trial_left === 30 && me.data?.plan === "free", JSON.stringify(me.data));

const callsBefore = (await (await fetch(`http://127.0.0.1:${process.env.MOCK_PORT || 8799}/calls`)).json()).calls;
check("too long text refused", (await call("POST", "/polish", { text: "a".repeat(1001), tone: "fix" }, token)).status === 413);
const callsAfter = (await (await fetch(`http://127.0.0.1:${process.env.MOCK_PORT || 8799}/calls`)).json()).calls;
check("too long text never reaches Anthropic", callsBefore === callsAfter);
const english = await fetch(BASE + "/polish", {
  method: "POST",
  headers: { "content-type": "application/json", "accept-language": "en", authorization: `Bearer ${token}` },
  body: JSON.stringify({ text: "a".repeat(1001), ui: "en" }),
}).then((r) => r.json());
check("errors follow the app language", english.error === "The text is longer than 1000 characters.", english.error);
const unsigned = await fetch(BASE + "/me", { headers: { "accept-language": "en" } }).then((r) => r.json());
check("sign-in errors follow the app language", unsigned.error === "Not signed in.", unsigned.error);

const polished = await call("POST", "/polish", { text: "I very like it", tone: "fix", lang: "en", ui: "vi" }, token);
check("polish answers", polished.status === 200 && polished.data?.text === "I like it very much.", JSON.stringify(polished.data));
check("polish counts the trial", polished.data?.remaining === 29);
const rewrite = await call("POST", "/polish", { text: "send to me report", tone: "professional", lang: "en", ui: "vi" }, token);
check("rewrite has no changes list", rewrite.status === 200 && rewrite.data?.changes?.length === 0);

// Spend the trial (the rate limit allows 10 a minute; the trial is the limit here).
const out = await call("POST", "/polish", { text: "x", tone: "fix" }, token);
check("third call in a minute still fine", out.status === 200, String(out.status));
const long = await call("POST", "/polish", { text: "word ".repeat(81).trim(), tone: "fix" }, token);
check("text over 400 characters costs 2 calls", long.status === 200 && long.data?.weight === 2 && long.data?.remaining === 25, JSON.stringify(long.data));

// Payment: checkout makes a pending order, a signed webhook makes the user Pro once.
const pay = await call("POST", "/billing/checkout", { plan: "month" }, token);
check("checkout gives a PayOS link", pay.status === 200 && pay.data?.url?.startsWith("https://pay.payos.vn/"), JSON.stringify(pay.data));
const data = {
  orderCode: pay.data?.orderCode,
  amount: 39000,
  description: "SW" + String(pay.data?.orderCode).slice(-7),
  accountNumber: "12345678",
  reference: "TF230204212323",
  transactionDateTime: "2026-10-18 18:25:00",
  currency: "VND",
  paymentLinkId: "124c33293c43417ab7879e14c8d9eb18",
  code: "00",
  desc: "Thành công",
  counterAccountBankId: "",
  counterAccountBankName: "",
  counterAccountName: null,
  counterAccountNumber: null,
  virtualAccountName: null,
  virtualAccountNumber: null,
};
const hook = (body) => call("POST", "/billing/webhook", body);
check("webhook with a bad signature refused", (await hook({ code: "00", desc: "success", success: true, data, signature: "0".repeat(64) })).status === 401);
check("tampered amount fails the signature", (await hook({ code: "00", success: true, data: { ...data, amount: 1 }, signature: sign(data) })).status === 401);
check("signed webhook accepted", (await hook({ code: "00", desc: "success", success: true, data, signature: sign(data) })).status === 200);
const pro = await call("GET", "/me", undefined, token);
check("user is Pro after payment", pro.data?.plan === "pro" && pro.data?.remaining === 3000 - 5 && pro.data?.daily_left === 200 - 5, JSON.stringify(pro.data));
const until = pro.data?.pro_until;
check("same webhook again accepted", (await hook({ code: "00", desc: "success", success: true, data, signature: sign(data) })).status === 200);
const again = await call("GET", "/me", undefined, token);
check("second webhook does not extend again", again.data?.pro_until === until, `${until} vs ${again.data?.pro_until}`);
const unknown = { ...data, orderCode: 123 };
check("PayOS test call for an unknown order acknowledged", (await hook({ code: "00", success: true, data: unknown, signature: sign(unknown) })).status === 200);

// Top-up: 1,000 more calls this month, the end date stays.
const top = await call("POST", "/billing/checkout", { plan: "topup" }, token);
check("Pro can buy 1,000 more calls", top.status === 200, JSON.stringify(top.data));
const topData = { ...data, orderCode: top.data?.orderCode, amount: 15000, description: "SW" + String(top.data?.orderCode).slice(-7) };
check("top-up webhook accepted", (await hook({ code: "00", desc: "success", success: true, data: topData, signature: sign(topData) })).status === 200);
const topped = await call("GET", "/me", undefined, token);
check(
  "top-up adds 1,000 calls and keeps the end date",
  topped.data?.monthly_limit === 4000 && topped.data?.remaining === 4000 - 5 && topped.data?.pro_until === until,
  JSON.stringify(topped.data),
);

// Daily cap, then 3 days of grace with 20 calls a day.
if (process.env.PERSIST) {
  const today = new Date().toISOString().slice(0, 10);
  const mine = `user_id = (SELECT id FROM users WHERE email = '${email2}') AND day = '${today}'`;
  sql(`UPDATE usage_daily SET calls = 200 WHERE ${mine}`);
  const before = await mockCalls();
  const capped = await call("POST", "/polish", { text: "Hi", tone: "fix" }, token);
  check("200 calls a day gives 429", capped.status === 429, capped.data?.error);
  check("daily cap never reaches Anthropic", before === (await mockCalls()));
  sql(`UPDATE users SET pro_until = ${Date.now() - DAY} WHERE email = '${email2}'`);
  const grace = await call("GET", "/me", undefined, token);
  check(
    "ended Pro is in grace",
    grace.data?.plan === "free" && !!grace.data?.grace_until && grace.data?.daily_limit === 20 && grace.data?.remaining === 0,
    JSON.stringify(grace.data),
  );
  sql(`UPDATE usage_daily SET calls = 19 WHERE ${mine}`);
  check("grace still polishes", (await call("POST", "/polish", { text: "Hi", tone: "fix" }, token)).status === 200);
  const stop = await call("POST", "/polish", { text: "Hi", tone: "fix" }, token);
  check("grace stops at 20 a day with 402", stop.status === 402, stop.data?.error);
  check("no top-up without running Pro", (await call("POST", "/billing/checkout", { plan: "topup" }, token)).status === 400);
}

// No trial left: 402 before Anthropic is called. The trial is emptied in the local D1 directly.
if (process.env.PERSIST) {
  const email3 = `v${Date.now()}@example.com`;
  await call("POST", "/auth/start", { email: email3 });
  const token3 = (await call("POST", "/auth/verify", { email: email3, code: await lastCode(email3) }, undefined, "198.51.100.3")).data?.token;
  execSync(
    `npx wrangler d1 execute quick-translate-stats --local --persist-to "${process.env.PERSIST}" --command "UPDATE users SET trial_left = 0 WHERE email = '${email3}'"`,
    { stdio: "ignore" },
  );
  const before = (await (await fetch(`http://127.0.0.1:${process.env.MOCK_PORT || 8799}/calls`)).json()).calls;
  const empty = await call("POST", "/polish", { text: "Hi there", tone: "polite" }, token3);
  const after = (await (await fetch(`http://127.0.0.1:${process.env.MOCK_PORT || 8799}/calls`)).json()).calls;
  check("no trial left gives 402", empty.status === 402, empty.data?.error);
  check("402 never reaches Anthropic", before === after);
  globalThis.token3 = token3;
}

// Four devices at most: signing in on a fifth signs out the one used longest ago.
// The code is put in D1 directly (sign-in codes are limited to 5 a minute).
if (process.env.PERSIST) {
  const email5 = `w${Date.now()}@example.com`;
  const hash = createHash("sha256").update(`${email5}:123456`).digest("hex");
  sql(
    `INSERT INTO users (email, trial_left, created_at) VALUES ('${email5}', 30, 1); ` +
      `INSERT INTO sessions (token_hash, user_id, device, created_at, last_seen) SELECT 'old-a', id, 'a', 1, 1000 FROM users WHERE email = '${email5}'; ` +
      `INSERT INTO sessions (token_hash, user_id, device, created_at, last_seen) SELECT 'old-b', id, 'b', 1, 2000 FROM users WHERE email = '${email5}'; ` +
      `INSERT INTO sessions (token_hash, user_id, device, created_at, last_seen) SELECT 'old-c', id, 'c', 1, 3000 FROM users WHERE email = '${email5}'; ` +
      `INSERT INTO sessions (token_hash, user_id, device, created_at, last_seen) SELECT 'old-d', id, 'd', 1, 4000 FROM users WHERE email = '${email5}'; ` +
      `INSERT INTO otps (email, code_hash, expires_at, attempts, sent_at) VALUES ('${email5}', '${hash}', ${Date.now() + 600000}, 0, ${Date.now()})`,
  );
  const fifth = await call("POST", "/auth/verify", { email: email5, code: "123456", device: "e2e" }, undefined, "198.51.100.4");
  check("fifth device signs out the oldest", fifth.status === 200 && fifth.data?.signed_out === 1, JSON.stringify(fifth.data));
  check("fifth device is signed in", (await call("GET", "/me", undefined, fifth.data?.token)).data?.max_devices === 4);
  globalThis.token5 = fifth.data?.token;
  globalThis.email5 = email5;
}

// Promo code: 3 days of Pro, once per account.
// Uses the account whose trial was emptied above (a sixth sign-in code would hit the 5-a-minute limit).
if (process.env.PERSIST) {
  const token4 = globalThis.token3;
  check("promo needs sign-in", (await call("POST", "/redeem", { code: "swipelate2026" })).status === 401);
  check("wrong promo refused", (await call("POST", "/redeem", { code: "nope" }, token4)).status === 400);
  const promo = await call("POST", "/redeem", { code: " SwipeLate2026 " }, token4);
  const days = (Date.parse(promo.data?.pro_until) - Date.now()) / 86400000;
  check("promo gives 3 days of Pro", promo.status === 200 && promo.data?.plan === "pro" && days > 2.99 && days <= 3, JSON.stringify(promo.data));
  check("promo works once per account", (await call("POST", "/redeem", { code: "swipelate2026" }, token4)).status === 409);
  const used = await call("POST", "/polish", { text: "send to me report", tone: "polite", lang: "en" }, token4);
  check("promo Pro can polish", used.status === 200 && used.data?.remaining === 2999, JSON.stringify(used.data));
}

// Contact form: stored for the admin page; bots get "ok" and nothing is stored.
const contactMessage = { topic: "bug", name: "Lan", email: "Lan@Example.com", message: "Popup không hiện trong Word <script>", version: "0.1.32", elapsed: 8000 };
check("contact: honeypot answered ok", (await call("POST", "/contact", { ...contactMessage, website: "x" })).status === 200);
check("contact: message accepted", (await call("POST", "/contact", contactMessage)).status === 200);
check("contact: second message accepted", (await call("POST", "/contact", { ...contactMessage, topic: "question", email: "" })).status === 200);
check("contact: fourth message in a minute refused", (await call("POST", "/contact", contactMessage)).status === 429);

// Telemetry must work against schema.sql on a fresh local D1.
const pingId = "e2e-telemetry-device";
const pingBody = { kind: "app", id: pingId, version: "0.1.43", os: "windows" };
check("ping rejects invalid IDs", (await call("POST", "/ping", { ...pingBody, id: "bad" })).status === 400);
check("ping inserts a new app visitor", (await call("POST", "/ping", pingBody)).status === 200);
check("ping accepts duplicates", (await call("POST", "/ping", pingBody)).status === 200);
check("ping inserts a web visitor", (await call("POST", "/ping", { kind: "web", id: "e2e-web-visitor" })).status === 200);
check("visitors require admin", (await call("GET", "/admin/visitors")).status === 401);
check("mark mine requires admin", (await call("POST", "/admin/mine", { id: pingId, mine: true })).status === 401);

// Admin: PIN, then every admin route needs the session.
{
  check("contact list needs admin", (await call("GET", "/admin/contact")).status === 401);
  check("stats need admin", (await call("GET", "/stats?days=7")).status === 401);
  check("admin overview needs admin", (await call("GET", "/admin/overview")).status === 401);
  check("user token is not admin", (await call("GET", "/admin/promos", undefined, token)).status === 401);
  check("wrong PIN refused", (await call("POST", "/admin/login", { pin: "123456" })).status === 401);
  const signin = await call("POST", "/admin/login", { pin: process.env.ADMIN_PIN || "local-test-pin" });
  const adminToken = signin.data?.token;
  check("right PIN gives an admin session", signin.status === 200 && !!adminToken);
  check("stats open with admin", (await call("GET", "/stats?days=7", undefined, adminToken)).status === 200);
  const telemetry = await call("GET", "/stats?days=7", undefined, adminToken);
  check("stats count unique app and web pings", telemetry.status === 200 &&
    telemetry.data?.totals?.find(row => row.kind === "app")?.total === 1 &&
    telemetry.data?.totals?.find(row => row.kind === "web")?.total === 1);
  check("stats include version and OS", telemetry.data?.versions?.some(row => row.version === "0.1.43" && row.n === 1) &&
    telemetry.data?.systems?.some(row => row.os === "windows" && row.n === 1));
  const visitors = await call("GET", "/admin/visitors?kind=app", undefined, adminToken);
  check("visitors read fresh schema and deduplicate", visitors.status === 200 && visitors.data?.visitors?.length === 1 &&
    visitors.data.visitors[0].id === pingId && visitors.data.visitors[0].name === "" && visitors.data.visitors[0].mine === 0);
  check("mine rejects invalid ID", (await call("POST", "/admin/mine", { id: "bad", mine: true }, adminToken)).status === 400);
  check("mark own device", (await call("POST", "/admin/mine", { id: pingId, mine: true }, adminToken)).status === 200);
  check("owner ping accepted", (await call("POST", "/ping", pingBody)).status === 200);
  const ownStats = await call("GET", "/stats", undefined, adminToken);
  check("owner removed from past and future counts", ownStats.status === 200 &&
    !ownStats.data?.totals?.some(row => row.kind === "app"));
  const ownVisitors = await call("GET", "/admin/visitors?kind=app", undefined, adminToken);
  check("owner still visible and marked", ownVisitors.status === 200 && ownVisitors.data?.visitors?.[0]?.mine === 1);
  check("unmark own device", (await call("POST", "/admin/mine", { id: pingId, mine: false }, adminToken)).status === 200);
  check("unmarked device pings again", (await call("POST", "/ping", pingBody)).status === 200);
  const restored = await call("GET", "/stats", undefined, adminToken);
  check("unmarked device counted again", restored.status === 200 &&
    restored.data?.totals?.find(row => row.kind === "app")?.total === 1);
  const o = await call("GET", "/admin/overview", undefined, adminToken);
  check("overview counts AI calls", o.status === 200 && o.data?.month_calls >= 4 && o.data?.pro >= 1, JSON.stringify(o.data));
  const logs = await call("GET", "/admin/polish-logs", undefined, adminToken);
  check("AI log keeps token metadata only", logs.data?.logs?.length > 0 && logs.data.logs.every((l) =>
    l.input_tokens > 0 && !('input' in l) && !('source' in l) && !('output' in l)), JSON.stringify(logs.data).slice(0, 200));
  const contentSearch = await call("GET", "/admin/polish-logs?q=very", undefined, adminToken);
  check("AI log does not search user content", contentSearch.data?.logs?.length === 0);
  const later = Date.now() + 86400000;
  check("save a promo that starts tomorrow", (await call("POST", "/admin/promos", { code: "Later2026", days: 7, starts_at: later }, adminToken)).status === 200);
  check("bad promo dates refused", (await call("POST", "/admin/promos", { code: "bad2026", days: 1, starts_at: later, expires_at: later - 1 }, adminToken)).status === 400);
  const promos = await call("GET", "/admin/promos", undefined, adminToken);
  const seeded = promos.data?.promos?.find((p) => p.code === "swipelate2026");
  check("promo list counts who used it", seeded?.redeemers === 1, JSON.stringify(seeded));
  const who = await call("GET", "/admin/redemptions?code=swipelate2026", undefined, adminToken);
  check("redemptions list the account", who.data?.redemptions?.length === 1 && who.data.redemptions[0].email.endsWith("@example.com"));
  check("promo not started yet refused", (await call("POST", "/redeem", { code: "later2026" }, token)).status === 400);
  await call("POST", "/admin/promos", { code: "later2026", days: 7, active: false }, adminToken);
  check("switched-off promo refused", (await call("POST", "/redeem", { code: "later2026" }, token)).status === 400);
  const inbox = await call("GET", "/admin/contact", undefined, adminToken);
  const got = inbox.data?.messages ?? [];
  check("contact: only the two real messages stored", got.length === 2, JSON.stringify(got).slice(0, 300));
  check("contact: text kept as sent, email lower case", got[1]?.message === contactMessage.message && got[1]?.email === "lan@example.com" && got[1]?.topic === "bug");
  check("overview counts new messages", (await call("GET", "/admin/overview", undefined, adminToken)).data?.contact_new === 2);
  check("contact: mark done", (await call("POST", "/admin/contact", { id: got[1]?.id, status: "done" }, adminToken)).status === 200);
  check("contact: bad status refused", (await call("POST", "/admin/contact", { id: got[1]?.id, status: "deleted" }, adminToken)).status === 400);
  const open = await call("GET", "/admin/contact?status=new", undefined, adminToken);
  check("contact: filter by status", open.data?.messages?.length === 1 && open.data.messages[0].topic === "question");
  // Feature switches: off makes Trau chuốt free for every signed-in account.
  const pub = await call("GET", "/features");
  check("anyone can read the feature switches", pub.status === 200 && pub.data?.pro_only?.polish === true && pub.data?.pro_only?.live === false, JSON.stringify(pub.data));
  check("feature switches need admin", (await call("POST", "/admin/features", { name: "live", pro_only: true })).status === 401);
  check("unknown feature refused", (await call("POST", "/admin/features", { name: "nope", pro_only: true }, adminToken)).status === 400);
  const saved = await call("POST", "/admin/features", { name: "live", pro_only: true }, adminToken);
  check("admin turns Pro on for live", saved.data?.features?.find((f) => f.name === "live")?.pro_only === 1, JSON.stringify(saved.data));
  check("app sees live needs Pro", (await call("GET", "/features")).data?.pro_only?.live === true);
  if (process.env.PERSIST && globalThis.token5) {
    sql(`UPDATE users SET trial_left = 0 WHERE email = '${globalThis.email5}'`);
    check("no trial and Pro needed gives 402", (await call("POST", "/polish", { text: "Hi", tone: "fix" }, globalThis.token5)).status === 402);
    await call("POST", "/admin/features", { name: "polish", pro_only: false }, adminToken);
    const free = await call("POST", "/polish", { text: "Hi", tone: "fix" }, globalThis.token5);
    check("free Trau chuốt works without trial or Pro", free.status === 200 && free.data?.remaining === 2999, JSON.stringify(free.data));
    const me5 = await call("GET", "/me", undefined, globalThis.token5);
    check("free Trau chuốt spends no trial", me5.data?.trial_left === 0 && me5.data?.pro_only?.polish === false, JSON.stringify(me5.data));
    await call("POST", "/admin/features", { name: "polish", pro_only: true }, adminToken);
  }
  check("admin logout", (await call("POST", "/admin/logout", {}, adminToken)).status === 200);
  check("admin session gone after logout", (await call("GET", "/admin/overview", undefined, adminToken)).status === 401);
}

check("logout", (await call("POST", "/auth/logout", {}, token)).status === 200);
check("token refused after logout", (await call("GET", "/me", undefined, token)).status === 401);

console.log(failed ? `${failed} FAILED` : "ALL OK");
process.exit(failed ? 1 : 0);
