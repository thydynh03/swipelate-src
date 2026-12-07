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

test('pricing.html does not expose a web checkout panel (payment is desktop-app only)', () => {
  const html = readFileSync(new URL('../pricing.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: 'https://swipelate.com/pricing.html?pay=SWP23456789', runScripts: 'outside-only' });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  w.QT_STATS_URL = 'https://api.example.test';
  w.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  w.eval(readFileSync(new URL('../assets/theme-i18n.js', import.meta.url), 'utf8'));
  w.eval(readFileSync(new URL('../assets/pricing.js', import.meta.url), 'utf8'));
  assert.equal(w.document.getElementById('sepay-panel'), null);
  dom.window.close();
});
