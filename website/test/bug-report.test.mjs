import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
function setup(page, search = '') {
  const dom = new JSDOM(read(page), {url: `https://example.test/${page}${search}`, runScripts: 'outside-only'});
  const w = dom.window;
  w.matchMedia = () => ({matches: false, addEventListener() {}});
  w.eval(read('assets/theme-i18n.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  w.QT_STATS_URL = 'https://api.example.test';
  w.eval(read('assets/contact.js'));
  return dom;
}
const settle = () => new Promise(resolve => setImmediate(resolve));

for (const page of ['contact.html', 'index.html']) test(`${page}: prefill, submit once, retry and preserve context after success`, async () => {
  const dom = setup(page, '?topic=bug&v=0.1.44&os=macos&device_id=ignore');
  try {
    const w = dom.window, d = w.document, form = d.getElementById('contact-form');
    assert.equal(d.getElementById('c-topic').value, 'bug');
    assert.equal(d.getElementById('c-version').value, '0.1.44');
    assert.equal(d.getElementById('c-version').readOnly, true);
    assert.equal(d.getElementById('c-os').value, 'macos');
    d.getElementById('c-message').value = 'Popup closes unexpectedly';
    w.SwipelateI18n.setLanguage('en');
    const calls = [];
    let finish;
    w.fetch = (url, options) => { calls.push({url, body: JSON.parse(options.body)}); return new Promise(resolve => {finish = resolve;}); };
    const submit = () => form.dispatchEvent(new w.Event('submit', {bubbles: true, cancelable: true}));
    submit(); submit();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.example.test/contact');
    assert.equal(calls[0].body.app_version, '0.1.44');
    assert.equal(calls[0].body.os, 'macos');
    assert.equal(calls[0].body.lang, 'en');
    assert.equal(calls[0].body.device_id, undefined);
    assert.equal(calls[0].body.name, '');
    assert.equal(calls[0].body.email, '');
    finish({ok: false, status: 429, json: async () => ({error: 'Try again later.'})});
    await settle();
    assert.match(d.getElementById('c-status').textContent, /Try again/);
    assert.equal(d.getElementById('c-message').value, 'Popup closes unexpectedly');
    assert.equal(d.getElementById('c-send').disabled, false);
    submit();
    finish({ok: true, json: async () => ({ok: true})});
    await settle();
    assert.equal(d.getElementById('c-message').value, '');
    assert.equal(d.getElementById('c-topic').value, 'bug');
    assert.equal(d.getElementById('c-version').value, '0.1.44');
    assert.equal(d.getElementById('c-os').value, 'macos');
    assert.match(d.getElementById('c-status').textContent, /Sent/);
  } finally {dom.window.close();}
});

test('invalid query metadata is ignored; homepage defaults to bugs and legacy version links work', () => {
  for (const [page, query, version, os, topic] of [
    ['index.html', '?topic=billing&v=%3Cscript%3E&os=linux', '', '', 'bug'],
    ['contact.html', '?topic=question&version=0.1.43&os=windows', '0.1.43', 'windows', 'question'],
    ['contact.html', '?topic=bug&v=0.1.44-beta.1%2Btest&os=macos', '0.1.44-beta.1+test', 'macos', 'bug'],
    ['contact.html', '?topic=unknown&v=' + '1'.repeat(25), '', '', 'feedback'],
  ]) {
    const dom = setup(page, query);
    try {
      const d = dom.window.document;
      assert.equal(d.getElementById('c-version').value, version);
      assert.equal(d.getElementById('c-os').value, os);
      assert.equal(d.getElementById('c-topic').value, topic);
    } finally {dom.window.close();}
  }
});

test('all page headers link to the bug section; mobile menus and VI/EN labels work', () => {
  for (const page of readdirSync(root).filter(p => p.endsWith('.html') && read(p).includes('<header'))) {
    const dom = setup(page);
    try {
      const w = dom.window, d = w.document;
      const link = d.querySelector('header [data-i18n="nav-report"]');
      assert.ok(link, page);
      assert.equal(new URL(link.href).pathname, '/index.html');
      assert.equal(new URL(link.href).hash, '#bug-report');
      for (const [lang, label] of [['en', 'Report a bug'], ['vi', 'Báo lỗi']]) {
        w.SwipelateI18n.setLanguage(lang);
        assert.equal(link.textContent, label);
      }
      const toggle = d.querySelector('.nav-toggle');
      if (toggle) {
        toggle.click();
        assert.equal(toggle.getAttribute('aria-expanded'), 'true');
        assert.ok(d.getElementById('site-nav').classList.contains('is-open'));
        d.dispatchEvent(new w.KeyboardEvent('keydown', {key: 'Escape'}));
        assert.equal(toggle.getAttribute('aria-expanded'), 'false');
        assert.equal(d.activeElement, toggle);
      }
    } finally {dom.window.close();}
  }
});
