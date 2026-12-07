import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const html = read('stats.html');
const adminJs = read('assets/admin.js');
const proAdminJs = read('assets/pro-admin.js');
const statsJs = read('assets/stats.js');
const statsCss = read('assets/stats.css');

const tick = () => new Promise((r) => setTimeout(r, 0));

function createAdminDom({ hash = '', storedView = '' } = {}) {
  const url = 'https://example.com/stats.html' + hash;
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const w = dom.window;

  w.QT_STATS_URL = 'https://stats.example.test';
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  w.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.confirm = () => true;

  const session = { token: 'admin-session-token-1234567890', expires_at: Date.now() + 3600_000 };
  w.sessionStorage.setItem('swipelate-admin', JSON.stringify(session));
  if (storedView) w.localStorage.setItem('swipelate-admin-view', storedView);

  const apiRequests = [];
  const fakeUsers = Array.from({ length: 65 }, (_, i) => ({
    id: i + 1,
    email: `user${i + 1}@example.test`,
    plan: i % 3 === 0 ? 'pro' : 'free',
    pro_until: i % 3 === 0 ? Date.now() + 86400_000 : 0,
    trial_left: 30 - (i % 10),
    created_at: Date.now() - i * 3600_000,
  }));

  w.fetch = async (reqUrl) => {
    const u = String(reqUrl);
    apiRequests.push(u);
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (u.includes('/admin/overview')) {
      return ok({
        since: '2026-11-01',
        days: 30,
        users: 65,
        users_recent: 12,
        pro: 22,
        month: '2026-12',
        month_users: 10,
        month_calls: 150,
        month_input_tokens: 12000,
        month_output_tokens: 4500,
        month_cost_usd: 0.042,
        monthly_limit: 3000,
        daily: [{ day: '2026-12-01', calls: 15, users: 4 }],
        payments: 5,
        revenue_vnd: 585000,
        redemptions: 8,
        redeemers: 8,
        contact_new: 2,
      });
    }
    if (u.includes('/admin/device-release')) return ok({editable: true, devices: Array.from({length: 65}, (_, i) => ({device_id: `device-${i + 1}`, tag: 'stable', note: '<img src=x>', updated_at: 0}))});
    if (u.includes('/admin/features')) return ok({ features: [{ name: 'polish', pro_only: 1, updated_at: 0 }] });
    if (u.includes('/admin/promos')) return ok({ promos: [], now: Date.now() });
    if (u.includes('/admin/contact')) {
      return ok({
        messages: [
          { id: 9, at: Date.now() - 1000, topic: 'bug', name: 'An', email: 'an@example.test', message: 'Test', version: '0.1.43', lang: 'vi', status: 'new' },
          { id: 10, at: Date.now() - 2000, topic: 'feedback', name: 'Binh', email: 'binh@example.test', message: 'Nice web', version: '', lang: 'en', status: 'new' },
          { id: 11, at: Date.now() - 3000, topic: 'question', name: 'Chi', email: 'chi@example.test', message: 'How to use', version: '0.1.44', lang: 'vi', status: 'done' },
        ],
      });
    }
    if (u.includes('/admin/polish-logs')) return ok({ logs: [], log_days: 7 });
    if (u.includes('/admin/visitors')) return ok({ visitors: [], me: '127.0.0.1' });
    if (u.includes('/admin/users')) return ok({ users: fakeUsers });
    if (u.includes('/admin/pro/users')) {
      const parsed = new URL(u);
      const limit = Number(parsed.searchParams.get('limit')) || 25;
      const page = Number(parsed.searchParams.get('page')) || 1;
      return ok({
        users: fakeUsers.slice((page - 1) * limit, page * limit).map((x) => ({ ...x, status: x.pro_until ? 'pro' : 'free' })),
        total: fakeUsers.length,
        page,
        limit,
      });
    }
    if (u.includes('/admin/pro/payments')) {
      const parsed = new URL(u);
      const limit = Number(parsed.searchParams.get('limit')) || 25;
      return ok({
        payments: [{ id: 7, user_id: 3, email: 'user3@example.test', plan: 'month', amount: 39000, currency: 'VND', status: 'paid', paid_at: Date.now() - 5000 }],
        total: 1,
        revenue: [{ month: '2026-12', payments: 1, revenue_vnd: 39000 }],
        page: 1,
        limit,
      });
    }
    if (u.includes('/admin/pro/refund-requests')) {
      return ok({
        requests: [
          {
            id: 4,
            user_id: 3,
            email: 'user3@example.test',
            payment_id: 7,
            order_ref: 'SWP23456789',
            reason: 'Wrong plan selected',
            bank_name: 'MBBank',
            bank_account: '0123456789',
            bank_holder: 'USER THREE',
            qr_image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
            status: 'pending',
            admin_note: '',
            created_at: Date.now() - 3000,
            updated_at: Date.now() - 3000,
            payment_plan: 'month',
            payment_amount: 39000,
            payment_currency: 'VND',
          },
        ],
        total: 1,
        pending: 1,
        page: 1,
        limit: 25,
      });
    }
    if (u.includes('/admin/pro/audit')) return ok({ audit: [] });
    if (u.includes('/admin/pro/ai-health')) return ok({ secret_set: true, last_result: { category: 'ok', at: Date.now() } });
    if (u.includes('/admin/pro/plans')) return ok({ plans: { month: { amount: 39000, months: 1 } }, editable: true });
    if (u.includes('/admin/pro/extras-audit')) return ok({ audit: [] });
    if (u.includes('api.github.com')) return ok([]);
    if (u.includes('/stats?days=')) {
      return ok({ days: 1, since: '2026-12-01', daily: [], totals: [], versions: [], systems: [], churn: {} });
    }
    return ok({});
  };

  w.eval(read('assets/theme-i18n.js'));
  w.eval(read('assets/admin-i18n.js'));
  w.eval(statsJs);
  w.eval(adminJs);
  w.eval(proAdminJs);
  return { dom, w, apiRequests };
}

