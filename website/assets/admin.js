// Admin part of stats.html: the PIN gate, Pro numbers, promo codes, the contact inbox and the AI log.
// The PIN is checked by the server (secret ADMIN_PIN), which answers with a
// session token kept in sessionStorage; every admin API refuses requests without it.
// Text from the server (including what users sent to the AI) only ever goes
// into the page through textContent.
(() => {
  const T = (text, ...args) => window.adminText?.(text, ...args) || text.replace(/\{(\d+)\}/g, (_, i) => String(args[i] ?? ""));
  const API = (window.QT_STATS_URL || "").replace(/\/$/, "");
  const KEY = "swipelate-admin";
  const VIEW_KEY = "swipelate-admin-view";
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Number(n || 0).toLocaleString(window.SwipelateI18n?.getActiveLang() === "en" ? "en-US" : "vi-VN");
  const when = (ms) => (ms ? new Date(ms).toLocaleString(window.SwipelateI18n?.getActiveLang() === "en" ? "en-US" : "vi-VN", { dateStyle: "short", timeStyle: "short" }) : "–");
  const money = (v) => `${Number(v || 0).toLocaleString(window.SwipelateI18n?.getActiveLang() === "en" ? "en-US" : "vi-VN")} ₫`;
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

  function setTableLoading(containerId, msg = T("Đang tải dữ liệu…")) {
    const box = $(containerId);
    if (box) box.replaceChildren(el("p", { class: "state" }, msg));
  }

  function setTableError(containerId, msg) {
    const box = $(containerId);
    if (box) box.replaceChildren(el("p", { class: "state is-error", role: "alert" }, msg));
  }

  // Reusable client-side table pagination + search/filter controller
  const pagedControllers = new Map();
  function renderPagedTable({ containerId, pagerId, head, items, emptyText, filterFn, renderRow, defaultLimit = 25 }) {
    const container = $(containerId);
    const pager = $(pagerId);
    if (!container) return;

    let state = pagedControllers.get(containerId);
    if (!state) {
      state = { page: 1, limit: defaultLimit };
      pagedControllers.set(containerId, state);
    }
    state.items = items;
    state.head = head;
    state.emptyText = emptyText;
    state.filterFn = filterFn;
    state.renderRow = renderRow;

    const filtered = state.filterFn ? state.items.filter(state.filterFn) : state.items;
    const total = filtered.length;
    const pages = Math.max(1, Math.ceil(total / state.limit));
    if (state.page > pages) state.page = pages;
    if (state.page < 1) state.page = 1;

    const start = (state.page - 1) * state.limit;
    const slice = filtered.slice(start, start + state.limit);
    const rows = slice.map(state.renderRow);

    container.replaceChildren(
      rows.length ? tableOf(state.head, rows) : el("p", { class: "state" }, state.emptyText || T("Chưa có dữ liệu.")),
    );

    if (pager) {
      const select = el(
        "select",
        {
          "aria-label": T("Số dòng mỗi trang"),
          onchange: (e) => {
            state.limit = Number(e.target.value) || 25;
            state.page = 1;
            renderPagedTable({ containerId, pagerId, head: state.head, items: state.items, emptyText: state.emptyText, filterFn: state.filterFn, renderRow: state.renderRow, defaultLimit });
          },
        },
        ...[25, 50, 100].map((n) => {
          const opt = el("option", { value: String(n) }, String(n));
          if (n === state.limit) opt.selected = true;
          return opt;
        }),
      );
      const from = total ? start + 1 : 0;
      const to = Math.min(start + state.limit, total);
      const info = el("span", { class: "pager-info" }, total ? T("{0}–{1} / {2} dòng", fmt(from), fmt(to), fmt(total)) : T("0 dòng"));
      const prevBtn = el(
        "button",
        {
          class: "ghost-btn",
          type: "button",
          onclick: () => {
            if (state.page > 1) {
              state.page -= 1;
              renderPagedTable({ containerId, pagerId, head: state.head, items: state.items, emptyText: state.emptyText, filterFn: state.filterFn, renderRow: state.renderRow, defaultLimit });
            }
          },
        },
        T("Trước"),
      );
      prevBtn.disabled = state.page <= 1;
      const nextBtn = el(
        "button",
        {
          class: "ghost-btn",
          type: "button",
          onclick: () => {
            if (state.page < pages) {
              state.page += 1;
              renderPagedTable({ containerId, pagerId, head: state.head, items: state.items, emptyText: state.emptyText, filterFn: state.filterFn, renderRow: state.renderRow, defaultLimit });
            }
          },
        },
        T("Sau"),
      );
      nextBtn.disabled = state.page >= pages;

      pager.replaceChildren(
        el("label", { class: "pager-size" }, el("span", {}, T("Hiển thị")), select),
        el("div", { class: "pager-nav" }, info, prevBtn, nextBtn),
      );
    }
  }

  function resetPagedPage(containerId) {
    const st = pagedControllers.get(containerId);
    if (st) st.page = 1;
  }

  async function api(path, options = {}) {
    const response = await fetch(API + path, {
      ...options,
      cache: "no-store",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(options.headers || {}) },
    });
    if (response.status === 401) {
      signOut();
      throw new Error(T("Phiên quản trị đã hết, nhập lại PIN"));
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(window.adminError?.(data.error) || T("Lỗi {0}", response.status));
    return data;
  }

  // ------------------------------------------------------------ Navigation & Hash Routing
  const ROUTES = {
    overview: { groupKey: "adm-grp-overview", groupVi: T("Tổng quan"), titleKey: "adm-nav-overview", titleVi: T("Tổng quan") },
    users: { groupKey: "adm-grp-users", groupVi: T("Người dùng & Pro"), titleKey: "adm-nav-users", titleVi: T("Tài khoản") },
    payments: { groupKey: "adm-grp-users", groupVi: T("Người dùng & Pro"), titleKey: "adm-nav-payments", titleVi: T("Thanh toán") },
    plans: { groupKey: "adm-grp-users", groupVi: T("Người dùng & Pro"), titleKey: "adm-nav-plans", titleVi: T("Gói & giá") },
    promos: { groupKey: "adm-grp-users", groupVi: T("Người dùng & Pro"), titleKey: "adm-nav-promos", titleVi: T("Khuyến mãi") },
    visitors: { groupKey: "adm-grp-ops", groupVi: T("Vận hành"), titleKey: "adm-nav-visitors", titleVi: T("Thiết bị / Khách truy cập") },
    logs: { groupKey: "adm-grp-ops", groupVi: T("Vận hành"), titleKey: "adm-nav-logs", titleVi: T("Nhật ký") },
    inbox: { groupKey: "adm-grp-ops", groupVi: T("Vận hành"), titleKey: "adm-nav-inbox", titleVi: T("Hộp thư liên hệ") },
    "ai-health": { groupKey: "adm-grp-ops", groupVi: T("Vận hành"), titleKey: "adm-nav-ai", titleVi: T("Trạng thái AI") },
    features: { groupKey: "adm-grp-sys", groupVi: T("Hệ thống"), titleKey: "adm-nav-features", titleVi: T("Tính năng") },
    channels: { groupKey: "adm-grp-sys", groupVi: T("Hệ thống"), titleKey: "adm-nav-channels", titleVi: T("Kênh cập nhật") },
    audit: { groupKey: "adm-grp-sys", groupVi: T("Hệ thống"), titleKey: "adm-nav-audit", titleVi: T("Lịch sử quản trị") },
  };

  let currentRoute = "overview";

  function labelFor(key, fallback) {
    const val = window.SwipelateI18n?.t?.(key);
    return val && val !== key ? val : fallback;
  }

  function routeFromHash() {
    const raw = (location.hash || "").replace(/^#\/?/, "").split(/[?#]/)[0].trim();
    if (raw && Object.hasOwn(ROUTES, raw)) return raw;
    try {
      const saved = localStorage.getItem(VIEW_KEY);
      if (saved && Object.hasOwn(ROUTES, saved)) return saved;
    } catch {}
    return "overview";
  }

  function updateBreadcrumb(route) {
    const meta = ROUTES[route] || ROUTES.overview;
    const grpEl = $("breadcrumb-group");
    const pageEl = $("breadcrumb-page");
    const sepEl = $("breadcrumb-sep");
    const isOverview = route === "overview";
    if (grpEl) {
      grpEl.hidden = isOverview;
      grpEl.textContent = labelFor(meta.groupKey, meta.groupVi);
    }
    if (sepEl) sepEl.hidden = isOverview;
    if (pageEl) pageEl.textContent = labelFor(meta.titleKey, meta.titleVi);
  }

  function closeMobileSidebar() {
    $("app-shell")?.classList.remove("sidebar-open");
    if ($("sidebar-backdrop")) $("sidebar-backdrop").hidden = true;
    $("sidebar-toggle")?.setAttribute("aria-expanded", "false");
  }

  function openMobileSidebar() {
    $("app-shell")?.classList.add("sidebar-open");
    if ($("sidebar-backdrop")) $("sidebar-backdrop").hidden = false;
    $("sidebar-toggle")?.setAttribute("aria-expanded", "true");
  }

  function applyRoute(route, { replace = false } = {}) {
    const target = Object.hasOwn(ROUTES, route) ? route : "overview";
    currentRoute = target;
    try {
      localStorage.setItem(VIEW_KEY, target);
    } catch {}

    const targetHash = `#/${target}`;
    if (location.hash !== targetHash) {
      if (replace && history.replaceState) history.replaceState(null, "", targetHash);
      else location.hash = targetHash;
    }

    document.querySelectorAll(".admin-view[data-view]").forEach((section) => {
      section.hidden = section.dataset.view !== target;
    });

    document.querySelectorAll("#sidebar-nav .nav-item[data-route]").forEach((link) => {
      if (link.dataset.route === target) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });

    updateBreadcrumb(target);
    closeMobileSidebar();

    if (target === "visitors") {
      requestAnimationFrame(() => window.statsRedraw?.());
    }
  }

  function navigateTo(route) {
    applyRoute(route, { replace: false });
    window.scrollTo(0, 0);
  }

  window.addEventListener("hashchange", () => {
    if (!$("dash")?.hidden) applyRoute(routeFromHash(), { replace: true });
  });

  window.addEventListener("swipelate-lang-changed", () => {
    updateBreadcrumb(currentRoute);
    if (token) {
      renderOverview();
      renderFeatures();
      renderPromosSection();
      renderRedemptionsSection();
      renderInboxSection();
      renderLogsSection();
      renderVisitorsSection();
      renderAccountsSection();
      renderDevicePicker();
      renderRollouts();
      renderDeviceReleasesSection();
    }
    renderDeviceSelection();
    renderReleaseOptions();
  });

  $("sidebar-toggle")?.addEventListener("click", () => {
    if ($("app-shell")?.classList.contains("sidebar-open")) closeMobileSidebar();
    else openMobileSidebar();
  });
  $("sidebar-close")?.addEventListener("click", closeMobileSidebar);
  $("sidebar-backdrop")?.addEventListener("click", closeMobileSidebar);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("app-shell")?.classList.contains("sidebar-open")) closeMobileSidebar();
  });

  // ------------------------------------------------------------ Shell Gate / Sign Out
  function setChromeAuthed(authed) {
    $("app-shell")?.classList.toggle("is-authed", authed);
    if ($("admin-sidebar")) $("admin-sidebar").hidden = !authed;
    document.querySelectorAll(".topbar-dash-only").forEach((node) => {
      node.hidden = !authed;
    });
    document.querySelectorAll(".topbar-gate-only").forEach((node) => {
      node.hidden = authed;
    });
    if (!authed) closeMobileSidebar();
  }

  function showGate(message = "") {
    setChromeAuthed(false);
    $("dash").hidden = true;
    $("gate").hidden = false;
    $("gate-error").textContent = message;
    $("gate-pin").value = "";
    $("gate-pin").focus();
  }

  function setDashError(message = "") {
    const banner = $("dash-error");
    if (!banner) return;
    banner.textContent = message;
    banner.hidden = !message;
  }

  function signOut() {
    if (token) fetch(API + "/admin/logout", { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {});
    token = "";
    try {
      sessionStorage.removeItem(KEY);
    } catch {}
    setDashError("");
    showGate();
  }

  window.SwipelateAdmin = {
    headers: () => (token ? { authorization: `Bearer ${token}` } : {}),
    signOut,
    refreshOverview: () => (token ? loadOverview() : Promise.resolve()),
    refreshUsers: () => (token ? loadUsers() : Promise.resolve()),
  };

  // ------------------------------------------------------------ Overview Aggregation State
  const ovState = {
    overview: null,
    downloads: null,
    strangers: null,
    payments: null,
    revenue: null,
    pendingPayments: 0,
    aiHealth: null,
    audit: null,
    inboxMessages: [],
    logs: [],
  };

  function renderOverviewPanels() {
    const o = ovState.overview;
    if (o) {
      if ($("kpi-users-val")) $("kpi-users-val").textContent = fmt(o.users);
      if ($("kpi-users-meta")) $("kpi-users-meta").textContent = T("+{0} trong 30 ngày", fmt(o.users_recent));
      if ($("kpi-pro-val")) $("kpi-pro-val").textContent = fmt(o.pro);
      if ($("kpi-pro-meta")) $("kpi-pro-meta").textContent = T("{0} người dùng mã", fmt(o.redeemers));
      if ($("kpi-inbox-val")) $("kpi-inbox-val").textContent = fmt(o.contact_new);
      if ($("kpi-inbox-meta")) $("kpi-inbox-meta").textContent = o.contact_new > 0 ? T("cần xem xét") : T("không có tin mới");

      const badge = $("nav-inbox-badge");
      if (badge) {
        badge.textContent = fmt(o.contact_new);
        badge.hidden = !o.contact_new;
      }
      const payBadge = $("nav-payments-badge");
      if (payBadge) {
        const rp = Number(o.refund_pending || 0);
        payBadge.textContent = fmt(rp);
        payBadge.hidden = !rp;
      }

      const monthRow = Array.isArray(ovState.revenue) ? ovState.revenue.find((r) => r.month === o.month) : null;
      const monthRev = monthRow ? monthRow.revenue_vnd : 0;
      if ($("kpi-rev-val")) $("kpi-rev-val").textContent = money(monthRev);
      if ($("kpi-rev-meta")) $("kpi-rev-meta").textContent = T("Tổng {0} · {1} đơn", money(o.revenue_vnd), fmt(o.payments));
    }

    if (ovState.downloads) {
      if ($("kpi-dl-val")) $("kpi-dl-val").textContent = ovState.downloads.totalText;
      if ($("kpi-dl-meta")) $("kpi-dl-meta").textContent = ovState.downloads.metaText;
    }

    // Needs attention
    const attentionEl = $("overview-attention");
    if (attentionEl) {
      const items = [];
      if (o && o.refund_pending > 0) {
        items.push({
          sev: "warn",
          href: "#/payments",
          title: T("{0} yêu cầu hoàn tiền chờ xử lý", fmt(o.refund_pending)),
          meta: T("Yêu cầu hoàn tiền"),
        });
      }
      if (o && o.contact_new > 0) {
        items.push({
          sev: "warn",
          href: "#/inbox",
          title: T("{0} tin nhắn liên hệ chưa xử lý", fmt(o.contact_new)),
          meta: T("Hộp thư liên hệ"),
        });
      }
      if (ovState.aiHealth) {
        if (!ovState.aiHealth.secret_set) {
          items.push({
            sev: "err",
            href: "#/ai-health",
            title: T("Chưa cấu hình secret Anthropic cho Trau chuốt Pro"),
            meta: T("Trạng thái AI"),
          });
        } else if (ovState.aiHealth.last_result && ovState.aiHealth.last_result.category !== "ok") {
          const cat = ovState.aiHealth.last_result.category;
          items.push({
            sev: cat === "auth_failed" ? "err" : "warn",
            href: "#/ai-health",
            title: T("Cảnh báo AI gần nhất: {0}", cat),
            meta: T("Ghi nhận lúc {0}", when(ovState.aiHealth.last_result.at)),
          });
        }
      }
      if (ovState.pendingPayments > 0) {
        items.push({
          sev: "warn",
          href: "#/payments",
          title: T("{0} giao dịch đang chờ thanh toán", fmt(ovState.pendingPayments)),
          meta: T("Thanh toán"),
        });
      }
      if (ovState.strangers && ovState.strangers > 0) {
        items.push({
          sev: "warn",
          href: "#/visitors",
          title: T("{0} thiết bị lạ truy cập trong 30 ngày", fmt(ovState.strangers)),
          meta: T("Thiết bị / Khách truy cập"),
        });
      }

      if (!items.length && o) {
        attentionEl.replaceChildren(
          el(
            "div",
            { class: "feed-item sev-ok" },
            el(
              "div",
              { class: "feed-main" },
              el("span", { class: "feed-title" }, T("Hệ thống ổn định")),
              el("span", { class: "feed-meta" }, T("Không có mục cần xử lý ngay.")),
            ),
          ),
        );
      } else if (items.length) {
        attentionEl.replaceChildren(
          ...items.map((it) =>
            el(
              "a",
              { class: `feed-item sev-${it.sev}`, href: it.href },
              el("div", { class: "feed-main" }, el("span", { class: "feed-title" }, it.title), el("span", { class: "feed-meta" }, it.meta)),
            ),
          ),
        );
      }
    }

    // Recent activity
    const activityEl = $("overview-activity");
    if (activityEl) {
      const feed = [];
      for (const p of ovState.payments || []) {
        const ts = p.paid_at || p.created_at || 0;
        feed.push({
          at: ts,
          href: "#/payments",
          title: T("Thanh toán {0} · {1}", p.plan || "", p.email || ""),
          meta: `${p.currency === "VND" ? money(p.amount) : `${p.amount} ${p.currency}`} · ${p.status} · ${when(ts)}`,
        });
      }
      for (const a of ovState.audit || []) {
        feed.push({
          at: a.at || 0,
          href: "#/audit",
          title: T("Quản trị: {0} (ID {1})", a.action, a.user_id),
          meta: `${a.reason || ""} · ${when(a.at)}`,
        });
      }
      for (const m of ovState.inboxMessages || []) {
        feed.push({
          at: m.at || 0,
          href: "#/inbox",
          title: T("Liên hệ: {0}", m.email || m.name || T("Ẩn danh")),
          meta: `${(m.message || "").slice(0, 70)} · ${when(m.at)}`,
        });
      }
      for (const l of ovState.logs || []) {
        feed.push({
          at: l.at || 0,
          href: "#/logs",
          title: T("Trau chuốt: {0}", l.email),
          meta: `${fmt(l.input_tokens)}/${fmt(l.output_tokens)} token · ${when(l.at)}`,
        });
      }
      feed.sort((a, b) => b.at - a.at);
      const top = feed.slice(0, 8);
      activityEl.replaceChildren(
        top.length
          ? el(
              "div",
              { class: "panel-list" },
              ...top.map((it) =>
                el(
                  "a",
                  { class: "feed-item", href: it.href },
                  el("div", { class: "feed-main" }, el("span", { class: "feed-title" }, it.title), el("span", { class: "feed-meta" }, it.meta)),
                ),
              ),
            )
          : el("p", { class: "state" }, T("Chưa có hoạt động gần đây.")),
      );
    }
  }

  window.SwipelateAdmin.navigate = navigateTo;
  window.SwipelateAdmin.setStatsSummary = (summary) => {
    ovState.downloads = summary;
    renderOverviewPanels();
  };
  window.SwipelateAdmin.reportProState = (patch) => {
    Object.assign(ovState, patch);
    renderOverviewPanels();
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
      if (!response.ok) throw new Error(window.adminError?.(data.error) || T("Lỗi {0}", response.status));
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
  function renderOverview() {
    const o = ovState.overview;
    if (!o) return;
    const kpis = $("overview-kpis");
    if (kpis) kpis.setAttribute("aria-busy", "false");

    const tiles = $("pro-tiles");
    const set = (k, v) => (tiles.querySelector(`[data-k="${k}"]`).textContent = v);
    set("users", fmt(o.users));
    set("users-meta", T("+{0} trong 30 ngày", fmt(o.users_recent)));
    set("pro", fmt(o.pro));
    set("pro-meta", T("{0} lần trả phí · {1} đ · {2} người dùng mã", fmt(o.payments), fmt(o.revenue_vnd), fmt(o.redeemers)));
    set("calls", fmt(o.month_calls));
    set("calls-meta", T("{0} người, tháng {1}", fmt(o.month_users), o.month));
    set("cost", `$${Number(o.month_cost_usd || 0).toFixed(4)}`);
    set("cost-meta", T("{0} token vào · {1} token ra", fmt(o.month_input_tokens), fmt(o.month_output_tokens)));
    $("inbox-note").textContent = T("{0} tin chưa xử lý · giữ 180 ngày", fmt(o.contact_new));

    const dailyItems = [...(o.daily || [])].reverse();
    renderPagedTable({
      containerId: "pro-daily",
      pagerId: "pro-daily-pager",
      head: [[T("Ngày")], [T("Lượt"), 1], [T("Người dùng"), 1]],
      items: dailyItems,
      emptyText: T("Chưa có lượt nào."),
      renderRow: (d) => el("tr", {}, el("td", {}, d.day), el("td", { class: "num" }, fmt(d.calls)), el("td", { class: "num" }, fmt(d.users))),
    });
    renderOverviewPanels();
  }

  async function loadOverview() {
    ovState.overview = await api("/admin/overview");
    renderOverview();
  }

  // ------------------------------------------------------------ promo codes
  const form = $("promo-form");
  let cachedPromos = [];
  let cachedPromosNow = Date.now();
  let cachedRedemptions = [];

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
    if (!p.active) return [T("Đã tắt"), "off"];
    if (p.starts_at && p.starts_at > now) return [T("Chưa tới ngày"), "off"];
    if (p.expires_at && p.expires_at < now) return [T("Hết hạn"), "off"];
    if (p.max_uses && p.used >= p.max_uses) return [T("Hết lượt"), "off"];
    return [T("Đang dùng được"), "on"];
  }

  function renderPromosTable() {
    const q = ($("promo-search")?.value || "").trim().toLowerCase();
    const st = $("promo-status-filter")?.value || "";
    renderPagedTable({
      containerId: "promo-table",
      pagerId: "promo-pager",
      head: [[T("Mã")], [T("Ngày Pro"), 1], [T("Bắt đầu")], [T("Hết hạn")], [T("Đã dùng"), 1], [T("Người dùng"), 1], [T("Lần cuối")], [T("Trạng thái")]],
      items: cachedPromos,
      emptyText: T("Không có mã khuyến mãi phù hợp."),
      filterFn: (p) => {
        const [, cls] = promoState(p, cachedPromosNow);
        if (st && cls !== st) return false;
        if (q) {
          const hay = `${p.code} ${p.note || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      },
      renderRow: (p) => {
        const [label, cls] = promoState(p, cachedPromosNow);
        const count = el("button", { class: "link-btn", type: "button", onclick: (e) => (e.stopPropagation(), loadRedemptions(p.code)) }, fmt(p.redeemers));
        return el(
          "tr",
          { class: "clickable", onclick: () => fillForm(p), title: T("Bấm để sửa") },
          el("td", {}, el("b", {}, p.code), p.note ? el("div", { class: "meta" }, p.note) : ""),
          el("td", { class: "num" }, p.days),
          el("td", {}, when(p.starts_at)),
          el("td", {}, when(p.expires_at)),
          el("td", { class: "num" }, p.max_uses ? `${fmt(p.used)} / ${fmt(p.max_uses)}` : fmt(p.used)),
          el("td", { class: "num" }, count),
          el("td", {}, when(p.last_at)),
          el("td", {}, el("span", { class: `badge ${cls}` }, label)),
        );
      },
    });
  }

  let cachedPromosLoaded = false;
  let cachedRedemptionsCode = "";
  let cachedRedemptionsLoaded = false;

  function renderPromosSection() {
    if (!cachedPromosLoaded) return;
    const total = cachedPromos.reduce((sum, p) => sum + p.redeemers, 0);
    $("promo-summary").textContent = T("{0} mã · {1} lượt dùng", cachedPromos.length, fmt(total));
    renderPromosTable();
  }

  async function loadPromos() {
    setTableLoading("promo-table");
    try {
      const { promos, now } = await api("/admin/promos");
      cachedPromos = promos;
      cachedPromosNow = now;
      cachedPromosLoaded = true;
      renderPromosSection();
    } catch (error) {
      cachedPromosLoaded = false;
      setTableError("promo-table", error.message);
      throw error;
    }
  }

  function renderRedemptionsTable() {
    const q = ($("redeem-search")?.value || "").trim().toLowerCase();
    renderPagedTable({
      containerId: "redeem-table",
      pagerId: "redeem-pager",
      head: [["Email"], [T("Dùng lúc")], [T("Pro tới")]],
      items: cachedRedemptions,
      emptyText: T("Chưa ai dùng mã này."),
      filterFn: (r) => !q || String(r.email || "").toLowerCase().includes(q),
      renderRow: (r) => el("tr", {}, el("td", {}, r.email), el("td", {}, when(r.at)), el("td", {}, when(r.pro_until))),
    });
  }

  function renderRedemptionsSection() {
    if (!cachedRedemptionsLoaded) return;
    $("redeem-title").textContent = T("Người đã dùng mã {0} ({1})", cachedRedemptionsCode, fmt(cachedRedemptions.length));
    renderRedemptionsTable();
  }

  async function loadRedemptions(code) {
    $("redeem-card").hidden = false;
    setTableLoading("redeem-table");
    const { redemptions } = await api(`/admin/redemptions?code=${encodeURIComponent(code)}`);
    cachedRedemptions = redemptions;
    cachedRedemptionsCode = code;
    cachedRedemptionsLoaded = true;
    resetPagedPage("redeem-table");
    renderRedemptionsSection();
    $("redeem-card").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  $("promo-search")?.addEventListener("input", () => {
    resetPagedPage("promo-table");
    renderPromosTable();
  });
  $("promo-status-filter")?.addEventListener("change", () => {
    resetPagedPage("promo-table");
    renderPromosTable();
  });
  $("redeem-search")?.addEventListener("input", () => {
    resetPagedPage("redeem-table");
    renderRedemptionsTable();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    $("promo-state").textContent = T("Đang lưu…");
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
      $("promo-state").textContent = T("Đã lưu mã {0}.", form.code.value.trim().toLowerCase());
      await loadPromos();
    } catch (error) {
      $("promo-state").textContent = error.message;
    }
  });

  // ------------------------------------------------------------ contact inbox (cursor-paged)
  const TOPIC = () => ({ feedback: T("Góp ý"), bug: T("Báo lỗi"), question: T("Câu hỏi"), billing: T("Tài khoản, thanh toán"), license: T("Giấy phép"), other: T("Khác") });
  let inboxCursors = [0];
  let inboxPageIndex = 0;
  let cachedInboxMessages = [];

  function renderInboxTable() {
    const q = ($("inbox-search")?.value || "").trim().toLowerCase();
    const list = q
      ? cachedInboxMessages.filter((m) =>
          `${m.name || ""} ${m.email || ""} ${m.message || ""} ${TOPIC()[m.topic] || m.topic || ""}`.toLowerCase().includes(q),
        )
      : cachedInboxMessages;

    const rows = list.map((m) => {
      const done = m.status === "done";
      const toggle = el("button", { class: "btn-mini", type: "button" }, done ? T("Mở lại") : T("Đã xử lý"));
      toggle.addEventListener("click", async () => {
        toggle.disabled = true;
        try {
          await api("/admin/contact", { method: "POST", body: JSON.stringify({ id: m.id, status: done ? "new" : "done" }) });
          await Promise.allSettled([loadInbox(), loadOverview()]);
        } catch (error) {
          toggle.textContent = error.message;
          toggle.disabled = false;
        }
      });
      const who = [m.name, m.email].filter(Boolean).join(" · ") || T("Không để lại email");
      const reply = m.email
        ? el("a", { class: "link-btn", href: `mailto:${encodeURIComponent(m.email)}?subject=${encodeURIComponent(T("Swipelate: trả lời liên hệ"))}` }, T("Trả lời"))
        : "";
      return el(
        "tr",
        {},
        el("td", {}, el("span", { class: `badge ${done ? "off" : "warn"}` }, done ? T("Đã xử lý") : T("Mới"))),
        el("td", {}, when(m.at)),
        el("td", {}, TOPIC()[m.topic] || m.topic || "–"),
        el("td", {}, who, m.version ? el("div", { class: "meta" }, `app ${m.version} · ${m.lang || ""}`) : ""),
        el("td", { class: "cell-msg" }, m.message),
        el("td", {}, el("div", { class: "row-actions" }, toggle, reply)),
      );
    });

    $("inbox").replaceChildren(
      rows.length
        ? tableOf([[T("Trạng thái")], [T("Thời gian")], [T("Chủ đề")], [T("Người gửi")], [T("Nội dung")], [T("Thao tác")]], rows)
        : el("p", { class: "state" }, T("Không có tin nào.")),
    );
  }

  let cachedInboxLoaded = false;

  function renderInboxSection() {
    if (!cachedInboxLoaded) return;
    renderInboxTable();
    if ($("inbox-page")) $("inbox-page").textContent = T("Trang {0} · {1} dòng", inboxPageIndex + 1, fmt(cachedInboxMessages.length));
  }

  async function loadInbox(reset = false) {
    if (reset) {
      inboxCursors = [0];
      inboxPageIndex = 0;
    }
    const limit = Number($("inbox-limit")?.value) || 50;
    const before = inboxCursors[inboxPageIndex] || 0;
    setTableLoading("inbox");
    try {
      const params = new URLSearchParams({ limit: String(limit), status: $("inbox-filter").value });
      if (before) params.set("before", String(before));
      const { messages } = await api(`/admin/contact?${params}`);
      cachedInboxMessages = messages;
      cachedInboxLoaded = true;
      if (inboxPageIndex === 0) {
        ovState.inboxMessages = messages.slice(0, 8);
        renderOverviewPanels();
      }
      renderInboxSection();

      const hasMore = messages.length >= limit;
      if (hasMore && messages.length) {
        inboxCursors[inboxPageIndex + 1] = messages[messages.length - 1].id;
      } else {
        inboxCursors.length = inboxPageIndex + 1;
      }
      if ($("inbox-prev")) $("inbox-prev").disabled = inboxPageIndex <= 0;
      if ($("inbox-next")) $("inbox-next").disabled = !hasMore;
    } catch (error) {
      cachedInboxLoaded = false;
      setTableError("inbox", error.message);
      throw error;
    }
  }

  $("inbox-filter")?.addEventListener("change", () => loadInbox(true).catch(() => {}));
  $("inbox-limit")?.addEventListener("change", () => loadInbox(true).catch(() => {}));
  $("inbox-search")?.addEventListener("input", renderInboxTable);
  $("inbox-prev")?.addEventListener("click", () => {
    if (inboxPageIndex > 0) {
      inboxPageIndex -= 1;
      loadInbox(false).catch(() => {});
    }
  });
  $("inbox-next")?.addEventListener("click", () => {
    if (inboxCursors[inboxPageIndex + 1]) {
      inboxPageIndex += 1;
      loadInbox(false).catch(() => {});
    }
  });

  // ------------------------------------------------------------ AI log (cursor-paged)
  let logsCursors = [0];
  let logsPageIndex = 0;
  let query = "";
  let cachedLogs = [];
  let cachedLogDays = 7;
  let cachedLogsLoaded = false;

  function renderLogsSection() {
    if (!cachedLogsLoaded) return;
    $("logs-note").textContent = T("Các lần Trau chuốt qua máy chủ (giữ {0} ngày): tài khoản, thời gian và số token; từ 0.1.43 không lưu nội dung mới, log cũ có thể còn nội dung đến khi hết hạn", cachedLogDays);
    const rows = cachedLogs.map((l) =>
      el(
        "tr",
        {},
        el("td", {}, when(l.at)),
        el("td", {}, l.email),
        el("td", { class: "num" }, fmt(l.input_tokens)),
        el("td", { class: "num" }, fmt(l.output_tokens)),
        el("td", { class: "num" }, fmt((l.input_tokens || 0) + (l.output_tokens || 0))),
      ),
    );
    $("logs").replaceChildren(
      rows.length
        ? tableOf([[T("Thời gian")], ["Email"], [T("Token vào"), 1], [T("Token ra"), 1], [T("Tổng token"), 1]], rows)
        : el("p", { class: "state" }, query ? T("Không tìm thấy.") : T("Chưa có lượt nào.")),
    );
    if ($("logs-page")) $("logs-page").textContent = T("Trang {0} · {1} dòng", logsPageIndex + 1, fmt(cachedLogs.length));
  }

  async function loadLogs(reset = false) {
    if (reset) {
      logsCursors = [0];
      logsPageIndex = 0;
    }
    const limit = Number($("logs-limit")?.value) || 50;
    const before = logsCursors[logsPageIndex] || 0;
    setTableLoading("logs");
    try {
      const params = new URLSearchParams({ limit: String(limit), q: query });
      if (before) params.set("before", String(before));
      const { logs, log_days } = await api(`/admin/polish-logs?${params}`);
      cachedLogs = logs;
      cachedLogDays = log_days;
      cachedLogsLoaded = true;
      if (logsPageIndex === 0 && !query) {
        ovState.logs = logs.slice(0, 8);
        renderOverviewPanels();
      }
      renderLogsSection();
      const hasMore = logs.length >= limit;
      if (hasMore && logs.length) {
        logsCursors[logsPageIndex + 1] = logs[logs.length - 1].id;
      } else {
        logsCursors.length = logsPageIndex + 1;
      }
      if ($("logs-prev")) $("logs-prev").disabled = logsPageIndex <= 0;
      if ($("logs-next")) $("logs-next").disabled = !hasMore;
    } catch (error) {
      cachedLogsLoaded = false;
      setTableError("logs", error.message);
      throw error;
    }
  }

  $("logs-search").addEventListener("submit", (event) => {
    event.preventDefault();
    query = event.target.q.value.trim();
    loadLogs(true).catch(() => {});
  });
  $("logs-limit")?.addEventListener("change", () => loadLogs(true).catch(() => {}));
  $("logs-prev")?.addEventListener("click", () => {
    if (logsPageIndex > 0) {
      logsPageIndex -= 1;
      loadLogs(false).catch(() => {});
    }
  });
  $("logs-next")?.addEventListener("click", () => {
    if (logsCursors[logsPageIndex + 1]) {
      logsPageIndex += 1;
      loadLogs(false).catch(() => {});
    }
  });
  $("admin-signout").addEventListener("click", signOut);

  // ------------------------------------------------------------ feature switches
  const FEATURE_NAMES = () => ({
    polish: [T("Trau chuốt qua Swipelate"), T("Tắt: ai đăng nhập cũng dùng được, không trừ lượt thử, vẫn giữ trần 200 lượt/ngày. Tốn tiền AI của bạn.")],
    live: [T("Dịch thời gian thực"), T("Chạy trên máy người dùng; bật thì app đòi Pro trước khi mở.")],
  });

  let cachedFeatures = null;

  function renderFeatures() {
    if (!cachedFeatures) return;
    $("features-list").replaceChildren(
      ...cachedFeatures.map((f) => {
        const [title, hint] = FEATURE_NAMES()[f.name] || [f.name, ""];
        const box = el("input", {
          type: "checkbox",
          onchange: async (event) => {
            const on = event.target.checked;
            event.target.disabled = true;
            $("features-state").textContent = T("Đang lưu…");
            try {
              await loadFeatures(await api("/admin/features", { method: "POST", body: JSON.stringify({ name: f.name, pro_only: on }) }));
              $("features-state").textContent = T("Đã lưu: {0} {1}", title, on ? T("cần Pro") : T("miễn phí"));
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
          f.pro_only ? T("cần Pro") : T("miễn phí"),
          el("span", { class: "meta" }, ` · ${hint}${f.updated_at ? T(" · sửa lúc {0}", when(f.updated_at)) : ""}`),
        );
      }),
    );
  }

  async function loadFeatures(data) {
    const { features } = data || (await api("/admin/features"));
    cachedFeatures = features;
    renderFeatures();
  }

  // Short device name from the browser's user agent, or the app's OS.
  function device(v) {
    if (v.kind === "app") return `App ${v.version || "?"} · ${{ windows: "Windows", macos: "macOS", linux: "Linux" }[v.os] || v.os || "?"}`;
    const ua = v.ua || "";
    const os = /Windows NT 10/.test(ua) ? "Windows 10/11" : /Windows/.test(ua) ? "Windows" : /iPhone/.test(ua) ? "iPhone"
      : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "?";
    const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /CocCoc/.test(ua) ? T("Cốc Cốc") : /Firefox\//.test(ua) ? "Firefox"
      : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : ua.slice(0, 30) || "?";
    return `Web · ${browser} · ${os}${/Mobi/.test(ua) ? T(" (điện thoại)") : ""}`;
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

  // Computer names are optional; preserve legacy and explicitly opted-in records.
  // Current app pings send a random ID, version and OS; names require opt-in. Browser models come from the user agent.
  function deviceName(v) {
    if (v.name) return v.name;
    const model = /Android [\d.]+; (?:[a-z]{2}-[a-z]{2}; )?([^;)]+?)(?: Build|\))/i.exec(v.ua || "");
    return model && model[1] !== "K" ? model[1] : "";
  }

  // ------------------------------------------------------------ Registered accounts (client-paged)
  let cachedAccounts = [];

  function accountPlanStatus(u, now) {
    if (u.pro_until > now) return "pro";
    if (u.pro_until) return "expired";
    return "free";
  }

  function renderAccountsTable() {
    const now = Date.now();
    const q = ($("accounts-search")?.value || "").trim().toLowerCase();
    const status = $("accounts-status")?.value || "";
    const filtered = cachedAccounts.filter((u) => {
      if (status && accountPlanStatus(u, now) !== status) return false;
      if (q && !String(u.email || "").toLowerCase().includes(q)) return false;
      return true;
    });

    const st = pagedControllers.get("accounts-table") || { page: 1, limit: 25 };
    pagedControllers.set("accounts-table", st);
    const total = filtered.length;
    const pages = Math.max(1, Math.ceil(total / st.limit));
    if (st.page > pages) st.page = pages;
    const start = (st.page - 1) * st.limit;
    const slice = filtered.slice(start, start + st.limit);

    const rows = slice.map((u) =>
      el(
        "tr",
        {},
        el("td", {}, u.email),
        el("td", {}, when(u.created_at)),
        el("td", {}, u.pro_until > now ? T("Pro đến {0}", when(u.pro_until)) : u.pro_until ? T("Hết hạn Pro") : T("Miễn phí")),
        el("td", { class: "num" }, fmt(u.trial_left)),
      ),
    );
    $("accounts-table").replaceChildren(
      rows.length
        ? tableOf([["Email"], [T("Đăng ký lúc")], [T("Gói")], [T("Lượt dùng thử còn"), true]], rows)
        : el("p", { class: "state" }, cachedAccounts.length ? T("Không tìm thấy tài khoản phù hợp.") : T("Chưa có tài khoản nào.")),
    );

    const pager = $("accounts-pager");
    if (pager) {
      const select = el(
        "select",
        {
          "aria-label": T("Số dòng mỗi trang"),
          onchange: (e) => {
            st.limit = Number(e.target.value) || 25;
            st.page = 1;
            renderAccountsTable();
          },
        },
        ...[25, 50, 100].map((n) => {
          const opt = el("option", { value: String(n) }, String(n));
          if (n === st.limit) opt.selected = true;
          return opt;
        }),
      );
      const from = total ? start + 1 : 0;
      const to = Math.min(start + st.limit, total);
      const prevBtn = el("button", { class: "ghost-btn", type: "button", onclick: () => { if (st.page > 1) { st.page -= 1; renderAccountsTable(); } } }, T("Trước"));
      prevBtn.disabled = st.page <= 1;
      const nextBtn = el("button", { class: "ghost-btn", type: "button", onclick: () => { if (st.page < pages) { st.page += 1; renderAccountsTable(); } } }, T("Sau"));
      nextBtn.disabled = st.page >= pages;
      pager.replaceChildren(
        el("label", { class: "pager-size" }, el("span", {}, T("Hiển thị")), select),
        el("div", { class: "pager-nav" }, el("span", { class: "pager-info" }, total ? T("{0}–{1} / {2} dòng", fmt(from), fmt(to), fmt(total)) : T("0 dòng")), prevBtn, nextBtn),
      );
    }
  }

  let cachedAccountsLoaded = false;

  function renderAccountsSection() {
    if (!cachedAccountsLoaded) return;
    $("users-title").textContent = T("Tài khoản đã đăng ký ({0})", fmt(cachedAccounts.length));
    renderAccountsTable();
  }

  async function loadUsers() {
    setTableLoading("accounts-table");
    try {
      const { users } = await api("/admin/users");
      cachedAccounts = users;
      cachedAccountsLoaded = true;
      renderAccountsSection();
    } catch (error) {
      cachedAccountsLoaded = false;
      setTableError("accounts-table", error.message);
      throw error;
    }
  }

  $("accounts-search")?.addEventListener("input", () => {
    resetPagedPage("accounts-table");
    renderAccountsTable();
  });
  $("accounts-status")?.addEventListener("change", () => {
    resetPagedPage("accounts-table");
    renderAccountsTable();
  });

  // ------------------------------------------------------------ Visitors (client-paged)
  let cachedVisitors = [];
  let cachedVisitorsMine = new Set();
  let cachedVisitorsIsMine = () => false;

  function renderVisitorsTable() {
    const others = $("visitors-others").checked;
    const q = ($("visitors-search")?.value || "").trim().toLowerCase();
    renderPagedTable({
      containerId: "visitors-table",
      pagerId: "visitors-pager",
      head: [[T("Lúc")], [T("Tên máy (tự nguyện) / mẫu máy")], [T("Thiết bị")], ["IP"], [T("Vị trí")], [T("Nhà mạng")], [T("Mã máy")], [""]],
      items: cachedVisitors,
      emptyText: T("Chưa có lượt nào."),
      filterFn: (v) => {
        if (others && cachedVisitorsIsMine(v)) return false;
        if (q) {
          const hay = `${deviceName(v)} ${device(v)} ${v.ip || ""} ${v.city || ""} ${v.country || ""} ${v.isp || ""} ${v.id || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      },
      renderRow: (v) =>
        el(
          "tr",
          cachedVisitorsIsMine(v) ? { title: T("Máy của bạn") } : { class: "other-ip", title: T("Máy lạ") },
          el("td", {}, when(v.at)),
          el("td", {}, deviceName(v) || "?"),
          el("td", {}, device(v)),
          el("td", {}, v.ip || "?"),
          el("td", {}, [v.city, v.country].filter(Boolean).join(", ") || "?"),
          el("td", {}, v.isp || ""),
          el("td", { title: v.id }, v.kind === "app" ? el("button", {type: "button", class: "btn-mini", onclick: () => {
            navigateTo("channels"); selectDevice(v); $("release-device").focus();
          }}, v.id.slice(0, 8)) : v.id.slice(0, 8)),
          el(
            "td",
            {},
            el("button", { class: "btn-mini", type: "button", onclick: () => toggleMine(v.id, !cachedVisitorsMine.has(v.id)) }, cachedVisitorsMine.has(v.id) ? T("Bỏ đánh dấu") : T("Máy tôi")),
          ),
        ),
    });
  }

  let cachedVisitorsLoaded = false;
  let cachedVisitorsStrangers = 0;
  let cachedVisitorsMe = "";

  function renderVisitorsSection() {
    if (!cachedVisitorsLoaded) return;
    $("visitors-note").textContent = T(
      "{0} lượt · {1} máy lạ · {2} máy của bạn · IP hiện tại: {3}",
      fmt(cachedVisitors.length),
      fmt(cachedVisitorsStrangers),
      fmt(cachedVisitorsMine.size),
      cachedVisitorsMe || "?",
    );
    renderVisitorsTable();
  }

  async function loadVisitors() {
    setTableLoading("visitors-table");
    try {
      const kind = $("visitors-filter").value;
      await uploadLocalMarks().catch(() => {});
      const { visitors, me } = await api(`/admin/visitors?kind=${kind}&limit=500`);
      const mine = new Set(visitors.filter((v) => v.mine).map((v) => v.id));
      // Until a machine is marked, the one on this page's IP counts as the owner's.
      const isMine = (v) => mine.has(v.id) || (!mine.size && v.ip === me);
      const strangers = new Set(visitors.filter((v) => !isMine(v)).map((v) => v.id)).size;

      $("release-devices")?.replaceChildren(...[...new Set(visitors.filter(v => v.kind === "app").map(v => v.id))].map(id => el("option", {value: id})));
      cachedVisitors = visitors;
      cachedVisitorsMine = mine;
      cachedVisitorsIsMine = isMine;
      cachedVisitorsStrangers = strangers;
      cachedVisitorsMe = me || "";
      cachedVisitorsLoaded = true;
      ovState.strangers = strangers;
      renderOverviewPanels();
      renderVisitorsSection();
    } catch (error) {
      cachedVisitorsLoaded = false;
      setTableError("visitors-table", error.message);
      throw error;
    }
  }

  $("visitors-filter")?.addEventListener("change", () => {
    resetPagedPage("visitors-table");
    loadVisitors().catch(() => {});
  });
  $("visitors-others")?.addEventListener("change", () => {
    resetPagedPage("visitors-table");
    renderVisitorsTable();
  });
  $("visitors-search")?.addEventListener("input", () => {
    resetPagedPage("visitors-table");
    renderVisitorsTable();
  });

  const displayDeviceName = d => d.nickname || d.name || (d.id || d.device_id).slice(0, 8);
  let pickerOffset = 0, pickerGeneration = 0, pickerDevices = [], pickerLoading = false;
  let namesEditable = false, releasesEditable = false, releaseSaving = false, releaseRequest = null;
  const selectedDevices = new Map();
  function removeDeviceIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [key, value] of Object.entries({viewBox:"0 0 16 16", width:"14", height:"14", fill:"none", stroke:"currentColor", "stroke-width":"1.5", "aria-hidden":"true"})) svg.setAttribute(key, value);
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", "m4 4 8 8m0-8-8 8"); svg.append(path); return svg;
  }
  function renderDeviceSelection() {
    const count = selectedDevices.size;
    $("device-selected-count").textContent = T("Đã chọn {0}/200 máy", count);
    $("device-selection-clear").disabled = !count;
    $("release-save").disabled = !count || !releasesEditable || releaseSaving;
    $("device-name-save").disabled = count !== 1 || !namesEditable;
    $("device-nickname").disabled = count !== 1 || !namesEditable;
    $("device-name-state").textContent = !namesEditable ? T("Chủ dự án cần chạy migration server/device-names.sql.") : count !== 1 ? T("Chọn một máy để sửa biệt danh.") : "";
    $("device-picker-all").disabled = pickerLoading || !pickerDevices.length;
    const checked = pickerDevices.filter(d => selectedDevices.has(d.id)).length;
    $("device-picker-all").checked = !!pickerDevices.length && checked === pickerDevices.length;
    $("device-picker-all").indeterminate = checked > 0 && checked < pickerDevices.length;
    for (const input of $("device-picker").querySelectorAll("input")) input.checked = selectedDevices.has(input.value);
    $("device-selected").replaceChildren(...[...selectedDevices].map(([id, d]) =>
      el("button", {type: "button", class: "device-chip", title: id, "aria-label": T("Bỏ chọn {0}", displayDeviceName(d)), onclick: () => {
        selectedDevices.delete(id); syncNickname(); renderDeviceSelection();
      }}, el("span", {}, displayDeviceName(d)), removeDeviceIcon())));
  }
  function syncNickname() {
    const d = selectedDevices.size === 1 ? selectedDevices.values().next().value : null;
    $("device-nickname").value = d?.nickname || "";
  }
  function selectDevice(d) {
    const id = d.id || d.device_id;
    if (!selectedDevices.has(id) && selectedDevices.size >= 200) {
      $("release-state").textContent = T("Chỉ được chọn tối đa 200 máy."); return;
    }
    selectedDevices.set(id, d);
    $("release-device").value = id;
    syncNickname(); renderDeviceSelection();
  }
  let pickerLoaded = false;

  function renderDevicePicker() {
    if (!pickerLoaded) return;
    $("device-picker").replaceChildren(...pickerDevices.map(d => el("label", {class:"device-picker-option"},
      el("input", {type:"checkbox", value:d.id, checked: selectedDevices.has(d.id), onchange:event => {
        if (event.target.checked) selectDevice(d);
        else { selectedDevices.delete(d.id); syncNickname(); renderDeviceSelection(); }
        event.target.checked = selectedDevices.has(d.id);
      }}), el("span", {}, el("strong", {}, displayDeviceName(d)), el("small", {}, `${d.id} · ${d.os || "?"} · ${d.version || "?"} · ${when(d.at)}${d.mine ? " · " + T("của tôi") : ""}`)))));
    if (!pickerDevices.length) $("device-picker").textContent = T("Không tìm thấy máy.");
    $("device-picker-page").textContent = T("Trang {0}", Math.floor(pickerOffset / 25) + 1);
  }

  async function loadDevicePicker() {
    const generation = ++pickerGeneration;
    pickerLoading = true;
    $("device-picker").setAttribute("aria-busy", "true");
    $("device-picker-prev").disabled = $("device-picker-next").disabled = true;
    renderDeviceSelection();
    try {
      const data = await api(`/admin/devices?limit=25&offset=${pickerOffset}&q=${encodeURIComponent($("device-picker-search").value)}`);
      if (generation !== pickerGeneration) return;
      namesEditable = !!data.editable;
      pickerDevices = data.devices || [];
      for (const d of pickerDevices) if (selectedDevices.has(d.id)) selectedDevices.set(d.id, d);
      pickerLoaded = true;
      renderDevicePicker();
      $("device-picker-prev").disabled = pickerOffset === 0;
      $("device-picker-next").disabled = !data.has_more;
    } catch(error) {
      if (generation === pickerGeneration) {
        pickerLoaded = false;
        pickerDevices = []; $("device-picker").textContent = error.message;
        $("device-picker-prev").disabled = pickerOffset === 0;
      }
    } finally {
      if (generation === pickerGeneration) {
        pickerLoading = false; $("device-picker").setAttribute("aria-busy", "false"); renderDeviceSelection();
      }
    }
  }
  $("device-picker-all").addEventListener("change", event => {
    const adding = pickerDevices.filter(d => !selectedDevices.has(d.id));
    if (event.target.checked && selectedDevices.size + adding.length > 200) {
      $("release-state").textContent = T("Chỉ được chọn tối đa 200 máy.");
    } else for (const d of pickerDevices) {
      if (event.target.checked) selectedDevices.set(d.id, d); else selectedDevices.delete(d.id);
    }
    syncNickname(); renderDeviceSelection();
  });
  $("device-selection-clear").addEventListener("click", () => { selectedDevices.clear(); syncNickname(); renderDeviceSelection(); });
  $("device-add-form").addEventListener("submit", event => {
    event.preventDefault();
    const id = $("release-device").value.trim();
    if (/^[A-Za-z0-9-]{8,64}$/.test(id)) selectDevice(pickerDevices.find(d => d.id === id) || {id});
  });
  $("device-picker-search").addEventListener("input", () => { pickerOffset=0; loadDevicePicker(); });
  $("device-picker-prev").addEventListener("click", () => { pickerOffset=Math.max(0,pickerOffset-25); loadDevicePicker(); });
  $("device-picker-next").addEventListener("click", () => { pickerOffset+=25; loadDevicePicker(); });
  $("device-name-form").addEventListener("submit", async event => {
    event.preventDefault();
    if ($("device-name-save").disabled) return;
    $("device-name-save").disabled = true;
    try {
      const id = selectedDevices.keys().next().value, nickname = $("device-nickname").value.trim();
      await api("/admin/device-name", {method:"POST", body:JSON.stringify({device_id:id,nickname,request_id:crypto.randomUUID()})});
      if (selectedDevices.has(id)) selectedDevices.set(id, {...selectedDevices.get(id), nickname});
      await loadDevicePicker(); await loadDeviceReleases();
      $("device-name-state").textContent=T("Đã lưu biệt danh.");
    } catch(error) { $("device-name-state").textContent=error.message; $("device-name-save").disabled=false; }
  });
  let rolloutData = {}, rolloutRequest = null, rolloutLoaded = false, rolloutLoadError = null;
  const rolloutStatus = status => T({synced: "Đã đồng bộ GitHub latest.", manual: "Chưa cấu hình token: bản cũ chỉ thấy khi chủ dự án đánh dấu latest trên GitHub.", failed: "Đã lưu stable nhưng đồng bộ GitHub thất bại. Kiểm tra GitHub rồi tạo yêu cầu mới.", pending: "Đang xử lý. Nếu trạng thái không đổi, chủ dự án cần kiểm tra audit và GitHub."}[status] || "");

  function renderRollouts() {
    if (rolloutLoadError) {
      $("rollout-state").textContent = rolloutLoadError.message;
      $("release-options-state").textContent = T("Không tải được phiên bản. Bấm Làm mới để thử lại.");
      return;
    }
    if (!rolloutLoaded) return;
    renderReleaseOptions();
    $("rollout-state").textContent = T("Stable toàn cục: {0}", rolloutData.stable || "GitHub latest") + " " +
      (!rolloutData.editable ? T("Chủ dự án cần chạy migration server/release-rollout.sql.") : !rolloutData.github_enabled ? rolloutStatus("manual") : "") + (rolloutData.error || "");
    $("rollout-releases").replaceChildren(tableOf([[T("Phiên bản")], [T("Cập nhật")], [T("Trạng thái")], [T("Tệp / chữ ký")], [T("Thao tác")]], (rolloutData.releases || []).map(r =>
      el("tr", {}, el("td", {}, r.tag), el("td", {}, when(Date.parse(r.date))),
        el("td", {}, [r.prerelease ? "prerelease" : "release", r.latest ? "latest" : ""].filter(Boolean).join(" / ")),
        el("td", {class: "cell-msg"}, r.assets.join(", "), " / ", T(r.signature ? "Có chữ ký" : "Thiếu chữ ký")),
        el("td", {}, el("button", {type: "button", class: "btn-mini", onclick: () => {
          $("release-tag").value = r.tag; $("device-picker-search").focus();
        }}, T("Giao cho máy...")), ...["promote", "rollback"].map(action => {
          const button = el("button", {type: "button", class: "btn-mini", onclick: () => {
            if ($("rollout-submit").disabled) return;
            rolloutRequest = {tag: r.tag, action, request_id: crypto.randomUUID()};
            $("rollout-confirm").textContent = T("Đặt stable toàn cục từ {0} thành {1}. Chỉ định riêng của máy được giữ nguyên. App hỗ trợ channel có thể hạ phiên bản; người dùng vẫn xác nhận cài.", rolloutData.stable || "GitHub latest", r.tag) + " " +
              (rolloutData.github_enabled ? T("GitHub sẽ bỏ prerelease và đặt bản này làm latest; app cũ và link tải web sẽ thấy bản này. App cũ không tự hạ phiên bản.") : rolloutStatus("manual"));
            $("rollout-form").hidden = false; $("rollout-reason").readOnly = false; $("rollout-reason").value = ""; $("rollout-reason").focus();
          }}, T(action === "promote" ? "Phát hành cho tất cả" : "Thu hồi"));
          button.disabled = !rolloutData.editable || !r.ready; return button;
        }))))));
    $("rollout-audit").replaceChildren(tableOf([[T("Cập nhật")], [T("Thao tác")], [T("Phiên bản")], [T("Lý do")], [T("Trạng thái")]], (rolloutData.audit || []).map(a =>
      el("tr", {}, el("td", {}, when(a.at)), el("td", {}, T(a.action === "rollback" ? "Thu hồi" : "Phát hành cho tất cả")), el("td", {}, `${a.before_value || "GitHub latest"} → ${a.after_value}`), el("td", {class: "cell-msg"}, a.reason), el("td", {class: "cell-msg"}, rolloutStatus(a.status))))));
  }

  async function loadRollouts() {
    rolloutLoadError = null;
    try {
      rolloutData = await api("/admin/releases");
      rolloutLoaded = true;
      renderRollouts();
    } catch(error) {
      rolloutLoaded = false;
      rolloutLoadError = error;
      renderRollouts();
    }
  }
  function renderReleaseOptions() {
    const select = $("release-tag"), previous = select.value;
    const releases = [...(rolloutData.releases || [])].sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
    select.replaceChildren(el("option", {value: "stable"}, T("stable (mặc định)")),
      ...releases.map(r => el("option", {value: r.tag}, r.tag + (r.prerelease ? " · prerelease" : ""))));
    select.value = [...select.options].some(o => o.value === previous) ? previous : "stable";
    $("release-options-state").textContent = rolloutData.error ? T("Không tải được phiên bản. Bấm Làm mới để thử lại.") : "";
  }
  $("rollout-cancel").addEventListener("click", () => { if ($("rollout-submit").disabled) return; $("rollout-form").hidden = true; rolloutRequest = null; });
  $("rollout-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!rolloutRequest || $("rollout-submit").disabled || !$("rollout-reason").value.trim()) return;
    $("rollout-submit").disabled = true;
    // Keep the same request ID and payload for an uncertain network retry.
    rolloutRequest.reason ??= $("rollout-reason").value.trim();
    $("rollout-reason").value = rolloutRequest.reason;
    $("rollout-reason").readOnly = true;
    try {
      const result = await api("/admin/release-rollout", {method: "POST", body: JSON.stringify(rolloutRequest)});
      $("rollout-form").hidden = true; rolloutRequest = null;
      await loadRollouts(); $("rollout-state").textContent += " " + rolloutStatus(result.github_status);
    } catch(error) { $("rollout-state").textContent = error.message; }
    finally { $("rollout-submit").disabled = false; }
  });
  let cachedReleases = [];
  function renderReleases() {
    const q = ($("release-search").value || "").trim().toLowerCase();
    renderPagedTable({containerId: "release-table", pagerId: "release-pager",
      head: [[T("Mã thiết bị")], [T("Phiên bản")], [T("Lý do")], [T("Cập nhật")]], items: cachedReleases,
      filterFn: d => `${d.nickname || ""} ${d.name || ""} ${d.device_id} ${d.tag} ${d.note}`.toLowerCase().includes(q),
      renderRow: d => el("tr", {}, el("td", {}, el("button", {type: "button", class: "btn-mini", onclick: () => {
          selectDevice(d);
          if ([...$("release-tag").options].some(o => o.value === d.tag)) $("release-tag").value = d.tag;
        }}, displayDeviceName(d)), el("small", {}, d.device_id)), el("td", {}, d.tag), el("td", {class: "cell-msg"}, d.note), el("td", {}, when(d.updated_at)))
    });
  }
  $("release-search").addEventListener("input", () => { resetPagedPage("release-table"); renderReleases(); });
  let cachedReleasesLoaded = false;

  function renderDeviceReleasesSection() {
    if (!cachedReleasesLoaded) return;
    if (!releasesEditable) $("release-state").textContent = T("Chủ dự án cần chạy migration server/device-release.sql.");
    renderReleases();
  }

  async function loadDeviceReleases() {
    loadRollouts();
    loadDevicePicker();
    try {
      const data = await api("/admin/device-release");
      releasesEditable = !!data.editable; renderDeviceSelection();
      $("release-state").textContent = data.editable ? "" : T("Chủ dự án cần chạy migration server/device-release.sql.");
      cachedReleases = data.devices;
      cachedReleasesLoaded = true;
      renderReleases();
    } catch(error) { cachedReleasesLoaded = false; releasesEditable = false; renderDeviceSelection(); $("release-state").textContent = error.message; throw error; }
  }
  $("device-release-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    if ($("release-save").disabled) return;
    const payload = {device_ids: [...selectedDevices.keys()].sort(), tag: $("release-tag").value, reason: $("release-reason").value.trim()};
    if (!payload.tag || !payload.reason) return;
    const fingerprint = JSON.stringify(payload);
    if (releaseRequest?.fingerprint !== fingerprint) releaseRequest = {fingerprint, body: {...payload, request_id: crypto.randomUUID()}};
    releaseSaving = true; renderDeviceSelection();
    try {
      await api("/admin/device-release", {method: "POST", body: JSON.stringify(releaseRequest.body)});
      releaseRequest = null;
      await loadDeviceReleases();
      $("release-state").textContent = T("Đã lưu chỉ định cho {0} máy.", payload.device_ids.length);
    } catch(error) { $("release-state").textContent = error.message; }
    finally { releaseSaving = false; renderDeviceSelection(); }
  });

  async function loadAllDashboard() {
    setDashError("");
    const results = await Promise.allSettled([
      loadOverview(),
      loadFeatures(),
      loadPromos(),
      loadInbox(true),
      loadLogs(true),
      loadVisitors(),
      loadUsers(),
      loadDeviceReleases(),
    ]);
    const failed = results.find((r) => r.status === "rejected");
    if (failed && token) setDashError(failed.reason?.message || T("Lỗi máy chủ"));
  }

  async function openDashboard() {
    $("gate").hidden = true;
    setChromeAuthed(true);
    $("dash").hidden = false;
    applyRoute(routeFromHash(), { replace: !location.hash });
    window.statsLoad?.();
    await loadAllDashboard();
  }

  $("refresh")?.addEventListener("click", () => {
    if (token) loadAllDashboard();
  });

  if (!API) {
    showGate(T("Chưa cấu hình địa chỉ máy chủ (assets/stats-config.js)."));
  } else if (token) openDashboard();
  else showGate();
})();
