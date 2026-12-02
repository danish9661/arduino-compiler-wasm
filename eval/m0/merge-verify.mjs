#!/usr/bin/env node
// Merge chunked M0_ONLY gate runs into the canonical VERIFY.md / results JSON.
// Every result comes from a real suite execution; this script never changes
// an exit code or invents a suite. Use when the harness kills long-lived
// processes and the 58 suites had to run in bounded foreground chunks.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const canonicalPath = path.join(HERE, 'verify-results.json');
const canonical = JSON.parse(fs.readFileSync(canonicalPath, 'utf8'));
const byName = new Map(canonical.results.map((r) => [r.name, r]));
// Oldest first, so a corrected rerun of a suite supersedes its earlier run.
const partials = fs.readdirSync(HERE)
  .filter((f) => /^verify-(?!results).*-results\.json$/.test(f))
  .sort((a, b) => fs.statSync(path.join(HERE, a)).mtimeMs - fs.statSync(path.join(HERE, b)).mtimeMs);
const fresh = new Map();
const chunks = [];
for (const f of partials) {
  const j = JSON.parse(fs.readFileSync(path.join(HERE, f), 'utf8'));
  chunks.push({ file: f, at: j.at, pass: j.pass, total: j.total });
  for (const r of j.results) {
    if (!byName.has(r.name)) throw new Error(`${f}: unknown suite ${r.name}`);
    const prev = fresh.get(r.name);
    if (prev) console.log(`${r.name}: ${f} supersedes ${prev.from}`);
    fresh.set(r.name, { ...r, from: f });
  }
}
const missing = [...byName.keys()].filter((n) => !fresh.has(n));
if (missing.length) throw new Error(`missing suites: ${missing.join(', ')}`);

const results = canonical.results.map((r) => {
  const { from, ...freshResult } = fresh.get(r.name);
  if (freshResult.command !== r.command) throw new Error(`${r.name}: command changed`);
  return freshResult;
});
const pass = results.filter((r) => r.exit === 0).length;
const md = [
  '# Main-lane verification',
  '',
  new Date().toISOString(),
  '',
  `**${pass}/${results.length} suites passed.** This is build/evidence verification only:`,
  'no suite here runs the engine, so **no L1→L2 upgrade and no ready flag** is implied.',
  '',
  `Suites were executed in ${chunks.length} bounded chunks (${partials.join(', ')})`,
  'because the agent harness terminates long-lived processes at each turn boundary.',
  'Each suite contributes one real exit code (the latest run; a corrected rerun supersedes an earlier one).',
  '',
  '| Suite | Exit | Command |',
  '|---|---:|---|',
  ...results.map((r) => `| ${r.name} | ${r.exit} | \`${r.command.replace(/\|/g, '\\|')}\` |`),
  '',
  ...results.filter((r) => r.exit !== 0).map((r) => `## ${r.name}\n\n\`\`\`\n${r.tail}\n\`\`\`\n`),
].join('\n');
fs.writeFileSync(path.join(HERE, 'VERIFY.md'), md);
fs.writeFileSync(canonicalPath, JSON.stringify({
  at: new Date().toISOString(), pass, total: results.length,
  chunks, results,
}, null, 2));
console.log(`${pass}/${results.length} suites merged from ${chunks.length} chunks; wrote eval/m0/VERIFY.md`);
process.exit(pass === results.length ? 0 : 1);
