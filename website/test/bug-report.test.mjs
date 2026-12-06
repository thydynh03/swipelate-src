import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
function setup(page, search = '') {
  const dom = new JSDOM(read(page), {url: `https://example.test/${page}${search}`, runScripts: 'outside-only'});
  const w = dom.window;
  let now = 1_000_000;
  const timers = [];
  w.Date.now = () => now;
  w.setTimeout = (fn, delay = 0) => {
    const entry = {fn, delay, cleared: false};
    timers.push(entry);
    return entry;
  };
  w.clearTimeout = (entry) => { if (entry) entry.cleared = true; };
  w.matchMedia = () => ({matches: false, addEventListener() {}});
  w.eval(read('assets/theme-i18n.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  w.QT_STATS_URL = 'https://api.example.test';
  w.eval(read('assets/contact.js'));
  return {
    dom,
    timers,
    advance(ms) { now += ms; },
    flushNextTimer() {
      const next = timers.find(t => !t.cleared);
      if (!next) return false;
      next.cleared = true;
      now += next.delay;
      next.fn();
      return true;
    },
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

for (const page of ['contact.html', 'index.html']) test(`${page}: prefill, submit once, retry and preserve context after success`, async () => {
  const env = setup(page, '?topic=bug&v=0.1.44&os=macos&device_id=ignore');
  const dom = env.dom;
  try {
    const w = dom.window, d = w.document, form = d.getElementById('contact-form');
    assert.equal(d.getElementById('c-topic').value, 'bug');
    assert.equal(d.getElementById('c-version').value, '0.1.44');
    assert.equal(d.getElementById('c-version').readOnly, true);
    assert.equal(d.getElementById('c-os').value, 'macos');
    d.getElementById('c-message').value = 'Popup closes unexpectedly';
    w.SwipelateI18n.setLanguage('en');
    env.advance(3500);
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

for (const page of ['contact.html', 'index.html']) test(`${page}: fast submission waits remaining time, sends once, and preserves fields on error`, async () => {
  const env = setup(page, '?topic=bug&v=0.1.44&os=windows');
  const dom = env.dom;
  try {
    const w = dom.window, d = w.document, form = d.getElementById('contact-form');
    d.getElementById('c-name').value = 'Lan';
    d.getElementById('c-email').value = 'lan@example.com';
    d.getElementById('c-message').value = 'Pasted bug report submitted quickly';
    env.advance(1500);

    const calls = [];
    const resolvers = [];
    w.fetch = (url, options) => {
      calls.push({url, body: JSON.parse(options.body)});
      return new Promise((resolve, reject) => resolvers.push({resolve, reject}));
    };
    const submit = () => form.dispatchEvent(new w.Event('submit', {bubbles: true, cancelable: true}));

    // Double-submit while elapsed < 3000: waits remaining 1500ms, keeps button disabled, shows waiting text.
    w.SwipelateI18n.setLanguage('vi');
    submit(); submit();
    assert.equal(calls.length, 0);
    assert.equal(d.getElementById('c-send').disabled, true);
    assert.equal(d.getElementById('c-status').hidden, false);
    assert.match(d.getElementById('c-status').textContent, /Đang chờ/);
    assert.equal(env.timers.length, 1);
    assert.equal(env.timers[0].delay, 1500);

    // Timer expires: sends once with elapsed >= 3000.
    assert.equal(env.flushNextTimer(), true);
    await settle();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.elapsed, 3000);

    // Server returns too_fast: preserves all fields and shows clear VI retry message (not raw "too_fast").
    resolvers.shift().resolve({ok: false, status: 400, json: async () => ({ok: false, error: 'too_fast', retry_after_ms: 1500})});
    await settle();
    assert.doesNotMatch(d.getElementById('c-status').textContent, /too_fast/);
    assert.match(d.getElementById('c-status').textContent, /gửi hơi nhanh.*thử|gửi lại/i);
    assert.equal(d.getElementById('c-send').disabled, false);
    assert.equal(d.getElementById('c-topic').value, 'bug');
    assert.equal(d.getElementById('c-name').value, 'Lan');
    assert.equal(d.getElementById('c-email').value, 'lan@example.com');
    assert.equal(d.getElementById('c-message').value, 'Pasted bug report submitted quickly');
    assert.equal(d.getElementById('c-version').value, '0.1.44');
    assert.equal(d.getElementById('c-os').value, 'windows');

    // Switch to EN and verify too_fast and network errors preserve fields and localize retry message.
    w.SwipelateI18n.setLanguage('en');
    submit();
    assert.equal(calls.length, 2);
    resolvers.shift().resolve({ok: false, status: 400, json: async () => ({ok: false, error: 'too_fast', retry_after_ms: 500})});
    await settle();
    assert.match(d.getElementById('c-status').textContent, /too quickly.*try again/i);
    assert.equal(d.getElementById('c-message').value, 'Pasted bug report submitted quickly');

    submit();
    assert.equal(calls.length, 3);
    resolvers.shift().reject(new Error('network down'));
    await settle();
    assert.match(d.getElementById('c-status').textContent, /Not sent.*Try again/i);
    assert.equal(d.getElementById('c-message').value, 'Pasted bug report submitted quickly');
    assert.equal(d.getElementById('c-name').value, 'Lan');
    assert.equal(d.getElementById('c-email').value, 'lan@example.com');

    // Finally succeeds.
    submit();
    assert.equal(calls.length, 4);
    resolvers.shift().resolve({ok: true, json: async () => ({ok: true})});
    await settle();
    assert.equal(d.getElementById('c-message').value, '');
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
    const {dom} = setup(page, query);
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
    const {dom} = setup(page);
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
