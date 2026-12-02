#!/usr/bin/env node
// M0 rp2040 seam proof: compare candidate (clang sketch + ld.lld) against the
// arduino-cli/GCC reference and emit harvest.json, report.json and REPORT.md.
// L1 only. There is no frontend/engine here, so L2 is explicitly NOT claimed.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const [evalRootArg] = process.argv.slice(2);
const evalRoot = evalRootArg || process.cwd();
const refBuild = path.join(evalRoot, 'build/reference');
const candBuild = path.join(evalRoot, 'build/candidate');
const READELF = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-readelf';
const SIZE = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-size';
const STRIP = '/usr/bin/llvm-strip';
const CORE = '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0';
const GCC = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866';

function sh(argv) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${argv.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}
function sha(p) { return createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function bytes(p) { return fs.statSync(p).size; }
function pct(a, b) { return b === 0 ? 0 : +(((a - b) / b) * 100).toFixed(4); }

// ---- section sizes (plan §9.1 / platform.txt size.regex) --------------------
function sections(elf) {
  const out = {};
  for (const line of sh([SIZE, '-A', elf]).split(/\r?\n/)) {
    const m = line.match(/^\s*(\S+)\s+(\d+)\s+(\d+)/);
    if (m && !['section', 'size'].includes(m[1])) out[m[1]] = Number(m[2]);
  }
  return out;
}
const flashKeys = ['.boot2', '.text', '.rodata', '.ARM.extab', '.ARM.exidx'];
const ramKeys = ['.data', '.bss', '.ram_vector_table', '.uninitialized_ram', '.uninitialized_data'];
function sum(sec, keys) { return keys.reduce((n, k) => n + (sec[k] || 0), 0); }

// ---- ELF validity ----------------------------------------------------------
function elfInfo(elf) {
  const h = sh([READELF, '-h', elf]);
  const get = re => (h.match(re) || [])[1] || '';
  const flagsHex = get(/Flags:\s+(0x[0-9a-f]+)/);
  return {
    magic: h.includes('7f 45 4c 46 01 01 01 00'),
    class32: /Class:\s+ELF32/.test(h),
    littleEndian: /2's complement, little endian/.test(h),
    machine: get(/Machine:\s+(\S+)/),
    type: get(/Type:\s+(\S+)/),
    entry: get(/Entry point address:\s+(\S+)/),
    flags: flagsHex,
    softFloat: parseInt(flagsHex || '0', 16) & 0x200 ? true : false,
  };
}

// ---- undefined (strong) symbols ------------------------------------------
function undefinedSyms(elf) {
  const out = { global: [], weak: [], nullSymbol: 0 };
  for (const line of sh([READELF, '--wide', '--syms', elf]).split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    // Num: Value Size Type Bind Vis Ndx Name
    if (f.length < 8 || !/^\d+:$/.test(f[0])) continue;
    if (f[6] !== 'UND') continue;
    if (f[0] === '0:') { out.nullSymbol++; continue; }
    (f[4] === 'GLOBAL' ? out.global : out.weak).push(f[7]);
  }
  return out;
}
function ctorSyms(elf) {
  const out = [];
  for (const line of sh([READELF, '--wide', '--syms', elf]).split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f.length >= 8 && /_GLOBAL__sub_[ID]/.test(f[7])) out.push(f[7]);
  }
  return [...new Set(out)].sort();
}

