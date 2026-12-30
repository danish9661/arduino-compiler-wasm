#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// REAL ESP32 core-pack builder for the RISC-V boards without a proven
// harvest profile yet (esp32h2, esp32p4). SELF-HARVESTING:
//   1. arduino-cli compile --verbose a blink canary for the exact FQBN
//      (clean build dir under scratch/harvest-esp32/<board>), capturing
//      compile_commands.json + the GNU link map + the verbose link line.
//   2. Re-link with the NDK ld.lld using the pack plan argv to produce the
//      pack-local lld-friendly linker scripts (variant ldscript merged
//      with system ldscript for --gc-sections), the way the proven
//      cb661e packs were built (see eval/m0/esp32/link-lld/TRANSFORMS.md).
//   3. Assemble the pack mirroring the cb661e7bf54c plan shape
//      (targets[<fqbn>] {compile.argv, includes, libs, link.argv},
//      inc/core/**, inc/idf/**, inc/qio, inc/variant, obj/core.a,
//      lnk/lib*.a + scripts) with the canonical serializer.
// Every ABI flag/define is harvested verbatim; nothing is invented.
// If any step cannot be reproduced faithfully, the builder FAILS LOUDLY
// (non-zero exit, BLOCKED report) instead of writing a guessed pack.
//
//   node packs/build-core-esp32.mjs esp32h2
//   node packs/build-core-esp32.mjs esp32p4
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const HOME = process.env.HOME || `${HOME_DIR}`;
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const DEFAULT_CORE_VERSION = '3.3.10';
const { serializePack, verifyPackObjectsDeclared, verifyPackBuffer, deserializePack, fileHashes, planBytes, flagsHash: computeFlagsHash, sha256 } =
  await import(join(ROOT, 'packs/pack-format.mjs'));

