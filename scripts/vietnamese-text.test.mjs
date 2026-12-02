import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

// Only syntax-like tokens are allowed; never allow an entire file or line.
const allow = new Set(['ignoreSearch?key']);
const suspects = text => [...text.replace(/(?:https?:\/\/|[\w./-]+\?)[^\s'"`<>]*[=&][^\s'"`<>]*/g, '').matchAll(/[\p{L}]+\?+[\p{L}]+/gu)].map(m => m[0]).filter(w => !allow.has(w));
test('tracked product text preserves Vietnamese characters', () => {
  const files = execFileSync('git', ['ls-files', '-z', 'website/', 'src/', 'server/src/', 'mobile/lib/']).toString().split('\0').filter(Boolean);
  const bad = [];
  for (const file of files) {
    const bytes = readFileSync(file);
    if (bytes.includes(0)) continue;
    let text;
    try { text = new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch { continue; }
    for (const word of suspects(text)) bad.push(`${file}: ${word}`);
  }
  assert.deepEqual(bad, []);
});
test('guard detects damaged Vietnamese and permits URLs', () => {
  assert.deepEqual(suspects('th?ng l??t G?i'), ['th?ng', 'l??t', 'G?i']);
  assert.deepEqual(suspects('contact.html?topic=bug'), []);
});
