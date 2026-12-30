#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Deterministic offline regression for the STM32 `eeprom-spi` browser failure.
//
// Proves from REAL artefacts only:
//   * each rebuilt EEPROM pack verifies offline at the documented flagsHash;
//   * its plan declares exactly the real GCC object in plan.objects and
//     plan.artifacts.objects, byte-identical to the arduino-cli object;
//   * that object defines eeprom_write_byte and eeprom_read_byte;
//   * re-linking the verbatim harvested argv with the plan-declared objects
//     exits 0, yields a valid ARM ELF and 0 unresolved library symbols;
//   * omitting the EEPROM object reproduces the exact reported undefined
//     symbols (negative control — the plan list is the fix).
//
// No fabricated object, no hand-written flag, no browser/L2/ready claim.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const { verifyPackFile, deserializePack } = await import(path.join(MAIN, 'packs/pack-format.mjs'));
const { SPECS } = await import('./harvest-eeprom-evidence.mjs');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail || null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  return !!ok;
}
function writeJson(p, v) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
}
function elfInfo(buf) {
  if (buf.length < 64 || buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) return null;
  return { class: buf[4], machine: buf.readUInt16LE(18), type: buf.readUInt16LE(16), bytes: buf.length };
}

const totals = { packs: 0, objectsLinked: 0, elfBytes: {}, unresolved: {}, negativeControl: {} };