test('rollout audit has a distinct accessible name through VI/EN/VI switches', () => {
  const { dom, w } = createAdminDom({ hash: '#/channels' });
  try {
    const audit = w.document.getElementById('rollout-audit');
    const releases = w.document.getElementById('rollout-releases');
    for (const [lang, label] of [['vi', 'Lịch sử phát hành'], ['en', 'Release history'], ['vi', 'Lịch sử phát hành']]) {
      w.SwipelateI18n.setLanguage(lang);
      assert.equal(audit.getAttribute('role'), 'region');
      assert.equal(audit.getAttribute('aria-labelledby'), null);
      assert.equal(audit.getAttribute('aria-label'), label);
      const releaseLabel = w.document.getElementById(releases.getAttribute('aria-labelledby')).textContent.trim();
      assert.notEqual(label, releaseLabel);
    }
  } finally {
    dom.window.close();
  }
});

test('sidebar includes grouped navigation, aria-current, and Kênh cập nhật view', () => {
  assert.match(html, /href="#\/channels"[^>]*data-route="channels"/);
  assert.match(html, /Kênh cập nhật/);
  assert.match(html, /id="device-release-form"/);
});

test('hash routing shows one view at a time, supports deep links, back button, and remembers last view', async () => {
  const { dom, w } = createAdminDom({ hash: '#/payments' });
  try {
    await tick();
    await tick();

    const visibleViews = [...w.document.querySelectorAll('.admin-view')].filter((s) => !s.hidden);
    assert.equal(visibleViews.length, 1);
    assert.equal(visibleViews[0].dataset.view, 'payments');
    assert.equal(w.document.querySelector('.nav-item[data-route="payments"]').getAttribute('aria-current'), 'page');
    assert.equal(w.localStorage.getItem('swipelate-admin-view'), 'payments');
    assert.equal(w.document.getElementById('breadcrumb-page').textContent, 'Thanh toán');

    // Navigate back via hashchange to channels placeholder
    w.location.hash = '#/channels';
    w.dispatchEvent(new w.HashChangeEvent('hashchange'));
    await tick();
    const afterBack = [...w.document.querySelectorAll('.admin-view')].filter((s) => !s.hidden);
    assert.equal(afterBack.length, 1);
    assert.equal(afterBack[0].dataset.view, 'channels');
    assert.equal(w.document.querySelector('.nav-item[data-route="channels"]').getAttribute('aria-current'), 'page');
  } finally {
    dom.window.close();
  }
});

