#!/usr/bin/env node
// Prove the ESP32 Wire dependency additions are REAL: every added archive and
// core archive member is re-read from the installed/core pack and compared by
// sha256/bytes to the pack copy, and the Wire link has 0 unresolved symbols.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  ROOT, SCRATCH, SLUGS, FLAGS_HASH, profile, corePackPath, wirePackPath,
  sha256, verifyPackFile, deserializePack, archiveMemberBytes,
} from './pack100-esp-deps-lib.mjs';

const deps = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/pack100/esp-deps.json'), 'utf8'));
const links = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/pack100/esp-deps-link.json'), 'utf8'));
const totals = { boards: 0, packs: 0, archives: 0, coreMembers: 0, scripts: 0, links: 0, bytes: 0 };

for (const slug of SLUGS) {
  const p = profile(slug);
  const b = deps.boards.find((x) => x.slug === slug);
  assert.ok(b, `${slug}: missing deps report`);
  const packPath = wirePackPath(slug);
  const buf = fs.readFileSync(packPath);
  assert.equal(buf.length, b.pack.bytes, `${slug}: pack bytes`);
  assert.equal(sha256(buf), b.pack.sha256, `${slug}: pack sha256`);
  const v = verifyPackFile(packPath, { expectedFlagsHash: FLAGS_HASH });
  assert.ok(v.ok, `${slug}: canonical verification: ${v.errors.join('; ')}`);
  const { meta, plan, files } = deserializePack(buf);
  assert.equal(meta.flagsHash, FLAGS_HASH, `${slug}: flagsHash`);
  assert.ok(plan.dependencies, `${slug}: harvest evidence in plan`);

  // Dependencies come from the real canary's GNU ld map / harvested link argv.
  const core = deserializePack(fs.readFileSync(corePackPath(slug)));
  const target = core.plan.targets[p.fqbn];
  for (const a of plan.dependencies.archives) {
    const source = fs.readFileSync(a.source);
    assert.equal(source.length, a.bytes, `${slug}/${a.name}: installed archive bytes`);
    assert.equal(sha256(source), a.sha256, `${slug}/${a.name}: installed archive sha256`);
    assert.ok(target.libs.includes(`-l${path.basename(a.source, '.a').slice(3)}`), `${slug}/${a.name}: present in harvested link argv`);
    const inPack = files[`lnk/${a.name}`];
    assert.ok(inPack && Buffer.from(inPack).equals(source), `${slug}/${a.name}: pack copy differs from installed archive`);
    totals.archives++;
  }
  // Source archive is the real obj/core.a of this board's immutable core pack.
  const coreA = path.join(SCRATCH, 'tmp', `verify-${slug}.core.a`);
  fs.mkdirSync(path.dirname(coreA), { recursive: true });
  fs.writeFileSync(coreA, core.files['obj/core.a']);
  const coreMemberList = new Set(spawnSync(p.ar, ['t', coreA], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .stdout.split(/\r?\n/).filter(Boolean));
  const wireObjects = Object.keys(files).filter((k) => k.startsWith('obj/Wire/') && k.endsWith('.o'))
    .map((k) => k.slice('obj/Wire/'.length));
  const collisions = wireObjects.filter((name) => name !== 'Wire.cpp.o' && coreMemberList.has(name));
  assert.deepEqual(collisions, [], `${slug}: Wire pack duplicates core.a members: ${collisions.join(', ')}`);
  assert.deepEqual(plan.artifacts.coreMembers || [], [], `${slug}: plan must not claim core members`);
  assert.deepEqual(plan.dependencies.coreMembers || [], [], `${slug}: dependencies must not claim core members`);
  for (const m of plan.dependencies.coreMembers) {
    const raw = archiveMemberBytes(coreA, m.member);
    assert.equal(sha256(raw), m.sourceSha256, `${slug}/${m.member}: source archive member sha256`);
    const stripped = path.join(SCRATCH, 'tmp', `verify-${slug}.${m.member}`);
    fs.writeFileSync(stripped, raw);
    const s = spawnSync('/usr/bin/llvm-objcopy', ['--strip-debug', stripped, stripped + '.stripped'], { encoding: 'utf8' });
    assert.equal(s.status, 0, `${slug}/${m.member}: strip failed`);
    const strippedBytes = fs.readFileSync(stripped + '.stripped');
    assert.equal(strippedBytes.length, m.bytes, `${slug}/${m.member}: stripped bytes`);
    assert.equal(sha256(strippedBytes), m.sha256, `${slug}/${m.member}: stripped sha256`);
    const inPack = files[`obj/Wire/${m.member}`];
    assert.ok(inPack && Buffer.from(inPack).equals(strippedBytes), `${slug}/${m.member}: pack object differs`);
    totals.coreMembers++;
  }
  for (const s of plan.dependencies.linkerScripts) {
    const source = fs.readFileSync(s.source);
    assert.equal(source.length, s.bytes, `${slug}/${s.name}: script bytes`);
    assert.equal(sha256(source), s.sha256, `${slug}/${s.name}: script sha256`);
    const inPack = files[`lnk/${s.name}`];
    assert.ok(inPack && Buffer.from(inPack).equals(source), `${slug}/${s.name}: pack script differs`);
    totals.scripts++;
  }

  // The manifest row must point at this very file (no fabricated hash).
  const mf = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns', slug, 'libraries.json'), 'utf8'));
  const row = mf.rows.find((r) => r.name === 'Wire');
  assert.equal(row.status, 'packed', `${slug}: Wire row packed`);
  assert.equal(row.pack.sha256, b.pack.sha256, `${slug}: manifest sha256`);
  assert.equal(row.pack.bytes, b.pack.bytes, `${slug}: manifest bytes`);
  assert.equal(path.resolve(ROOT, row.pack.repoPath), packPath, `${slug}: manifest repoPath`);

  // Link evidence: real ELF, zero unresolved.
  const l = links.boards.find((x) => x.slug === slug);
  assert.ok(l, `${slug}: missing link evidence`);
  assert.equal(l.exit, 0, `${slug}: link exit`);
  assert.deepEqual(l.unresolved, [], `${slug}: unresolved symbols`);
  assert.deepEqual(l.duplicates || [], [], `${slug}: duplicate symbols`);
  assert.ok(l.elf?.elfMagic && l.elf?.machine, `${slug}: valid ELF`);
  const log = fs.readFileSync(path.join(ROOT, l.log), 'utf8');
  assert.ok(!/undefined symbol:|undefined reference to|duplicate symbol:|multiple definition of/.test(log), `${slug}: link log has unresolved or duplicate symbols`);
  totals.links++;
  totals.boards++;
  totals.packs++;
  totals.bytes += b.pack.bytes;
  console.log(`${slug}: pack=${b.pack.bytes} B sha=${b.pack.sha256.slice(0, 12)}… archives=${plan.dependencies.archives.length} members=${plan.dependencies.coreMembers.length} link=${l.toolKind} unresolved=0`);
}
console.log(`PASS pack100-esp-deps: ${totals.boards} boards, ${totals.packs} packs, ${totals.archives} real archives, ${totals.coreMembers} real core members, ${totals.scripts} scripts, ${totals.links} clean links, ${totals.bytes} bytes`);
