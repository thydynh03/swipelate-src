import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, changedPaths } from './ci-paths.mjs';

const none = { desktop: false, server: false, website: false, mobile: false };
test('desktop changes select both desktop tests and the macOS release build', () => {
  for (const path of ['src/App.tsx', 'src-tauri/build.rs', 'src-tauri/Cargo.lock', 'src-tauri/tauri.conf.json']) {
    assert.deepEqual(classify([path]), { ...none, desktop: true });
  }
});
test('isolated changes only select their consumers', () => {
  assert.deepEqual(classify(['mobile/lib/main.dart']), { ...none, mobile: true });
  assert.deepEqual(classify(['server/src/index.js']), { ...none, server: true, website: true });
  assert.deepEqual(classify(['website/stats.html']), { ...none, server: true, website: true });
  assert.deepEqual(classify(['docs/plan.md', 'README.md']), none);
  assert.deepEqual(classify(['extension/content.js']), { ...none, website: true });
});
test('mixed changes union every needed job regardless of order', () => {
  const paths = ['mobile/lib/main.dart', 'server/schema.sql', 'src/App.tsx', 'docs/plan.md'];
  const all = { desktop: true, server: true, website: true, mobile: true };
  assert.deepEqual(classify(paths), all);
  assert.deepEqual(classify(paths.reverse()), all);
  for (const unknown of ['package.json', '.github/workflows/build.yml', 'new/file', 'odd\nfile']) {
    assert.deepEqual(classify(['docs/a.md', unknown]), all);
    assert.deepEqual(classify([unknown, 'docs/a.md']), all);
  }
});
test('a failed diff throws instead of skipping jobs', () => {
  assert.throws(() => changedPaths('missing-ci-test-ref', true));
});