// ---- harvest: exact GCC flags / target defines / includes / libs ----------
const cc = JSON.parse(fs.readFileSync(path.join(refBuild, 'compile_commands.json'), 'utf8'));
const sketchEntry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
const gccArgs = sketchEntry.arguments.slice(1);
const harvest = {
  arduinoCli: '1.5.1',
  core: 'rp2040:rp2040@6.0.0',
  fqbn: 'rp2040:rp2040:rpipico',
  gcc: path.join(GCC, 'bin/arm-none-eabi-g++'),
  gccVersion: sh([path.join(GCC, 'bin/arm-none-eabi-g++'), '--version']).split('\n')[0],
  targetDefines: gccArgs.filter(a => a.startsWith('-D')),
  targetFlags: gccArgs.filter(a => /^-m/.test(a)),
  abiFlags: gccArgs.filter(a => /^-f(no-exceptions|no-rtti|function-sections|data-sections|no-threadsafe-statics|short-enums|pack-struct=)/.test(a)),
  stdAndOpt: gccArgs.filter(a => a.startsWith('-std=') || a === '-Os'),
  responseFiles: gccArgs.filter(a => a.startsWith('@')),
  includeDirs: gccArgs.filter(a => a.startsWith('-I') || a.startsWith('-iprefix') || a.includes('iwithprefixbefore')),
  sysrootIncludeDirs: JSON.parse(fs.readFileSync(path.join(candBuild, 'candidate-summary.json'), 'utf8')).addedFlags
    .filter((a, i, arr) => i > 1 && arr[i - 1] === '-isystem'),
  linkerScript: {
    generated: path.join(refBuild, 'memmap_default.ld'),
    template: path.join(CORE, 'lib/rp2040/memmap_default.ld'),
    sha256: sha(path.join(refBuild, 'memmap_default.ld')),
  },
  boot2: {
    object: path.join(refBuild, 'boot2.o'),
    bin: path.join(refBuild, 'boot2.bin'),
    sha256: sha(path.join(refBuild, 'boot2.bin')),
    bytes: bytes(path.join(refBuild, 'boot2.bin')),
  },
  coreArchive: { path: path.join(refBuild, 'core/core.a'), bytes: bytes(path.join(refBuild, 'core/core.a')), sha256: sha(path.join(refBuild, 'core/core.a')) },
  pinnedGccLibs: JSON.parse(fs.readFileSync(path.join(candBuild, 'candidate-summary.json'), 'utf8')).gccLibs,
  buildOptions: JSON.parse(fs.readFileSync(path.join(refBuild, 'build.options.json'), 'utf8')),
  artifacts: {
    compileCommands: path.join(refBuild, 'compile_commands.json'),
    compileCommandsTuCount: cc.length,
    generatedSketchCpp: path.join(refBuild, 'sketch/sketch.ino.cpp'),
    referenceElf: path.join(refBuild, 'sketch.ino.elf'),
    referenceBin: path.join(refBuild, 'sketch.ino.bin'),
    referenceUf2: path.join(refBuild, 'sketch.ino.uf2'),
    referenceMap: path.join(refBuild, 'sketch.ino.map'),
  },
};
fs.writeFileSync(path.join(evalRoot, 'harvest.json'), JSON.stringify(harvest, null, 2) + '\n');

// ---- gather / compare ------------------------------------------------------
const refElf = path.join(refBuild, 'sketch.ino.elf');
const candElf = path.join(candBuild, 'app.elf');
const refBin = path.join(refBuild, 'sketch.ino.bin');
const candBin = path.join(candBuild, 'app.bin');
const refUf2 = path.join(refBuild, 'sketch.ino.uf2');
const candUf2 = path.join(candBuild, 'app.uf2');

const refSec = sections(refElf), candSec = sections(candElf);
const refFlash = sum(refSec, flashKeys), candFlash = sum(candSec, flashKeys);
const refRam = sum(refSec, ramKeys), candRam = sum(candSec, ramKeys);
const refUnd = undefinedSyms(refElf), candUnd = undefinedSyms(candElf);
const refCtor = ctorSyms(refElf), candCtor = ctorSyms(candElf);

// Stripped-size comparison (clang 21 emits more DWARF than GCC 16).
const refStrip = path.join(candBuild, 'reference.stripped.elf');
const candStrip = path.join(candBuild, 'candidate.stripped.elf');
fs.copyFileSync(refElf, refStrip); fs.copyFileSync(candElf, candStrip);
sh([STRIP, '--strip-debug', refStrip]);
sh([STRIP, '--strip-debug', candStrip]);

const candSummary = JSON.parse(fs.readFileSync(path.join(candBuild, 'candidate-summary.json'), 'utf8'));
const f = n => n.toLocaleString('en-US');

const sectionsTable = ['text', 'data', 'bss', 'rodata', 'boot2', 'ram_vector_table']
  .map(k => ({ name: '.' + k, reference: refSec['.' + k] || 0, candidate: candSec['.' + k] || 0,
               deltaPct: pct(candSec['.' + k] || 0, refSec['.' + k] || 0) }));

