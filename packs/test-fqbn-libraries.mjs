// Integrity test for the per-FQBN 100-library manifests (main-lane data).
//
// Run from the main-lane cwd so relative pack paths resolve as published:
//   cd /home/danish1075/Pictures/wasm-compiler
//   node /home/danish1075/Pictures/wasm-worktrees/fqbn-libs/packs/test-fqbn-libraries.mjs
//
// Reads data/fqbns.json + data/fqbns/*/libraries.json from the cwd (main lane),
// and writes the machine-readable result into THIS worktree's eval/ directory.
// Offline only: every packed row's real pack is re-opened, its bytes/sha256
// recomputed and its embedded meta.json/plan.json flagsHash checked.
//
// Two honest-data cases are deliberately accepted:
//   * a pack's published name may be an alias of the canonical top-100 name
//     (e.g. "Servo(rp2040)" for canonical "Servo"), when the row documents it;
//   * a row may MENTION L2 in a negation ("no link/L2 claim", "no L2 or ready
//     claim", "l2Claimed:false"). Only an actual pass/ready claim is a failure.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const LANE = process.cwd();
const OUT_ROOT = path.resolve(import.meta.dirname, '..');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const resolvePack = (p) => (path.isAbsolute(p) ? p : path.resolve(LANE, p));

const EXPECTED_FQBNS = [
  'arduino:avr:uno', 'arduino:avr:nano:cpu=atmega328old',
  'arduino:avr:mega:cpu=atmega2560', 'arduino:avr:leonardo',
  'rp2040:rp2040:rpipico', 'rp2040:rp2040:rpipicow',
  'rp2040:rp2040:rpipico2', 'rp2040:rp2040:rpipico2w',
  'rp2040:rp2040:rpipico2:arch=riscv', 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE', 'STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG',
  'esp32:esp32:esp32', 'esp32:esp32:esp32s3',
  'esp32:esp32:esp32c3', 'esp32:esp32:esp32c6',
  'arduino:renesas_uno:minima', 'arduino:renesas_uno:unor4wifi',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI', 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE', 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE', 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC', 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX', 'STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI', 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX',
  'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX', 'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX',
  'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX', 'STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE',
  'STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX', 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB',
  'STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB', 'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX',
  'STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC', 'STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC', 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI2',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI', 'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZITX',
  'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZGTX', 'STMicroelectronics:stm32:GenF2:pnum=GENERIC_F207VGTX',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI', 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH',
  'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC', 'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX', 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE',
  'STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX', 'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX',
  'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G431KBTX', 'STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX',
  'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX', 'STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q', 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q', 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG',
  'STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX', 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB', 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8',
  'esp32:esp32:esp32h2', 'esp32:esp32:esp32p4',
  'esp32:esp32:esp32c5', 'esp32:esp32:esp32s31',
];
const EXPECTED_ROWS_PER_FQBN = 100;
const EXPECTED_PACKED = 4860; // canonical packed rows: PACKSPEC dispositions + 51-board STM32 lane + ESP32-H2/P4/C5/S31 (see packs/mark-*.mjs)

/** Read meta.json / plan.json from a real brotli tar pack. */
function packDocs(p) {
  const buf = zlib.brotliDecompressSync(fs.readFileSync(p));
  const out = {};
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    if (!name) break;
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim(), 8) || 0;
    if (name === 'meta.json' || name === 'plan.json') {
      out[name] = JSON.parse(buf.subarray(off + 512, off + 512 + size).toString('utf8'));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  if (!out['meta.json'] || !out['plan.json']) throw new Error('pack missing meta.json/plan.json');
  return out;
}

/** Claim-like field names whose truthy value would assert an L2/browser pass or ready state. */
const CLAIM_FIELDS = /^(?:l2Claimed|l2Pass|l2Verified|l2Passed|l2|ready|verdict|l2Verdict|browserPass|browserVerified|serialVerified|enginePass)$/i;
const POSITIVE_VALUE = /^(?:true|pass|passed|verified|ready|ok|yes|1)$/i;
const NEGATION = /\b(?:no|not|never|without|cannot|isn't|aren't)\b/i;
const POSITIVE_ASSERTION = /\b(?:L2|ready|verdict)\b[^.;]{0,40}\b(?:pass(?:ed)?|verified|claim(?:ed)?|ready|ok|true)\b|\b(?:pass(?:ed)?|verified|ready|true)\b[^.;]{0,30}\b(?:L2|verdict)\b/i;

/**
 * Return named reasons only for an ACTUAL L2/ready pass claim.
 * A mere mention inside a negation ("no link/L2 claim") is honest and accepted.
 */
