#!/usr/bin/env node
// Native Xtensa seam proof with the REAL Espressif clang/lld release:
// compile the classic ESP32 canary with the harvested plan and link it against
// the real GCC core.a + IDF archives from the verified core pack.
// Evidence only; no L1/L2 claim unless every step and image parity passes.
//
//   CLANG=.../clang LLD=.../ld.lld node packs/esp32-native-seam.mjs
//
// Writes eval/m0/esp32/native-seam/{compile.log,link.log,result.json}.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { deserializePack } from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const work = join(evalDir, 'native-seam');
mkdirSync(work, { recursive: true });
const scriptsDir = process.env.SCRIPTS_DIR ?? join(work, 'lnk');
const tag = process.env.LOG_TAG ?? 'native-seam';
const HOME = process.env.HOME;
const CLANG = process.env.CLANG ?? '/tmp/opencode/xtensa-toolchain/esp-clang/bin/clang';
const LLD = process.env.LLD ?? '/tmp/opencode/xtensa-toolchain/esp-clang/bin/ld.lld';
const FQBN = 'esp32:esp32:esp32';
const plan = JSON.parse(readFileSync(join(evalDir, 'plan.json'), 'utf8'));
const target = plan.targets[FQBN];
const packPath = join(root, 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br');
const pack = deserializePack(readFileSync(packPath));
for (const [p, bytes] of Object.entries(pack.files)) {
  if (p === 'meta.json' || p === 'plan.json') continue;
  const dest = join(work, p);
  mkdirSync(resolve(dest, '..'), { recursive: true });
  writeFileSync(dest, bytes);
}

// Pack-local deterministic archive normalisation (never edits upstream):
// lld 22.1.4 rejects the harvested libnet80211.a as malformed; rebuild every
// archive with `ar xN` (handles duplicate member names) + `ar rcsD`.
const AR = `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601/bin/xtensa-esp-elf-ar`;
function normalizeArchive(file) {
  const listed = spawnSync(AR, ['t', file], { encoding: 'utf8' }).stdout.split(/\r?\n/).filter(Boolean);
  const tmpMembers = join(work, 'ar-members', basename(file));
  mkdirSync(tmpMembers, { recursive: true });
  const instance = new Map();
  const paths = [];
  for (const m of listed) {
    const n = (instance.get(m) || 0) + 1;
    instance.set(m, n);
    const d = join(tmpMembers, String(n));
    mkdirSync(d, { recursive: true });
    const r = spawnSync(AR, ['xN', String(n), file, m], { cwd: d });
    if (r.status !== 0) throw new Error(`ar xN ${n} ${m}: ${r.stderr}`);
    paths.push(join(d, m));
  }
  const rebuilt = file + '.normalized';
  const r = spawnSync(AR, ['rcsD', rebuilt, ...paths]);
  if (r.status !== 0) throw new Error(`ar rcsD ${file}: ${r.stderr}`);
  writeFileSync(file, readFileSync(rebuilt));
  return listed.length;
}
const normalized = {};
for (const name of Object.keys(pack.files).filter((k) => k.startsWith('lnk/') && k.endsWith('.a'))) {
  normalized[name] = normalizeArchive(join(work, name));
}

const GCC_SYSROOT = `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601/xtensa-esp-elf`;
// The extracted release's own clang-runtimes headers are incomplete on this
// machine; use the pinned GCC sysroot headers (the same ones the core was built
// with) and keep the plan's harvested -D ABI defines.
const compile = ['-target', 'xtensa-esp-elf', '-mcpu=esp32', '-fintegrated-as',
  '-nostdinc++', `--sysroot=${GCC_SYSROOT}`,
  '-isystem', `${GCC_SYSROOT}/include/c++/14.2.0`,
  '-isystem', `${GCC_SYSROOT}/include/c++/14.2.0/xtensa-esp-elf`];
for (const tok of target.compile.argv) {
  if (tok === '{{IN}}') compile.push(join(evalDir, 'build/reference/sketch/sketch.ino.cpp'));
  else if (tok === '{{OUT}}') compile.push(join(work, 'sketch.o'));
  else if (tok === '{{INCLUDES}}') compile.push(...target.includes);
  else compile.push(tok);
}
const c = spawnSync(CLANG, compile, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
writeFileSync(join(work, `${tag}-compile.log`), `$ ${CLANG} ${compile.join(' ')}\n[exit ${c.status}]\n${c.stdout || ''}${c.stderr || ''}`);
console.log(`compile exit=${c.status}`);
if (c.status !== 0) console.log((c.stderr || '').split('\n').filter((l) => l.includes('error:')).slice(0, 8).join('\n'));

const DRIVER_ONLY = new Set(['-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address',
  '--cref', '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls',
  '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
  '-mfix-esp32-psram-cache-strategy=memw']);
// Resolve the reference -l tokens in order (not every archive in the pack),
// exactly as the GCC driver did: original -L dirs + pinned GCC sysroot dirs.
const gxx = `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601`;
const libDirs = [
  ...target.link.argv.filter((x) => x.startsWith('-L')).map((x) => x.slice(2)),
  `${gxx}/lib/gcc/xtensa-esp-elf/14.2.0/esp32`,
  `${gxx}/xtensa-esp-elf/lib/esp32`,
  `${gxx}/xtensa-esp-elf/lib`,
];
function resolveLib(tok) {
  const name = `lib${tok.slice(2)}.a`;
  for (const d of libDirs) if (existsSync(join(d, name))) return name;
  return null;
}
const libNames = target.libs.map(resolveLib).filter(Boolean);
const libs = libNames.map((name) => {
  const inPack = join(work, 'lnk', name);
  return existsSync(inPack) ? inPack : null;
}).filter(Boolean);
console.log(`resolved ${target.libs.length} -l tokens -> ${libs.length} pack archives (${new Set(libNames).size} unique)`);
const link = [];
for (let i = 0; i < target.link.argv.length; i++) {
  const tok = target.link.argv[i];
  if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L') || tok === '-o') continue;
  if (tok === '-T') { link.push('-T', join(scriptsDir, target.link.argv[++i])); continue; }
  if (tok === '{{OBJS}}') { link.push(join(work, 'sketch.o'), join(work, 'obj/core.a')); continue; }
  if (tok === '{{LIBS}}') { link.push(...libs); continue; }
  if (tok === '{{OUT}}') { link.push('-o', join(work, 'app.elf')); continue; }
  link.push(tok);
}
const l = spawnSync(LLD, link, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
writeFileSync(join(work, `${tag}-link.log`), `$ ${LLD} ${link.join(' ')}\n[exit ${l.status}]\n${l.stdout || ''}${l.stderr || ''}`);
const errors = [...new Set((l.stderr || '').split('\n').filter((x) => x.startsWith('ld.lld: error:')))];
const unresolved = [...new Set((l.stderr || '').split('\n').filter((x) => x.includes('undefined symbol:')).map((x) => x.trim()))];
console.log(`link exit=${l.status} errors=${errors.length} unresolved=${unresolved.length}`);
for (const e of errors.slice(0, 12)) console.log(`  ${e}`);

writeFileSync(join(work, `${tag}-result.json`), JSON.stringify({
  schema: 1, fqbn: FQBN, toolchain: { clang: CLANG, lld: LLD },
  version: spawnSync(CLANG, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0],
  compileExit: c.status, linkExit: l.status, errors, unresolved,
  normalizedArchives: Object.keys(normalized).length,
  libTokens: target.libs.length, resolvedArchives: libs.length,
  levels: { L1: 'NOT CLAIMED', L2: 'NOT CLAIMED' },
  note: 'Native seam attempt with the real Espressif release; image parity was not attempted unless link succeeded.',
}, null, 2) + '\n');
process.exitCode = c.status === 0 && l.status === 0 && errors.length === 0 ? 0 : 1;
