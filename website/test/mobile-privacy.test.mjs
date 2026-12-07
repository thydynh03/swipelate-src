import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('../privacy.html');
const sources = [
  'https://developers.google.com/ml-kit/android-data-disclosure',
  'https://firebase.google.com/docs/android/play-data-disclosure',
];

test('mobile telemetry disclosure survives no-JS and VI/EN/VI language changes', () => {
  const dom = new JSDOM(html, { url: 'https://swipelate.com/privacy.html', runScripts: 'outside-only' });
  const w = dom.window;
  const text = key => w.document.querySelector(`[data-i18n="${key}"]`).textContent;
  const check = lang => {
    const sdk = text('privp-mobile-sdk');
    const controls = text('privp-mobile-controls');
    const content = text('privp-mobile-2');
    for (const term of [/Android/, /Google/, /HTTPS/, /ML Kit/, /Firebase Installations/, /Remote Config/]) assert.match(sdk, term);
    const details = lang === 'en'
      ? [/device\/app/, /per-installation/, /latency/, /configuration/, /input\/output sizes/, /events/, /error codes/, /languages/, /country code/, /time zone/, /diagnostics and usage analytics/, /not images or OCR\/offline translation text/]
      : [/thiết bị\/app/, /theo lần cài đặt/, /độ trễ/, /cấu hình/, /đầu vào\/ra/, /sự kiện/, /mã lỗi/, /ngôn ngữ/, /mã quốc gia/, /múi giờ/, /chẩn đoán và phân tích/, /không phải ảnh hoặc nội dung chữ OCR\/dịch offline/];
    for (const term of details) assert.match(sdk, term);
    for (const term of lang === 'en'
      ? [/no separate opt-out/, /desktop statistics does not control/, /local data/, /does not request deletion/, /Google policies govern/, /retention/, /in-app tool/]
      : [/chưa có tuỳ chọn tắt riêng/, /desktop không điều khiển/, /cục bộ/, /không yêu cầu xoá/, /chính sách Google/, /Thời hạn lưu/, /công cụ trong app/]) assert.match(controls, term);
    assert.match(content, lang === 'en' ? /images are not uploaded for OCR/ : /ảnh không được tải lên để OCR/);
    assert.doesNotMatch(content, /Only text selected for online translation is sent|Chỉ phần văn bản cần dịch trực tuyến được gửi đi/);
    const summary = text('privp-tldr-mobile');
    for (const term of [/ML Kit\/Firebase/, /Google/, /per-installation/, /diagnostics/, /no separate in-app telemetry opt-out/, /does not delete telemetry/, /retention and deletion/]) assert.match(summary, term);
    for (const href of sources) assert.ok(w.document.querySelector(`[data-i18n="privp-mobile-sdk"] a[href="${href}"]`));
    assert.ok(w.document.querySelector('[data-i18n="privp-mobile-controls"] a[href="contact.html"]'));
  };
  try {
    check('vi'); // HTML fallback must disclose the same facts without JavaScript.
    const fallback = Object.fromEntries(['privp-mobile-2', 'privp-mobile-sdk', 'privp-mobile-controls', 'privp-tldr-mobile'].map(key => [key, text(key)]));
    w.matchMedia = () => ({ matches: false, addEventListener() {} });
    w.eval(read('../assets/theme-i18n.js'));
    for (const lang of ['vi', 'en', 'vi']) {
      w.SwipelateI18n.setLanguage(lang);
      check(lang);
      if (lang === 'vi') for (const [key, value] of Object.entries(fallback)) assert.equal(text(key), value);
    }
  } finally { w.close(); }
});

test('Play disclosure inventory matches pinned ML Kit dependencies and deletion limits', () => {
  const guide = read('../../docs/PLAY-STORE.md');
  const lock = read('../../mobile/pubspec.lock');
  for (const pkg of ['google_mlkit_language_id', 'google_mlkit_text_recognition', 'google_mlkit_translation']) {
    const version = lock.match(new RegExp(`^  ${pkg}:\\n(?:(?!  [a-z]).*\\n)*?    version: "([^"]+)"`, 'm'))?.[1];
    assert.ok(version, `${pkg} must remain in the release inventory`);
    assert.ok(guide.includes(`\`${pkg}\` ${version}`), `review disclosure after changing ${pkg}`);
  }
  const gradle = read('../../mobile/android/app/build.gradle.kts');
  const scripts = [...gradle.matchAll(/com\.google\.mlkit:(text-recognition-\w+):([\d.]+)/g)];
  assert.equal(scripts.length, 3);
  for (const [, name, version] of scripts) { assert.ok(guide.includes(`\`${name}\``)); assert.ok(guide.includes(version)); }
  for (const term of [/Firebase Installations\/Remote Config/, /không tắt SDK mobile/, /gỡ app không xóa telemetry đã gửi/, /releaseRuntimeClasspath/, /Device or other IDs/, /Diagnostics/]) assert.match(guide, term);
  for (const url of sources) assert.ok(guide.includes(url));
});
