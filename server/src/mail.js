// Sends the sign-in email. One function per provider, chosen by MAIL_PROVIDER,
// so moving to another service means adding one function here.
//   resend (default): Resend HTTP API, secret RESEND_KEY, sender MAIL_FROM.
//   log: prints the message to the worker log instead; only for `wrangler dev`.

async function resend(env, message) {
  if (!env.RESEND_KEY) throw new Error("RESEND_KEY is not set");
  const subject = String(message.subject ?? "").replace(/[\r\n]+/g, " ").trim();
  const payload = {
    from: env.MAIL_FROM || "Swipelate <no-reply@swipelate.com>",
    to: [message.to],
    subject,
    text: message.text,
    html: message.html,
    reply_to: message.replyTo,
  };
  if (Array.isArray(message.attachments) && message.attachments.length) {
    payload.attachments = message.attachments;
  }
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${env.RESEND_KEY}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`Resend answered ${response.status}`);
}

async function log(_env, message) {
  console.log(`[mail to ${message.to}] ${message.subject}\n${message.text}`);
}

const PROVIDERS = { resend, log };

export async function sendMail(env, message) {
  const send = PROVIDERS[env.MAIL_PROVIDER || "resend"];
  if (!send) throw new Error(`Unknown MAIL_PROVIDER ${env.MAIL_PROVIDER}`);
  await send(env, message);
}

export function codeMessage(email, code) {
  return {
    to: email,
    subject: `Mã đăng nhập Swipelate: ${code}`,
    text: `Mã đăng nhập Swipelate của bạn là ${code}. Mã hết hạn sau 10 phút.\n\nNếu bạn không yêu cầu mã này, hãy bỏ qua email.\n\nYour Swipelate sign-in code is ${code}. It expires in 10 minutes.`,
    html: `<p>Mã đăng nhập Swipelate của bạn là</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${code}</p><p>Mã hết hạn sau 10 phút. Nếu bạn không yêu cầu mã này, hãy bỏ qua email.</p><p style="color:#666">Your Swipelate sign-in code is ${code}. It expires in 10 minutes.</p>`,
  };
}

export function expiryReminderMessage(email, proUntil, siteUrl = "https://swipelate.com") {
  const safeEmail = email.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const dateStr = new Date(proUntil).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  const pricingUrl = `${String(siteUrl || "https://swipelate.com").replace(/\/+$/, "")}/pricing.html`;
  return {
    to: email,
    subject: `Gói Swipelate Pro của bạn sắp hết hạn (${dateStr})`,
    text:
      `Gói Swipelate Pro của tài khoản ${email} sẽ hết hạn vào ngày ${dateStr} (giờ Việt Nam).\n\n` +
      `Bạn có thể gia hạn bất cứ lúc nào tại ${pricingUrl} hoặc trong ứng dụng Swipelate (Cài đặt → Tài khoản) để tiếp tục sử dụng không gián đoạn.\n\n` +
      `Nếu bạn đã gia hạn rồi, vui lòng bỏ qua email này.`,
    html:
      `<p>Gói <strong>Swipelate Pro</strong> của tài khoản <code>${safeEmail}</code> sẽ hết hạn vào ngày <strong>${dateStr}</strong> (giờ Việt Nam).</p>` +
      `<p>Bạn có thể gia hạn tại <a href="${pricingUrl}">${pricingUrl}</a> hoặc trong ứng dụng Swipelate (<strong>Cài đặt → Tài khoản</strong>) để tiếp tục sử dụng không gián đoạn.</p>` +
      `<p style="color:#666">Nếu bạn đã gia hạn rồi, vui lòng bỏ qua email này.</p>`,
  };
}
