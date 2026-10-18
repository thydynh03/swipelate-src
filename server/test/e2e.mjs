// End-to-end checks of accounts, /polish and the PayOS webhook against
// `wrangler dev` with a local D1 and test/mock.mjs. See server/README.md.
//   BASE      worker address (default http://127.0.0.1:8787)
//   MAIL_LOG  file holding wrangler dev's output, where MAIL_PROVIDER=log prints the codes
//   CHECKSUM  the PAYOS_CHECKSUM_KEY given to wrangler dev
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { execSync } from "node:child_process";
import { signedText, extend } from "../src/billing.js";
import { parseAnswer, validate } from "../src/polish.js";
import * as contactForm from "../src/contact.js";

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const CHECKSUM = process.env.CHECKSUM || "test-checksum";
let failed = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  (${extra})` : ""}`);
  if (!ok) failed += 1;
};
const call = async (method, path, body, token) => {
  const response = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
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

const email = `t${Date.now()}@example.com`;
check("bad email refused", (await call("POST", "/auth/start", { email: "nope" })).status === 400);
check("start sends a code", (await call("POST", "/auth/start", { email })).status === 200);
check("second start within a minute refused", (await call("POST", "/auth/start", { email })).status === 429);
const code = await lastCode(email);
check("code reached the mail log", !!code);

const wrong = code === "000000" ? "111111" : "000000";
let last;
for (let i = 0; i < 5; i++) last = await call("POST", "/auth/verify", { email, code: wrong });
check("5 wrong codes lock the code", last.status === 429, last.data?.error);
check("right code refused after lock", (await call("POST", "/auth/verify", { email, code })).status === 429);

// A fresh code works once.
const email2 = `u${Date.now()}@example.com`;
await call("POST", "/auth/start", { email: email2 });
const code2 = await lastCode(email2);
const signed = await call("POST", "/auth/verify", { email: email2, code: code2, device: "e2e" });
const token = signed.data?.token;
check("right code gives a token", signed.status === 200 && typeof token === "string" && token.length >= 40);
check("code works only once", (await call("POST", "/auth/verify", { email: email2, code: code2 })).status === 400);

check("fake token refused by /me", (await call("GET", "/me", undefined, "x".repeat(43))).status === 401);
check("fake token refused by /polish", (await call("POST", "/polish", { text: "Hi" }, "x".repeat(43))).status === 401);
const me = await call("GET", "/me", undefined, token);
check("new account has 30 trial calls", me.data?.trial_left === 30 && me.data?.plan === "free", JSON.stringify(me.data));

const callsBefore = (await (await fetch(`http://127.0.0.1:${process.env.MOCK_PORT || 8799}/calls`)).json()).calls;
check("too long text refused", (await call("POST", "/polish", { text: "a".repeat(1001), tone: "fix" }, token)).status === 413);
const callsAfter = (await (await fetch(`http://127.0.0.1:${process.env.MOCK_PORT || 8799}/calls`)).json()).calls;
check("too long text never reaches Anthropic", callsBefore === callsAfter);

const polished = await call("POST", "/polish", { text: "I very like it", tone: "fix", lang: "en", ui: "vi" }, token);
check("polish answers", polished.status === 200 && polished.data?.text === "I like it very much.", JSON.stringify(polished.data));
check("polish counts the trial", polished.data?.remaining === 29);
const rewrite = await call("POST", "/polish", { text: "send to me report", tone: "professional", lang: "en", ui: "vi" }, token);
check("rewrite has no changes list", rewrite.status === 200 && rewrite.data?.changes?.length === 0);

// Spend the trial (the rate limit allows 10 a minute; the trial is the limit here).
const out = await call("POST", "/polish", { text: "x", tone: "fix" }, token);
check("third call in a minute still fine", out.status === 200, String(out.status));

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
check("user is Pro after payment", pro.data?.plan === "pro" && pro.data?.remaining === 3000 - 3, JSON.stringify(pro.data));
const until = pro.data?.pro_until;
check("same webhook again accepted", (await hook({ code: "00", desc: "success", success: true, data, signature: sign(data) })).status === 200);
const again = await call("GET", "/me", undefined, token);
check("second webhook does not extend again", again.data?.pro_until === until, `${until} vs ${again.data?.pro_until}`);
const unknown = { ...data, orderCode: 123 };
check("PayOS test call for an unknown order acknowledged", (await hook({ code: "00", success: true, data: unknown, signature: sign(unknown) })).status === 200);

// No trial left: 402 before Anthropic is called. The trial is emptied in the local D1 directly.
if (process.env.PERSIST) {
  const email3 = `v${Date.now()}@example.com`;
  await call("POST", "/auth/start", { email: email3 });
  const token3 = (await call("POST", "/auth/verify", { email: email3, code: await lastCode(email3) })).data?.token;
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
  const o = await call("GET", "/admin/overview", undefined, adminToken);
  check("overview counts AI calls", o.status === 200 && o.data?.month_calls >= 4 && o.data?.pro >= 1, JSON.stringify(o.data));
  const logs = await call("GET", "/admin/polish-logs?q=very", undefined, adminToken);
  check("AI log keeps what was sent and written", logs.data?.logs?.some((l) => l.input === "I very like it" && l.output === "I like it very much."), JSON.stringify(logs.data).slice(0, 200));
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
  check("admin logout", (await call("POST", "/admin/logout", {}, adminToken)).status === 200);
  check("admin session gone after logout", (await call("GET", "/admin/overview", undefined, adminToken)).status === 401);
}

check("logout", (await call("POST", "/auth/logout", {}, token)).status === 200);
check("token refused after logout", (await call("GET", "/me", undefined, token)).status === 401);

console.log(failed ? `${failed} FAILED` : "ALL OK");
process.exit(failed ? 1 : 0);
