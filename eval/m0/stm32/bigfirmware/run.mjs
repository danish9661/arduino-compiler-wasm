#!/usr/bin/env node
// BIG firmware L1 check: long multi-function STM32F411 sketch, native clang
// sketch compiled with harvested flags and linked directly with ld.lld against
// the REAL GCC-built core. No L2 claim.
//   node eval/m0/stm32/bigfirmware/run.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EVAL = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(EVAL, '../../..');
const BUILD = path.join(EVAL, 'build');
const REF = path.join(BUILD, 'reference');
const CAND = path.join(BUILD, 'candidate');
const HAR = path.join(BUILD, 'harvest');
const SKETCH = path.join(EVAL, 'sketch');
const OUT = path.join(EVAL, 'bigfirmware.json');
const CLI = '/home/danish1075/bin/arduino-cli';
const FQBN = 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE';
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const GCCROOT = '/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1';
const READELF = path.join(GCCROOT, 'bin/arm-none-eabi-readelf');
const NM = path.join(GCCROOT, 'bin/arm-none-eabi-nm');
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const pct = (c, r) => r ? Math.round(((c - r) / r) * 1e6) / 1e4 : null;
function run(cmd, args, log) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  if (log) fs.writeFileSync(log, (r.stdout || '') + (r.stderr || ''));
  if (r.status !== 0) throw new Error(`${cmd} failed (${r.status}): ${(r.stderr || r.stdout || '').slice(-3000)}`);
  return r;
}
function sections(elf) {
  const r = spawnSync(READELF, ['-W', '-S', elf], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`readelf failed: ${r.stderr}`);
  const out = {};
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)/);
    if (m) out[m[1]] = parseInt(m[5], 16);
  }
  return out;
}
function hardUndefined(elf) {
  const r = spawnSync(NM, ['-u', elf], { encoding: 'utf8' });
  return r.stdout.split('\n').map(s => s.trim()).filter(s => /^U\s/.test(s)).map(s => s.slice(2).trim());
}
function fail(err) {
  const report = { verdict: 'blocked/fail', level: 'L1', l2Claim: false,
    error: String(err && err.stack || err), generatedAt: new Date().toISOString() };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.error('FAIL', err);
  process.exitCode = 1;
}

