import assert from 'node:assert/strict';
import test from 'node:test';
import { DICTIONARY } from '../src/i18n.ts';

test('every UI key exists with the same value type in Vietnamese and English', () => {
  assert.deepEqual(Object.keys(DICTIONARY.vi).sort(), Object.keys(DICTIONARY.en).sort());
  for (const key of Object.keys(DICTIONARY.vi)) {
    for (const lang of ['vi', 'en'] as const) {
      const value = DICTIONARY[lang][key as keyof typeof DICTIONARY.vi];
      assert.equal(typeof value, typeof DICTIONARY.vi[key as keyof typeof DICTIONARY.vi], key);
      assert.ok(typeof value === 'function' || value.trim().length > 0, lang + ':' + key);
    }
  }
});
