#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Board-extra gate: real verified packs (or a NAMED blocker), honest 100-row
// library manifests, no absolute host paths in any plan, and L1 evidence files
// present only when the build was actually measured. No browser, no L2, no ready.
//   node packs/test-board-extra.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = process.env.WASM_MAIN_ROOT || `${HOME_DIR}/Pictures/wasm-compiler`;
const LOCAL_FORMAT = path.join(ROOT, 'packs/pack-format.mjs');
const MAIN_FORMAT = path.join(MAIN, 'packs/pack-format.mjs');
const { deserializePack, verifyPackFile } = await import(LOCAL_FORMAT);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail: detail || null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};
const ABS_RE = /\/(home|tmp|root)\/|arduino15|wasm-worktrees/;
const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];

check('canonical serializer is the verbatim main copy',
  sha(fs.readFileSync(LOCAL_FORMAT)) === sha(fs.readFileSync(MAIN_FORMAT)));

const registry = read(path.join(ROOT, 'data/fqbns-extra.json'));
check('registry schema/count consistent',
  registry.schema === 1 && registry.fqbnCount === registry.fqbns.length &&
  registry.totalLibraryRows === registry.fqbns.length * 100 && registry.totalPackedRows === 0);

const top = read(path.join(MAIN, 'data/top-100-libraries.json'));
const names = top.libraries.map(l => l.name);
check('canonical top-100 order read from read-only main', names.length === 100 && new Set(names).size === 100);

// Import the lane-local families descriptor: it must expose only L1 / ready=false.
const fam = await import(path.join(ROOT, 'packs/families-board-extra.mjs'));
check('families descriptor exposes exactly the three L1-only profiles',
  Object.keys(fam.FQBN_PROFILES).length === 3 &&
  Object.values(fam.FQBN_PROFILES).every(p => p.ready === false && p.l2Claim === false && p.l1Verdict === 'L1-build pass'));
