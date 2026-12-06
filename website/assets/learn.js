// Flashcards for words saved in Swipelate. Cards arrive in the link (#d=…) from
// the desktop app (src/deck.ts packs them) or via optional account sync, and live
// in this browser's localStorage for full offline use.
(() => {
  const KEY = "qt-deck-v1";
  const AUTH_KEY = "qt-sync-auth";
  const DEVICE_KEY = "qt-sync-device";
  const NEW_PER_DAY = 20;
  const LIST_PAGE = 60;
  const DAY = 86400000;
  const DEFAULT_API = "https://quick-translate-stats.request-desk.workers.dev";
  const $ = (id) => document.getElementById(id);
  const isEn = () => window.SwipelateI18n?.getActiveLang?.() === "en";
  const apiBase = () => (window.QT_STATS_URL || DEFAULT_API).replace(/\/$/, "");
  const round1 = (n) => Math.round(n * 10) / 10;
  const round2 = (n) => Math.round(n * 100) / 100;

  // ------------------------------------------------------------ storage
  const blank = () => ({
    cards: {},
    removed: [],
    tombstones: {},
    days: [],
    stats: {},
    reverse: false,
    prefsUpdatedAt: 0,
    fresh: { day: "", count: 0 },
    lastSyncAt: 0,
  });

  const ownerOf = (auth) => typeof auth?.email === "string" ? auth.email.trim().toLowerCase() : "";
  const storeFor = (auth) => ownerOf(auth) ? `${KEY}:account:${encodeURIComponent(ownerOf(auth))}` : KEY;
  let activeToken = getAuth()?.token || null;
  let storageKey = storeFor(getAuth());
  let sessionGeneration = 0;
  let db = readDeck();

  function readDeck() {
    let db = blank();
    try {
      const raw = JSON.parse(localStorage.getItem(storageKey) || "{}");
      db = { ...blank(), ...raw };
      if (!db.cards || typeof db.cards !== "object") db.cards = {};
      if (!Array.isArray(db.removed)) db.removed = [];
      if (!db.tombstones || typeof db.tombstones !== "object") db.tombstones = {};
      if (!Array.isArray(db.days)) db.days = [];
      if (!db.stats || typeof db.stats !== "object") db.stats = {};
      if (!db.fresh || typeof db.fresh !== "object") db.fresh = { day: "", count: 0 };
    } catch {}

    return db;
  }

  const keyOf = (c) => `${String(c.to || "").trim().toLowerCase()}|${String(c.front || "").trim().toLowerCase()}`;
  const today = () => new Date().toLocaleDateString("sv");

  // Normalize any pre-existing cards loaded from legacy localStorage
  function normalizeDeck() {
    const normalized = {};
    for (const card of Object.values(db.cards)) {
      if (!card || typeof card.front !== "string" || !card.front.trim()) continue;
      const k = keyOf(card);
      const added = card.created_at || card.added || Date.now();
      normalized[k] = {
        front: card.front,
        back: card.back || "",
        detail: card.detail || "",
        from: card.from || "",
        to: card.to || "",
        added,
        created_at: added,
        updated_at: card.updated_at || added,
        deleted_at: card.deleted_at ?? null,
        srs: normalizeSrs(card.srs),
        dirty: Boolean(card.dirty),
      };
    }
    db.cards = normalized;
  }

  normalizeDeck();

  function normalizeSrs(srs) {
    if (!srs || typeof srs !== "object") return null;
    return {
      algo: "sm2",
      reps: Number(srs.reps) || 0,
      ivl: Number(srs.ivl) || 0,
      ease: Number(srs.ease) || 2.5,
      due: Number(srs.due) || 0,
      lapses: Number(srs.lapses) || 0,
      last_reviewed_at: Number(srs.last_reviewed_at) || 0,
    };
  }

  const save = () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(db));
    } catch {
      toast(isEn() ? "Cannot save progress (storage blocked)." : "Không lưu được tiến độ (trình duyệt chặn bộ nhớ).");
    }
  };

  function getAuth() {
    try {
      const parsed = JSON.parse(localStorage.getItem(AUTH_KEY) || "null");
      if (ownerOf(parsed) && typeof parsed.token === "string" && parsed.token.length >= 20) return parsed;
    } catch {}
    return null;
  }

  function setAuth(auth) {
    try {
      if (auth) localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
      else localStorage.removeItem(AUTH_KEY);
    } catch {}
    activateSession();
  }

  function activateSession() {
    const auth = getAuth();
    const nextKey = storeFor(auth);
    if (nextKey === storageKey && (auth?.token || null) === activeToken) return;
    sessionGeneration++;
    activeToken = auth?.token || null;
    if (nextKey !== storageKey) {
      save();
      storageKey = nextKey;
      db = readDeck();
      normalizeDeck();
    }
    queue = [];
    quizCards = [];
    current = null;
    home();
    if ($("sync-now")) $("sync-now").disabled = false;
  }

  window.addEventListener("storage", (event) => {
    if (event.key === AUTH_KEY || event.key === null) activateSession();
  });

  function getDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_KEY);
      if (!id) {
        id = crypto?.randomUUID ? crypto.randomUUID() : `web-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
        localStorage.setItem(DEVICE_KEY, id);
      }
      return id;
    } catch {
      return "web-pwa";
    }
  }

  function shuffle(items) {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /** Adds new cards and updates the text of known ones; review progress is kept. */
  function merge(rows) {
    let added = 0;
    const now = Date.now();
    for (const [front, back, detail = "", from = "", to = ""] of rows) {
      if (!front) continue;
      const card = { front, back, detail, from, to };
      const key = keyOf(card);
      if (db.removed.includes(key) || db.tombstones[key]) continue;
      const old = db.cards[key];
      if (!old) added++;
      const created = old?.created_at ?? old?.added ?? now;
      db.cards[key] = {
        ...card,
        added: created,
        created_at: created,
        updated_at: now,
        deleted_at: null,
        srs: old?.srs ?? null,
        dirty: true,
      };
    }
    save();
    return added;
  }

  async function unpack(text) {
    const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(b64 + "===".slice((b64.length + 3) % 4)), (ch) => ch.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const [version, rows] = JSON.parse(await new Response(stream).text());
    if (version !== 1 || !Array.isArray(rows)) throw new Error("format");
    return rows;
  }

  // ---------------------------------------------------- spaced repetition
  /** Canonical SM-2 matching docs/flashcard-spec.md & shared/flashcard-vectors.json. */
  function next(srs, grade, now = Date.now()) {
    const reps = srs?.reps ?? 0;
    let ivl = srs?.ivl ?? 0;
    let ease = srs?.ease ?? 2.5;
    const lapses = srs?.lapses ?? 0;

    if (grade === 0) {
      return {
        algo: "sm2",
        reps: 0,
        ivl: 0,
        ease: round2(Math.max(1.3, ease - 0.2)),
        due: now + 60000,
        lapses: lapses + 1,
        last_reviewed_at: now,
      };
    }
    if (grade === 1) {
      ivl = round1(Math.max(1, ivl * 1.2));
      ease = round2(Math.max(1.3, ease - 0.15));
    } else if (grade === 2) {
      ivl = reps === 0 ? 1 : reps === 1 ? 3 : round1(ivl * ease);
      ease = round2(ease);
    } else {
      ivl = reps === 0 ? 4 : round1(Math.max(ivl * ease * 1.3, 4));
      ease = round2(Math.min(5.0, ease + 0.15));
    }
    return {
      algo: "sm2",
      reps: reps + 1,
      ivl,
      ease,
      due: now + Math.round(ivl * DAY),
      lapses,
      last_reviewed_at: now,
    };
  }

  function mergeSrs(a, b) {
    if (!a) return b ?? null;
    if (!b) return a;
    if (b.last_reviewed_at !== a.last_reviewed_at) {
      return b.last_reviewed_at > a.last_reviewed_at ? b : a;
    }
    if (b.reps !== a.reps) return b.reps > a.reps ? b : a;
    return b.lapses > a.lapses ? b : a;
  }

  function mergeCard(local, remote) {
    const remoteWinsText =
      remote.updated_at > local.updated_at ||
      (remote.updated_at === local.updated_at &&
        remote.deleted_at != null &&
        (local.deleted_at == null || remote.deleted_at > local.deleted_at));
    const winner = remoteWinsText ? remote : local;
    const created_at =
      local.created_at > 0 && remote.created_at > 0
        ? Math.min(local.created_at, remote.created_at)
        : local.created_at || remote.created_at;
    return {
      key: winner.key || keyOf(winner),
      front: winner.front,
      back: winner.back,
      detail: winner.detail || "",
      from: winner.from || "",
      to: winner.to || "",
      added: created_at,
      created_at,
      updated_at: Math.max(local.updated_at || 0, remote.updated_at || 0),
      deleted_at: winner.deleted_at ?? null,
      srs: mergeSrs(local.srs, remote.srs),
      dirty: Boolean(local.dirty),
    };
  }

  const label = (srs) => {
    if (isEn()) {
      return srs.ivl === 0 ? "<1 min" : srs.ivl < 30 ? `${Math.round(srs.ivl)}d` : `${Math.round(srs.ivl / 30)}mo`;
    }
    return srs.ivl === 0 ? "<1 phút" : srs.ivl < 30 ? `${Math.round(srs.ivl)} ngày` : `${Math.round(srs.ivl / 30)} tháng`;
  };

  const all = () => Object.values(db.cards).filter((c) => !c.deleted_at);
  const isDue = (c) => c.srs && c.srs.due <= Date.now();
  function newLeft() {
    if (db.fresh.day !== today()) db.fresh = { day: today(), count: 0 };
    return Math.max(0, NEW_PER_DAY - db.fresh.count);
  }

  // ----------------------------------------------------------------- views
  const views = ["home", "study", "quiz", "done"];
  const show = (id) => views.forEach((v) => { const el = $(v); if (el) el.hidden = v !== id; });

  function toast(text) {
    const t = $("toast");
    if (!t) return;
    t.textContent = text;
    t.hidden = false;
  }

  function recordDailyStat({ reviewed = 0, correct = 0, newLearned = 0 }) {
    const d = today();
    const cur = db.stats[d] || { day: d, reviewed: 0, correct: 0, new_learned: 0, updated_at: 0 };
    db.stats[d] = {
      day: d,
      reviewed: cur.reviewed + reviewed,
      correct: cur.correct + correct,
      new_learned: cur.new_learned + newLearned,
      updated_at: Date.now(),
    };
  }

  function dayFromMs(ms) {
    return new Date(ms).toLocaleDateString("sv");
  }

  function shiftDay(dayStr, deltaDays) {
    const ms = Date.parse(`${dayStr}T12:00:00Z`);
    if (Number.isNaN(ms)) return "";
    return new Date(ms + deltaDays * DAY).toISOString().slice(0, 10);
  }

  function computeStats30d(todayStr = today()) {
    const cards = all();
    let learning = 0;
    let mastered = 0;
    for (const c of cards) {
      if (!c.srs) continue;
      if (c.srs.ivl >= 21) mastered++;
      else learning++;
    }

    const byDay = new Map();
    for (const [d, st] of Object.entries(db.stats || {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      byDay.set(d, {
        day: d,
        reviewed: Number(st?.reviewed) || 0,
        correct: Number(st?.correct) || 0,
        new_learned: Number(st?.new_learned) || 0,
      });
    }
    for (const d of db.days || []) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !byDay.has(d)) {
        byDay.set(d, { day: d, reviewed: 1, correct: 1, new_learned: 0 });
      }
    }

    const activeDays = [...byDay.values()]
      .filter((s) => s.reviewed > 0)
      .map((s) => s.day)
      .sort();
    const activeSet = new Set(activeDays);

    // Current streak carries over from yesterday until end of today.
    let streakCurrent = 0;
    let cursor = activeSet.has(todayStr) ? todayStr : shiftDay(todayStr, -1);
    while (cursor && activeSet.has(cursor)) {
      streakCurrent++;
      cursor = shiftDay(cursor, -1);
    }

    let streakLongest = 0;
    let run = 0;
    let expected = "";
    for (const d of activeDays) {
      run = d === expected ? run + 1 : 1;
      if (run > streakLongest) streakLongest = run;
      expected = shiftDay(d, 1);
    }

    const history = [];
    let rev7 = 0, cor7 = 0, rev30 = 0, cor30 = 0;
    for (let i = 29; i >= 0; i--) {
      const d = shiftDay(todayStr, -i);
      const entry = byDay.get(d) || { day: d, reviewed: 0, correct: 0, new_learned: 0 };
      history.push(entry);
      rev30 += entry.reviewed;
      cor30 += entry.correct;
      if (i < 7) {
        rev7 += entry.reviewed;
        cor7 += entry.correct;
      }
    }

    return {
      learning_count: learning,
      mastered_count: mastered,
      streak_current: streakCurrent,
      streak_longest: streakLongest,
      retention_7d: rev7 > 0 ? Math.round((cor7 / rev7) * 100) : null,
      retention_30d: rev30 > 0 ? Math.round((cor30 / rev30) * 100) : null,
      today: byDay.get(todayStr) || { day: todayStr, reviewed: 0, correct: 0, new_learned: 0 },
      history,
    };
  }

  function streak() {
    return computeStats30d().streak_current;
  }

  function renderStatsPanel() {
    const chart = $("stats-chart");
    if (!chart) return;
    const summary = computeStats30d();
    const unit = isEn() ? "d" : " ngày";
    if ($("st-streak")) $("st-streak").textContent = `${summary.streak_current}${unit} / ${summary.streak_longest}${unit}`;
    if ($("st-retention")) {
      const r7 = summary.retention_7d !== null ? `${summary.retention_7d}%` : "—";
      const r30 = summary.retention_30d !== null ? `${summary.retention_30d}%` : "—";
      $("st-retention").textContent = `${r7} / ${r30}`;
    }
    if ($("st-mastered")) $("st-mastered").textContent = `${summary.learning_count} / ${summary.mastered_count}`;
    if ($("st-today")) $("st-today").textContent = String(summary.today.reviewed);

    const NS = "http://www.w3.org/2000/svg";
    chart.replaceChildren();
    const maxRev = Math.max(1, ...summary.history.map((d) => d.reviewed));
    const width = 300;
    const height = 60;
    const gap = 2;
    const barW = (width - gap * 29) / 30;
    summary.history.forEach((d, idx) => {
      const barH = d.reviewed > 0 ? Math.max(6, Math.round((d.reviewed / maxRev) * (height - 6))) : 3;
      const rect = document.createElementNS(NS, "rect");
      rect.setAttribute("x", String((idx * (barW + gap)).toFixed(2)));
      rect.setAttribute("y", String(height - barH));
      rect.setAttribute("width", String(barW.toFixed(2)));
      rect.setAttribute("height", String(barH));
      rect.setAttribute("rx", "2");
      rect.setAttribute("class", d.reviewed > 0 ? "bar-on" : "bar-off");
      const title = document.createElementNS(NS, "title");
      title.textContent = `${d.day}: ${d.reviewed} (${d.correct})`;
      rect.appendChild(title);
      chart.appendChild(rect);
    });
    if ($("st-axis-start")) $("st-axis-start").textContent = summary.history[0]?.day.slice(5) || "";
    if ($("st-axis-end")) $("st-axis-end").textContent = summary.history[summary.history.length - 1]?.day.slice(5) || "";
  }

  let listLimit = LIST_PAGE;

  function renderSyncBox() {
    const auth = getAuth();
    const outBox = $("sync-logged-out");
    const inBox = $("sync-logged-in");
    if (!outBox || !inBox) return;
    outBox.hidden = Boolean(auth);
    inBox.hidden = !auth;
    if (auth) {
      $("sync-account-email").textContent = auth.email || "";
      const last = $("sync-last");
      if (last) {
        last.textContent = db.lastSyncAt
          ? (isEn()
            ? `· synced ${new Date(db.lastSyncAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`
            : `· đồng bộ lúc ${new Date(db.lastSyncAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}`)
          : "";
      }
    }
  }

  function setSyncStatus(msg) {
    const el = $("sync-status");
    if (!el) return;
    el.textContent = msg;
    el.hidden = !msg;
  }

  function home() {
    const cards = all();
    $("s-due").textContent = cards.filter(isDue).length;
    $("s-new").textContent = Math.min(cards.filter((c) => !c.srs).length, newLeft());
    $("s-total").textContent = cards.length;
    $("empty").hidden = cards.length > 0;
    $("start-study").disabled = $("start-quiz").disabled = !cards.length;
    $("reverse").textContent = isEn()
      ? (db.reverse ? "Front: translation" : "Front: source word")
      : (db.reverse ? "Mặt trước: bản dịch" : "Mặt trước: từ gốc");
    const s = streak();
    $("streak").textContent = s ? `🔥 ${s} ${isEn() ? "days" : "ngày"}` : "";
    renderSyncBox();
    renderStatsPanel();
    renderList();
    show("home");
  }

  function renderList() {
    const needle = ($("search")?.value || "").trim().toLowerCase();
    const list = $("list");
    list.replaceChildren();
    const cards = all()
      .filter((c) => !needle || `${c.front}\n${c.back}`.toLowerCase().includes(needle))
      .sort((a, b) => (b.added || b.created_at || 0) - (a.added || a.created_at || 0));
    const visible = cards.slice(0, listLimit);
    for (const card of visible) {
      const li = document.createElement("li");
      const text = document.createElement("div");
      const front = document.createElement("p");
      front.textContent = card.front;
      const back = document.createElement("small");
      back.textContent =
        card.back +
        (card.srs
          ? (isEn() ? ` · review in ${label(card.srs)}` : ` · ôn lại sau ${label(card.srs)}`)
          : (isEn() ? " · not studied" : " · chưa học"));
      text.append(front, back);
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "×";
      del.setAttribute("aria-label", isEn() ? `Delete ${card.front}` : `Xoá ${card.front}`);
      del.onclick = () => {
        if (!confirm(isEn() ? `Delete card "${card.front}"?` : `Xoá thẻ "${card.front}"?`)) return;
        const k = keyOf(card);
        const now = Date.now();
        db.cards[k] = { ...card, deleted_at: now, updated_at: now, dirty: true };
        db.tombstones[k] = now;
        if (!db.removed.includes(k)) db.removed = [...db.removed.slice(-2000), k];
        save();
        home();
      };
      li.append(text, del);
      list.append(li);
    }

    const wrap = $("list-more-wrap");
    const btn = $("list-more");
    if (wrap && btn) {
      const remaining = cards.length - visible.length;
      wrap.hidden = remaining <= 0;
      if (remaining > 0) {
        const step = Math.min(LIST_PAGE, remaining);
        btn.textContent = isEn()
          ? `Load ${step} more (${remaining} remaining)`
          : `Tải thêm ${step} thẻ (còn ${remaining})`;
      }
    }
  }

  // ------------------------------------------------------------ flashcards
  let queue = [];
  let current = null;

  function startStudy() {
    const due = all().filter(isDue).sort((a, b) => a.srs.due - b.srs.due);
    const fresh = all()
      .filter((c) => !c.srs)
      .sort((a, b) => (a.added || a.created_at || 0) - (b.added || b.created_at || 0))
      .slice(0, newLeft());
    queue = [...due, ...fresh];
    if (!queue.length) return finish(isEn() ? "All caught up for today. See you tomorrow!" : "Hôm nay đã ôn hết. Quay lại vào ngày mai nhé!");
    show("study");
    nextCard();
  }

  function sides(card) {
    const back = document.createElement("span");
    back.textContent = card.back;
    if (card.detail) {
      const d = document.createElement("span");
      d.className = "detail";
      d.textContent = card.detail;
      back.append(d);
    }
    const front = document.createElement("span");
    front.textContent = card.front;
    return db.reverse ? [back, front] : [front, back];
  }

  function nextCard() {
    current = queue.shift();
    if (!current) return finish(isEn() ? "Study session finished. Great job!" : "Xong lượt học. Giỏi lắm!");
    const [front, back] = sides(current);
    $("face-front").replaceChildren(front);
    $("face-back").replaceChildren(back);
    $("face-back").hidden = true;
    $("grades").hidden = true;
    $("hint").hidden = false;
    $("study-left").textContent = isEn() ? `${queue.length + 1} cards left` : `Còn ${queue.length + 1} thẻ`;
    for (let g = 0; g < 4; g++) $(`g${g}`).textContent = label(next(current.srs, g));
  }

  function flip() {
    if (!current || !$("face-back").hidden) return;
    $("face-back").hidden = false;
    $("grades").hidden = false;
    $("hint").hidden = true;
  }

  function grade(g) {
    if (!current) return;
    current = db.cards[keyOf(current)];
    if (!current || current.deleted_at) return nextCard();
    const isNew = !current.srs;
    if (isNew) {
      if (db.fresh.day !== today()) db.fresh = { day: today(), count: 0 };
      db.fresh.count++;
    }
    const now = Date.now();
    current.srs = next(current.srs, g, now);
    current.updated_at = now;
    current.dirty = true;
    if (g === 0) queue.splice(Math.min(queue.length, 3), 0, current);
    recordDailyStat({ reviewed: 1, correct: g >= 1 ? 1 : 0, newLearned: isNew ? 1 : 0 });
    markDay();
    save();
    nextCard();
  }

  function markDay() {
    const d = today();
    if (!db.days.includes(d)) db.days = [...db.days.slice(-400), d];
  }

  const VOICES = { en: "en-US", vi: "vi-VN", ja: "ja-JP", ko: "ko-KR", zh: "zh-CN", fr: "fr-FR", de: "de-DE", es: "es-ES" };
  function speak() {
    if (!current || !("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(current.front);
    u.lang = VOICES[current.from] || current.from || "en-US";
    speechSynthesis.speak(u);
  }

  // ------------------------------------------------------------------ quiz
  let score = { right: 0, total: 0 };
  let quizCards = [];

  function startQuiz() {
    const cards = all();
    if (cards.length < 2) return toast(isEn() ? "Need at least 2 cards for quiz mode." : "Cần ít nhất 2 thẻ để làm trắc nghiệm.");
    quizCards = shuffle(cards).slice(0, 10);
    score = { right: 0, total: 0 };
    show("quiz");
    askNext();
  }

  function askNext() {
    const card = quizCards.shift();
    if (!card) return finish(isEn() ? `${score.right}/${score.total} correct.` : `Đúng ${score.right}/${score.total} câu.`);
    current = card;
    const [q, a] = db.reverse ? ["back", "front"] : ["front", "back"];
    $("quiz-q").textContent = card[q];
    $("quiz-score").textContent = `${score.right}/${score.total}`;
    const others = shuffle(
      all().filter((c) => c !== card && c[a] !== card[a] && c[q] !== card[q]),
    ).slice(0, 3);
    const options = shuffle([card, ...others]);
    const box = $("choices");
    box.replaceChildren();
    for (const option of options) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = option[a];
      b.onclick = () => {
        if ($("quiz-next").hidden === false) return;
        const isCorrect = option === card;
        score.total++;
        if (isCorrect) score.right++;
        b.classList.add(isCorrect ? "right" : "wrong");
        [...box.children][options.indexOf(card)].classList.add("right");
        $("quiz-score").textContent = `${score.right}/${score.total}`;
        $("quiz-next").hidden = false;
        recordDailyStat({ reviewed: 1, correct: isCorrect ? 1 : 0, newLearned: 0 });
        if (isCorrect) markDay();
        save();
      };
      box.append(b);
    }
    $("quiz-next").hidden = true;
  }

  function finish(text) {
    current = null;
    $("done-text").textContent = text;
    show("done");
  }

  // ------------------------------------------------------------------ sync
  async function sendSyncCode() {
    const email = ($("sync-email")?.value || "").trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setSyncStatus(isEn() ? "Enter a valid email address." : "Vui lòng nhập email hợp lệ.");
      return;
    }
    $("sync-send").disabled = true;
    setSyncStatus(isEn() ? "Sending sign-in code…" : "Đang gửi mã đăng nhập…");
    try {
      const res = await fetch(`${apiBase()}/auth/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      $("sync-code-row").hidden = false;
      $("sync-code").focus();
      setSyncStatus(isEn() ? "Code sent! Check your inbox." : "Đã gửi mã! Hãy kiểm tra hộp thư.");
    } catch (err) {
      setSyncStatus(isEn() ? `Could not send code: ${err.message}` : `Không gửi được mã: ${err.message}`);
    } finally {
      $("sync-send").disabled = false;
    }
  }

  async function verifySyncCode() {
    const email = ($("sync-email")?.value || "").trim().toLowerCase();
    const code = ($("sync-code")?.value || "").trim();
    if (!email || code.length < 4) {
      setSyncStatus(isEn() ? "Enter the 6-digit code from your email." : "Nhập mã 6 số từ email của bạn.");
      return;
    }
    $("sync-verify").disabled = true;
    setSyncStatus(isEn() ? "Verifying…" : "Đang xác nhận…");
    try {
      const res = await fetch(`${apiBase()}/auth/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code, device_id: getDeviceId(), platform: "web" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) throw new Error(data.error || `HTTP ${res.status}`);
      setAuth({ token: data.token, email: data.email || email });
      $("sync-code").value = "";
      $("sync-code-row").hidden = true;
      renderSyncBox();
      await syncNow();
    } catch (err) {
      setSyncStatus(isEn() ? `Sign-in failed: ${err.message}` : `Đăng nhập thất bại: ${err.message}`);
    } finally {
      $("sync-verify").disabled = false;
    }
  }

  const syncCard = (key, c) => ({
    key,
    front: c.front,
    back: c.back,
    detail: c.detail || "",
    from: c.from || "",
    to: c.to || "",
    created_at: c.created_at || c.added,
    updated_at: c.updated_at || c.added,
    deleted_at: c.deleted_at ?? null,
    srs: c.srs ? { ...c.srs } : null,
  });
  let syncFlight = null;

  async function syncNow() {
    activateSession();
    const generation = sessionGeneration;
    if (syncFlight?.generation === generation) return null;
    const auth = getAuth();
    if (!auth) {
      setSyncStatus(isEn() ? "Sign in first to sync." : "Đăng nhập trước khi đồng bộ.");
      return null;
    }
    const flight = { generation };
    syncFlight = flight;
    const isCurrentSession = () => generation === sessionGeneration && getAuth()?.token === auth.token;
    const btn = $("sync-now");
    if (btn) btn.disabled = true;
    setSyncStatus(isEn() ? "Syncing…" : "Đang đồng bộ…");

    try {
      const dirtyCards = Object.entries(db.cards)
        .filter(([, c]) => c.dirty || db.lastSyncAt === 0)
        .map(([k, c]) => syncCard(k, c));

      const statsList = Object.values(db.stats || {})
        .filter((s) => (s.updated_at || 0) >= db.lastSyncAt || db.lastSyncAt === 0)
        .slice(-90)
        .map((s) => ({
          day: s.day,
          reviewed: s.reviewed || 0,
          correct: s.correct || 0,
          new_learned: s.new_learned || 0,
        }));

      const SYNC_BATCH = 200;
      const MAX_SYNC_BYTES = 512 * 1024; // server/src/vocab.js MAX_BODY_BYTES
      const byteSize = (payload) => new Blob([JSON.stringify(payload)]).size;
      const skipped = [];
      const prefs = (db.prefsUpdatedAt || 0) > 0
        ? { new_per_day: NEW_PER_DAY, reverse: Boolean(db.reverse), updated_at: db.prefsUpdatedAt }
        : null;

      let since = db.lastSyncAt || 0;
      let sinceKey = null;
      let completed = false;
      let checkpoint = null;
      let totalPulled = 0;
      let totalPushed = 0;
      let serverTime = Date.now();
      let cardIndex = 0;

      for (let page = 0; page < 40; page++) {
        const batch = [];
        const isFirst = page === 0;
        const payload = { since, since_key: sinceKey, cards: batch, stats: isFirst ? statsList : [] };
        if (isFirst && prefs) payload.prefs = prefs;
        if (byteSize(payload) > MAX_SYNC_BYTES) throw new Error("Sync metadata exceeds 512 KiB.");
        while (cardIndex < dirtyCards.length && batch.length < SYNC_BATCH) {
          const card = dirtyCards[cardIndex];
          batch.push(card);
          if (byteSize(payload) > MAX_SYNC_BYTES) {
            batch.pop();
            if (batch.length) break;
            // An individual oversized card stays dirty, without blocking other cards.
            skipped.push(card.key);
            cardIndex++;
            continue;
          }
          cardIndex++;
        }
        const res = await fetch(`${apiBase()}/v1/vocab/sync`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${auth.token}`,
          },
          body: JSON.stringify(payload),
        });
        if (!isCurrentSession()) return null;
        if (res.status === 401) {
          setAuth(null);
          renderSyncBox();
          throw new Error(isEn() ? "Session expired. Please sign in again." : "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
        }
        const data = await res.json().catch(() => ({}));
        if (!isCurrentSession()) return null;
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

        // Acknowledge only the exact state sent in this successful batch.
        // New/imported/reviewed/deleted cards remain dirty for the next sync.
        for (const sent of batch) {
          const local = db.cards[sent.key];
          if (local && JSON.stringify(syncCard(sent.key, local)) === JSON.stringify(sent)) local.dirty = false;
        }
        totalPushed += batch.length;
        serverTime = Number(data.server_now ?? data.server_time) || serverTime;
        if (checkpoint === null) checkpoint = serverTime;

        const remoteCards = Array.isArray(data.cards) ? data.cards : [];
        totalPulled += remoteCards.length;
        for (const rc of remoteCards) {
          const k = rc.key || keyOf(rc);
          const local = db.cards[k];
          if (local?.dirty) continue;
          const updatedAt = Number(rc.updated_at) || Date.now();
          const normalizedRemote = {
            key: k,
            front: rc.front,
            back: rc.back,
            detail: rc.detail || "",
            from: rc.from || "",
            to: rc.to || "",
            created_at: Number(rc.created_at) || Date.now(),
            updated_at: updatedAt,
            deleted_at: rc.deleted_at ?? null,
            srs: normalizeSrs(rc.srs),
          };
          const merged = local ? mergeCard(local, normalizedRemote) : { ...normalizedRemote, added: normalizedRemote.created_at, dirty: false };
          db.cards[k] = merged;
          if (merged.deleted_at) db.tombstones[k] = merged.deleted_at;
          else delete db.tombstones[k];
        }

        const remoteStats = Array.isArray(data.stats) ? data.stats : [];
        for (const st of remoteStats) {
          if (!st || !st.day) continue;
          const prev = db.stats[st.day];
          db.stats[st.day] = {
            day: st.day,
            reviewed: Math.max(prev?.reviewed || 0, Number(st.reviewed) || 0),
            correct: Math.max(prev?.correct || 0, Number(st.correct) || 0),
            new_learned: Math.max(prev?.new_learned || 0, Number(st.new_learned) || 0),
            updated_at: serverTime,
          };
          if (db.stats[st.day].reviewed > 0 && !db.days.includes(st.day)) {
            db.days = [...db.days.slice(-400), st.day];
          }
        }

        if (data.prefs && typeof data.prefs.reverse === "boolean") {
          const remotePrefsAt = Number(data.prefs.updated_at) || 0;
          if (remotePrefsAt > (db.prefsUpdatedAt || 0)) {
            db.reverse = data.prefs.reverse;
            db.prefsUpdatedAt = remotePrefsAt;
          }
        }

        if (data.has_more) {
          // Mirror the server's ORDER BY updated_at, card_key cursor contract.
          const last = remoteCards[remoteCards.length - 1];
          const nextSince = Number(last?.updated_at);
          const nextKey = last && (last.key || keyOf(last));
          if (!Number.isFinite(nextSince) || !nextKey || nextSince < since ||
              (nextSince === since && sinceKey !== null && nextKey <= sinceKey)) {
            throw new Error(isEn() ? "Sync cursor did not advance. Retry sync." : "Con trỏ đồng bộ không tiến. Hãy thử lại.");
          }
          since = nextSince;
          sinceKey = nextKey;
        } else if (cardIndex < dirtyCards.length) {
          since = serverTime;
          sinceKey = null;
        } else {
          completed = true;
          break;
        }
      }
      if (!completed) {
        throw new Error(isEn() ? "Sync incomplete. Retry sync." : "Đồng bộ chưa hoàn tất. Hãy thử lại.");
      }

      db.lastSyncAt = checkpoint;
      save();
      home();
      if (skipped.length) {
        throw new Error(isEn()
          ? `${skipped.length} oversized cards remain unsynced. Shorten their content and retry.`
          : `${skipped.length} th\u1ebb qu\u00e1 l\u1edbn ch\u01b0a \u0111\u01b0\u1ee3c \u0111\u1ed3ng b\u1ed9. H\u00e3y r\u00fat ng\u1eafn n\u1ed9i dung r\u1ed3i th\u1eed l\u1ea1i.`);
      }
      const msg = isEn()
        ? `Synced (${totalPushed} pushed, ${totalPulled} pulled).`
        : `Đã đồng bộ (đẩy ${totalPushed}, nhận ${totalPulled}).`;
      setSyncStatus(msg);
      return { pushed: totalPushed, pulled: totalPulled, synced_at: serverTime };
    } catch (err) {
      if (!isCurrentSession()) return null;
      save();
      setSyncStatus(isEn() ? `Sync failed: ${err.message}` : `Đồng bộ thất bại: ${err.message}`);
      return null;
    } finally {
      if (syncFlight === flight) syncFlight = null;
      if (isCurrentSession() && btn) btn.disabled = false;
    }
  }

  async function logoutSync() {
    const auth = getAuth();
    if (auth?.token) {
      fetch(`${apiBase()}/auth/logout`, {
        method: "POST",
        headers: { authorization: `Bearer ${auth.token}` },
      }).catch(() => {});
    }
    setAuth(null);
    renderSyncBox();
    setSyncStatus(isEn() ? "Signed out." : "Đã đăng xuất.");
  }

  // ---------------------------------------------------------------- backup
  function exportFile() {
    const blob = new Blob([JSON.stringify(db)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `swipelate-flashcards-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function importFile(file) {
    try {
      const data = JSON.parse(await file.text());
      const list = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
      const nextDb = { ...db, cards: { ...db.cards }, tombstones: { ...db.tombstones }, stats: { ...db.stats } };
      const before = all().length;
      const now = Date.now();

      if (Array.isArray(data)) {
        // Desktop JSON backup array format
        for (const card of data) {
          const valid = typeof card?.front === "string" && card.front.trim() && typeof card.back === "string";
          if (!valid) continue;
          const k = keyOf(card);
          if (!nextDb.cards[k] || nextDb.cards[k].deleted_at) {
            const added = card.created_at || (card.at ? card.at * 1000 : now);
            nextDb.cards[k] = {
              front: card.front,
              back: card.back,
              detail: card.detail || "",
              from: card.from || "",
              to: card.to || "",
              added,
              created_at: added,
              updated_at: card.updated_at || now,
              deleted_at: null,
              srs: normalizeSrs(card.srs),
              dirty: true,
            };
          }
        }
      } else if (data?.cards && typeof data.cards === "object" && !Array.isArray(data.cards)) {
        for (const card of Object.values(data.cards)) {
          const valid = typeof card?.front === "string" && card.front.trim() && typeof card.back === "string";
          if (!valid) continue;
          const k = keyOf(card);
          if (!nextDb.cards[k] || nextDb.cards[k].deleted_at) {
            const added = card.created_at || card.added || now;
            nextDb.cards[k] = {
              front: card.front,
              back: card.back,
              detail: card.detail || "",
              from: card.from || "",
              to: card.to || "",
              added,
              created_at: added,
              updated_at: card.updated_at || added,
              deleted_at: card.deleted_at ?? null,
              srs: normalizeSrs(card.srs),
              dirty: true,
            };
          }
        }
        nextDb.days = [...new Set([...db.days, ...list(data.days)])].sort().slice(-400);
        if (data.stats && typeof data.stats === "object" && !Array.isArray(data.stats)) {
          for (const [day, stat] of Object.entries(data.stats)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
            const prev = nextDb.stats[day] || {};
            const reviewed = Math.max(prev.reviewed || 0, Number(stat?.reviewed) || 0);
            nextDb.stats[day] = {
              day,
              reviewed,
              correct: Math.min(reviewed, Math.max(prev.correct || 0, Number(stat?.correct) || 0)),
              new_learned: Math.max(prev.new_learned || 0, Number(stat?.new_learned) || 0),
              updated_at: Math.max(prev.updated_at || 0, Number(stat?.updated_at) || 0),
            };
          }
        }
        nextDb.removed = [...new Set([...db.removed, ...list(data.removed)])].slice(-2000);
        if (data.fresh?.day === today() && data.fresh.count > (db.fresh.day === today() ? db.fresh.count : 0)) {
          nextDb.fresh = data.fresh;
        }
      } else {
        throw new Error("format");
      }

      db = nextDb;
      save();
      home();
      const addedCount = all().length - before;
      toast(isEn() ? `Imported ${addedCount} new cards.` : `Đã nhập ${addedCount} thẻ mới.`);
    } catch {
      toast(isEn() ? "File format is invalid." : "Tệp không đúng định dạng.");
    }
  }

  // ---------------------------------------------------------------- wiring
  $("start-study").onclick = startStudy;
  $("start-quiz").onclick = startQuiz;
  $("flash").onclick = flip;
  $("speak").onclick = speak;
  $("grades").onclick = (e) => {
    const b = e.target.closest("[data-grade]");
    if (b) grade(Number(b.dataset.grade));
  };
  $("quiz-next").onclick = askNext;
  $("search").oninput = () => {
    listLimit = LIST_PAGE;
    renderList();
  };
  if ($("list-more")) {
    $("list-more").onclick = () => {
      listLimit += LIST_PAGE;
      renderList();
    };
  }
  $("export").onclick = exportFile;
  $("import").onchange = (e) => e.target.files[0] && importFile(e.target.files[0]);
  $("reverse").onclick = () => {
    db.reverse = !db.reverse;
    db.prefsUpdatedAt = Date.now();
    save();
    home();
  };
  if ($("sync-send")) $("sync-send").onclick = sendSyncCode;
  if ($("sync-verify")) $("sync-verify").onclick = verifySyncCode;
  if ($("sync-now")) $("sync-now").onclick = syncNow;
  if ($("sync-logout")) $("sync-logout").onclick = logoutSync;

  document.querySelectorAll("[data-home]").forEach((b) => (b.onclick = home));
  document.addEventListener("keydown", (e) => {
    if ($("study").hidden) return;
    if ((e.key === " " || e.key === "Enter") && !e.target.closest?.("button:not(#flash)")) {
      e.preventDefault();
      flip();
    } else if (!$("grades").hidden && "1234".includes(e.key)) grade(Number(e.key) - 1);
  });

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("learn-sw.js").catch(() => {});

  async function load() {
    const match = location.hash.match(/^#d=([\w-]+)/);
    if (!match) return home();
    try {
      const rows = await unpack(match[1]);
      const added = merge(rows);
      // Only clear #d= from the URL AFTER unpack() & merge() succeed!
      history.replaceState(null, "", location.pathname);
      home();
      toast(
        added
          ? (isEn() ? `Added ${added} new cards.` : `Đã thêm ${added} thẻ mới.`)
          : (isEn() ? "Cards already present, no new cards added." : "Bộ thẻ đã có sẵn, không có thẻ mới."),
      );
    } catch {
      home();
      toast(isEn() ? "Card link is corrupted. Scan the QR code again on desktop." : "Liên kết bộ thẻ bị hỏng. Quét lại mã QR trên máy tính.");
    }
  }

  window.__SwipelateLearn = {
    next,
    mergeSrs,
    mergeCard,
    keyOf,
    shuffle,
    merge,
    importFile,
    syncNow,
    streak,
    computeStats30d,
    getDb: () => db,
    home,
  };

  window.addEventListener("swipelate-lang-changed", () => home());
  addEventListener("hashchange", load);
  load();
})();
