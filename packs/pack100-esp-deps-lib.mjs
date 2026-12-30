import { HOME_DIR } from './paths.mjs';
// Shared helpers for the ESP32 library dependency fix. Everything here reads
// real packs and real arduino-cli/GCC artifacts from disk. No object or archive
// is synthesized: candidate archives come from the canary's real GNU ld map
// and the core pack's harvested link argv, and are copied byte-for-byte.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const MAIN_ROOT = `${HOME_DIR}/Pictures/wasm-compiler`;
export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const SCRATCH = path.join(ROOT, 'scratch/deps');
export const CLI = `${HOME_DIR}/bin/arduino-cli`;
export const OBJCOPY = '/usr/bin/llvm-objcopy';
export const READELF = '/usr/bin/llvm-readelf';
export const LLD = `${HOME_DIR}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
export const FLAGS_HASH = 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2';
export const SLUGS = ['esp32-esp32-esp32', 'esp32-esp32-esp32s3', 'esp32-esp32-esp32c3', 'esp32-esp32-esp32c6'];

const pf = await import(pathToFileURL(path.join(MAIN_ROOT, 'packs/pack-format.mjs')).href);
export const { sha256, canonicalJSON, planBytes, serializePack, fileHashes, verifyPackBuffer, verifyPackFile, deserializePack } = pf;

const ARDUINO = `${HOME_DIR}/.arduino15/packages/esp32`;
export function profile(slug) {
  const xtensa = slug === 'esp32-esp32-esp32' || slug === 'esp32-esp32-esp32s3';
  const idf = slug.replace('esp32-esp32-', '') + '-libs';
  const gcc = xtensa ? `${ARDUINO}/tools/esp-x32/2601` : `${ARDUINO}/tools/esp-rv32/2601`;
  const prefix = xtensa ? 'xtensa-esp32-elf' : 'riscv32-esp-elf';
  return {
    slug, fqbn: `esp32:esp32:${slug.replace('esp32-esp32-', '')}`, xtensa,
    idfLibs: `${ARDUINO}/tools/${idf}/3.3.10/lib`,
    gcc, ar: `${gcc}/bin/${prefix}-ar`, nm: `${gcc}/bin/${prefix}-nm`,
    ld: `${gcc}/bin/${prefix}-g++`, arch: xtensa ? 'xtensa' : 'riscv32',
  };
}
export const corePackPath = (slug) => path.join(MAIN_ROOT, 'dist/packs/cores/esp32/3.3.10', slug, FLAGS_HASH.slice(0, 12), 'pack.tar.br');
export const wirePackPath = (slug) => path.join(ROOT, 'dist/packs/libs/esp32', slug, 'Wire/3.3.10', FLAGS_HASH.slice(0, 12), 'pack.tar.br');
export const run = (exe, args, opts = {}) => spawnSync(exe, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
export const writeJSON = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); };

/** Compile a real Wire canary with arduino-cli; keep verbose log + GNU ld map. */
export function compileWireCanary(slug) {
  const p = profile(slug);
  const sketchDir = path.join(SCRATCH, 'sketch', slug, 'Wire');
  const build = path.join(SCRATCH, 'build', slug);
  fs.rmSync(sketchDir, { recursive: true, force: true });
  fs.rmSync(build, { recursive: true, force: true });
  fs.mkdirSync(sketchDir, { recursive: true });
  fs.mkdirSync(build, { recursive: true });
  const sketch = path.join(sketchDir, 'Wire.ino');
  fs.writeFileSync(sketch, '#include <Wire.h>\nvoid setup() { Wire.begin(); }\nvoid loop() {}\n');
  const r = run(CLI, ['compile', '-b', p.fqbn, sketch, '--build-path', build, '--verbose'],
    { env: { ...process.env, ARDUINO_DIRECTORIES_USER: SCRATCH }, timeout: 420000 });
  if (r.status !== 0) throw new Error(`[${slug}] Wire canary compile failed: ${String(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-4).join(' | ')}`);
  const logPath = path.join(SCRATCH, `compile-${slug}.log`);
  fs.writeFileSync(logPath, `${r.stdout || ''}${r.stderr || ''}`);
  const mapPath = path.join(build, 'Wire.ino.map');
  if (!fs.existsSync(mapPath)) throw new Error(`[${slug}] real gnu ld map missing: ${mapPath}`);
  return {
    sketchObj: path.join(build, 'sketch', 'Wire.ino.cpp.o'),
    coreA: path.join(build, 'core', 'core.a'),
    mapPath, logPath, map: fs.readFileSync(mapPath, 'utf8'),
    libraryObj: path.join(build, 'libraries', 'Wire', 'Wire.cpp.o'),
  };
}

/** Every archive named in the real GNU ld map / harvested link argv. */
export function referenceArchives(slug, canary) {
  const p = profile(slug);
  const names = new Set([...canary.map.matchAll(/([A-Za-z0-9_+.-]+\.a)\(/g)].map((m) => m[1]));
  const { plan } = deserializePack(fs.readFileSync(corePackPath(slug)));
  const target = plan.targets[p.fqbn];
  for (const tok of target.libs || []) if (tok.startsWith('-l')) names.add(`lib${tok.slice(2)}.a`);
  return [...names].filter((n) => n.startsWith('lib') && fs.existsSync(path.join(p.idfLibs, n))).sort();
}

/** symbol -> member map from a real archive (nm -A). */
export function definedSymbols(file) {
  const r = run(profileFromPath(file).nm, ['-A', '--defined-only', file]);
  if (r.status !== 0) throw new Error(`nm --defined-only failed for ${file}: ${r.stderr}`);
  const map = new Map();
  for (const line of r.stdout.split('\n')) {
    const parts = line.split(':');
    if (parts.length < 3) continue;
    const sym = parts.at(-1).trim().split(/\s+/).at(-1);
    if (!sym) continue;
    const member = parts[1];
    if (!map.has(sym)) map.set(sym, new Set());
    map.get(sym).add(member);
  }
  return map;
}
function profileFromPath(file) {
  // Archives are always in the board's pinned GCC tree or a scratch VFS.
  if (file.includes('esp-rv32')) return profile('esp32-esp32-esp32c3');
  return profile('esp32-esp32-esp32');
}
export function undefinedSymbols(file) {
  const p = profileFromPath(file);
  const r = run(p.nm, ['-u', file]);
  if (r.status !== 0) throw new Error(`nm -u failed for ${file}: ${r.stderr}`);
  return new Set([...r.stdout.matchAll(/^\s*[Uw]\s+(\S+)/gm)].map((m) => m[1]));
}

/** Exact bytes of one real archive member (no re-encoding). */
export function archiveMemberBytes(archive, member) {
  const p = profileFromPath(archive);
  const r = spawnSync(p.ar, ['p', archive, member], { encoding: null, maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout?.length) throw new Error(`ar p ${member} from ${archive} failed: ${String(r.stderr)}`);
  return Buffer.from(r.stdout);
}

/** Extract real members from an archive, debug-stripped for the pack. */
export function extractMembers(archive, members, outDir) {
  const p = profileFromPath(archive);
  fs.mkdirSync(outDir, { recursive: true });
  const out = {};
  for (const m of members) {
    const tmp = path.join(outDir, `raw-${m}`);
    fs.mkdirSync(tmp, { recursive: true });
    const ex = run(p.ar, ['x', archive, m], { cwd: tmp });
    if (ex.status !== 0 || !fs.existsSync(path.join(tmp, m)))
      throw new Error(`ar x ${m} from ${archive} failed: ${ex.stderr}`);
    const strip = path.join(outDir, `strip-${m}`);
    const s = run(OBJCOPY, ['--strip-debug', path.join(tmp, m), strip]);
    if (s.status !== 0) throw new Error(`strip ${m} failed: ${s.stderr}`);
    out[m] = fs.readFileSync(strip);
  }
  return out;
}

/** Mount pack files + extra real files into a VFS directory. */
export function mountPacks(slug, extras = {}) {
  const vfs = path.join(SCRATCH, 'vfs', slug);
  fs.rmSync(vfs, { recursive: true, force: true });
  for (const pack of [corePackPath(slug), wirePackPath(slug)]) {
    const { files } = deserializePack(fs.readFileSync(pack));
    for (const [name, bytes] of Object.entries(files)) {
      const dst = path.join(vfs, name);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, bytes);
    }
  }
  for (const [name, bytes] of Object.entries(extras)) {
    const dst = path.join(vfs, name);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  }
  return vfs;
}

const DRIVER_ONLY = new Set(['-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
  '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls', '-mdisable-hardware-atomics',
  '-mfix-esp32-psram-cache-issue', '-mfix-esp32-psram-cache-strategy=memw']);

/** Link argv built exactly like web/full-worker.js espBuild() (read-only contract). */
export function browserLinkArgv(slug, vfs, sketchObj, elfPath, { lld = false, scriptsDir = null, groupObjects = false } = {}) {
  const p = profile(slug);
  const { plan } = deserializePack(fs.readFileSync(corePackPath(slug)));
  const target = plan.targets[p.fqbn];
  const libObjects = [];
  const wireDir = path.join(vfs, 'obj/Wire');
  if (fs.existsSync(wireDir)) for (const f of fs.readdirSync(wireDir).sort()) if (f.endsWith('.o')) libObjects.push(path.join(wireDir, f));
  const present = (rel) => fs.existsSync(path.join(vfs, rel));
  const libs = (target.libs || []).map((t) => `/lnk/lib${t.slice(2)}.a`).filter(present).map((rel) => path.join(vfs, rel));
  const argv = [];
  const gxx = !lld;
  for (let i = 0; i < target.link.argv.length; i++) {
    const tok = target.link.argv[i];
    if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L') || tok === '-o') continue;
    // The pinned GCC driver already knows the target from its -b/--target
    // configuration; passing the clang-style -march= token to GNU ld gives
    // "unrecognised emulation mode" on RISC-V. Objects carry the ISA.
    if (tok.startsWith('-march=')) continue; // objects carry the ISA; local lld/GCC drivers reject this token
    if (tok === '-T') {
      const name = target.link.argv[++i];
      const script = scriptsDir && fs.existsSync(path.join(scriptsDir, name))
        ? path.join(scriptsDir, name) : path.join(vfs, 'lnk', name);
      if (gxx) argv.push('-Wl,-T,' + script); else argv.push('-T', script);
      continue;
    }
    // GNU ld only scans an archive once at its position, so the harvested
    // plan's (previously empty) --start-group/--end-group is used to rescan
    // core.a together with the library objects. lld resolves them without it.
    if (tok === '--start-group') {
      argv.push(gxx ? '-Wl,--start-group' : tok);
      if (groupObjects) argv.push(sketchObj, path.join(vfs, 'obj/core.a'), ...libObjects);
      continue;
    }
    if (tok === '--end-group') { argv.push(gxx ? '-Wl,--end-group' : tok); continue; }
    if (tok === '{{OBJS}}') {
      if (!groupObjects) argv.push(sketchObj, path.join(vfs, 'obj/core.a'), ...libObjects);
      continue;
    }
    if (tok === '{{LIBS}}') { argv.push(...libs); continue; }
    if (tok === '{{OUT}}') { argv.push('-o', elfPath); continue; }
    if (gxx && tok.startsWith('-')) argv.push('-Wl,' + tok);
    else argv.push(tok);
  }
  return { argv, libs: libs.length, libObjects: libObjects.length, targetLibs: (target.libs || []).length };
}

export function linkAttempt(slug, vfs, sketchObj, elfPath, { lld = false, scriptsDir = null, groupObjects = false } = {}) {
  const p = profile(slug);
  const linker = lld ? LLD : p.ld;
  const built = browserLinkArgv(slug, vfs, sketchObj, elfPath, { lld, scriptsDir, groupObjects });
  let r = run(linker, built.argv, { timeout: 600000 });
  // Some harvested IDF archives have a trailing byte that GNU ar accepts and
  // lld rejects. Re-archive the named member set from the real archive; no
  // member bytes are changed.
  for (let n = 0; n < 8 && r.status !== 0 && /Archive::children failed/.test(String(r.stderr)); n++) {
    const m = String(r.stderr).match(/([^\s:]+\.a): Archive::children failed/);
    if (!m) break;
    const arc = m[1];
    const tmp = path.join(SCRATCH, 'normalized', slug, path.basename(arc));
    fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
    const listed = run(p.ar, ['t', arc]).stdout.split(/\r?\n/).filter(Boolean);
    const instance = new Map(); const kept = [];
    listed.forEach((member, idx) => {
      const i = (instance.get(member) || 0) + 1; instance.set(member, i);
      const d = path.join(tmp, `m${idx}`); fs.mkdirSync(d, { recursive: true });
      const ex = run(p.ar, ['xN', String(i), arc, member], { cwd: d });
      if (ex.status === 0 && fs.existsSync(path.join(d, member))) kept.push(path.join(d, member));
    });
    const rebuilt = path.join(tmp, 'rebuilt.a');
    const rb = run(p.ar, ['rcsD', rebuilt, ...kept]);
    if (rb.status !== 0) break;
    fs.copyFileSync(rebuilt, arc);
    r = run(linker, built.argv, { timeout: 600000 });
  }
  const stderr = String(r.stderr || '');
  const unresolved = [...new Set([...stderr.matchAll(/undefined (?:reference to `|symbol: )([^'`\s]+)/g)].map((m) => m[1]))];
  const errors = [...new Set(stderr.split('\n').filter((l) => /ld: error:|ld\.lld: error:|rust-lld: error:/.test(l)))];
  const duplicates = [...new Set([...stderr.matchAll(/duplicate symbol: ([^\n|]+)|multiple definition of `([^']+)'/g)]
    .map((m) => (m[1] || m[2]).trim()))];
  let elf = null;
  if (fs.existsSync(elfPath)) {
    const h = run(READELF, ['-h', elfPath]);
    elf = {
      bytes: fs.statSync(elfPath).size, sha256: sha256(fs.readFileSync(elfPath)),
      machine: (h.stdout.match(/Machine:\s+([^\n]+)/) || [])[1]?.trim() ?? null,
      type: (h.stdout.match(/Type:\s+([^\n]+)/) || [])[1]?.trim() ?? null,
      elfMagic: fs.readFileSync(elfPath).subarray(0, 4).toString('latin1') === '\x7fELF',
    };
  }
  return { linker, exit: r.status, stderr, unresolved, errors, duplicates, elf, ...built };
}