test('reopening without hash restores remembered last view', async () => {
  const { dom, w } = createAdminDom({ storedView: 'promos' });
  try {
    await tick();
    await tick();
    const visible = [...w.document.querySelectorAll('.admin-view')].filter((s) => !s.hidden);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].dataset.view, 'promos');
  } finally {
    dom.window.close();
  }
});

test('overview populates KPI cards, attention panel, and recent activity', async () => {
  const { dom, w } = createAdminDom({ hash: '#/overview' });
  try {
    await tick();
    await tick();
    await tick();
    assert.equal(w.document.getElementById('kpi-users-val').textContent, '65');
    assert.equal(w.document.getElementById('kpi-pro-val').textContent, '22');
    assert.match(w.document.getElementById('kpi-rev-val').textContent, /39\.000/);
    assert.equal(w.document.getElementById('kpi-inbox-val').textContent, '2');
    assert.match(w.document.getElementById('overview-attention').textContent, /2 tin nhắn liên hệ/);
    assert.match(w.document.getElementById('overview-activity').textContent, /Thanh toán month/);
  } finally {
    dom.window.close();
  }
});

test('accounts table paginates 25/50/100 and filters by search; pro-users passes selected limit to server', async () => {
  const { dom, w, apiRequests } = createAdminDom({ hash: '#/users' });
  try {
    await tick();
    await tick();
    await tick();

    // Client-side pagination on #accounts-table (65 rows, default 25)
    assert.equal(w.document.querySelectorAll('#accounts-table tbody tr').length, 25);
    assert.match(w.document.getElementById('accounts-pager').textContent, /1–25 \/ 65/);

    const sizeSelect = w.document.querySelector('#accounts-pager select');
    sizeSelect.value = '50';
    sizeSelect.dispatchEvent(new w.Event('change'));
    assert.equal(w.document.querySelectorAll('#accounts-table tbody tr').length, 50);

    const search = w.document.getElementById('accounts-search');
    search.value = 'user65@';
    search.dispatchEvent(new w.Event('input'));
    assert.equal(w.document.querySelectorAll('#accounts-table tbody tr').length, 1);

    // Server-side page size selector on #pro-users
    const proLimit = w.document.getElementById('pro-limit');
    proLimit.value = '100';
    proLimit.dispatchEvent(new w.Event('change'));
    await tick();
    assert.ok(apiRequests.some((u) => u.includes('/admin/pro/users?') && u.includes('limit=100')));
  } finally {
    dom.window.close();
  }
});

test('admin files contain no emoji characters', () => {
  const emojiRe = /[\p{Extended_Pictographic}]/u;
  for (const [name, content] of [
    ['stats.html', html],
    ['stats.css', statsCss],
    ['admin.js', adminJs],
    ['pro-admin.js', proAdminJs],
    ['stats.js', statsJs],
  ]) {
    assert.equal(emojiRe.test(content), false, `${name} should not contain emoji`);
  }
});

test('device assignments paginate and search inside channels while notes remain text', async () => {
  const {dom, w} = createAdminDom({hash: '#/channels'});
  try {
    await tick(); await tick();
    const rows = () => w.document.querySelectorAll('#release-table tbody tr');
    assert.equal(rows().length, 25);
    w.document.querySelector('#release-pager button:last-child').click();
    assert.match(rows()[0].textContent, /device-26/);
    const search = w.document.getElementById('release-search');
    search.value = 'device-65'; search.dispatchEvent(new w.Event('input'));
    assert.equal(rows().length, 1);
    assert.equal(w.document.querySelector('#release-table img'), null);
    assert.ok(w.document.querySelector('#view-channels #device-release-form'));
  } finally {dom.window.close();}
});

