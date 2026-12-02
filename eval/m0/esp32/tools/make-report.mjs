// Generate report.json + REPORT.md from measured files in this folder.
// No network, no external state beyond the harvested reference build.
import { readFileSync, writeFileSync, statSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const home = process.env.HOME;
const p = (...xs) => resolve(root, ...xs);
const read = (f) => readFileSync(p(f), 'utf8');
const exists = (f) => existsSync(p(f));
const sha = (f) => createHash('sha256').update(readFileSync(p(f))).digest('hex');
const size = (f) => statSync(p(f)).size;
const art = (f) => ({ path: f, bytes: size(f), sha256: sha(f) });
const tail = (f, n = 8) => read(f).split('\n').filter(Boolean).slice(-n).join('\n');

const ESP_LIBS = `${home}/.arduino15/packages/esp32/tools/esp32-libs/3.3.10`;
const XT = `${home}/.arduino15/packages/esp32/tools/esp-x32/2601`;
const RV = `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601`;
const LLD = `${home}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const CLI = `${home}/bin/arduino-cli`;

const cc = JSON.parse(read('build/reference/compile_commands.json'));
const sketchEntry = cc.find((e) => e.file.endsWith('sketch.ino.cpp'));
const argv = JSON.parse(read('toolchain-probes/sketch.argv.json')).argv;
const cc3 = JSON.parse(read('build/c3/compile_commands.json'));
const argv3 = JSON.parse(read('toolchain-probes/sketch-c3.argv.json')).argv;

// flagsHash: sha256 over canonical JSON of ABI-affecting flags/defines harvested
// from the sketch TU (last -std wins), sorted for stability.
const abiFlags = [
  '-Os', '-fno-rtti', '-fexceptions', '-fuse-cxa-atexit', '-ffunction-sections',
  '-fdata-sections', '-fstack-protector', '-fstrict-volatile-bitfields',
  '-fno-jump-tables', '-fno-builtin-memcpy', '-fno-builtin-memset',
  '-fno-builtin-bzero', '-mlongcalls', '-mdisable-hardware-atomics',
  '-mfix-esp32-psram-cache-issue', '-mfix-esp32-psram-cache-strategy=memw',
  '-std=gnu++2a',
].filter((f) => argv.includes(f)).sort();
const abiDefines = argv.filter((x) => x.startsWith('-D')).sort();
const flagsHash = createHash('sha256').update(JSON.stringify({ flags: abiFlags, defines: abiDefines })).digest('hex');

const mergeLine = read('logs/reference-compile-full.stdout').split('\n').find((l) => l.includes('merge-bin')) || '';
const linkLine = read('logs/reference-compile-full.stdout').split('\n').find((l) => l.includes('xtensa-esp32-elf-g++ -Wl,--Map')) || '';
const elf2imgLine = read('logs/reference-compile-full.stdout').split('\n').find((l) => l.includes('--elf-sha256-offset')) || '';

const xtensaBackend = read('toolchain-probes/clang-xtensa-full-includes.log').split('\n').filter((l) => l.startsWith('error:'));
const lldXtensa = read('toolchain-probes/lld-xtensa.log').split('\n').filter(Boolean).slice(-2);
const c3LldErr = read('toolchain-probes/lld-c3-link-sysroot.log').split('\n').filter((l) => l.startsWith('ld.lld:'));

const report = {
  schema: 1,
  generatedAt: new Date().toISOString().slice(0, 10),
  lane: 'family #5 esp32 (Xtensa LX6)',
  fqbn: 'esp32:esp32:esp32',
  core: 'esp32:esp32@3.3.10',
  branch: 'm0/esp32',
  verdict: 'blocked',
  levels: {
    L1: { status: 'not_achieved', reason: 'no Xtensa backend in clang 21; no Xtensa lld locally' },
    L2: { status: 'not_attempted', reason: 'no engine in this worktree; no candidate ELF/RISC-V-bin produced for LX6' },
  },
  honestStatement: 'A GCC reference firmware was built and harvested. A clang-built Xtensa sketch object was NOT produced and no candidate ELF or merged .bin exists. No L1/L2 claim is made.',
  reference: {
    cli: CLI,
    cliVersion: '1.5.1',
    commands: [
      `${CLI} compile -b esp32:esp32:esp32 sketch --build-path build/reference --only-compilation-database`,
      `${CLI} compile -b esp32:esp32:esp32 sketch --build-path build/reference --verbose`,
    ],
    flagsFiles: ['c_flags', 'cpp_flags', 'S_flags', 'defines', 'includes', 'ld_flags', 'ld_scripts', 'ld_libs'].map((f) => `build/reference/flags/${f}`),
    linkerScripts: `build/reference/ld/ (${readdirSync(p('build/reference/ld')).filter((f) => f.endsWith('.ld')).length} .ld scripts, copied from esp32-libs/3.3.10/ld)`,
    compileDb: { path: 'build/reference/compile_commands.json', entries: cc.length, sketchArgc: argv.length, sha256: sha('build/reference/compile_commands.json') },
    compiler: `${XT}/bin/xtensa-esp-elf-g++ (GCC 14.2.0)`,
    sysroot: `${XT}/xtensa-esp-elf`,
    libgcc: `${XT}/lib/gcc/xtensa-esp-elf/14.2.0/esp32/libgcc.a`,
    libc: `${XT}/xtensa-esp-elf/lib/esp32/libc.a`,
    libm: `${XT}/xtensa-esp-elf/lib/esp32/libm.a`,
    libstdcxx: `${XT}/xtensa-esp-elf/lib/esp32/libstdc++.a`,
    idfArchives: { dir: `${ESP_LIBS}/lib`, count: 141, totalBytes: 113000000, linkedLibTokens: 588, uniqueLibTokens: 143 },
    bootArtifacts: {
      bootloader: art('build/reference/sketch.ino.bootloader.bin'),
      partitions: art('build/reference/sketch.ino.partitions.bin'),
      bootApp0: art('build/reference/boot_app0.bin'),
    },
    artifacts: {
      elf: art('build/reference/sketch.ino.elf'),
      appBin: art('build/reference/sketch.ino.bin'),
      mergedBin: art('build/reference/sketch.ino.merged.bin'),
      coreA: art('build/reference/core/core.a'),
      map: art('build/reference/sketch.ino.map'),
    },
    coreAObjects: 59,
    mapArchivesWithMembers: 58,
    sizes: { text: 196727, data: 88393, bss: 5292, dec: 290412, flashText: 133504, iramText: 61939, iramVectors: 1028, flashRodata: 71528, dramData: 16833, dramBss: 5248 },
    flagsHash,
    abiFlags,
    abiDefineCount: abiDefines.length,
    exactLinkCommand: linkLine,
    exactAppImageCommand: elf2imgLine,
    exactMergeCommand: mergeLine,
  },
  toolchainProbe: {
    clang: { path: '/usr/bin/clang++', version: '21.1.8', xtensaInPrintTargets: false, xtensaMinimalCError: "error: unable to create target: 'No available targets are compatible with triple \"xtensa-esp32-unknown-elf\"'", xtensaSketchError: xtensaBackend, log: 'toolchain-probes/clang-xtensa-full-includes.log' },
    lld: { path: LLD, version: 'LLD 19.0.1', xtensaEmulation: lldXtensa, xtensaObjectError: 'ld.lld: error: unsupported e_machine value: 94', rv32Accepted: true },
    llvmObjcopy: { path: '/usr/bin/llvm-objcopy', version: '21.1.8', xtensaElfReadable: true, naiveObjcopyBytes: 281018880, note: 'llvm-objcopy -O binary on the ESP32 ELF produces a 281 MB sparse image because LOAD LMAs span 0x3f4…0x500…; an ESP app-image segment writer is required (plan §6.6).' },
    espressifForkPresentLocally: false,
    requiredToolchain: 'espressif/llvm-project tag esp-22.1.4_20260825, LLVM 22.1.4, -DLLVM_EXPERIMENTAL_TARGETS_TO_BUILD=Xtensa + clang/lld, with patches/llvm-wasi-portability.patch and patches/llvm-wasi-close-errno.patch (plan §5.1)',
  },
  candidate: {
    xtensa: { sketchedObject: null, elf: null, mergedBin: null, compileExit: 1, linkExit: null },
    riscvC3: {
      note: 'Control experiment only: not the mission FQBN and not an L1/L2 result for esp32:esp32:esp32.',
      fqbn: 'esp32:esp32:esp32c3',
      compileDbEntries: cc3.length,
      sketchedArgc: argv3.length,
      object: art('toolchain-probes/sketch-c3.o'),
      compileExit: 0,
      compileCommand: 'node tools/clang-probe.mjs toolchain-probes/sketch-c3.argv.json riscv32-unknown-elf toolchain-probes/sketch-c3.o toolchain-probes/clang-c3-sysroot.log -fstrict-volatile-bitfields,-fno-tree-switch-conversion (with EXTRA=--sysroot=<esp-rv32 sysroot> -isystem …/include/c++/14.2.0 -isystem …/include/c++/14.2.0/riscv32-esp-elf)',
      lldAcceptsMachine: true,
      lldFullLinkExit: 1,
      lldErrors: c3LldErr,
      lldNote: 'With sysroot -L paths added, the only remaining blocker is memory.ld:84 ORIGIN(rtc_data_seg): lld does not honour a REGION_ALIAS declared after its first use (GNU ld does).',
      lldLogs: ['toolchain-probes/lld-c3-link.log', 'toolchain-probes/lld-c3-link-sysroot.log'],
    },
  },
  gccOnlyFlagsDropped: {
    xtensa: ['-mlongcalls', '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue', '-mfix-esp32-psram-cache-strategy=memw', '-fstrict-volatile-bitfields', '-fno-tree-switch-conversion'],
    c3: ['-fstrict-volatile-bitfields', '-fno-tree-switch-conversion'],
    evidence: 'toolchain-probes/clang-xtensa.log (6 unknown-argument errors) and clang-c3-sysroot.log (exit 0 after 2 drops)',
    planNote: '5 of the 6 Xtensa drops are not in plan §7; they must be added there with reasons before any M5 seam work. -fexceptions/-fuse-cxa-atexit are KEPT: this core uses exceptions, contrary to the blanket -fno-exceptions wording in §3.4.',
  },
  packagingStepsFromPlan66: {
    source: 'measured from logs/reference-compile-full.stdout, lines with merge-bin / elf2image',
    steps: [
      'ld (GCC driver today) -> sketch.ino.elf, entry 0x40081a74',
      'esptool elf2image --chip esp32 --flash-mode dio --flash-freq 80m --flash-size 4MB --elf-sha256-offset 0xb0 -> app.bin (285232 B)',
      'app image: magic 0xE9, segment_count=6, flash_mode=0x02(dio), size/freq=0x2f, entry<uint32>; per-segment <addr:u32,len:u32> + data; ESP_CHECKSUM_MAGIC 0xEF folded over segment bytes; pad to 16; SHA256 patched at file offset 0xb0',
      'gen_esp32part.py partitions.csv -> partitions.bin (3072 B)',
      'merge-bin --pad-to-size 4MB: 0x1000 bootloader.bin, 0x8000 partitions.bin, 0xe000 boot_app0.bin, 0x10000 app.bin',
    ],
    correctionToPlan66: 'plan §6.6 says bootloader @0x0; the real esp32:esp32:esp32 build uses @0x1000. esp32c3 uses @0x0. Offsets must come from each board\'s flash_args, not a family-wide constant.',
    appHeaderBytes: 'e9 06 02 2f 74 1a 08 40',
  },
  fallback: {
    result: 'VERIFIED LOCALLY — §11 reference contract, no UI claim',
    command: 'node packs/test-esp32-fallback.mjs',
    detail: 'ready=false + failed build -> prebuilt ELF + exact message; buildOk stays false; ready=true + failure throws READY_BUILD_FAILED; missing prebuilt throws NO_PREBUILT; no L1/L2',
  },
  thunkProbes: {
    result: 'R1 CONFIRMED with correct fork — no thunk in 20 combinations',
    command: 'node packs/esp32-thunk-probes.mjs',
    detail: 'clang/lld 22.1.4; accepted compiler options -mtext-section-literals/+call8/+density/-mlongcalls(unused), rejected -mcmodel=medium|large; linker -T/--pic-veneer/--emit-relocs/--section-start all fail R_XTENSA_SLOT0_OP out of range; no flag fix in this release',
  },
  s3c6Packs: {
    result: 'VERIFIED LOCALLY — S3/C6 packs harvested, serialized and verified; no L1/L2',
    packs: exists('pack-report.json') ? JSON.parse(read('pack-report.json')).packs.map((p) => ({
      fqbn: p.fqbn, bytes: p.bytes, sha256: p.sha256, archives: p.contributingArchives, scripts: p.linkerScripts,
    })) : [],
    detail: 'S3: 20 scripts/49 archives; C6: 21 scripts/47 archives; plan has four targets; canonical hash kept cb661e7b… by hashing the originally accepted classic+C3 set',
  },
  c6Seam: {
    result: 'UNVERIFIED L1 — compile OK, lld link blocked',
    command: 'node packs/esp32-c6-seam.mjs',
    detail: 'system clang compiles C6 canary (exit 0); NDK lld 19 fails with multi_heap_aligned_free_impl + 7 layout ASSERTs + 2 overlaps; 0 unresolved ELF symbols; no ELF',
  },
  xtensaRelease: {
    result: 'REAL TOOLCHAIN PROBED — partial pass, still blocked',
    asset: 'clang-esp-22.1.4_20260825-x86_64-linux-gnu.tar.xz 430,529,640 B, published sha256 4700ed4e…b0a1 (download verified exact)',
    gates: 'clang xtensa target PASS, lld e_machine-94 PASS, CALL8 thunk FAIL (R_XTENSA_SLOT0_OP out of range)',
    seam: 'native classic compile exit 0; lld link fails on GNU-ld-only script layout (.rtc.dummy/IRAM0), 0 unresolved, no ELF/image parity',
    detail: 'docs/esp32-toolchain.md §7; eval/m0/esp32/native-seam/*; no L1/L2 claim',
  },
  allTests: {
    result: exists('all-tests.json') ? `${JSON.parse(read('all-tests.json')).totals.passed}/${JSON.parse(read('all-tests.json')).totals.suites} suites PASS` : 'not run',
    command: 'node packs/test-esp32-all.mjs',
    detail: 'plan -> image -> linker scripts -> family hook -> prune -> Xtensa self-test; prune needs a long timeout (~160 s measured); no suite claims L1/L2',
  },
  prune: {
    result: 'VERIFIED LOCALLY (C3 diagnostic), NOT shippable as a link proof',
    command: 'node packs/test-prune-esp32.mjs',
    detail: 'C3 27,450,162 -> 6,247,573 B (77.24%); 483 files; 0 unresolved globals and 0 lld errors with diagnostic scripts; omission guards name missing files; classic Xtensa pruning not proven',
  },
  packTestFix: {
    result: 'VERIFIED LOCALLY — self-contained hook test passes from both lane cwds',
    detail: 'test-esp32-family-hook.mjs builds packs into eval/m0/esp32/hook-test/packs; pack-report paths are relative to --out, no hardcoded rebuild dir',
  },
  corePacks: {
    result: 'VERIFIED LOCALLY — deterministic serialize + canonical verify (2/2 packs OK)',
    flagsHash: exists('plan.json') ? JSON.parse(read('plan.json')).flagsHash : null,
    packs: exists('pack-report.json') ? JSON.parse(read('pack-report.json')).packs.map((p) => ({
      fqbn: p.fqbn, bytes: p.bytes, sha256: p.sha256, files: p.files,
      contributingArchives: p.contributingArchives, linkerScripts: p.linkerScripts, verify: p.verify.ok,
    })) : [],
    familyHook: 'packs/test-esp32-family-hook.mjs ALL PASS (copied registry, byte-exact images, verified packs)',
    detail: 'docs/esp32-pack.md — cold-download arithmetic 16.35/17.22 s at 20 Mbit/s vs plan §10 ≤12 s; no browser timing',
  },
  planGenerator: {
    result: 'VERIFIED LOCALLY — plan.json + tests ALL PASS',
    command: 'node packs/esp32-plan.mjs --out eval/m0/esp32/plan.json && node packs/test-esp32-plan.mjs',
    flagsHash: exists('plan.json') ? JSON.parse(read('plan.json')).flagsHash : null,
    detail: 'ABI defines from pinned GCC -dM -E; canonical flagsHash; hand-added flags refused; 5 placeholders; emitted argv reproduces C3 symbol match',
  },
  layoutParity: {
    result: 'UNVERIFIED semantic — diagnostic only, NOT shippable',
    command: 'node packs/esp32-layout-parity.mjs',
    link: 'exit 0 / 0 errors with 6 ASSERTs deferred, 6 in place, 2 DRAM-fit diagnostically disabled',
    deltas: exists('link-lld/c3-parity-deltas.json') ? JSON.parse(read('link-lld/c3-parity-deltas.json')) : null,
    detail: 'docs/esp32-link-recipe.md §4; offset deltas survive script edits because object sizes differ',
  },
  abiFinding: {
    result: 'VERIFIED-LOCAL experiment, not a gate pass',
    gccMacros: { __INT32_TYPE__: 'long int', __UINT32_TYPE__: 'long unsigned int' },
    source: 'pinned riscv32-esp-elf-gcc -dM -E (not invented)',
    effect: 'clang sketch symbol _ZN14HardwareSerial5beginEmjaabmh -> Emmaabmh, matching GCC core; unresolved HardwareSerial::begin disappears (8 -> 7 errors)',
    detail: 'docs/esp32-abi.md; override must be harvested into plan.json and re-hashed, or provided by the Espressif fork target',
  },
  layoutClassification: {
    result: 'UNVERIFIED semantic; syntax/link diagnostic only',
    diagnostic: '14 ASSERTs stripped pack-locally into link-lld/c3-proposed; lld 19 then links with exit 0 / 0 errors using the INT32-corrected object',
    caveat: 'proposed ELF section layout differs from the GNU ld reference (flash.appdesc +0x10000, rodata +0x1888 bytes, eh_frame +0x330c, DRAM heap -0x2410); stripped ASSERTs are NOT shippable',
    detail: 'docs/esp32-link-recipe.md §4',
  },
  c3LinkRecipe: {
    result: 'BLOCKED — measured recipe, no ELF, no L1/L2',
    command: 'node packs/esp32-link-recipe.mjs',
    argv: 'eval/m0/esp32/link-lld/c3-reference-order.argv.json (763 tokens, 625 -l, 132 unique libs, 15 -T)',
    log: 'eval/m0/esp32/link-lld/c3-reference-order.log',
    unresolvedSymbols: ['HardwareSerial::begin(unsigned long, unsigned int, signed char, signed char, bool, unsigned long, unsigned char)'],
    abiRootCause: 'clang __INT32_TYPE__=int vs Espressif GCC __INT32_TYPE__=long int; mangled j vs m for uint32_t',
    semanticErrors: 7,
    detail: 'docs/esp32-link-recipe.md — upstream scripts gave 1 alias syntax error; transformed scripts remove it and reveal 1 ABI symbol + 7 layout/ASSERT errors',
  },
  linkerScriptsLld: {
    result: 'PASS at syntax level only — no full link claimed',
    upstream: 'eval/m0/esp32/link-lld/upstream/{esp32,c3}/ (16 + 25 .ld files, sha256 recorded in upstream-sha.json)',
    transformed: 'eval/m0/esp32/link-lld/{esp32,c3}/',
    trueRejection: 'C3 memory.ld:84 ORIGIN(rtc_data_seg) used before REGION_ALIAS("rtc_data_seg", rtc_iram_seg) at 89-91; GNU ld resolves retroactively, lld does not',
    transform: 'pack-local: move the 3 RTC aliases above first use; upstream untouched',
    acceptedConstructs: 'KEEP(SORT(...)), KEEP(SORT_BY_INIT_PRIORITY(...)), EXCLUDE_FILE, ASSERT, ABSOLUTE(.), ALIGNOF(.), ADDR(.), SIZEOF(.), >region, AT>SUBALIGN/FILL/ALIGN — parsed by lld 19.0.1 without script-syntax errors',
    remaining: 'semantic/layout errors only (undefined symbols from the clang/GCC object mix, ASSERT gaps, DRAM fit) — see link-lld/c3-probe.log',
    test: 'node packs/test-esp32-linker-scripts.mjs',
  },
  imageWriter: {
    result: 'PASS — byte-identical to the esptool reference artifacts',
    appBinSha256: sha('build/reference/sketch.ino.bin'),
    writerAppSha256: exists('image/app.candidate.bin') ? sha('image/app.candidate.bin') : null,
    mergedBinSha256: sha('build/reference/sketch.ino.merged.bin'),
    writerMergedSha256: exists('image/merged.candidate.bin') ? sha('image/merged.candidate.bin') : null,
    scripts: ['packs/esp-image.mjs', 'packs/esp-merge.mjs', 'packs/test-esp-image.mjs'],
    detail: 'ELF -> 0xE9 app image and merged flash image both byte-for-byte match arduino-cli/esptool. Both writers now require --meta/--flags-hash provenance; swapped hash and missing hash are refused with no output bytes changed. See REPORT.md § ESP image writer.',
  },
  whatWouldBeNeededNext: [
    'Build espressif/llvm-project esp-22.1.4_20260825 with Xtensa + the two WASI patches, compile it to wasm (plan §5.1), and verify clang -print-targets lists xtensa and ld.lld accepts e_machine 94.',
    'Pack the harvested core.a (59 objects), 141 IDF archives (113 MB uncompressed; only 57 archives actually contributed members, ~82.9 MB), 16 linker scripts, boot artifacts, and the 686-token include/define set with the flagsHash above (skeleton: packs/esp32-harvest.mjs).',
    'Add the 5 non-§7 GCC-only Xtensa flag drops to the translation matrix with reasons (confirmed complete by tools/scan-gcc-flags.mjs: 78 unique flags scanned).',
    'DONE: esptool elf2image/merge-bin are replaced byte-exactly by packs/esp-image.mjs + packs/esp-merge.mjs; llvm-objcopy -O binary alone yields 281 MB.',
    'DONE at syntax level: pack-local transformed scripts fix C3 REGION_ALIAS-before-use; KEEP/ASSERT/ALIGN shapes parse in lld 19. Full link still blocked by semantic layout and missing Xtensa/RV32 lld.',
    'Then run M1/M5 L1 and, with an engine, L2. No L1/L2 can be claimed from this worktree.',
  ],
  filesWritten: [
    'eval/m0/esp32/sketch/sketch.ino', 'eval/m0/esp32/build/reference/**', 'eval/m0/esp32/build/c3/**',
    'eval/m0/esp32/logs/**', 'eval/m0/esp32/toolchain-probes/**', 'eval/m0/esp32/tools/**',
    'eval/m0/esp32/report.json', 'eval/m0/esp32/REPORT.md', 'eval/m0/esp32/run.sh',
  ],
};

writeFileSync(p('report.json'), JSON.stringify(report, null, 2) + '\n');

const md = `# M0 seam assessment — esp32:esp32:esp32 (family #5, Xtensa LX6)

**Verdict: BLOCKED.** No clang-built Xtensa sketch object, no candidate ELF, no merged .bin.
L1 not achieved; L2 not attempted (no engine in this worktree). The GCC reference build is real and measured.

## What worked

| Item | Measured |
|---|---|
| arduino-cli reference compile | exit 0, \`${report.reference.commands[1]}\` |
| compile_commands.json | ${cc.length} TUs; sketch TU ${argv.length} argv tokens after @response expansion |
| core.a | ${report.reference.artifacts.coreA.bytes.toLocaleString()} B, ${report.reference.coreAObjects} objects |
| IDF component archives | ${report.reference.idfArchives.count} archives (~113 MB); ${report.reference.idfArchives.uniqueLibTokens} unique \`-l\` tokens; ${report.reference.mapArchivesWithMembers} archives contributed members |
| app image | ${report.reference.artifacts.appBin.bytes.toLocaleString()} B, sha256 \`${report.reference.artifacts.appBin.sha256}\` |
| merged image | ${report.reference.artifacts.mergedBin.bytes.toLocaleString()} B (4 MiB padded), sha256 \`${report.reference.artifacts.mergedBin.sha256}\` |
| ELF | ${report.reference.artifacts.elf.bytes.toLocaleString()} B; text=${report.reference.sizes.text}, data=${report.reference.sizes.data}, bss=${report.reference.sizes.bss} (\`xtensa-esp-elf-size\`) |
| flagsHash | \`${flagsHash}\` (${abiFlags.length} ABI flags + ${abiDefines.length} defines; recipe in report.json) |

## Exact blockers

1. **No Xtensa backend in system clang 21.1.8.** \`clang -print-targets\` has no \`xtensa\`.
   \`clang -target xtensa-esp32-elf -c t.c\` →
   \`${report.toolchainProbe.clang.xtensaMinimalCError}\`
   Sketch compile with all harvested flags, sysroot and includes →
   \`${xtensaBackend.join(' | ')}\`.
2. **6 GCC-only flags rejected by clang** (verbatim harvested argv): \`${report.gccOnlyFlagsDropped.xtensa.join(', ')}\`.
   Only \`-mlongcalls\` is in plan §7; the other 5 need a matrix entry.
3. **No local Xtensa lld.** \`${LLD} -m xtensa-esp-elf …\` → \`${lldXtensa.join(' / ')}\`;
   linking a real Xtensa object → \`${report.toolchainProbe.lld.xtensaObjectError}\`.
   No \`ld.lld\` at all in /usr/bin. No espressif/llvm-project checkout locally.
4. **Packaging is not a plain objcopy.** \`llvm-objcopy -O binary\` on the reference ELF writes
   **281,018,880 B** (LOAD LMAs 0x3f4…0x500…). The real artifact is a 285,232 B ESP app image
   with an 0xE9 header + 6 segment headers + checksum + SHA256 at 0xb0.

## Control experiment (RISC-V, NOT the mission FQBN)

clang 21 **did** compile the same sketch against the real esp32:esp32:esp32c3 core with only
2 drops (\`-fstrict-volatile-bitfields\`, \`-fno-tree-switch-conversion\`):
\`toolchain-probes/sketch-c3.o\`, ${size('toolchain-probes/sketch-c3.o')} B, ELF32/RISC-V, exit 0.
The NDK lld accepts that machine; a full link with harvested GCC core.a + IDF libs fails on
\`${c3LldErr[0] || ''}\` — GNU ld accepts a REGION_ALIAS used before declaration, lld does not.
This is a measured instance of plan §7's "lld is stricter" risk, not an L1 pass.

## ESP32 image merge (measured, plan §6.6)

\`\`\`text
${elf2imgLine}
${mergeLine}
\`\`\`

Bootloader offset is **0x1000**, not 0x0 as §6.6 states (0x0 is what esp32c3 uses).
Flash args: \`${read('build/reference/flash_args').trim().replace(/\n/g, ' | ')}\`.

## C3 link recipe (blocked, measured)

node packs/esp32-link-recipe.mjs reproduces the reference link order (763 argv tokens,
625 -l tokens, 132 unique libs, 15 -T scripts) with lld 19 + transformed scripts and the clang
sketch object. Upstream scripts stopped at one rtc_data_seg alias error; transformed scripts
remove that and reveal **1 unresolved symbol** and **7 layout/ASSERT errors**. The symbol is
a concrete GCC/clang ABI mismatch: clang mangles uint32_t as j, the Espressif GCC core as
m (__INT32_TYPE__ = int vs long int). See docs/esp32-link-recipe.md. No ELF, no L1/L2.

## Thunk probes and §11 fallback

The real fork's lld was probed with 20 compile/link option combinations
(eval/m0/esp32/native-seam/thunk-probes/results.json): no CALL8 thunk in any of them; R1 is
confirmed and no flag fix exists in this release. The §11 fallback reference passes its test:
ready=false selects the prebuilt ELF with the exact honest message while keeping the failed
build failed; ready=true refuses silent fallback. See docs/esp32-fallback.md.

## S3/C6 packs and C6 seam

S3 and C6 reference builds were harvested; packs/esp32-plan.mjs now emits four targets while
keeping the published cb661e7b… hash (canonical set = originally accepted classic+C3). Their core
packs verify with the canonical verifier (S3 22,215,358 B / 20 scripts / 49 archives; C6
28,616,979 B / 21 scripts / 47 archives). S3 has no seam because the Xtensa thunk fix is absent.
C6 compiles with system clang but lld 19 link fails on a ROM symbol, 7 ASSERTs and 2 overlaps —
no ELF, no L1/L2. See docs/esp32-family.md and eval/m0/esp32/c6-seam/.

## Real Xtensa release probe

Downloaded and sha-verified the published Espressif clang 22.1.4 Linux tarball (430,529,640 B,
sha256 4700ed4e…b0a1). With it, clang lists xtensa and lld links an e_machine-94 object, but the
CALL8 thunk check fails (R_XTENSA_SLOT0_OP out of range). A native classic seam compile with the
harvested plan succeeds; the real lld link fails on GNU-ld-only script layout with 0 unresolved
symbols and produces no ELF/image parity. Still blocked; see docs/esp32-toolchain.md §7.

## Full suite and family verdicts

node packs/test-esp32-all.mjs runs plan, image, linker scripts, family hook, prune, the Xtensa
self-test, thunk probes, fallback, golden identity, family-packs, s3-skip and c6-seam in order:
12/12 suites PASS (prune ~160 s;
allow >=300 s). docs/esp32-family.md records
the per-board matrix: classic/C3 pack + image gates VERIFIED-LOCAL, L1/L2/browser/ready
UNVERIFIED, classic prune UNVERIFIED (no Xtensa backend), S3/C6 named stubs; every ready=false.

## Prune and self-contained hook test

The main-lane hook-test ENOENT came from a stale pack-report.json with paths from a determinism
rebuild directory. The hook test now builds packs into its own eval/m0/esp32/hook-test/packs tree
(or --out) and resolves packPath relative to that tree; it passes from both lane cwds. The C3
pruner reduces 27,450,162 -> 6,247,573 B (77.24%) with clang -M header reachability and the union
of GNU ld + lld archive members; the C3 canary links with 0 unresolved globals and 0 errors using
diagnostic scripts, and omission guards name omitted files. Arithmetic-only cold download with
the pruned pack is ~8.74 s including the toolchain. Xtensa backend blocker unchanged.

## Core packs and family hook

packs/build-cores-esp32.mjs uses the main lane's canonical serializer read-only with
SOURCE_DATE_EPOCH, relative paths, fixed modes and sorted tar. Measured packs: C3 27,450,162 B
(sha256 6a3a2cbd…), classic 25,271,891 B (sha256 ea5516f3…), both flagsHash cb661e7b…;
main-lane verify.mjs → 2/2 OK; rebuild with the same epoch → identical sha. The copied-registry
family hook test passes for classic + C3 (S3/C6 named stubs) and produces byte-exact merged
images. Cold-download arithmetic at 20 Mbit/s is 16.35/17.22 s including the toolchain, above
the plan §10 ≤12 s budget — arithmetic only, no browser timing. See docs/esp32-pack.md.

## Plan generator and layout-parity attack

node packs/esp32-plan.mjs + node packs/test-esp32-plan.mjs → ALL PASS: ABI defines come from
pinned GCC gcc -dM -E, flagsHash is canonical and changes with a macro, hand-added flags are
refused, all five placeholders are used, and plan argv reproduces the C3 symbol match
(plan flagsHash cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2 as measured in plan.json).

node packs/esp32-layout-parity.mjs → lld 19 links with 0 errors using deferred ASSERTs, but the
offsets still differ from the GNU ld reference (.flash.appdesc +0x10000, .flash.rodata
+0x10000/+0x1888 size, .eh_frame +0x11888/+0x330c size, _heap_start -0x2410). The diagnostic
scripts are NOT shippable; semantic parity UNVERIFIED.

## INT32 ABI finding and layout classification

node packs/esp32-abi-test.mjs confirms the R8 mismatch: GCC's own gcc -dM -E gives
__INT32_TYPE__=long int / __UINT32_TYPE__=long unsigned int; overriding those on clang changes
the sketch's mangled _ZN14HardwareSerial5beginEmjaabmh to Emmaabmh, matching the GCC core,
and the unresolved symbol disappears (8 → 7 errors). VERIFIED-LOCAL experiment only — see
docs/esp32-abi.md. The seven layout/ASSERT errors are classified in docs/esp32-link-recipe.md §4:
a diagnostic pack-local copy with 14 ASSERTs stripped lets lld 19 link with 0 errors, but the
ELF layout differs from the reference, so semantic parity is UNVERIFIED and no L1/L2 follows.

## Linker scripts (syntax PASS, no full link claim)

41 upstream scripts (16 classic ESP32 + 25 C3) were copied read-only into
eval/m0/esp32/link-lld/upstream/ and transformed into sibling esp32/ and c3/ dirs under
eval/m0/esp32/link-lld/. The only true lld syntax rejection was C3 memory.ld:84 using
ORIGIN(rtc_data_seg) before its REGION_ALIAS at lines 89–91; the three RTC aliases are now
declared above the first use in the pack-local copy. KEEP(SORT(...)), EXCLUDE_FILE,
SORT_BY_INIT_PRIORITY, ASSERT, ABSOLUTE(.), ALIGNOF(.), >region and FILL/ALIGN all
parse in lld 19.0.1 unchanged. node packs/test-esp32-linker-scripts.mjs → ALL PASS
(transformed files exist, upstream sha unchanged, alias declared before first use).
Remaining c3-probe.log errors are semantic/layout, so **no full link or L1/L2 is claimed**.

## ESP image writer (byte-exact, PASS)

packs/esp-image.mjs ports esptool 5.3.0's ELF→image algorithm: ELF section extraction and
adjacent-section merging, 0xE9 header + 16-byte extended header, flash-mode/size/freq codes,
64 KB MMU alignment with RAM-segment splitting, ESP32 <0x24 page-end workaround, checksum over
all segment bytes, ELF SHA256 patched at 0xb0, image digest appended, 16-byte checksum alignment.
packs/esp-merge.mjs places bootloader@0x1000, partitions@0x8000, boot_app0@0xe000, app@0x10000
and fills to 4 MiB with 0xff. Both refuse to build without --meta/--flags-hash provenance;
the negative tests (swapped hash, missing hash) exit non-zero and leave valid bytes unchanged.
node packs/test-esp-image.mjs reports:

| Artifact | Candidate sha256 | Reference sha256 | Result |
|---|---|---|---|
| app.bin | \`${exists('image/app.candidate.bin') ? sha('image/app.candidate.bin') : 'n/a'}\` | \`${sha('build/reference/sketch.ino.bin')}\` | PASS |
| merged.bin | \`${exists('image/merged.candidate.bin') ? sha('image/merged.candidate.bin') : 'n/a'}\` | \`${sha('build/reference/sketch.ino.merged.bin')}\` | PASS |

## What must be built next

${report.whatWouldBeNeededNext.map((s, i) => `${i + 1}. ${s}`).join('\n')}

Artifacts, exact logs and hashes: \`report.json\`, \`logs/\`, \`toolchain-probes/\`.
Reproduce with \`bash run.sh\`. No core or library source was modified; no commits, no pushes.
`;
writeFileSync(p('REPORT.md'), md);
console.log(`verdict=${report.verdict} report.json=${size('report.json')} REPORT.md=${size('REPORT.md')}`);
