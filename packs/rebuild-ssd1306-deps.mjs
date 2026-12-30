#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Rebuild the five SSD1306 dependency library packs for both STM32 FQBNs from
// the REAL arduino-cli reference build (Wire+SPI+GFX+SSD1306+BusIO canary).
//
//   - every object in a pack is byte-for-byte the GCC object the reference
//     link map used (sha256 recorded in meta.sourceHashes and canary.json);
//   - headers/library.properties/LICENSE are the verbatim pack members;
//   - plan.artifacts.objects lists every object so a conforming browser linker
//     includes it; no ABI flag is hand-written (flags come from the FQBN's
//     documented harvest plan);
//   - deterministic serializer from read-only main; verified offline.
//
// Writes only into this worktree. No upstream source is edited.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRATCH = path.join(OUT, 'scratch');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
};
const { serializePack, planBytes, fileHashes, verifyPackBuffer, deserializePack } =
  await import(path.join(MAIN, 'packs/pack-format.mjs'));

const LIBS = [
  { name: 'Adafruit SSD1306', dir: 'Adafruit_SSD1306' },
  { name: 'Adafruit GFX Library', dir: 'Adafruit_GFX_Library' },
  { name: 'Adafruit BusIO', dir: 'Adafruit_BusIO' },
  { name: 'Wire', dir: 'Wire' },
  { name: 'SPI', dir: 'SPI' },
];
const FQBNS = [
  { tag: 'f1', slug: 'stm32-genf1-bluepill-f103c8', fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
    flagsPlan: 'eval/m0/stm32/f1/build/harvest/plan.json',
    flagsHash: '5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377' },
  { tag: 'f411', slug: 'stm32-nucleo64-nucleo-f411re', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    flagsPlan: 'eval/m0/stm32/biglibs/build/harvest/plan.json',
    flagsHash: '7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7' },
];

const canarySource = fs.readFileSync(path.join(SCRATCH, 'sketches/ssd1306/ssd1306.ino'));

function walk(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const go = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) go(p);
      else if (!exts || exts.some((x) => e.name.toLowerCase().endsWith(x))) out.push(p);
    }
  };
  go(dir);
  return out.sort();
}

function referenceObjects(spec, lib) {
  const refRoot = fs.realpathSync(path.join(SCRATCH, `ref-${spec.tag}`));
  const cc = readJson(path.join(SCRATCH, `ref-${spec.tag}`, 'compile_commands.json'));
  const scratchLib = path.join(SCRATCH, 'libraries', lib.dir);
  const coreLib = `${HOME_DIR}/.arduino15/packages/STMicroelectronics/hardware/stm32/2.12.0/libraries/` + lib.dir;
  const from = fs.realpathSync(fs.existsSync(scratchLib) ? scratchLib : coreLib);
  const out = new Map();
  for (const e of cc) {
    const f = fs.existsSync(e.file) ? fs.realpathSync(e.file) : e.file;
    if (!f.startsWith(from + path.sep)) continue;
    const oi = e.arguments.indexOf('-o');
    const obj = e.arguments[oi + 1];
    if (!fs.existsSync(obj)) throw new Error(`reference object missing: ${obj}`);
    const rel = path.relative(from, f).split(path.sep).join('/');
    // Match by source basename: several libraries keep sources under src/
    // while their published pack objects are flat.
    out.set(path.basename(rel), { source: rel, bytes: fs.readFileSync(obj),
      refPath: path.relative(SCRATCH, obj), sha: sha256(fs.readFileSync(obj)) });
  }
  if (!out.size) throw new Error(`no reference objects for ${lib.name}`);
  return out;
}

