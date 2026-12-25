import assert from "node:assert/strict";
import test from "node:test";
import { getStrings } from "../src/i18n.ts";
import { act, component, mount } from "./ui-test-helpers.mjs";

const Account = (await component("Account")).default;

const CUSTOM_PLANS = {
  plans: {
    month: { amount: 59000, months: 2 },
    year: { amount: 490000, months: 12 },
    topup: { amount: 25000, months: 0, credits: 1000 },
  },
  editable: true,
};

const HARDCODED_RE = /39[.,]000|390[.,]000|15[.,]000/;

test("Account displays dynamic VI & EN prices and durations after admin change (signed-out & signed-in)", async () => {
  for (const [lang, expected] of [
    [
      "vi",
      {
        proLine: "59.000 đ/2 tháng hoặc 490.000 đ/1 năm",
        upgrade: "59.000 đ/2 tháng hoặc 490.000 đ/1 năm",
        monthBtn: "2 tháng · 59.000 đ",
        yearBtn: "1 năm · 490.000 đ",
        topupBtn: "Thêm 1.000 lượt · 25.000 đ",
      },
    ],
    [
      "en",
      {
        proLine: "59,000 VND/2 months or 490,000 VND/1 year",
        upgrade: "59,000 VND/2 months or 490,000 VND/1 year",
        monthBtn: "2 months · 59,000 VND",
        yearBtn: "1 year · 490,000 VND",
        topupBtn: "1,000 more · 25,000 VND",
      },
    ],
  ]) {
    globalThis.invokeMock = async (name) => {
      if (name === "account_plans") return CUSTOM_PLANS;
      if (name === "account_me") return { email: "u@example.test", plan: "free", trial_left: 10, remaining: 10, monthly_limit: 0 };
      if (name === "account_my_payments") return { payments: [], refunds: [] };
      return null;
    };

    const signedOut = await mount(Account, {
      config: { account_email: "", app_language: lang },
      t: getStrings(lang),
    });
    assert.ok(signedOut.container.textContent.includes(expected.proLine), `${lang} signed-out proLine`);
    assert.doesNotMatch(signedOut.container.textContent, HARDCODED_RE);
    await signedOut.close();

    const freeSignedIn = await mount(Account, {
      config: { account_email: "u@example.test", app_language: lang },
      t: getStrings(lang),
    });
    assert.ok(freeSignedIn.container.textContent.includes(expected.upgrade), `${lang} upgrade hint`);
    assert.ok(freeSignedIn.container.textContent.includes(expected.monthBtn), `${lang} month button`);
    assert.ok(freeSignedIn.container.textContent.includes(expected.yearBtn), `${lang} year button`);
    assert.doesNotMatch(freeSignedIn.container.textContent, HARDCODED_RE);
    await freeSignedIn.close();

    globalThis.invokeMock = async (name) => {
      if (name === "account_plans") {
        return {
          plans: {
            month: { amount: 59000, months: 2 },
            year: { amount: 280000, months: 6 },
            topup: { amount: 25000, months: 0, credits: 1000 },
          },
          editable: true,
        };
      }
      if (name === "account_me") {
        return {
          email: "u@example.test",
          plan: "pro",
          pro_until: "2027-01-01T00:00:00Z",
          remaining: 2500,
          monthly_limit: 3000,
        };
      }
      if (name === "account_my_payments") return { payments: [], refunds: [] };
      return null;
    };
    const proSignedIn = await mount(Account, {
      config: { account_email: "u@example.test", app_language: lang },
      t: getStrings(lang),
    });
    const customDuration = lang === "vi" ? "6 tháng · 280.000 đ" : "6 months · 280,000 VND";
    assert.ok(proSignedIn.container.textContent.includes(customDuration), `${lang} non-12 month duration`);
    assert.ok(proSignedIn.container.textContent.includes(expected.topupBtn), `${lang} topup button`);
    await proSignedIn.close();
  }
});

