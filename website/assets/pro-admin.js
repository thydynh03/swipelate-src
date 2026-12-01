// All remote values are text nodes; no HTML interpolation or key entry.
(() => {
  const $ = id => document.getElementById(id);
  const apiRoot = (window.QT_STATS_URL || '').replace(/\/$/, '');
  let userPage = 1, paymentPage = 1, pending = null;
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
  const report = task => Promise.resolve().then(task).catch(error => { $('pro-admin-state').textContent = error.message; });
  function table(id, headers, rows) {
    const t = node('table',''); t.className = 'admin-table';
    const head = node('tr',''); headers.forEach(h => head.append(node('th',h)));
    const thead = node('thead',''); thead.append(head); t.append(thead);
    const body = node('tbody','');
    for (const row of rows) {
      const tr = node('tr','');
      for (const value of row) { const td = node('td',''); td.append(value instanceof Node ? value : document.createTextNode(String(value ?? ''))); tr.append(td); }
      body.append(tr);
    }
    t.append(body); $(id).replaceChildren(rows.length ? t : node('p','Chưa có dữ liệu'));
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
    const f = $('pro-change').elements;
    f.user_id.value = user; f.payment_id.value = payment || '';
    f.action.value = payment ? 'refund_note' : 'grant';
    syncDaysField();
    f.reason.focus(); $('pro-change').scrollIntoView({block:'center',behavior:'smooth'});
  }
  function pager(prefix, data) {
    $(prefix+'-page').textContent = `Trang ${data.page} · ${data.total} dòng`;
    $(prefix+'-prev').disabled = data.page <= 1;
    $(prefix+'-next').disabled = data.page * data.limit >= data.total;
  }
  async function users() {
    const params = new URLSearchParams(new FormData($('pro-user-search'))); params.set('page',userPage);
    const data = await api('users?' + params);
    table('pro-users',['ID','Email','Trạng thái','Hạn Pro','Lượt thử','Thao tác'],data.users.map(u => [u.id,u.email,u.status,date(u.pro_until),u.trial_left,button('Chọn',() => select(u.id))]));
    pager('pro',data);
  }
  async function payments() {
    const params = new URLSearchParams(new FormData($('pro-payment-search'))); params.set('page',paymentPage);
    const data = await api('payments?' + params);
    table('pro-payments',['ID','Email','Gói','Số tiền','Trạng thái','Ngày trả','Ghi chú'],data.payments.map(p => [p.id,p.email,p.plan,p.currency === 'VND' ? money(p.amount) : `${p.amount} ${p.currency}`,p.status,date(p.paid_at),button('Ghi chú hoàn tiền',() => select(p.user_id,p.id))]));
    table('pro-revenue',['Tháng UTC','Thanh toán','Doanh thu VND'],data.revenue.map(r => [r.month,r.payments,money(r.revenue_vnd)]));
    pager('pay',data);
  }
  async function audit() {
    const data = await api('audit?limit=100');
    table('pro-audit',['Thời gian','Tài khoản','Thao tác','Lý do','Hạn trước','Hạn sau'],data.audit.map(a => [date(a.at),a.user_id,a.action,a.reason,date(a.before_until),date(a.after_until)]));
  }
  async function health() {
    const data = await api('ai-health');
    const labels = {ok:'Hoạt động',auth_failed:'Xác thực thất bại — chủ ứng dụng cần thay secret Anthropic',rate_limited:'Đang bị giới hạn lượt',other:'Lỗi nhà cung cấp'};
    $('pro-health').textContent = `Secret Anthropic: ${data.secret_set ? 'đã đặt' : 'chưa đặt'}. Kết quả gần nhất: ${data.last_result ? (labels[data.last_result.category] || 'Không rõ') + ' · ' + date(data.last_result.at) : 'chưa có'}.`;
  }
  $('pro-user-search').addEventListener('submit',e => {e.preventDefault();userPage=1;report(users);});
  $('pro-payment-search').addEventListener('submit',e => {e.preventDefault();paymentPage=1;report(payments);});
  for (const [id,delta,kind] of [['pro-prev',-1,'user'],['pro-next',1,'user'],['pay-prev',-1,'payment'],['pay-next',1,'payment']])
    $(id).addEventListener('click',() => { if(kind==='user'){userPage+=delta;report(users);}else{paymentPage+=delta;report(payments);} });
  $('pro-health-refresh').addEventListener('click',() => report(health));
  $('pro-change').elements.action.addEventListener('change', syncDaysField);
  syncDaysField();
  $('pro-change').addEventListener('submit',async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    if (body.action === 'revoke' && !confirm(`Thu hồi Pro của tài khoản ${body.user_id}?`)) return;
    if (body.action === 'sign_out') {
      if(!confirm(`??ng xu?t m?i thi?t b? c?a t?i kho?n ${body.user_id}?`)) return;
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
  async function plans() {
    const data=await api('plans');
    table('pro-plans',['G?i','Gi?','Th?ng'],Object.entries(data.plans).map(([name,p])=>[name,money(p.amount),p.months]));
    $('pro-plan-form').querySelector('button').disabled=!data.editable;
    const history=await api('extras-audit');
    table('pro-extras-audit',['Th?i gian','Thao t?c','??i t??ng','L? do','Tr??c','Sau'],history.audit.map(a=>[date(a.at),a.action,a.target,a.reason,a.before_value,a.after_value]));
  }
  let pendingPlan=null;
  $('pro-plan-form').addEventListener('submit',e=>{e.preventDefault();report(async()=>{
    const b=Object.fromEntries(new FormData(e.target)); b.amount=Number(b.amount);b.months=Number(b.months);
    const signature=JSON.stringify(b);
    if(!pendingPlan || pendingPlan.signature!==signature) pendingPlan={signature,id:crypto.randomUUID()};
    await api('plans',{...b,request_id:pendingPlan.id});pendingPlan=null;await plans();
  });});
  const refresh = () => {if (!$('dash').hidden) for (const load of [users,payments,audit,health,plans]) report(load);};
  new MutationObserver(refresh).observe($('dash'),{attributes:true,attributeFilter:['hidden']});
  $('refresh')?.addEventListener('click',refresh);
  refresh();
})();
