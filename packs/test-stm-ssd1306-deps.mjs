#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Offline linker regression for the SSD1306 dependency closure on STM32 F1/F411.
//
// Proves, from REAL artefacts only:
//   * the five selected library packs list every GCC object in plan.artifacts.objects;
//   * each listed object is byte-identical to the object in the real arduino-cli
//     reference link map (Wire+SPI+GFX+SSD1306+BusIO canary);
//   * re-linking with the harvested, verbatim link argv has 0 unresolved symbols
//     and produces a valid ARM ELF;
//   * omitting the plan-listed library objects reproduces the exact reported
//     `undefined symbol: Adafruit_SSD1306::begin(unsigned char, unsigned char, bool, bool)`.
//
// No fabricated objects, no hand-written link flags, no browser/L2/ready claim.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const { verifyPackFile, deserializePack } = await import(path.join(MAIN, 'packs/pack-format.mjs'));

const SLUGS = ['stm32-genf1-bluepill-f103c8', 'stm32-nucleo64-nucleo-f411re'];
const FLAGS = {
  'stm32-genf1-bluepill-f103c8': '5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377',
  'stm32-nucleo64-nucleo-f411re': '7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7',
};
const LIBS = ['Adafruit SSD1306', 'Adafruit GFX Library', 'Adafruit BusIO', 'Wire', 'SPI'];
const BEGIN = 'Adafruit_SSD1306::begin(unsigned char, unsigned char, bool, bool)';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail || null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  return !!ok;
}

function elfInfo(buf) {
  if (buf.length < 64 || buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) return null;
  return {
    class: buf[4], machine: buf.readUInt16LE(18), type: buf.readUInt16LE(16),
    entry: buf.readUInt32LE(24), bytes: buf.length,
  };
}

function link(dir, argv) {
  // argv[0] is the already-resolved compiler path; pass it only once.
  return spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', cwd: dir, maxBuffer: 64 * 1024 * 1024, timeout: 300000 });
}

const totals = { objectsLinked: 0, packsRebuilt: 0, elfBytes: {}, failures: [] };