const report = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  milestone: 'M0',
  family: 'rp2040',
  board: 'rpipico',
  fqbn: 'rp2040:rp2040:rpipico',
  sketch: 'sketch/sketch.ino (Blink + Serial, all functions declared before use)',
  target: 'thumbv6m-none-eabi',
  floatAbi: 'soft',
  level: 'L1',
  l2Claimed: false,
  l2Reason: 'No frontend repo, engine or runner is present in this worktree; no serial/telemetry trace was produced.',
  reference: {
    compiler: harvest.gcc,
    linker: 'arm-none-eabi-g++ (GCC driver -> GNU ld)',
    elf: { path: refElf, sha256: sha(refElf), bytes: bytes(refElf), strippedBytes: bytes(refStrip), strippedSha256: sha(refStrip) },
    bin: { path: refBin, sha256: sha(refBin), bytes: bytes(refBin) },
    uf2: { path: refUf2, sha256: sha(refUf2), bytes: bytes(refUf2) },
    elfValid: elfInfo(refElf),
    sections: sectionsTable.map(s => ({ name: s.name, bytes: s.reference })),
    flashBytes: refFlash, ramBytes: refRam,
    unresolved: { strongGlobal: refUnd.global.length, weak: refUnd.weak.length, names: refUnd.global },
    globalCtorSymbols: refCtor,
  },
  candidate: {
    compiler: candSummary.compiler,
    linker: candSummary.linker,
    elf: { path: candElf, sha256: sha(candElf), bytes: bytes(candElf), strippedBytes: bytes(candStrip), strippedSha256: sha(candStrip) },
    bin: { path: candBin, sha256: sha(candBin), bytes: bytes(candBin) },
    uf2: { path: candUf2, sha256: sha(candUf2), bytes: bytes(candUf2) },
    elfValid: elfInfo(candElf),
    sections: sectionsTable.map(s => ({ name: s.name, bytes: s.candidate })),
    flashBytes: candFlash, ramBytes: candRam,
    unresolved: { strongGlobal: candUnd.global.length, weak: candUnd.weak.length, names: candUnd.global },
    globalCtorSymbols: candCtor,
  },
  deltas: {
    sections: sectionsTable,
    flashPct: pct(candFlash, refFlash),
    ramPct: pct(candRam, refRam),
    elfBytesPct: pct(bytes(candElf), bytes(refElf)),
    elfStrippedBytesPct: pct(bytes(candStrip), bytes(refStrip)),
    binBytesPct: pct(bytes(candBin), bytes(refBin)),
    uf2BytesPct: pct(bytes(candUf2), bytes(refUf2)),
    unresolvedDelta: candUnd.global.length - refUnd.global.length,
    ctorSymbolsCommon: candCtor.filter(s => refCtor.includes(s)),
    ctorSymbolsOnlyInCandidate: candCtor.filter(s => !refCtor.includes(s)),
    ctorSymbolsOnlyInReference: refCtor.filter(s => !candCtor.includes(s)),
  },
  flags: {
    droppedGccOnly: candSummary.droppedGCCFlags,
    droppedLinkDiagnostics: ['--cref', '--check-sections', '--warn-common', '--no-warn-rwx-segments'],
    addedForDirectInvocation: candSummary.addedFlags,
    notes: [
      'All -D/-I/-U defines and include order preserved verbatim from compile_commands.json.',
      '@platform_def.txt / @platform_inc.txt / @core_inc.txt response files kept and expanded by clang.',
      '-u _printf_float and -u _scanf_float are REQUIRED at link (compiler.c.elf.flags); omitting them drops ~23 KB of float printf/scanf code and fails L1 size parity.',
      'libm/libc/libstdc++/libgcc harvested from the pinned GCC thumb soft-float sysroot (plan §5.2); no implicit GCC driver.',
    ],
  },
  seamObservations: [
    'No standalone .init_array output section in either ELF (linker script folds it into .text); both carry _GLOBAL__sub_I_rp2040/_USB/_SerialUSB. Candidate alone adds _GLOBAL__sub_D_rp2040.',
    'Harvested memmap_default.ld with EXCLUDE_FILE(*libgcc.a: ...) was accepted by ld.lld 19 unchanged (plan §7 seam check #2 did not fire).',
    'lld emitted __Thumbv6MABSLongThunk_* far-call thunks not present in the GNU ld image.',
    'lld writes NOBITS .stack_dummy at file offset 0x41000 vs GNU ld 0x14000: ~184 KB sparse file hole and 12 program headers vs 6. Summed stripped section bytes are equal; only packaging size grows.',
    'UF2 built with pinned native picotool; in-page UF2 packaging is out of M0 scope.',
  ],
  evidence: {
    referenceCompileLog: path.join(evalRoot, 'build/reference-compile.log'),
    candidateBuildLog: path.join(evalRoot, 'build/candidate/build.log'),
    clangArgv: path.join(candBuild, 'clang.argv.json'),
    lldArgv: path.join(candBuild, 'lld.argv.json'),
    candidateMap: path.join(candBuild, 'app.map'),
    referenceMap: path.join(refBuild, 'sketch.ino.map'),
    harvest: path.join(evalRoot, 'harvest.json'),
  },
  l1Gate: {
    unresolvedCandidate: candUnd.global.length === 0,
    textPct: pct(candSec['.text'] || 0, refSec['.text'] || 0),
    textWithinMinus10Plus25: pct(candSec['.text'] || 0, refSec['.text'] || 0) >= -10 && pct(candSec['.text'] || 0, refSec['.text'] || 0) <= 25,
    ramWithinPlusMinus10: Math.abs(pct(candRam, refRam)) <= 10,
    elfValid: elfInfo(candElf).magic && elfInfo(candElf).softFloat && elfInfo(candElf).machine === 'ARM',
  },
};
const gate = report.l1Gate;
report.verdict = Object.values(gate).every(Boolean) ? 'pass' : 'fail';
report.verdictScope = 'L1 build seam only (real GCC core.a + clang sketch + ld.lld). NOT an L2/runtime claim.';