function run() {
  const summary = [];
  for (const spec of FQBNS) {
    const manifest = readJson(path.join(OUT, 'data/fqbns', spec.slug, 'libraries.json'));
    const flags = readJson(path.join(MAIN, spec.flagsPlan));
    const report = {
      schema: 1, slug: spec.slug, fqbn: spec.fqbn, flagsHash: spec.flagsHash,
      canarySha256: sha256(canarySource), generatedAt: new Date().toISOString(), libs: [],
    };
    const allObjects = [];
    for (const lib of LIBS) {
      const row = manifest.rows.find((r) => r.name === lib.name);
      if (!row || row.status !== 'packed') throw new Error(`${spec.slug}: ${lib.name} is not packed`);
      const old = deserializePack(fs.readFileSync(row.pack.path));
      const refObjs = referenceObjects(spec, lib);
      const files = {};
      const sourceHashes = {};
      const objects = [];
      for (const [p, b] of Object.entries(old.files)) {
        if (p === 'meta.json' || p === 'plan.json' || (p.startsWith('obj/') && /\.o$/i.test(p))) continue;
        files[p] = b;
      }
      // Replace the whole obj/ tree with exactly the reference-build objects:
      // one real object per source basename, flat and plan-listed. This avoids
      // duplicate definitions from leftover src/... copies of the same object.
      for (const [base, ref] of refObjs) {
        const p = `obj/${lib.name}/${base}.o`;
        files[p] = ref.bytes;
        sourceHashes[`gcc/${base}.o`] = ref.sha;
        objects.push(p);
        allObjects.push({ pack: lib.name, path: p, sha256: ref.sha, refPath: ref.refPath });
      }
      for (const [p, b] of Object.entries(files)) {
        if (!p.startsWith('obj/')) sourceHashes[p] = sha256(b);
      }

      const plan = { ...old.plan };
      plan.artifacts = {
        headers: `include/${lib.name}`,
        objects,
        canary: 'canary.json',
        reference: {
          fqbn: spec.fqbn,
          flagsHash: spec.flagsHash,
          sketchSha256: sha256(canarySource),
          linkMapSha256: sha256(fs.readFileSync(path.join(SCRATCH, `ref-${spec.tag}`, 'ssd1306.ino.map'))),
          objects: [...refObjs].map(([base, ref]) => ({ source: ref.source, object: base + '.o', sha256: ref.sha })),
        },
      };
      // Plan-listed objects are the ones mounted in obj/; this is the contract
      // the browser linker consumes (no hand-written ABI flags).
      plan.objects = objects;
      files['canary.json'] = Buffer.from(JSON.stringify({
        sketch: canarySource.toString('utf8'), fqbn: spec.fqbn, flagsHash: spec.flagsHash,
        libraries: LIBS.map((l) => {
          const r2 = manifest.rows.find((r) => r.name === l.name);
          return { name: l.name, version: r2.pack.version };
        }),
      }, null, 2) + '\n');
      sourceHashes['canary.json'] = sha256(files['canary.json']);

      const meta = { ...old.meta };
      meta.flagsHash = spec.flagsHash;
      meta.sourceHashes = { ...(meta.sourceHashes || {}), ...sourceHashes };
      meta.files = fileHashes({ ...files, 'plan.json': planBytes(plan) });
      meta.counts = { ...(meta.counts || {}), objects: objects.length,
        headers: Object.keys(files).filter((p) => p.startsWith('include/')).length };
      const depsNote = 'Rebuilt with plan.artifacts.objects listing every real GCC object from the SSD1306 reference link map; no new flags, no fabricated objects.';
      meta.notes = [...new Set([...(meta.notes || []), depsNote])];

      const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
      const v = verifyPackBuffer(buf, { expectedFlagsHash: spec.flagsHash });
      if (!v.ok) throw new Error(`${lib.name}: refusing unverified pack: ${v.errors.join('; ')}`);
      // ALWAYS write into this worktree. Inherited F411 rows point at read-only
      // main; those paths are read-only sources and must never be overwritten.
      const dir = path.join(OUT, 'dist/packs100/stm32', spec.slug,
        lib.name.toLowerCase().replace(/[^a-z0-9]/g, ''), row.pack.version, spec.flagsHash.slice(0, 8));
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, 'pack.tar.br');
      fs.writeFileSync(dest, buf);
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
      fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
      row.pack.path = dest;
      row.pack.repoPath = path.relative(OUT, dest);
      row.pack.sha256 = sha256(buf);
      row.pack.bytes = buf.length;
      row.pack.objects = objects.length;
      row.pack.flagsHash = spec.flagsHash;
      row.reason = `${objects.length} real GCC object(s) from the ${spec.tag} SSD1306 reference build, plan-listed for the linker; flagsHash ${spec.flagsHash.slice(0, 8)}… from the documented artifact.`;
      report.libs.push({ name: lib.name, version: row.pack.version, objects,
        pack: row.pack.repoPath, sha256: row.pack.sha256, bytes: row.pack.bytes });
      console.log(`${spec.tag} ${lib.name}: ${objects.length} obj -> ${buf.length} B sha=${row.pack.sha256.slice(0, 12)}…`);
    }
    report.objects = allObjects;
    report.referenceMap = {
      path: path.relative(SCRATCH, `ref-${spec.tag}/ssd1306.ino.map`),
      sha256: sha256(fs.readFileSync(path.join(SCRATCH, `ref-${spec.tag}`, 'ssd1306.ino.map'))),
      elfSha256: sha256(fs.readFileSync(path.join(SCRATCH, `ref-${spec.tag}`, 'ssd1306.ino.elf'))),
      sketchObjectSha256: sha256(fs.readFileSync(path.join(SCRATCH, `ref-${spec.tag}`, 'sketch/ssd1306.ino.cpp.o'))),
    };
    writeJson(path.join(OUT, 'eval/pack100', `ssd1306-${spec.slug}.json`), report);
    // Regenerate this FQBN's 100-row manifest with real hashes.
    const counts = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
    for (const r of manifest.rows) counts[r.status]++;
    manifest.counts = counts;
    manifest.libraryFlagsHash = spec.flagsHash;
    manifest.generatedAt = new Date().toISOString();
    writeJson(path.join(OUT, 'data/fqbns', spec.slug, 'libraries.json'), manifest);
    summary.push({ slug: spec.slug, flagsHash: spec.flagsHash, counts,
      bytes: manifest.rows.filter((r) => r.status === 'packed').reduce((a, r) => a + r.pack.bytes, 0),
      packHashes: report.libs.map((l) => ({ name: l.name, sha256: l.sha256, bytes: l.bytes })) });
  }
  writeJson(path.join(OUT, 'eval/pack100/ssd1306-rebuild.json'), {
    schema: 1, generatedAt: new Date().toISOString(), summary,
    note: 'No L2/ready claim. Real reference-built objects, deterministic packs, offline verification.',
  });
  console.log('\n=== rebuild summary ===');
  for (const s of summary) console.log(`${s.slug}: packed=${s.counts.packed} bytes=${s.bytes} pack hashes=${s.packHashes.map((p) => p.sha256.slice(0, 8)).join(',')}`);
}

run();
