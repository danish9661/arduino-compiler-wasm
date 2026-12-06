#!/usr/bin/env node
// REAL ESP32 core-pack skeleton builder (CI/reference side, no browser claim).
// Uses the main lane's canonical, dependency-free pack serializer READ-ONLY:
//   /home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs
// Upstream core/library/toolchain files are only READ; pack-local transformed
// linker scripts come from eval/m0/esp32/link-lld/{esp32,c3}/.
//
//   node packs/build-cores-esp32.mjs --all --out dist/packs
//   node packs/build-cores-esp32.mjs --fqbn esp32:esp32:esp32c3 --out dist/packs
//
// Determinism: SOURCE_DATE_EPOCH fixes builtAt; the serializer uses fixed
// 0644 modes, mtime 0, relative paths and lexicographically sorted tar members.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, dirname, basename } from 'node:path';

const CANON_PATH = '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';
const { serializePack, fileHashes, planBytes, verifyPackBuffer } = await import(CANON_PATH);

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const home = process.env.HOME;
const cwd = process.cwd();
const sha = (b) => createHash('sha256').update(b).digest('hex');
const epoch = process.env.SOURCE_DATE_EPOCH ?? '0';
const builtAt = new Date(Number(epoch) * 1000).toISOString();

const PROFILES = {
  'esp32:esp32:esp32c3': {
    build: join(evalDir, 'build/c3'),
    scripts: join(evalDir, 'link-lld/c3'),
    idfLibs: `${home}/.arduino15/packages/esp32/tools/esp32c3-libs/3.3.10`,
    variant: 'esp32c3',
    sysroot: `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601/riscv32-esp-elf`,
    gccRoot: `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    libgccDir: `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601/lib/gcc/riscv32-esp-elf/14.2.0/rv32imc_zicsr_zifencei/ilp32`,
    bootloaderOffset: '0x0000',
    log: join(evalDir, 'logs/c3-compile-full.stdout'),
  },
  'esp32:esp32:esp32': {
    build: join(evalDir, 'build/reference'),
    scripts: join(evalDir, 'link-lld/esp32'),
    idfLibs: `${home}/.arduino15/packages/esp32/tools/esp32-libs/3.3.10`,
    variant: 'esp32',
    sysroot: `${home}/.arduino15/packages/esp32/tools/esp-x32/2601/xtensa-esp-elf`,
    gccRoot: `${home}/.arduino15/packages/esp32/tools/esp-x32/2601`,
    libgccDir: `${home}/.arduino15/packages/esp32/tools/esp-x32/2601/lib/gcc/xtensa-esp-elf/14.2.0/esp32`,
    bootloaderOffset: '0x1000',
    log: join(evalDir, 'logs/reference-compile-full.stdout'),
  },
  'esp32:esp32:esp32s3': {
    build: join(evalDir, 'build/s3'),
    scripts: join(evalDir, 'link-lld/esp32s3'),
    idfLibs: `${home}/.arduino15/packages/esp32/tools/esp32s3-libs/3.3.10`,
    variant: 'esp32s3',
    sysroot: `${home}/.arduino15/packages/esp32/tools/esp-x32/2601/xtensa-esp-elf`,
    gccRoot: `${home}/.arduino15/packages/esp32/tools/esp-x32/2601`,
    libgccDir: `${home}/.arduino15/packages/esp32/tools/esp-x32/2601/lib/gcc/xtensa-esp-elf/14.2.0/esp32s3`,
    bootloaderOffset: '0x0000',
    log: join(evalDir, 'logs/s3-compile-full.stdout'),
  },
  'esp32:esp32:esp32c6': {
    build: join(evalDir, 'build/c6'),
    scripts: join(evalDir, 'link-lld/c6'),
    idfLibs: `${home}/.arduino15/packages/esp32/tools/esp32c6-libs/3.3.10`,
    variant: 'esp32c6',
    sysroot: `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601/riscv32-esp-elf`,
    gccRoot: `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    libgccDir: `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601/lib/gcc/riscv32-esp-elf/14.2.0`,
    bootloaderOffset: '0x0000',
    log: join(evalDir, 'logs/c6-compile-full.stdout'),
  },
};
const CORE_DIR = `${home}/.arduino15/packages/esp32/hardware/esp32/3.3.10`;

