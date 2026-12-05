// pricing.html: handles return banners (?payment=done|cancelled), live plan prices,
// and the SePay VietQR checkout panel (?pay=SWP...).
(function () {
  const status = new URLSearchParams(location.search).get("payment");
  const box = document.getElementById("pay-status");
  if (!box || (status !== "done" && status !== "cancelled")) return;
  const key = status === "done" ? "price-paid" : "price-cancelled";
  box.dataset.i18n = key;
  box.classList.add(status);
  box.hidden = false;
  // theme-i18n.js (deferred too, but earlier) translates it on DOMContentLoaded.
  box.textContent =
    status === "done"
      ? "Đã nhận thanh toán. Mở app → Cài đặt → Tài khoản và bấm Làm mới để dùng Pro."
      : "Bạn đã huỷ thanh toán. Chưa có khoản nào bị trừ.";
})();

// Keep authored prices on failure; redraw live prices after each language switch.
(() => {
  let plans = null;
  const render = () => {
    const en = document.documentElement.lang === 'en';
    const p = plans;
    const extra = document.getElementById('live-topup-price');
    if (extra) extra.textContent = en ? '1,000 extra uses: 15,000 VND' : '1.000 lượt thêm: 15.000 đ';
    if (!p) return;
    const money = n => n.toLocaleString(en ? 'en-US' : 'vi-VN') + (en ? ' VND' : ' đ');
    const cost = document.querySelector('[data-i18n="price-pro-cost"]');
    const duration = n => `${n} ${en ? (n === 1 ? 'month' : 'months') : 'tháng'}`;
    if (cost) cost.textContent = `${money(p.month.amount)} / ${duration(p.month.months)} · ${money(p.year.amount)} / ${duration(p.year.months)}`;
    if (extra) extra.textContent = `${en ? '1,000 extra uses' : '1.000 lượt thêm'}: ${money(p.topup.amount)}`;
    document.querySelectorAll('[data-live-month]').forEach(el => { el.textContent = money(p.month.amount); });
    document.querySelectorAll('[data-live-year]').forEach(el => { el.textContent = money(p.year.amount); });
    document.querySelectorAll('[data-live-topup]').forEach(el => { el.textContent = money(p.topup.amount); });
  };
  window.addEventListener('swipelate-lang-changed', render);
  render();
  (async () => {
    try {
      const r = await fetch((window.QT_STATS_URL || '').replace(/\/$/, '') + '/billing/plans');
      if (!r.ok) return;
      const {plans: p} = await r.json();
      if (!p || !['month', 'year', 'topup'].every(k => Number.isSafeInteger(p[k]?.amount)) || !['month', 'year'].every(k => Number.isSafeInteger(p[k]?.months))) return;
      plans = p;
      render();
    } catch {}
  })();
})();