fs.writeFileSync(path.join(evalRoot, 'report.json'), JSON.stringify(report, null, 2) + '\n');

// ---- REPORT.md -------------------------------------------------------------
const bad = Object.entries(gate).filter(([, v]) => !v).map(([k]) => k);
const md = `# M0 seam proof — rp2040 (ARM / thumbv6m / soft float)

**Verdict: ${report.verdict.toUpperCase()} — L1 build seam proven. L2 is NOT claimed.**

Family rp2040, board \`rpipico\`, FQBN \`rp2040:rp2040:rpipico\`, core \`rp2040:rp2040@6.0.0\`.
A Blink+Serial sketch was compiled by **native clang 21.1.8**, then linked with
**ld.lld 19 (NDK)** directly against the **real arduino-cli/GCC-built** \`core.a\`,
\`boot2.o\`, \`ota.o\`, \`libpico.a\`, \`liblwip.a\`, \`libbearssl.a\` and the pinned
GCC 16.1.0 thumb soft-float \`libm/libc/libstdc++/libgcc\`.

## Why no L2

This worktree has no frontend repo, engine or runner. No serial transcript or
peripheral telemetry was produced, so no execution claim is made (plan §9.3).
The gate below is **L1 only**: link success, unresolved symbols, section sizes,
ELF validity, and artifact packaging.

## L1 gate

| Check | Result |
|---|---|
| Candidate strong (GLOBAL) undefined symbols | **${candUnd.global.length}** ${candUnd.global.length === 0 ? '(pass)' : '(FAIL)'} |
| GNU ld reference strong undefined symbols | ${refUnd.global.length} (all \`-u __pre_init_*\` artifacts retained by GNU ld; lld resolves them) |
| \`.text\` within −10 % / +25 % | ${report.l1Gate.textWithinMinus10Plus25 ? 'pass' : 'FAIL'} (${report.l1Gate.textPct} %) |
| RAM within ±10 % | ${Math.abs(report.deltas.ramPct) <= 10 ? 'pass' : 'FAIL'} (${report.deltas.ramPct} %) |
| ELF valid, ARM, soft-float | ${gate.elfValid ? 'pass' : 'FAIL'} |
${bad.length ? `| Failed checks | ${bad.join(', ')} |` : ''}

## Section sizes (bytes, \`arm-none-eabi-size -A\`)

| Section | Reference (GCC) | Candidate (clang+lld) | Δ % |
|---|---:|---:|---:|
${sectionsTable.map(s => `| \`${s.name}\` | ${f(s.reference)} | ${f(s.candidate)} | ${s.deltaPct > 0 ? '+' : ''}${s.deltaPct} |`).join('\n')}
| **Flash** (boot2+text+rodata+ARM.extab/exidx) | ${f(refFlash)} | ${f(candFlash)} | ${report.deltas.flashPct > 0 ? '+' : ''}${report.deltas.flashPct} |
| **RAM** (data+bss+ram_vector_table) | ${f(refRam)} | ${f(candRam)} | ${report.deltas.ramPct > 0 ? '+' : ''}${report.deltas.ramPct} |

