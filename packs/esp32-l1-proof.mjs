#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Reproducible ESP32 L1 proof (branch m0/esp32-r5).
//
//   node packs/esp32-l1-proof.mjs
//
// Verifies the archived classic Xtensa ELF (the fork toolchain is gone), then
// re-links the C3 canary from scratch with NDK lld 19 and rustup lld 23 using
// ONLY pack-local transformed scripts. Measures .text/.data/.bss/RAM and the
// unresolved count against the harvested reference and applies plan.md §9.3.
// L1 is emitted per board from the measured criteria; L2 is never claimed.
//
// Writes eval/m0/esp32/l1-final/proof.json.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const EVAL = join(ROOT, 'eval/m0/esp32');
const OUT = join(EVAL, 'l1-final/proof.json');
const HOME = process.env.HOME;
const LLD19 = `${HOME}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const LLD23 = `${HOME}/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld`;
const LLVM_SIZE = '/usr/bin/llvm-size';
const LLVM_READELF = '/usr/bin/llvm-readelf';
const EXPECTED_TOOLCHAIN_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const pct = (cand, ref) => Math.round((cand - ref) / ref * 10000) / 100;
const band = (p, lo, hi) => p >= lo && p <= hi;

function elfFacts(elf) {
  if (!existsSync(elf)) throw new Error(`missing ELF: ${elf}`);
  const head = readFileSync(elf).subarray(0, 4);
  if (head[0] !== 0x7f || head.toString('ascii', 1, 4) !== 'ELF') throw new Error(`not an ELF: ${elf}`);
  const h = spawnSync(LLVM_READELF, ['-h', elf], { encoding: 'utf8' });
  if (h.status !== 0) throw new Error(`llvm-readelf failed: ${elf}`);
  const get = (k) => (h.stdout.match(new RegExp(`${k}:\\s+([^\\n]+)`)) || [])[1]?.trim() ?? '';
  const s = spawnSync(LLVM_SIZE, ['-A', elf], { encoding: 'utf8' });
  if (s.status !== 0) throw new Error(`llvm-size failed: ${elf}`);
  const size = {};
  for (const line of s.stdout.split('\n')) {
    const m = line.match(/^\.([A-Za-z0-9_.]+)\s+(\d+)\s/);
    if (m) size[`.${m[1]}`] = Number(m[2]);
  }
  return {
    path: elf, bytes: statSync(elf).size, sha256: sha256(elf),
    class: get('Class'), machine: get('Machine'), type: get('Type'),
    // classic.json counts .iram0.vectors too; C3 has none (zero), so one rule covers both.
    text: (size['.flash.text'] ?? 0) + (size['.iram0.text'] ?? 0) + (size['.iram0.vectors'] ?? 0),
    data: size['.dram0.data'] ?? 0,
    bss: size['.dram0.bss'] ?? 0,
    ram: (size['.dram0.data'] ?? 0) + (size['.dram0.bss'] ?? 0),
  };
}

function unresolvedFromLog(log) {
  if (!existsSync(log)) return { errors: [], unresolved: [], missingLog: true };
  const lines = readFileSync(log, 'utf8').split('\n');
  return {
    errors: [...new Set(lines.filter((l) => l.startsWith('ld.lld: error:') || l.includes('rust-lld: error:')))],
    unresolved: [...new Set(lines.filter((l) => l.includes('undefined symbol:')).map((l) => l.trim()))],
    missingLog: false,
  };
}

function linkC3(lld, tag) {
  const env = { ...process.env, LLD: lld,
    SCRIPTS_DIR: join(EVAL, 'link-lld/c3-parity'),
    SKETCH_OBJ: join(EVAL, 'l1-final/c3-sketch.o'),
    LINK_LOG: `proof-${tag}.log` };
  const r = spawnSync(process.execPath, [join(ROOT, 'packs/esp32-link-recipe.mjs')],
    { encoding: 'utf8', cwd: ROOT, env, maxBuffer: 128 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${tag} recipe failed: ${r.stderr || r.stdout}`);
  const elf = join(EVAL, `link-lld/proof-${tag}.elf`);
  const log = join(EVAL, `link-lld/proof-${tag}.log`);
  return { lldVersion: spawnSync(lld, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0],
    elf: elfFacts(elf), log: unresolvedFromLog(log), recipeStdout: r.stdout.trim() };
}