test("Account never displays hardcoded fallback prices while loading or when catalogue fails, and disables buy buttons with Retry", async () => {
  for (const [lang, texts] of [
    ["vi", { loading: "Đang tải bảng giá…", error: "Không tải được bảng giá", retry: "Thử lại", btn: "2 tháng · 59.000 đ" }],
    ["en", { loading: "Loading pricing…", error: "Unable to load pricing", retry: "Retry", btn: "2 months · 59,000 VND" }],
  ]) {
    let resolvePlans;
    let shouldFail = false;
    globalThis.invokeMock = (name) => {
      if (name === "account_plans") {
        if (shouldFail) return Promise.reject(new Error("network down"));
        if (resolvePlans) return new Promise((resolve) => { resolvePlans = resolve; });
        return Promise.resolve(CUSTOM_PLANS);
      }
      if (name === "account_me") {
        return Promise.resolve({
          email: "u@example.test",
          plan: "pro",
          pro_until: "2027-01-01T00:00:00Z",
          remaining: 100,
          monthly_limit: 3000,
        });
      }
      if (name === "account_my_payments") return Promise.resolve({ payments: [], refunds: [] });
      return Promise.resolve(null);
    };

    // Pending loading state
    resolvePlans = true;
    let finishPending;
    globalThis.invokeMock = (name) => {
      if (name === "account_plans") {
        return new Promise((resolve) => { finishPending = resolve; });
      }
      if (name === "account_me") {
        return Promise.resolve({
          email: "u@example.test",
          plan: "pro",
          pro_until: "2027-01-01T00:00:00Z",
          remaining: 100,
          monthly_limit: 3000,
        });
      }
      if (name === "account_my_payments") return Promise.resolve({ payments: [], refunds: [] });
      return Promise.resolve(null);
    };

    const view = await mount(Account, {
      config: { account_email: "u@example.test", app_language: lang },
      t: getStrings(lang),
    });

    assert.ok(view.container.textContent.includes(texts.loading), `${lang} loading indicator`);
    assert.doesNotMatch(view.container.textContent, HARDCODED_RE);
    const buyButtonsWhileLoading = [...view.container.querySelectorAll(".account-actions button")].slice(0, 3);
    assert.equal(buyButtonsWhileLoading.length, 3);
    assert.ok(buyButtonsWhileLoading.every((btn) => btn.disabled), `${lang} buy buttons disabled while loading`);

    // Resolve with error (invalid/rejected) -> error state + Retry button, still disabled & no hardcoded prices
    shouldFail = true;
    globalThis.invokeMock = (name) => {
      if (name === "account_plans") return shouldFail ? Promise.reject(new Error("offline")) : Promise.resolve(CUSTOM_PLANS);
      if (name === "account_me") {
        return Promise.resolve({
          email: "u@example.test",
          plan: "pro",
          pro_until: "2027-01-01T00:00:00Z",
          remaining: 100,
          monthly_limit: 3000,
        });
      }
      if (name === "account_my_payments") return Promise.resolve({ payments: [], refunds: [] });
      return Promise.resolve(null);
    };

    await act(async () => finishPending(null));
    assert.ok(view.container.textContent.includes(texts.error), `${lang} error message`);
    assert.doesNotMatch(view.container.textContent, HARDCODED_RE);
    const buyButtonsOnError = [...view.container.querySelectorAll(".account-actions button")].slice(0, 3);
    assert.ok(buyButtonsOnError.every((btn) => btn.disabled), `${lang} buy buttons disabled on error`);

    const retryBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent === texts.retry);
    assert.ok(retryBtn, `${lang} retry button rendered`);

    // Retry succeeds -> live prices appear and buy buttons become enabled
    shouldFail = false;
    await act(async () => retryBtn.click());
    assert.ok(view.container.textContent.includes(texts.btn), `${lang} live button text after retry`);
    const buyButtonsAfterRetry = [...view.container.querySelectorAll(".account-actions button")].slice(0, 3);
    assert.ok(buyButtonsAfterRetry.every((btn) => !btn.disabled), `${lang} buy buttons enabled after retry`);

    await view.close();
  }
});

test("Account handles 409 plan_changed by refreshing prices and asking confirmation before checkout", async () => {
  let plansVersion = 1;
  const checkoutCalls = [];
  let planFetchCount = 0;

  globalThis.invokeMock = async (name, args) => {
    if (name === "account_plans") {
      planFetchCount += 1;
      return plansVersion === 1
        ? {
            plans: {
              month: { amount: 39000, months: 1 },
              year: { amount: 390000, months: 12 },
              topup: { amount: 15000, months: 0 },
            },
            editable: true,
          }
        : CUSTOM_PLANS;
    }
    if (name === "account_me") {
      return { email: "u@example.test", plan: "free", trial_left: 30, remaining: 30, monthly_limit: 0 };
    }
    if (name === "account_my_payments") return { payments: [], refunds: [] };
    if (name === "account_checkout") {
      checkoutCalls.push(args);
      if (args.expectedAmount === 39000) {
        plansVersion = 2;
        return {
          ok: false,
          error: "plan_changed",
          plan: { id: "month", amount: 59000, months: 2, credits: null },
        };
      }
      return {
        url: "https://pay.payos.vn/web/ok",
        order_code: "123456",
      };
    }
    return null;
  };

  const view = await mount(Account, {
    config: { account_email: "u@example.test", app_language: "vi" },
    t: getStrings("vi"),
  });

  const initialMonthBtn = [...view.container.querySelectorAll(".account-actions button")].find((b) =>
    b.textContent.includes("1 tháng · 39.000 đ"),
  );
  assert.ok(initialMonthBtn);

  await act(async () => initialMonthBtn.click());

  assert.equal(checkoutCalls.length, 1);
  assert.deepEqual(checkoutCalls[0], { plan: "month", expectedAmount: 39000, expectedMonths: 1 });
  assert.ok(planFetchCount >= 2, "catalogue automatically refreshed after plan_changed");
  assert.ok(view.container.textContent.includes("2 tháng · 59.000 đ"), "button price updated after plan_changed");
  assert.ok(view.container.textContent.includes("Bảng giá vừa được cập nhật"), "confirmation prompt shown");
  assert.equal(view.container.textContent.includes("Đã mở trang thanh toán"), false, "no payment started before user confirms");

  const confirmBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent === "Tiếp tục thanh toán");
  assert.ok(confirmBtn);
  await act(async () => confirmBtn.click());

  assert.equal(checkoutCalls.length, 2);
  assert.deepEqual(checkoutCalls[1], { plan: "month", expectedAmount: 59000, expectedMonths: 2 });
  assert.ok(view.container.textContent.includes("Đã mở trang thanh toán"), "payment started after confirmation");

  await view.close();
});
