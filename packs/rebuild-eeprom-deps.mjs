#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Rebuild the STM32 EEPROM library pack for F1 and F411 so the real GCC object
// that defines eeprom_write_byte / eeprom_read_byte is plan-declared and the
// browser linker actually consumes it (plan §5.3 / web/full-worker.js).
//
// The object bytes are the unmodified arduino-cli 1.5.1 / core 2.12.0 object
// harvested in eval/m0/stm32/eeprom-spi/<tag>/link-evidence.json — never
// fabricated. Headers and library.properties stay verbatim from the old pack.
// ABI flags/defines are reused from the old pack's harvested plan and checked
// against the documented flagsHash; no flag is hand-written.
//
// Writes only into THIS worktree. Main manifests/packs and upstream source are
// read-only. Deterministic serializer + offline verification from main.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
};
const { serializePack, planBytes, fileHashes, verifyPackBuffer, deserializePack, flagsHash } =
  await import(path.join(MAIN, 'packs/pack-format.mjs'));

const { SPECS, EEPROM_SPI } = await import('./harvest-eeprom-evidence.mjs');

// The old packs are read from the registry manifests (read-only main). F1's row
// points at the pack100-stm worktree, F411's at main's stm32-libs store; both
// are read-only inputs here. The rebuilt pack is always written into THIS
// worktree at the same plan-declared path shape used by the SSD1306 fix.
const OLD_PACK = {
  f1: path.join(MAIN, 'dist/packs100/stm32/stm32-genf1-bluepill-f103c8/eeprom/2.0.1/5509950b/pack.tar.br'),
  f411: path.join(MAIN, 'dist/stm32-libs/stm32/eeprom/2.0.1/7cea0993/pack.tar.br'),
};