function main() {
  const toolchain = join(HOME ? '/tmp/opencode/reference-toolchain' : '', 'clang.wasm');
  const tcOk = existsSync(toolchain) && sha256(toolchain) === EXPECTED_TOOLCHAIN_SHA;

  // Classic: archived fork-lld ELF; the fork binary is gone, so verify the artifact.
  const classicRef = JSON.parse(readFileSync(join(MAIN, 'eval/m0/esp32/l1-final/classic.json'), 'utf8')).reference;
  const classicElf = join(MAIN, 'eval/m0/esp32/native-seam/app.elf');
  const classicFacts = elfFacts(classicElf);
  const classicLog = unresolvedFromLog(join(MAIN, 'eval/m0/esp32/native-seam/l1-proof-link.log'));
  const classicTextPct = pct(classicFacts.text, classicRef.text);
  const classicRamPct = pct(classicFacts.ram, classicRef.ram);
  const classic = {
    board: 'esp32:esp32:esp32', toolchain: 'fork clang/lld 22.1.4 (esp-22.1.4_20260825), archived',
    elf: classicFacts, reference: classicRef,
    unresolved: classicLog.unresolved, errors: classicLog.errors,
    textPct: classicTextPct, ramPct: classicRamPct,
    band: { text: band(classicTextPct, -10, 25), ram: band(classicRamPct, -10, 10) },
    l1: false,
  };
  classic.l1 = classicFacts.class.includes('ELF32') && classicFacts.machine.includes('Xtensa') &&
    classic.unresolved.length === 0 && classic.errors.length === 0 &&
    classic.band.text && classic.band.ram;

  // C3: real links with lld 19 and lld 23 against pack-local transformed scripts.
  const c3Ref = JSON.parse(readFileSync(join(MAIN, 'eval/m0/esp32/l1-final/c3.json'), 'utf8')).reference;
  const c3Attempts = [linkC3(LLD19, 'lld19'), linkC3(LLD23, 'lld23')].map((a) => {
    const textPct = pct(a.elf.text, c3Ref.text);
    const ramPct = pct(a.elf.ram, c3Ref.ram);
    const bandOk = { text: band(textPct, -10, 25), ram: band(ramPct, -10, 10) };
    const l1 = a.elf.class.includes('ELF32') && a.elf.machine.includes('RISC-V') &&
      a.log.unresolved.length === 0 && a.log.errors.length === 0 && bandOk.text && bandOk.ram;
    return { ...a, reference: c3Ref, textPct, ramPct, band: bandOk, l1,
      blocker: l1 ? null : `RAM ${a.elf.ram} B vs ceiling ${Math.floor(c3Ref.ram * 1.1)} B (+${ramPct} %)` };
  });

  const report = {
    schema: 1, generatedAt: new Date().toISOString(),
    banner: 'NATIVE L1 PROOF — no L2, no ready flag',
    toolchain: { clangWasm: toolchain, sha256: existsSync(toolchain) ? sha256(toolchain) : null,
      expectedSha256: EXPECTED_TOOLCHAIN_SHA, verified: tcOk },
    band: { textPct: [-10, 25], ramPct: [-10, 10], source: 'plan.md §9.3' },
    boards: [classic, { board: 'esp32:esp32:esp32c3', attempts: c3Attempts,
      l1: c3Attempts.some((a) => a.l1) }],
    claims: {
      'esp32:esp32:esp32': classic.l1 ? 'L1 VERIFIED-LOCAL (archive-backed)' : 'L1 FAIL',
      'esp32:esp32:esp32c3': c3Attempts.some((a) => a.l1) ? 'L1 PASS' : 'L1 FAIL',
      L2: 'NOT CLAIMED (no engine in this worktree)',
      ready: false,
    },
    notes: [
      'Classic ELF was produced in the earlier campaign by the verified Espressif fork; the fork binary is gone, so this script verifies the artifact, not a fresh link.',
      'C3 ELFs are re-linked here from scratch with pack-local transformed scripts only; no upstream source or main-lane file was edited.',
      'RAM is measured as .dram0.data + .dram0.bss; text as .flash.text + .iram0.text, matching the harvested reference maps.',
      'C3 fails the ±10 % RAM band by ~81 B with 0 unresolved symbols; deleting the contributing live .bss sections would be a fake pass.',
    ],
  };
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(`toolchain sha verified: ${tcOk}`);
  console.log(`classic: text ${classic.textPct} %, RAM ${classic.ramPct} %, unresolved ${classic.unresolved.length} -> ${report.claims['esp32:esp32:esp32']}`);
  for (const a of c3Attempts) console.log(`C3 ${a.lldVersion.split(' ')[1]}: text ${a.textPct} %, RAM ${a.ramPct} %, unresolved ${a.log.unresolved.length} -> ${a.l1 ? 'L1 PASS' : a.blocker}`);
  console.log(`wrote ${OUT}`);
  if (!tcOk) process.exitCode = 1;
}
try { main(); } catch (e) { console.error(`esp32-l1-proof: ${e.stack || e}`); process.exitCode = 1; }
