#!/usr/bin/env node
// Collect the four M0 worktree reports into this folder.
// Run from anywhere: node wasm-compiler/eval/m0/collect.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAMILIES = ['stm32', 'rp2040', 'avr', 'esp32'];
const WORKTREE_ROOT = process.env.M0_WORKTREES ?? '/home/danish1075/Pictures/wasm-worktrees';
const SKIP = new Set(['build', 'node_modules', '.git']);

/** Copy one family's eval/m0/<family>/ tree without the bulky build artifacts. */
function copyFamily(family) {
  const src = path.join(WORKTREE_ROOT, family, 'eval', 'm0', family);
  const dst = path.join(HERE, family);
  if (!fs.existsSync(src)) return { family, copied: 0, reason: 'worktree result not found' };

  let copied = 0;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      fs.cpSync(from, to, { recursive: true });
      copied += 1;
    } else {
      fs.copyFileSync(from, to);
      copied += 1;
    }
  }
  return { family, copied };
}

function sha(value) {
  if (!value || typeof value !== 'object') return value ?? '—';
  return value.sha256 ?? value.elf?.sha256 ?? value.strippedSha256 ?? '—';
}

function readVerdict(family) {
  const p = path.join(HERE, family, 'report.json');
  if (!fs.existsSync(p)) return { family, verdict: 'no-report' };
  try {
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      family,
      verdict: r.verdict ?? r.level ?? 'unknown',
      reference: sha(r.reference),
      candidate: sha(r.candidate),
      deltas: r.deltas ?? '—',
      blockers: r.blockers ?? r.notes ?? [],
    };
  } catch (error) {
    return { family, verdict: `invalid JSON: ${error.message}` };
  }
}

const copied = FAMILIES.map(copyFamily);
const rows = FAMILIES.map(readVerdict);

const md = [
  '# M0 collection — native seam results',
  '',
  `Collected from \`${WORKTREE_ROOT}\` on ${new Date().toISOString()}.`,
  '',
  '| Family | Verdict | Reference sha256 | Candidate sha256 | Deltas |',
  '|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.family} | ${r.verdict} | ${String(r.reference).slice(0, 16)} | ${String(r.candidate).slice(0, 16)} | ${typeof r.deltas === 'object' ? JSON.stringify(r.deltas) : r.deltas} |`),
  '',
  '## Blockers / notes',
  '',
  ...rows.flatMap((r) => {
    const items = Array.isArray(r.blockers) ? r.blockers : [String(r.blockers)];
    return items.length ? [`### ${r.family}`, '', ...items.map((x) => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`), ''] : [];
  }),
  '## Copy log',
  '',
  ...copied.map((c) => `- ${c.family}: ${c.reason ?? `${c.copied} items`}`),
  '',
].join('\n');

fs.writeFileSync(path.join(HERE, 'SUMMARY.md'), md);
console.log(md);