function actualClaims(value, trail, out) {
  if (out === undefined) out = [];
  if (value === null || typeof value !== 'object') return out;
  for (const [key, v] of Object.entries(value)) {
    const where = `${trail}.${key}`;
    if (CLAIM_FIELDS.test(key) && (v === true || (typeof v === 'string' && POSITIVE_VALUE.test(v.trim())))) {
      out.push(`${where}=${JSON.stringify(v)}`);
    }
    if (typeof v === 'string') {
      if (/\bL2\b/i.test(v) || /\bready\b/i.test(v) || /\bverdict\b/i.test(v)) {
        // Judge each clause separately so a negation in the same clause wins.
        for (const clause of v.split(/[.;!]/)) {
          if (!/\b(?:L2|ready|verdict)\b/i.test(clause)) continue;
          if (NEGATION.test(clause)) continue;
          if (POSITIVE_ASSERTION.test(clause)) out.push(`${where}: ${clause.trim().slice(0, 120)}`);
        }
      }
    } else if (typeof v === 'object') {
      actualClaims(v, where, out);
    }
  }
  return out;
}

const failures = [];
let checks = 0;
function check(condition, message) {
  checks++;
  if (!condition) failures.push(message);
  return Boolean(condition);
}

// Self-test the claim detector: a real pass/ready claim must fail, an honest
// negation or l2Claimed:false must not. This guards against a fake pass.
for (const [sample, shouldClaim] of [
  [{ l2Claimed: true }, true],
  [{ l2Claimed: false }, false],
  [{ ready: true }, true],
  [{ verdict: 'pass' }, true],
  [{ reason: 'L2 pass verified in browser' }, true],
  [{ reason: 'no link/L2 claim; no L2 or ready claim' }, false],
  [{ evidence: { verdict: 'pass' } }, true],
]) {
  const found = actualClaims({ row: sample }, 'row', []);
  check((found.length > 0) === shouldClaim, `claim-detector self-test ${JSON.stringify(sample)} -> ${JSON.stringify(found)}`);
}

const canonical = readJson(path.join(LANE, 'data/top-100-libraries.json'));
const canonicalNames = canonical.libraries.map((r) => r.name);
const top50 = readJson(path.join(LANE, 'data/top-50-libraries.json'));
const registry = readJson(path.join(LANE, 'data/fqbns.json'));

check(canonical.count === 100 && canonicalNames.length === 100, 'canonical manifest is not 100 rows');
check(top50.length === 50, 'top-50 manifest is not 50 rows');
check(registry.fqbnCount === EXPECTED_FQBNS.length, `registry fqbnCount ${registry.fqbnCount} != ${EXPECTED_FQBNS.length}`);
check(Array.isArray(registry.fqbns) && registry.fqbns.length === EXPECTED_FQBNS.length, 'registry fqbns array length mismatch');
check(registry.totalLibraryRows === EXPECTED_FQBNS.length * EXPECTED_ROWS_PER_FQBN, `registry totalLibraryRows ${registry.totalLibraryRows} != ${EXPECTED_FQBNS.length * EXPECTED_ROWS_PER_FQBN}`);
check(registry.totalPackedRows === EXPECTED_PACKED, `registry totalPackedRows ${registry.totalPackedRows} != ${EXPECTED_PACKED}`);

const registryFqbns = registry.fqbns.map((f) => f.fqbn);
check(registryFqbns.join('\0') === EXPECTED_FQBNS.join('\0'), `registry FQBN set/order differs: ${registryFqbns.join(', ')}`);
check(new Set(registryFqbns).size === EXPECTED_FQBNS.length, 'duplicate FQBN in registry');

const summaries = [];
const acceptedAliases = [];
let totalRows = 0;
let totalPacked = 0;