function walk(dir, prefix, out = {}) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, `${prefix}/${name}`, out);
    else out[`${prefix}/${name}`] = readFileSync(p);
  }
  return out;
}
function locate(name, profile) {
  for (const d of [join(profile.idfLibs, 'lib'), join(profile.idfLibs, 'ld'),
    join(profile.idfLibs, 'qio_qspi'), join(profile.idfLibs, 'dio_qspi'),
    profile.libgccDir, join(profile.sysroot, 'lib', 'esp32'),
    join(profile.sysroot, 'lib', 'rv32imc_zicsr_zifencei', 'ilp32'),
    join(profile.sysroot, 'lib')]) {
    const p = join(d, name);
    if (existsSync(p)) return p;
  }
  throw new Error(`archive not found: ${name}`);
}
function contributing(mapPath, profile) {
  const text = readFileSync(mapPath, 'utf8');
  const names = [...new Set([...text.matchAll(/([A-Za-z0-9_+.-]+\.a)\(/g)].map((m) => m[1]))]
    .filter((n) => n.startsWith('lib') && n !== 'core.a').sort();
  return names.map((n) => ({ name: n, path: locate(n, profile) }));
}

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? def : process.argv[i + 1];
}
const fqbnArg = arg('fqbn', null);
const all = process.argv.includes('--all') || !fqbnArg;
const outDir = resolve(arg('out', join(root, 'dist/packs')));
const plan = JSON.parse(readFileSync(join(evalDir, 'plan.json'), 'utf8'));
// Never write a non-canonical ESP32 pack into a shared dist tree.
const EXPECTED_FLAGS_HASH = process.env.EXPECTED_FLAGS_HASH
  ?? 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2';
if (plan.flagsHash !== EXPECTED_FLAGS_HASH) {
  throw new Error(`refusing to build: plan flagsHash ${plan.flagsHash} != canonical ${EXPECTED_FLAGS_HASH}`);
}
const fqbns = all ? Object.keys(PROFILES) : [fqbnArg];
const report = { schema: 1, generator: 'packs/build-cores-esp32.mjs', serializer: CANON_PATH,
  sourceDateEpoch: epoch, builtAt, flagsHash: plan.flagsHash, packs: [] };