// SePay VietQR checkout panel (?pay=SWP...) with live status polling.
(() => {
  const ref = (new URLSearchParams(location.search).get("pay") || "").trim().toUpperCase();
  const panel = document.getElementById("sepay-panel");
  if (!ref || !panel) return;

  const $ = (id) => document.getElementById(id);
  const apiBase = (window.QT_STATS_URL || "").replace(/\/$/, "");
  const isEn = () => document.documentElement.lang === "en";
  const formatMoney = (n) => Number(n || 0).toLocaleString(isEn() ? "en-US" : "vi-VN") + (isEn() ? " VND" : " đ");
  const planLabel = (order) => {
    if (!order) return "—";
    if (order.plan === "topup") return isEn() ? "1,000 extra polishes" : "Thêm 1.000 lượt Trau chuốt";
    const m = Number(order.months) || (order.plan === "year" ? 12 : 1);
    return isEn()
      ? `Swipelate Pro (${m} ${m === 1 ? "month" : "months"})`
      : `Swipelate Pro (${m} tháng)`;
  };

  let currentOrder = null;
  let timer = null;
  let inFlight = false;
  let stopped = false;
  let polls = 0;
  const MAX_POLLS = 225; // ~15 minutes at 4s intervals

  panel.hidden = false;

  function renderOrder() {
    const order = currentOrder;
    if (!order) return;
    const paid = order.status === "paid";
    const badge = $("sepay-badge");
    const body = $("sepay-body");
    const done = $("sepay-done");
    const err = $("sepay-error");
    if (err) err.hidden = true;
    if (badge) {
      badge.classList.toggle("is-paid", paid);
      badge.textContent = paid
        ? (isEn() ? "Paid" : "Đã thanh toán")
        : (isEn() ? "Waiting for transfer" : "Đang chờ chuyển khoản");
    }
    if ($("sepay-plan")) $("sepay-plan").textContent = planLabel(order);
    if ($("sepay-bank")) $("sepay-bank").textContent = order.bank || "—";
    if ($("sepay-account")) $("sepay-account").textContent = order.account || "—";
    if ($("sepay-holder")) $("sepay-holder").textContent = order.holder || "—";
    if ($("sepay-amount")) $("sepay-amount").textContent = formatMoney(order.amount);
    if ($("sepay-code")) $("sepay-code").textContent = order.ref || ref;
    const img = $("sepay-qr");
    if (img && typeof order.qr_url === "string" && order.qr_url.startsWith("https://")) {
      if (img.getAttribute("src") !== order.qr_url) img.src = order.qr_url;
      img.hidden = false;
    }
    if (body) body.hidden = paid;
    if (done) done.hidden = !paid;
    if (paid) stopPolling();
  }

  function showError(message) {
    const err = $("sepay-error");
    if (!err) return;
    err.textContent = message;
    err.hidden = false;
  }

  function stopPolling() {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function scheduleNext() {
    if (stopped || polls >= MAX_POLLS) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (document.visibilityState === "hidden") {
        scheduleNext();
        return;
      }
      void poll(false);
    }, 4000);
  }

  async function poll(manual) {
    if (inFlight) return;
    inFlight = true;
    const btn = $("sepay-check");
    const note = $("sepay-note");
    if (btn) btn.disabled = true;
    if (manual && note) note.textContent = isEn() ? "Checking…" : "Đang kiểm tra…";
    try {
      const response = await fetch(`${apiBase}/billing/order?ref=${encodeURIComponent(ref)}`, {
        cache: "no-store",
        headers: { "accept-language": isEn() ? "en" : "vi" },
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        const msg = data?.error || (isEn() ? "Could not load payment order." : "Không tải được đơn thanh toán.");
        showError(msg);
        if (response.status === 400 || response.status === 404) {
          if ($("sepay-body")) $("sepay-body").hidden = true;
          stopPolling();
        }
        return;
      }
      currentOrder = data;
      polls += 1;
      renderOrder();
      if (data.status !== "paid") {
        if (note) {
          note.textContent = manual
            ? (isEn() ? "Not received yet. Keep this tab open — checking every 4 seconds…" : "Chưa thấy giao dịch. Giữ trang này mở — tự động kiểm tra mỗi 4 giây…")
            : (isEn() ? "Checking automatically every 4 seconds…" : "Tự động kiểm tra mỗi 4 giây…");
        }
        scheduleNext();
      }
    } catch {
      showError(isEn() ? "Network error while checking payment status." : "Lỗi mạng khi kiểm tra trạng thái thanh toán.");
      scheduleNext();
    } finally {
      inFlight = false;
      if (btn) btn.disabled = false;
    }
  }

  panel.querySelectorAll(".sepay-copy").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!currentOrder) return;
      const field = button.dataset.copy;
      const value = field === "account" ? currentOrder.account
        : field === "amount" ? String(currentOrder.amount)
        : field === "code" ? currentOrder.ref
        : "";
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        button.textContent = isEn() ? "Copied" : "Đã chép";
        clearTimeout(button._copyTimer);
        button._copyTimer = setTimeout(() => {
          button.textContent = isEn() ? "Copy" : "Sao chép";
        }, 1600);
      } catch {}
    });
  });

  $("sepay-check")?.addEventListener("click", () => {
    polls = 0;
    stopped = false;
    void poll(true);
  });

  document.addEventListener("visibilitychange", () => {
    if (!stopped && document.visibilityState === "visible") void poll(false);
  });

  window.addEventListener("swipelate-lang-changed", () => {
    renderOrder();
  });

  void poll(false);
})();
