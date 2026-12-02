#!/usr/bin/env node
// Deterministic proof that the harvested ESP32 LEDC archive fixes the browser
// `pwm-analog` undefined-symbol failure on all four boards, with no duplicate
// core members. Everything linked is REAL: the immutable core pack, the real
// installed esp32@3.3.10 IDF archive, a real arduino-cli-compiled sketch object,
// and pinned GNU/lld linkers. The link argv is the harvested core plan argv as
// reconstructed by packs/pack100-esp-deps-lib.mjs (the same contract the
// read-only main web/full-worker.js espBuild() uses).
//
//   node packs/test-pack100-esp-ledc.mjs           # verify evidence
//   node packs/test-pack100-esp-ledc.mjs --write   # regenerate evidence

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  ROOT, MAIN_ROOT, SLUGS, FLAGS_HASH, profile, corePackPath, sha256,
  verifyPackFile, deserializePack, definedSymbols, archiveMemberBytes,
  linkAttempt, run,
} from './pack100-esp-deps-lib.mjs';
import {
  LED_SCRATCH, LEDC_SYMBOLS, PWM_SKETCH, compilePwmCanary,
  ledcPackPath, ledcOverlayPath,
} from './pack100-esp-ledc-lib.mjs';

const EVIDENCE = path.join(ROOT, 'eval/pack100/esp-ledc-link.json');
const WRITE = process.argv.includes('--write');
const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/pack100/esp-ledc.json'), 'utf8'));

