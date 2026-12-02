#!/usr/bin/env node
// Golden-vector integrity: recompute hashes, re-read ELF sections, forbid copied
// binaries and forbid serial/telemetry claims without the actual evidence file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const GOLDEN = path.join(ROOT, 'eval/golden/avr');
const READELF = '/usr/bin/llvm-readelf';
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
function final() {
  const failed = results.filter((r) => !r.ok).length;
  const out = {
    schema: 1, vectors: results.length, passed: results.length - failed, failed,
    verdict: failed ? 'fail' : 'pass',
    note: 'Golden hashes are L1 reference firmware identity. No serial/telemetry evidence; no L2.',
    results,
  };
  fs.writeFileSync(path.join(ROOT, 'eval/m0/avr/golden-test.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(`\n${out.passed}/${out.vectors} checks passed; wrote eval/m0/avr/golden-test.json`);
  process.exit(failed ? 1 : 0);
}
function readSections(elf) {
  const r = spawnSync(READELF, ['-SW', elf], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`llvm-readelf failed: ${elf}`);
  const s = {};
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\s*\[\s*\d+\]\s+(\.text|\.data|\.bss)\s+\S+\s+([0-9a-fA-F]+)\s+[0-9a-fA-F]+\s+([0-9a-fA-F]+)/);
    if (m) s[m[1]] = { addr: '0x' + m[2].toLowerCase(), size: parseInt(m[3], 16) };
  }
  return s;
}
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

if (!fs.existsSync(GOLDEN)) { check('golden tree exists', false); final(); }

// 1. No binaries (or any other artifact) may be copied under eval/golden/.
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(d, e.name);
  return e.isDirectory() ? walk(p) : [p];
});
const all = walk(GOLDEN);
const foreign = all.filter((p) => !['sha256.json', 'sizes.json'].includes(path.basename(p)));
check('eval/golden contains only hash/size JSON', foreign.length === 0,
  foreign.slice(0, 6).map((p) => path.relative(ROOT, p)).join(', '));

const vectors = all.filter((p) => path.basename(p) === 'sha256.json').sort();
check('all 9 golden vectors present', vectors.length === 9, `${vectors.length}`);
for (const vp of vectors) {
  const d = path.dirname(vp);
  const doc = JSON.parse(fs.readFileSync(vp, 'utf8'));
  const tag = `${doc.board}/${doc.sketch}`;
  check(`${tag}: schema/family`, doc.schema === 1 && doc.family === 'avr');
  check(`${tag}: L2 not claimed`, String(doc.l2).startsWith('not_claimed'));

  for (const [kind, ref] of [['elf', doc.reference?.elf], ['hex', doc.reference?.hex]]) {
    const p = path.join(ROOT, ref?.path || '');
    check(`${tag}: ${kind} path exists`, !!ref?.path && fs.existsSync(p), ref?.path);
    if (!fs.existsSync(p)) continue;
    check(`${tag}: ${kind} sha256 recomputed`,
      sha(p) === ref.sha256, `${sha(p).slice(0, 12)} vs ${String(ref.sha256).slice(0, 12)}`);
    check(`${tag}: ${kind} bytes recomputed`, fs.statSync(p).size === ref.bytes,
      `${fs.statSync(p).size} vs ${ref.bytes}`);
  }
  check(`${tag}: flagsHash recorded`, /^[0-9a-f]{64}$/.test(String(doc.reference?.flagsHash || '')));
  check(`${tag}: core/cli provenance recorded`,
    !!doc.reference?.coreVersion && !!doc.reference?.arduinoCliVersion);

  // Serial/telemetry must be absent AND not claimed.
  for (const [kind, file] of [['serial', 'serial.txt'], ['telemetry', 'telemetry.json']]) {
    const onDisk = fs.existsSync(path.join(d, file));
    const claim = doc.evidence?.[kind];
    const honest = !onDisk && claim?.present === false && String(claim?.status) === 'pending';
    check(`${tag}: ${kind} absent and pending`, honest,
      honest ? '' : `disk=${onDisk} claim=${JSON.stringify(claim)}`);
  }

  const sp = path.join(d, 'sizes.json');
  check(`${tag}: sizes.json exists`, fs.existsSync(sp));
  if (!fs.existsSync(sp)) continue;
  const sizes = JSON.parse(fs.readFileSync(sp, 'utf8'));
  const elfPath = path.join(ROOT, doc.reference.elf.path);
  const actual = readSections(elfPath);
  check(`${tag}: sections match readelf`,
    JSON.stringify(actual) === JSON.stringify(sizes.sections),
    JSON.stringify(actual));
  check(`${tag}: RAM/flash recomputed`,
    sizes.ram === ((sizes.sections['.data']?.size || 0) + (sizes.sections['.bss']?.size || 0)) &&
    sizes.flash === ((sizes.sections['.text']?.size || 0) + (sizes.sections['.data']?.size || 0)));
  check(`${tag}: hex bytes match sha256.json`, sizes.hexBytes === doc.reference.hex.bytes);
}
final();