for (const entry of registry.fqbns) {
  const fqbn = entry.fqbn;
  const tag = `fqbn=${fqbn}`;
  const rel = entry.libraryManifest;
  const manifestPath = path.join(LANE, rel);
  check(rel === `data/fqbns/${entry.slug}/libraries.json`, `${tag}: manifest path does not match slug`);
  if (!check(fs.existsSync(manifestPath), `${tag}: manifest missing at ${rel}`)) continue;
  const m = readJson(manifestPath);
  check(m.fqbn === fqbn, `${tag}: manifest fqbn field ${m.fqbn}`);
  check(m.family === entry.family, `${tag}: manifest family ${m.family} != ${entry.family}`);
  check(
    m.count === EXPECTED_ROWS_PER_FQBN && m.rows.length === EXPECTED_ROWS_PER_FQBN,
    `${tag}: expected exactly ${EXPECTED_ROWS_PER_FQBN} rows, got count=${m.count} rows=${m.rows.length}`,
  );
  check(Array.isArray(m.rows), `${tag}: rows is not an array`);
  totalRows += m.rows.length;

  const names = m.rows.map((r) => r.name);
  check(names.join('\0') === canonicalNames.join('\0'), `${tag}: names/order do not match canonical 100`);
  check(new Set(names).size === EXPECTED_ROWS_PER_FQBN, `${tag}: duplicate library names (${EXPECTED_ROWS_PER_FQBN - new Set(names).size})`);
  check(names.slice(0, 50).join('\0') === top50.join('\0'), `${tag}: first 50 do not match the old top-50 list`);
  m.rows.forEach((r, i) => check(r.rank === i + 1, `${tag}: rank mismatch at index ${i}`));

  const declared = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
  let packedVerified = 0;
  m.rows.forEach((row, i) => {
    check(
      ['packed', 'installable-not-packed', 'not-applicable-to-family'].includes(row.status),
      `${tag}: unknown status ${JSON.stringify(row.status)} at rank ${row.rank}`,
    );
    declared[row.status] = (declared[row.status] || 0) + 1;

    // Only an ACTUAL L2/ready PASS claim is a failure. Honest negations are fine.
    const claims = actualClaims({ row }, 'row', []);
    check(claims.length === 0, `${tag}: row ${i + 1} claims L2/ready: ${claims.join('; ')}`);

    if (row.status !== 'packed') {
      check(row.pack === null, `${tag}: non-packed row ${i + 1} has a pack object`);
      check(typeof row.reason === 'string' && row.reason.length > 20, `${tag}: non-packed row ${i + 1} has no named reason`);
      return;
    }

    totalPacked++;
    const p = row.pack;
    check(Boolean(p) && typeof p.path === 'string', `${tag}: packed row ${i + 1} has no pack path`);
    if (!p || typeof p.path !== 'string') return;
    const abs = resolvePack(p.path);
    if (!check(fs.existsSync(abs), `${tag}: packed row ${i + 1} pack missing on disk: ${abs}`)) return;
    const st = fs.statSync(abs);
    check(st.size === p.bytes, `${tag}: packed row ${i + 1} bytes ${p.bytes} != on-disk ${st.size}`);
    check(sha256File(abs) === p.sha256, `${tag}: packed row ${i + 1} sha256 mismatch`);
    let docs;
    try { docs = packDocs(abs); } catch (e) { failures.push(`${tag}: packed row ${i + 1} unreadable: ${e.message}`); return; }
    const meta = docs['meta.json'];
    const plan = docs['plan.json'];
    check(meta.kind === 'lib', `${tag}: packed row ${i + 1} is not a library pack`);
    check(meta.fqbn === fqbn, `${tag}: packed row ${i + 1} pack fqbn ${meta.fqbn} != ${fqbn}`);
    check(meta.family === entry.family, `${tag}: packed row ${i + 1} pack family ${meta.family}`);

    // Published/alias names are accepted only when the ROW documents them.
    if (meta.name !== row.name) {
      const documented = new Set();
      for (const [obj, label] of [[row, 'row'], [p, 'pack'], [row.evidence || {}, 'evidence']]) {
        for (const key of ['alias', 'publishedName', 'packName', 'declaredName', 'name', 'indexName']) {
          if (typeof obj[key] === 'string') documented.add(obj[key]);
        }
      }
      if (check(documented.has(meta.name), `${tag}: row ${i + 1} pack name ${JSON.stringify(meta.name)} != canonical ${JSON.stringify(row.name)} with no documented alias`)) {
        acceptedAliases.push({ fqbn, rank: row.rank, canonical: row.name, packName: meta.name });
      }
    }

    check(meta.version === p.version, `${tag}: packed row ${i + 1} pack version ${meta.version} != ${p.version}`);
    check(meta.flagsHash === p.flagsHash, `${tag}: packed row ${i + 1} embedded flagsHash ${meta.flagsHash} != ${p.flagsHash}`);
    check(plan.flagsHash === p.flagsHash, `${tag}: packed row ${i + 1} plan flagsHash ${plan.flagsHash} != ${p.flagsHash}`);
    const coreFlags = entry.corePack ? entry.corePack.flagsHash : null;
    check(
      coreFlags === null || meta.flagsHash === coreFlags,
      `${tag}: packed row ${i + 1} flagsHash ${p.flagsHash} != core flagsHash ${coreFlags}`,
    );
    if (st.size === p.bytes && sha256File(abs) === p.sha256 && meta.flagsHash === p.flagsHash && plan.flagsHash === p.flagsHash) {
      packedVerified++;
    }
  });

  check(
    declared.packed === m.counts.packed && declared['installable-not-packed'] === m.counts['installable-not-packed']
      && declared['not-applicable-to-family'] === m.counts['not-applicable-to-family'],
    `${tag}: counts block does not match rows`,
  );
  check(
    declared.packed === (entry.libraryManifestCounts?.packed ?? 0),
    `${tag}: registry packed count ${entry.libraryManifestCounts?.packed ?? 0} != ${declared.packed}`,
  );

  // Core pack: either a real verified pack, or an explicit no-pack reason.
  if (entry.corePack) {
    const cp = entry.corePack;
    const cpAbs = resolvePack(cp.path);
    if (check(fs.existsSync(cpAbs), `${tag}: core pack missing: ${cpAbs}`)) {
      check(fs.statSync(cpAbs).size === cp.bytes, `${tag}: core pack bytes mismatch`);
      check(sha256File(cpAbs) === cp.sha256, `${tag}: core pack sha256 mismatch`);
      const meta = packDocs(cpAbs)['meta.json'];
      check(meta.kind === 'core', `${tag}: core pack is not kind=core`);
      check(meta.fqbn === fqbn, `${tag}: core pack fqbn ${meta.fqbn}`);
      check(meta.flagsHash === cp.flagsHash, `${tag}: core pack embedded flagsHash mismatch`);
      check(meta.coreVersion === entry.coreVersion, `${tag}: core version mismatch`);
      check(m.coreFlagsHash === cp.flagsHash, `${tag}: library manifest coreFlagsHash mismatch`);
    }
  } else {
    check(typeof entry.noCorePackReason === 'string' && entry.noCorePackReason.length > 30, `${tag}: no core pack and no named reason`);
    check(m.coreFlagsHash === null, `${tag}: no core pack but manifest claims coreFlagsHash`);
  }

  summaries.push({
    fqbn,
    rows: m.rows.length,
    packed: declared.packed,
    installableNotPacked: declared['installable-not-packed'],
    notApplicable: declared['not-applicable-to-family'],
    packedVerifiedOnDisk: packedVerified,
    coreFlagsHash: entry.corePack ? entry.corePack.flagsHash : null,
    corePack: entry.corePack ? entry.corePack.repoPath : null,
    noCorePackReason: entry.corePack ? null : entry.noCorePackReason,
  });
}