for (const spec of SPECS) {
  const tag = spec.tag;
  const ev = readJson(path.join(OUT, `eval/m0/stm32/eeprom-spi/${tag}/link-evidence.json`));
  const manifest = readJson(path.join(OUT, `data/fqbns/${spec.slug}/libraries.json`));
  const mainManifest = readJson(path.join(MAIN, `data/fqbns/${spec.slug}/libraries.json`));

  check(`${tag}: evidence is the pinned FQBN/flagsHash`,
    ev.fqbn === spec.fqbn && ev.flagsHash === spec.flagsHash && manifest.libraryFlagsHash === spec.flagsHash,
    `${spec.fqbn} flags=${spec.flagsHash.slice(0, 12)}…`);
  check(`${tag}: worktree manifest changes only the EEPROM row`,
    manifest.rows.length === mainManifest.rows.length
      && manifest.rows.every((r, i) => mainManifest.rows[i].name === r.name
        && (r.name === 'EEPROM' || JSON.stringify(r) === JSON.stringify(mainManifest.rows[i]))),
    `${manifest.rows.length} rows`);

  // 1. Real, unchanged link inputs.
  const badInputs = [];
  for (const inp of ev.inputs) {
    const p = inp.rel ? path.join(OUT, `eval/m0/stm32/eeprom-spi/${tag}/evidence`, inp.rel) : inp.abs;
    if (!fs.existsSync(p)) { badInputs.push(`${p}: missing`); continue; }
    const b = fs.readFileSync(p);
    if (b.length !== inp.bytes || sha256(b) !== inp.sha256) badInputs.push(`${p}: hash/bytes`);
  }
  check(`${tag}: ${ev.inputs.length} harvested link inputs are unchanged`, badInputs.length === 0, badInputs.slice(0, 3).join(' | '));
  check(`${tag}: pinned GCC toolchain hash matches harvest`,
    fs.existsSync(ev.cxx) && sha256(fs.readFileSync(ev.cxx)) === ev.cxxSha256);

  // 2. The pack declares the real object.
  const row = manifest.rows.find((r) => r.name === 'EEPROM');
  const packPath = path.join(OUT, row.pack.repoPath);
  const v = verifyPackFile(packPath, { expectedFlagsHash: spec.flagsHash });
  check(`${tag}: rebuilt EEPROM pack verifies offline at the documented flagsHash`,
    v.ok && v.meta.name === 'EEPROM' && row.pack.sha256 === sha256(fs.readFileSync(packPath))
      && row.pack.bytes === fs.statSync(packPath).size,
    v.ok ? `files=${v.stats.files} bytes=${v.stats.bytes}` : v.errors.join('; '));
  if (!v.ok) continue;

  const d = deserializePack(fs.readFileSync(packPath));
  const listed = d.plan?.artifacts?.objects ?? [];
  const present = Object.keys(d.files).filter((p) => p.startsWith('obj/') && /\.o$/i.test(p));
  const ref = ev.referenceLibraryObjects[0];
  check(`${tag}: plan lists exactly the present object (browser consumes plan.artifacts.objects)`,
    listed.length === 1 && present.length === 1 && listed[0] === present[0]
      && Array.isArray(d.plan.objects) && d.plan.objects[0] === listed[0],
    `objects=${JSON.stringify(listed)}`);
  check(`${tag}: pack object is byte-identical to the real arduino-cli object`,
    ref && sha256(d.files[listed[0]]) === ref.sha256 && d.files[listed[0]].length === ref.bytes,
    ref ? `sha=${ref.sha256.slice(0, 12)}… bytes=${ref.bytes}` : 'no reference object');
  if (!ref) continue;

  // 3. The object defines both symbols from the reported failure.
  const objTmp = path.join('/tmp/opencode', `eeprom-${tag}-ref.o`);
  fs.writeFileSync(objTmp, d.files[listed[0]]);
  const nmDef = spawnSync('llvm-nm', ['--defined-only', objTmp], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const defines = ['eeprom_write_byte', 'eeprom_read_byte']
    .filter((s) => new RegExp(`\\b${s}\\b`).test(nmDef.stdout || ''));
  check(`${tag}: object defines eeprom_write_byte and eeprom_read_byte`, defines.length === 2,
    defines.join(', ') || String(nmDef.stderr || '').slice(0, 200));
  totals.packs++;

  // 4. Extract the link-line library objects from their packs. SPI is the
  //    already-fixed SSD1306 pack; EEPROM is the pack rebuilt here.
  const tmp = fs.mkdtempSync(path.join('/tmp/opencode', `eeprom-link-${tag}-`));
  const libDir = path.join(tmp, 'libobj');
  fs.mkdirSync(libDir, { recursive: true });
  const spiRow = manifest.rows.find((r) => r.name === 'SPI');
  const spiPack = path.join(MAIN, spiRow.pack.repoPath);
  const spi = deserializePack(fs.readFileSync(spiPack));
  const spiObjects = spi.plan?.artifacts?.objects ?? spi.plan?.objects ?? [];
  fs.writeFileSync(path.join(libDir, ref.name), d.files[listed[0]]);
  for (const p of spiObjects) {
    const b = spi.files[p];
    if (!b) throw new Error(`${tag}: SPI pack missing ${p}`);
    fs.writeFileSync(path.join(libDir, path.basename(p)), b);
  }
  totals.objectsLinked += 1 + spiObjects.length;

  const relink = (includeEeprom) => {
    const evidenceDir = path.join(OUT, `eval/m0/stm32/eeprom-spi/${tag}/evidence`);
    const argv = ev.argv.map((tok) => {
      if (tok === '{{CXX}}') return ev.cxx;
      if (tok.includes('{{BUILD}}/')) return tok.replaceAll('{{BUILD}}/', evidenceDir + path.sep);
      if (tok.startsWith('{{LIBOBJ}}/')) {
        const base = tok.slice('{{LIBOBJ}}/'.length);
        if (!includeEeprom && base === ref.name) return null;
        return path.join(libDir, base);
      }
      return tok;
    }).filter((t) => t !== null);
    const dest = path.join(tmp, includeEeprom ? 'app-linked.elf' : 'app-broken.elf');
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '-o' && argv[i + 1] && argv[i + 1].endsWith('.elf')) argv[i + 1] = dest;
      if (argv[i].startsWith('-Wl,-Map,') && argv[i].endsWith('.map')) {
        argv[i] = `-Wl,-Map,${path.join(tmp, includeEeprom ? 'app-linked.map' : 'app-broken.map')}`;
      }
    }
    return { argv, result: spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', cwd: tmp,
      maxBuffer: 64 * 1024 * 1024, timeout: 300000 }), dest };
  };

  const good = relink(true);
  const goodLog = String(good.result.stdout || '') + '\n' + String(good.result.stderr || '');
  check(`${tag}: re-link with plan-declared objects exits 0`,
    good.result.status === 0 && !good.result.trapped,
    `exit=${good.result.status} ${goodLog.slice(0, 240)}`);
  const elf = fs.existsSync(good.dest) ? fs.readFileSync(good.dest) : Buffer.alloc(0);
  const info = elfInfo(elf);
  check(`${tag}: output is a valid 32-bit ARM executable ELF`,
    info && info.class === 1 && info.machine === 40 && info.type === 2 && info.bytes > 1000,
    JSON.stringify(info));
  totals.elfBytes[tag] = info ? info.bytes : 0;

  const nm = spawnSync('llvm-nm', ['-u', '-C', good.dest], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const undef = nm.status === 0 ? nm.stdout.split(/\r?\n/).filter((l) => l.trim()) : [];
  const badUndef = undef.filter((l) => /eeprom_|SPIClass|TwoWire/.test(l));
  check(`${tag}: 0 unresolved eeprom/SPI/core-library symbols`, badUndef.length === 0,
    badUndef.slice(0, 3).join(' | ') || `${undef.length} other weak/core undefined`);
  totals.unresolved[tag] = badUndef;

  // 5. Negative control: omit the EEPROM object, reproduce the failure.
  const broken = relink(false);
  const brokenLog = String(broken.result.stdout || '') + '\n' + String(broken.result.stderr || '');
  const reproduced = ['eeprom_write_byte', 'eeprom_read_byte'].every((s) => brokenLog.includes(s));
  check(`${tag}: omitting the plan object reproduces both reported undefined symbols`,
    broken.result.status !== 0 && reproduced,
    `exit=${broken.result.status} reproduced=${reproduced}`);
  totals.negativeControl[tag] = { exit: broken.result.status, reproduced,
    symbols: ['eeprom_write_byte', 'eeprom_read_byte'],
    stderr: brokenLog.split(/\r?\n/).filter((l) => /eeprom_(write|read)_byte/.test(l)).slice(0, 4).join('\n') };

  writeJson(path.join(OUT, `eval/m0/stm32/eeprom-spi/${tag}/link-result.json`), {
    tag, slug: spec.slug, fqbn: spec.fqbn, flagsHash: spec.flagsHash,
    packSha256: row.pack.sha256, objectSha256: ref.sha256,
    linkExit: good.result.status, elfSha256: sha256(elf), elfBytes: info?.bytes ?? 0,
    elfClass: info?.class, elfMachine: info?.machine, elfType: info?.type,
    unresolvedLibrarySymbols: badUndef,
    negativeControl: totals.negativeControl[tag],
    note: 'Offline native re-link from the verbatim arduino-cli argv with real GCC objects. No browser/L2/ready claim.',
  });
  fs.rmSync(tmp, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok).length;
const out = {
  schema: 1, generatedAt: new Date().toISOString(),
  cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass', totals, results,
  note: 'Deterministic offline link regression: real reference objects, verbatim link argv, plan-declared objects, valid ARM ELF, 0 unresolved. No browser/L2/ready claim.',
};
writeJson(path.join(OUT, 'eval/m0/stm32/eeprom-spi/test.json'), out);
console.log(`\n${out.passed}/${out.cases} cases passed; packs=${totals.packs} objects=${totals.objectsLinked} elfBytes=${JSON.stringify(totals.elfBytes)}`);
process.exit(failed ? 1 : 0);
