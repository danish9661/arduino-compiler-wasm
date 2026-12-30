#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// PACKSPEC §2.3.2 follow-up: with every IDF archive baked into the ESP32
// full packs, the union link (--start-group over the harvested lib list)
// extracts members from BOTH libwifi_provisioning.a (IDF upstream) and
// libespressif__network_provisioning.a (managed component), which define
// the same generated-protobuf globals (wi_fi_scan_result_*,
// wifi_connected_state_*, ...) -> ld.lld duplicate-symbol errors.
// Fix: compute the defined-global intersection of the two archives and
// WEAKEN exactly those symbols in the managed-component copy (per member).
// Weak definitions yield to the strong upstream copies; every other symbol
// (thread-scan, network-scan, ...) stays strong. Archive rebuilt
// deterministically with the chip's ar; member list preserved.
//
//   node packs/strip-esp32-dupe-symbols.mjs [--board esp32:esp32:esp32]
// After running: bump-esp32-pruned-from.mjs, build-manifests.mjs,
// build-family-layers.mjs --esp32-pruned --write --write-manifests,
// build-manifests.mjs again (pack-files.json follows the family rewrite).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { deserializePack, serializePack, verifyPackBuffer, planBytes, fileHashes, sha256 } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const HOME = process.env.HOME ?? `${HOME_DIR}`;
const AR = {
  'esp32:esp32:esp32': `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601/bin/xtensa-esp-elf-ar`,
  'esp32:esp32:esp32s3': `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601/bin/xtensa-esp-elf-ar`,
  'esp32:esp32:esp32c3': `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/bin/riscv32-esp-elf-ar`,
  'esp32:esp32:esp32c6': `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/bin/riscv32-esp-elf-ar`,
};
const KEEP_ARCHIVE = 'lnk/libwifi_provisioning.a';
const WEAKEN_ARCHIVE = 'lnk/libespressif__network_provisioning.a';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const NM = '/usr/bin/llvm-nm';
const onlyIdx = process.argv.indexOf('--board');
const ONLY = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${String(r.stderr || r.stdout).slice(0, 400)}`);
  return r.stdout || '';
}
function extractArchive(bytes, ar, tmp, label) {
  const dir = path.join(tmp, label);
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'in.a');
  fs.writeFileSync(src, bytes);
  const listed = run(ar, ['t', src], dir).split(/\r?\n/).filter(Boolean);
  const counts = new Map();
  const members = [];
  listed.forEach((m, i) => {
    const n = (counts.get(m) ?? 0) + 1;
    counts.set(m, n);
    const sub = path.join(dir, String(i));
    fs.mkdirSync(sub, { recursive: true });
    run(ar, ['xN', String(n), src, m], sub);
    members.push({ name: m, file: path.join(sub, m) });
  });
  return { dir, listed, members };
}
function definedGlobals(file) {
  const out = run(NM, ['-g', '--defined-only', file], path.dirname(file));
  const syms = new Set();
  for (const line of out.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 3) syms.add(parts[parts.length - 1]);
  }
  return syms;
}

const regPath = path.join(ROOT, 'data/fqbns.json');
const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
let dirtyRegistry = false;
for (const b of reg.fqbns.filter(x => x.family === 'esp32' && (!ONLY || x.fqbn === ONLY))) {
  const packPath = path.join(ROOT, b.corePack.path);
  const pack = deserializePack(fs.readFileSync(packPath));
  if (!pack.files[KEEP_ARCHIVE] || !pack.files[WEAKEN_ARCHIVE]) throw new Error(`${b.fqbn}: provisioning archives missing from pack`);
  const ar = AR[b.fqbn];
  const tmp = fs.mkdtempSync(path.join(ROOT, 'scratch/strip-dupe-'));
  try {
    const keep = extractArchive(pack.files[KEEP_ARCHIVE], ar, tmp, 'keep');
    const weak = extractArchive(pack.files[WEAKEN_ARCHIVE], ar, tmp, 'weak');
    const keepSyms = new Set();
    for (const m of keep.members) for (const s of definedGlobals(m.file)) keepSyms.add(s);
    let weakened = 0;
    for (const m of weak.members) {
      const dupes = [...definedGlobals(m.file)].filter(s => keepSyms.has(s));
      if (!dupes.length) continue;
      run(OBJCOPY, [...dupes.flatMap(s => ['--weaken-symbol', s]), m.file, m.file], tmp);
      weakened += dupes.length;
      console.log(`  ${b.fqbn} ${WEAKEN_ARCHIVE.split('/').pop()}::${m.name}: weakened ${dupes.length} (${dupes.slice(0, 3).join(', ')}${dupes.length > 3 ? '…' : ''})`);
    }
    if (!weakened) { console.log(`${b.fqbn}: no duplicate globals (already weakened)`); continue; }
    const out = path.join(tmp, 'weak-out.a');
    run(ar, ['rcsD', out, ...weak.members.map(m => m.file)], tmp);
    const relisted = run(ar, ['t', out], tmp).split(/\r?\n/).filter(Boolean);
    if (JSON.stringify(relisted) !== JSON.stringify(weak.listed)) throw new Error('member list changed by rebuild');
    const files = { ...pack.files, [WEAKEN_ARCHIVE]: fs.readFileSync(out) };
    const meta = { ...structuredClone(pack.meta), files: { ...fileHashes(files), 'plan.json': sha256(planBytes(pack.plan)) } };
    delete meta.files['meta.json'];
    const buf = serializePack({ meta, plan: pack.plan, files, quality: 11, lgwin: 24 });
    const v = verifyPackBuffer(buf, { expectedFlagsHash: pack.meta.flagsHash });
    if (!v.ok) throw new Error(`${b.fqbn}: verify failed: ${v.errors.join('; ')}`);
    fs.writeFileSync(packPath, buf);
    b.corePack.sha256 = sha256(buf);
    b.corePack.bytes = buf.length;
    dirtyRegistry = true;
    console.log(`${b.fqbn}: weakened ${weakened} duplicate globals; pack ${buf.length} B sha=${b.corePack.sha256.slice(0, 12)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
if (dirtyRegistry) fs.writeFileSync(regPath, JSON.stringify(reg, null, 2) + '\n');
console.log('done; then: bump-esp32-pruned-from.mjs && build-manifests.mjs && build-family-layers.mjs --esp32-pruned --write --write-manifests && build-manifests.mjs');
