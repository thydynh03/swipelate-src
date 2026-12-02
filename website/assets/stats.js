// Dashboard: downloads from the GitHub Releases API, users from the stats server (server/).
// Every number on the page comes from one of those two sources; nothing is filled in by hand.
(() => {
  const T = (text, ...args) => window.adminText?.(text, ...args) || text.replace(/\{(\d+)\}/g, (_, i) => String(args[i] ?? ""));
  const REPO = "thydynh03/swipelate";
  const STATS = (window.QT_STATS_URL || "").replace(/\/$/, "");
  const NS = "http://www.w3.org/2000/svg";
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Number(n || 0).toLocaleString(window.SwipelateI18n?.getActiveLang() === "en" ? "en-US" : "vi-VN");
  const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : "0%");
  const parseDate = (iso) => {
    const m = typeof iso === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
    return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : new Date(iso);
  };
  const dateVi = (iso, opts = { day: "2-digit", month: "2-digit", year: "numeric" }) =>
    parseDate(iso).toLocaleDateString(window.SwipelateI18n?.getActiveLang() === "en" ? "en-US" : "vi-VN", { ...opts, timeZone: "UTC" });

  // The old "QuickTranslate-*" copies get one hit per release from bots, not people.
  const legacy = (name) => /^QuickTranslate-/i.test(name);
  const isWindows = (name) => !legacy(name) && /(?:setup.*\.exe|\.msi)$/i.test(name);
  const isMac = (name) => !legacy(name) && /\.dmg$/i.test(name);

  const redraws = {};

  // ------------------------------------------------------------- helpers
  function svg(tag, attrs = {}, parent) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (parent) parent.append(el);
    return el;
  }

  function setText(scope, key, text) {
    const el = scope.querySelector(`[data-k="${key}"]`);
    if (el) el.textContent = text;
  }

  /** A "nice" axis maximum and step for `max`, giving about 4 gridlines. */
  function niceScale(max) {
    if (max <= 4) return { top: 4, step: 1 };
    const raw = max / 4;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    return { top: Math.ceil(max / step) * step, step };
  }

  /** Path for a bar with 4px rounded top corners, anchored square to the baseline. */
  function barPath(x, y, w, h, r = 4) {
    if (h <= 0) return "";
    r = Math.min(r, w / 2, h);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }

  function tipEl(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function tipRow(swCls, label, value) {
    const row = tipEl("div", "row");
    row.append(tipEl("i", `sw ${swCls}`), document.createTextNode(`${label} `), tipEl("b", "", value));
    return row;
  }

  const tip = $("tip");
  function showTip(nodes, event) {
    tip.replaceChildren(...nodes);
    tip.hidden = false;
    const pad = 14;
    const { innerWidth: W, innerHeight: H } = window;
    const r = tip.getBoundingClientRect();
    let x = event.clientX + pad;
    let y = event.clientY + pad;
    if (x + r.width > W - 8) x = event.clientX - r.width - pad;
    if (y + r.height > H - 8) y = event.clientY - r.height - pad;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }
  const hideTip = () => (tip.hidden = true);

  const tableState = new WeakMap();
  function table(container, head, rows) {
    let st = tableState.get(container);
    if (!st) {
      st = { page: 1, limit: 25 };
      tableState.set(container, st);
    }
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / st.limit));
    if (st.page > pages) st.page = pages;
    if (st.page < 1) st.page = 1;

    const start = (st.page - 1) * st.limit;
    const slice = rows.slice(start, start + st.limit);

    const t = document.createElement("table");
    const tr = t.createTHead().insertRow();
    head.forEach(([label, num]) => {
      const th = document.createElement("th");
      th.textContent = label;
      if (num) th.className = "n";
      tr.append(th);
    });
    const body = t.createTBody();
    slice.forEach((cells) => {
      const r = body.insertRow();
      cells.forEach((value, i) => {
        const td = r.insertCell();
        td.textContent = value;
        if (head[i][1]) td.className = "n";
      });
    });

    const isEn = window.SwipelateI18n?.getActiveLang?.() === "en";
    if (!total) {
      const p = document.createElement("p");
      p.className = "state";
      p.textContent = isEn ? "No data yet." : T("Chưa có dữ liệu.");
      container.replaceChildren(p);
      return;
    }

    const pager = document.createElement("div");
    pager.className = "table-pager";
    pager.style.padding = "8px 12px";

    const select = document.createElement("select");
    select.setAttribute("aria-label", isEn ? "Rows per page" : T("Số dòng mỗi trang"));
    for (const n of [25, 50, 100]) {
      const opt = document.createElement("option");
      opt.value = String(n);
      opt.textContent = String(n);
      if (n === st.limit) opt.selected = true;
      select.append(opt);
    }
    select.addEventListener("change", () => {
      st.limit = Number(select.value) || 25;
      st.page = 1;
      table(container, head, rows);
    });
    const sizeLabel = document.createElement("label");
    sizeLabel.className = "pager-size";
    const sizeSpan = document.createElement("span");
    sizeSpan.textContent = isEn ? "Show" : T("Hiển thị");
    sizeLabel.append(sizeSpan, select);

    const from = start + 1;
    const to = Math.min(start + st.limit, total);
    const info = document.createElement("span");
    info.className = "pager-info";
    info.textContent = isEn ? `${from}–${to} / ${fmt(total)} rows` : T("{0}–{1} / {2} dòng", from, to, fmt(total));

    const prev = document.createElement("button");
    prev.type = "button";
    prev.className = "ghost-btn";
    prev.textContent = isEn ? "Prev" : T("Trước");
    prev.disabled = st.page <= 1;
    prev.addEventListener("click", () => {
      if (st.page > 1) {
        st.page -= 1;
        table(container, head, rows);
      }
    });

    const next = document.createElement("button");
    next.type = "button";
    next.className = "ghost-btn";
    next.textContent = isEn ? "Next" : "Sau";
    next.disabled = st.page >= pages;
    next.addEventListener("click", () => {
      if (st.page < pages) {
        st.page += 1;
        table(container, head, rows);
      }
    });

    const nav = document.createElement("div");
    nav.className = "pager-nav";
    nav.append(info, prev, next);
    pager.append(sizeLabel, nav);

    container.replaceChildren(t, pager);
  }

  document.querySelectorAll("[data-table]").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.table;
      const tableEl = $(`${id}-table`);
      const chartEl = $(`${id}-chart`);
      const showTable = tableEl.hidden;
      tableEl.hidden = !showTable;
      chartEl.hidden = showTable;
      const isEn = window.SwipelateI18n?.getActiveLang?.() === "en";
      button.textContent = showTable
        ? (isEn ? "View as chart" : T("Xem dạng biểu đồ"))
        : (isEn ? "View as table" : T("Xem dạng bảng"));
    });
  });

  // ------------------------------------------------------ stacked bars
  function stackedBars(container, items) {
    const W = Math.max(320, container.clientWidth || 720);
    const dated = (W - 44) / items.length > 70;
    const H = dated ? 280 : 220;
    const m = { top: 22, right: 8, bottom: dated ? 44 : 28, left: 36 };
    const iw = W - m.left - m.right;
    const ih = H - m.top - m.bottom;
    const max = Math.max(0, ...items.map((d) => d.win + d.mac));
    const { top, step } = niceScale(max);
    const y = (v) => m.top + ih - (v / top) * ih;
    const slot = iw / items.length;
    const bw = Math.min(44, slot * 0.56);

    const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });
    for (let v = 0; v <= top; v += step) {
      svg("line", { class: v ? "grid" : "axis", x1: m.left, x2: W - m.right, y1: y(v), y2: y(v) }, root);
      svg("text", { x: m.left - 8, y: y(v) + 4, "text-anchor": "end" }, root).textContent = fmt(v);
    }

    const hits = [];
    items.forEach((d, i) => {
      const cx = m.left + slot * i + slot / 2;
      const band = svg("rect", { class: "band", x: cx - slot / 2 + 2, y: m.top, width: slot - 4, height: ih, rx: 6, fill: "transparent" }, root);
      const x = cx - bw / 2;
      const hWin = (d.win / top) * ih;
      const hMac = (d.mac / top) * ih;
      const gap = d.win && d.mac ? 2 : 0;
      // Windows sits on the baseline; macOS stacks above it with a 2px surface gap.
      if (d.win) svg("path", { d: d.mac ? `M${x},${y(0)}V${y(0) - hWin}H${x + bw}V${y(0)}Z` : barPath(x, y(0) - hWin, bw, hWin), fill: "var(--series-1)" }, root);
      if (d.mac) svg("path", { d: barPath(x, y(0) - hWin - gap - hMac, bw, hMac), fill: "var(--series-2)" }, root);
      const total = d.win + d.mac;
      svg("text", { class: "val", x: cx, y: y(total) - (gap + 6), "text-anchor": "middle" }, root).textContent = fmt(total);
      const label = svg("text", { x: cx, y: H - m.bottom + 18, "text-anchor": "middle" }, root);
      label.textContent = d.tag;
      if (dated) svg("text", { x: cx, y: H - m.bottom + 33, "text-anchor": "middle", "font-size": 11 }, root).textContent = d.date;

      const isEn = window.SwipelateI18n?.getActiveLang?.() === "en";
      const buildTip = () => {
        const header = document.createDocumentFragment();
        header.append(tipEl("b", "", d.tag), document.createTextNode(` · ${d.date}`));
        const totalRow = tipEl("div");
        totalRow.append(document.createTextNode(`${isEn ? "Total" : T("Tổng")} `), tipEl("b", "", fmt(total)));
        return [header, tipRow("s1", "Windows", fmt(d.win)), tipRow("s2", "macOS", fmt(d.mac)), totalRow];
      };
      hits.push({ cx, band, buildTip });
    });
    // Hit areas go last so labels drawn for later columns never sit on top of them.
    for (const { cx, band, buildTip } of hits) {
      const hit = svg("rect", { class: "hit", x: cx - slot / 2, y: m.top, width: slot, height: ih + m.bottom }, root);
      hit.addEventListener("pointermove", (e) => {
        band.classList.add("on");
        showTip(buildTip(), e);
      });
      hit.addEventListener("pointerleave", () => {
        band.classList.remove("on");
        hideTip();
      });
    }
    container.replaceChildren(root);
  }

  // ------------------------------------------------------------ lines
  function lineChart(container, days, series) {
    const W = Math.max(320, container.clientWidth || 720);
    const H = W < 520 ? 220 : 260;
    const m = { top: 16, right: 12, bottom: 30, left: 36 };
    const iw = W - m.left - m.right;
    const ih = H - m.top - m.bottom;
    const max = Math.max(0, ...series.flatMap((s) => s.values));
    const { top, step } = niceScale(max);
    const x = (i) => m.left + (days.length < 2 ? iw / 2 : (i / (days.length - 1)) * iw);
    const y = (v) => m.top + ih - (v / top) * ih;

    const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });
    for (let v = 0; v <= top; v += step) {
      svg("line", { class: v ? "grid" : "axis", x1: m.left, x2: W - m.right, y1: y(v), y2: y(v) }, root);
      svg("text", { x: m.left - 8, y: y(v) + 4, "text-anchor": "end" }, root).textContent = fmt(v);
    }
    const every = Math.ceil(days.length / 6);
    days.forEach((d, i) => {
      if (i % every === 0 || i === days.length - 1) {
        svg("text", { x: x(i), y: H - 8, "text-anchor": i === 0 ? "start" : i === days.length - 1 ? "end" : "middle" }, root).textContent = d.slice(8, 10) + "/" + d.slice(5, 7);
      }
    });
    for (const s of series) {
      const points = s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ");
      svg("polyline", { points, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, root);
    }
    const cross = svg("line", { class: "cross", y1: m.top, y2: m.top + ih, visibility: "hidden" }, root);
    const dots = series.map((s) => svg("circle", { r: 4, fill: s.color, stroke: "var(--surface-1)", "stroke-width": 2, visibility: "hidden" }, root));
    const hit = svg("rect", { class: "hit", x: m.left, y: m.top, width: iw, height: ih }, root);
    hit.addEventListener("pointermove", (e) => {
      const box = root.getBoundingClientRect();
      const px = ((e.clientX - box.left) / box.width) * W;
      const i = Math.max(0, Math.min(days.length - 1, Math.round(((px - m.left) / iw) * (days.length - 1))));
      cross.setAttribute("x1", x(i));
      cross.setAttribute("x2", x(i));
      cross.setAttribute("visibility", "visible");
      dots.forEach((dot, k) => {
        dot.setAttribute("cx", x(i));
        dot.setAttribute("cy", y(series[k].values[i]));
        dot.setAttribute("visibility", "visible");
      });
      showTip([tipEl("b", "", dateVi(days[i])), ...series.map((s) => tipRow(s.cls, s.name, fmt(s.values[i])))], e);
    });
    hit.addEventListener("pointerleave", () => {
      cross.setAttribute("visibility", "hidden");
      dots.forEach((dot) => dot.setAttribute("visibility", "hidden"));
      hideTip();
    });
    container.replaceChildren(root);
  }

  function barList(container, rows, label) {
    container.replaceChildren();
    const total = rows.reduce((sum, r) => sum + r.n, 0);
    if (!rows.length) {
      const isEn = window.SwipelateI18n?.getActiveLang?.() === "en";
      container.textContent = isEn ? "No data yet." : T("Chưa có dữ liệu.");
      return;
    }
    for (const r of rows) {
      const row = document.createElement("div");
      row.className = "bar-row";
      const name = document.createElement("span");
      name.textContent = label(r);
      const track = document.createElement("span");
      track.className = "track";
      const fill = document.createElement("span");
      fill.className = "fill";
      fill.style.width = total ? `${(r.n / total) * 100}%` : "0";
      fill.style.display = "block";
      track.append(fill);
      const n = document.createElement("b");
      n.textContent = `${fmt(r.n)} · ${pct(r.n, total)}`;
      row.append(name, track, n);
      container.append(row);
    }
  }

  // --------------------------------------------------------- downloads
  let cachedPublished = null;
  let cachedDownloadsError = null;
  let lastUpdatedAt = null;

  function renderDownloads() {
    const tiles = $("dl-tiles");
    if (cachedDownloadsError) {
      tiles.querySelectorAll("[data-k]").forEach((el) => (el.textContent = "–"));
      $("dl-chart").replaceChildren();
      $("dl-table").replaceChildren();
      delete redraws.downloads;
      tiles.setAttribute("aria-busy", "false");
      const isEn = window.SwipelateI18n?.getActiveLang?.() === "en";
      $("dl-state").textContent = isEn
        ? `Failed to load downloads: ${cachedDownloadsError.message}`
        : T("Không tải được lượt tải: {0}", cachedDownloadsError.message);
      $("dl-state").hidden = false;
      return;
    }
    if (!cachedPublished) return;
    $("dl-state").textContent = "";
    $("dl-state").hidden = true;
    const items = cachedPublished.map((r) => ({
      tag: r.tag_name,
      date: dateVi(r.published_at),
      url: r.html_url,
      win: Number.isSafeInteger(r.win) ? r.win : (r.assets || []).filter((a) => isWindows(a.name)).reduce((s, a) => s + a.download_count, 0),
      mac: Number.isSafeInteger(r.mac) ? r.mac : (r.assets || []).filter((a) => isMac(a.name)).reduce((s, a) => s + a.download_count, 0),
    }));

    const win = items.reduce((s, d) => s + d.win, 0);
    const mac = items.reduce((s, d) => s + d.mac, 0);
    const total = win + mac;
    const latest = items[items.length - 1];
    setText(tiles, "total", fmt(total));
    setText(tiles, "total-meta", T("qua {0} phiên bản", items.length));
    setText(tiles, "latest", latest ? fmt(latest.win + latest.mac) : "0");
    setText(tiles, "latest-meta", latest ? `${latest.tag} · ${latest.date}` : T("chưa phát hành"));
    setText(tiles, "win", fmt(win));
    setText(tiles, "win-meta", T("{0} tổng lượt tải", pct(win, total)));
    setText(tiles, "mac", fmt(mac));
    setText(tiles, "mac-meta", T("{0} tổng lượt tải", pct(mac, total)));
    tiles.setAttribute("aria-busy", "false");
    window.SwipelateAdmin?.setStatsSummary?.({
      totalText: fmt(total),
      metaText: latest ? `${latest.tag} · ${latest.date}` : T("{0} phiên bản", items.length),
    });

    if (!items.length) {
      $("dl-chart").replaceChildren();
      $("dl-table").replaceChildren();
      delete redraws.downloads;
      $("dl-state").textContent = T("Chưa có bản phát hành nào.");
      $("dl-state").hidden = false;
      return;
    }
    const drawDownloads = () => stackedBars($("dl-chart"), items);
    drawDownloads();
    redraws.downloads = drawDownloads;
    table(
      $("dl-table"),
      [[T("Phiên bản")], [T("Ngày phát hành")], ["Windows", 1], ["macOS", 1], [T("Tổng"), 1]],
      [...items].reverse().map((d) => [d.tag, d.date, fmt(d.win), fmt(d.mac), fmt(d.win + d.mac)]),
    );
  }

  async function loadDownloads(releasesPromise) {
    const tiles = $("dl-tiles");
    tiles.setAttribute("aria-busy", "true");
    tiles.querySelectorAll("[data-k]").forEach((el) => (el.textContent = ""));
    $("dl-state").textContent = "";
    $("dl-state").hidden = true;
    cachedPublished = null;
    cachedDownloadsError = null;

    if (releasesPromise) {
      const workerData = await releasesPromise;
      if (workerData?.error) throw new Error(T("Không tải được phiên bản. Bấm Làm mới để thử lại."));
      if (Array.isArray(workerData?.downloads)) {
        cachedPublished = [...workerData.downloads].sort((a, b) => new Date(a.published_at) - new Date(b.published_at));
        renderDownloads();
        return;
      }
    }

    const releases = [];
    for (let page = 1; ; page++) {
      const response = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`, { cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 403 ? T("GitHub tạm giới hạn số lần truy cập, thử lại sau ít phút.") : T("GitHub trả lỗi {0}.", response.status));
      const batch = await response.json();
      releases.push(...batch);
      if (batch.length < 100) break;
    }
    cachedPublished = releases.filter((r) => !r.draft).sort((a, b) => new Date(a.published_at) - new Date(b.published_at));
    renderDownloads();
  }

  // ------------------------------------------------------------- users
  function acquisitionValue(id, value, hint = "", status = false) {
    const el = $(id);
    el.textContent = value;
    el.title = hint;
    el.classList.toggle("value-status", status);
  }

  let cachedAcq = null;
  function renderAcquisitions() {
    if (!cachedAcq) return;
    const tiles = $("acquisition-tiles");
    const disconnected = () => {
      for (const id of ["store-total", "store-30"]) acquisitionValue(id, T("Chưa kết nối"),
        T("Chủ dự án cần cấu hình đủ bốn biến STORE_* trên Worker. Xem docs/STORE-ANALYTICS.md."), true);
    };
    if (cachedAcq.noStats) {
      disconnected();
      acquisitionValue("github-total", T("Chưa kết nối"), T("Chưa bật máy chủ thống kê."), true);
      tiles.setAttribute("aria-busy", "false");
      return;
    }
    const { store, github } = cachedAcq;
    if (store.status === "fulfilled" && store.value.configured === false) disconnected();
    else if (store.status === "fulfilled" && store.value.configured === true &&
        Number.isSafeInteger(store.value.total) && Number.isSafeInteger(store.value.last30)) {
      acquisitionValue("store-total", fmt(store.value.total));
      acquisitionValue("store-30", fmt(store.value.last30));
    } else {
      for (const id of ["store-total", "store-30"]) acquisitionValue(id, T("Không tải được"),
        T("Không lấy được thống kê Store. Bấm Làm mới để thử lại."), true);
    }
    if (github.status === "fulfilled" && !github.value.error && Number.isSafeInteger(github.value.downloads_total)) {
      acquisitionValue("github-total", fmt(github.value.downloads_total));
    } else acquisitionValue("github-total", T("Không tải được"), T("Không tải được phiên bản. Bấm Làm mới để thử lại."), true);
    tiles.setAttribute("aria-busy", "false");
  }

  async function fetchAdminJson(path) {
    const response = await fetch(`${STATS}${path}`, { cache: "no-store", headers: window.SwipelateAdmin?.headers() ?? {} });
    if (response.status === 401) window.SwipelateAdmin?.signOut();
    if (!response.ok) throw new Error("Analytics unavailable");
    return response.json();
  }

  async function loadAcquisitions(releasesPromise) {
    const tiles = $("acquisition-tiles");
    tiles.setAttribute("aria-busy", "true");
    for (const id of ["store-total", "store-30", "github-total"]) acquisitionValue(id, "–");
    if (!STATS) {
      cachedAcq = { noStats: true };
      renderAcquisitions();
      return;
    }
    const [store, github] = await Promise.allSettled([
      fetchAdminJson("/admin/store-stats"),
      releasesPromise || fetchAdminJson("/admin/releases"),
    ]);
    cachedAcq = { store, github };
    renderAcquisitions();
  }

  function usersEmpty(title, text) {
    $("users-live").hidden = true;
    $("users-empty").hidden = false;
    $("users-empty-title").textContent = title;
    $("users-empty-text").textContent = text;
  }

  let cachedUsersData = null;
  let cachedUsersError = null;
  let usersNoStats = false;
  let usersLoading = false;

  function renderUsers() {
    if (usersNoStats) {
      usersEmpty(
        T("Chưa bật đếm người dùng"),
        T("Số người dùng chỉ có khi máy chủ thống kê đã được triển khai và gắn vào web lẫn bản phát hành của app. Trang không hiển thị số ước đoán."),
      );
      return;
    }
    if (usersLoading) {
      usersEmpty(T("Đang tải số người dùng…"), "");
      return;
    }
    if (cachedUsersError) {
      const isEn = window.SwipelateI18n?.getActiveLang?.() === "en";
      usersEmpty(isEn ? "Cannot connect to stats server" : T("Không kết nối được máy chủ thống kê"), cachedUsersError.message);
      return;
    }
    const data = cachedUsersData;
    if (!data) return;

    const days = [];
    for (let i = 0; i < data.days; i++) days.push(new Date(Date.parse(data.since) + i * 86400000).toISOString().slice(0, 10));
    const by = Object.fromEntries(days.map((d) => [d, { app: 0, web: 0 }]));
    for (const { day, kind, n } of data.daily) if (by[day]) by[day][kind] = n;
    const totals = Object.fromEntries(data.totals.map((t) => [t.kind, t]));
    const live = $("users-live");
    setText(live, "app-today", fmt(by[days[days.length - 1]].app));
    setText(live, "app-30", fmt(totals.app?.period));
    setText(live, "app-all", fmt(totals.app?.total));
    setText(live, "web-30", fmt(totals.web?.period));
    const churn = data.churn || {};
    const share = (n, of) => (of ? `${Math.round((100 * n) / of)}%` : "–");
    const machines = totals.app?.total || 0;
    setText(live, "uninstalled", fmt(churn.uninstalled || 0));
    setText(live, "uninstalled-meta", T("tỉ lệ gỡ {0} số máy", share(churn.uninstalled || 0, machines)));
    setText(live, "returned", fmt(churn.returned || 0));
    setText(live, "returned-meta", T("{0} số máy đã gỡ", share(churn.returned || 0, churn.uninstalled)));
    setText(live, "inactive", fmt(churn.inactive || 0));
    setText(live, "inactive-meta", T("{0} số máy, quá 14 ngày không mở", share(churn.inactive || 0, machines)));

    $("users-empty").hidden = true;
    $("users-empty-title").textContent = "";
    $("users-empty-text").textContent = "";
    live.hidden = false;
    const series = [
      { name: "App", cls: "s1", color: "var(--series-1)", values: days.map((d) => by[d].app) },
      { name: "Web", cls: "s3", color: "var(--series-3)", values: days.map((d) => by[d].web) },
    ];
    const drawUsers = () => lineChart($("users-chart"), days, series);
    drawUsers();
    redraws.users = drawUsers;
    const isEn = window.SwipelateI18n?.getActiveLang?.() === "en";
    table(
      $("users-table"),
      [[isEn ? "Date" : T("Ngày")], ["App", 1], ["Web", 1]],
      [...days].reverse().map((d) => [isEn ? dateVi(d, { month: "short", day: "numeric", year: "numeric" }) : dateVi(d), fmt(by[d].app), fmt(by[d].web)]),
    );
    barList($("versions"), data.versions, (r) => (r.version ? `v${r.version}` : (isEn ? "Unknown" : T("Không rõ"))));
    const OS = { windows: "Windows", macos: "macOS", linux: "Linux" };
    barList($("systems"), data.systems, (r) => OS[r.os] || r.os || (isEn ? "Unknown" : T("Không rõ")));
  }

  async function loadUsers() {
    cachedUsersData = null;
    cachedUsersError = null;
    usersNoStats = false;
    usersLoading = false;
    if (!STATS) {
      usersNoStats = true;
      renderUsers();
      return;
    }
    usersLoading = true;
    renderUsers();
    try {
      const response = await fetch(`${STATS}/stats?days=30`, { cache: "no-store", headers: window.SwipelateAdmin?.headers() ?? {} });
      if (response.status === 401) return window.SwipelateAdmin?.signOut();
      if (!response.ok) throw new Error(T("Máy chủ thống kê trả lỗi {0}.", response.status));
      cachedUsersData = await response.json();
      usersLoading = false;
      renderUsers();
    } finally {
      usersLoading = false;
    }
  }

  function renderUpdatedAt() {
    if (!lastUpdatedAt) return;
    const isEn = window.SwipelateI18n?.getActiveLang?.() === "en";
    const updated = $("updated");
    if (updated) {
      updated.textContent = isEn
        ? `Updated at ${lastUpdatedAt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}.`
        : T("Cập nhật lúc {0}.", lastUpdatedAt.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }));
    }
  }

  // -------------------------------------------------------------- run
  async function load() {
    const button = $("refresh");
    button.disabled = true;
    try {
      const releasesPromise = STATS ? fetchAdminJson("/admin/releases") : null;
      const results = await Promise.allSettled([
        loadDownloads(releasesPromise),
        loadUsers(),
        loadAcquisitions(releasesPromise),
      ]);
      if (results[0].status === "fulfilled") {
        lastUpdatedAt = new Date();
        renderUpdatedAt();
      } else {
        // Old numbers would look current, so clear them.
        cachedDownloadsError = results[0].reason;
        renderDownloads();
      }
      if (results[1].status === "rejected") {
        cachedUsersError = results[1].reason;
        renderUsers();
      }
    } finally {
      button.disabled = false;
    }
  }

  // Charts are drawn at the container's real width, so redraw on resize.
  let resizing;
  addEventListener("resize", () => {
    clearTimeout(resizing);
    resizing = setTimeout(() => Object.values(redraws).forEach((draw) => draw()), 200);
  });

  window.addEventListener("swipelate-lang-changed", () => {
    document.querySelectorAll("[data-table]").forEach((button) => {
      const id = button.dataset.table;
      const tableEl = $(`${id}-table`);
      const showTable = !tableEl.hidden;
      const isEn = window.SwipelateI18n?.getActiveLang?.() === "en";
      button.textContent = showTable
        ? (isEn ? "View as chart" : T("Xem dạng biểu đồ"))
        : (isEn ? "View as table" : T("Xem dạng bảng"));
    });
    renderUpdatedAt();
    renderDownloads();
    renderAcquisitions();
    renderUsers();
  });

  $("refresh").addEventListener("click", load);
  // assets/admin.js calls this once the admin PIN is accepted.
  window.statsLoad = load;
  window.statsRedraw = () => Object.values(redraws).forEach((draw) => draw());
})();
