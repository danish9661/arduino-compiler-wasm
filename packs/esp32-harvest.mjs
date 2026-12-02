#!/usr/bin/env node
// Skeleton of the esp32:esp32:esp32 core-pack harvest (plan §5.2).
// Consumes an existing arduino-cli reference build; never edits upstream source.
//
//   node packs/esp32-harvest.mjs --build eval/m0/esp32/build/reference \
//     --out eval/m0/esp32/harvest/manifest.json [--copy]
//
// `--copy` materialises the selected files under <out-dir>/pack/; without it
// only the manifest (names, sizes, sha256, flagsHash) is written.

import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, basename, resolve, join } from 'node:path';

const sha256 = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const fileInfo = (f) => ({ path: f, bytes: statSync(f).size, sha256: sha256(f) });
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? def : process.argv[i + 1];
};

const root = resolve(new URL('..', import.meta.url).pathname);
const home = process.env.HOME;
const build = resolve(arg('build', `${root}/eval/m0/esp32/build/reference`));
const out = resolve(arg('out', `${root}/eval/m0/esp32/harvest/manifest.json`));
const doCopy = process.argv.includes('--copy');
const espLibs = `${home}/.arduino15/packages/esp32/tools/esp32-libs/3.3.10`;
const xt = `${home}/.arduino15/packages/esp32/tools/esp-x32/2601`;
const coreDir = `${home}/.arduino15/packages/esp32/hardware/esp32/3.3.10`;
const packDir = join(dirname(out), 'pack');

for (const f of ['compile_commands.json', 'sketch.ino.map', 'core/core.a', 'sketch.ino.bootloader.bin',
  'sketch.ino.partitions.bin', 'boot_app0.bin', 'flags/ld_libs']) {
  if (!existsSync(join(build, f))) throw new Error(`missing reference artifact: ${join(build, f)}`);
}

// flagsHash recipe is the one used by eval/m0/esp32/tools/make-report.mjs.
const cc = JSON.parse(readFileSync(join(build, 'compile_commands.json'), 'utf8'));
const entry = cc.find((e) => e.file.endsWith('sketch.ino.cpp'));
const expand = (args) => args.flatMap((x) => {
  if (!x.startsWith('@')) return [x];
  return expand(readFileSync(x.slice(1), 'utf8').trim().split(/\s+/));
});
const argv = expand(entry.command ? entry.command.split(/\s+/) : entry.arguments);
const abiFlags = ['-Os', '-fno-rtti', '-fexceptions', '-fuse-cxa-atexit', '-ffunction-sections',
  '-fdata-sections', '-fstack-protector', '-fstrict-volatile-bitfields', '-fno-jump-tables',
  '-fno-builtin-memcpy', '-fno-builtin-memset', '-fno-builtin-bzero', '-mlongcalls',
  '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
  '-mfix-esp32-psram-cache-strategy=memw', '-std=gnu++2a'].filter((f) => argv.includes(f)).sort();
const abiDefines = argv.filter((x) => x.startsWith('-D')).sort();
const flagsHash = createHash('sha256').update(JSON.stringify({ flags: abiFlags, defines: abiDefines })).digest('hex');

// core.a members, read with the pinned GCC ar.
const ar = spawnSync(`${xt}/bin/xtensa-esp-elf-ar`, ['t', join(build, 'core/core.a')], { encoding: 'utf8' });
const objects = ar.status === 0 ? ar.stdout.trim().split('\n').filter(Boolean) : [];