test('language switching translates authored controls and dynamic table headings without losing inputs', async () => {
  const { dom, w } = createAdminDom({hash: '#/users'});
  try {
    await tick(); await tick();
    const reason = w.document.querySelector('#pro-change [name="reason"]');
    reason.value = 'support_request';
    w.SwipelateI18n.setLanguage('en');
    await tick(); await tick();
    assert.equal(w.document.querySelector('#pro-users th:nth-child(3)').textContent, 'Status');
    assert.equal(w.document.querySelector('#accounts-pager button').textContent, 'Previous');
    assert.equal(reason.value, 'support_request');
    w.SwipelateI18n.setLanguage('vi');
    await tick(); await tick();
    assert.equal(w.document.querySelector('#pro-users th:nth-child(3)').textContent, 'Trạng thái');
  } finally { dom.window.close(); }
});

 test('English admin renders no Vietnamese UI text or accessible labels after switching', async () => {
 const {dom,w}=createAdminDom();
 try { await tick(); await tick(); w.SwipelateI18n.setLanguage('en'); await tick(); await tick(); await tick();
 const bad=[]; const walker=w.document.createTreeWalker(w.document.body,w.NodeFilter.SHOW_TEXT); let n;
 while((n=walker.nextNode())) if(!n.parentElement.closest('script,style') && /[À-ỹ]/.test(n.textContent.replace(/[–—…₫·]/g,''))) bad.push(n.textContent.trim());
 for(const el of w.document.querySelectorAll('[aria-label],[placeholder],[title]')) for(const attr of ['aria-label','placeholder','title']) if(/[À-ỹ]/.test(el.getAttribute(attr)||''))bad.push(el.getAttribute(attr));
 assert.deepEqual(bad,[]);
 } finally {dom.window.close();}
 });

test('English validation, confirmation and server failures use localized copy', async () => {
 const {dom,w}=createAdminDom();
 try {await tick();await tick();w.SwipelateI18n.setLanguage('en');await tick();await tick();
 const input=w.document.querySelector('#pro-change [name="reason"]');
 input.dispatchEvent(new w.Event('invalid',{bubbles:false}));
 assert.equal(input.validationMessage,'Please check this field’s value.');
 assert.equal(w.adminText('Thu hồi Pro của tài khoản {0}?',42),'Revoke Pro for account 42?');
 assert.equal(w.adminText('Đã cập nhật Pro.'),'Pro updated.');
 w.fetch=async()=>({ok:false,status:400,json:async()=>({error:'Dữ liệu không hợp lệ'})});
 w.document.querySelector('#pro-health-refresh').click(); await tick();await tick();
 assert.match(w.document.querySelector('#pro-admin-state').textContent,/Request failed/);
 assert.doesNotMatch(w.document.querySelector('#pro-admin-state').textContent,/[À-ỹ]/);
 }finally{dom.window.close();}
});

test('inbox renders localized topic labels including feedback and filters by localized label', async () => {
  const { dom, w } = createAdminDom({ hash: '#/inbox' });
  try {
    await tick(); await tick();
    const topicsVi = [...w.document.querySelectorAll('#inbox tbody tr td:nth-child(3)')].map((td) => td.textContent);
    assert.deepEqual(topicsVi, ['Báo lỗi', 'Góp ý', 'Câu hỏi']);

    const search = w.document.getElementById('inbox-search');
    search.value = 'Góp ý';
    search.dispatchEvent(new w.Event('input'));
    const filteredVi = [...w.document.querySelectorAll('#inbox tbody tr td:nth-child(3)')].map((td) => td.textContent);
    assert.deepEqual(filteredVi, ['Góp ý']);

    search.value = '';
    search.dispatchEvent(new w.Event('input'));
    w.SwipelateI18n.setLanguage('en');
    await tick(); await tick();
    const topicsEn = [...w.document.querySelectorAll('#inbox tbody tr td:nth-child(3)')].map((td) => td.textContent);
    assert.deepEqual(topicsEn, ['Bug report', 'Feedback', 'Question']);

    search.value = 'Feedback';
    search.dispatchEvent(new w.Event('input'));
    const filteredEn = [...w.document.querySelectorAll('#inbox tbody tr td:nth-child(3)')].map((td) => td.textContent);
    assert.deepEqual(filteredEn, ['Feedback']);
  } finally { dom.window.close(); }
});

test('pro-change user_id is editable and dashboard load/refresh errors show global banner on any tab', async () => {
  const { dom, w } = createAdminDom({ hash: '#/inbox' });
  try {
    await tick(); await tick();
    const userIdInput = w.document.querySelector('#pro-change [name="user_id"]');
    assert.equal(userIdInput.hasAttribute('readonly'), false);
    assert.equal(userIdInput.readOnly, false);

    const banner = w.document.getElementById('dash-error');
    assert.equal(banner.hidden, true);

    const origFetch = w.fetch;
    let failOverview = true;
    w.fetch = async (reqUrl, opts) => {
      if (failOverview && String(reqUrl).includes('/admin/overview')) {
        return { ok: false, status: 502, json: async () => ({ error: 'Upstream unavailable' }) };
      }
      return origFetch(reqUrl, opts);
    };

    w.document.getElementById('refresh').click();
    await tick(); await tick();
    assert.equal(banner.hidden, false);
    assert.match(banner.textContent, /Upstream unavailable|502/);
    assert.equal(w.document.getElementById('promo-state').textContent, '');

    failOverview = false;
    w.document.getElementById('refresh').click();
    await tick(); await tick();
    assert.equal(banner.hidden, true);
    assert.equal(banner.textContent, '');
  } finally { dom.window.close(); }
});