const summary = [];
for (const spec of SPECS) {
  const oldPath = OLD_PACK[spec.tag];
  const old = deserializePack(fs.readFileSync(oldPath));
  if (old.meta.name !== 'EEPROM' || old.meta.version !== '2.0.1' || old.meta.flagsHash !== spec.flagsHash) {
    throw new Error(`${spec.tag}: old EEPROM pack identity/flagsHash drift`);
  }
  const verifiedOld = verifyPackBuffer(fs.readFileSync(oldPath), { expectedFlagsHash: spec.flagsHash });
  if (!verifiedOld.ok) throw new Error(`${spec.tag}: old pack fails verification: ${verifiedOld.errors.join('; ')}`);

  const evidence = readJson(path.join(OUT, `eval/m0/stm32/eeprom-spi/${spec.tag}/link-evidence.json`));
  const referenceObjects = evidence.referenceLibraryObjects;
  if (referenceObjects.length !== 1 || referenceObjects[0].name !== 'stm32_eeprom.c.o') {
    throw new Error(`${spec.tag}: unexpected EEPROM object set in reference build`);
  }
  const ref = referenceObjects[0];
  const objPath = Object.keys(old.files).find((p) => p.startsWith('obj/') && /\.o$/i.test(p));
  if (!objPath || path.basename(objPath) !== ref.name) {
    throw new Error(`${spec.tag}: old pack object path does not match reference object`);
  }

  // Harvested bytes, not a hand-made object. The harvest script keeps library
  // objects out of evidence/ (they come from packs), so read the real object
  // from the scratch reference build while it is available.
  const evidenceObj = path.join(OUT, `eval/m0/stm32/eeprom-spi/${spec.tag}/evidence`, ref.rel);
  const scratchObj = path.join(OUT, `scratch/eeprom-spi/${spec.tag}/build`, ref.rel);
  const objSource = fs.existsSync(evidenceObj) ? evidenceObj : scratchObj;
  if (!fs.existsSync(objSource)) throw new Error(`${spec.tag}: harvested EEPROM object missing: ${objSource}`);
  const objBytes = fs.readFileSync(objSource);
  if (sha256(objBytes) !== ref.sha256 || objBytes.length !== ref.bytes) {
    throw new Error(`${spec.tag}: harvested object hash/bytes drift`);
  }

  const files = {};
  for (const [p, b] of Object.entries(old.files)) {
    if (p === 'meta.json' || p === 'plan.json' || p === objPath) continue;
    files[p] = b;
  }
  files[objPath] = objBytes;

  // Reuse the harvested ABI plan verbatim; only the object declaration is new.
  const plan = { ...old.plan };
  if (flagsHash({ flags: plan.abiFlags || [], defines: plan.defines || [] }) !== spec.flagsHash) {
    throw new Error(`${spec.tag}: flagsHash drift from documented harvest plan`);
  }
  plan.flagsHash = spec.flagsHash;
  plan.objects = [objPath];
  plan.artifacts = {
    headers: Object.keys(files).find((p) => p.startsWith('include/'))?.split('/').slice(0, 2).join('/') || `include/EEPROM`,
    objects: [objPath],
    canary: 'canary.json',
    reference: {
      fqbn: spec.fqbn,
      flagsHash: spec.flagsHash,
      sketchSha256: sha256(Buffer.from(EEPROM_SPI)),
      compileCommandsCanonicalSha256: evidence.reference.compileCommandsCanonicalSha256,
      mapSha256: evidence.reference.mapSha256,
      elfSha256: evidence.reference.elfSha256,
      objects: [{ source: ref.source, rel: ref.rel, object: objPath, sha256: ref.sha256, bytes: ref.bytes }],
    },
  };
  files['canary.json'] = Buffer.from(JSON.stringify({
    sketch: EEPROM_SPI, fqbn: spec.fqbn, flagsHash: spec.flagsHash,
    libraries: [{ name: 'EEPROM', version: '2.0.1' }, { name: 'SPI', version: '1.1.0' }],
  }, null, 2) + '\n');

  const sourceHashes = { ...(old.meta.sourceHashes || {}) };
  sourceHashes[`gcc/${ref.name}`] = ref.sha256;
  sourceHashes['canary.json'] = sha256(files['canary.json']);
  for (const [p, b] of Object.entries(files)) if (!p.startsWith('obj/') && !(p in sourceHashes)) sourceHashes[p] = sha256(b);

  const meta = { ...old.meta };
  meta.flagsHash = spec.flagsHash;
  meta.sourceHashes = sourceHashes;
  meta.files = fileHashes({ ...files, 'plan.json': planBytes(plan) });
  meta.counts = { ...(meta.counts || {}), objects: 1,
    headers: Object.keys(files).filter((p) => p.startsWith('include/')).length };
  const note = 'EEPROM object is plan-declared (plan.objects / plan.artifacts.objects) so the browser linker consumes the real GCC object defining eeprom_write_byte/eeprom_read_byte. Object harvested from the eeprom-spi arduino-cli reference build; no flag hand-written, no fabricated object.';
  meta.notes = [...new Set([...(meta.notes || []), note])];

  const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: spec.flagsHash });
  if (!v.ok) throw new Error(`${spec.tag}: refusing unverified pack: ${v.errors.join('; ')}`);

  const dir = path.join(OUT, 'dist/packs100/stm32', spec.slug, 'eeprom', '2.0.1', spec.flagsHash.slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, 'pack.tar.br');
  fs.writeFileSync(dest, buf);
  writeJson(path.join(dir, 'meta.json'), meta);
  writeJson(path.join(dir, 'plan.json'), plan);

  const out = {
    tag: spec.tag, slug: spec.slug, fqbn: spec.fqbn, flagsHash: spec.flagsHash,
    repoPath: path.relative(OUT, dest),
    oldPack: path.relative(MAIN, oldPath),
    oldObjectSha256: sha256(old.files[objPath]),
    harvestedObjectSha256: ref.sha256,
    objectPath: objPath,
    packSha256: sha256(buf), packBytes: buf.length,
    verify: { ok: v.ok, files: v.stats.files, bytes: v.stats.bytes },
    sourceHashes: { canary: sourceHashes['canary.json'], object: ref.sha256 },
    reference: evidence.reference,
    note: 'No L2/ready claim. Real reference-built object, deterministic pack, offline verification.',
  };
  writeJson(path.join(OUT, `eval/m0/stm32/eeprom-spi/${spec.tag}/rebuild.json`), out);
  summary.push(out);
  console.log(`${spec.tag}: ${buf.length} B sha=${out.packSha256} object=${ref.sha256.slice(0, 12)}…`);
}

writeJson(path.join(OUT, 'eval/m0/stm32/eeprom-spi/rebuild.json'), {
  schema: 1, generatedAt: new Date().toISOString(), summary,
  note: 'No browser/L2/ready claim. Real objects, deterministic packs, offline verification.',
});
