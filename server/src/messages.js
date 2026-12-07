// What users read in error answers, in Vietnamese or English. The app sends
// its interface language as Accept-Language ("vi" or "en"); a browser sends
// its own list. Anything not starting with "en" gets Vietnamese.

const n = (ui, value) => value.toLocaleString(ui === "en" ? "en-US" : "vi-VN");
const date = (ui, ms) => new Date(ms).toLocaleDateString(ui === "en" ? "en-GB" : "vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });

const MESSAGES = {
  contact_long: [(limit) => `Nội dung tối đa ${limit} ký tự`, (limit) => `Message must be at most ${limit} characters`],
  contact_short: [(limit) => `Nội dung cần ít nhất ${limit} ký tự`, (limit) => `Message must contain at least ${limit} characters`],
  contact_links: ["Nội dung có quá nhiều đường link", "Message contains too many links"],
  contact_daily: ["Bạn đã gửi nhiều tin hôm nay, vui lòng chờ phản hồi", "You have sent several messages today. Please wait for a reply."],
  contact_full: ["Hộp thư đang quá tải, thử lại vào ngày mai", "The inbox is full. Please try again tomorrow."],
  not_signed_in: ["Chưa đăng nhập", "Not signed in."],
  bad_request: ["Yêu cầu không hợp lệ", "Invalid request."],
  too_fast: ["Gọi quá nhanh, thử lại sau một phút", "Too many requests. Try again in a minute."],
  mobile_network_quota: ["Mạng của bạn đã chạm hạn mức dịch trực tuyến trong ngày.", "Your network has reached its daily online translation limit."],
  mobile_global_quota: ["Dịch trực tuyến đã chạm hạn mức chung trong ngày.", "The service has reached its shared daily online translation limit."],

  auth_too_many: ["Gửi mã quá nhiều lần, thử lại sau một phút", "Too many codes requested. Try again in a minute."],
  otp_daily_cap: ["Hệ thống đang gửi quá nhiều mã đăng nhập hôm nay, thử lại sau", "Too many sign-in codes sent today. Try again later."],
  email_invalid: ["Email không hợp lệ", "Invalid email address."],
  code_just_sent: ["Vừa gửi mã tới email này, đợi một phút rồi thử lại", "A code was just sent to this email. Wait a minute and try again."],
  mail_failed: ["Không gửi được email, thử lại sau", "Could not send the email. Try again later."],
  code_wrong: ["Mã không đúng", "Wrong code."],
  code_wrong_left: [(left) => `Mã không đúng, còn ${left} lần thử`, (left) => `Wrong code. ${left} tries left.`],
  code_expired: ["Mã đã hết hạn, xin mã mới", "The code has expired. Ask for a new one."],
  code_locked: ["Nhập sai quá 5 lần, xin mã mới", "Wrong 5 times. Ask for a new code."],

  redeem_too_many: ["Thử quá nhiều lần, đợi một phút", "Too many tries. Wait a minute."],
  promo_invalid: ["Mã không hợp lệ hoặc đã hết hạn", "This code is not valid or has expired."],
  promo_used: ["Tài khoản này đã dùng mã này rồi", "This account has already used this code."],

  plan_invalid: ["Gói không hợp lệ", "Unknown plan."],
  topup_needs_pro: ["Gói thêm lượt chỉ dành cho tài khoản Pro còn hạn", "Extra polishes are only for accounts with Pro running."],
  payments_off: ["Thanh toán chưa được bật", "Payments are not available yet."],
  checkout_failed: ["Không tạo được link thanh toán, thử lại sau", "Could not create the payment link. Try again later."],
  order_not_found: ["Không tìm thấy đơn thanh toán", "Payment order not found."],
  refund_reason_short: ["Lý do hoàn tiền cần ít nhất 10 ký tự", "Refund reason must be at least 10 characters."],
  refund_reason_long: ["Lý do hoàn tiền tối đa 1.000 ký tự", "Refund reason must be at most 1,000 characters."],
  refund_payout_required: [
    "Vui lòng tải ảnh mã QR ngân hàng hoặc nhập đủ ngân hàng, số tài khoản và chủ tài khoản",
    "Please upload a bank QR image or enter bank name, account number, and account holder.",
  ],
  refund_qr_invalid: [
    "Ảnh mã QR không hợp lệ hoặc quá lớn (chỉ hỗ trợ PNG, JPEG, WebP dưới 330 KB)",
    "Invalid or oversized QR image (only PNG, JPEG, or WebP under 330 KB is allowed).",
  ],
  refund_duplicate: [
    "Đơn thanh toán này đã có yêu cầu hoàn tiền đang chờ xử lý",
    "A refund request for this payment is already pending.",
  ],
  refund_pending_limit: [
    "Bạn đang có quá nhiều yêu cầu hoàn tiền chờ xử lý, vui lòng đợi phản hồi",
    "You already have several pending refund requests. Please wait for review.",
  ],
  refund_unavailable: [
    "Chức năng yêu cầu hoàn tiền chưa được bật trên máy chủ",
    "Refund requests are not enabled on the server yet.",
  ],

  no_text: ["Không có văn bản để trau chuốt", "There is no text to polish."],
  too_long: [(max) => `Câu dài quá ${max} ký tự`, (max) => `The text is longer than ${max} characters.`],
  context_too_long: ["Văn bản kèm theo quá dài", "The text sent along is too long."],
  not_configured: ["Máy chủ chưa cấu hình", "The server is not set up yet."],
  paused: ["Trau chuốt đang tạm dừng để bảo trì, thử lại sau", "Polishing is paused for maintenance. Try again later."],
  polish_failed: ["Không trau chuốt được lúc này, thử lại sau", "Could not polish right now. Try again later."],
  trial_long: [
    "Câu dài hơn 400 ký tự tính 2 lượt, mà chỉ còn 1 lượt dùng thử. Rút gọn câu hoặc nâng cấp Pro.",
    "Texts over 400 characters cost 2 polishes and you have 1 free polish left. Shorten the text or upgrade to Pro.",
  ],
  trial_over: ["Đã hết lượt dùng thử. Nâng cấp Pro để dùng tiếp.", "Your free polishes are used up. Upgrade to Pro to keep going."],
  grace_over: [
    (days, daily) => `Pro đã hết hạn. Trong ${days} ngày ân hạn chỉ dùng được ${daily} lượt mỗi ngày. Gia hạn để dùng tiếp.`,
    (days, daily) => `Pro has ended. During the ${days} days of grace you have ${daily} polishes a day. Renew to keep going.`,
  ],
  month_over: [
    (ui, limit, extra, resetAt) => `Đã dùng hết ${n(ui, limit)} lượt của tháng này. Mua thêm ${n(ui, extra)} lượt, hoặc đợi tới ngày ${date(ui, resetAt)}.`,
    (ui, limit, extra, resetAt) => `You have used this month's ${n(ui, limit)} polishes. Buy ${n(ui, extra)} more, or wait until ${date(ui, resetAt)}.`,
  ],
  day_over: [
    (daily) => `Đã dùng hết ${daily} lượt hôm nay. Dùng tiếp từ 7 giờ sáng (giờ Việt Nam).`,
    (daily) => `You have used today's ${daily} polishes. More from 00:00 UTC (7:00 in Vietnam).`,
  ],
  over_cost: [
    "Tài khoản đã vượt hạn mức dùng hợp lý của tháng này. Dùng tiếp từ đầu tháng sau.",
    "This account is over this month's fair-use limit. More from the start of next month.",
  ],
};

/** "en" or "vi", from the request's Accept-Language. */
export const uiOf = (request) => (/^\s*en\b/i.test(request.headers.get("accept-language") || "") ? "en" : "vi");

/** Message `key` in `ui`; month_over also takes `ui` first, for numbers and dates. */
export function text(ui, key, ...args) {
  const message = MESSAGES[key][ui === "en" ? 1 : 0];
  if (typeof message !== "function") return message;
  return key === "month_over" ? message(ui, ...args) : message(...args);
}

export const say = (request, key, ...args) => text(uiOf(request), key, ...args);
