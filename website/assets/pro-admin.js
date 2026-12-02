// All remote values are text nodes; no HTML interpolation or key entry.
(() => {
  const $ = id => document.getElementById(id);
  const apiRoot = (window.QT_STATS_URL || '').replace(/\/$/, '');
  let userPage = 1, paymentPage = 1, auditPage = 1, pending = null;
  const date = value => value ? new Date(value).toLocaleString('vi-VN') : '—';
  const money = value => Number(value || 0).toLocaleString('vi-VN') + ' ₫';
  const node = (tag, value) => { const e = document.createElement(tag); e.textContent = String(value ?? ''); return e; };
  async function api(path, body) {
    const response = await fetch(apiRoot + '/admin/pro/' + path, {
      method: body ? 'POST' : 'GET', cache: 'no-store',
      headers: {'content-type':'application/json', ...window.SwipelateAdmin.headers()},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) window.SwipelateAdmin.signOut();
    if (!response.ok) throw new Error(data.error || `Lỗi ${response.status}`);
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
    const p = node('p', 'Đang tải dữ liệu…');
    p.className = 'state';
    box.replaceChildren(p);
  }
  function table(id, headers, rows, emptyText = 'Chưa có dữ liệu') {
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
  function pagedTable(id, pagerId, headers, allRows, emptyText = 'Chưa có dữ liệu') {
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
    select.setAttribute('aria-label', 'Số dòng mỗi trang');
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
    sizeLabel.append(node('span', 'Hiển thị'), select);
    const from = total ? start + 1 : 0;
    const to = Math.min(start + st.limit, total);
    const info = node('span', total ? `${from}–${to} / ${total} dòng` : '0 dòng');
    info.className = 'pager-info';
    const prev = node('button', 'Trước'); prev.type = 'button'; prev.className = 'ghost-btn'; prev.disabled = st.page <= 1;
    prev.addEventListener('click', () => { if (st.page > 1) { st.page -= 1; pagedTable(id, pagerId, headers, allRows, emptyText); } });
    const next = node('button', 'Sau'); next.type = 'button'; next.className = 'ghost-btn'; next.disabled = st.page >= pages;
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
    $(prefix+'-page').textContent = data.total ? `Trang ${data.page} (${from}–${to} / ${data.total} dòng)` : '0 dòng';
    $(prefix+'-prev').disabled = data.page <= 1;
    $(prefix+'-next').disabled = data.page * data.limit >= data.total;
  }
  async function users() {
    setLoading('pro-users');
    const params = new URLSearchParams(new FormData($('pro-user-search')));
    params.set('page', userPage);
    params.set('limit', $('pro-limit')?.value || '25');
    const data = await api('users?' + params);
    table('pro-users',['ID','Email','Trạng thái','Hạn Pro','Lượt thử','Thao tác'],data.users.map(u => [u.id,u.email,u.status,date(u.pro_until),u.trial_left,button('Chọn',() => select(u.id))]));
    pager('pro',data);
  }
  async function payments() {
    setLoading('pro-payments');
    const formData = new FormData($('pro-payment-search'));
    const statusFilter = formData.get('status') || '';
    const params = new URLSearchParams(formData);
    params.set('page', paymentPage);
    params.set('limit', $('pay-limit')?.value || '25');
    const data = await api('payments?' + params);
    table('pro-payments',['ID','Email','Gói','Số tiền','Trạng thái','Ngày trả','Ghi chú'],data.payments.map(p => [p.id,p.email,p.plan,p.currency === 'VND' ? money(p.amount) : `${p.amount} ${p.currency}`,p.status,date(p.paid_at),button('Ghi chú hoàn tiền',() => select(p.user_id,p.id))]));
    const revenueRows = (data.revenue || []).map(r => [r.month,r.payments,money(r.revenue_vnd)]);
    pagedTable('pro-revenue', 'pro-revenue-pager', ['Tháng UTC','Thanh toán','Doanh thu VND'], revenueRows);
    pager('pay',data);
    const patch = { revenue: data.revenue || [] };
    if (!statusFilter) {
      patch.payments = (data.payments || []).slice(0, 8);
      patch.pendingPayments = (data.payments || []).filter(p => p.status === 'pending').length;
    }
    window.SwipelateAdmin?.reportProState?.(patch);
  }
  let cachedAudit = [];
  function renderAuditRows() {
    const q = ($('pro-audit-search')?.value || '').trim().toLowerCase();
    const filtered = q
      ? cachedAudit.filter(a => `${a.user_id} ${a.action} ${a.reason || ''}`.toLowerCase().includes(q))
      : cachedAudit;
    table('pro-audit',['Thời gian','Tài khoản','Thao tác','Lý do','Hạn trước','Hạn sau'],filtered.map(a => [date(a.at),a.user_id,a.action,a.reason,date(a.before_until),date(a.after_until)]), q ? 'Không có bản ghi khớp.' : 'Chưa có dữ liệu');
  }
  async function audit() {
    setLoading('pro-audit');
    const limit = Number($('audit-limit')?.value) || 25;
    const data = await api(`audit?page=${auditPage}&limit=${limit}`);
    cachedAudit = data.audit || [];
    renderAuditRows();
    if ($('audit-page')) $('audit-page').textContent = `Trang ${auditPage} · ${cachedAudit.length} dòng`;
    if ($('audit-prev')) $('audit-prev').disabled = auditPage <= 1;
    if ($('audit-next')) $('audit-next').disabled = cachedAudit.length < limit;
    if (auditPage === 1) window.SwipelateAdmin?.reportProState?.({ audit: cachedAudit.slice(0, 8) });
  }
  async function health() {
    const data = await api('ai-health');
    const labels = {ok:'Hoạt động',auth_failed:'Xác thực thất bại — chủ ứng dụng cần thay secret Anthropic',rate_limited:'Đang bị giới hạn lượt',other:'Lỗi nhà cung cấp'};
    $('pro-health').textContent = `Secret Anthropic: ${data.secret_set ? 'đã đặt' : 'chưa đặt'}. Kết quả gần nhất: ${data.last_result ? (labels[data.last_result.category] || 'Không rõ') + ' · ' + date(data.last_result.at) : 'chưa có'}.`;
    window.SwipelateAdmin?.reportProState?.({ aiHealth: data });
  }
  $('pro-user-search').addEventListener('submit',e => {e.preventDefault();userPage=1;report(users,'pro-users');});
  $('pro-payment-search').addEventListener('submit',e => {e.preventDefault();paymentPage=1;report(payments,'pro-payments');});
  $('pro-limit')?.addEventListener('change', () => { userPage = 1; report(users, 'pro-users'); });
  $('pay-limit')?.addEventListener('change', () => { paymentPage = 1; report(payments, 'pro-payments'); });
  $('audit-limit')?.addEventListener('change', () => { auditPage = 1; report(audit, 'pro-audit'); });
  $('pro-audit-search')?.addEventListener('input', renderAuditRows);
  for (const [id,delta,kind] of [['pro-prev',-1,'user'],['pro-next',1,'user'],['pay-prev',-1,'payment'],['pay-next',1,'payment'],['audit-prev',-1,'audit'],['audit-next',1,'audit']])
    $(id)?.addEventListener('click',() => {
      if(kind==='user'){userPage+=delta;report(users,'pro-users');}
      else if(kind==='payment'){paymentPage+=delta;report(payments,'pro-payments');}
      else{auditPage+=delta;report(audit,'pro-audit');}
    });
  $('pro-health-refresh').addEventListener('click',() => report(health));
  $('pro-change').elements.action.addEventListener('change', syncDaysField);
  syncDaysField();
  $('pro-change').addEventListener('submit',async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    if (body.action === 'revoke' && !confirm(`Thu hồi Pro của tài khoản ${body.user_id}?`)) return;
    if (body.action === 'sign_out') {
      if(!confirm(`Đăng xuất mọi thiết bị của tài khoản ${body.user_id}?`)) return;
      body.confirm=true;
    }
    const signature = JSON.stringify(body);
    if (!pending || pending.signature !== signature) pending = {signature,id:crypto.randomUUID()};
    body.request_id = pending.id;
    const submit = e.target.querySelector('[type=submit]'); submit.disabled = true;
    try {
      await api(body.action === 'sign_out' ? 'sign-out-devices' : 'change',body); pending = null;
      $('pro-admin-state').textContent = body.action === 'refund_note' ? 'Đã lưu ghi chú. Không chuyển tiền.' : 'Đã cập nhật Pro.';
      const refreshed = await Promise.allSettled([
        users(),
        audit(),
        plans(),
        window.SwipelateAdmin.refreshOverview?.(),
        window.SwipelateAdmin.refreshUsers?.(),
      ]);
      if (refreshed.some(result => result.status === 'rejected')) {
        $('pro-admin-state').textContent += ' Chưa tải lại được một số dữ liệu. Bấm Làm mới để tải lại.';
      }
    } catch(error) { $('pro-admin-state').textContent = error.message + ' Có thể thử lại cùng thao tác an toàn.'; }
    finally { submit.disabled = false; }
  });
  let cachedExtras = [];
  function renderExtrasAudit() {
    const q = ($('pro-extras-search')?.value || '').trim().toLowerCase();
    const filtered = q
      ? cachedExtras.filter(a => `${a.action} ${a.target} ${a.reason || ''}`.toLowerCase().includes(q))
      : cachedExtras;
    pagedTable('pro-extras-audit', 'pro-extras-pager', ['Thời gian','Thao tác','Đối tượng','Lý do','Trước','Sau'], filtered.map(a=>[date(a.at),a.action,a.target,a.reason,a.before_value,a.after_value]), q ? 'Không có bản ghi khớp.' : 'Chưa có dữ liệu');
  }
  $('pro-extras-search')?.addEventListener('input', () => {
    const st = clientState.get('pro-extras-audit'); if (st) st.page = 1;
    renderExtrasAudit();
  });
  async function plans() {
    setLoading('pro-plans');
    setLoading('pro-extras-audit');
    const data=await api('plans');
    pagedTable('pro-plans', 'pro-plans-pager', ['Gói','Giá','Tháng'],Object.entries(data.plans).map(([name,p])=>[name,money(p.amount),p.months]));
    $('pro-plan-form').querySelector('button').disabled=!data.editable;
    const history=await api('extras-audit');
    cachedExtras = history.audit || [];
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
      report(audit, 'pro-audit');
      report(health);
      report(plans, 'pro-plans');
    }
  };
  new MutationObserver(refresh).observe($('dash'),{attributes:true,attributeFilter:['hidden']});
  $('refresh')?.addEventListener('click',refresh);
  refresh();
})();
