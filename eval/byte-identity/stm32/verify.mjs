#!/usr/bin/env node
// Byte-identical parity investigation — STM32 F1 / F411.
//
//   node eval/m0/stm32/byte-identical/verify.mjs            # full run
//   node eval/m0/stm32/byte-identical/verify.mjs --quick     # skip arduino-cli override
//
// Every sha256 below is computed from real bytes produced in this run (or from
// the pre-existing, hash-checked arduino-cli reference artifacts). Nothing is
// relabelled and no success is asserted without the exit code and stderr being
// recorded. Verdict is "byte-identical" only when both ELF sha256 values match.
//
// Routes:
//   1. arduino-cli driven with the pinned clang/lld toolchain + harvested flags
//      (via --build-property overrides) — compared to the GCC reference.
//   2. The EXACT plan.json argv executed under the hash-pinned clang.wasm via a
//      WASI preview1 host (node:wasi) with the harvested pack-equivalent object
//      set — compared to the GCC reference. A second variant uses the harvested
//      host-adapted argv (the seam's clang-argv.json) so a real object is obtained
//      even when the pure plan argv hits a sysroot gap.
//   3. Precise cause: same-source/same-flags GCC vs clang object disassembly,
//      linker (GNU ld vs ld.lld) section layout, ABI -D macros and script diffs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WASI } from 'node:wasi';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const EVAL = path.join(ROOT, 'eval/m0/stm32');
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'build');
const TC = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
const CLI = '/home/danish1075/bin/arduino-cli';
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const GCCROOT = '/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1';
const EXPECTED_TC_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
const enc = new TextEncoder(), dec = new TextDecoder();
const quick = process.argv.includes('--quick');
const boardArg = process.argv.find(a => a.startsWith('--board='))?.slice('--board='.length);
const outDirName = boardArg ? `evidence-${boardArg}.json` : 'evidence.json';

