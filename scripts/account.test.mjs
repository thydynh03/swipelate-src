import assert from "node:assert/strict";
import test from "node:test";
import { act, component, t, mount, type, enter } from "./ui-test-helpers.mjs";
const Account = (await component("Account")).default;
const DEFAULT_PLANS = {
  plans: {
    month: { amount: 39000, months: 1 },
    year: { amount: 390000, months: 12 },
    topup: { amount: 15000, months: 0 },
  },
  editable: true,
};

test("email and OTP Enter obey validation and busy guard; changing email clears errors and code", async () => {
  const calls = [];
  globalThis.invokeMock = async (name) => {
    if (name === "account_plans") return DEFAULT_PLANS;
    calls.push(name);
    if (name === "account_verify") throw new Error("Invalid code");
  };
  const view = await mount(Account, { config: { account_email: "" }, t });
  const email = view.container.querySelector("input");
  await enter(email); assert.equal(calls.length, 0);
  await type(email, "fake@example.test"); await enter(email);
  assert.deepEqual(calls, ["account_start"]);
  const otp = view.container.querySelector('input[inputmode="numeric"]');
  await type(otp, "123"); await enter(otp); assert.equal(calls.length, 1);
  await type(otp, "123456"); await enter(otp);
  assert.equal(calls[1], "account_verify"); assert.match(view.container.textContent, /Invalid code/);
  await act(async () => view.container.querySelector("button.link").click());
  assert.equal(view.container.querySelector(".error"), null);
  await enter(email);
  assert.equal(view.container.querySelector('input[inputmode="numeric"]').value, "");
  await view.close();
});

test("invalid and empty account dates never render Invalid Date", async () => {
  globalThis.invokeMock = async () => ({ plan: "pro", pro_until: "", resets_at: "bad", remaining: 1, monthly_limit: 2 });
  const view = await mount(Account, { config: { account_email: "fake@example.test", app_language: "en" }, t });
  assert.doesNotMatch(view.container.textContent, /Invalid Date/);
  assert.doesNotMatch(view.container.textContent, /account_until|account_resets/);
  await view.close();
});

test("repeated Enter cannot send or verify twice while a request is pending", async () => {
  const calls = [];
  let finish;
  globalThis.invokeMock = (name) => {
    if (name === "account_plans") return Promise.resolve(DEFAULT_PLANS);
    calls.push(name);
    return new Promise((resolve) => { finish = resolve; });
  };
  const view = await mount(Account, { config: { account_email: "" }, t });
  const email = view.container.querySelector("input");
  await type(email, "fake@example.test");
  await enter(email);
  await enter(email);
  assert.deepEqual(calls, ["account_start"]);
  await act(async () => finish());
  const otp = view.container.querySelector('input[inputmode="numeric"]');
  await type(otp, "123456");
  await enter(otp);
  await enter(otp);
  assert.deepEqual(calls, ["account_start", "account_verify"]);
  assert.equal(view.container.querySelector("button.link").disabled, true);
  await act(async () => finish({ signed_out: 0 }));
  assert.equal(view.container.querySelector('input[inputmode="numeric"]'), null);
  await view.close();
});

test("invalid grace dates are hidden and valid Pro dates remain visible", async () => {
  globalThis.invokeMock = async () => ({ plan: "free", grace_until: "bad", remaining: 1, monthly_limit: 2 });
  const props = { config: { account_email: "fake@example.test", app_language: "en" }, t };
  const grace = await mount(Account, props);
  assert.doesNotMatch(grace.container.textContent, /Invalid Date|account_grace_until/);
  await grace.close();
  globalThis.invokeMock = async () => ({ plan: "pro", pro_until: "2026-12-20T12:00:00Z", remaining: 1, monthly_limit: 2 });
  const pro = await mount(Account, props);
  assert.match(pro.container.textContent, /account_until/);
  const expectedDate = new Date("2026-12-20T12:00:00Z").toLocaleDateString("en-US");
  assert.ok(pro.container.textContent.includes(expectedDate), `expected ${expectedDate}`);
  await pro.close();
});

test("in-flight refresh cannot restore account state after logout", async () => {
  let resolveMe;
  globalThis.invokeMock = (name) => {
    if (name === "account_me") return new Promise((resolve) => { resolveMe = resolve; });
    if (name === "account_logout") return Promise.resolve();
    return Promise.resolve();
  };
  const view = await mount(Account, { config: { account_email: "fake@example.test", app_language: "en" }, t });
  const signOutBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent === "account_sign_out");
  assert.ok(signOutBtn);
  await act(async () => { signOutBtn.click(); });
  // Stale account_me resolves after logout started -> must be ignored.
  await act(async () => {
    resolveMe({ plan: "pro", pro_until: "2026-12-20T12:00:00Z", remaining: 10, monthly_limit: 3000 });
  });
  assert.doesNotMatch(view.container.textContent, /3,000/);
  await view.close();
});
