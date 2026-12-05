import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
test('live prices follow VI EN VI switches without reverting to static prices', async () => {
  const dom = new JSDOM(
    '<html lang="vi"><p data-i18n="price-pro-cost"></p><p id="live-topup-price"></p><span data-live-month></span><span data-live-year></span><span data-live-topup></span>',
    { url: 'https://example.test/pricing.html', runScripts: 'outside-only' }
  );
  const w = dom.window;
  w.fetch = async () => ({ok:true, json:async () => ({plans:{month:{amount:33000,months:2},year:{amount:120000,months:12},topup:{amount:19000}}})});
  w.eval(readFileSync(new URL('../assets/pricing.js', import.meta.url), 'utf8'));
  await new Promise(resolve => setTimeout(resolve, 0));
  const price = w.document.querySelector('[data-i18n="price-pro-cost"]');
  assert.match(price.textContent, /33.000 đ \/ 2 tháng/);
  assert.equal(w.document.querySelector('[data-live-month]').textContent, '33.000 đ');
  assert.equal(w.document.querySelector('[data-live-year]').textContent, '120.000 đ');
  assert.equal(w.document.querySelector('[data-live-topup]').textContent, '19.000 đ');
  for (const lang of ['en','vi']) {
    w.document.documentElement.lang = lang;
    price.textContent = 'static';
    w.dispatchEvent(new w.Event('swipelate-lang-changed'));
    assert.match(price.textContent, lang === 'en' ? /33,000 VND \/ 2 months/ : /33.000 đ \/ 2 tháng/);
    assert.match(w.document.getElementById('live-topup-price').textContent, lang === 'en' ? /extra uses: 19,000 VND/ : /lượt thêm: 19.000 đ/);
    assert.equal(w.document.querySelector('[data-live-topup]').textContent, lang === 'en' ? '19,000 VND' : '19.000 đ');
  }
  dom.window.close();
});

test('SePay QR checkout panel loads order, renders QR/bank info, switches VI/EN, and updates to paid', async () => {
  const html = readFileSync(new URL('../pricing.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: 'https://swipelate.com/pricing.html?pay=SWP23456789', runScripts: 'outside-only' });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  w.QT_STATS_URL = 'https://api.example.test';
  let status = 'pending';
  const copied = [];
  Object.defineProperty(w.navigator, 'clipboard', {
    value: { writeText: async (text) => { copied.push(text); } },
    configurable: true,
  });
  w.fetch = async (url) => {
    if (String(url).includes('/billing/plans')) {
      return { ok: true, json: async () => ({ plans: { month: { amount: 39000, months: 1 }, year: { amount: 390000, months: 12 }, topup: { amount: 15000 } } }) };
    }
    if (String(url).includes('/billing/order?ref=SWP23456789')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ref: 'SWP23456789',
          plan: 'month',
          months: 1,
          amount: 39000,
          currency: 'VND',
          status,
          bank: 'MBBank',
          account: '0359731884',
          holder: 'NGUYEN DINH THI',
          qr_url: 'https://vietqr.app/img?bank=MBBank&acc=0359731884&template=compact&showinfo=true&holder=NGUYEN%20DINH%20THI&amount=39000&des=SWP23456789',
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
  };
  w.eval(readFileSync(new URL('../assets/theme-i18n.js', import.meta.url), 'utf8'));
  w.eval(readFileSync(new URL('../assets/pricing.js', import.meta.url), 'utf8'));
  await new Promise((resolve) => setTimeout(resolve, 20));

  const d = w.document;
  assert.equal(d.getElementById('sepay-panel').hidden, false);
  assert.equal(d.getElementById('sepay-bank').textContent, 'MBBank');
  assert.equal(d.getElementById('sepay-account').textContent, '0359731884');
  assert.equal(d.getElementById('sepay-holder').textContent, 'NGUYEN DINH THI');
  assert.equal(d.getElementById('sepay-code').textContent, 'SWP23456789');
  assert.equal(d.getElementById('sepay-qr').getAttribute('src'), 'https://vietqr.app/img?bank=MBBank&acc=0359731884&template=compact&showinfo=true&holder=NGUYEN%20DINH%20THI&amount=39000&des=SWP23456789');
  assert.equal(d.getElementById('sepay-done').hidden, true);

  d.querySelector('[data-copy="code"]').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(copied, ['SWP23456789']);

  w.SwipelateI18n.setLanguage('en');
  assert.match(d.getElementById('sepay-plan').textContent, /Swipelate Pro \(1 month\)/);
  assert.match(d.getElementById('sepay-amount').textContent, /39,000 VND/);

  status = 'paid';
  d.getElementById('sepay-check').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(d.getElementById('sepay-body').hidden, true);
  assert.equal(d.getElementById('sepay-done').hidden, false);
  assert.match(d.getElementById('sepay-badge').textContent, /Paid/);

  dom.window.close();
});
