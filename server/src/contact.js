// Form liên hệ / báo lỗi trên web (website/contact.html), thay cho GitHub Issues.
// Tin nhắn lưu trong D1 (bảng contact_messages), chủ dự án đọc trong trang quản trị.
// Chống spam: ô bẫy ẩn, gửi quá nhanh sau khi mở trang, quá nhiều link,
// 3 lần/phút và 5 tin/ngày mỗi mạng, 200 tin/ngày tổng cộng.
// Mạng người gửi chỉ lưu dạng băm với muối của ngày (giống /ping), không lưu IP.

import { clientNetwork, dailySender, json, limited, minuteCounter, readJson } from "./util.js";
import { uiOf } from "./messages.js";
import { sendMail } from "./mail.js";

export const TOPICS = new Set(["feedback", "bug", "question", "billing", "license", "other"]);
export const LIMITS = { name: 80, email: 254, message: 4000, minMessage: 10, version: 24 };
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const MAX_LINKS = 3;
const TOPIC_NAMES = {
  feedback: "Góp ý trang web",
  bug: "Báo lỗi",
  question: "Câu hỏi",
  billing: "Tài khoản, thanh toán",
  license: "Bản quyền",
  other: "Khác",
};
const MIN_FILL_MS = 3000;
const PER_NETWORK_DAY = 5;
const TOTAL_DAY = 200;
const KEEP_DAYS = 180;

const perMinute = minuteCounter(3);

const text = (value, max) => String(value ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max);
// Bỏ ký tự điều khiển (trừ xuống dòng, tab) để trang quản trị không hiện ký tự lạ.
const clean = (value) => value.replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, "");

/** Kiểm nội dung form; trả {error, status} hoặc {message} đã làm sạch. */
const localized = (ui, vi, en) => ui === "en" ? en : vi;

export function validate(body, ui = body?.lang === "en" ? "en" : "vi") {
  const topic = TOPICS.has(body?.topic) ? body.topic : "other";
  const raw = String(body?.message ?? "").trim();
  if ([...raw].length > LIMITS.message) return { error: localized(ui, `Nội dung tối đa ${LIMITS.message} ký tự`, `Message must be at most ${LIMITS.message} characters`), status: 413 };
  const message = clean(text(raw, LIMITS.message * 2));
  if ([...message].length < LIMITS.minMessage) return { error: localized(ui, `Nội dung cần ít nhất ${LIMITS.minMessage} ký tự`, `Message must contain at least ${LIMITS.minMessage} characters`), status: 400 };
  if ((message.match(/https?:\/\/|www\./gi) || []).length > MAX_LINKS) return { error: localized(ui, "Nội dung có quá nhiều đường link", "Message contains too many links"), status: 400 };
  const email = text(body?.email, LIMITS.email + 1).toLowerCase();
  if (email && (email.length > LIMITS.email || !EMAIL.test(email))) return { error: localized(ui, "Email không hợp lệ", "Invalid email address"), status: 400 };
  return {
    message: {
      topic,
      name: clean(text(body?.name, LIMITS.name)),
      email,
      message,
      version: text(body?.version, LIMITS.version).replace(/[^\w.+-]/g, ""),
      lang: body?.lang === "en" ? "en" : "vi",
    },
  };
}

/** Có dấu hiệu máy gửi: điền ô bẫy, hoặc gửi chưa đầy 3 giây sau khi mở trang. */
export const looksAutomated = (body) => !!String(body?.website ?? "").trim() || !(Number(body?.elapsed) >= MIN_FILL_MS);

/** POST /contact {topic, name, email, message, version, lang, website, elapsed} */
export async function contact(request, env) {
  const network = clientNetwork(request);
  if (perMinute(network) || (await limited(env.CONTACT_LIMITER, network))) {
    return json({ error: localized(uiOf(request), "Bạn gửi nhanh quá, thử lại sau một phút", "You are sending too quickly. Try again in a minute.") }, 429);
  }
  const body = await readJson(request, 24 * 1024);
  const ui = body?.lang === "en" || body?.lang === "vi" ? body.lang : uiOf(request);
  if (!body) return json({ error: localized(ui, "Yêu cầu không hợp lệ", "Invalid request") }, 400);
  // Máy gửi nhận "đã gửi" như thường để khỏi dò ra luật chặn; không lưu gì.
  if (looksAutomated(body)) return json({ ok: true });
  const checked = validate(body, ui);
  if (checked.error) return json({ error: checked.error }, checked.status);
  const m = checked.message;

  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const dayStart = Date.parse(`${day}T00:00:00Z`);
  const sender = await dailySender(env, day, network);
  const counts = await env.DB.prepare(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN sender = ? THEN 1 ELSE 0 END) AS mine FROM contact_messages WHERE at >= ?",
  )
    .bind(sender, dayStart)
    .first();
  if ((counts?.mine ?? 0) >= PER_NETWORK_DAY) return json({ error: localized(ui, "Bạn đã gửi nhiều tin hôm nay, vui lòng chờ phản hồi", "You have sent several messages today. Please wait for a reply.") }, 429);
  if ((counts?.total ?? 0) >= TOTAL_DAY) return json({ error: localized(ui, "Hộp thư đang quá tải, thử lại vào ngày mai", "The inbox is full. Please try again tomorrow.") }, 429);

  await env.DB.batch([
    env.DB.prepare("DELETE FROM contact_messages WHERE at < ?").bind(now - KEEP_DAYS * 86400000),
    env.DB.prepare(
      "INSERT INTO contact_messages (at, topic, name, email, message, version, lang, sender) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(now, m.topic, m.name, m.email, m.message, m.version, m.lang, sender),
  ]);

  // Báo cho chủ dự án nếu đã đặt CONTACT_NOTIFY (một địa chỉ email). Lỗi gửi thư không làm hỏng việc lưu tin.
  if (env.CONTACT_NOTIFY) {
    try {
      await sendMail(env, {
        to: env.CONTACT_NOTIFY,
        subject: `[Swipelate] ${TOPIC_NAMES[m.topic] || m.topic}${m.name ? ` từ ${m.name}` : ""}`,
        text: [
          `Chủ đề: ${TOPIC_NAMES[m.topic] || m.topic}`,
          `Tên: ${m.name || "(không ghi)"}`,
          `Email: ${m.email || "(không ghi)"}`,
          m.version ? `Phiên bản app: ${m.version}` : "",
          "",
          m.message,
          "",
          `Trang quản trị: ${env.PUBLIC_SITE || "https://swipelate.com"}/stats.html`,
        ]
          .filter((line, i) => line !== "" || i > 3)
          .join("\n"),
        replyTo: m.email || undefined,
      });
    } catch (error) {
      console.log(`contact notify failed: ${error.message}`);
    }
  }
  return json({ ok: true });
}
