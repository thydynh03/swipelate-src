// pricing.html: after PayOS sends the buyer back (?payment=done|cancelled), say what happened.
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

// Keep the authored static prices when the API is unavailable.
(async () => {
  try {
    const r=await fetch((window.QT_STATS_URL||'').replace(/\/$/,'')+'/billing/plans');
    if(!r.ok) return;
    const {plans:p}=await r.json();
    if(!p || !['month','year','topup'].every(k=>Number.isSafeInteger(p[k]?.amount))) return;
    const cost=document.querySelector('[data-i18n="price-pro-cost"]');
    cost.removeAttribute('data-i18n');
    cost.textContent=`${p.month.amount.toLocaleString('vi-VN')} ? / ${p.month.months} th?ng ? ${p.year.amount.toLocaleString('vi-VN')} ? / ${p.year.months} th?ng`;
    const extra=document.getElementById('live-topup-price');
    extra.textContent=`1.000 l??t th?m: ${p.topup.amount.toLocaleString('vi-VN')} ?`;
  } catch {}
})();
