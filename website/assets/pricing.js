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
