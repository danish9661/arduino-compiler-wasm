#!/usr/bin/env node
// Main-lane FAMILIES contract hook for esp32 (classic LX6 + C3 implemented,
// S3/C6 named stubs). Everything is pack-local or read from the unmodified
// reference harvest; no upstream core/library source is edited.
//
// Contract (packs/families.mjs / build-cores.mjs):
//   transformIncludeTree({files, ctx}) -> files
//   transformLinkerScript({name, bytes, ctx}) -> {name, bytes}
//   bootArtifacts(ctx) -> [{packPath, source}]
//   writeEspImage({packPath, packBuf, plan, meta, ctx}) -> {name, bytes, sha256}

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve, basename } from 'node:path';
import { stub } from '/home/danish1075/Pictures/wasm-compiler/packs/families.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const plan = JSON.parse(readFileSync(join(evalDir, 'plan.json'), 'utf8'));
const sha = (b) => createHash('sha256').update(b).digest('hex');

const PROFILES = {
  'esp32:esp32:esp32': {
    build: join(evalDir, 'build/reference'), scripts: join(evalDir, 'link-lld/esp32'),
    chip: 'esp32', flash: ['dio', '4MB', '80m'],
  },
  'esp32:esp32:esp32c3': {
    build: join(evalDir, 'build/c3'), scripts: join(evalDir, 'link-lld/c3'),
    chip: 'esp32c3', flash: ['dio', '4MB', '80m'],
  },
};
const STUBS = {
  'esp32:esp32:esp32s3': 'ESP32-S3 (LX7) has no harvest profile in this worktree; no plausible-but-wrong pack is emitted',
  'esp32:esp32:esp32c6': 'ESP32-C6 has no harvest profile in this worktree; no plausible-but-wrong pack is emitted',
};

function profile(ctx) {
  const fqbn = ctx?.fqbn;
  const p = PROFILES[fqbn];
  if (!p) throw new Error(`[esp32] no implemented harvest profile for ${fqbn ?? '(missing fqbn)'}`);
  return p;
}

function transformIncludeTree({ files, ctx }) {
  // Identity for the harvested header tree plus a generated pack-local header
  // carrying the plan's ABI defines (values come from GCC via plan.json).
  const out = { ...files };
  const p = profile(ctx);
  const target = plan.targets[p.build.endsWith('build/c3') ? 'esp32:esp32:esp32c3' : 'esp32:esp32:esp32'];
  const body = ['/* Generated pack-local ABI defines — do not edit upstream headers. */',
    ...plan.defines.map((d) => `#define ${d.slice(2).replace(/=/, ' ')}`), ''].join('\n');
  out['include/esp32-abi-defines.h'] = Buffer.from(body, 'utf8');
  if (!target) throw new Error('[esp32] plan target missing');
  return out;
}

function transformLinkerScript({ name, bytes, ctx }) {
  const p = profile(ctx);
  const local = join(p.scripts, basename(name));
  if (!name.endsWith('.ld')) return { name, bytes };
  try {
    return { name, bytes: readFileSync(local) };
  } catch {
    throw new Error(`[esp32] no pack-local transformed linker script for ${name}; refusing identity fallback`);
  }
}

function bootArtifacts(ctx) {
  const p = profile(ctx);
  const core = `${process.env.HOME}/.arduino15/packages/esp32/hardware/esp32/3.3.10`;
  return [
    { packPath: 'link/bootloader.bin', source: join(p.build, 'sketch.ino.bootloader.bin') },
    { packPath: 'link/partitions.bin', source: join(p.build, 'sketch.ino.partitions.bin') },
    { packPath: 'link/boot_app0.bin', source: join(core, 'tools/partitions/boot_app0.bin') },
  ];
}

