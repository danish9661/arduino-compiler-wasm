#!/usr/bin/env node
// Native-only AVR benchmark: cold arduino-cli, warm arduino-cli rebuild, clang+pack
// compile+link, and library-pack verify. Median of 3 each. This is NOT a browser run:
// it never touches the engine, Vite, Chromium or the network profile. Plan §10 budgets
// are compared arithmetically only; no §10 performance claim is made here.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deserializePack, verifyPackFile, findPacks } from '../packs/pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const CLI = '/home/danish1075/bin/arduino-cli';
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const SKETCH = path.join(ROOT, 'eval/m0/avr/multilib/multilib.ino');
const BUILD = path.join(ROOT, 'eval/bench/build');
const OUT = path.join(ROOT, 'eval/bench-avr.json');
const BANNER = 'NATIVE ONLY — not browser; no §10 claim';
const N = 3;

function splitArgs(s) {
  const out = []; let cur = '', q = null;
  for (const ch of s) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const hrtime = () => Number(process.hrtime.bigint()) / 1e6;
function run(argv) {
  const t0 = hrtime();
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', timeout: 600000 });
  return { ms: +(hrtime() - t0).toFixed(2), exit: r.status, stderr: (r.stderr || '').split('\n').filter(Boolean).slice(0, 4) };
}
function stats(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  return { samples: samples.map((x) => +x.toFixed(2)), medianMs: +sorted[Math.floor(sorted.length / 2)].toFixed(2),
    minMs: +sorted[0].toFixed(2), maxMs: +sorted[sorted.length - 1].toFixed(2) };
}

// Core pack is the sole authority for flags/includes/link recipe.
const coreRoot = path.join(MAIN, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
const coreHash = fs.readdirSync(coreRoot).find((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
const corePackPath = path.join(coreRoot, coreHash, 'pack.tar.br');
const coreBuf = fs.readFileSync(corePackPath);
const core = deserializePack(coreBuf);
const coreProps = [];
for (let i = 0; i < core.meta.cliArgs.length; i++)
  if (core.meta.cliArgs[i] === '--build-property') coreProps.push(['--build-property', core.meta.cliArgs[++i]]);
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });
const coreDir = path.join(BUILD, 'core-pack');
for (const [n, data] of Object.entries(core.files)) {
  const p = path.join(coreDir, n);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
}
const includes = [];
for (const inc of core.plan.includeDirs) {
  includes.push(inc === 'include/system' ? '-isystem' : '-I');
  includes.push(path.join(coreDir, inc));
}
const LIBS = [['Wire', '1.0'], ['SPI', '1.0'], ['EEPROM', '2.0'], ['SoftwareSerial', '1.0']];
const libObjects = [];
for (const [name, version] of LIBS) {
  const p = path.join(MAIN, `dist/packs/libs/${name.toLowerCase()}/${version}/avr/${core.meta.flagsHash}/pack.tar.br`);
  const ok = verifyPackFile(p, { expectedFlagsHash: core.meta.flagsHash });
  if (!ok.ok) throw new Error(`pack verify failed during benchmark setup: ${name}: ${ok.errors.join('; ')}`);
  const buf = fs.readFileSync(p);
  const lp = deserializePack(buf);
  const dir = path.join(BUILD, name);
  for (const [n, data] of Object.entries(lp.files)) {
    const f = path.join(dir, n);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data);
  }
  includes.push('-I', path.join(dir, lp.plan.artifacts.headers));
  libObjects.push(...lp.plan.artifacts.objects.map((o) => path.join(dir, o)));
}

const cold = [], warm = [], nativeCompilation = [];
let lastBuildDir = null;
for (let i = 0; i < N; i++) {
  // Cold: a brand-new build path for a real arduino-cli reference compile.
  const coldDir = path.join(BUILD, `cold${i}`);
  fs.mkdirSync(coldDir, { recursive: true });
  const a = run([CLI, 'compile', '-b', 'arduino:avr:uno', SKETCH, '--build-path', coldDir, ...coreProps.flat()]);
  if (a.exit !== 0) throw new Error(`cold arduino-cli run ${i} failed: ${a.stderr.join(' | ')}`);
  cold.push(a.ms);
  // Warm: exact same build path, same sketch, no source change.
  const b = run([CLI, 'compile', '-b', 'arduino:avr:uno', SKETCH, '--build-path', coldDir, ...coreProps.flat()]);
  if (b.exit !== 0) throw new Error(`warm arduino-cli run ${i} failed: ${b.stderr.join(' | ')}`);
  warm.push(b.ms);
  lastBuildDir = coldDir;
}

const src = path.join(lastBuildDir, 'sketch', 'multilib.ino.cpp');
const obj = path.join(BUILD, 'bench-sketch.o'), elf = path.join(BUILD, 'bench-sketch.elf');
for (let i = 0; i < N; i++) {
  const t0 = hrtime();
  const clangArgv = [];
  for (const a of core.plan.steps[0].argv) {
    if (a === '{{IN}}') clangArgv.push(src);
    else if (a === '{{OUT}}') clangArgv.push(obj);
    else if (a === '{{DEFINES}}') clangArgv.push(...splitArgs(core.plan.defines.join(' ')));
    else if (a === '{{INCLUDES}}') clangArgv.push(...includes);
    else clangArgv.push(a);
  }
  const c = spawnSync(CLANGXX, clangArgv, { encoding: 'utf8', timeout: 600000 });
  if (c.status !== 0) throw new Error(`clang run ${i} failed: ${(c.stderr || '').slice(0, 400)}`);
  const linkArgs = [];
  for (const a of core.plan.steps[1].argv) {
    if (a === '{{LINK_SCRIPT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.script));
    else if (a === '{{CRT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.crt));
    else if (a === '{{OBJS}}') linkArgs.push(obj, ...libObjects);
    else if (a === '{{CORE}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.core));
    else if (a === '{{LIBS}}') linkArgs.push(...core.plan.artifacts.libs.map((l) => path.join(coreDir, l)));
    else if (a === '{{OUT}}') linkArgs.push(elf);
    else linkArgs.push(a);
  }
  const l = spawnSync(LLD, linkArgs, { encoding: 'utf8', timeout: 600000 });
  if (l.status !== 0) throw new Error(`lld run ${i} failed: ${(l.stderr || '').slice(0, 400)}`);
  nativeCompilation.push(+(hrtime() - t0).toFixed(2));
}
// objcopy is reported separately; it is not silently included in the compile+link number.
const objcopy = run([OBJCOPY, '-O', 'ihex', elf, path.join(BUILD, 'bench-sketch.hex')]);

// Library-pack verify: all published AVR library packs, including the extended store.
const verifySamples = [], verifyCounts = [];
for (let i = 0; i < N; i++) {
  const paths = findPacks(path.join(MAIN, 'dist/packs/libs'));
  const storeRoot = path.join(ROOT, 'dist/library-store');
  if (fs.existsSync(storeRoot)) paths.push(...findPacks(storeRoot).filter((p) => !paths.includes(p)));
  const unique = [...new Set(paths)];
  const t0 = hrtime();
  let bad = 0;
  for (const p of unique) if (!verifyPackFile(p, { expectedFlagsHash: core.meta.flagsHash }).ok) bad++;
  verifySamples.push(+(hrtime() - t0).toFixed(2));
  verifyCounts.push({ packs: unique.length, failed: bad });
}
if (verifyCounts.some((v) => v.failed)) throw new Error('library-pack verify failed during benchmark');

const result = {
  schema: 1, banner: BANNER, family: 'avr', fqbn: 'arduino:avr:uno',
  coreFlagsHash: core.meta.flagsHash, corePackSha256: crypto.createHash('sha256').update(coreBuf).digest('hex'),
  sketch: 'eval/m0/avr/multilib/multilib.ino', repetitions: N,
  environment: { arduinoCli: run([CLI, 'version']), clang: CLANGXX, lld: LLD, node: process.version },
  note: 'Native process wall-clock only. No browser, no engine, no Vite, no throttling. No L2 verdict.',
  scenarios: {
    coldArduinoCli: stats(cold),
    warmArduinoCliRebuild: stats(warm),
    clangPackCompileLink: stats(nativeCompilation),
    libraryPackVerify: { ...stats(verifySamples), packsPerRun: verifyCounts[0].packs, failed: verifyCounts.map((v) => v.failed) },
    objcopySeparate: objcopy,
  },
  budgetArithmetic: {
    source: 'plan.md §10 (targets measured in a browser); numbers here are native-only and NOT comparable',
    cold12sTarget: 12000, warm3sTarget: 3000, editRun500msStretch: 500,
    ratios: {
      coldNativeOver12s: +(stats(cold).medianMs / 12000).toFixed(4),
      warmNativeOver3s: +(stats(warm).medianMs / 3000).toFixed(4),
      clangNativeOver500ms: +(stats(nativeCompilation).medianMs / 500).toFixed(4),
    },
  },
  verdict: 'measured natively; browser §10 benchmark still required; ready=false, L2 unclaimed',
};
fs.writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
console.log(BANNER);
console.log(`cold=${result.scenarios.coldArduinoCli.medianMs}ms warm=${result.scenarios.warmArduinoCliRebuild.medianMs}ms clang+lld=${result.scenarios.clangPackCompileLink.medianMs}ms verify=${result.scenarios.libraryPackVerify.medianMs}ms (${verifyCounts[0].packs} packs)`);
console.log(`wrote ${path.relative(ROOT, OUT)}`);