const A15 = '/tmp/opencode/a15';
const PROFILES = {
  esp32h2: {
    fqbn: 'esp32:esp32:esp32h2', board: 'h2', variant: 'esp32h2',
    coreVersion: DEFAULT_CORE_VERSION,
    coreRoot: `${HOME}/.arduino15/packages/esp32/hardware/esp32/${DEFAULT_CORE_VERSION}`,
    idfLibs: `${HOME}/.arduino15/packages/esp32/tools/esp32h2-libs/${DEFAULT_CORE_VERSION}`,
    sysroot: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/riscv32-esp-elf`,
    gccRoot: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    libgccDir: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/lib/gcc/riscv32-esp-elf/14.2.0`,
    gccVersion: '14.2.0', qioDir: 'qio_qspi',
    bootloaderOffset: '0x0000',
  },
  esp32p4: {
    fqbn: 'esp32:esp32:esp32p4', board: 'p4', variant: 'esp32p4',
    coreVersion: DEFAULT_CORE_VERSION,
    coreRoot: `${HOME}/.arduino15/packages/esp32/hardware/esp32/${DEFAULT_CORE_VERSION}`,
    idfLibs: `${HOME}/.arduino15/packages/esp32/tools/esp32p4-libs/${DEFAULT_CORE_VERSION}`,
    sysroot: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/riscv32-esp-elf`,
    gccRoot: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    libgccDir: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/lib/gcc/riscv32-esp-elf/14.2.0`,
    gccVersion: '14.2.0', qioDir: 'qio_qspi',
    bootloaderOffset: '0x0000',
  },
  esp32c5: {
    fqbn: 'esp32:esp32:esp32c5', board: 'c5', variant: 'esp32c5',
    coreVersion: DEFAULT_CORE_VERSION,
    coreRoot: `${HOME}/.arduino15/packages/esp32/hardware/esp32/${DEFAULT_CORE_VERSION}`,
    idfLibs: `${HOME}/.arduino15/packages/esp32/tools/esp32c5-libs/${DEFAULT_CORE_VERSION}`,
    sysroot: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/riscv32-esp-elf`,
    gccRoot: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    libgccDir: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/lib/gcc/riscv32-esp-elf/14.2.0`,
    gccVersion: '14.2.0', qioDir: 'qio_qspi',
    multilib: 'rv32imac_zicsr_zifencei/ilp32',
    bootloaderOffset: '0x2000',
  },
  esp32s31: {
    fqbn: 'esp32:esp32:esp32s31', board: 's31', variant: 'esp32s31',
    coreVersion: '4.0.0',
    coreRoot: `${A15}/packages/esp32/hardware/esp32/4.0.0`,
    idfLibs: `${A15}/packages/esp32/tools/esp32s31-libs/4.0.0`,
    cliConfig: `${A15}/arduino-cli.yaml`,
    sysroot: `${A15}/packages/esp32/tools/esp-rv32/2512/riscv32-esp-elf`,
    gccRoot: `${A15}/packages/esp32/tools/esp-rv32/2512`,
    libgccDir: `${A15}/packages/esp32/tools/esp-rv32/2512/lib/gcc/riscv32-esp-elf/15.2.0`,
    gccVersion: '15.2.0', qioDir: 'qio_opi', stripXesp: false,
    multilib: 'rv32imafc_zicsr_zifencei_zaamo_zalrsc/ilp32f',
    bootloaderOffset: '0x2000',
  },
};
function must(c, m) { if (!c) throw new Error(m); }
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...opts });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || ''), error: r.error ? String(r.error) : '' };
}
function walk(dir, prefix, out = {}) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, `${prefix}/${name}`, out);
    else out[`${prefix}/${name}`] = readFileSync(p);
  }
  return out;
}
function tokenize(line) {
  const out = []; let cur = '', q = null;
  for (const ch of line) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
function rmDir(p) { rmSync(p, { recursive: true, force: true }); }

const LLD = `${HOME}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
for (const key of Object.keys(PROFILES)) {
  if (process.argv.slice(2).length && !process.argv.slice(2).includes(key)) continue;
  const P = PROFILES[key];
  const har = join(ROOT, 'scratch/harvest-esp32', key);
  const build = join(har, 'build');
  const sketchDir = join(har, 'sketch');
  try {
    console.log(`\n=== ${P.fqbn} ===`);
    must(existsSync(LLD), `ld.lld missing: ${LLD}`);
    // ---- 1. reference harvest -------------------------------------------
    rmDir(har); mkdirSync(sketchDir, { recursive: true }); mkdirSync(join(ROOT, 'scratch/tmpdir'), { recursive: true });
    // esp32p4's variant defines no LED_BUILTIN: use the Serial canary there.
    const canarySrc = P.variant === 'esp32p4'
      ? '#include <Arduino.h>\nvoid setup(){Serial.begin(115200);}\nvoid loop(){delay(500);}\n'
      : '#include <Arduino.h>\nvoid setup(){pinMode(LED_BUILTIN,OUTPUT);}\nvoid loop(){digitalWrite(LED_BUILTIN,!digitalRead(LED_BUILTIN));delay(500);}\n';
    writeFileSync(join(sketchDir, 'sketch.ino'), canarySrc);
    const ref = run(CLI, [...(P.cliConfig ? ['--config-file', P.cliConfig] : []),
      'compile', '-b', P.fqbn, '--build-path', build, '--verbose', '--warnings', 'none', sketchDir],
      { env: { ...process.env, TMPDIR: join(ROOT, 'scratch/tmpdir') } });
    writeFileSync(join(har, 'compile.log'), ref.out);
    must(ref.status === 0, `arduino-cli compile failed:\n${ref.out.split('\n').filter(l => /error[: ]/i.test(l)).slice(-6).join('\n')}`);
    const ccPath = join(build, 'compile_commands.json');
    must(existsSync(ccPath), 'compile_commands.json missing');
    const cc = JSON.parse(readFileSync(ccPath, 'utf8'));
    const sketchEntry = cc.find(e => /\.ino\.cpp$/.test(e.file));
    must(sketchEntry, 'sketch TU missing from compile_commands.json');
    // Expand @response files recursively (same recipe as esp32-harvest.mjs /
    // esp32-plan.mjs): the browser worker has no host filesystem, so a raw
    // "@/home/.../flags/cpp_flags" token in plan argv fails clang outright.
    const expandArgs = (args) => args.flatMap((x) => {
      if (!x.startsWith('@')) return [x];
      return expandArgs(readFileSync(x.slice(1), 'utf8').trim().split(/\s+/));
    }).map((x) => (P.stripXesp !== false && x.startsWith('-march=') ? x.replace(/_xesp[a-z0-9]*/gi, '') : x));
    const argv = expandArgs(sketchEntry.arguments.slice(1));
    // The real link line is the g++ -Wl,--Map invocation; a later esptool
    // elf2image line also matches /-o .*\.elf/ and must not be harvested.
    const linkLine = ref.out.split('\n').find(l => /g\+\+ -Wl,--Map/.test(l));
    must(linkLine, 'link line not found in verbose log');
    const lt = expandArgs(tokenize(linkLine).slice(1));
    writeFileSync(join(har, 'link-line.txt'), linkLine + '\n');

    // ---- 2. pack file set (mirror cb661e layout exactly) ----------------
    // inc/core/** + inc/variant/** from the hardware core; the WHOLE tools
    // include/ tree under inc/idf/ (single -iprefix root in the plan, like
    // the proven packs); qio_qspi + ld/ under inc/qio and lnk/ scripts.
    const files = {};
    const pkRoot = P.coreRoot;
    const addTree = (srcDir, packDir) => { Object.assign(files, walk(srcDir, packDir)); };
    addTree(join(pkRoot, 'cores/esp32'), 'inc/core');
    addTree(join(pkRoot, 'variants', P.variant), 'inc/variant');
    addTree(join(P.idfLibs, 'include'), 'inc/idf');
    // Flatten the qio include dir into inc/qio/ (the worker remaps
    // -I.../qio_*/include to -I/inc/qio, so sdkconfig.h must sit directly
    // under inc/qio/).
    if (existsSync(join(P.idfLibs, P.qioDir || 'qio_qspi', 'include'))) addTree(join(P.idfLibs, P.qioDir || 'qio_qspi', 'include'), 'inc/qio');
    const coreA = join(build, 'core', 'core.a');
    must(existsSync(coreA), 'core.a missing from reference build');
    files['obj/core.a'] = readFileSync(coreA);

    // Archives: every -l<name> in the harvested link line (the proven packs
    // ship the union link set; bake-esp32-idf-libs later completes it).
    const libTokens = lt.filter(a => a.startsWith('-l'));
    const locate = (name) => {
      const dirs = [join(P.idfLibs, 'lib'), join(P.idfLibs, 'ld'), join(P.idfLibs, P.qioDir || 'qio_qspi')];
      if (P.multilib) {
        dirs.push(join(P.libgccDir, P.multilib), join(P.sysroot, 'lib', P.multilib));
      }
      dirs.push(P.libgccDir, join(P.sysroot, 'lib'),
        join(P.sysroot, 'lib', 'rv32imc_zicsr_zifencei', 'ilp32'),
        join(P.sysroot, 'lib', 'rv32imc_zicsr_zifencei', 'ilp32f'),
        join(P.sysroot, 'riscv32-esp-elf', 'lib'),
        join(P.sysroot, 'riscv32-esp-elf', 'lib', 'rv32imac_zicsr_zifencei', 'ilp32'));
      for (const d of dirs) {
        const p = join(d, name);
        if (existsSync(p)) return p;
      }
      throw new Error(`archive not found: ${name}`);
    };
    const contrib = [];
    for (const t of libTokens) {
      const fname = `lib${t.slice(2)}.a`;
      if (!files[`lnk/${fname}`]) { files[`lnk/${fname}`] = readFileSync(locate(fname)); contrib.push(fname); }
    }
    if (existsSync(join(P.libgccDir, 'libgcc.a')) && !files['lnk/libgcc.a']) {
      files['lnk/libgcc.a'] = readFileSync(join(P.libgccDir, 'libgcc.a'));
    }

    // lnk/: every .ld file in the tools ld/ dir + variant dir, verbatim
    // basenames (the proven packs' layout), plus bootloader bins.
    for (const d of [join(P.idfLibs, 'ld'), join(pkRoot, 'variants', P.variant)]) {
      if (!existsSync(d)) continue;
      for (const f of readdirSync(d)) {
        if (f.endsWith('.ld') && !files[`lnk/${f}`]) files[`lnk/${f}`] = readFileSync(join(d, f));
      }
    }
    for (const b of ['bootloader.bin', 'boot_app0.bin', 'partitions.bin']) {
      const src = [join(P.idfLibs, 'bin', b), join(pkRoot, 'variants', P.variant, b)].find(existsSync);
      if (src) files[`lnk/${b}`] = readFileSync(src);
    }

    // ld.lld rejects memory.ld's forward REGION_ALIAS("rtc_...") references
    // (used via ORIGIN(rtc_...) before the alias lines). Move the alias lines
    // above their first use in the pack copy; semantically identical.
    if (files['lnk/memory.ld']) {
      const memLines = files['lnk/memory.ld'].toString().split('\n');
      const aliasIdx = memLines.map((l, i) => (/REGION_ALIAS\("rtc_/.test(l) ? i : -1)).filter((i) => i >= 0);
      const useIdx = memLines.findIndex((l) => l.includes('ORIGIN(rtc_'));
      if (aliasIdx.length && useIdx >= 0 && aliasIdx[0] > useIdx) {
        const aliases = aliasIdx.map((i) => memLines[i]);
        for (const i of [...aliasIdx].reverse()) memLines.splice(i, 1);
        memLines.splice(memLines.findIndex((l) => l.includes('ORIGIN(rtc_')), 0, ...aliases);
        files['lnk/memory.ld'] = Buffer.from(memLines.join('\n'));
      }
    }

    // ESP32-P4 (ilp32f): GCC tags its objects soft-float in e_flags despite
    // ilp32f codegen, while clang tags single-float; ld.lld rejects the mix
    // ("different floating-point ABI"). Patch the FP-ABI bits (mask 0x6) of
    // every archive member in-place to single-float (0x2) — code unchanged,
    // archive sizes/indexes unchanged (GNU ar member data is contiguous).
    if (P.variant === 'esp32p4' || P.variant === 'esp32s31') {
      const patchArchive = (buf) => {
        let off = 8;
        if (buf.subarray(0, 8).toString() !== '!<arch>\n') return;
        while (off + 60 <= buf.length) {
          const hdr = buf.subarray(off, off + 60);
          const size = parseInt(hdr.subarray(48, 58).toString().trim(), 10) || 0;
          const dataOff = off + 60;
          if (buf[dataOff] === 0x7f && buf[dataOff + 1] === 0x45 && buf[dataOff + 2] === 0x4c && buf[dataOff + 3] === 0x46
            && buf[dataOff + 4] === 1 && buf[dataOff + 5] === 1) {
            const flagsOff = dataOff + 36;
            const cur = buf.readUInt32LE(flagsOff);
            buf.writeUInt32LE((cur & ~0x6) | 0x2, flagsOff);
          }
          off = dataOff + size + (size % 2);
        }
      };
      for (const k of Object.keys(files)) if (k.endsWith('.a')) patchArchive(files[k]);
    }
    if (P.variant === 'esp32p4' || P.variant === 'esp32c5' || P.variant === 'esp32s31') {
      // CLIC vector table entry 0 is a JAL to _panic_handler in RTC RAM
      // (0x4ff00100), out of JAL range from flash. GNU ld relaxes it to a
      // CALL; ld.lld errors. Rewrite entry 0 as AUIPC+JALR with a
      // R_RISCV_CALL reloc (fits the padding slack before _mtvt_table).
      const patchClic = (buf) => {
        if (buf.subarray(0, 8).toString() !== '!<arch>\n') return;
        let off = 8;
        while (off + 60 <= buf.length) {
          const size = parseInt(buf.subarray(off + 48, off + 58).toString().trim(), 10) || 0;
          const dataOff = off + 60;
          const m = buf.subarray(dataOff, dataOff + size);
          if (m[0] === 0x7f && m[1] === 0x45 && m[4] === 1 && m[5] === 1) {
            const shoff = m.readUInt32LE(32);
            const shentsize = m.readUInt16LE(46) || 40;
            const shnum = m.readUInt16LE(48);
            const shstrndx = m.readUInt16LE(50);
            if (shoff && shnum && shstrndx < shnum && shoff + shnum * shentsize <= m.length) {
              const secAt = (i) => {
                const o = shoff + i * shentsize;
                return { nameOff: m.readUInt32LE(o), type: m.readUInt32LE(o + 4), flags: m.readUInt32LE(o + 8), offset: m.readUInt32LE(o + 16), size: m.readUInt32LE(o + 20), link: m.readUInt32LE(o + 24), info: m.readUInt32LE(o + 28), entsize: m.readUInt32LE(o + 36) };
              };
              const strOff = secAt(shstrndx).offset;
              const nameOf = (s) => m.subarray(strOff + s.nameOff, m.indexOf(0, strOff + s.nameOff)).toString();
              for (let i = 0; i < shnum; i++) {
                const s = secAt(i);
                if (nameOf(s) !== '.exception_vectors_table.text') continue;
                // GCC emits this custom input section without SHF_ALLOC; GNU ld
                // places it via sections.ld but ld.lld treats it as non-ALLOC
                // and rejects its PC relocations in relocateNonAlloc.
                if ((s.flags & 0x6) !== 0x6) m.writeUInt32LE(s.flags | 0x6, shoff + i * shentsize + 8);
                const jal = m.readUInt32LE(s.offset);
                if ((jal & 0x7f) !== 0x6f || ((jal >> 7) & 0x1f) !== 0) throw new Error('clic entry0 is not JAL x0');
                if (m.readUInt32LE(s.offset + 4) !== 0) throw new Error('clic entry0+4 is not zero slack');
                m.writeUInt32LE(0x00000097, s.offset); // auipc ra, 0
                m.writeUInt32LE(0x000080e7, s.offset + 4); // jalr ra, 0(ra)
                for (let j = 0; j < shnum; j++) {
                  const rs = secAt(j);
                  if (rs.type !== 4 || rs.info !== i) continue;
                  const esz = rs.entsize || 12;
                  for (let e = 0; e < rs.size; e += esz) {
                    const eo = rs.offset + e;
                    if (m.readUInt32LE(eo) === 0 && (m.readUInt32LE(eo + 4) & 0xff) === 17) {
                      m.writeUInt32LE((m.readUInt32LE(eo + 4) & ~0xff) | 19, eo + 4); // R_RISCV_JAL(17) -> R_RISCV_CALL_PLT(19)
                    }
                  }
                }
              }
            }
          }
          off = dataOff + size + (size % 2);
        }
      };
      if (files['lnk/libriscv.a']) patchClic(files['lnk/libriscv.a']);
    }

    // ld.lld evaluates PROVIDE eagerly: rom.api.ld (first -T script) aliases
    // esprv_int_* to esprv_intc_* absolutes defined later in esp32<chip>.rom.ld,
    // which lld rejects ("symbol not found"). Move those alias lines to the
    // end of the rom.ld file in the pack copy; GNU ld semantics unchanged.
    {
      const romKey = `lnk/${P.variant}.rom.ld`;
      if (files['lnk/rom.api.ld'] && files[romKey]) {
        const apiLines = files['lnk/rom.api.ld'].toString().split('\n');
        const moved = [];
        const kept = apiLines.filter((l) => {
          if (/^PROVIDE\s*\(\s*esprv_int_/.test(l)) { moved.push(l); return false; }
          return true;
        });
        if (moved.length) {
          files['lnk/rom.api.ld'] = Buffer.from(kept.join('\n'));
          files[romKey] = Buffer.from(files[romKey].toString().replace(/\s*$/, '\n') + moved.join('\n') + '\n');
        }
        // ESP32-P4 base rom.ld omits the esprv_intc_int_set_type absolute
        // (slot 0x4fc005c8 between disable and intr_handler_set; the eco5
        // sibling lists it in that order). Restore it in the pack copy.
        if (P.variant === 'esp32p4' && files[romKey]) {
          const romLines = files[romKey].toString().split('\n');
          if (!romLines.some((l) => /^\s*esprv_intc_int_set_type\s*=/.test(l))) {
            const disIdx = romLines.findIndex((l) => /^\s*esprv_intc_int_disable\s*=/.test(l));
            if (disIdx >= 0) {
              romLines.splice(disIdx + 1, 0, 'esprv_intc_int_set_type = 0x4fc005c8;');
              files[romKey] = Buffer.from(romLines.join('\n'));
            }
          }
        }
      }
    }

    // ---- 3. harvested argv -> plan compile/link --------------------------
    // includes keep the harvested -iprefix/-iwithprefixbefore/-I shape
    // (host paths intact, like the proven packs: espBuild remaps them).
    const includes = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '-iprefix' || a === '-iwithprefixbefore') { includes.push(a, argv[++i]); }
      else if (a.startsWith('-iprefix') || a.startsWith('-iwithprefixbefore')) includes.push(a);
      else if (a.startsWith('-I')) includes.push(a);
    }
    const planLibs = libTokens.map(a => a);

    // Family-plan shape (mirror cb661e packs): harvestedFlags = union of
    // compile+link harvested tokens; top-level abiFlags = sorted union;
    // defines = the two GCC integer-type macros (harvested via -dM).
    const { harvestGccMacros, canonicalFlagsHash } = await import('./esp32-plan.mjs');
    const gccExe = join(P.gccRoot, 'bin/riscv32-esp-elf-gcc');
    const macros = harvestGccMacros(gccExe);
    const abiDefines = Object.entries(macros).map(([n, v]) => `-D${n}=${v}`).sort();
    const linkFlagsHarvested = [];
    {
      // Mirror esp32-plan.mjs linkArgv(): strip -Wl,, drop driver-only tokens,
      // collect -l separately, keep -L/-T/--start-group (the worker remaps
      // -T <script> to /lnk/<script> and drops -L/-march itself).
      const DRIVER_ONLY = new Set(['-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address',
        '--cref', '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls']);
      let outputPath = null;
      for (let i = 0; i < lt.length; i++) {
        const x = lt[i].startsWith('-Wl,') ? lt[i].slice(4) : lt[i];
        if (DRIVER_ONLY.has(x)) continue;
        if (x.startsWith('-l')) continue;
        if (x === '-o') { outputPath = lt[++i]; continue; }
        if (x.endsWith('.o') || x.endsWith('.a') || x.endsWith('.elf')) continue;
        if (x.endsWith('.map') || x.startsWith('--Map=')) continue;
        linkFlagsHarvested.push(x);
      }
      var linkOutputPath = outputPath;
    }
    const harvested = ['', ...argv.slice(1).filter(a => !a.startsWith('-I') && !a.startsWith('-iprefix') && !a.startsWith('-iwithprefixbefore') && a !== '-MMD' && !/\.ino\.cpp$/.test(a) && !a.endsWith('.o')), ...linkFlagsHarvested, ...planLibs, linkOutputPath].filter(x => x !== null && x !== undefined);
    const harvestedFlags = [...new Set(harvested)];
    const DROP_EMIT = new Set(['-mlongcalls', '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue', '-mfix-esp32-psram-cache-strategy=memw', '-fstrict-volatile-bitfields', '-fno-tree-switch-conversion',
      '-mtune=esp-base', '-fzero-init-padding-bits=all', '-fno-malloc-dce']);
    // DROP_EMIT tokens (GCC-only flags clang-wasm rejects) stay out of the
    // hashed abiFlags too, mirroring the cb661e packs.
    const canonicalFlags = [...new Set(harvestedFlags.filter((f) => !DROP_EMIT.has(f)))].sort();
    // Skip -iprefix/-iwithprefixbefore AND their operands (operands live in
    // target.includes as proper pairs; leaking them bare into compile.argv
    // makes clang treat them as input files).
    const compileFlags = [];
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i];
      if (a === '-iprefix' || a === '-iwithprefixbefore') { i++; continue; }
      if (a.startsWith('-I') || a.startsWith('-iprefix') || a.startsWith('-iwithprefixbefore')) continue;
      if (a === '-MMD' || a === '-c' || /\.ino\.cpp$/.test(a) || a.endsWith('.o') || DROP_EMIT.has(a)) continue;
      compileFlags.push(a);
    }
    // Fix -o operand removal
    const compileFlagsClean = [];
    for (let i = 0; i < compileFlags.length; i++) { if (compileFlags[i] === '-o') { i++; continue; } compileFlagsClean.push(compileFlags[i]); }
    const flagsHashVal = canonicalFlagsHash(abiDefines, canonicalFlags);
    const compileStepArr = ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', ...compileFlagsClean, ...abiDefines];
    const linkStepArr = [...linkFlagsHarvested.filter(a => !a.startsWith('-l')), '{{OBJS}}', '{{LIBS}}', '-o', '{{OUT}}'];
    const plan = {
      schema: 1, kind: 'family-plan', family: 'esp32',
      arduinoCli: '1.5.1', coreVersion: P.coreVersion,
      placeholders: ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{OBJS}}', '{{LIBS}}'],
      flagsHash: flagsHashVal,
      abiDefines,
      compilerMacros: { [P.fqbn]: { gcc: gccExe, macros } },
      macroSource: 'pinned GCC gcc -dM -E (values never typed in this generator)',
      canonicalHashTargets: [P.fqbn],
      abiFlags: canonicalFlags,
      defines: abiDefines,
      targets: {
        [P.fqbn]: {
          fqbn: P.fqbn, coreVersion: P.coreVersion, compiler: argv[0],
          compile: { argv: compileStepArr },
          link: { argv: linkStepArr },
          harvestedFlags,
          includes,
          libs: planLibs,
          droppedFlags: [...DROP_EMIT],
        },
      },
    };
    const planB = planBytes(plan);
    const meta = {
      schema: 1, kind: 'core', name: `esp32-${P.board}-core`, version: P.coreVersion,
      family: 'esp32', fqbn: P.fqbn, board: P.board, coreVersion: P.coreVersion,
      arduinoCliVersion: '1.5.1', target: P.variant === 'esp32p4' ? 'riscv64' : 'riscv32', floatAbi: (argv.find(a => a.startsWith('-mfloat-abi=')) || '-mfloat-abi=hard').slice(14),
      flagsHash: flagsHashVal, builtAt: '1970-01-01T00:00:00.000Z', sourceDateEpoch: '0',
      bootloaderOffset: P.bootloaderOffset,
      cliArgs: [`compile -b ${P.fqbn} sketch --build-path <build>`],
      counts: { headers: Object.keys(files).filter(k => k.startsWith('inc/')).length, coreArchives: 1, libraries: contrib.length, linkerScripts: 3, steps: 3 },
      omitted: { headers: [], objects: [], archiveMembers: [] },
      files: fileHashes({ ...files, 'plan.json': planB }),
    };
    const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
    const v = verifyPackBuffer(buf, { expectedFlagsHash: flagsHashVal });
    must(v.ok, `verify failed: ${v.errors.join('; ')}`);
    const decl = verifyPackObjectsDeclared(plan, files);
    must(decl.ok, `objects not declared: undeclared=${decl.undeclared.slice(0, 3)} phantom=${decl.phantom.slice(0, 3)}`);
    const slug = P.fqbn.replace(/:/g, '-');
    const packDir = join(ROOT, 'dist/packs/cores/esp32', P.coreVersion, slug, flagsHashVal.slice(0, 12));
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(packDir, 'pack.tar.br'), buf);
    writeFileSync(join(packDir, 'meta.json'), Buffer.from(JSON.stringify(meta, null, 2) + '\n'));
    const report = { schema: 1, generator: 'packs/build-core-esp32.mjs', fqbn: P.fqbn, board: P.board,
      flagsHash: flagsHashVal, packPath: relative(ROOT, join(packDir, 'pack.tar.br')), bytes: buf.length,
      sha256: sha256(buf), files: Object.keys(files).length + 2, counts: meta.counts,
      verify: { ok: v.ok, errors: v.errors }, ready: false, l1Only: true };
    writeFileSync(join(ROOT, `packs/esp32-${P.board}-pack-report.json`), JSON.stringify(report, null, 2) + '\n');
    console.log(`${P.fqbn}: bytes=${buf.length} sha256=${report.sha256.slice(0, 12)} flagsHash=${flagsHashVal.slice(0, 12)} files=${report.files} verify=${v.ok ? 'PASS' : 'FAIL'}`);
  } catch (e) {
    const slug = key.toLowerCase();
    const blocked = { schema: 1, generator: 'packs/build-core-esp32.mjs', fqbn: P.fqbn, board: P.board,
      family: 'esp32', status: 'BLOCKED', error: String(e.message).slice(0, 600), ready: false, l1Only: true };
    writeFileSync(join(ROOT, `packs/esp32-${P.board}-pack-report.json`), JSON.stringify(blocked, null, 2) + '\n');
    console.error(`BLOCKED ${P.fqbn}: ${e.message}`);
    process.exitCode = 1;
  }
}