check('unharvested FQBNs get a named skip, never inferred flags',
  /BOARD-EXTRA-FQBN-NOT-HARVESTED/.test(fam.fqbnReason('stm32', 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8')));

let verifiedPacks = 0, measuredL1 = 0, namedBlockers = 0, manifestRows = 0;
const fqbnsSeen = new Set();
for (const entry of registry.fqbns) {
  const id = entry.fqbn;
  fqbnsSeen.add(id);
  const slug = entry.slug;
  // Seam names are short keys, not slugs; resolve through the descriptor report paths.
  const profile = fam.FQBN_PROFILES[id];
  const seamPath = profile?.l1Evidence ? path.join(ROOT, profile.l1Evidence) : null;
  check(`${slug}: descriptor profile exists`, !!profile);
  const seamRel = profile?.l1Evidence;
  const seam = seamRel ? read(path.join(ROOT, seamRel)) : null;
  const l1Measured = seam?.l1 === true && seam?.verdict === 'L1-build pass';
  if (!l1Measured) {
    namedBlockers++;
    check(`${slug}: blocked board names an exact reason`,
      typeof seam?.error === 'string' && seam.error.length > 20 && seam.ready === false && seam.l2Claim === false);
  }

  // 1. Real verified pack, or an explicitly named blocker string in the registry.
  if (entry.corePack) {
    const packFile = path.join(ROOT, entry.corePack.repoPath);
    check(`${slug}: pack file exists`, fs.existsSync(packFile), entry.corePack.repoPath);
    if (fs.existsSync(packFile)) {
      const buf = fs.readFileSync(packFile);
      check(`${slug}: pack bytes/sha256 recomputed`, buf.length === entry.corePack.bytes && sha(buf) === entry.corePack.sha256);
      const v = verifyPackFile(packFile, { expectedFlagsHash: entry.corePack.flagsHash });
      check(`${slug}: canonical offline pack verification`, v.ok && v.stats.flagsHash === entry.corePack.flagsHash,
        `files=${v.stats.files} bytes=${v.stats.bytes}`);
      if (v.ok) verifiedPacks++;
      const { plan, meta } = deserializePack(buf);
      check(`${slug}: plan/meta carry no absolute host paths`,
        !ABS_RE.test(JSON.stringify(plan)) && !ABS_RE.test(JSON.stringify(meta)));
      check(`${slug}: plan flagsHash matches the registry`, plan.flagsHash === entry.corePack.flagsHash &&
        meta.flagsHash === entry.corePack.flagsHash);
      check(`${slug}: L1 seam flagsHash matches pack (no collision)`,
        !!profile && profile.flagsHash === entry.corePack.flagsHash && seam?.flags?.flagsHash === entry.corePack.flagsHash);
      // Harvested plan (CI side) must be path-free too.
      const harPaths = [path.join(ROOT, 'eval/m0/board-extra/attiny85/build/harvest/plan.json'),
        path.join(ROOT, 'eval/m0/board-extra/f401/build/harvest/plan.json'),
        path.join(ROOT, 'eval/m0/board-extra/f429/build/harvest/plan.json')];
      check(`${slug}: harvested plan.json files carry no absolute paths`,
        harPaths.filter(p => fs.existsSync(p)).every(p => !ABS_RE.test(fs.readFileSync(p, 'utf8'))) &&
        harPaths.some(p => fs.existsSync(p)));
    }
  } else {
    check(`${slug}: missing pack has a named blocker`,
      typeof entry.noCorePackReason === 'string' && entry.noCorePackReason.length > 30,
      entry.noCorePackReason);
  }

  // 2. L1 evidence exists only when it was actually measured.
  if (l1Measured) {
    measuredL1++;
    const cand = seam.candidate?.elf;
    check(`${slug}: measured L1 has a real candidate ELF with matching sha`,
      !!cand && fs.existsSync(cand) && sha(fs.readFileSync(cand)) === seam.candidate.sha256);
    check(`${slug}: measured L1 has a real reference ELF with matching sha`,
      !!seam.reference?.elf && fs.existsSync(seam.reference.elf) &&
      sha(fs.readFileSync(seam.reference.elf)) === seam.reference.sha256);
    const logsDir = path.isAbsolute(seam.artifacts.logsDir)
      ? seam.artifacts.logsDir : path.join(ROOT, seam.artifacts.logsDir);
    check(`${slug}: clang/lld logs from the measured run exist`,
      fs.existsSync(path.join(logsDir, 'clang-compile.log')) &&
      fs.existsSync(path.join(logsDir, 'lld-link.log')));
    check(`${slug}: L1 gates pass inside the §9.3 bands`,
      seam.l1 === true && seam.unresolved.count === 0 && seam.gates.zeroHardUnresolved &&
      seam.gates.clangCompiled && seam.gates.lldLinked &&
      seam.deltas.textPct >= -10 && seam.deltas.textPct <= 25 &&
      seam.deltas.ramPct >= -10 && seam.deltas.ramPct <= 10 &&
      entry.l1?.verdict === seam.verdict && entry.l1?.l2Claim === false);
  } else {
    check(`${slug}: blocked seam claims no ELF/deltas/L2`,
      seam?.deltas === undefined && seam?.candidate === undefined && seam?.l2Claim === false &&
      !seamPath || !fs.existsSync(seamPath.replace('-seam.json', '/build/candidate/app.elf')));
  }

  // 3. Exactly 100 honest library rows in canonical order.
  const manPath = path.join(ROOT, entry.libraryManifest);
  check(`${slug}: library manifest exists`, fs.existsSync(manPath));
  if (fs.existsSync(manPath)) {
    const m = read(manPath);
    const rows = m.rows || [];
    manifestRows += rows.length;
    check(`${slug}: exactly 100 rows, ranks 1..100, canonical order`,
      m.schema === 1 && m.count === 100 && rows.length === 100 &&
      rows.every((r, i) => r.rank === i + 1 && r.name === names[i]));
    const counts = Object.fromEntries(STATUSES.map(s => [s, rows.filter(r => r.status === s).length]));
    check(`${slug}: statuses honest, counts match, no fabricated packs`,
      rows.every(r => STATUSES.includes(r.status)) &&
      STATUSES.every(s => m.counts[s] === counts[s]) && counts.packed === 0 &&
      rows.every(r => r.pack === null && !r.sha256 && !r.bytes && !r.flagsHash) &&
      rows.every(r => typeof r.reason === 'string' && r.reason.length > 20));
    check(`${slug}: registry counts match manifest`,
      STATUSES.every(s => entry.libraryManifestCounts[s] === counts[s]));
  }
}
check('all three FQBNs were checked exactly once', fqbnsSeen.size === 3 && registry.fqbnCount === 3);

// 4. No stray L2/ready=true evidence in this lane's eval tree.
const evalDir = path.join(ROOT, 'eval/m0/board-extra');
const jsonFiles = fs.readdirSync(evalDir).filter(n => n.endsWith('.json'));
check('no L2 or ready=true evidence file in the board-extra eval tree',
  jsonFiles.every(n => { const d = read(path.join(evalDir, n)); return d.ready === false && d.l2Claim === false; }),
  jsonFiles.join(', '));

const failed = results.filter(r => !r.ok).length;
const out = {
  schema: 1, cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass',
  totals: { measuredL1, verifiedPacks, namedBlockers, manifestRows, fqbnCount: registry.fqbnCount },
  note: 'Local build-evidence gate only: no browser, no L2, no ready claim.',
  results,
};
fs.mkdirSync(path.join(ROOT, 'eval'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'eval/board-extra-test.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`\n${out.passed}/${out.cases} cases passed; ${JSON.stringify(out.totals)}`);
process.exit(failed ? 1 : 0);
