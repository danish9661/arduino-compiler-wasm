#!/usr/bin/env node
// Generate plan §9.1 golden IDENTITY vectors (hashes + sizes + provenance),
// never binaries. Serial/telemetry stay absent with status "pending".
//   node packs/gen-esp32-golden.mjs
// Writes eval/golden/esp32/{esp32,esp32c3}/blink/{sha256.json,sizes.json,source.json}.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve, relative } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const goldenRoot = join(root, 'eval/golden/esp32');
const HOME = process.env.HOME;
const plan = JSON.parse(readFileSync(join(evalDir, 'plan.json'), 'utf8'));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const file = (p) => ({ path: relative(root, p), bytes: readFileSync(p).length, sha256: sha(readFileSync(p)) });

const BOARDS = [
  { board: 'esp32', fqbn: 'esp32:esp32:esp32', build: 'build/reference',
    sizeCmd: `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601/bin/xtensa-esp-elf-size` },
  { board: 'esp32c3', fqbn: 'esp32:esp32:esp32c3', build: 'build/c3',
    sizeCmd: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/bin/riscv32-esp-elf-size` },
];
const SECTIONS = ['.flash.text', '.flash.rodata', '.flash.appdesc', '.dram0.data',
  '.dram0.bss', '.iram0.text', '.iram0.vectors', '.eh_frame', '.eh_frame_hdr'];
const readelf = '/usr/bin/llvm-readelf';

function sections(elf) {
  const out = spawnSync(readelf, ['-S', elf], { encoding: 'utf8' });
  const rows = {};
  for (const line of (out.stdout || '').split('\n')) {
    const m = /\[\s*\d+\]\s+(\S+)\s+\S+\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)/.exec(line);
    if (m && SECTIONS.includes(m[1])) {
      rows[m[1]] = { addr: parseInt(m[2], 16), size: parseInt(m[4], 16) };
    }
  }
  return rows;
}
function sizes(elf, cmd) {
  const r = spawnSync(cmd, ['-A', elf], { encoding: 'utf8' });
  const rows = {};
  for (const line of (r.stdout || '').split('\n')) {
    const m = /^\s*(\S+)\s+(\d+)\s+(\d+)/.exec(line);
    if (m) rows[m[1]] = { size: Number(m[2]), addr: Number(m[3]) };
  }
  return rows;
}

for (const b of BOARDS) {
  const dir = join(evalDir, b.build);
  const elfPath = join(dir, 'sketch.ino.elf');
  const artifacts = {
    elf: file(elfPath),
    appBin: file(join(dir, 'sketch.ino.bin')),
    mergedBin: file(join(dir, 'sketch.ino.merged.bin')),
    bootloader: file(join(dir, 'sketch.ino.bootloader.bin')),
    partitions: file(join(dir, 'sketch.ino.partitions.bin')),
  };
  const outDir = join(goldenRoot, b.board, 'blink');
  mkdirSync(outDir, { recursive: true });
  const buildOptions = JSON.parse(readFileSync(join(dir, 'build.options.json'), 'utf8'));
  const writes = {
    'sha256.json': {
      schema: 1, kind: 'golden-identity', family: 'esp32', board: b.board, fqbn: b.fqbn,
      sketch: 'blink', artifacts,
    },
    'sizes.json': {
      schema: 1, kind: 'golden-sizes', board: b.board, fqbn: b.fqbn, sketch: 'blink',
      sections: sections(elfPath), sectionsAll: sizes(elfPath, b.sizeCmd),
    },
    'source.json': {
      schema: 1, kind: 'golden-source', board: b.board, fqbn: b.fqbn, sketch: 'blink',
      core: 'esp32:esp32@3.3.10', coreVersion: '3.3.10', arduinoCliVersion: '1.5.1',
      flagsHash: plan.flagsHash,
      buildOptionsSha256: sha(readFileSync(join(dir, 'build.options.json'))),
      buildOptions,
      referenceSketchSource: file(join(evalDir, 'sketch/sketch.ino')),
      generatedBy: 'packs/gen-esp32-golden.mjs',
      serial: { status: 'pending', present: false, note: 'no engine in this worktree' },
      telemetry: { status: 'pending', present: false, note: 'no engine in this worktree' },
    },
  };
  for (const [name, obj] of Object.entries(writes)) {
    writeFileSync(join(outDir, name), JSON.stringify(obj, null, 2) + '\n');
  }
  console.log(`${b.board}: elf=${artifacts.elf.sha256} merged=${artifacts.mergedBin.sha256} sections=${Object.keys(writes['sizes.json'].sections).length}`);
}
