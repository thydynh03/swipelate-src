// contact.html: gửi form tới POST /contact của máy chủ Swipelate (server/src/contact.js).
(function () {
  const form = document.getElementById("contact-form");
  if (!form) return;
  const opened = Date.now();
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

  const topic = new URLSearchParams(location.search).get("topic");
  if (topic && [...$("c-topic").options].some((o) => o.value === topic)) $("c-topic").value = topic;
  const version = new URLSearchParams(location.search).get("version");
  if (version) $("c-version").value = version.slice(0, 24);

  const count = () => ($("c-count").textContent = [...message.value].length);
  message.addEventListener("input", count);
  count();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const t = say[lang()];
    const text = message.value.trim();
    const email = $("c-email").value.trim();
    if ([...text].length < 10) return show(t.short), message.focus();
    if (email && !$("c-email").checkValidity()) return show(t.email), $("c-email").focus();
    const url = (window.QT_STATS_URL || "").replace(/\/$/, "");
    if (!url) return show(t.offline);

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
          website: $("c-website").value,
          elapsed: Date.now() - opened,
          lang: lang(),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        form.reset();
        count();
        show(t.sent, true);
      } else {
        // Server messages are Vietnamese; show them as they are.
        show(`${t.failed}: ${data.error || response.status}`);
      }
    } catch {
      show(t.offline);
    } finally {
      $("c-send").disabled = false;
    }
  });
})();