for (const slug of SLUGS) {
  const tag = slug === SLUGS[0] ? 'f1' : 'f411';
  const evidence = readJson(path.join(OUT, 'eval/pack100/ssd1306', tag, 'link-evidence.json'));
  const manifest = readJson(path.join(OUT, 'data/fqbns', slug, 'libraries.json'));
  check(`${tag}: evidence flagsHash matches the FQBN documented artifact`,
    evidence.slug === slug && evidence.flagsHash === FLAGS[slug]
      && (manifest.coreFlagsHash === FLAGS[slug] || manifest.libraryFlagsHash === FLAGS[slug]),
    `flags=${FLAGS[slug].slice(0, 12)}…`);

  // 1. Every evidence input is a real, unchanged file (no fabricated inputs).
  const badInputs = [];
  for (const inp of evidence.inputs) {
    const p = inp.rel ? path.join(OUT, 'eval/pack100/ssd1306', tag, 'evidence', inp.rel) : inp.abs;
    if (!fs.existsSync(p)) { badInputs.push(`${p}: missing`); continue; }
    const b = fs.readFileSync(p);
    if (b.length !== inp.bytes || sha256(b) !== inp.sha256) badInputs.push(`${p}: hash/bytes`);
  }
  check(`${tag}: ${evidence.inputs.length} harvested link inputs are unchanged`, badInputs.length === 0, badInputs.slice(0, 3).join(' | '));
  check(`${tag}: compiler is the real pinned GCC (hash recorded)`,
    fs.existsSync(evidence.cxx) && sha256(fs.readFileSync(evidence.cxx)) === evidence.cxxSha256);

  // 2. Extract the plan-listed objects from the five packs and compare to the
  //    real reference link map object bytes.
  const tmp = fs.mkdtempSync(path.join('/tmp/opencode', `stm-ssd1306-${tag}-`));
  const evidenceDir = path.join(OUT, 'eval/pack100/ssd1306', tag, 'evidence');
  const libDir = path.join(tmp, 'libobj');
  fs.mkdirSync(libDir, { recursive: true });
  const byName = new Map(evidence.referenceLibraryObjects.map((o) => [path.basename(o.rel), o]));
  const used = new Set();
  const extractErrors = [];
  for (const name of LIBS) {
    const row = manifest.rows.find((r) => r.name === name);
    if (!row || row.status !== 'packed') { extractErrors.push(`${name}: not packed`); continue; }
    const packPath = row.pack.path;
    const v = verifyPackFile(packPath, { expectedFlagsHash: FLAGS[slug] });
    if (!v.ok) { extractErrors.push(`${name}: ${v.errors.slice(0, 2).join('; ')}`); continue; }
    const d = deserializePack(fs.readFileSync(packPath));
    const listed = d.plan.artifacts?.objects || [];
    const present = Object.keys(d.files).filter((p) => p.startsWith('obj/') && /\.o$/i.test(p));
    if (v.meta.name !== name || v.meta.flagsHash !== FLAGS[slug]) extractErrors.push(`${name}: identity/flagsHash`);
    if (listed.length !== present.length || listed.slice().sort().join('\n') !== present.slice().sort().join('\n')) {
      extractErrors.push(`${name}: plan does not list all objects (${listed.length}/${present.length})`);
    }
    totals.packsRebuilt++;
    for (const p of listed) {
      const b = d.files[p];
      const base = path.basename(p);
      const ref = byName.get(base);
      if (!ref) { extractErrors.push(`${name}: ${base} absent from reference link map`); continue; }
      if (sha256(b) !== ref.sha256 || b.length !== ref.bytes) extractErrors.push(`${name}: ${base} differs from reference object`);
      fs.writeFileSync(path.join(libDir, base), b);
      used.add(base);
      totals.objectsLinked++;
    }
  }
  check(`${tag}: all 5 packs list real reference objects in plan.artifacts.objects`,
    extractErrors.length === 0 && used.size === byName.size,
    extractErrors.slice(0, 3).join(' | ') || `${used.size}/${byName.size} objects`);

  // 3. Re-link with the verbatim harvested argv (build/lib paths tokenised).
  const relink = (includeLibs) => {
    const argv = evidence.argv.map((tok) => {
      if (tok === '{{CXX}}') return evidence.cxx;
      if (tok.includes('{{BUILD}}/')) return tok.replaceAll('{{BUILD}}/', evidenceDir + path.sep);
      if (tok.startsWith('{{LIBOBJ}}/')) {
        if (!includeLibs) return null;
        return path.join(libDir, tok.slice('{{LIBOBJ}}/'.length));
      }
      return tok;
    }).filter((t) => t !== null);
    const dest = path.join(tmp, includeLibs ? 'app-linked.elf' : 'app-broken.elf');
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '-o' && argv[i + 1] && argv[i + 1].endsWith('.elf')) argv[i + 1] = dest;
      if (argv[i].startsWith('-Wl,-Map,') && argv[i].endsWith('.map')) argv[i] = `-Wl,-Map,${path.join(tmp, includeLibs ? 'app-linked.map' : 'app-broken.map')}`;
    }
    if (process.env.PACK100_DEBUG) writeJsonSafe(path.join(OUT, 'eval/pack100/ssd1306', tag, `debug-argv-${includeLibs ? 'good' : 'bad'}.json`), { argv, tmp, libDir });
    return { argv, result: link(tmp, argv), dest };
  };
  const good = relink(true);
  check(`${tag}: re-link with plan-listed objects exits 0`, good.result.status === 0 && !good.result.trapped,
    `exit=${good.result.status} err=${String(good.result.stderr || '').slice(0, 300)} out=${String(good.result.stdout || '').slice(0, 300)}`);
  const elf = fs.existsSync(good.dest) ? fs.readFileSync(good.dest) : Buffer.alloc(0);
  const info = elfInfo(elf);
  check(`${tag}: output is a valid 32-bit ARM executable ELF`,
    info && info.class === 1 && info.machine === 40 && info.type === 2 && info.bytes > 1000,
    JSON.stringify(info));
  totals.elfBytes[tag] = info ? info.bytes : 0;

  // 4. No unresolved library symbol in the linked ELF.
  const nm = spawnSync('llvm-nm', ['-u', '-C', good.dest], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const undef = nm.status === 0 ? nm.stdout.split(/\r?\n/) : [];
  const badUndef = undef.filter((l) => /Adafruit_|TwoWire|SPIClass/.test(l));
  check(`${tag}: 0 unresolved library symbols`, badUndef.length === 0, badUndef.slice(0, 3).join(' | ') || `${undef.filter(Boolean).length} other (core) undefined`);

  // 5. Negative control: without the plan-listed objects the reported error
  //    is reproduced exactly. This proves the plan list is the fix.
  const broken = relink(false);
  const combined = String(broken.result.stdout || '') + '\n' + String(broken.result.stderr || '');
  check(`${tag}: omitting plan objects reproduces the reported undefined symbol`,
    broken.result.status !== 0 && combined.includes(BEGIN),
    `exit=${broken.result.status} hasBegin=${combined.includes(BEGIN)}`);

  // Persist the link evidence summary; scratch is not needed for this test.
  writeJsonSafe(path.join(OUT, 'eval/pack100/ssd1306', tag, 'link-result.json'), {
    slug, tag, fqbn: evidence.fqbn, flagsHash: FLAGS[slug],
    exit: good.result.status, elfSha256: sha256(elf), elfBytes: info ? info.bytes : 0,
    elfClass: info?.class, elfMachine: info?.machine, elfType: info?.type,
    objectsLinked: used.size, unresolvedLibrarySymbols: badUndef,
    negativeControl: { exit: broken.result.status, reportedSymbol: BEGIN, reproduced: combined.includes(BEGIN) },
    note: 'Offline native re-link from harvested real arduino-cli argv. No L2/ready claim.',
  });
  fs.rmSync(tmp, { recursive: true, force: true });
}

function writeJsonSafe(p, v) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
}

const failed = results.filter((r) => !r.ok).length;
const out = {
  schema: 1, generatedAt: new Date().toISOString(),
  cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass', totals,
  note: 'Offline link regression: real reference objects + verbatim link argv, plan-listed objects, valid ELF. No browser, no L2, no ready claim.',
  results,
};
writeJsonSafe(path.join(OUT, 'eval/pack100/ssd1306-link-test.json'), out);
console.log(`\n${out.passed}/${out.cases} cases passed; objects=${totals.objectsLinked} packs=${totals.packsRebuilt} elfBytes=${JSON.stringify(totals.elfBytes)}`);
process.exit(failed ? 1 : 0);