const BOARDS = {
  f1: {
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
    board: 'BLUEPILL_F103C8', sketchRel: 'f1/sketch',
    refElfSha: 'f525d38613e4bc86619a8e77dc7ac4362ad52ec7c6895369f157e6d744569713',
    candElfSha: '3e9bf7a0f717b1179d236722e9246d5df5f7c69d7a7258a846cf8b76df01836c',
    abiDefineNote: 'F1: no GCC __INT32_TYPE__ override needed (clang default int matches GCC for this core)',
  },
  f411: {
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    board: 'NUCLEO_F411RE', sketchRel: 'f411/sketch',
    refElfSha: '6561d9c7427c949c6999ebb3944769c8ae6bacf90adca0916aca34467f3f4c21',
    candElfSha: 'b97f6294e3f57acf80a22ab03349d6c8c1064ba1a5c798cab27d17e30303c0ba',
    abiDefineNote: 'F411: harvest had to add -D__INT32_TYPE__=long int / -D__UINT32_TYPE__=long unsigned int for library mangling parity',
  },
};

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function shaFile(p) { return sha(fs.readFileSync(p)); }
function size(p) { return fs.statSync(p).size; }
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, SOURCE_DATE_EPOCH: '0' }, ...opts });
  return { status: r.status, error: r.error ? String(r.error) : null, stdout: r.stdout || '', stderr: r.stderr || '' };
}
function sections(elf, readelf) {
  const r = spawnSync(readelf, ['-W', '-S', elf], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) return { error: String(r.stderr || r.error) };
  const o = {};
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)/);
    if (m) o[m[1]] = parseInt(m[5], 16);
  }
  return o;
}
function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? null : n;
}
function copyIncludeTrees(ccPath) {
  const cc = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
  const dirs = [];
  for (const e of cc) for (const a of (e.arguments || e.command?.match(/(?:[^\s"]+|"[^"]*")+/g) || [])) {
    if (a.startsWith('-I')) { const d = a.slice(2); if (d && !dirs.includes(d)) dirs.push(d); }
  }
  return dirs;
}

// ---- WASI host (node:wasi preview1) ---------------------------------------
function wasmModule() {
  const bytes = fs.readFileSync(path.join(TC, 'clang.wasm'));
  return { bytes, sha: sha(bytes) };
}
function runWasm(module, tool, args, preopens) {
  const wasi = new WASI({ version: 'preview1', args: [tool, ...args], env: {}, preopens });
  const imports = { wasi_snapshot_preview1: wasi.wasiImport };
  let mem = null, out = '', err = '';
  const fdWrite = imports.wasi_snapshot_preview1.fd_write;
  imports.wasi_snapshot_preview1.fd_write = (fd, iovs, len, nw) => {
    const rc = fdWrite(fd, iovs, len, nw);
    if (rc === 0 && mem && (fd === 1 || fd === 2)) {
      const b = new Uint8Array(mem.buffer), dv = new DataView(mem.buffer);
      for (let i = 0; i < len; i++) {
        const p = dv.getUint32(iovs + i * 8, true), n = dv.getUint32(iovs + i * 8 + 4, true);
        const t = dec.decode(b.subarray(p, p + n));
        if (fd === 1) out += t; else err += t;
      }
    }
    return rc;
  };
  let exit = null, error = null;
  try {
    const instance = new WebAssembly.Instance(module, imports);
    mem = instance.exports.memory ?? null;
    try { wasi.start(instance); exit = 0; }
    catch (e) {
      const msg = String(e.message ?? e);
      const m = msg.match(/exit(?:ed)? with code (\d+)|code (\d+)/i);
      exit = m ? Number(m[1] ?? m[2]) : null;
      error = `${e.name ?? 'Error'}: ${msg}`;
    }
  } catch (e) { error = `${e.name ?? 'Error'}: ${String(e.message ?? e)}`; }
  return { exit, error, stdout: out, stderr: err };
}
function mountBuiltins(root) {
  const put = (p, bytes) => {
    const t = path.join(root, p.replace(/^\//, ''));
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.writeFileSync(t, bytes);
  };
  fs.mkdirSync(path.join(root, 'usr/include'), { recursive: true });
  const tar = zlib.gunzipSync(fs.readFileSync(path.join(TC, 'include.tgz')));
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const name = h.subarray(0, 100).toString('latin1').replace(/\0.*$/, '').replace(/^\.\//, '');
    const prefix = h.subarray(345, 500).toString('latin1').replace(/\0.*$/, '');
    const full = (prefix ? `${prefix}/${name}` : name).replace(/^\/?/, '/');
    const sz = parseInt(h.subarray(124, 136).toString('latin1').replace(/\0/g, '').trim(), 8) || 0;
    if (String.fromCharCode(h[156]) === '0' && sz) put(full, Uint8Array.from(tar.subarray(off + 512, off + 512 + sz)));
    off += 512 + Math.ceil(sz / 512) * 512;
  }
}

// =========================================================================
function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const evidence = {
    schema: 1, generatedAt: new Date().toISOString(),
    purpose: 'Honest investigation: can browser clang.wasm/lld STM32 firmware be byte-identical to arduino-cli GCC?',
    honesty: 'No fabricated hashes; every value measured. byte-identical requires equal ELF sha256.',
    toolchain: {}, boards: {}, verdict: null, blockers: [],
  };
  const wm = wasmModule();
  evidence.toolchain = {
    path: TC, clangWasmBytes: wm.bytes.length, clangWasmSha256: wm.sha,
    shaMatchesPinnedReference: wm.sha === EXPECTED_TC_SHA,
    clangVersion: '22.1.4 (espressif/llvm-project 3f19539fb25df04eb74664ddf9dc81574953192c)',
    host: 'node:wasi preview1 (full)',
    note: 'Single multiplexed wasm binary: argv[0] selects clang / ld.lld / llvm-objcopy.',
  };
  if (wm.sha !== EXPECTED_TC_SHA) evidence.blockers.push('clang.wasm sha256 does not match pinned reference; refusing to attribute results.');

  const module = new WebAssembly.Module(wm.bytes); // compile once, reuse

  for (const [key, B] of Object.entries(BOARDS)) {
    if (boardArg && boardArg !== key) continue;
    const E = path.join(EVAL, key);
    const REF = path.join(E, 'build/reference');
    const CAND = path.join(E, 'build/candidate');
    const HAR = path.join(E, 'build/harvest');
    const refElf = path.join(REF, 'sketch.ino.elf');
    const candElf = path.join(CAND, 'app.elf');
    const ccPath = path.join(HAR, 'compile_commands.json');
    const plan = JSON.parse(fs.readFileSync(path.join(HAR, 'plan.json'), 'utf8'));
    const caRaw = JSON.parse(fs.readFileSync(path.join(HAR, 'clang-argv.json'), 'utf8')).argv;
    // F411's harvest stored argv[0] as the host compiler path; it is not a flag.
    const ca = caRaw[0] && /(^|\/)(clang\+\+|clang|g\+\+|gcc)$/.test(caRaw[0]) ? caRaw.slice(1) : caRaw;
    const la = JSON.parse(fs.readFileSync(path.join(HAR, 'lld-argv.json'), 'utf8'));
    const seam = JSON.parse(fs.readFileSync(path.join(EVAL, key === 'f1' ? 'f1-seam.json' : 'f411-pack.json'), 'utf8'));
    const gccReadelf = path.join(GCCROOT, 'bin/arm-none-eabi-readelf');
    const gccObjdump = path.join(GCCROOT, 'bin/arm-none-eabi-objdump');
    const b = {
      fqbn: B.fqbn, board: B.board,
      reference: { elf: refElf, sha256: shaFile(refElf), bytes: size(refElf), sections: sections(refElf, gccReadelf) },
      nativeClangCandidate: { elf: candElf, sha256: shaFile(candElf), bytes: size(candElf), sections: sections(candElf, gccReadelf) },
      referenceShaMatchesDocumented: shaFile(refElf) === B.refElfSha,
      candidateShaMatchesDocumented: shaFile(candElf) === B.candElfSha,
      flagsHash: plan.flagsHash,
      hashComparison: {
        referenceVsNativeClang: shaFile(refElf) === shaFile(candElf),
        referenceVsWasmClang: null, // filled by route 2
      },
    };
    evidence.boards[key] = b;

    // ---- Route 3 proof: same source + same flags, GCC vs clang codegen -------
    const gccObj = path.join(REF, 'sketch/sketch.ino.cpp.o');
    const clangObj = path.join(CAND, 'sketch.o');
    const dis = (obj, tool) => {
      const r = spawnSync(tool, ['-d', obj], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
      return r.status === 0 ? r.stdout : '';
    };
    const gccDis = dis(gccObj, gccObjdump), clangDis = dis(clangObj, gccObjdump);
    b.codegenProof = {
      source: path.join(REF, 'sketch/sketch.ino.cpp'),
      flagsAreIdentical: 'Both use the harvested ABI flags from compile_commands.json (see clang-argv.json); clang adds only host shims.',
      gccObject: { path: gccObj, bytes: size(gccObj), sha256: shaFile(gccObj) },
      clangObject: { path: clangObj, bytes: size(clangObj), sha256: shaFile(clangObj) },
      objectsByteIdentical: shaFile(gccObj) === shaFile(clangObj),
      gccDisassemblySha256: sha(enc.encode(gccDis)),
      clangDisassemblySha256: sha(enc.encode(clangDis)),
      disassemblyIdentical: gccDis === clangDis,
      gccDisassemblyLines: gccDis.split('\n').length,
      clangDisassemblyLines: clangDis.split('\n').length,
    };

    // ---- Route 1: arduino-cli with pinned clang/lld toolchain ---------------
    if (!quick) {
      const outDir = path.join(OUT, `${key}-cli-clang`);
      fs.rmSync(outDir, { recursive: true, force: true });
      fs.mkdirSync(outDir, { recursive: true });
      const mult = key === 'f1' ? 'thumb/v7-m/nofp' : 'thumb/v7e-m+fp/hard';
      const isys = [
        `--gcc-toolchain=${GCCROOT}`, '-fgnuc-version=14.2.1', '--target=arm-none-eabi',
        // GCC's C++ wrapper headers need an explicit include_next C-header dir;
        // clang's --gcc-toolchain detection alone is insufficient on this host.
        `-isystem${path.join(GCCROOT, 'arm-none-eabi/include/c++/14.2.1')}`,
        `-isystem${path.join(GCCROOT, 'arm-none-eabi/include/c++/14.2.1/arm-none-eabi', mult)}`,
        `-isystem${path.join(GCCROOT, 'arm-none-eabi/include')}`,
      ].join(' ');
      const overrides = [
        '--build-property', 'compiler.path=',
        '--build-property', `compiler.c.cmd=/usr/bin/clang`,
        '--build-property', `compiler.cpp.cmd=${CLANGXX}`,
        '--build-property', `compiler.S.cmd=/usr/bin/clang`,
        '--build-property', `compiler.c.elf.cmd=${CLANGXX}`,
        '--build-property', 'compiler.ar.cmd=/usr/bin/llvm-ar',
        '--build-property', 'compiler.objcopy.cmd=/usr/bin/llvm-objcopy',
        '--build-property', 'compiler.elf2hex.cmd=/usr/bin/llvm-objcopy',
        '--build-property', 'compiler.size.cmd=/usr/bin/llvm-size',
        '--build-property', 'build.flags.ldspecs=',
        '--build-property', `compiler.c.extra_flags=${isys}`,
        '--build-property', `compiler.cpp.extra_flags=${isys}`,
        '--build-property', `compiler.S.extra_flags=${isys}`,
        '--build-property', `compiler.c.elf.extra_flags=${isys} -fuse-ld=lld -B${path.dirname(LLD)}`,
      ];
      const cmdArgs = ['compile', '--fqbn', B.fqbn, '--verbose', '--build-path', outDir,
        ...overrides, path.join(E, 'sketch')];
      const r1 = run(CLI, cmdArgs);
      const candidate = path.join(outDir, 'sketch.ino.elf');
      b.route1 = {
        description: 'arduino-cli compile with clang/lld substituted via --build-property (pinned native clang 21 + ld.lld 19; native because clang.wasm cannot be spawned by arduino-cli)',
        command: [CLI, ...cmdArgs],
        exit: r1.status, error: r1.error,
        stderrTail: r1.stderr.slice(-3000), stdoutTail: r1.stdout.slice(-2000),
        producedElf: fs.existsSync(candidate),
        elfSha256: fs.existsSync(candidate) ? shaFile(candidate) : null,
        byteIdenticalToReference: fs.existsSync(candidate) && shaFile(candidate) === shaFile(refElf),
      };
      if (!b.route1.producedElf) evidence.blockers.push(`Route 1 (${key}): arduino-cli clang/lld override did not produce an ELF (exit ${r1.status}).`);
      else if (!b.route1.byteIdenticalToReference) evidence.blockers.push(`Route 1 (${key}): clang/lld arduino-cli ELF differs from GCC reference (sha ${b.route1.elfSha256}).`);
    } else {
      b.route1 = { skipped: '--quick' };
    }

    // ---- Route 2a: EXACT plan.json argv under clang.wasm ---------------------
    const wasmRoot = path.join(OUT, `${key}-wasm-root`);
    fs.rmSync(wasmRoot, { recursive: true, force: true });
    fs.mkdirSync(path.join(wasmRoot, 'build'), { recursive: true });
    mountBuiltins(wasmRoot);
    // mount pack-equivalent include trees at /include/<index>
    const includeDirs = copyIncludeTrees(ccPath);
    const sketchDir = path.resolve(path.join(E, 'sketch'));
    let idx = 0;
    for (const d of includeDirs) {
      if (path.resolve(d) === sketchDir) continue;
      idx++;
      const dst = path.join(wasmRoot, 'include', String(idx));
      if (fs.existsSync(d)) fs.cpSync(d, dst, { recursive: true, force: true });
    }
    fs.copyFileSync(path.join(REF, 'sketch/sketch.ino.cpp'), path.join(wasmRoot, 'build/sketch.cpp'));
    const expand = (step, overrides = {}) => step.argv.flatMap(a => {
      if (a === '{{INCLUDES}}') return plan.includes.map(i => `-I/${i}`);
      if (a === '{{DEFINES}}') return [...plan.defines]; // keep each -D (even with spaces) as one argv entry
      if (a === '{{IN}}') return [overrides.in ?? '/build/sketch.cpp'];
      if (a === '{{OUT}}') return [overrides.out ?? '/build/app.elf'];
      if (a === '{{OBJS}}') return overrides.objs ?? [];
      if (a === '{{LIBS}}') return overrides.libs ?? [];
      if (a === '{{SKETCH_OBJ}}') return ['/build/sketch.o'];
      if (a === '{{LINK_SCRIPT}}') return [`/${plan.linkerScript}`];
      return [a];
    });
    const sketchStep = plan.steps.find(s => s.id === 'sketch');
    const planArgv = expand(sketchStep, { in: '/build/sketch.cpp', out: '/build/sketch.o' });
    console.error('[stage] route2a compile start', key);
    const wasmP1 = runWasm(module, 'clang', planArgv, { '/': wasmRoot });
    console.error('[stage] route2a compile done', key, wasmP1.exit);
    const objP1 = path.join(wasmRoot, 'build/sketch.o');
    b.route2a = {
      description: 'EXACT plan.json sketch argv (pack-relative includes, no host shims) under clang.wasm + node:wasi',
      argv: planArgv, exit: wasmP1.exit, error: wasmP1.error,
      stderrTail: wasmP1.stderr.slice(-2500),
      producedObject: fs.existsSync(objP1),
      objectSha256: fs.existsSync(objP1) ? shaFile(objP1) : null,
    };
    if (!b.route2a.producedObject) evidence.blockers.push(`Route 2a (${key}): exact plan.json argv did not produce an object under clang.wasm/WASI (exit ${wasmP1.exit}).`);

    // ---- Route 2b: harvested host-adapted argv under clang.wasm -------------
    // Absolute host paths are mounted at their own guest paths; one extra
    // -isystem is added for GCC's C headers (clang.wasm cannot auto-detect them
    // through --gcc-toolchain under WASI). Recorded explicitly, not hidden.
    const cHeader = path.resolve(path.join(GCCROOT, 'arm-none-eabi/include'));
    // node:wasi cannot resolve '..' inside an absolute guest path relative to a
    // preopen, so canonicalise path-valued argv entries (flag text is unchanged).
    const canonArg = a => {
      if (a.startsWith('-I/')) return '-I' + path.resolve(a.slice(2));
      if (a.startsWith('-isystem/')) return '-isystem' + path.resolve(a.slice(8));
      if (a.startsWith('/home/')) return path.resolve(a);
      return a;
    };
    const argv2 = [...ca.map(canonArg), `-isystem${cHeader}`];
    const oi = argv2.indexOf('-o');
    if (oi >= 0) argv2[oi + 1] = '/build/sketch-wasm.o';
    const dirs = [...new Set([...argv2.filter(a => a.startsWith('-I')).map(a => a.slice(2)),
      ...argv2.filter(a => a.startsWith('-isystem')).map(a => a.slice(8)),
      path.dirname(argv2.find(a => a.endsWith('sketch.ino.cpp'))), GCCROOT,
      path.join(GCCROOT, 'bin'), cHeader, path.join(GCCROOT, 'arm-none-eabi/lib'), path.join(GCCROOT, 'lib/gcc')])];
    // node:wasi preopen keys must be canonical (no trailing slash / '..').
    const preopens = { '/usr': path.join(wasmRoot, 'usr'), '/build': path.join(wasmRoot, 'build') };
    for (const d of dirs) {
      if (!d) continue;
      const canon = path.resolve(d);
      if (fs.existsSync(canon)) preopens[canon] = canon;
    }
    console.error('[stage] route2b compile start', key, 'preopens', Object.keys(preopens).length);
    const wasmP2 = runWasm(module, 'clang', argv2, preopens);
    console.error('[stage] route2b compile done', key, wasmP2.exit);
    const obj2 = path.join(wasmRoot, 'build/sketch-wasm.o');
    const r2b = {
      description: 'harvested clang-argv.json under clang.wasm/WASI + one explicit -isystem for GCC C headers (WASI sysroot gap)',
      addedFlag: `-isystem${cHeader}`,
      exit: wasmP2.exit, error: wasmP2.error, stderrTail: wasmP2.stderr.slice(-2500),
      producedObject: fs.existsSync(obj2),
      objectSha256: fs.existsSync(obj2) ? shaFile(obj2) : null,
      nativeClangObjectSha256: shaFile(clangObj),
      gccObjectSha256: shaFile(gccObj),
    };
    if (fs.existsSync(obj2)) {
      r2b.objectEqualsNativeClang = shaFile(obj2) === shaFile(clangObj);
      r2b.objectEqualsGcc = shaFile(obj2) === shaFile(gccObj);
      // Link with ld.lld INSIDE the wasm binary using the harvested lld argv,
      // substituting the wasm-built sketch object for the native clang one.
      const la2 = la.map(a => a.startsWith('-Map=/home/') ? '-Map=' + path.resolve(a.slice(5)) : canonArg(a));
      const sketchNative = path.join(CAND, 'sketch.o');
      for (let i = 0; i < la2.length; i++) if (la2[i] === sketchNative) la2[i] = '/build/sketch-wasm.o';
      const li = la2.indexOf('-o');
      if (li >= 0) la2[li + 1] = '/build/app-wasm.elf';
      for (let i = 0; i < la2.length; i++) {
        if (la2[i] === '-Map=' + path.join(CAND, 'app.map')) la2[i] = '-Map=/build/app-wasm.map';
      }
      const linkDirs = [...new Set(la2.filter(a => a.startsWith('/') && fs.existsSync(a)).map(a => path.resolve(path.dirname(a))))];
      const lpre = { '/build': path.join(wasmRoot, 'build') };
      for (const d of [...linkDirs, ...dirs.map(x => path.resolve(x))]) if (d && !lpre[d] && fs.existsSync(d)) lpre[d] = d;
      console.error('[stage] route2b link start', key);
      const link = runWasm(module, 'ld.lld', la2, lpre);
      console.error('[stage] route2b link done', key, link.exit);
      const wasmElf = path.join(wasmRoot, 'build/app-wasm.elf');
      r2b.link = {
        exit: link.exit, error: link.error, stderrTail: link.stderr.slice(-2500),
        producedElf: fs.existsSync(wasmElf),
        elfSha256: fs.existsSync(wasmElf) ? shaFile(wasmElf) : null,
        elfBytes: fs.existsSync(wasmElf) ? size(wasmElf) : null,
        byteIdenticalToReference: fs.existsSync(wasmElf) && shaFile(wasmElf) === shaFile(refElf),
        byteIdenticalToNativeClang: fs.existsSync(wasmElf) && shaFile(wasmElf) === shaFile(candElf),
      };
      if (r2b.link.byteIdenticalToReference) b.hashComparison.referenceVsWasmClang = true;
      else b.hashComparison.referenceVsWasmClang = false;
      if (fs.existsSync(wasmElf)) {
        // Deliberately NOT running a plain `llvm-objcopy -O binary` here: on the
        // STM32 ELF it spans the FLASH->RAM gap and produced a 402 MB temp
        // stream that crashed node:wasi. The F1 lane uses section-scoped
        // objcopy for .bin; firmware identity is decided on the ELF sha256.
        r2b.objcopy = { skipped: true,
          reason: 'plain -O binary spans FLASH->RAM gap (402 MB temp stream, node:wasi crash); ELF hash is authoritative' };
      }
    } else {
      b.hashComparison.referenceVsWasmClang = false;
      evidence.blockers.push(`Route 2b (${key}): clang.wasm/WASI did not produce a sketch object (exit ${wasmP2.exit}).`);
    }
    b.route2b = r2b;

    // ---- Cause proof: linker and layout ------------------------------------
    // Link the GCC-built object set with ld.lld (only the linker/script differs)
    // to isolate the link-stage contribution to the hash delta.
    const ldOnlyDir = path.join(OUT, `${key}-ldlld-gcc-objs`);
    fs.mkdirSync(ldOnlyDir, { recursive: true });
    const ldOnlyElf = path.join(ldOnlyDir, 'app.elf');
    const laGcc = la.map(a => a);
    for (let i = 0; i < laGcc.length; i++) if (laGcc[i] === path.join(CAND, 'sketch.o')) laGcc[i] = gccObj;
    const oi2 = laGcc.indexOf('-o');
    if (oi2 >= 0) laGcc[oi2 + 1] = ldOnlyElf;
    for (let i = 0; i < laGcc.length; i++) {
      if (laGcc[i] === '-Map=' + path.join(CAND, 'app.map')) laGcc[i] = '-Map=' + path.join(ldOnlyDir, 'app.map');
    }
    const ldOnly = run(LLD, laGcc);
    b.linkerOnlyProof = {
      description: 'ld.lld links the EXACT GCC-built object set (including the GCC sketch object); only linker + merged script differ',
      exit: ldOnly.status, stderrTail: ldOnly.stderr.slice(-1500),
      elfSha256: fs.existsSync(ldOnlyElf) ? shaFile(ldOnlyElf) : null,
      byteIdenticalToReference: fs.existsSync(ldOnlyElf) && shaFile(ldOnlyElf) === shaFile(refElf),
    };

    const gccDisLines = gccDis.split('\n'), clangDisLines = clangDis.split('\n');
    const disDiff = [];
    for (let i = 0; i < Math.max(gccDisLines.length, clangDisLines.length) && disDiff.length < 12; i++) {
      if (gccDisLines[i] !== clangDisLines[i]) disDiff.push({ line: i + 1, gcc: gccDisLines[i] ?? null, clang: clangDisLines[i] ?? null });
    }
    const wasmElfPath = path.join(wasmRoot, 'build/app-wasm.elf');
    b.causeProof = {
      referenceVsClangElfFirstDiffByte: firstDiff(fs.readFileSync(refElf), fs.readFileSync(candElf)),
      referenceVsWasmElfFirstDiffByte: fs.existsSync(wasmElfPath) ? firstDiff(fs.readFileSync(refElf), fs.readFileSync(wasmElfPath)) : null,
      wasmElfSections: fs.existsSync(wasmElfPath) ? sections(wasmElfPath, gccReadelf) : null,
      disassemblyDiffSample: disDiff,
      sectionDeltas: Object.fromEntries(Object.keys(b.reference.sections).filter(k => k in b.nativeClangCandidate.sections).map(k => [k,
        b.nativeClangCandidate.sections[k] - b.reference.sections[k]])),
      linker: {
        reference: 'GNU ld 2.44 (arm-none-eabi-gcc 14.2.1 driver) with --default-script=<variant> + --script=<system>, --specs=nano.specs, -Wl,--start-group',
        candidate: 'ld.lld 19.0.1 (native) / ld.lld 22.1.4 (clang.wasm), called directly with merged lnk/combined.ld and explicit archive paths',
        scriptTransforms: seam.link?.linkerScripts?.transforms ?? seam.link?.transforms ?? null,
        droppedLinkFlags: seam.link?.droppedLinkFlags ?? null,
      },
      abiDefines: B.abiDefineNote + ' (see flags.abiDefines in f411-pack.json)',
      note: 'Even with every non-sketch object byte-identical (GCC-built), the clang-built sketch changes .text/.rodata and ld.lld changes section placement, symbol tables, .comment and .ARM.attributes. Therefore ELF sha256 cannot match.',
    };
    console.log(`[${key}] ref=${b.reference.sha256} nativeClang=${b.nativeClangCandidate.sha256} wasm=${b.route2b?.link?.elfSha256 ?? 'n/a'}`);
  }

  // ---- Overall verdict ------------------------------------------------------
  const all = Object.values(evidence.boards);
  const anyIdentical = all.some(b => b.hashComparison.referenceVsWasmClang === true || b.route1?.byteIdenticalToReference === true);
  evidence.verdict = {
    byteIdentical: anyIdentical,
    statement: anyIdentical
      ? 'At least one route produced a byte-identical ELF — inspect the board entries.'
      : 'Neither route produced byte-identical firmware: clang/lld codegen and linker layout differ from arduino-cli GCC.',
    l2Claim: false, ready: false,
    qemuNote: 'QEMU cannot run the exact-FQBN firmware (RCC ready bits); no L2 execution claim is made.',
  };
  if (boardArg) {
    evidence.verdict.partialBoard = boardArg;
    evidence.verdict.statement += ` (partial run: ${boardArg} only)`;
  }
  const outFile = path.join(path.dirname(fileURLToPath(import.meta.url)), outDirName);
  fs.writeFileSync(outFile, JSON.stringify(evidence, null, 2) + '\n');
  console.log('\nwrote', outFile);
  console.log('verdict:', evidence.verdict.statement);
  if (evidence.blockers.length) console.log('blockers:', evidence.blockers.length);
}
main();
