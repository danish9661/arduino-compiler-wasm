#!/usr/bin/env node
// One-command verification of every collected suite in the main lane.
//   node eval/m0/verify-all.mjs
// Records exit codes and the last lines of each suite; never upgrades an L1-only
// result to L2, and never treats a skipped/failed suite as a pass.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
// Legacy symlink path -> /home/danish1075/Pictures/wasm-worktrees (see agent.md §2).
const WT = process.env.M0_WORKTREES ?? '/tmp/opencode/wasm-m0';
// ESP32 image fixtures are collected into the main lane; the worktree copy is not complete.
const ESP_REF = path.join(ROOT, 'eval/m0/esp32/build/reference');
const ESP_IMG = path.join(ROOT, 'eval/m0/esp32/image');

const SUITES = [
  ['pack-format', 'node packs/test-pack-format.mjs'],
  ['families', 'node packs/test-families.mjs'],
  ['packs-verify', 'node packs/verify.mjs dist/packs'],
  ['avr-progmemo', 'node packs/test-avr-progmemo.mjs'],
  ['avr-linker-script', 'node packs/test-avr-linker-script.mjs'],
  ['avr-family-hook', 'node packs/test-avr-family-hook.mjs'],
  ['avr-pack-determinism', 'node packs/test-avr-pack-determinism.mjs'],
  ['avr-catalog', 'node packs/test-catalog.mjs'],
  ['avr-library-resolve', 'node packs/test-library-resolve.mjs'],
  ['avr-golden', 'node packs/test-golden-avr.mjs'],
  ['avr-evidence-check', 'node packs/test-avr-evidence-check.mjs'],
  ['avr-release-gate', 'node packs/test-avr-release-gate.mjs'],
  ['avr-library-store', 'node packs/test-library-store.mjs'],
  ['avr-top50-store', 'node packs/test-top50-store.mjs'],
  ['stm32-library-store', 'node --test packs/test-stm32-library-store.mjs'],
  ['avr-aggregate', 'node packs/test-avr-all.mjs'],
  ['rp2040-prune', 'node packs/test-prune-pack.mjs'],
  ['rp2040-supplement', 'node packs/test-supplement.mjs'],
  ['rp2040-supplement-merge', 'node packs/test-supplement-merge.mjs'],
  ['rp2040-family-all', 'node packs/test-family-all.mjs'],
  ['rp2040-library-store', 'node packs/test-rp2040-library-store.mjs'],
  ['rp2040-top50-store', 'node packs/test-top50-store-rp2040.mjs'],
  ['rp2040-deterministic', 'node packs/test-rp2040-deterministic.mjs'],
  ['esp32-deterministic', 'node packs/test-esp32-deterministic.mjs'],
  ['esp32-golden-deterministic', 'node packs/test-esp32-golden-deterministic.mjs'],
  ['esp32-cli-hashes', 'node eval/verify-esp32-cli.mjs'],
  ['github-library-tier', 'node packs/test-library-github.mjs'],
  ['gcc-library-fallback', 'node --test packs/test-gcc-fallback.mjs'],
  ['pico2-rv32', 'node packs/test-pico2-rv32.mjs'],
  ['board-extra', 'node packs/test-board-extra.mjs'],
  ['pack100-avr', 'node packs/test-pack100-avr.mjs'],
  ['pack100-esp', 'node packs/test-pack100-esp.mjs --main'],
  ['pack100-stm', 'node packs/test-pack100-stm.mjs'],
  ['pack100-rp', 'node packs/test-pack100-rp.mjs'],
  ['fqbn-library-matrix', 'node packs/test-fqbn-libraries.mjs'],
  ['zip-library-tier', 'node --experimental-strip-types src/compile/test-library-zip.mjs'],
  ['esp32-plan', 'node packs/test-esp32-plan.mjs'],
  ['esp32-family-hook', 'node packs/test-esp32-family-hook.mjs'],
  ['esp32-golden', 'node packs/test-esp32-golden.mjs'],
  ['esp32-fallback', 'node packs/test-esp32-fallback.mjs'],
  ['esp32-linker-scripts', 'node packs/test-esp32-linker-scripts.mjs'],
  ['esp32-image', `node packs/test-esp-image.mjs ${ESP_REF} ${ESP_IMG}`],
  ['esp32-aggregate', 'node packs/test-esp32-all.mjs'],
  ['runtime-prototype', 'node --test --experimental-strip-types src/compile/test-plan.mjs src/compile/test-pack.mjs src/compile/test-cache.mjs src/compile/test-diagnostics.mjs'],
  ['toolchain-host', 'node --test eval/wasi-host/test.mjs eval/wasi-host/test-errno.mjs toolchain/test-prune-bundle.mjs toolchain/test-verify-published.mjs'],
  ['l2-harness-gate', 'node eval/run.mjs --self-test'],
  ['bench-protocol-dry-run', 'node eval/bench-first-run.mjs --dry-run'],
  ['web-browser', 'cd web && node test-browser.mjs'],
  ['web-bigfirmware', 'cd web && node test-bigfirmware.mjs'],
  ['web-stm32-browser', 'cd web && node test-stm32-browser.mjs'],
  ['web-board-options', 'cd web && node test-board-options.mjs'],
  ['web-full-ui', 'cd web && node test-full-ui.mjs'],
  ['web-esp32-browser', 'cd web && node test-esp32-browser.mjs'],
  ['web-zip-tier', 'cd web && node test-zip-upload.mjs'],
  ['web-gcc-fallback-ui', 'cd web && node test-gcc-fallback-ui.mjs'],
  ['web-elf-package', 'cd web && node test-elf-package.mjs'],
  ['web-multifile', 'cd web && node test-multifile.mjs'],
  ['web-esp32-fs', 'cd web && node test-esp32-fs.mjs'],

];

