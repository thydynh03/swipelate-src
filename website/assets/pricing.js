// pricing.html: handles return banners (?payment=done|cancelled) and live plan prices.
// Payment checkout itself happens exclusively inside the desktop app.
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
