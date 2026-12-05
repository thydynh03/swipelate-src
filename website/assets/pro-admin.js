// All remote values are text nodes; no HTML interpolation or key entry.
(() => {
  const T = (text, ...args) => window.adminText?.(text, ...args) || text.replace(/\{(\d+)\}/g, (_, i) => String(args[i] ?? ""));
  const $ = id => document.getElementById(id);
  const apiRoot = (window.QT_STATS_URL || '').replace(/\/$/, '');
  let userPage = 1, paymentPage = 1, refundPage = 1, auditPage = 1, pending = null;
  const date = value => value ? new Date(value).toLocaleString(window.SwipelateI18n?.getActiveLang() === 'en' ? 'en-US' : 'vi-VN') : '—';
  const money = value => Number(value || 0).toLocaleString(window.SwipelateI18n?.getActiveLang() === 'en' ? 'en-US' : 'vi-VN') + ' ₫';
  const node = (tag, value) => { const e = document.createElement(tag); e.textContent = String(value ?? ''); return e; };
  async function api(path, body) {
    const response = await fetch(apiRoot + '/admin/pro/' + path, {
      method: body ? 'POST' : 'GET', cache: 'no-store',
      headers: {'content-type':'application/json', ...window.SwipelateAdmin.headers()},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) window.SwipelateAdmin.signOut();
    if (!response.ok) throw new Error(window.adminError?.(data.error) || T("Lỗi {0}", response.status));
    return data;
  }
  const report = (task, containerId) => Promise.resolve().then(task).catch(error => {
    $('pro-admin-state').textContent = error.message;
    if (containerId && $(containerId)) {
      const p = node('p', error.message);
      p.className = 'state is-error';
      p.setAttribute('role', 'alert');
      $(containerId).replaceChildren(p);
    }
  });
  function setLoading(id) {
    const box = $(id);
    if (!box) return;
    const p = node('p', T('Đang tải dữ liệu…'));
    p.className = 'state';
    box.replaceChildren(p);
  }
  function table(id, headers, rows, emptyText = T('Chưa có dữ liệu')) {
    const t = node('table',''); t.className = 'admin-table';
    const head = node('tr',''); headers.forEach(h => head.append(node('th',h)));
    const thead = node('thead',''); thead.append(head); t.append(thead);
    const body = node('tbody','');
    for (const row of rows) {
      const tr = node('tr','');
      for (const value of row) { const td = node('td',''); td.append(value instanceof Node ? value : document.createTextNode(String(value ?? ''))); tr.append(td); }
      body.append(tr);
    }
    t.append(body);
    const empty = node('p', emptyText); empty.className = 'state';
    $(id).replaceChildren(rows.length ? t : empty);
  }
  const clientState = new Map();
  function pagedTable(id, pagerId, headers, allRows, emptyText = T('Chưa có dữ liệu')) {
    let st = clientState.get(id);
    if (!st) { st = { page: 1, limit: 25 }; clientState.set(id, st); }
    const total = allRows.length;
    const pages = Math.max(1, Math.ceil(total / st.limit));
    if (st.page > pages) st.page = pages;
    if (st.page < 1) st.page = 1;
    const start = (st.page - 1) * st.limit;
    const slice = allRows.slice(start, start + st.limit);
    table(id, headers, slice, emptyText);
    const pager = $(pagerId);
    if (!pager) return;
    const select = document.createElement('select');
    select.setAttribute('aria-label', T('Số dòng mỗi trang'));
    for (const n of [25, 50, 100]) {
      const opt = node('option', n); opt.value = String(n);
      if (n === st.limit) opt.selected = true;
      select.append(opt);
    }
    select.addEventListener('change', () => {
      st.limit = Number(select.value) || 25;
      st.page = 1;
      pagedTable(id, pagerId, headers, allRows, emptyText);
    });
    const sizeLabel = document.createElement('label'); sizeLabel.className = 'pager-size';
    sizeLabel.append(node('span', T('Hiển thị')), select);
    const from = total ? start + 1 : 0;
    const to = Math.min(start + st.limit, total);
    const info = node('span', total ? T("{0}–{1} / {2} dòng", from, to, total) : T("0 dòng"));
    info.className = 'pager-info';
    const prev = node('button', T('Trước')); prev.type = 'button'; prev.className = 'ghost-btn'; prev.disabled = st.page <= 1;
    prev.addEventListener('click', () => { if (st.page > 1) { st.page -= 1; pagedTable(id, pagerId, headers, allRows, emptyText); } });
    const next = node('button', T('Sau')); next.type = 'button'; next.className = 'ghost-btn'; next.disabled = st.page >= pages;
    next.addEventListener('click', () => { if (st.page < pages) { st.page += 1; pagedTable(id, pagerId, headers, allRows, emptyText); } });
    const nav = document.createElement('div'); nav.className = 'pager-nav';
    nav.append(info, prev, next);
    pager.replaceChildren(sizeLabel, nav);
  }
  function button(label, handler) { const b = node('button',label); b.type='button'; b.className='link-btn'; b.addEventListener('click',handler); return b; }
  function syncDaysField() {
    const f = $('pro-change').elements;
    const needsDays = f.action.value === 'grant' || f.action.value === 'extend';
    f.days.required = needsDays;
    f.days.min = needsDays ? '1' : '0';
    f.days.disabled = !needsDays;
  }
  function select(user, payment) {
    window.SwipelateAdmin?.navigate?.('users');
    const f = $('pro-change').elements;
    f.user_id.value = user; f.payment_id.value = payment || '';
    f.action.value = payment ? 'refund_note' : 'grant';
    syncDaysField();
    f.reason.focus(); $('pro-change').scrollIntoView({block:'center',behavior:'smooth'});
  }
  function pager(prefix, data) {
    const from = data.total ? (data.page - 1) * data.limit + 1 : 0;
    const to = Math.min(data.page * data.limit, data.total);
    $(prefix+'-page').textContent = data.total ? T("Trang {0} ({1}–{2} / {3} dòng)", data.page, from, to, data.total) : T("0 dòng");
    $(prefix+'-prev').disabled = data.page <= 1;
    $(prefix+'-next').disabled = data.page * data.limit >= data.total;
  }
  let cachedUsersData = null;
  function renderUsers() {
    if (!cachedUsersData) return;
    table('pro-users',['ID','Email',T('Trạng thái'),T('Hạn Pro'),T('Lượt thử'),T('Thao tác')],cachedUsersData.users.map(u => [u.id,u.email,u.status,date(u.pro_until),u.trial_left,button(T('Chọn'),() => select(u.id))]));
    pager('pro',cachedUsersData);
  }
  async function users() {
    setLoading('pro-users');
    const params = new URLSearchParams(new FormData($('pro-user-search')));
    params.set('page', userPage);
    params.set('limit', $('pro-limit')?.value || '25');
    cachedUsersData = await api('users?' + params);
    renderUsers();
  }
  let cachedPaymentsData = null;
  function renderPayments() {
    if (!cachedPaymentsData) return;
    const data = cachedPaymentsData;
    table('pro-payments',['ID','Email',T('Gói'),T('Số tiền'),T('Trạng thái'),T('Ngày trả'),T('Ghi chú')],data.payments.map(p => [p.id,p.email,p.plan,p.currency === 'VND' ? money(p.amount) : `${p.amount} ${p.currency}`,p.status,date(p.paid_at),button(T('Ghi chú hoàn tiền'),() => select(p.user_id,p.id))]));
    const revenueRows = (data.revenue || []).map(r => [r.month,r.payments,money(r.revenue_vnd)]);
    pagedTable('pro-revenue', 'pro-revenue-pager', [T('Tháng UTC'),T('Thanh toán'),T('Doanh thu VND')], revenueRows);
    pager('pay',data);
  }
  async function payments() {
    setLoading('pro-payments');
    const formData = new FormData($('pro-payment-search'));
    const statusFilter = formData.get('status') || '';
    const params = new URLSearchParams(formData);
    params.set('page', paymentPage);
    params.set('limit', $('pay-limit')?.value || '25');
    const data = await api('payments?' + params);
    cachedPaymentsData = data;
    renderPayments();
    const patch = { revenue: data.revenue || [] };
    if (!statusFilter) {
      patch.payments = (data.payments || []).slice(0, 8);
      patch.pendingPayments = (data.payments || []).filter(p => p.status === 'pending').length;
    }
    window.SwipelateAdmin?.reportProState?.(patch);
  }
  const SAFE_QR_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
  let cachedRefundsData = null;
  function refundStatusLabel(status) {
    const map = {
      pending: T('Chờ xử lý'),
      approved: T('Đã duyệt'),
      completed: T('Đã hoàn tiền'),
      rejected: T('Từ chối'),
    };
    return map[status] || status || '—';
  }
  function openQrModal(req) {
    const modal = $('refund-qr-modal');
    const img = $('refund-qr-img');
    if (!modal || !img || !SAFE_QR_RE.test(req.qr_image || '')) return;
    img.src = req.qr_image;
    if ($('refund-qr-title')) $('refund-qr-title').textContent = T('Mã QR hoàn tiền #{0}', req.id);
    const meta = [req.email, req.order_ref, req.bank_name, req.bank_account, req.bank_holder].filter(Boolean).join(' · ');
    if ($('refund-qr-meta')) $('refund-qr-meta').textContent = meta;
    modal.hidden = false;
  }
  function closeQrModal() {
    const modal = $('refund-qr-modal');
    const img = $('refund-qr-img');
    if (modal) modal.hidden = true;
    if (img) img.removeAttribute('src');
  }
  async function updateRefundStatus(req, nextStatus) {
    const stateEl = $('pro-refunds-state');
    const note = window.prompt ? window.prompt(T('Ghi chú quản trị (tuỳ chọn)'), req.admin_note || '') : (req.admin_note || '');
    if (note === null) return;
    if (stateEl) stateEl.textContent = T('Đang cập nhật…');
    try {
      await api('refund-requests', { id: req.id, status: nextStatus, admin_note: note });
      if (stateEl) stateEl.textContent = T('Đã cập nhật yêu cầu hoàn tiền #{0}.', req.id);
      await Promise.allSettled([refunds(), window.SwipelateAdmin.refreshOverview?.()]);
    } catch (error) {
      if (stateEl) stateEl.textContent = error.message;
    }
  }
  function renderRefunds() {
    if (!cachedRefundsData || !$('pro-refunds')) return;
    const data = cachedRefundsData;
    const list = Array.isArray(data.requests) ? data.requests : [];
    const rows = list.map((r) => {
      const orderCell = document.createElement('div');
      orderCell.className = 'refund-cell-stack';
      const orderMain = [r.order_ref || (r.payment_id ? `#${r.payment_id}` : '—'), r.payment_plan].filter(Boolean).join(' · ');
      orderCell.append(node('div', orderMain));
      if (r.payment_amount) {
        orderCell.append(node('small', r.payment_currency === 'VND' ? money(r.payment_amount) : `${r.payment_amount} ${r.payment_currency || ''}`));
      }

      const payoutCell = document.createElement('div');
      payoutCell.className = 'refund-cell-stack';
      const bankLine = [r.bank_name, r.bank_account].filter(Boolean).join(' · ');
      if (bankLine) payoutCell.append(node('div', bankLine));
      if (r.bank_holder) payoutCell.append(node('small', r.bank_holder));
      if (SAFE_QR_RE.test(r.qr_image || '')) {
        const qrWrap = document.createElement('div');
        qrWrap.className = 'refund-qr-cell';
        const thumb = document.createElement('img');
        thumb.src = r.qr_image;
        thumb.alt = 'QR';
        thumb.className = 'refund-qr-thumb';
        thumb.width = 44;
        thumb.height = 44;
        thumb.addEventListener('click', () => openQrModal(r));
        const viewBtn = button(T('Xem mã QR'), () => openQrModal(r));
        qrWrap.append(thumb, viewBtn);
        payoutCell.append(qrWrap);
      } else if (!bankLine && !r.bank_holder) {
        payoutCell.append(node('span', '—'));
      }

      const reasonCell = document.createElement('div');
      reasonCell.className = 'cell-msg';
      reasonCell.textContent = r.reason || '';

      const statusCell = document.createElement('div');
      statusCell.className = 'refund-cell-stack';
      const badge = node('span', refundStatusLabel(r.status));
      badge.className = `refund-status is-${r.status || 'pending'}`;
      statusCell.append(badge);
      if (r.admin_note) statusCell.append(node('small', r.admin_note));

      const actionCell = document.createElement('div');
      actionCell.className = 'refund-actions';
      if (r.status !== 'approved') actionCell.append(button(T('Duyệt'), () => updateRefundStatus(r, 'approved')));
      if (r.status !== 'completed') actionCell.append(button(T('Đã hoàn'), () => updateRefundStatus(r, 'completed')));
      if (r.status !== 'rejected') actionCell.append(button(T('Từ chối'), () => updateRefundStatus(r, 'rejected')));

      return [r.id, date(r.created_at), r.email, orderCell, payoutCell, reasonCell, statusCell, actionCell];
    });
    table(
      'pro-refunds',
      ['ID', T('Thời gian'), 'Email', T('Đơn hàng'), T('Thông tin nhận tiền'), T('Lý do'), T('Trạng thái'), T('Thao tác')],
      rows,
      data.migration_needed ? T('Cần chạy migration server/refund-requests.sql.') : T('Chưa có yêu cầu hoàn tiền nào.'),
    );
    if ($('refund-page')) pager('refund', { total: data.total || 0, page: data.page || 1, limit: data.limit || 25 });
  }
  async function refunds() {
    if (!$('pro-refunds')) return;
    setLoading('pro-refunds');
    const form = $('pro-refund-search');
    const params = form ? new URLSearchParams(new FormData(form)) : new URLSearchParams();
    params.set('page', refundPage);
    params.set('limit', $('refund-limit')?.value || '25');
    cachedRefundsData = await api('refund-requests?' + params);
    renderRefunds();
    const payBadge = $('nav-payments-badge');
    if (payBadge && typeof cachedRefundsData.pending === 'number') {
      payBadge.textContent = String(cachedRefundsData.pending);
      payBadge.hidden = !cachedRefundsData.pending;
    }
  }
  let cachedAudit = [];
  let cachedAuditLoaded = false;
  let cachedAuditLimit = 25;
  function renderAuditRows() {
    if (!cachedAuditLoaded) return;
    const q = ($('pro-audit-search')?.value || '').trim().toLowerCase();
    const filtered = q
      ? cachedAudit.filter(a => `${a.user_id} ${a.action} ${a.reason || ''}`.toLowerCase().includes(q))
      : cachedAudit;
    table('pro-audit',[T('Thời gian'),T('Tài khoản'),T('Thao tác'),T('Lý do'),T('Hạn trước'),T('Hạn sau')],filtered.map(a => [date(a.at),a.user_id,a.action,a.reason,date(a.before_until),date(a.after_until)]), q ? T("Không có bản ghi khớp.") : T('Chưa có dữ liệu'));
    if ($('audit-page')) $('audit-page').textContent = T("Trang {0} · {1} dòng", auditPage, cachedAudit.length);
  }
  async function audit() {
    setLoading('pro-audit');
    const limit = Number($('audit-limit')?.value) || 25;
    const data = await api(`audit?page=${auditPage}&limit=${limit}`);
    cachedAudit = data.audit || [];
    cachedAuditLimit = limit;
    cachedAuditLoaded = true;
    renderAuditRows();
    if ($('audit-prev')) $('audit-prev').disabled = auditPage <= 1;
    if ($('audit-next')) $('audit-next').disabled = cachedAudit.length < cachedAuditLimit;
    if (auditPage === 1) window.SwipelateAdmin?.reportProState?.({ audit: cachedAudit.slice(0, 8) });
  }
  let cachedHealthData = null;
  function renderHealth() {
    if (!cachedHealthData) return;
    const data = cachedHealthData;
    const labels = {ok:T("Hoạt động"),auth_failed:T("Xác thực thất bại — chủ ứng dụng cần thay secret Anthropic"),rate_limited:T("Đang bị giới hạn lượt"),other:T("Lỗi nhà cung cấp")};
    $('pro-health').textContent = T("Secret Anthropic: {0}. Kết quả gần nhất: {1}.", data.secret_set ? T("đã đặt") : T("chưa đặt"), data.last_result ? (labels[data.last_result.category] || T("Không rõ")) + ' · ' + date(data.last_result.at) : T("chưa có"));
  }
  async function health() {
    cachedHealthData = await api('ai-health');
    renderHealth();
    window.SwipelateAdmin?.reportProState?.({ aiHealth: cachedHealthData });
  }
  $('pro-user-search').addEventListener('submit',e => {e.preventDefault();userPage=1;report(users,'pro-users');});
  $('pro-payment-search').addEventListener('submit',e => {e.preventDefault();paymentPage=1;report(payments,'pro-payments');});
  $('pro-refund-search')?.addEventListener('submit',e => {e.preventDefault();refundPage=1;report(refunds,'pro-refunds');});
  $('pro-limit')?.addEventListener('change', () => { userPage = 1; report(users, 'pro-users'); });
  $('pay-limit')?.addEventListener('change', () => { paymentPage = 1; report(payments, 'pro-payments'); });
  $('refund-limit')?.addEventListener('change', () => { refundPage = 1; report(refunds, 'pro-refunds'); });
  $('refund-qr-close')?.addEventListener('click', closeQrModal);
  $('refund-qr-modal')?.addEventListener('click', (e) => { if (e.target === $('refund-qr-modal')) closeQrModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('refund-qr-modal') && !$('refund-qr-modal').hidden) closeQrModal(); });
  $('audit-limit')?.addEventListener('change', () => { auditPage = 1; report(audit, 'pro-audit'); });
  $('pro-audit-search')?.addEventListener('input', renderAuditRows);
  for (const [id,delta,kind] of [['pro-prev',-1,'user'],['pro-next',1,'user'],['pay-prev',-1,'payment'],['pay-next',1,'payment'],['refund-prev',-1,'refund'],['refund-next',1,'refund'],['audit-prev',-1,'audit'],['audit-next',1,'audit']])
    $(id)?.addEventListener('click',() => {
      if(kind==='user'){userPage+=delta;report(users,'pro-users');}
      else if(kind==='payment'){paymentPage+=delta;report(payments,'pro-payments');}
      else if(kind==='refund'){refundPage+=delta;report(refunds,'pro-refunds');}
      else{auditPage+=delta;report(audit,'pro-audit');}
    });
  $('pro-health-refresh').addEventListener('click',() => report(health));
  $('pro-change').elements.action.addEventListener('change', syncDaysField);
  syncDaysField();
  $('pro-change').addEventListener('submit',async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    if (body.action === 'revoke' && !confirm(T("Thu hồi Pro của tài khoản {0}?", body.user_id))) return;
    if (body.action === 'sign_out') {
      if(!confirm(T("Đăng xuất mọi thiết bị của tài khoản {0}?", body.user_id))) return;
      body.confirm=true;
    }
    const signature = JSON.stringify(body);
    if (!pending || pending.signature !== signature) pending = {signature,id:crypto.randomUUID()};
    body.request_id = pending.id;
    const submit = e.target.querySelector('[type=submit]'); submit.disabled = true;
    try {
      await api(body.action === 'sign_out' ? 'sign-out-devices' : 'change',body); pending = null;
      $('pro-admin-state').textContent = body.action === 'refund_note' ? T("Đã lưu ghi chú. Không chuyển tiền.") : T("Đã cập nhật Pro.");
      const refreshed = await Promise.allSettled([
        users(),
        audit(),
        plans(),
        window.SwipelateAdmin.refreshOverview?.(),
        window.SwipelateAdmin.refreshUsers?.(),
      ]);
      if (refreshed.some(result => result.status === 'rejected')) {
        $('pro-admin-state').textContent += T(" Chưa tải lại được một số dữ liệu. Bấm Làm mới để tải lại.");
      }
    } catch(error) { $('pro-admin-state').textContent = error.message + T(" Có thể thử lại cùng thao tác an toàn."); }
    finally { submit.disabled = false; }
  });
  let cachedExtras = [];
  let cachedExtrasLoaded = false;
  function renderExtrasAudit() {
    if (!cachedExtrasLoaded) return;
    const q = ($('pro-extras-search')?.value || '').trim().toLowerCase();
    const filtered = q
      ? cachedExtras.filter(a => `${a.action} ${a.target} ${a.reason || ''}`.toLowerCase().includes(q))
      : cachedExtras;
    pagedTable('pro-extras-audit', 'pro-extras-pager', [T('Thời gian'),T('Thao tác'),T('Đối tượng'),T('Lý do'),T('Trước'),T('Sau')], filtered.map(a=>[date(a.at),a.action,a.target,a.reason,a.before_value,a.after_value]), q ? T("Không có bản ghi khớp.") : T('Chưa có dữ liệu'));
  }
  $('pro-extras-search')?.addEventListener('input', () => {
    const st = clientState.get('pro-extras-audit'); if (st) st.page = 1;
    renderExtrasAudit();
  });
  let cachedPlansData = null;
  function renderPlans() {
    if (!cachedPlansData) return;
    pagedTable('pro-plans', 'pro-plans-pager', [T('Gói'),T('Giá'),T('Tháng')],Object.entries(cachedPlansData.plans).map(([name,p])=>[name,money(p.amount),p.months]));
    $('pro-plan-form').querySelector('button').disabled=!cachedPlansData.editable;
  }
  async function plans() {
    setLoading('pro-plans');
    setLoading('pro-extras-audit');
    cachedPlansData = await api('plans');
    renderPlans();
    const history=await api('extras-audit');
    cachedExtras = history.audit || [];
    cachedExtrasLoaded = true;
    renderExtrasAudit();
  }
  let pendingPlan=null;
  $('pro-plan-form').addEventListener('submit',e=>{e.preventDefault();report(async()=>{
    const b=Object.fromEntries(new FormData(e.target)); b.amount=Number(b.amount);b.months=Number(b.months);
    const signature=JSON.stringify(b);
    if(!pendingPlan || pendingPlan.signature!==signature) pendingPlan={signature,id:crypto.randomUUID()};
    await api('plans',{...b,request_id:pendingPlan.id});pendingPlan=null;await plans();
  });});
  const refresh = () => {
    if (!$('dash').hidden) {
      report(users, 'pro-users');
      report(payments, 'pro-payments');
      report(refunds, 'pro-refunds');
      report(audit, 'pro-audit');
      report(health);
      report(plans, 'pro-plans');
    }
  };
  new MutationObserver(refresh).observe($('dash'),{attributes:true,attributeFilter:['hidden']});
  $('refresh')?.addEventListener('click',refresh);
  window.addEventListener('swipelate-lang-changed', () => {
    if ($('dash').hidden) return;
    renderUsers();
    renderPayments();
    renderRefunds();
    renderAuditRows();
    renderHealth();
    renderPlans();
    renderExtrasAudit();
  });
  refresh();
})();