// Chunked runs: the agent harness terminates long-lived processes at each turn
// boundary. M0_ONLY selects a suite name or a 1-based inclusive range so the
// same gate can be completed in several bounded foreground calls. Partial runs
// write their own report files and never overwrite the canonical VERIFY.md.
const only = process.env.M0_ONLY?.trim() || '';
let selected = SUITES;
if (only) {
  const range = only.match(/^(\d+)-(\d+)$/);
  if (range) {
    const lo = Number(range[1]), hi = Number(range[2]);
    if (lo < 1 || hi > SUITES.length || lo > hi) {
      console.error(`M0_ONLY range ${only} outside 1-${SUITES.length}`); process.exit(2);
    }
    selected = SUITES.slice(lo - 1, hi);
  } else {
    selected = SUITES.filter(([n]) => n === only);
    if (!selected.length) { console.error(`M0_ONLY suite ${only} not found`); process.exit(2); }
  }
}
const tag = only ? `-${only.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}` : '';
// Chunk runs record only machine-readable results: the aggregate VERIFY.md is
// produced by merge-verify.mjs, so per-chunk markdown copies are redundant.
const reportMd = path.join(HERE, 'VERIFY.md');
const reportJson = path.join(HERE, `verify${tag}-results.json`);

const results = [];
for (const [name, command] of selected) {
  const r = spawnSync('bash', ['-c', command], {
    cwd: ROOT, encoding: 'utf8', timeout: 600000,
    env: { ...process.env, M0_WORKTREES: WT },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-4).join('\n');
  results.push({ name, command, exit: r.status ?? -1, tail: out });
  console.log(`${r.status === 0 ? 'PASS' : 'FAIL'} ${name} (exit ${r.status})`);
}

const pass = results.filter((r) => r.exit === 0).length;
const md = [
  '# Main-lane verification',
  '',
  new Date().toISOString(),
  '',
  `**${pass}/${results.length} suites passed.** This is build/evidence verification only:`,
  'no suite here runs the engine, so **no L1→L2 upgrade and no ready flag** is implied.',
  '',
  '| Suite | Exit | Command |',
  '|---|---:|---|',
  ...results.map((r) => `| ${r.name} | ${r.exit} | \`${r.command.replace(/\|/g, '\\|')}\` |`),
  '',
  ...results.filter((r) => r.exit !== 0).map((r) => `## ${r.name}\n\n\`\`\`\n${r.tail}\n\`\`\`\n`),
].join('\n');
if (!only) fs.writeFileSync(reportMd, md);
fs.writeFileSync(reportJson, JSON.stringify({ at: new Date().toISOString(), pass, total: results.length, results }, null, 2));
console.log(`\n${pass}/${results.length} suites passed; wrote ${path.relative(ROOT, reportJson)}`);
process.exit(pass === results.length ? 0 : 1);
