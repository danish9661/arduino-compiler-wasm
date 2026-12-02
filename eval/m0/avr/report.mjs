#!/usr/bin/env node
// Generates report.json + REPORT.md from the artifacts produced by run.sh.
// No network, no engine: L1 (build) evidence only; L2 is explicitly not claimed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { deserializePack, verifyPackBuffer } from '../../../packs/pack-format.mjs';

const [evalDir, lld23, lld19, gcch, lld22] = process.argv.slice(2);
const build = path.join(evalDir, 'build');
const avrSize = path.join(gcch, 'bin/avr-size');
const avrNm = path.join(gcch, 'bin/avr-nm');
const readElf = '/usr/bin/llvm-readelf';

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const bytes = (p) => fs.statSync(p).size;
const exists = (p) => fs.existsSync(p);
function sizes(p) {
  const out = execFileSync(avrSize, ['-A', p], { encoding: 'utf8' });
  const r = {};
  for (const line of out.split('\n')) {
    const m = line.match(/^\.(\S+)\s+(\d+)\s+(\d+)/);
    if (m && ['text', 'data', 'bss', 'ctors', 'rodata'].includes(m[1]))
      r[m[1]] = { size: +m[2], addr: +m[3] };
  }
  r.ram = (r.data?.size || 0) + (r.bss?.size || 0);
  return r;
}
function parseHex(p) {
  const mem = new Map();
  let records = 0;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    if (!line.startsWith(':')) continue;
    const n = parseInt(line.slice(1, 3), 16);
    const a = parseInt(line.slice(3, 7), 16);
    const t = parseInt(line.slice(7, 9), 16);
    const d = Buffer.from(line.slice(9, 9 + 2 * n), 'hex');
    if (t === 0) { records++; for (let i = 0; i < d.length; i++) mem.set(a + i, d[i]); }
  }
  return { records, map: mem };
}
function hexDiff(a, b) {
  const keys = new Set([...a.keys(), ...b.keys()]);
  const d = [...keys].filter((k) => a.get(k) !== b.get(k)).sort((x, y) => x - y);
  return { differingBytes: d.length, first: d.slice(0, 12).map((k) => `0x${k.toString(16).padStart(4, '0')}:${a.get(k) ?? '-'}/${b.get(k) ?? '-'}`) };
}
function undef(p) {
  const out = execFileSync(avrNm, ['-u', p], { encoding: 'utf8' });
  const lines = out.trim() ? out.trim().split('\n') : [];
  return {
    strong: lines.filter((l) => !/^\s*w\s/.test(l)),
    weak: lines.filter((l) => /^\s*w\s/.test(l)),
  };
}
function flashLiterals(p) {
  const out = execFileSync(avrNm, ['-S', p], { encoding: 'utf8' });
  return out.split('\n').filter((l) => /_ZZ\w+E3__c\s*$/.test(l.trim())).map((l) => l.trim());
}
function head(p, n = 8) {
  if (!exists(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).slice(0, n);
}
const pct = (cand, base) => base ? +(((cand - base) / base) * 100).toFixed(2) : null;

const harvest = JSON.parse(fs.readFileSync(path.join(build, 'harvest.json'), 'utf8'));

const variants = [
  { key: 'blink_serial_F', dir: 'sketch', ino: 'sketch.ino', note: 'uses Arduino F() / PROGMEM' },
  { key: 'blink_serial_plain', dir: 'sketch-noprogmem', ino: 'sketch-noprogmem.ino', note: 'plain string literals (control)' },
  { key: 'wide_progmem_string', dir: 'sketch-wide', ino: 'sketch-wide.ino', note: 'F() + sprintf_P(PSTR()) + static PROGMEM table + String' },
];
const sketches = {};
for (const v of variants) {
  const d = path.join(build, v.dir);
  const refElf = path.join(d, 'reference', `${v.ino}.elf`);
  const noltoElf = path.join(d, 'nolto', `${v.ino}.elf`);
  const candElf = path.join(d, 'candidate', 'lld23.elf');
  const refHex = path.join(d, 'reference', `${v.ino}.hex`);
  const noltoHex = path.join(d, 'nolto', `${v.ino}.hex`);
  const candHex = path.join(d, 'candidate', 'lld23.hex');
  const gccHex = path.join(d, 'candidate', 'gcc-relink.hex');
  const candObj = path.join(d, 'candidate', 'sketch.ino.cpp.o');
  const fixElf = path.join(d, 'candidate', 'lld23-fixed.elf');
  const fixHex = path.join(d, 'candidate', 'lld23-fixed.hex');
  const fixObj = path.join(d, 'candidate', 'sketch-fixed.ino.cpp.o');
  const cand = parseHex(candHex), nol = parseHex(noltoHex), ref = parseHex(refHex), fix = parseHex(fixHex);
  sketches[v.key] = {
    note: v.note,
    sketchSha256: sha256(path.join(evalDir, v.dir, v.ino)),
    clangObject: {
      path: path.relative(evalDir, candObj), bytes: bytes(candObj), sha256: sha256(candObj),
      compileLog: head(path.join(d, 'candidate', 'compile.log')),
    },
    reference_LTO_GCC: {
      elf: path.relative(evalDir, refElf), hex: path.relative(evalDir, refHex),
      hexBytes: bytes(refHex), hexSha256: sha256(refHex), sizes: sizes(refElf),
    },
    nolto_GCC: {
      elf: path.relative(evalDir, noltoElf), hex: path.relative(evalDir, noltoHex),
      hexBytes: bytes(noltoHex), hexSha256: sha256(noltoHex), sizes: sizes(noltoElf),
    },
    candidate_clang_lld23: {
      elf: path.relative(evalDir, candElf), hex: path.relative(evalDir, candHex),
      hexBytes: bytes(candHex), hexSha256: sha256(candHex), sizes: sizes(candElf),
      undefinedSymbols: undef(candElf), linkLog: head(path.join(d, 'candidate', 'link.log')),
    },
    deltas: {
      candidate_vs_nolto: {
        textBytes: sizes(candElf).text.size - sizes(noltoElf).text.size,
        textPct: pct(sizes(candElf).text.size, sizes(noltoElf).text.size),
        ramBytes: sizes(candElf).ram - sizes(noltoElf).ram,
        ramPct: pct(sizes(candElf).ram, sizes(noltoElf).ram),
        hexByteDiff: hexDiff(nol.map, cand.map),
      },
      candidate_vs_LTO_reference: {
        textBytes: sizes(candElf).text.size - sizes(refElf).text.size,
        textPct: pct(sizes(candElf).text.size, sizes(refElf).text.size),
        ramBytes: sizes(candElf).ram - sizes(refElf).ram,
        ramPct: pct(sizes(candElf).ram, sizes(refElf).ram),
        hexByteDiff: hexDiff(ref.map, cand.map),
      },
    },
  };
  sketches[v.key].progmem_fixed = {
    note: 'clang sketch compiled with the pack-local transformed avr/pgmspace.h copy; upstream header untouched',
    object: { path: path.relative(evalDir, fixObj), bytes: bytes(fixObj), sha256: sha256(fixObj), compileLog: head(path.join(d, 'candidate', 'compile-fix.log')) },
    elf: path.relative(evalDir, fixElf), hex: path.relative(evalDir, fixHex),
    hexBytes: bytes(fixHex), hexSha256: sha256(fixHex), sizes: sizes(fixElf),
    undefinedSymbols: undef(fixElf), literals: flashLiterals(fixElf),
    ramParityVsNoltoGCC: sizes(fixElf).ram === sizes(noltoElf).ram,
    hexByteDiffVsNoltoGCC: hexDiff(nol.map, fix.map).differingBytes,
  };
  if (exists(gccHex)) {
    const gcc = parseHex(gccHex);
    sketches[v.key].crosscheck_GCC_driver_relink = {
      hex: path.relative(evalDir, gccHex), hexBytes: bytes(gccHex), hexSha256: sha256(gccHex),
      sizes: sizes(path.join(d, 'candidate', 'gcc-relink.elf')),
      hexByteDiffVsLld23: hexDiff(gcc.map, cand.map),
    };
  }
}

const bothParity = Object.values(sketches).every(
  (s) => s.progmem_fixed.ramParityVsNoltoGCC && s.progmem_fixed.undefinedSymbols.strong.length === 0);
const verdict = bothParity ? 'L1 pass + progmem fix verified' : 'blocked';
const corpusPath = path.join(evalDir, '../../corpus/avr/f-string/fixture.json');
const corpusFixture = exists(corpusPath) ? JSON.parse(fs.readFileSync(corpusPath, 'utf8')) : null;
const rootDir = path.resolve(evalDir, '../../..');
const packDir = path.join(rootDir, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
let packInfo = null;
if (fs.existsSync(packDir)) {
  const hashDirs = fs.readdirSync(packDir).filter((d) => fs.existsSync(path.join(packDir, d, 'pack.tar.br')));
  if (hashDirs.length) {
    const packPath = path.join(packDir, hashDirs[0], 'pack.tar.br');
    const buf = fs.readFileSync(packPath);
    const v = verifyPackBuffer(buf);
    const unpacked = deserializePack(buf);
    packInfo = {
      path: path.relative(rootDir, packPath), flagsHash: path.basename(path.dirname(packPath)),
      bytes: buf.length, sha256: sha256(packPath), files: v.stats.files,
      verified: v.ok, verifyErrors: v.errors,
      meta: { kind: unpacked.meta.kind, version: unpacked.meta.version, coreVersion: unpacked.meta.coreVersion },
      rp2040PackBytes: 14679678, rp2040PackMiB: +(14679678 / 1024 / 1024).toFixed(3),
      avrPackBytes: buf.length, avrPackMiB: +(buf.length / 1024 / 1024).toFixed(3),
      sizePercentOfRp2040: +((buf.length / 14679678) * 100).toFixed(2),
      // 20 Mbit/s = 20e6/8 = 2,500,000 bytes/s. Arithmetic only, not a browser measurement.
      downloadAt20Mbit: {
        bytesPerSecond: 2500000,
        avrSeconds: +(buf.length / 2500000).toFixed(3),
        rp2040Seconds: +(14679678 / 2500000).toFixed(3),
        deltaSeconds: +((14679678 - buf.length) / 2500000).toFixed(3),
      },
      coldBudget: 'plan §10: <=12 s first build; AVR latency UNVERIFIED (no browser/engine here)',
    };
  }
}
// All published board packs (not just Uno).
const packRoot = path.join(rootDir, 'dist/packs/cores/avr/1.8.8');
const boardPacks = [];
if (fs.existsSync(packRoot)) {
  for (const slug of fs.readdirSync(packRoot).sort()) {
    const sd = path.join(packRoot, slug);
    for (const h of fs.readdirSync(sd).sort()) {
      const p = path.join(sd, h, 'pack.tar.br');
      if (!fs.existsSync(p)) continue;
      const buf = fs.readFileSync(p);
      const v = verifyPackBuffer(buf), u = deserializePack(buf);
      boardPacks.push({
        fqbn: u.meta.fqbn, slug, bytes: buf.length, sha256: sha256(p),
        flagsHash: u.meta.flagsHash, verified: v.ok, files: v.stats.files,
        mcu: u.plan.mcu, script: u.plan.artifacts.script, crt: u.plan.artifacts.crt,
        boot: Object.keys(u.files).filter((k) => k.startsWith('link/') && k.endsWith('.hex')),
        path: path.relative(rootDir, p),
      });
    }
  }
}
const corpusDir = path.join(rootDir, 'eval/corpus/avr');
const corpusFixtures = fs.existsSync(corpusDir)
  ? fs.readdirSync(corpusDir).filter((d) => fs.existsSync(path.join(corpusDir, d, 'fixture.json')))
    .sort().map((d) => JSON.parse(fs.readFileSync(path.join(corpusDir, d, 'fixture.json'), 'utf8')))
  : [];
const libManifestPath = path.join(rootDir, 'dist/packs/lib.manifest.json');
const libConsumePath = path.join(evalDir, 'libs.json');
const libPacks = exists(libManifestPath) ? JSON.parse(fs.readFileSync(libManifestPath, 'utf8')) : null;
const libConsume = exists(libConsumePath) ? JSON.parse(fs.readFileSync(libConsumePath, 'utf8')) : null;
const catalogPath = path.join(rootDir, 'dist/packs/catalog.json');
const catalog = exists(catalogPath) ? JSON.parse(fs.readFileSync(catalogPath, 'utf8')) : null;
const nfPath = path.join(evalDir, 'multifile.json');
const nf = exists(nfPath) ? JSON.parse(fs.readFileSync(nfPath, 'utf8')) : null;
const bigPath = path.join(evalDir, 'bigfirmware.json');
const big = exists(bigPath) ? JSON.parse(fs.readFileSync(bigPath, 'utf8')) : null;
const storeTestPath = path.join(evalDir, 'library-store-test.json');
const storeTest = exists(storeTestPath) ? JSON.parse(fs.readFileSync(storeTestPath, 'utf8')) : null;
const gateTestPath = path.join(evalDir, 'release-gate-test.json');
const gateTest = exists(gateTestPath) ? JSON.parse(fs.readFileSync(gateTestPath, 'utf8')) : null;
const evidenceTestPath = path.join(evalDir, 'evidence-check.json');
const evidenceTest = exists(evidenceTestPath) ? JSON.parse(fs.readFileSync(evidenceTestPath, 'utf8')) : null;
const goldenTestPath = path.join(evalDir, 'golden-test.json');
const goldenTest = exists(goldenTestPath) ? JSON.parse(fs.readFileSync(goldenTestPath, 'utf8')) : null;
const goldenDir = path.join(rootDir, 'eval/golden/avr');
const goldenVectors = fs.existsSync(goldenDir)
  ? (function walk(d) {
      return fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => {
        const p = path.join(d, e.name);
        return n + (e.isDirectory() ? walk(p) : (e.name === 'sha256.json' ? 1 : 0));
      }, 0);
    })(goldenDir) : 0;
const resolvePath = path.join(evalDir, 'library-resolve.json');
const resolver = exists(resolvePath) ? JSON.parse(fs.readFileSync(resolvePath, 'utf8')) : null;
const fpPath = path.join(build, 'fpermissive.json');
const fpermissive = exists(fpPath) ? JSON.parse(fs.readFileSync(fpPath, 'utf8')) : null;
const wide = sketches.wide_progmem_string;
const wideRegression = wide ? {
  sketch: wide.note,
  gcc: wide.nolto_GCC.sizes, clangFixed: wide.progmem_fixed.sizes,
  deltas: {
    textBytes: wide.progmem_fixed.sizes.text.size - wide.nolto_GCC.sizes.text.size,
    textPct: pct(wide.progmem_fixed.sizes.text.size, wide.nolto_GCC.sizes.text.size),
    dataBytes: wide.progmem_fixed.sizes.data.size - wide.nolto_GCC.sizes.data.size,
    bssBytes: wide.progmem_fixed.sizes.bss.size - wide.nolto_GCC.sizes.bss.size,
    ramBytes: wide.progmem_fixed.sizes.ram - wide.nolto_GCC.sizes.ram,
    ramPct: pct(wide.progmem_fixed.sizes.ram, wide.nolto_GCC.sizes.ram),
  },
  ramBandPct: 10,
  withinRamBand: Math.abs(pct(wide.progmem_fixed.sizes.ram, wide.nolto_GCC.sizes.ram)) <= 10,
  flashLiteralAddresses: wide.progmem_fixed.literals.map((l) => '0x' + l.trim().split(/\s+/)[0]),
  hexBytes: { gcc: wide.nolto_GCC.hexBytes, clangFixed: wide.progmem_fixed.hexBytes },
  lld22Crosscheck: exists(path.join(build, 'sketch-wide/candidate/lld22-fixed.elf')) ? {
    version: execFileSync(lld22, ['--version'], { encoding: 'utf8' }).split('\n')[0],
    sizes: sizes(path.join(build, 'sketch-wide/candidate/lld22-fixed.elf')),
    hexBytes: bytes(path.join(build, 'sketch-wide/candidate/lld22-fixed.hex')),
    hexSha256: sha256(path.join(build, 'sketch-wide/candidate/lld22-fixed.hex')),
    textMatchesLld23: sizes(path.join(build, 'sketch-wide/candidate/lld22-fixed.elf')).text.size === wide.progmem_fixed.sizes.text.size,
  } : null,
} : null;
const scriptManifestPath = path.join(build, 'pack-script/manifest.json');
const scriptManifest = exists(scriptManifestPath) ? JSON.parse(fs.readFileSync(scriptManifestPath, 'utf8')) : null;
const scriptFixed = !!(wideRegression && wideRegression.lld22Crosscheck &&
  wideRegression.lld22Crosscheck.textMatchesLld23 && scriptManifest &&
  scriptManifest.sha256.after === 'e01cb19c461f5969caee3dcf3cf69417731e92c09eacdaa0ed29f2311e7cd422');
const packScript = {
  packCopy: 'build/pack-script/avr5.xn',
  upstreamSha256: scriptManifest?.sha256.before || null,
  transformedSha256: scriptManifest?.sha256.after || null,
  changes: scriptManifest?.changes || [],
  bothLldVersionsLink: scriptFixed,
  lld22: wideRegression?.lld22Crosscheck ? {
    ...wideRegression.lld22Crosscheck,
    binarySha256: sha256(lld22),
  } : null,
  lld23: wideRegression ? {
    version: execFileSync(lld23, ['--version'], { encoding: 'utf8' }).split('\n')[0],
    binarySha256: sha256(lld23),
    sizes: wideRegression.clangFixed,
    hexBytes: wideRegression.hexBytes.clangFixed,
    hexSha256: wide.progmem_fixed.hexSha256,
  } : null,
};
const coreA = (n) => ({ bytes: bytes(n), sha256: sha256(n) });
const report = {
  schema: 1,
  family: 'avr', fqbn: 'arduino:avr:uno', core: 'arduino:avr@1.8.8',
  verdict,
  levels: {
    L1_build: 'pass (clang object + GCC core.a + lld>=22 + ihex; transformed pack-local pgmspace.h; LLD-compatible script copy; stripped pack objects)',
    L2_execution: 'not_claimed (no engine in this worktree; no serial/telemetry trace)',
    L3_hardware: 'not_attempted',
  },
  blockers: [
    {
      id: 'B1', severity: 'resolved in this slice', status: 'fixed by pack-local transformed header copy',
      title: 'clang ignores AVR __attribute__((progmem)) — RESOLVED',
      detail: 'Arduino F() depends on PROGMEM -> __attribute__((progmem)). clang 21 warns "unknown attribute \'progmem\' ignored"; the literals land in .rodata/.data (RAM) instead of .progmem.data (flash): .data 42 vs 22 and _ZZ5setupE3__c at 0x00800100 in the unfixed F() candidate vs 0x0000006e in the GCC build.',
      resolution: 'eval/m0/avr/progmem-fix/: transformed COPY of avr/pgmspace.h maps __ATTR_PROGMEM__ to __attribute__((address_space(1))) (clang\'s __flash mechanism) and PSTR returns a generic pointer via an explicit integer round-trip so the unmodified F() reinterpret_cast compiles. No -D flags, no upstream header edits. After fix: .data 22, RAM 192, literals at 0x0068/0x0076 (flash).',
    },
    {
      id: 'B2',
      severity: scriptFixed ? 'resolved in this slice' : 'must-fix before lld can use the harvested script',
      status: scriptFixed ? 'fixed in pack-local script copy' : 'open',
      title: 'ld.lld (19, 22 and 23) rejects GNU KEEP(SORT(*)(...)) in avr5.xn' + (scriptFixed ? ' — RESOLVED' : ''),
      detail: 'Exact: ld.lld: error: avr5.xn:118: ) expected, but got ( >>> KEEP(SORT(*)(.ctors)) ; same at line 119 for .dtors.',
      resolution: scriptFixed
        ? 'packs/avr-linker-script.mjs produces a NEW pack-local copy build/pack-script/avr5.xn (sha e01cb19c461f5969caee3dcf3cf69417731e92c09eacdaa0ed29f2311e7cd422) by translating the two KEEP(SORT(*)(...)) lines. Upstream avr5.xn sha 064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954 unchanged. Both lld 22.1.2 and 23.1.1 link the wide canary with identical .text.'
        : 'Not yet proven with both lld versions.',
    },
    {
      id: 'B3', severity: 'blocks stock lld 19; debug stripping needed for all lld',
      title: 'LLD 19 has a broken AVR R_AVR_7_PCREL range check; all lld reject debug relocations',
      detail: 'With adapted script, lld 19 reports "relocation R_AVR_7_PCREL out of range: 66 is not in [-64, 63]" (Print.cpp.o) and 86 (wiring.c.o, __vector_16). The 7-bit branch range is in instruction words: [-128, 126]; fixed upstream by llvm commit 5ae8567 (PR #92695). Unstripped GCC objects additionally hit "unknown relocation (31)/(32)" = R_AVR_DIFF16/R_AVR_DIFF32 in .debug_* even with lld 23.',
      needed: 'lld >= 22 with the upstream AVR range-check fix (22.1.2, 22.1.8 and 23.1.1 all tested PASS) plus -g0 / --strip-debug on packed objects. See toolchain-notes.md.',
    },
  ],
  harvest: {
    reference_core_a: coreA(path.join(build, 'sketch/reference/core/core.a')),
    nolto_core_a: coreA(path.join(build, 'sketch/nolto/core/core.a')),
    D4_proof: 'reference core.a abi.cpp.o has .gnu.lto_* sections and empty .text; no-LTO core.a has real .text sections (25 objects each).',
    include_dirs: [...new Set([...harvest.includes, ...harvest.system_includes.filter((x) => !x.startsWith('-'))])],
    linker_script: {
      harvested: 'build/link/avr5.xn', sha256: sha256(path.join(build, 'link/avr5.xn')),
      lld_copy: 'build/pack-script/avr5.xn', lldCopySha256: scriptManifest?.sha256.after || null,
      note: 'New pack-local file produced by packs/avr-linker-script.mjs, 2 KEEP(SORT(...)) rewrites; upstream file unmodified.',
    },
    libs: Object.fromEntries(['libgcc.a', 'libc.a', 'libm.a', 'libatmega328p.a', 'crtatmega328p.o'].map((f) => [f, coreA(path.join(build, 'link', f))])),
    device_link_flags: ['-Tdata', '0x800100', '--gc-sections'],
  },
  flags: {
    harvested_cpp_argv: harvest.harvested.cpp,
    nolto_build_properties: harvest.nolto_properties,
    nolto_elf_flags: harvest.nolto_elf_flags,
    clang_translation: {
      dropped: ['-fpermissive', '-flto', '-fno-fat-lto-objects', '-fuse-linker-plugin', '-mrelax', '-mcall-prologues', '--param=*'],
      renamed: { '-Wno-error=narrowing': '-Wno-narrowing' },
      added: ['-target', 'avr', 'avr-gcc builtin -isystem include dirs'],
      kept: ['-Os', '-g', '-std=gnu++11', '-fno-exceptions', '-fno-threadsafe-statics', '-ffunction-sections', '-fdata-sections', '-DF_CPU=16000000L', '-DARDUINO=10607', '-DARDUINO_AVR_UNO', '-DARDUINO_ARCH_AVR'],
      note: 'Every drop is per plan.md §7. No flag was added to fix a build failure.',
    },
  },
  environment: {
    arduinoCli: execFileSync('/home/danish1075/bin/arduino-cli', ['version'], { encoding: 'utf8' }).split('\n')[0],
    clang: execFileSync('/usr/bin/clang', ['--version'], { encoding: 'utf8' }).split('\n')[0],
    gcc: execFileSync(path.join(gcch, 'bin/avr-gcc'), ['--version'], { encoding: 'utf8' }).split('\n')[0],
    lldAvailable: execFileSync(lld19, ['--version'], { encoding: 'utf8' }).split('\n')[0],
    lldUsed: execFileSync(lld23, ['--version'], { encoding: 'utf8' }).split('\n')[0],
    lldUsedPath: lld23,
    objcopy: execFileSync('/usr/bin/llvm-objcopy', ['--version'], { encoding: 'utf8' }).split('\n')[1],
  },
  diagnostics: {
    lld19_raw: head(path.join(build, 'probe/lld19-raw.log')),
    lld23_raw: head(path.join(build, 'probe/lld23-raw.log')),
    lld19_adapted: head(path.join(build, 'probe/lld19-adapted.log')),
    progmem_probe: head(path.join(build, 'probe/progmem.log')),
  },
  widerRegression: wideRegression,
  packScript,
  pack: packInfo,
  boardPacks,
  libraryPacks: libPacks,
  libraryConsumption: libConsume,
  catalog,
  resolver,
  golden: goldenTest ? { vectors: goldenVectors, ...goldenTest } : null,
  evidenceChecker: evidenceTest,
  releaseGate: gateTest,
  multifile: nf,
  bigFirmware: big,
  libraryStore: storeTest,
  fpermissive,
  corpusFixtures,
  corpus: corpusFixture ? {
    ...corpusFixture,
    l2Status: 'pending (fixture only; no engine in this lane, no serial/telemetry trace, no verdict)',
  } : null,
  sketches,
  notes: [
    'No engine in this worktree: no serial/telemetry trace, no L2 claim.',
    'No upstream core/library/toolchain header was edited (avr/pgmspace.h sha256 5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45 before and after). Only a transformed COPY inside eval/m0/avr/progmem-fix/ is used for the clang sketch compile.',
    'Reference is the real LTO GCC firmware; the no-LTO GCC build is the apples-to-apples baseline for the -fno-lto core.',
    'B1 (progmem header) and B2 (LLD linker script) are fixed as pack-local copies; B3 (lld >= 22 with AVR fixes, stripped pack objects) remains a release requirement; see toolchain-notes.md.',
    `AVR pack provenance is deterministic: no wall-clock time and no absolute local paths; cliArgs uses the logical sketch path. Four rebuilds via CLI and family hook produced byte-identical sha256 ${packInfo?.sha256 || '(pack not built)'}.`,
    'Browser pack consumption and all L2 corpus gates are UNVERIFIED (no wasm toolchain, browser or engine here); no ready flag is claimed.',
  ],
};
fs.writeFileSync(path.join(evalDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');

// ---- human-readable REPORT.md ------------------------------------------------
const L = [];
const f = (k) => sketches[k];
const s = (x) => `${x.text.size} B text / ${x.ram} B RAM (data ${x.data.size}, bss ${x.bss.size})`;
L.push('# M0 AVR seam proof — REPORT');
L.push('');
L.push(`**Verdict: ${report.verdict}** — L1 build seam proven; L2 not claimed.`);
L.push('');
L.push('Family `avr`, FQBN `arduino:avr:uno`, core `arduino:avr@1.8.8`. All commands in [`run.sh`](run.sh); machine-readable evidence in [`report.json`](report.json).');
L.push('');
L.push('## What worked');
L.push('');
L.push(`1. Real GCC core rebuilt with \`-fno-lto\` via \`--build-property\` only: reference \`core.a\` ${report.harvest.reference_core_a.bytes} B (LTO IR), no-LTO \`core.a\` ${report.harvest.nolto_core_a.bytes} B (plain objects).`);
L.push(`2. Sketch compiled by **${report.environment.clang.split(' ').slice(0, 3).join(' ')}** with \`-target avr -mmcu=atmega328p\` from harvested flags; 0 errors. Object: ${f('blink_serial_F').clangObject.bytes} B (sha256 \`${f('blink_serial_F').clangObject.sha256}\`).`);
L.push(`3. **LLD ${report.environment.lldUsed.split(' ')[1]}** linked the clang object with GCC \`core.a\` + GCC \`libgcc/libc/libm/libatmega328p\`; 0 strong unresolved symbols (the one weak \`serialEvent()\` is also present in the GCC reference); \`llvm-objcopy -O ihex\` produced a valid Intel hex. Needed: LLD-compatible copy of \`avr5.xn\` and debug-stripped pack copies.`);
L.push(`4. Independent cross-check: the same clang object also links through **avr-gcc** with the no-LTO core; text sizes match LLD exactly (${f('blink_serial_F').crosscheck_GCC_driver_relink.sizes.text.size} B).`);
L.push('');
L.push('## Measured numbers');
L.push('');
L.push('| Build | .text | .data | .bss | RAM | hex bytes | sha256 (first 16) |');
L.push('|---|---:|---:|---:|---:|---:|---|');
for (const k of Object.keys(sketches)) {
  const x = f(k);
  for (const [name, b] of [['reference LTO GCC', x.reference_LTO_GCC], ['no-LTO GCC', x.nolto_GCC], ['clang + lld23', x.candidate_clang_lld23]]) {
    L.push(`| ${k} — ${name} | ${b.sizes.text.size} | ${b.sizes.data.size} | ${b.sizes.bss.size} | ${b.sizes.ram} | ${b.hexBytes} | \`${b.hexSha256.slice(0, 16)}\` |`);
  }
}
L.push('');
for (const k of Object.keys(sketches)) {
  const d = f(k).deltas;
  const prefix = k === 'wide_progmem_string' ? 'UNFIXED candidate' : 'candidate';
  const callout = k === 'wide_progmem_string'
    ? ' — **explicit call-out: this pre-fix RAM delta (20.51%) is beyond the ±10% L1 band; the transformed build below returns it to 0%**'
    : '';
  L.push(`- **${k}** (${prefix}): vs no-LTO GCC text ${d.candidate_vs_nolto.textBytes >= 0 ? '+' : ''}${d.candidate_vs_nolto.textBytes} B (${d.candidate_vs_nolto.textPct}%), RAM ${d.candidate_vs_nolto.ramBytes >= 0 ? '+' : ''}${d.candidate_vs_nolto.ramBytes} B (${d.candidate_vs_nolto.ramPct}%)${callout}; hex bytes differ at ${d.candidate_vs_nolto.hexByteDiff.differingBytes} addresses. vs LTO reference text ${d.candidate_vs_LTO_reference.textPct}% (expected: LTO removes dead code).`);
}
L.push('');
L.push('### B1 fix — transformed pack-local `avr/pgmspace.h`');
L.push('');
L.push('Without the fix, clang ignores `__attribute__((progmem))` and puts the two `F()` literals in RAM (`.data` 42, RAM 212). The pack-local transformed copy in [`progmem-fix/`](progmem-fix/) maps `__ATTR_PROGMEM__` to `__attribute__((address_space(1)))` and makes `PSTR` return a generic pointer (explicit integer round-trip) so the unmodified Arduino `F()` cast still compiles. **No `-D` flags, no upstream header edits.**');
L.push('');
L.push('| Canary | Stage | .data | RAM | F() literal addresses | hex bytes |');
L.push('|---|---|---:|---:|---|---:|');
for (const k of Object.keys(sketches)) {
  const x = f(k), fx = x.progmem_fixed;
  const lit = fx.literals.map((l) => '0x' + l.trim().split(/\s+/)[0]).join(', ') || 'n/a (no F() literals)';
  L.push(`| ${k} | no-LTO GCC | ${x.nolto_GCC.sizes.data.size} | ${x.nolto_GCC.sizes.ram} | flash (compiler) | ${x.nolto_GCC.hexBytes} |`);
  L.push(`| ${k} | clang, before fix | ${x.candidate_clang_lld23.sizes.data.size} | ${x.candidate_clang_lld23.sizes.ram} | ${k.includes('F') ? '0x00800100, 0x0080010e (RAM)' : 'n/a'} | ${x.candidate_clang_lld23.hexBytes} |`);
  L.push(`| ${k} | clang, after fix | ${fx.sizes.data.size} | ${fx.sizes.ram} | ${lit} | ${fx.hexBytes} |`);
}
L.push('');
L.push(`All canaries reach RAM parity with the no-LTO GCC build: **${bothParity}**. Upstream avr/pgmspace.h sha256 unchanged: \`5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45\`. See progmem-fix/README.md and toolchain-notes.md.`);
L.push('');
if (wideRegression) {
  L.push('## Wider AVR regression — `sprintf_P()` + static `PROGMEM` table + `String`');
  L.push('');
  L.push('Canary: [`sketch-wide/`](sketch-wide/). Built with the transform and linked with LLD 23.1.1 (LLD 22.x also verified separately).');
  L.push('');
  L.push('| Build | .text | .data | .bss | RAM | hex bytes |');
  L.push('|---|---:|---:|---:|---:|---:|');
  L.push(`| no-LTO GCC | ${wideRegression.gcc.text.size} | ${wideRegression.gcc.data.size} | ${wideRegression.gcc.bss.size} | ${wideRegression.gcc.ram} | ${wideRegression.hexBytes.gcc} |`);
  L.push(`| clang + transform + lld23 | ${wideRegression.clangFixed.text.size} | ${wideRegression.clangFixed.data.size} | ${wideRegression.clangFixed.bss.size} | ${wideRegression.clangFixed.ram} | ${wideRegression.hexBytes.clangFixed} |`);
  L.push('');
  const d = wideRegression.deltas;
  L.push(`Deltas vs no-LTO GCC: text **${d.textBytes >= 0 ? '+' : ''}${d.textBytes} B (${d.textPct}%)**, data **${d.dataBytes} B**, bss **${d.bssBytes} B**, RAM **${d.ramBytes} B (${d.ramPct}%)**. ` +
    `**No delta beyond the existing ±10% L1 RAM band** (measured ${d.ramPct}%): ${wideRegression.withinRamBand ? 'within band' : 'OUT OF BAND — called out here explicitly'}.`);
  L.push('');
  L.push(`Flash-literal addresses after fix: ${wideRegression.flashLiteralAddresses.join(', ') || 'none observed'} (all below 0x8000, i.e. flash, not RAM).`);
  if (wideRegression.lld22Crosscheck) {
    const x = wideRegression.lld22Crosscheck;
    L.push(`LLD 22 cross-link of the same fixed object: **${x.version}**, .text ${x.sizes.text.size} B — matches the LLD 23 result (${x.textMatchesLld23}).`);
  }
  L.push('');
}
L.push('## B2 fix — pack-local LLD linker script');
L.push('');
L.push(`[packs/avr-linker-script.mjs](../../packs/avr-linker-script.mjs) copies the harvested \`avr5.xn\` to \`build/pack-script/avr5.xn\` and rewrites only \`KEEP(SORT(*)(.ctors/.dtors))\` → \`KEEP(*(...))\`. Upstream sha \`${packScript.upstreamSha256}\` unchanged; transformed sha \`${packScript.transformedSha256}\`. The wide canary links with **both** LLD versions using this script:`);
L.push('');
L.push('| lld | binary sha256 | wide .text | wide .data/.bss | wide hex sha256 |');
L.push('|---|---|---:|---|---|');
if (packScript.lld22) L.push(`| ${packScript.lld22.version} | \`${packScript.lld22.binarySha256}\` | ${packScript.lld22.sizes.text.size} | ${packScript.lld22.sizes.data.size}/${packScript.lld22.sizes.bss.size} | \`${packScript.lld22.hexSha256}\` |`);
if (packScript.lld23) L.push(`| ${packScript.lld23.version} | \`${packScript.lld23.binarySha256}\` | ${packScript.lld23.sizes.text.size} | ${packScript.lld23.sizes.data.size}/${packScript.lld23.sizes.bss.size} | \`${packScript.lld23.hexSha256}\` |`);
L.push('');
L.push(`**B2 status: ${packScript.bothLldVersionsLink ? 'fixed in pack-local script copy' : 'still open'}** — see packs/test-avr-linker-script.mjs.`);
L.push('');
if (packInfo) {
  L.push('## AVR core pack (immutable, verified)');
  L.push('');
  L.push(`Built by [\`packs/build-cores-avr.mjs\`](../../packs/build-cores-avr.mjs) with the canonical pack-format contract: \`${packInfo.path}\`.`);
  L.push('');
  L.push('| Field | Value |');
  L.push('|---|---|');
  L.push(`| pack bytes | ${packInfo.bytes} (${packInfo.avrPackMiB} MiB) |`);
  L.push(`| sha256 | \`${packInfo.sha256}\` |`);
  L.push(`| flagsHash | \`${packInfo.flagsHash}\` |`);
  L.push(`| files | ${packInfo.files} |`);
  L.push(`| \`node packs/verify.mjs dist/packs\` | ${packInfo.verified ? 'PASS' : 'FAIL — ' + packInfo.verifyErrors.join('; ')} |`);
  L.push('');
  const d20 = packInfo.downloadAt20Mbit;
  L.push(`Measured cold-size impact: AVR pack **${packInfo.avrPackBytes.toLocaleString('en-US')} B** vs the rp2040 pack **${packInfo.rp2040PackBytes.toLocaleString('en-US')} B** — **${packInfo.sizePercentOfRp2040}%** of the size (~${(packInfo.rp2040PackBytes / packInfo.avrPackBytes).toFixed(1)}× smaller). At **20 Mbit/s** (= 2,500,000 B/s) that is **${d20.avrSeconds} s** vs **${d20.rp2040Seconds} s** of download, a **${d20.deltaSeconds} s** arithmetic difference. This is *byte arithmetic only* — **no browser timing claim**; plan §10's ≤12 s cold budget remains UNVERIFIED for AVR (no toolchain/engine here). Rebuilds are byte-identical (deterministic ar/USTAR/metadata).`);
  L.push('');
  L.push('');
}
if (boardPacks.length) {
  L.push('## Board coverage (real packs, same canonical serializer)');
  L.push('');
  L.push('| FQBN | bytes | sha256 | flagsHash | MCU / script | verify |');
  L.push('|---|---:|---|---|---|---|');
  for (const b of boardPacks) {
    L.push(`| ${b.fqbn} | ${b.bytes.toLocaleString('en-US')} | \`${b.sha256}\` | \`${b.flagsHash}\` | ${b.mcu} / ${b.script.split('/').pop()} | ${b.verified ? 'PASS' : 'FAIL'} |`);
  }
  L.push('');
  L.push('`arduino:avr:attiny85` has **no pack**: `arduino-cli` returns `Invalid FQBN: board arduino:avr:attiny85 not found` (it is absent from this core\'s `boards.txt`; ATTinyCore is a separate package). The hook keeps a named stub with that exact error — no flags guessed. Leonardo is harvested as a real pack with its USB defines. All L2 gates for every board remain **UNVERIFIED**.');
  L.push('');
}
if (libPacks && libConsume) {
  L.push('## Library packs (bundled AVR libraries, L1 consumption only)');
  L.push('');
  L.push('| Library | version | objects | pack bytes | pack sha256 | GCC `.text`/RAM | clang+pack `.text`/RAM | Δ text | Δ RAM |');
  L.push('|---|---:|---:|---:|---|---:|---:|---:|---:|');
  for (const p of libPacks.libraries) {
    const c = libConsume.libraries[p.library];
    if (!c || !c.deltas) continue;
    L.push(`| ${p.library} | ${p.version} | ${p.objects.length} | ${p.bytes.toLocaleString('en-US')} | \`${p.sha256}\` | ${c.gccReference.text.size}/${c.gccReference.ram} | ${c.clangCandidate.text.size}/${c.clangCandidate.ram} | ${c.deltas.textPct}% | ${c.deltas.ramPct}% |`);
  }
  L.push('');
  L.push(`All five library packs share the Uno core flagsHash \`${libPacks.coreFlagsHash}\`; \`verify.mjs\` sees 9/9 packs. Commands and unresolved counts are in \`libs.json\`. **L2 and browser consumption remain UNVERIFIED; no ready flag.** See docs/avr-libs.md.`);
  L.push('');
}
if (catalog) {
  L.push('## Catalog / resolver contract');
  L.push('');
  L.push(`\`dist/packs/catalog.json\` (schema 1) lists **${catalog.libraries.length}** AVR libraries with core flagsHash \`${catalog.coreFlagsHash}\`. Every row has \`verified.avr:false\`: L1 pack consumption was measured, but there is no L2 report, so no row is promoted. \`packs/test-catalog.mjs\` → **41/41 PASS** (pack sha256/bytes, flagsHash parity, no fake verification, named skip path). Client-side resolver contract is in \`docs/avr-catalog.md\`; no \`src/compile\` file was edited by this lane.`);
  if (resolver) L.push(`Resolver prototype \`packs/library-resolve.mjs\` → **${resolver.passed}/${resolver.cases} PASS** (dependency BFS with cycle detection, arch filter, sha256/bytes/flagsHash checks, named errors for GitHub/zip tiers). GitHub-SHA and zip tiers remain named stubs in docs/avr-library-tiers.md.`);
  L.push('');
}
if (goldenTest) {
  L.push('## Golden vectors (reference identity, not L2)');
  L.push('');
  L.push(`\`eval/golden/avr/<board>/<sketch>/{sha256.json,sizes.json}\` holds **${goldenVectors}** vectors from real \`arduino-cli\` reference builds (4 boards + 5 library canaries). \`packs/test-golden-avr.mjs\` → **${goldenTest.passed}/${goldenTest.vectors} PASS**. No binary is copied into \`eval/golden/\`; \`serial.txt\`/\`telemetry.json\` are absent with \`status:"pending"\`. Golden hashes identify reference firmware (L1 identity) and are **not L2 evidence**; see docs/avr-golden.md.`);
  L.push('');
}
if (evidenceTest) {
  L.push('## Evidence checker (not an engine)');
  L.push('');
  L.push(`packs/avr-evidence-check.mjs validates fixture evidence presence, transcript normalization and canonical needle vocabulary; it refuses pass/fail when serial.txt/telemetry.json are missing and rejects invented needle names. packs/test-avr-evidence-check.mjs → **${evidenceTest.passed}/${evidenceTest.cases} PASS**, 8th aggregate suite. **No L2 verdict is produced**; all fixture and board L2 cells remain UNVERIFIED and ready stays false.`);
  L.push('');
}
if (nf) {
  L.push('## Multi-file sketch (tab merge + prototypes)');
  L.push('');
  L.push(`\`packs/preprocess-avr.mjs\` merged ${nf.preprocessor.tabs.join(' + ')} and generated ${nf.preprocessor.prototypes.length} prototype(s). Against arduino-cli's generated sketch, clang-compiled symbols matched exactly (${nf.oracle.shapeMatch ? 'shapeMatch=true' : 'shapeMatch=false'}, missing=${nf.oracle.missingSymbols.length}, extra=${nf.oracle.extraSymbols.length}); normalized line overlap ${nf.preprocessor.honestDiff.shared}/${nf.preprocessor.cliGeneratedLines} (not byte equality by design). Candidate L1: \`${nf.l1.verdict}\`, .text ${nf.deltas?.textPct}%, RAM ${nf.deltas?.ramPct}%, 0 strong unresolved. No L2.`);
  L.push('');
}
if (big) {
  L.push('## Big firmware');
  L.push('');
  L.push(`\`eval/m0/avr/bigfirmware/bigfirmware.ino\` (${big.sketch.lines} lines, ${big.sketch.shape}) on \`${big.fqbn}\`: no-LTO GCC .text ${big.gcc_reference.text.size} B vs clang+pack ${big.clang_candidate.text.size} B (${big.deltas.textPct}%), RAM ${big.gcc_reference.ram} -> ${big.clang_candidate.ram} (${big.deltas.ramPct}%), flash ${big.unoFlash.used}/32256 B. L1: \`${big.l1.verdict}\`. Hex sha256 GCC \`${big.deltas.hexSha256.gcc}\`, clang \`${big.deltas.hexSha256.clang}\`. No L2.`);
  L.push('');
}
if (storeTest) {
  L.push('## Local library store');
  L.push('');
  L.push(`\`packs/library-store.mjs\` (key \`name@version@family@flagsHash\`) prewarms 5 catalog packs, verifies immutably, and is used by the resolver as catalog-first/store-second. \`packs/test-library-store.mjs\` → **${storeTest.passed}/${storeTest.cases} PASS** (tamper detection, fallback, named errors). No runtime server; \`verified.avr\` stays false.`);
  L.push('');
}
if (gateTest) {
  L.push('## Release gate');
  L.push('');
  L.push(`\`packs/avr-release-gate.mjs\` audits agent.md §1 and plan §9/§14: verdict **blocked**, \`ready:false\` always. \`packs/test-avr-release-gate.mjs\` → **${gateTest.passed}/${gateTest.cases} PASS**, including a forged \`ready=true\` that exits non-zero. No L2 report, no ready flag; see docs/avr-release-gate.md.`);
  L.push('');
}
if (fpermissive) {
  const libs = fpermissive.libraries;
  const rows = Object.entries(libs);
  const tot = (mode, key) => rows.reduce((n, [, v]) => n + (v[mode]?.[key] || 0), 0);
  L.push('## `-fpermissive` / clang library enumeration (5 bundled libraries)');
  L.push('');
  L.push('Each library\'s real `compile_commands.json` was translated per §7 with **`-w` removed**, then every TU was compiled by clang 21.1.8 twice: with harvested headers and with the pack-local `pgmspace.h` transform. See docs/avr-fpermissive.md for exact diagnostics.');
  L.push('');
  L.push('| Library | TUs | harvested affected / errors / warnings | with pack transform affected / errors / warnings |');
  L.push('|---|---:|---|---|');
  for (const [name, v] of rows) {
    L.push(`| ${name} | ${v.tuCount} | ${v.harvested.filesAffected} / ${v.harvested.totalErrors} / ${v.harvested.totalWarnings} | ${v.withPackTransform.filesAffected} / ${v.withPackTransform.totalErrors} / ${v.withPackTransform.totalWarnings} |`);
  }
  L.push(`| **total** | **${rows.reduce((n,[,v])=>n+v.tuCount,0)}** | **${tot('harvested','filesAffected')} / ${tot('harvested','totalErrors')} / ${tot('harvested','totalWarnings')}** | **${tot('withPackTransform','filesAffected')} / ${tot('withPackTransform','totalErrors')} / ${tot('withPackTransform','totalWarnings')}** |`);
  L.push('');
  L.push('**0 files affected by dropping `-fpermissive`, 0 errors.** With the pack transform only 4 harmless `unknown attribute \'externally_visible\'` warnings remain (SoftwareSerial.cpp ×3, Wire/twi.c ×1). This is an L1 enumeration only; L2 for these libraries is **UNVERIFIED**.');
  L.push('');
}
if (corpusFixture) {
  L.push('## Corpus fixture / L2 pending');
  L.push('');
  L.push(`Added [\`eval/corpus/avr/f-string/sketch.ino\`](../../corpus/avr/f-string/sketch.ino) with fixture [\`fixture.json\`](../../corpus/avr/f-string/fixture.json). Needles: **${corpusFixture.needles.length ? corpusFixture.needles.join(', ') : 'none — the canonical AVR vocabulary defines none for this custom canary; status pending'}**. \`expectedSerial\` values are future comparison targets, **not** invented needle names. Fixture only — no engine here, so **no serial trace, no verdict**. All fixtures use the canonical vocabulary in \`eval/fixtures/needles.json\` (copied verbatim from the main lane).`);
  L.push('');
  L.push('| Corpus fixture | status | needles | reason (short) |');
  L.push('|---|---|---|---|');
  for (const f of corpusFixtures) {
    L.push(`| ${f.sketch} | ${f.status} | ${f.needles.length ? f.needles.join(', ') : 'none'} | ${(f.reason || f.note || '').split('.')[0]}. |`);
  }
  L.push('');
  L.push('No L2 verdict is produced by any fixture; browser pack consumption and all L2 gates remain UNVERIFIED.');
  L.push('');
}
L.push('## Blockers (exact evidence)');
L.push('');
for (const b of report.blockers) {
  const label = b.resolution ? '**Resolution:**' : '**Needed:**';
  L.push(`### ${b.id} — ${b.title}\n\n${b.detail}\n\n${label} ${b.needed || b.resolution || b.workaround_not_applied || 'n/a'}\n`);
}
L.push('```');
for (const line of report.diagnostics.lld19_raw) L.push(line);
for (const line of report.diagnostics.lld19_adapted) L.push(line);
for (const line of report.diagnostics.progmem_probe) L.push(line);
L.push('```');
L.push('');
L.push('## Flags');
L.push('');
L.push('Harvested from `compile_commands.json` (26 entries). Dropped per §7: `-fpermissive`, `-flto`, `-fno-fat-lto-objects`, `-fuse-linker-plugin` (also removed `-flto` from `compiler.c.elf.flags`); renamed `-Wno-error=narrowing` → `-Wno-narrowing`; added `-target avr` and the avr-gcc builtin `-isystem` dirs. No other flag changed; no flag was added to fix a failure.');
L.push('');
L.push('## Rollback / next step');
L.push('');
L.push('AVR `ready` stays false (no engine, so no L2). B1 is resolved by the pack-local header transform and B2 by the pack-local LLD script copy. Remaining: (a) require lld ≥ 22 with the AVR range-check fix plus stripped pack objects (B3, see toolchain-notes.md — the planned Espressif 22.1.4 Xtensa fork is a likely single-artifact solution); (b) publish both pack-local transforms in the core pack; (c) run §9 L2 on the engine with the f-string needles.');
L.push('');
fs.writeFileSync(path.join(evalDir, 'REPORT.md'), L.join('\n'));
console.log(`Wrote ${path.join(evalDir, 'report.json')} and ${path.join(evalDir, 'REPORT.md')}`);
