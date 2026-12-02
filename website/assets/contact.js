// Shared by contact.html and the homepage bug report: gửi form tới POST /contact của máy chủ Swipelate (server/src/contact.js).
(function () {
  const form = document.getElementById("contact-form");
  if (!form) return;
  let opened = Date.now();
  let submitting = false;
  const $ = (id) => document.getElementById(id);
  const status = $("c-status");
  const message = $("c-message");
  const lang = () => (window.SwipelateI18n?.getActiveLang?.() === "en" ? "en" : "vi");
  const say = {
    vi: {
      short: "Nội dung cần ít nhất 10 ký tự.",
      email: "Email chưa đúng định dạng.",
      sending: "Đang gửi…",
      sent: "Đã gửi. Cảm ơn bạn! Nếu bạn để lại email, chúng tôi sẽ trả lời qua email đó.",
      offline: "Chưa gửi được: không kết nối được máy chủ. Thử lại sau ít phút.",
      failed: "Chưa gửi được",
    },
    en: {
      short: "Please write at least 10 characters.",
      email: "That email address does not look right.",
      sending: "Sending…",
      sent: "Sent. Thank you! If you left an email address, we will reply there.",
      offline: "Not sent: the server could not be reached. Try again in a few minutes.",
      failed: "Not sent",
    },
  };
  const show = (text, ok) => {
    status.textContent = text;
    status.classList.toggle("done", !!ok);
    status.hidden = false;
  };

  const params = new URLSearchParams(location.search);
  const topic = form.dataset.topic || params.get("topic");
  if (topic && [...$("c-topic").options].some((o) => o.value === topic)) {
    $("c-topic").value = topic;
    [...$("c-topic").options].forEach((o) => { o.defaultSelected = o.value === topic; });
  }
  const version = params.get("v") ?? params.get("version") ?? "";
  if (version.length <= 24 && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    $("c-version").value = $("c-version").defaultValue = version;
    $("c-version").readOnly = true;
  }
  const os = params.get("os");
  if (["windows", "macos"].includes(os)) $("c-os").value = $("c-os").defaultValue = os;

  const count = () => ($("c-count").textContent = [...message.value].length);
  message.addEventListener("input", count);
  count();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitting) return;
    const t = say[lang()];
    const text = message.value.trim();
    const email = $("c-email").value.trim();
    if ([...text].length < 10) return show(t.short), message.focus();
    if (email && !$("c-email").checkValidity()) return show(t.email), $("c-email").focus();
    const url = (window.QT_STATS_URL || "").replace(/\/$/, "");
    if (!url) return show(t.offline);

    submitting = true;
    $("c-send").disabled = true;
    show(t.sending);
    try {
      const response = await fetch(`${url}/contact`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          topic: $("c-topic").value,
          message: text,
          email,
          name: $("c-name").value.trim(),
          version: $("c-version").value.trim(),
          ...($("c-version").readOnly ? { app_version: $("c-version").value } : {}),
          os: $("c-os").value,
          website: $("c-website").value,
          elapsed: Date.now() - opened,
          lang: lang(),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        form.reset();
        opened = Date.now();
        count();
        show(t.sent, true);
      } else {
        // The server uses the submitted language for validation errors.
        show(`${t.failed}: ${data.error || response.status}`);
      }
    } catch {
      show(t.offline);
    } finally {
      submitting = false;
      $("c-send").disabled = false;
    }
  });
})();