for (const fqbn of fqbns) {
  const p = PROFILES[fqbn];
  if (!p) throw new Error(`no harvest profile for ${fqbn}`);
  const coreA = join(p.build, 'core/core.a');
  const mapPath = join(p.build, 'sketch.ino.map');
  if (!existsSync(coreA) || !existsSync(mapPath)) throw new Error(`missing harvest outputs for ${fqbn}`);

  const files = {};
  // Headers (original layout, flat relative paths to keep USTAR happy).
  Object.assign(files, walk(join(CORE_DIR, 'cores/esp32'), 'inc/core'));
  Object.assign(files, walk(join(CORE_DIR, 'variants', p.variant), 'inc/variant'));
  Object.assign(files, walk(join(p.idfLibs, 'include'), 'inc/idf'));
  Object.assign(files, walk(join(p.idfLibs, 'qio_qspi/include'), 'inc/qio'));

  // Objects, IDF archives and pinned GCC syslibs.
  files['obj/core.a'] = readFileSync(coreA);
  const contrib = contributing(mapPath, p);
  // The reference sketch never pulls the BLE mesh host archive, but the
  // official core-bundled BLE library needs it on the classic ESP32. It is a
  // genuine, unmodified toolchain archive, not a fabricated member.
  const WIFI_IDF_ARCHIVES = [
    'libcore.a', 'libesp_event.a', 'libesp_netif.a', 'libesp_wifi.a',
    'libespnow.a', 'libespressif__network_provisioning.a', 'liblwip.a',
    'libmbedtls.a', 'libmbedtls_2.a', 'libmbedx509.a', 'libmesh.a',
    'libnet80211.a', 'libpp.a', 'libprotobuf-c.a', 'libprotocomm.a',
    'libsmartconfig.a', 'libwpa_supplicant.a',
    fqbn === 'esp32:esp32:esp32s3' ? 'libespressif__cjson.a' : 'libjson.a',
  ];
  const extensionArchives = [
    ...(fqbn === 'esp32:esp32:esp32' ? ['libble_mesh.a'] : []),
    ...(fqbn === 'esp32:esp32:esp32s3' ? ['libarduino_tinyusb.a'] : []),
    ...WIFI_IDF_ARCHIVES,
  ]
    .filter((n, i, a) => a.indexOf(n) === i && !contrib.some((c) => c.name === n))
    .map((n) => ({ name: n, path: locate(n, p) }));
  const archives = [...contrib, ...extensionArchives];
  for (const a of archives) files[`lnk/${a.name}`] = readFileSync(a.path);
  const syslibs = {
    'libgcc.a': join(p.libgccDir, 'libgcc.a'),
    'libc.a': join(p.sysroot, 'lib', 'esp32', 'libc.a'),
    'libm.a': join(p.sysroot, 'lib', 'esp32', 'libm.a'),
    'libstdc++.a': join(p.sysroot, 'lib', 'esp32', 'libstdc++.a'),
  };
  // RV32 sysroot stores per-multilib libs one level deeper.
  for (const [n, path] of Object.entries(syslibs)) {
    let f = path;
    if (!existsSync(f)) f = join(p.sysroot, 'lib', 'rv32imc_zicsr_zifencei', 'ilp32', n);
    if (!existsSync(f)) f = join(p.sysroot, 'lib', n);
    if (!existsSync(f)) throw new Error(`syslib missing: ${n}`);
    files[`lnk/${n}`] = readFileSync(f);
  }

  // Pack-local transformed linker scripts (never upstream originals).
  const scripts = readdirSync(p.scripts).filter((f) => f.endsWith('.ld')).sort();
  for (const s of scripts) files[`lnk/${s}`] = readFileSync(join(p.scripts, s));

  // Boot artifacts.
  files['lnk/bootloader.bin'] = readFileSync(join(p.build, 'sketch.ino.bootloader.bin'));
  files['lnk/partitions.bin'] = readFileSync(join(p.build, 'sketch.ino.partitions.bin'));
  files['lnk/boot_app0.bin'] = readFileSync(join(CORE_DIR, 'tools/partitions/boot_app0.bin'));

  // Canonical meta: sha256 of every file (plan.json is added by the serializer).
  const planB = planBytes(plan);
  const meta = {
    schema: 1, kind: 'core', name: `esp32-${p.variant}-core`, version: '3.3.10',
    family: 'esp32', fqbn, coreVersion: '3.3.10', arduinoCliVersion: '1.5.1',
    flagsHash: plan.flagsHash, builtAt, sourceDateEpoch: epoch,
    bootloaderOffset: p.bootloaderOffset,
    cliArgs: [`compile -b ${fqbn} sketch --build-path <build>`],
    contributingArchives: contrib.length, totalArchives: readdirSync(join(p.idfLibs, 'lib')).filter((f) => f.endsWith('.a')).length,
    extensionArchives: extensionArchives.map((a) => a.name),
    linkerScripts: scripts.length,
    omitted: { headers: [], objects: [], archiveMembers: [] },
    files: fileHashes({ ...files, 'plan.json': planB }),
  };
  const pack = serializePack({ meta, plan, files });
  const slug = fqbn.replace(/:/g, '-');
  const packDir = join(outDir, 'cores/esp32/3.3.10', slug, plan.flagsHash.slice(0, 12));
  mkdirSync(packDir, { recursive: true });
  const packPath = join(packDir, 'pack.tar.br');
  writeFileSync(packPath, pack);
  writeFileSync(join(packDir, 'meta.json'), Buffer.from(JSON.stringify(meta, null, 2) + '\n'));

  const v = verifyPackBuffer(pack, { expectedFlagsHash: plan.flagsHash });
  const bytes = pack.length;
  const uncompressed = Object.values(files).reduce((s, b) => s + b.length, 0) + planB.length
    + Buffer.byteLength(JSON.stringify(meta));
  const entry = {
    fqbn, packPath: relative(outDir, packPath), bytes, sha256: sha(pack), flagsHash: plan.flagsHash,
    files: Object.keys(files).length + 2, fileBytes: uncompressed,
    contributingArchives: contrib.length, extensionArchives: extensionArchives.map((a) => a.name),
    archives: archives.length, linkerScripts: scripts.length,
    verify: { ok: v.ok, errors: v.errors, stats: v.stats },
  };
  report.packs.push(entry);
  console.log(`${fqbn}: bytes=${bytes} sha256=${entry.sha256} flagsHash=${plan.flagsHash.slice(0, 12)}… files=${entry.files} archives=${contrib.length} scripts=${scripts.length} verify=${v.ok ? 'PASS' : 'FAIL'}`);
  if (!v.ok) for (const e of v.errors) console.error(`  - ${e}`);
}
const reportBytes = JSON.stringify(report, null, 2) + '\n';
// The authoritative report lives with its packs; a convenience copy is kept
// under eval/ but packPath is relative to `outDir`, never to the caller's cwd.
writeFileSync(join(outDir, 'pack-report.json'), reportBytes);
writeFileSync(join(evalDir, 'pack-report.json'), reportBytes);
console.log(`report: ${relative(cwd, join(outDir, 'pack-report.json'))}`);
if (report.packs.some((x) => !x.verify.ok)) process.exitCode = 1;