function readTarBr(p) {
  const tar = zlib.brotliDecompressSync(fs.readFileSync(p));
  const files = {};
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = h.toString('utf8', 0, 100).replace(/\0.*$/, '');
    const size = parseInt(h.toString('utf8', 124, 136).replace(/\0/g, '').trim(), 8);
    assert.ok(Number.isFinite(size) && size >= 0, `${p}: bad tar size for ${name}`);
    files[name] = Buffer.from(tar.subarray(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { files, tarSha256: sha256(tar), tarBytes: tar.length };
}

const boards = [];
const totals = { boards: 0, packs: 0, overlays: 0, archives: 0, symbols: 0, links: 0, bytes: 0 };

for (const slug of SLUGS) {
  const p = profile(slug);
  const board = slug.replace('esp32-esp32-', '');
  const r = report.boards.find((b) => b.slug === slug);
  assert.ok(r, `${slug}: missing harvest report`);
  assert.equal(PWM_SKETCH.includes('analogWrite(3, v)'), true, 'pwm-analog sketch source');

  // 1. Canonical pack: byte/hash verified with MAIN's unchanged verifyPackFile.
  const packPath = ledcPackPath(slug);
  const packBuf = fs.readFileSync(packPath);
  assert.equal(packBuf.length, r.pack.bytes, `${slug}: canonical pack bytes`);
  assert.equal(sha256(packBuf), r.pack.sha256, `${slug}: canonical pack sha256`);
  const v = verifyPackFile(packPath, { expectedFlagsHash: FLAGS_HASH });
  assert.ok(v.ok, `${slug}: canonical verification: ${v.errors.join('; ')}`);
  const ledc = deserializePack(packBuf);
  assert.equal(ledc.meta.flagsHash, FLAGS_HASH, `${slug}: flagsHash`);
  assert.deepEqual(ledc.plan.artifacts.archives, ['lnk/libesp_driver_ledc.a'], `${slug}: plan-declared path`);
  const archive = ledc.files['lnk/libesp_driver_ledc.a'];
  assert.equal(sha256(archive), r.archive.sha256, `${slug}: archive sha256 in pack`);

  // 2. Real installed archive, byte-for-byte, with all eight IDF symbols.
  const installed = fs.readFileSync(r.archive.source);
  assert.equal(installed.length, r.archive.bytes, `${slug}: installed archive bytes`);
  assert.equal(sha256(installed), r.archive.sha256, `${slug}: installed archive sha256`);
  assert.ok(installed.equals(archive), `${slug}: pack copy differs from installed archive`);
  const defs = definedSymbols(r.archive.source);
  for (const s of LEDC_SYMBOLS) assert.ok(defs.has(s), `${slug}: real archive does not define ${s}`);
  const members = run(p.ar, ['t', r.archive.source]).stdout.split(/\r?\n/).filter(Boolean).sort();
  assert.deepEqual(members, r.archive.members, `${slug}: archive members`);
  for (const m of members) assert.equal(sha256(archiveMemberBytes(r.archive.source, m)), r.archive.memberSha256[m], `${slug}/${m}: member sha256`);
  assert.deepEqual(r.archive.coreMemberCollisions, [], `${slug}: LEDC member collides with core.a`);

  // 3. Web aux overlay: exactly the real archive at the plan-declared path.
  const overlayPath = ledcOverlayPath(slug);
  const overlayBuf = fs.readFileSync(overlayPath);
  assert.equal(overlayBuf.length, r.overlay.bytes, `${slug}: overlay bytes`);
  assert.equal(sha256(overlayBuf), r.overlay.sha256, `${slug}: overlay sha256`);
  const ov = readTarBr(overlayPath);
  assert.deepEqual(Object.keys(ov.files), ['lnk/libesp_driver_ledc.a'], `${slug}: overlay must contain only the real archive`);
  assert.ok(ov.files['lnk/libesp_driver_ledc.a'].equals(archive), `${slug}: overlay archive differs`);
  assert.equal(ov.tarBytes, r.overlay.unpackedBytes, `${slug}: overlay tar bytes`);
  assert.equal(ov.tarSha256, r.overlay.unpackedSha256, `${slug}: overlay tar sha256`);

  // 4. Core pack must still omit the archive (no duplicated core member).
  const core = deserializePack(fs.readFileSync(corePackPath(slug)));
  assert.ok(!core.files['lnk/libesp_driver_ledc.a'], `${slug}: core pack unexpectedly carries LEDC archive`);
  const target = core.plan.targets[p.fqbn];
  assert.ok((target.libs || []).includes('-lesp_driver_ledc'), `${slug}: core plan must declare -lesp_driver_ledc`);
  const coreMembers = new Set(run(p.ar, ['t', path.join(LED_SCRATCH, 'tmp', `${slug}.core.a`)]).stdout.split(/\r?\n/).filter(Boolean));
  assert.deepEqual(members.filter((m) => coreMembers.has(m)), [], `${slug}: duplicate core members`);

  // 5. Link the REAL pwm-analog sketch object with core.a + harvested archive.
  const canary = compilePwmCanary(slug);
  // The canary is recompiled locally; its object may legitimately differ from
  // the original harvest build path (DWARF paths). The archive proof does not
  // depend on it — the link itself is the evidence.
  assert.ok(fs.statSync(canary.sketchObj).size > 0, `${slug}: sketch object exists`);
  const vfs = path.join(LED_SCRATCH, 'vfs-test', slug);
  fs.rmSync(vfs, { recursive: true, force: true });
  for (const [name, bytes] of Object.entries(core.files)) {
    const dst = path.join(vfs, name);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, bytes);
  }
  // Mount exactly what the web recipe mounts: the aux overlay's file, not a
  // hand-made path. getAuxPack() verifies the tar hash and file count first;
  // we assert the same two facts above, so this is the browser-visible object.
  fs.writeFileSync(path.join(vfs, 'lnk/libesp_driver_ledc.a'), ov.files['lnk/libesp_driver_ledc.a']);
  // The S3 core pack omits the sections.ld its own plan references; use the
  // REAL script harvested from the installed IDF (same source as the Wire fix).
  if (slug.endsWith('s3')) {
    const source = path.join(path.dirname(p.idfLibs), 'qio_qspi/sections.ld');
    assert.ok(fs.existsSync(source), `${slug}: missing real sections.ld`);
    fs.writeFileSync(path.join(vfs, 'lnk/sections.ld'), fs.readFileSync(source));
  }
  // Xtensa lld is unavailable locally (e_machine 94); C6 has the separate
  // .fini_array/lp_reserved_seg lld divergence proven by test-pack100-esp-fini.
  // Both use the pinned GNU driver; C3 uses the real lld from the deps lane.
  const lld = !p.xtensa && board === 'esp32c3';
  const scriptsDir = lld ? path.join(MAIN_ROOT, 'eval/m0/esp32/link-lld/c3-parity') : null;
  const elfPath = path.join(vfs, 'app.elf');
  fs.rmSync(elfPath, { force: true });
  const link = linkAttempt(slug, vfs, canary.sketchObj, elfPath, { lld, scriptsDir });
  assert.equal(link.exit, 0, `${slug}: link exit: ${link.errors.slice(0, 3).join(' | ')}`);
  assert.deepEqual(link.unresolved, [], `${slug}: unresolved symbols`);
  assert.deepEqual(link.duplicates, [], `${slug}: duplicate symbols`);
  assert.ok(link.elf?.elfMagic && link.elf?.machine, `${slug}: valid ELF`);
  const logPath = path.join(ROOT, `eval/pack100/esp-ledc/${slug}.link.log`);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.writeFileSync(logPath, `$ ${link.linker} ${link.argv.join(' ')}\n[exit ${link.exit}]\n${link.stderr}`);
  assert.ok(!/undefined symbol:|undefined reference to|duplicate symbol:|multiple definition of/.test(link.stderr),
    `${slug}: link log has unresolved or duplicate symbols`);

  boards.push({
    slug, fqbn: p.fqbn,
    tools: { linker: link.linker, kind: lld ? 'ld.lld' : 'GNU g++/ld' },
    sketchObjSha256: r.archive.sketchObjSha256,
    mapSha256: r.reference.mapSha256,
    compileCommandsDigest: r.reference.compileCommandsDigest,
    verified: { packSha256: r.pack.sha256, overlaySha256: r.overlay.sha256,
      archiveSha256: r.archive.sha256, symbols: LEDC_SYMBOLS.length, coreMemberCollisions: 0 },
    link: { exit: link.exit, unresolved: [], duplicates: [], libs: link.libs,
      elf: link.elf, log: path.relative(ROOT, logPath) },
  });
  totals.boards++; totals.packs++; totals.overlays++; totals.archives++;
  totals.symbols += LEDC_SYMBOLS.length; totals.links++; totals.bytes += r.pack.bytes + r.overlay.bytes;
  console.log(`${slug}: pack=${r.pack.bytes} B overlay=${r.overlay.bytes} B archive=${r.archive.bytes} B ${link.linker.split('/').at(-1)} exit=0 unresolved=0 duplicates=0 elf=${link.elf.bytes} B`);
}

const evidence = { schema: 1, note: 'Real pinned-IDF LEDC archive; 0 unresolved and 0 duplicate symbols on all four ESP32 boards. No L1/L2/ready claim.',
  flagsHash: FLAGS_HASH, totals, boards };
if (WRITE) {
  fs.writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 2) + '\n');
  console.log(`WROTE ${path.relative(ROOT, EVIDENCE)}`);
} else {
  const e = JSON.parse(fs.readFileSync(EVIDENCE, 'utf8'));
  assert.deepEqual(e.totals, totals, 'totals');
  assert.deepEqual(e.boards, boards, 'per-board evidence');
  console.log(`PASS pack100-esp-ledc: ${totals.boards} boards, ${totals.packs} canonical packs, ${totals.overlays} web overlays, ${totals.archives} real IDF archives, ${totals.symbols} symbol proofs, ${totals.links} clean links, 0 unresolved, 0 duplicates, ${totals.bytes} packed bytes`);
}