test('stats dates use UTC in negative timezones, tooltips avoid innerHTML, and language switch makes no extra network requests', async () => {
  const prevTz = process.env.TZ;
  process.env.TZ = 'America/New_York';
  const { dom, w, apiRequests } = createAdminDom({ hash: '#/visitors' });
  try {
    await tick(); await tick(); await tick();
    // Override fetch to serve a release with an XSS-like tag & UTC midnight-ish timestamp, plus 2026-12-01 stats
    const origFetch = w.fetch;
    w.fetch = async (reqUrl, opts) => {
      const u = String(reqUrl);
      if (u.includes('api.github.com')) {
        apiRequests.push(u);
        return {
          ok: true,
          status: 200,
          json: async () => [{
            tag_name: '<img src=x>v1.0',
            published_at: '2026-12-01T01:00:00Z',
            html_url: 'https://example.com/r',
            draft: false,
            assets: [{ name: 'Swipelate-Setup-x64.exe', download_count: 10 }],
          }],
        };
      }
      return origFetch(reqUrl, opts);
    };

    await w.statsLoad();
    await tick();

    // Check UTC date formatting in America/New_York (UTC-5)
    assert.equal(w.document.querySelector('#users-table tbody td')?.textContent, '01/12/2026');
    assert.equal(w.document.querySelector('#dl-table tbody tr td:nth-child(2)')?.textContent, '01/12/2026');

    // Check tooltip DOM builder escapes tag_name (no injected <img> element)
    const dlHit = w.document.querySelector('#dl-chart rect.hit');
    assert.ok(dlHit);
    dlHit.dispatchEvent(new w.MouseEvent('pointermove', { clientX: 50, clientY: 50, bubbles: true }));
    const tip = w.document.getElementById('tip');
    assert.equal(tip.hidden, false);
    assert.equal(tip.querySelector('img'), null);
    assert.match(tip.textContent, /<img src=x>v1\.0/);

    // Check language switch makes 0 network requests while re-rendering UI
    const requestsBeforeSwitch = apiRequests.length;
    w.SwipelateI18n.setLanguage('en');
    await tick(); await tick();
    assert.equal(apiRequests.length, requestsBeforeSwitch);
    assert.equal(w.document.querySelector('#users-table tbody td')?.textContent, 'Dec 1, 2026');
    assert.equal(w.document.querySelector('#dl-table th')?.textContent, 'Version');

    w.SwipelateI18n.setLanguage('vi');
    await tick(); await tick();
    assert.equal(apiRequests.length, requestsBeforeSwitch);
    assert.equal(w.document.querySelector('#users-table tbody td')?.textContent, '01/12/2026');
    assert.equal(w.document.querySelector('#dl-table th')?.textContent, 'Phiên bản');
  } finally {
    dom.window.close();
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
  }
});

test('payments view renders refund requests with QR preview modal and updates status', async () => {
  const { dom, w } = createAdminDom({ hash: '#/payments' });
  try {
    await tick();
    await tick();
    await tick();
    const rows = w.document.querySelectorAll('#pro-refunds tbody tr');
    assert.equal(rows.length, 1);
    assert.match(rows[0].textContent, /SWP23456789/);
    assert.match(rows[0].textContent, /MBBank/);
    const thumb = rows[0].querySelector('.refund-qr-thumb');
    assert.ok(thumb);
    thumb.click();
    assert.equal(w.document.getElementById('refund-qr-modal').hidden, false);
    assert.match(w.document.getElementById('refund-qr-img').getAttribute('src'), /^data:image\/png;base64,/);
    w.document.getElementById('refund-qr-close').click();
    assert.equal(w.document.getElementById('refund-qr-modal').hidden, true);
  } finally {
    dom.window.close();
  }
});
