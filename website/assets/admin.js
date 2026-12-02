// Admin part of stats.html: the PIN gate, Pro numbers, promo codes, the contact inbox and the AI log.
// The PIN is checked by the server (secret ADMIN_PIN), which answers with a
// session token kept in sessionStorage; every admin API refuses requests without it.
// Text from the server (including what users sent to the AI) only ever goes
// into the page through textContent.
(() => {
  const API = (window.QT_STATS_URL || "").replace(/\/$/, "");
  const KEY = "swipelate-admin";
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
  const when = (ms) => (ms ? new Date(ms).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "–");
  // <input type="datetime-local"> works in local time.
  const toLocalInput = (ms) => (ms ? new Date(ms - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
  const fromLocalInput = (value) => (value ? new Date(value).getTime() : 0);

  let token = "";
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) || "null");
    if (saved && saved.expires_at > Date.now()) token = saved.token;
  } catch {}

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const child of children) node.append(child instanceof Node ? child : document.createTextNode(String(child ?? "")));
    return node;
  }

  function tableOf(head, rows) {
    return el(
      "table",
      { class: "admin-table" },
      el("thead", {}, el("tr", {}, ...head.map(([text, num]) => el("th", num ? { class: "num" } : {}, text)))),
      el("tbody", {}, ...rows),
    );
  }

  async function api(path, options = {}) {
    const response = await fetch(API + path, {
      ...options,
      cache: "no-store",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(options.headers || {}) },
    });
    if (response.status === 401) {
      signOut();
      throw new Error("Phiên quản trị đã hết, nhập lại PIN");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Lỗi ${response.status}`);
    return data;
  }

  function showGate(message = "") {
    $("dash").hidden = true;
    $("gate").hidden = false;
    $("gate-error").textContent = message;
    $("gate-pin").value = "";
    $("gate-pin").focus();
  }

  function signOut() {
    if (token) fetch(API + "/admin/logout", { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {});
    token = "";
    try {
      sessionStorage.removeItem(KEY);
    } catch {}
    showGate();
  }

  window.SwipelateAdmin = {
    headers: () => (token ? { authorization: `Bearer ${token}` } : {}),
    signOut,
    refreshOverview: () => (token ? loadOverview() : Promise.resolve()),
    refreshUsers: () => (token ? loadUsers() : Promise.resolve()),
  };

  $("gate-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("gate-error").textContent = "";
    $("gate-submit").disabled = true;
    try {
      const response = await fetch(API + "/admin/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin: $("gate-pin").value }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Lỗi ${response.status}`);
      token = data.token;
      try {
        sessionStorage.setItem(KEY, JSON.stringify(data));
      } catch {}
      openDashboard();
      window.scrollTo(0, 0);
    } catch (error) {
      showGate(error.message);
    } finally {
      $("gate-submit").disabled = false;
    }
  });

  // ------------------------------------------------------------ overview
  async function loadOverview() {
    const o = await api("/admin/overview");
    const tiles = $("pro-tiles");
    const set = (k, v) => (tiles.querySelector(`[data-k="${k}"]`).textContent = v);
    set("users", fmt(o.users));
    set("users-meta", `+${fmt(o.users_recent)} trong 30 ngày`);
    set("pro", fmt(o.pro));
    set("pro-meta", `${fmt(o.payments)} lần trả phí · ${fmt(o.revenue_vnd)} đ · ${fmt(o.redeemers)} người dùng mã`);
    set("calls", fmt(o.month_calls));
    set("calls-meta", `${fmt(o.month_users)} người, tháng ${o.month}`);
    set("cost", `$${o.month_cost_usd.toFixed(4)}`);
    set("cost-meta", `${fmt(o.month_input_tokens)} token vào · ${fmt(o.month_output_tokens)} token ra`);
    $("inbox-note").textContent = `${fmt(o.contact_new)} tin chưa xử lý · giữ 180 ngày`;
    const rows = [...o.daily].reverse().map((d) => el("tr", {}, el("td", {}, d.day), el("td", { class: "num" }, fmt(d.calls)), el("td", { class: "num" }, fmt(d.users))));
    $("pro-daily").replaceChildren(rows.length ? tableOf([["Ngày"], ["Lượt", 1], ["Người dùng", 1]], rows) : el("p", { class: "state" }, "Chưa có lượt nào."));
  }

  // ------------------------------------------------------------ promo codes
  const form = $("promo-form");

  function fillForm(p) {
    form.code.value = p.code;
    form.days.value = p.days;
    form.max_uses.value = p.max_uses;
    form.starts_at.value = toLocalInput(p.starts_at);
    form.expires_at.value = toLocalInput(p.expires_at);
    form.active.checked = !!p.active;
    form.note.value = p.note || "";
    form.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function promoState(p, now) {
    if (!p.active) return ["Đã tắt", "off"];
    if (p.starts_at && p.starts_at > now) return ["Chưa tới ngày", "off"];
    if (p.expires_at && p.expires_at < now) return ["Hết hạn", "off"];
    if (p.max_uses && p.used >= p.max_uses) return ["Hết lượt", "off"];
    return ["Đang dùng được", "on"];
  }

  async function loadPromos() {
    const { promos, now } = await api("/admin/promos");
    const total = promos.reduce((sum, p) => sum + p.redeemers, 0);
    $("promo-summary").textContent = `${promos.length} mã · ${fmt(total)} lượt dùng`;
    const rows = promos.map((p) => {
      const [label, cls] = promoState(p, now);
      const count = el("button", { class: "link-btn", type: "button", onclick: (e) => (e.stopPropagation(), loadRedemptions(p.code)) }, fmt(p.redeemers));
      return el(
        "tr",
        { class: "clickable", onclick: () => fillForm(p), title: "Bấm để sửa" },
        el("td", {}, el("b", {}, p.code), p.note ? el("div", { class: "state" }, p.note) : ""),
        el("td", { class: "num" }, p.days),
        el("td", {}, when(p.starts_at)),
        el("td", {}, when(p.expires_at)),
        el("td", { class: "num" }, p.max_uses ? `${fmt(p.used)} / ${fmt(p.max_uses)}` : fmt(p.used)),
        el("td", { class: "num" }, count),
        el("td", {}, when(p.last_at)),
        el("td", {}, el("span", { class: `badge ${cls}` }, label)),
      );
    });
    $("promo-table").replaceChildren(
      tableOf([["Mã"], ["Ngày Pro", 1], ["Bắt đầu"], ["Hết hạn"], ["Đã dùng", 1], ["Người dùng", 1], ["Lần cuối"], ["Trạng thái"]], rows),
    );
  }

  async function loadRedemptions(code) {
    const { redemptions } = await api(`/admin/redemptions?code=${encodeURIComponent(code)}`);
    $("redeem-card").hidden = false;
    $("redeem-title").textContent = `Người đã dùng mã ${code} (${fmt(redemptions.length)})`;
    const rows = redemptions.map((r) => el("tr", {}, el("td", {}, r.email), el("td", {}, when(r.at)), el("td", {}, when(r.pro_until))));
    $("redeem-table").replaceChildren(rows.length ? tableOf([["Email"], ["Dùng lúc"], ["Pro tới"]], rows) : el("p", { class: "state" }, "Chưa ai dùng mã này."));
    $("redeem-card").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    $("promo-state").textContent = "Đang lưu…";
    try {
      await api("/admin/promos", {
        method: "POST",
        body: JSON.stringify({
          code: form.code.value,
          days: Number(form.days.value),
          max_uses: Number(form.max_uses.value || 0),
          starts_at: fromLocalInput(form.starts_at.value),
          expires_at: fromLocalInput(form.expires_at.value),
          active: form.active.checked,
          note: form.note.value,
        }),
      });
      $("promo-state").textContent = `Đã lưu mã ${form.code.value.trim().toLowerCase()}.`;
      await loadPromos();
    } catch (error) {
      $("promo-state").textContent = error.message;
    }
  });

  // ------------------------------------------------------------ contact inbox
  const TOPIC = { bug: "Báo lỗi", question: "Câu hỏi", billing: "Tài khoản, thanh toán", license: "Giấy phép", other: "Khác" };
  let inboxOldest = 0;

  async function loadInbox(more = false) {
    if (!more) inboxOldest = 0;
    const params = new URLSearchParams({ limit: "50", status: $("inbox-filter").value });
    if (inboxOldest) params.set("before", String(inboxOldest));
    const { messages } = await api(`/admin/contact?${params}`);
    const items = messages.map((m) => {
      const done = m.status === "done";
      const toggle = el("button", { class: "ghost-btn", type: "button" }, done ? "Đánh dấu chưa xử lý" : "Đánh dấu đã xử lý");
      toggle.addEventListener("click", async () => {
        toggle.disabled = true;
        try {
          await api("/admin/contact", { method: "POST", body: JSON.stringify({ id: m.id, status: done ? "new" : "done" }) });
          await Promise.allSettled([loadInbox(), loadOverview()]);
        } catch (error) {
          toggle.textContent = error.message;
        }
      });
      const who = [m.name, m.email].filter(Boolean).join(" · ") || "Không để lại email";
      const meta = `${when(m.at)} · ${TOPIC[m.topic] || m.topic} · ${who}${m.version ? ` · app ${m.version}` : ""} · ${m.lang}`;
      const reply = m.email
        ? el("a", { class: "link-btn", href: `mailto:${encodeURIComponent(m.email)}?subject=${encodeURIComponent("Swipelate: trả lời liên hệ")}` }, "Trả lời qua email")
        : "";
      return el(
        "article",
        { class: "log" },
        el("div", { class: "log-meta" }, el("span", { class: `badge ${done ? "off" : "on"}` }, done ? "Đã xử lý" : "Mới"), " ", meta),
        el("p", {}, m.message),
        el("div", { class: "row-actions" }, toggle, reply),
      );
    });
    if (more) $("inbox").append(...items);
    else $("inbox").replaceChildren(...(items.length ? items : [el("p", { class: "state" }, "Không có tin nào.")]));
    if (messages.length) inboxOldest = messages[messages.length - 1].id;
    $("inbox-more").hidden = messages.length < 50;
  }

  $("inbox-filter").addEventListener("change", () => loadInbox().catch((error) => $("inbox").replaceChildren(el("p", { class: "state" }, error.message))));
  $("inbox-more").addEventListener("click", () => loadInbox(true).catch(() => {}));

  // ------------------------------------------------------------ AI log
  let oldest = 0;
  let query = "";

  async function loadLogs(more = false) {
    if (!more) oldest = 0;
    const params = new URLSearchParams({ limit: "50", q: query });
    if (oldest) params.set("before", String(oldest));
    const { logs, log_days } = await api(`/admin/polish-logs?${params}`);
    $("logs-note").textContent = `Các lần Trau chuốt qua máy chủ (giữ ${log_days} ngày): tài khoản, thời gian và số token; từ 0.1.43 không lưu nội dung mới, log cũ có thể còn nội dung đến khi hết hạn`;
    const items = logs.map((l) =>
      el(
        "article",
        { class: "log" },
        el("div", { class: "log-meta" }, `${when(l.at)} · ${l.email} · ${fmt(l.input_tokens)}/${fmt(l.output_tokens)} token`),
      ),
    );
    if (more) $("logs").append(...items);
    else $("logs").replaceChildren(...(items.length ? items : [el("p", { class: "state" }, query ? "Không tìm thấy." : "Chưa có lượt nào.")]));
    if (logs.length) oldest = logs[logs.length - 1].id;
    $("logs-more").hidden = logs.length < 50;
  }

  $("logs-search").addEventListener("submit", (event) => {
    event.preventDefault();
    query = event.target.q.value.trim();
    loadLogs().catch((error) => $("logs").replaceChildren(el("p", { class: "state" }, error.message)));
  });
  $("logs-more").addEventListener("click", () => loadLogs(true).catch(() => {}));
  $("admin-signout").addEventListener("click", signOut);

  // ------------------------------------------------------------ feature switches
  const FEATURE_NAMES = {
    polish: ["Trau chuốt qua Swipelate", "Tắt: ai đăng nhập cũng dùng được, không trừ lượt thử, vẫn giữ trần 200 lượt/ngày. Tốn tiền AI của bạn."],
    live: ["Dịch thời gian thực", "Chạy trên máy người dùng; bật thì app đòi Pro trước khi mở."],
  };

  async function loadFeatures(data) {
    const { features } = data || (await api("/admin/features"));
    $("features-list").replaceChildren(
      ...features.map((f) => {
        const [title, hint] = FEATURE_NAMES[f.name] || [f.name, ""];
        const box = el("input", {
          type: "checkbox",
          onchange: async (event) => {
            const on = event.target.checked;
            event.target.disabled = true;
            $("features-state").textContent = "Đang lưu…";
            try {
              await loadFeatures(await api("/admin/features", { method: "POST", body: JSON.stringify({ name: f.name, pro_only: on }) }));
              $("features-state").textContent = `Đã lưu: ${title} ${on ? "cần Pro" : "miễn phí"}`;
            } catch (error) {
              event.target.checked = !on;
              event.target.disabled = false;
              $("features-state").textContent = error.message;
            }
          },
        });
        box.checked = !!f.pro_only;
        return el(
          "label",
          { class: "check feature-switch" },
          box,
          el("b", {}, ` ${title}: `),
          f.pro_only ? "cần Pro" : "miễn phí",
          el("span", { class: "meta" }, ` · ${hint}${f.updated_at ? ` · sửa lúc ${when(f.updated_at)}` : ""}`),
        );
      }),
    );
  }

  // Short device name from the browser's user agent, or the app's OS.
  function device(v) {
    if (v.kind === "app") return `App ${v.version || "?"} · ${{ windows: "Windows", macos: "macOS", linux: "Linux" }[v.os] || v.os || "?"}`;
    const ua = v.ua || "";
    const os = /Windows NT 10/.test(ua) ? "Windows 10/11" : /Windows/.test(ua) ? "Windows" : /iPhone/.test(ua) ? "iPhone"
      : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "?";
    const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /CocCoc/.test(ua) ? "Cốc Cốc" : /Firefox\//.test(ua) ? "Firefox"
      : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : ua.slice(0, 30) || "?";
    return `Web · ${browser} · ${os}${/Mobi/.test(ua) ? " (điện thoại)" : ""}`;
  }

  // Machines the owner marked as theirs, by id: an id stays the same when the network changes.
  const MINE = "swipelate-my-machines";
  const myMachines = () => {
    try {
      return new Set(JSON.parse(localStorage.getItem(MINE) || "[]"));
    } catch {
      return new Set();
    }
  };
  async function toggleMine(id, mine) {
    await api("/admin/mine", { method: "POST", body: JSON.stringify({ id, mine }) }).catch(() => {});
    loadVisitors().catch(() => {});
  }
  async function uploadLocalMarks() {
    const local = myMachines();
    if (!local.size) return;
    await Promise.all([...local].map((id) => api("/admin/mine", { method: "POST", body: JSON.stringify({ id, mine: true }) })));
    try {
      localStorage.removeItem(MINE);
    } catch {}
  }

  // Only app versions before 0.1.43 sent the computer name; keep legacy records readable.
  // Current app pings send a random ID, version and OS. Browser models come from the user agent.
  function deviceName(v) {
    if (v.name) return v.name;
    const model = /Android [\d.]+; (?:[a-z]{2}-[a-z]{2}; )?([^;)]+?)(?: Build|\))/i.exec(v.ua || "");
    return model && model[1] !== "K" ? model[1] : "";
  }

  async function loadUsers() {
    const { users } = await api("/admin/users");
    const now = Date.now();
    $("users-title").textContent = `Tài khoản đã đăng ký (${fmt(users.length)})`;
    const rows = users.map((u) =>
      el(
        "tr",
        {},
        el("td", {}, u.email),
        el("td", {}, when(u.created_at)),
        el("td", {}, u.pro_until > now ? `Pro đến ${when(u.pro_until)}` : u.pro_until ? "Hết hạn Pro" : "Miễn phí"),
        el("td", { class: "num" }, fmt(u.trial_left)),
      ),
    );
    $("accounts-table").replaceChildren(
      rows.length
        ? tableOf([["Email"], ["Đăng ký lúc"], ["Gói"], ["Lượt dùng thử còn", true]], rows)
        : el("p", { class: "state" }, "Chưa có tài khoản nào."),
    );
  }

  async function loadVisitors() {
    const kind = $("visitors-filter").value;
    await uploadLocalMarks().catch(() => {});
    const { visitors, me } = await api(`/admin/visitors?kind=${kind}&limit=500`);
    $("release-devices")?.replaceChildren(...[...new Set(visitors.filter(v => v.kind === "app").map(v => v.id))].map(id => el("option", {value: id})));
    const mine = new Set(visitors.filter((v) => v.mine).map((v) => v.id));
    // Until a machine is marked, the one on this page's IP counts as the owner's.
    const isMine = (v) => mine.has(v.id) || (!mine.size && v.ip === me);
    const others = $("visitors-others").checked;
    const list = others ? visitors.filter((v) => !isMine(v)) : visitors;
    const strangers = new Set(visitors.filter((v) => !isMine(v)).map((v) => v.id)).size;
    $("visitors-note").textContent = `${fmt(visitors.length)} lượt · ${fmt(strangers)} máy lạ · ${fmt(mine.size)} máy của bạn · IP hiện tại: ${me || "?"}`;
    const rows = list.map((v) =>
      el(
        "tr",
        isMine(v) ? { title: "Máy của bạn" } : { class: "other-ip", title: "Máy lạ" },
        el("td", {}, when(v.at)),
        el("td", {}, deviceName(v) || "?"),
        el("td", {}, device(v)),
        el("td", {}, v.ip || "?"),
        el("td", {}, [v.city, v.country].filter(Boolean).join(", ") || "?"),
        el("td", {}, v.isp || ""),
        el("td", { title: v.id }, v.kind === "app" ? el("button", {type: "button", class: "btn-mini", onclick: () => {
          $("release-device").value = v.id; $("release-device").focus();
        }}, v.id.slice(0, 8)) : v.id.slice(0, 8)),
        el(
          "td",
          {},
          el("button", { class: "btn-mini", type: "button", onclick: () => toggleMine(v.id, !mine.has(v.id)) }, mine.has(v.id) ? "Bỏ đánh dấu" : "Máy tôi"),
        ),
      ),
    );
    $("visitors-table").replaceChildren(
      rows.length
        ? tableOf([["Lúc"], ["Tên máy (app < 0.1.43) / mẫu máy"], ["Thiết bị"], ["IP"], ["Vị trí"], ["Nhà mạng"], ["Mã máy"], [""]], rows)
        : el("p", { class: "state" }, "Chưa có lượt nào."),
    );
  }

  $("visitors-filter")?.addEventListener("change", () => loadVisitors().catch(() => {}));
  $("visitors-others")?.addEventListener("change", () => loadVisitors().catch(() => {}));

  async function loadDeviceReleases() {
    try {
      const data = await api("/admin/device-release");
      $("release-save").disabled = !data.editable;
      $("release-state").textContent = data.editable ? "" : "Chủ dự án cần chạy migration server/device-release.sql.";
      $("release-table").replaceChildren(tableOf([["Mã thiết bị"], ["Phiên bản"], ["Lý do"], ["Cập nhật"]], data.devices.map(d =>
        el("tr", {}, el("td", {}, el("button", {type: "button", class: "btn-mini", onclick: () => {
          $("release-device").value = d.device_id; $("release-tag").value = d.tag;
        }}, d.device_id)), el("td", {}, d.tag), el("td", {}, d.note), el("td", {}, when(d.updated_at))))));
    } catch(error) { $("release-state").textContent = error.message; }
  }
  $("device-release-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    if ($("release-save").disabled) return;
    $("release-save").disabled = true;
    try {
      await api("/admin/device-release", {method: "POST", body: JSON.stringify({
        device_id: $("release-device").value.trim(), tag: $("release-tag").value.trim(),
        reason: $("release-reason").value.trim(), request_id: crypto.randomUUID()
      })});
      await loadDeviceReleases();
      $("release-state").textContent = "Đã lưu chỉ định phiên bản.";
    } catch(error) { $("release-state").textContent = error.message; }
    finally { $("release-save").disabled = false; }
  });

  async function openDashboard() {
    $("gate").hidden = true;
    $("dash").hidden = false;
    window.statsLoad?.();
    const results = await Promise.allSettled([loadOverview(), loadFeatures(), loadPromos(), loadInbox(), loadLogs(), loadVisitors(), loadUsers(), loadDeviceReleases()]);
    const failed = results.find((r) => r.status === "rejected");
    if (failed && token) $("promo-state").textContent = failed.reason.message;
  }

  $("refresh")?.addEventListener("click", () => token && Promise.allSettled([loadOverview(), loadFeatures(), loadPromos(), loadInbox(), loadLogs(), loadVisitors(), loadUsers(), loadDeviceReleases()]));

  if (!API) {
    $("gate").hidden = false;
    $("gate-error").textContent = "Chưa cấu hình địa chỉ máy chủ (assets/stats-config.js).";
  } else if (token) openDashboard();
  else showGate();
})();