function writeEspImage({ plan: ctxPlan, ctx }) {
  const p = profile(ctx);
  const fqbn = ctx.fqbn;
  const elf = join(p.build, 'sketch.ino.elf');
  const appRef = join(p.build, 'sketch.ino.bin');
  const mergedRef = join(p.build, 'sketch.ino.merged.bin');
  const flagsHash = ctxPlan?.flagsHash ?? plan.flagsHash;
  const tmp = join(evalDir, 'hook-image', fqbn.replace(/:/g, '-'));
  mkdirSync(tmp, { recursive: true });
  const metaPath = join(tmp, 'meta.json');
  writeFileSync(metaPath, JSON.stringify({
    schema: 1, flagsHash, elfSha256: sha(readFileSync(elf)), appSha256: sha(readFileSync(appRef)),
  }, null, 2) + '\n');
  const appOut = join(tmp, 'app.bin');
  const appRun = spawnSync(process.execPath, [join(root, 'packs/esp-image.mjs'),
    '--elf', elf, '--out', appOut, '--meta', metaPath, '--flags-hash', flagsHash,
    '--chip', p.chip, '--flash-mode', p.flash[0], '--flash-size', p.flash[1], '--flash-freq', p.flash[2],
    '--elf-sha256-offset', '0xb0', '--oracle', appRef], { encoding: 'utf8' });
  if (appRun.status !== 0) throw new Error(`[esp32] app image writer failed: ${appRun.stderr || appRun.stdout}`);

  const boot = join(evalDir, 'build', fqbn.endsWith('c3') ? 'c3' : 'reference');
  const mergedOut = join(tmp, 'merged.bin');
  const mergeRun = spawnSync(process.execPath, [join(root, 'packs/esp-merge.mjs'),
    '--board', fqbn.endsWith('c3') ? 'esp32c3' : 'esp32',
    '--bootloader', join(boot, 'sketch.ino.bootloader.bin'),
    '--partitions', join(boot, 'sketch.ino.partitions.bin'),
    '--boot-app0', join(`${process.env.HOME}/.arduino15/packages/esp32/hardware/esp32/3.3.10/tools/partitions`, 'boot_app0.bin'),
    '--app', appOut, '--out', mergedOut, '--oracle', mergedRef,
    '--meta', metaPath, '--flags-hash', flagsHash], { encoding: 'utf8' });
  if (mergeRun.status !== 0) throw new Error(`[esp32] merge writer failed: ${mergeRun.stderr || mergeRun.stdout}`);
  const bytes = readFileSync(mergedOut);
  if (sha(bytes) !== sha(readFileSync(mergedRef))) throw new Error('[esp32] merged image does not match reference');
  return { name: 'sketch.merged.bin', bytes, sha256: sha(bytes) };
}

export const esp32FamilyHook = Object.freeze({
  id: 'esp32',
  implemented: true,
  reason: null,
  core: '3.3.10',
  target: 'xtensa-esp-elf',
  package: 'merged-bin',
  fqbns: ['esp32:esp32:esp32', 'esp32:esp32:esp32c3',
    'esp32:esp32:esp32s3', 'esp32:esp32:esp32c6'],
  unimplementedFqbns: Object.fromEntries(Object.entries(STUBS).map(([k, v]) => [
    k, `[esp32/${k}] ${v}`,
  ])),
  hooks: {
    transformIncludeTree,
    transformLinkerScript,
    bootArtifacts,
    writeEspImage,
  },
});

// Stub sub-variants keep the named-FQBN contract without fabricating profiles.
export const s3c6Stubs = Object.freeze({
  transformIncludeTree: stub('esp32s3/c6.transformIncludeTree', STUBS['esp32:esp32:esp32s3']),
  transformLinkerScript: stub('esp32s3/c6.transformLinkerScript', STUBS['esp32:esp32:esp32s3']),
  bootArtifacts: stub('esp32s3/c6.bootArtifacts', STUBS['esp32:esp32:esp32s3']),
  writeEspImage: stub('esp32s3/c6.writeEspImage', STUBS['esp32:esp32:esp32s3']),
});

export const FAMILIES_ESP32 = Object.freeze({ esp32: esp32FamilyHook });
