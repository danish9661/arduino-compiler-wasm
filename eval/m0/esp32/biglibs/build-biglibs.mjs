#!/usr/bin/env node
// Big-firmware ESP32 canary: eight real core libraries at once.
// NATIVE arduino-cli reference with the SAME deterministic -g0 build properties
// as packs/esp32-deterministic.mjs; two clean builds for reproducibility.
// Also records the honest clang/lld status for classic Xtensa.
//
//   node eval/m0/esp32/biglibs/build-biglibs.mjs
//
// No L1-in-browser claim, no L2, ready stays false.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nodbgFlags, buildProps, BOARDS } from '../../../../packs/esp32-deterministic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const WORK = path.join(ROOT, 'eval/m0/esp32/biglibs');
const SKETCH = path.join(WORK, 'sketch');
const CLI = '/home/danish1075/bin/arduino-cli';
const NDK_LLD = `${process.env.HOME}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const hash = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function build(board, flags, index) {
  const dir = path.join(WORK, 'build', `${index}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const args = ['compile', '-b', board.fqbn, SKETCH, '--build-path', dir, ...buildProps(flags)];
  const r = spawnSync(CLI, args, { encoding: 'utf8', timeout: 600000,
    env: { ...process.env, SOURCE_DATE_EPOCH: '0' }, maxBuffer: 128 * 1024 * 1024 });
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  return { ok: r.status === 0, dir, output,
    unresolvedRefs: [...new Set(output.split('\n').filter((l) => /undefined reference|undefined symbol/i.test(l)))],
    argv: args };
}

function sizes(elf) {
  const out = spawnSync('/usr/bin/llvm-size', ['-A', elf], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(`llvm-size failed: ${elf}`);
  const s = {};
  for (const line of out.stdout.split('\n')) {
    const m = line.match(/^\.([A-Za-z0-9_.]+)\s+(\d+)\s/);
    if (m) s[`.${m[1]}`] = Number(m[2]);
  }
  return { text: (s['.flash.text'] ?? 0) + (s['.iram0.text'] ?? 0) + (s['.iram0.vectors'] ?? 0),
    data: s['.dram0.data'] ?? 0, bss: s['.dram0.bss'] ?? 0,
    ram: (s['.dram0.data'] ?? 0) + (s['.dram0.bss'] ?? 0) };
}

function main() {
  const board = BOARDS.find((b) => b.board === 'esp32');
  const flags = nodbgFlags(board);
  const b1 = build(board, flags, 1);
  if (!b1.ok) throw new Error(`reference build failed: ${b1.output.slice(-1200)}`);
  const b2 = build(board, flags, 2);
  if (!b2.ok) throw new Error(`reference build 2 failed: ${b2.output.slice(-1200)}`);

  const names = ['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.merged.bin'];
  const artifacts = {};
  for (const n of names) {
    const p1 = path.join(b1.dir, n), p2 = path.join(b2.dir, n);
    artifacts[n] = { build1: { bytes: fs.statSync(p1).size, sha256: hash(p1) },
      build2: { bytes: fs.statSync(p2).size, sha256: hash(p2) },
      match: hash(p1) === hash(p2) };
  }
  const m = sizes(path.join(b1.dir, 'sketch.ino.elf'));

  // Honest clang/lld probe for classic Xtensa on this host.
  const targets = spawnSync('/usr/bin/clang', ['-print-targets'], { encoding: 'utf8' }).stdout || '';
  const clang = spawnSync('/usr/bin/clang', ['--target=xtensa-esp-elf', '-c',
    path.join(b1.dir, 'sketch/sketch.ino.cpp'), '-o', '/tmp/opencode/biglibs-clang.o'], { encoding: 'utf8' });
  const clangErr = `${clang.stderr || ''}`.split('\n').filter((l) => /error/i.test(l)).slice(0, 3);
  fs.writeFileSync(path.join(WORK, 'clang-probe.log'),
    `$ clang --target=xtensa-esp-elf -c <sketch.ino.cpp>\n[exit ${clang.status}]\n${clang.stdout || ''}${clang.stderr || ''}`);
  const lld = spawnSync(NDK_LLD, ['-o', '/tmp/opencode/biglibs-lld.elf',
    path.join(b1.dir, 'sketch/sketch.ino.cpp.o')], { encoding: 'utf8' });
  const lldErr = `${lld.stderr || ''}`.split('\n').filter((l) => /error/i.test(l)).slice(0, 3);

  const report = {
    schema: 1, at: new Date().toISOString(), board: board.board, fqbn: board.fqbn,
    banner: 'NATIVE-ONLY: no L1 in browser, no L2, ready=false',
    libraries: ['WiFi', 'HTTPClient', 'WebServer', 'SPI', 'Wire', 'SD', 'FS', 'Preferences'],
    libraryCount: 8,
    build: { tool: 'arduino-cli 1.5.1', core: 'esp32:esp32@3.3.10',
      sourceDateEpoch: '0', flags: 'same -g0 compiler.*.flags build properties as packs/esp32-deterministic.mjs',
      strippedDebugFlags: flags.stripped },
    compileExit: 0, linkExit: 0,
    artifacts, deterministic: Object.values(artifacts).every((a) => a.match),
    sections: m,
    reference: { text: m.text, data: m.data, bss: m.bss, ram: m.ram },
    unresolvedCount: b1.unresolvedRefs.length, unresolved: b1.unresolvedRefs,
    clangProbe: { attempted: true, exit: clang.status, errors: clangErr,
      xtensaListedByPrintTargets: /xtensa/i.test(targets),
      note: 'system clang 21 has no Xtensa backend; the Espressif fork clang is not resident after restart' },
    lldProbe: { attempted: true, exit: lld.status, errors: lldErr,
      note: 'NDK lld 19 rejects e_machine 94; fork lld 22.1.4 is the only Xtensa-capable linker and is absent' },
    levels: { L1: 'NOT CLAIMED in browser (native reference only)', L2: 'NOT CLAIMED', ready: false },
    notes: [
      'The reference ELF/app/merged are real arduino-cli artifacts from an unmodified core and eight unmodified libraries.',
      'No clang-compiled/lld-linked biglibs ELF exists: classic Xtensa needs the absent Espressif fork toolchain.',
      'No L2 execution or serial trace; no browser compile claim.',
    ],
  };
  const out = path.join(WORK, 'biglibs.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`${report.deterministic ? 'DETERMINISTIC' : 'NONDETERMINISTIC'} biglibs reference`);
  console.log(`text=${m.text} data=${m.data} bss=${m.bss} RAM=${m.ram} unresolved=${report.unresolvedCount}`);
  console.log(`merged sha256=${artifacts['sketch.ino.merged.bin'].build1.sha256}`);
  console.log(`clang: ${clangErr.join(' | ') || 'no error'}`);
  console.log(`lld:   ${lldErr.join(' | ') || 'no error'}`);
  console.log(`wrote ${out}`);
  if (!report.deterministic || report.unresolvedCount !== 0) process.exitCode = 1;
}
try { main(); } catch (e) { console.error(`build-biglibs: ${e.stack || e}`); process.exitCode = 1; }
