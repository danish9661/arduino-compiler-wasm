#!/usr/bin/env node
// Checks for the PACK-LOCAL, lld-friendly linker scripts. Syntax/parse level
// only: a full link is NOT claimed here (no Xtensa/RV32 lld that can consume
// these scripts is available on this machine).
//
//   node packs/test-esp32-linker-scripts.mjs
//
// Verifies:
//   1. a transformed copy exists for every harvested upstream script;
//   2. upstream files are byte-identical to the recorded baseline (untouched);
//   3. C3 memory.ld declares REGION_ALIAS("rtc_data_seg", ...) before the
//      first ORIGIN(rtc_data_seg) use (GNU ld allowed the reverse, lld does not).

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const base = join(root, 'eval/m0/esp32/link-lld');
const families = ['esp32', 'c3', 'esp32s3', 'c6'];
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const baseline = JSON.parse(readFileSync(join(base, 'upstream-sha.json'), 'utf8'));
for (const family of families) {
  const up = join(base, 'upstream', family);
  const tr = join(base, family);
  const names = readdirSync(up).filter((f) => f.endsWith('.ld')).sort();
  const missing = names.filter((n) => !existsSync(join(tr, n)));
  check(missing.length === 0, `${family}: transformed copy for every harvested script`,
    `${names.length} scripts, missing: ${missing.join(', ') || 'none'}`);

  const changed = names.filter((n) => {
    const k = `${family}/${n}`;
    return !baseline[k] || sha(join(up, n)) !== baseline[k];
  });
  check(changed.length === 0, `${family}: upstream sha unchanged`,
    `${names.length} files, changed: ${changed.join(', ') || 'none'}`);
}

// 3. alias-before-use, checked generally for aliased names in C3 memory.ld.
function aliasOrder(path) {
  const lines = readFileSync(path, 'utf8').split('\n');
  const aliases = new Map();
  lines.forEach((l, i) => {
    const m = l.match(/REGION_ALIAS\(\s*"([^"]+)"\s*,\s*([A-Za-z0-9_]+)/);
    if (m && !aliases.has(m[1])) aliases.set(m[1], i);
  });
  const problems = [];
  lines.forEach((l, i) => {
    for (const m of l.matchAll(/\b(?:ORIGIN|LENGTH)\(\s*([A-Za-z0-9_]+)\s*\)/g)) {
      const name = m[1];
      if (aliases.has(name) && aliases.get(name) > i) {
        problems.push({ name, useLine: i + 1, aliasLine: aliases.get(name) + 1 });
      }
    }
  });
  return { aliases, problems };
}
const c3Up = aliasOrder(join(base, 'upstream/c3/memory.ld'));
const c3Tr = aliasOrder(join(base, 'c3/memory.ld'));
check(c3Up.problems.some((p) => p.name === 'rtc_data_seg'),
  'C3 upstream: alias-after-use bug is present (evidence)',
  JSON.stringify(c3Up.problems));
check(c3Tr.problems.length === 0,
  'C3 transformed: no ORIGIN/LENGTH of an undeclared REGION_ALIAS',
  `aliases declared at lines ${[...c3Tr.aliases].map(([n, i]) => `${n}@${i + 1}`).join(', ')}`);

for (const family of ['esp32s3', 'c6']) {
  const t = aliasOrder(join(base, family, 'memory.ld'));
  check(t.problems.length === 0, `${family} transformed: no ORIGIN/LENGTH of an undeclared alias`,
    JSON.stringify(t.problems));
}

// Evidence from the actual lld probe: the REGION_ALIAS error must be gone.
const probe = join(base, 'c3-probe.log');
if (existsSync(probe)) {
  const text = readFileSync(probe, 'utf8');
  const aliasErr = /memory region not defined: rtc_data_seg/.test(text);
  check(!aliasErr, 'lld probe: no "memory region not defined: rtc_data_seg"',
    aliasErr ? text.split('\n').filter((l) => l.includes('rtc_data_seg')).slice(0, 3).join(' | ') : 'absent');
  const semantic = [...new Set(text.split('\n').filter((l) => l.startsWith('ld.lld: error:')).map((l) => l.replace(/^ld\.lld: error: /, '')))];
  console.log(`NOTE remaining lld errors are semantic/layout, not script syntax (${semantic.length} unique):`);
  for (const s of semantic.slice(0, 8)) console.log(`  - ${s}`);
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} — syntax-level script checks only. No full link or L1/L2 claim.`);
process.exitCode = failures === 0 ? 0 : 1;
