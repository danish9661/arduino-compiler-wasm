#!/usr/bin/env node
// Produce PACK-LOCAL, lld-friendly copies of the harvested ESP32-family linker
// scripts (classic, C3, S3, C6). Upstream files are only read; never patched.
//   node packs/transform-esp32-ld.mjs
// Inputs:  eval/m0/esp32/link-lld/upstream/{family}/*.ld
// Outputs: eval/m0/esp32/link-lld/{family}/*.ld

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const base = join(root, 'eval/m0/esp32/link-lld');
const FAMILIES = ['esp32', 'c3', 'esp32s3', 'c6'];
const log = [];
const upstreamSha = {};
const counts = {};

function deferAliases(lines) {
  const aliasLines = [];
  lines.forEach((l, i) => {
    const m = /^\s*REGION_ALIAS\(\s*"([^"]+)"\s*,\s*([A-Za-z0-9_]+)/.exec(l);
    if (m) aliasLines.push({ i, name: m[1], text: l });
  });
  if (!aliasLines.length) return { text: lines.join('\n'), moved: [] };
  const firstUse = new Map();
  lines.forEach((l, i) => {
    for (const m of l.matchAll(/\b(?:ORIGIN|LENGTH)\(\s*([A-Za-z0-9_]+)\s*\)/g)) {
      if (!firstUse.has(m[1])) firstUse.set(m[1], i);
    }
  });
  const risky = aliasLines.filter((a) => firstUse.has(a.name) && a.i > firstUse.get(a.name));
  if (!risky.length) return { text: lines.join('\n'), moved: [] };
  // Move ALL aliases, not just the risky one: C6 chains
  // rtc_data_seg -> rtc_iram_seg -> lp_ram_seg, so moving only the first
  // leaves its target undeclared (lld: memory region not defined).
  const set = new Set(aliasLines.map((a) => a.text));
  const without = lines.filter((l) => !set.has(l));
  const insertAt = Math.min(...risky.map((a) => firstUse.get(a.name)));
  without.splice(insertAt, 0, ...aliasLines.map((a) => a.text));
  return { text: without.join('\n'), moved: aliasLines.map((a) => `${a.name}@${a.i + 1}->${insertAt + 1}`) };
}

for (const family of FAMILIES) {
  const src = join(base, 'upstream', family);
  const dst = join(base, family);
  mkdirSync(dst, { recursive: true });
  const files = readdirSync(src).filter((f) => f.endsWith('.ld')).sort();
  counts[family] = files.length;
  for (const name of files) {
    const raw = readFileSync(join(src, name));
    upstreamSha[`${family}/${name}`] = createHash('sha256').update(raw).digest('hex');
    let text = raw.toString('utf8');
    if (name === 'memory.ld') {
      const r = deferAliases(text.split('\n'));
      text = r.text;
      if (r.moved.length) log.push(`${family}/memory.ld: moved REGION_ALIAS ahead of first use: ${r.moved.join(', ')}`);
      else log.push(`${family}/memory.ld: identity copy (aliases declared before use)`);
    } else {
      log.push(`${family}/${name}: identity copy`);
    }
    writeFileSync(join(dst, name), text);
  }
  console.log(`${family}: wrote ${files.length} transformed scripts to ${dst}`);
}
writeFileSync(join(base, 'upstream-sha.json'), JSON.stringify(upstreamSha, null, 2) + '\n');
const analysis = `# Linker script transforms (pack-local only)

Probed with NDK lld 19.0.1. Script sets: ${FAMILIES.map((f) => `${f} ${counts[f]}`).join(', ')}.
The lld-rejected construct is a \`REGION_ALIAS\` used in \`ORIGIN(...)\`/\`LENGTH(...)\` before its
declaration (GNU ld resolves it retroactively). The generic transform moves such aliases above
their first use, pack-locally; upstream sha256 is recorded in upstream-sha.json.

Constructs examined and accepted unchanged: \`KEEP(SORT(...))\`, \`SORT_BY_INIT_PRIORITY\`,
\`EXCLUDE_FILE\`, \`ASSERT\`, \`ABSOLUTE(.)\`, \`ALIGNOF(.)\`, \`ADDR(.)\`, \`SIZEOF(.)\`,
\`>region\`, \`AT>\`, \`SUBALIGN\`, \`FILL\`, \`ALIGN\`, region attributes. Remaining errors are
semantic/layout, not syntax; no full link is claimed from this transform.

## Generated transforms

`;
writeFileSync(join(base, 'TRANSFORMS.md'), analysis + log.map((l) => `- ${l}`).join('\n') + '\n');
console.log(`transform log: ${join(base, 'TRANSFORMS.md')}`);