check(totalRows === EXPECTED_FQBNS.length * EXPECTED_ROWS_PER_FQBN, `total rows ${totalRows} != ${EXPECTED_FQBNS.length * EXPECTED_ROWS_PER_FQBN}`);
check(totalPacked === EXPECTED_PACKED, `total packed ${totalPacked} != ${EXPECTED_PACKED}`);
check(totalPacked === registry.totalPackedRows, `total packed ${totalPacked} != registry ${registry.totalPackedRows}`);

const result = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  test: 'packs/test-fqbn-libraries.mjs',
  laneCwd: LANE,
  offline: true,
  browserL2ReadyClaim: false,
  pass: failures.length === 0,
  checks,
  passed: checks - failures.length,
  failed: failures.length,
  fqbnCount: EXPECTED_FQBNS.length,
  rowsPerFqbn: EXPECTED_ROWS_PER_FQBN,
  totalRows,
  totalPacked,
  acceptedAliases,
  failures,
  fqbns: summaries,
  evidence: {
    registry: path.join(LANE, 'data/fqbns.json'),
    canonical: path.join(LANE, 'data/top-100-libraries.json'),
    top50: path.join(LANE, 'data/top-50-libraries.json'),
    packVerification: 'brotli decompress -> tar meta.json/plan.json + fs.stat + sha256 of the real file',
    claimRule: 'only l2Claimed:true / verdict:pass / ready:true / positive L2 pass assertions count; negated mentions and l2Claimed:false do not',
  },
};
fs.mkdirSync(path.join(OUT_ROOT, 'eval'), { recursive: true });
fs.writeFileSync(path.join(OUT_ROOT, 'eval/fqbn-libraries-test.json'), JSON.stringify(result, null, 2) + '\n');
console.log(`${result.pass ? 'PASS' : 'FAIL'} ${result.passed}/${result.checks} checks; ${result.fqbnCount} FQBNs x ${result.rowsPerFqbn} rows = ${result.totalRows}; packed=${result.totalPacked}`);
console.log(`accepted documented name aliases: ${acceptedAliases.length}`);
for (const f of failures.slice(0, 30)) console.log(`  FAIL ${f}`);
if (failures.length > 30) console.log(`  ... and ${failures.length - 30} more (see eval/fqbn-libraries-test.json)`);
process.exit(result.pass ? 0 : 1);