function main() {
  fs.rmSync(BUILD, { recursive: true, force: true });
  for (const d of [REF, CAND, HAR]) fs.mkdirSync(d, { recursive: true });

  const refLog = path.join(HAR, 'reference-compile.log');
  run(CLI, ['compile', '--fqbn', FQBN, '--verbose', '--build-path', REF, SKETCH], refLog);
  const refElf = path.join(REF, 'sketch.ino.elf');
  const raw = fs.readFileSync(refLog, 'utf8').replace(/\x1b\[[0-9;]*m/g, '');
  const linkLine = raw.split('\n').find(l => l.includes('--unresolved-symbols=report-all'));
  if (!linkLine) throw new Error('reference link line not found');

  const cc = JSON.parse(fs.readFileSync(path.join(REF, 'compile_commands.json'), 'utf8'));
  const entry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
  if (!entry) throw new Error('sketch entry missing');
  const compiler = entry.arguments[0];
  const gccRoot = path.resolve(path.dirname(compiler), '..');
  const gccVer = (path.basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
  const cppInc = path.join(gccRoot, 'arm-none-eabi/include/c++', gccVer);
  const shims = ['--target=arm-none-eabi', `--gcc-toolchain=${gccRoot}`, `-fgnuc-version=${gccVer}`,
    `-isystem${cppInc}`, `-isystem${cppInc}/arm-none-eabi/thumb/v7e-m+fp/hard`];
  const translated = [];
  for (let i = 1; i < entry.arguments.length; i++) {
    const a = entry.arguments[i];
    if (a === '-c' || a === '-MMD') continue;
    if (a === '--param') { i++; continue; }
    if (a === '-MF') { i++; continue; }
    if (a === '-o') { i++; continue; }
    if (a === entry.file) continue;
    if (a.startsWith('@')) {
      for (const l of fs.readFileSync(a.slice(1), 'utf8').split('\n')) if (l.trim()) translated.push(l.trim());
      continue;
    }
    translated.push(a);
  }
  const obj = path.join(CAND, 'sketch.o');
  run(CLANGXX, [...shims, ...translated, '-c', entry.file, '-o', obj], path.join(HAR, 'clang-compile.log'));

  // linker inputs: exact GCC objects from the reference link line
  const objs = (linkLine.match(new RegExp(REF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\/[^\\s]+\\.o', 'g')) || [])
    .filter(p => !p.endsWith('/sketch/sketch.ino.cpp.o'));
  const defsyms = [...linkLine.matchAll(/--defsym=(\S+)/g)].map(m => '--defsym=' + m[1]);
  const defaultScript = (linkLine.match(/--default-script=(\S+)/) || [])[1];
  const extraScript = (linkLine.match(/--script=(\S+)/) || [])[1];
  if (!defaultScript || !extraScript) throw new Error('linker scripts missing');
  let vScript = fs.readFileSync(defaultScript, 'utf8');
  const memStart = vScript.indexOf('/* Memories definition */');
  const memEnd = vScript.indexOf('/* Sections */');
  const memBlock = vScript.slice(memStart, memEnd);
  const entryEnd = vScript.indexOf('\n', vScript.indexOf('ENTRY(Reset_Handler)')) + 1;
  vScript = vScript.slice(0, entryEnd) + memBlock + vScript.slice(entryEnd, memStart) + vScript.slice(memEnd)
    .replace(/\s*\(READONLY\)/g, '');
  const sys = fs.readFileSync(extraScript, 'utf8');
  const combined = path.join(CAND, 'combined.ld');
  fs.writeFileSync(combined, vScript + '\n' + sys.slice(sys.indexOf('SECTIONS')) + '\n');

  const sysLib = path.join(GCCROOT, 'arm-none-eabi/lib/thumb/v7e-m+fp/hard');
  const crtDir = path.join(GCCROOT, 'lib/gcc/arm-none-eabi/14.2.1/thumb/v7e-m+fp/hard');
  const libs = [path.join(sysLib, 'crt0.o'), path.join(crtDir, 'crti.o'), path.join(crtDir, 'crtbegin.o')];
  const elfOut = path.join(CAND, 'app.elf');
  const linkArgs = ['-m', 'armelf', '--gc-sections', '--entry=Reset_Handler',
    '--unresolved-symbols=report-all', '--warn-common', '--cref', '--check-sections',
    ...defsyms, '-T', combined, `-Map=${path.join(CAND, 'app.map')}`, '-o', elfOut,
    ...libs, ...objs, obj, path.join(REF, 'core/core.a'),
    path.join(sysLib, 'libstdc++_nano.a'), path.join(sysLib, 'libc_nano.a'),
    path.join(sysLib, 'libm_nano.a'), path.join(crtDir, 'libgcc.a'),
    path.join(crtDir, 'crtend.o'), path.join(crtDir, 'crtn.o')];
  run(LLD, linkArgs, path.join(HAR, 'lld-link.log'));
  run(OBJCOPY, ['-O', 'binary', elfOut, path.join(CAND, 'app.bin')]);

  const refSec = sections(refElf), candSec = sections(elfOut);
  const keys = ['.text', '.data', '.bss', '.rodata', '.init_array'];
  const deltas = Object.fromEntries(keys.map(k => [k.replace('.', '') + 'Bytes', {
    reference: refSec[k] ?? null, candidate: candSec[k] ?? null,
    deltaPct: pct(candSec[k] ?? 0, refSec[k] ?? 0),
  }]));
  const undef = { reference: hardUndefined(refElf), candidate: hardUndefined(elfOut) };
  const hdr = spawnSync(READELF, ['-h', elfOut], { encoding: 'utf8' }).stdout;
  const gates = {
    lldLinked: true,
    zeroUnresolved: undef.candidate.length === 0,
    elfValid: fs.readFileSync(elfOut).subarray(0, 4).toString('hex') === '7f454c46'
      && /Machine:\s+ARM/.test(hdr) && /hard-float ABI/.test(hdr),
    textWithinRange: pct(candSec['.text'] ?? 0, refSec['.text'] ?? 0) >= -10
      && pct(candSec['.text'] ?? 0, refSec['.text'] ?? 0) <= 25,
    ramWithinRange: Math.abs(pct(candSec['.data'] ?? 0, refSec['.data'] ?? 0)) <= 10
      && Math.abs(pct(candSec['.bss'] ?? 0, refSec['.bss'] ?? 0)) <= 10,
  };
  const report = {
    schema: 1, generatedAt: new Date().toISOString(),
    family: 'stm32', board: 'NUCLEO_F411RE', fqbn: FQBN,
    sketch: path.join(SKETCH, 'sketch.ino'), lines: fs.readFileSync(path.join(SKETCH, 'sketch.ino'), 'utf8').split('\n').length,
    verdict: Object.values(gates).every(Boolean) ? 'L1-build pass' : 'blocked/fail',
    level: 'L1', l2Claim: false,
    reference: { elf: refElf, sha256: sha(refElf), bytes: fs.statSync(refElf).size, sections: refSec },
    candidate: { elf: elfOut, sha256: sha(elfOut), bytes: fs.statSync(elfOut).size, sections: candSec,
      bin: path.join(CAND, 'app.bin') },
    deltas, unresolved: undef, gates,
    gccObjects: objs.length,
    notes: ['Only the sketch is compiled by clang; core.a and all other objects are unmodified GCC-built upstream artifacts.',
      'No L2: no engine/frontend in this worktree; no serial/telemetry comparison was run.'],
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(`${report.verdict} .text ${refSec['.text']}->${candSec['.text']} (${deltas.textBytes.deltaPct}%) .data ${refSec['.data']}->${candSec['.data']} .bss ${refSec['.bss']}->${candSec['.bss']} unresolved=${undef.candidate.length}`);
}
try { main(); } catch (e) { fail(e); }