// IDF archives, and the reusable "contributed members" filter over the map.
const idfDir = `${espLibs}/lib`;
const allArchives = readdirSync(idfDir).filter((f) => f.endsWith('.a')).sort();
const allBytes = allArchives.reduce((s, f) => s + statSync(join(idfDir, f)).size, 0);
const map = readFileSync(join(build, 'sketch.ino.map'), 'utf8');
const usedFromMap = new Set([...map.matchAll(/([A-Za-z0-9_+.-]+\.a)\(/g)].map((m) => m[1]));
const findArchive = (name) => {
  const p = join(idfDir, name);
  if (existsSync(p)) return p;
  // libgcc/libc/libm/libstdc++ come from the pinned GCC sysroot, not IDF.
  const candidates = [
    `${espLibs}/ld/${name}`, // libphy/librtc/libbtdm_app live beside the scripts
    `${espLibs}/qio_qspi/${name}`, // libspi_flash is in the flash-mode-specific dir
    `${espLibs}/dio_qspi/${name}`,
    `${xt}/lib/gcc/xtensa-esp-elf/14.2.0/esp32/${name}`,
    `${xt}/xtensa-esp-elf/lib/esp32/${name}`,
  ];
  return candidates.find(existsSync) ?? null;
};
const contributing = [...usedFromMap].filter((n) => n.startsWith('lib') && n !== 'core.a')
  .sort().map((n) => {
    const p = findArchive(n);
    return p ? { name: n, ...fileInfo(p) } : { name: n, path: null, bytes: 0, sha256: null, note: 'not found in IDF dir or GCC sysroot' };
  });

const linkScripts = readdirSync(join(build, 'ld')).filter((f) => f.endsWith('.ld')).sort()
  .map((f) => ({ name: f, ...fileInfo(join(build, 'ld', f)) }));
const boot = {
  bootloader: fileInfo(join(build, 'sketch.ino.bootloader.bin')),
  partitions: fileInfo(join(build, 'sketch.ino.partitions.bin')),
  bootApp0: fileInfo(join(build, 'boot_app0.bin')),
};
const mandatorySyslibs = ['libgcc.a', 'libc.a', 'libm.a', 'libstdc++.a']
  .map((n) => ({ name: n, ...fileInfo(findArchive(n)) }));

const manifest = {
  schema: 1,
  kind: 'core-pack-harvest-skeleton',
  family: 'esp32', fqbn: 'esp32:esp32:esp32', coreVersion: '3.3.10',
  arduinoCli: '1.5.1', coreRoot: coreDir, gccToolchain: xt, idfLibs: espLibs,
  buildPath: build,
  flagsHash,
  abiFlags, abiDefineCount: abiDefines.length,
  core: { archive: fileInfo(join(build, 'core/core.a')), objectCount: objects.length, objects },
  idf: {
    directory: idfDir, archivesTotal: allArchives.length, archivesTotalBytes: allBytes,
    contributingCount: contributing.length,
    contributingArchiveFilter: 'basenames matching /([A-Za-z0-9_+.-]+\\.a)\\(/ in sketch.ino.map, lib* only',
    contributingArchives: contributing,
  },
  mandatorySyslibs,
  linkerScripts: linkScripts,
  bootArtifacts: boot,
  flagsFiles: readdirSync(join(build, 'flags')).sort().map((f) => ({ name: f, ...fileInfo(join(build, 'flags', f)) })),
  compileDb: fileInfo(join(build, 'compile_commands.json')),
  // Documented output shape; nothing here is published until a real pack builder runs.
  outputShape: {
    'pack.tar.br': ['meta.json', 'plan.json', 'include/**', 'obj/**', 'link/**', 'LICENSE', 'NOTICE'],
    'link/': ['core.a', 'idf/lib*.a (only contributing)', 'libgcc.a', 'libc.a', 'libm.a', 'libstdc++.a', '*.ld', 'bootloader.bin', 'partitions.bin', 'boot_app0.bin'],
    'meta.json': '{schema, kind, name, version, family, fqbn, coreVersion, flagsHash, arduinoCliVersion, builtAt, cliArgs}',
    hashing: 'flagsHash = sha256(canonical JSON of ABI flags + defines); pack id = sha256(tar bytes)',
  },
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
console.log(`manifest: ${out}`);
console.log(`flagsHash=${flagsHash} coreObjects=${objects.length} idfArchives=${allArchives.length} contributing=${contributing.length} ldScripts=${linkScripts.length}`);

if (doCopy) {
  mkdirSync(packDir, { recursive: true });
  const copy = (src, rel) => { if (!src) return; mkdirSync(dirname(join(packDir, rel)), { recursive: true }); copyFileSync(src, join(packDir, rel)); };
  copy(join(build, 'core/core.a'), 'link/core.a');
  for (const a of contributing) if (a.path) copy(a.path, `link/${a.name}`);
  for (const a of mandatorySyslibs) copy(a.path, `link/${a.name}`);
  for (const s of linkScripts) copy(join(build, 'ld', s.name), `link/${s.name}`);
  for (const [k, v] of Object.entries(boot)) copy(v.path, `link/${basename(v.path)}`);
  console.log(`copied selected artifacts to ${packDir}`);
}