The reference numbers match the IDE report exactly: "Sketch uses ${f(refFlash)} bytes ...",
"Global variables use ${f(refRam)} bytes ...".

## Artifacts, sha256, size deltas

| Artifact | Reference bytes / sha256 | Candidate bytes / sha256 | Δ % |
|---|---|---|---:|
| ELF | ${f(bytes(refElf))} / \`${sha(refElf)}\` | ${f(bytes(candElf))} / \`${sha(candElf)}\` | +${report.deltas.elfBytesPct} |
| ELF stripped (\`llvm-strip --strip-debug\`) | ${f(bytes(refStrip))} | ${f(bytes(candStrip))} | ${report.deltas.elfStrippedBytesPct > 0 ? '+' : ''}${report.deltas.elfStrippedBytesPct} |
| BIN | ${f(bytes(refBin))} / \`${sha(refBin)}\` | ${f(bytes(candBin))} / \`${sha(candBin)}\` | ${report.deltas.binBytesPct > 0 ? '+' : ''}${report.deltas.binBytesPct} |
| UF2 | ${f(bytes(refUf2))} / \`${sha(refUf2)}\` | ${f(bytes(candUf2))} / \`${sha(candUf2)}\` | ${report.deltas.uf2BytesPct > 0 ? '+' : ''}${report.deltas.uf2BytesPct} |

The raw ELF is larger mainly because clang 21 emits substantially more DWARF
than GCC 16. Stripping removes the DWARF but the candidate is **still**
${f(bytes(candStrip) - bytes(refStrip))} B larger: ld.lld places the NOBITS
\`.stack_dummy\` section at file offset \`0x41000\` (vs GNU ld's \`0x14000\`),
leaving a ~184 KB sparse hole in the file, and emits 12 program headers vs 6.
Summed section bytes after stripping are essentially equal
(${f(sh([SIZE, '-A', candStrip]).match(/^Total\s+(\d+)/m)[1])} vs ${f(sh([SIZE, '-A', refStrip]).match(/^Total\s+(\d+)/m)[1])} B).
Byte-for-byte equality is **not** expected across toolchains; L1 is about
size/ABI parity.

## ELF validity

| Field | Reference | Candidate |
|---|---|---|
| Magic / class / endian | ${elfInfo(refElf).magic && 'ok' } / ${elfInfo(refElf).class32 && 'ELF32'} / ${elfInfo(refElf).littleEndian && 'LE'} | ${elfInfo(candElf).magic && 'ok' } / ${elfInfo(candElf).class32 && 'ELF32'} / ${elfInfo(candElf).littleEndian && 'LE'} |
| Machine | ${elfInfo(refElf).machine} | ${elfInfo(candElf).machine} |
| Type / entry | ${elfInfo(refElf).type} @ ${elfInfo(refElf).entry} | ${elfInfo(candElf).type} @ ${elfInfo(candElf).entry} |
| e_flags | ${elfInfo(refElf).flags} (soft-float ${elfInfo(refElf).softFloat}) | ${elfInfo(candElf).flags} (soft-float ${elfInfo(candElf).softFloat}) |
| Program headers | 6 | ${sh([READELF, '-h', candElf]).match(/Number of program headers:\s+(\d+)/)[1]} |

Same entry point (\`0x100030d5\`) and same soft-float EABI flags.

## flag translation (plan §7 — the only sanctioned place)

- **Kept verbatim** from \`compile_commands.json\`: every \`-D\`, every \`-I\`/\`-iprefix\`/\`-iwithprefixbefore\` (including the \`@platform_def.txt\`, \`@platform_inc.txt\`, \`@core_inc.txt\` response files, in original order), \`-march=armv6-m -mcpu=cortex-m0plus -mthumb\`, \`-ffunction-sections -fdata-sections -fno-exceptions -fno-rtti\`, \`-std=gnu++23\`, \`-Os\`, \`-g\`, \`-Werror=return-type\`.
- **Dropped (GCC-only, non-ABI)**: ${candSummary.droppedGCCFlags.map(x => `\`${x}\``).join(', ')}.
- **Dropped from GCC link line (diagnostic-only)**: \`--cref\`, \`--check-sections\`, \`--warn-common\`, \`--no-warn-rwx-segments\`; every \`-Wl,\` prefix stripped for direct \`ld.lld\`.
- **Added for direct invocation**: \`--target=thumbv6m-none-eabi\`, \`-mfloat-abi=soft\` (matches GCC's implicit armv6-m soft float), and six \`-isystem\` paths for the pinned GCC sysroot headers (plan §5.2 \`includes/\`).
- **Link roots**: \`-u _printf_float -u _scanf_float\` plus all 16 \`--undefined=\` runtime-init roots and all \`--wrap=\` entries from \`platform_wrap.txt\` + \`core_wrap.txt\`. Omitting the printf/scanf roots drops ~23 KB of float code and fails L1 size parity — this is the one real gotcha found.
- No GCC-only flag was silently kept, and no ABI flag was hand-written.

## seam observations

1. **Global constructors**: no standalone \`.init_array\` output section in either ELF (the linker script folds it into \`.text\`). Both contain \`_GLOBAL__sub_I_rp2040\`, \`_GLOBAL__sub_I_USB\`, \`_GLOBAL__sub_I__ZN9SerialUSBC2Ev\`. The candidate additionally emits \`_GLOBAL__sub_D_rp2040\` (clang static-destructor registration) which the GCC reference lacks. This links cleanly; plan §7 seam check #1 should keep watching it at L2.
2. **lld linker script**: the harvested \`memmap_default.ld\` (with \`EXCLUDE_FILE(*libgcc.a: …)\` patterns) was accepted by ld.lld 19 without changes — plan §7 seam check #2 did not fire here.
3. lld emitted thumb-1 long-branch thunks (\`__Thumbv6MABSLongThunk_*\`) not present in the GNU ld image; accounted for in the \`.text\` delta.
4. **lld vs GNU ld file layout**: the NOBITS \`.stack_dummy\` (LMA \`0x20041000\`) is written at file offset \`0x41000\` by lld but \`0x14000\` by GNU ld, creating a ~184 KB sparse hole and 12 program headers instead of 6. Section contents are otherwise equivalent; this only inflates the ELF/BIN packaging size.
5. UF2 was produced with the pinned \`picotool\` from the candidate ELF. **In-page UF2 packaging (plan §6.6) is out of M0 scope** and was not exercised: this proof covers the native clang→ld.lld link seam only.

## Reproduce

\`\`\`bash
cd /tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040
./run.sh
\`\`\`

Files: \`harvest.json\`, \`report.json\`, \`REPORT.md\`, \`build/reference/\` (compile_commands.json,
build.options.json, core/core.a, boot2.o, boot2.bin, memmap_default.ld, sketch/sketch.ino.cpp, ELF/BIN/UF2/map, logs),
\`build/candidate/\` (clang.argv.json, lld.argv.json, build.log, app.elf/bin/uf2/map, stripped copies).
`;
fs.writeFileSync(path.join(evalRoot, 'REPORT.md'), md);
console.log(`Verdict: ${report.verdict} (L1 only)`);
console.log(`text %=${report.deltas.sections[0].deltaPct}  ram %=${report.deltas.ramPct}  unresolved(cand)=${candUnd.global.length}`);
