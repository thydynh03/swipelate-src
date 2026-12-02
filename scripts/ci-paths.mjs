import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function classify(paths) {
  const jobs = { desktop: false, server: false, website: false, mobile: false };
  for (const path of paths) {
    if (path.startsWith('docs/') || /^[^/]+\.md$/.test(path)) continue;
    if (path.startsWith('mobile/')) jobs.mobile = true;
    else if (path.startsWith('server/') || path.startsWith('website/')) {
      // Server regression tests also inspect the website's admin bridge.
      jobs.server = jobs.website = true;
    } else if (path.startsWith('extension/')) jobs.website = true;
    else if (path.startsWith('src/') || path.startsWith('src-tauri/')) jobs.desktop = true;
    else return Object.fromEntries(Object.keys(jobs).map(key => [key, true]));
  }
  return jobs;
}

export function changedPaths(base, pr, cwd = process.cwd()) {
  // execFileSync throws on a failed diff; never convert failure into an empty list.
  return execFileSync('git', ['diff', '--name-only', '--no-renames', '-z',
    pr ? `${base}...HEAD` : base, ...(pr ? [] : ['HEAD']), '--'],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').filter(Boolean);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.env.BASE;
  const jobs = classify(!base || /^0+$/.test(base)
    ? ['unknown'] : changedPaths(base, process.env.PR === 'true'));
  appendFileSync(process.env.GITHUB_OUTPUT,
    Object.entries(jobs).map(([key, value]) => `${key}=${value}\n`).join(''));
}
