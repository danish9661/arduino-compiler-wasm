#!/usr/bin/env node
// Universal end-to-end verifier for GCC-in-WASM toolchains (cc1plus + as + ld + objcopy).
// Runs unmodified `arduino-cli` for the reference build, extracts exact cc1plus/as/ld
// invocations via `<driver> -###`, replays the sketch compile + assemble + full link +
// objcopy using our Emscripten-compiled WASM tools in MEMFS, and verifies the resulting
// firmware artifact with the strict `eval/hash-gate/check.mjs` byte-identity gate.
//
// Usage:
//   node scripts/verify-gcc-wasm.mjs \
//     --tools <dir-with-mjs-and-wasm> \
//     --prefix <arm-none-eabi|riscv32-unknown-elf|riscv32-esp-elf|xtensa-esp-elf> \
//     --fqbn <fqbn> \
//     --cli <path-to-arduino-cli> \
//     [--ext bin|hex] [--work <dir>]

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HASH_GATE = path.join(ROOT, 'eval/hash-gate/check.mjs');

function parseArgs(argv) {
  const args = { ext: 'bin', cli: 'arduino-cli', work: null, includes: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--tools') args.tools = argv[++i];
    else if (k === '--prefix') args.prefix = argv[++i];
    else if (k === '--wasm-prefix') args.wasmPrefix = argv[++i];
    else if (k === '--strip-dynconfig') args.stripDynconfig = true;
    else if (k === '--gno-loc-views') args.gnoLocViews = true;
    else if (k === '--fqbn') args.fqbn = argv[++i];
    else if (k === '--cli') args.cli = argv[++i];
    else if (k === '--ext') args.ext = argv[++i];
    else if (k === '--work') args.work = argv[++i];
    else if (k === '--export-browser-plan') args.exportBrowserPlan = argv[++i];
    else if (k === '--include') args.includes.push(...argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    else throw new Error(`Unknown arg: ${k}`);
  }
  for (const req of ['tools', 'prefix', 'fqbn']) {
    if (!args[req]) throw new Error(`Missing --${req}`);
  }
  return args;
}

function splitShellLine(line) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
    } else if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

async function loadTool(toolsDir, name) {
  const mod = await WebAssembly.compile(fs.readFileSync(path.join(toolsDir, `${name}.wasm`)));
  const factory = (await import(path.join(toolsDir, `${name}.mjs`))).default;
  return { name, mod, factory };
}

async function runTool(tool, argv, files, outPaths = [], cwd = null) {
  let stdout = '';
  let stderr = '';
  const m = await tool.factory({
    noInitialRun: true,
    noExitRuntime: false,
    print: (s) => { stdout += `${s}\n`; },
    printErr: (s) => { stderr += `${s}\n`; },
    instantiateWasm: (imports, ok) => {
      WebAssembly.instantiate(tool.mod, imports).then((inst) => ok(inst, tool.mod));
      return {};
    },
    preRun: [(mod) => {
      const made = new Set(['/']);
      const mkdirp = (dir) => {
        if (!dir || made.has(dir)) return;
        let cur = '';
        for (const p of dir.split('/').filter(Boolean)) {
          cur += `/${p}`;
          if (!made.has(cur)) {
            try { mod.FS.mkdir(cur); } catch {}
            made.add(cur);
          }
        }
      };
      for (const [p, buf] of files) {
        mkdirp(path.posix.dirname(p));
        mod.FS.writeFile(p, buf);
      }
      for (const p of outPaths) mkdirp(path.posix.dirname(p));
      if (cwd && cwd !== '/') {
        mkdirp(cwd);
        try { mod.FS.chdir(cwd); } catch {}
      }
      if (mod.ENV) {
        mod.ENV.SOURCE_DATE_EPOCH = '0';
        delete mod.ENV.XTENSA_GNU_CONFIG;
      }
    }],
  });
  let status = 0;
  try {
    status = m.callMain(argv);
  } catch (e) {
    if (typeof e?.status === 'number') status = e.status;
    else throw e;
  }
  const outputs = new Map();
  for (const p of outPaths) {
    try { outputs.set(p, m.FS.readFile(p)); } catch {}
  }
  return { status, stdout, stderr, outputs };
}

function addDirHeaders(map, diskDir, vfsDir) {
  if (!fs.existsSync(diskDir)) return;
  for (const ent of fs.readdirSync(diskDir, { withFileTypes: true })) {
    const dp = path.join(diskDir, ent.name);
    const vp = path.posix.join(vfsDir, ent.name);
    let st;
    try { st = fs.statSync(dp); } catch { continue; }
    if (st.isDirectory()) addDirHeaders(map, dp, vp);
    else if (st.isFile() && (/\.(h|hpp|hxx|hh|inc|tcc|tpp|ipp|inl|def|c|s)$/i.test(ent.name) || !ent.name.includes('.'))) {
      if (!map.has(vp)) map.set(vp, fs.readFileSync(dp));
    }
  }
}

function addFileAndSiblings(map, diskPath, vfsPath) {
  const real = fs.realpathSync(diskPath);
  if (!map.has(vfsPath)) map.set(vfsPath, fs.readFileSync(real));
}

function addLdScriptIncludes(map, scriptPath, searchDirs, seen = new Set()) {
  if (!fs.existsSync(scriptPath) || seen.has(scriptPath)) return;
  seen.add(scriptPath);
  const text = fs.readFileSync(scriptPath, 'utf8');
  for (const re of [/\bINCLUDE\s+"?([^"\s;]+)"?/g, /\bINPUT\s*\(([^)]+)\)/g, /\bGROUP\s*\(([^)]+)\)/g]) {
    let m;
    while ((m = re.exec(text)) !== null) {
      const tokens = m[1].trim().split(/[\s,]+/).filter(Boolean);
      for (const tok of tokens) {
        if (tok === 'AS_NEEDED' || tok === '(' || tok === ')') continue;
        for (const d of [path.dirname(scriptPath), ...searchDirs]) {
          const cand = path.isAbsolute(tok) ? tok : path.join(d, tok);
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
            map.set(cand, fs.readFileSync(cand));
            if (/\.(ld|lds|x|xn|specs)$/i.test(cand)) {
              addLdScriptIncludes(map, cand, searchDirs, seen);
            }
            break;
          }
        }
      }
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const work = args.work || fs.mkdtempSync(path.join(os.tmpdir(), 'gcc-wasm-verify-'));
  const sketchDir = path.join(work, 'sketch');
  const buildDir = path.join(work, 'cli-build');
  fs.rmSync(sketchDir, { recursive: true, force: true });
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(sketchDir, { recursive: true });
  fs.mkdirSync(buildDir, { recursive: true });

  const incLines = args.includes.map((h) => `#include <${h}>`);
  const sketchSrc = [
    ...incLines,
    '#ifndef LED_BUILTIN',
    '#define LED_BUILTIN 2',
    '#endif',
    'void setup() {',
    '  pinMode(LED_BUILTIN, OUTPUT);',
    ...(args.includes.includes('Wire.h') ? ['  Wire.begin();'] : []),
    ...(args.includes.includes('SPI.h') ? ['  SPI.begin();'] : []),
    '}',
    'void loop() {',
    '  digitalWrite(LED_BUILTIN, HIGH);',
    '  delay(500);',
    '  digitalWrite(LED_BUILTIN, LOW);',
    '  delay(500);',
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(sketchDir, 'sketch.ino'), sketchSrc);

  const env = { ...process.env, SOURCE_DATE_EPOCH: '0' };
  const cli = spawnSync(args.cli, ['compile', '-b', args.fqbn, '-v', sketchDir, '--build-path', buildDir], {
    env, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, timeout: 300000,
  });
  const log = `${cli.stdout || ''}\n${cli.stderr || ''}`;
  if (cli.status !== 0) {
    throw new Error(`arduino-cli failed for ${args.fqbn}:\n${log.slice(-1500)}`);
  }

  const lines = log.split('\n').map((l) => l.trim()).filter(Boolean);
  const compileLine = lines.find((l) => l.includes('sketch.ino.cpp.o') && l.includes('-c') && !l.includes('libsdetect'));
  const linkLine = lines.find((l) => l.includes('sketch.ino.elf') && l.includes('-o') && !l.includes('objcopy') && !l.includes('size') && !l.includes('esptool') && !l.includes('picotool'));
  const objcopyLine = lines.find((l) => l.includes('objcopy') && l.includes(`sketch.ino.${args.ext}`));
  const esptoolLine = lines.find((l) => l.includes('esptool') && l.includes('elf2image') && l.includes('sketch.ino.elf'));

  if (!compileLine) throw new Error('Could not find sketch compile line in arduino-cli log');
  if (!linkLine) throw new Error('Could not find ELF link line in arduino-cli log');

  // Run <driver> -### to expand exact cc1plus, as, and ld commands.
  const cTokens = splitShellLine(compileLine);
  const driver = cTokens[0];
  const cProbe = spawnSync(driver, ['-###', ...cTokens.slice(1)], { env, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  const cProbeLines = `${cProbe.stderr || ''}\n${cProbe.stdout || ''}`.split('\n').map((l) => l.trim());
  const cc1Line = cProbeLines.find((l) => /\/cc1plus(?:\s|$)/.test(l));
  const asLine = cProbeLines.find((l) => /\/as(?:\s|$)/.test(l));
  if (!cc1Line || !asLine) throw new Error(`Could not extract cc1plus/as from ${driver} -###`);

  const lTokens = splitShellLine(linkLine);
  const lDriver = lTokens[0];
  const lProbe = spawnSync(lDriver, ['-###', ...lTokens.slice(1)], { env, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  const lProbeLines = `${lProbe.stderr || ''}\n${lProbe.stdout || ''}`.split('\n').map((l) => l.trim());
  const collectLine = lProbeLines.find((l) => /\/collect2(?:\s|$)/.test(l));
  if (!collectLine) throw new Error(`Could not extract collect2/ld from ${lDriver} -###`);

  // Expand any @response files that actually exist on disk (e.g. STM32/ESP32 defines.txt).
  function expandAtFiles(tokens) {
    const out = [];
    for (const t of tokens) {
      if (t.startsWith('@') && t.length > 1) {
        const f = t.slice(1);
        if (fs.existsSync(f) && fs.statSync(f).isFile()) {
          out.push(...expandAtFiles(splitShellLine(fs.readFileSync(f, 'utf8'))));
          continue;
        }
      }
      out.push(t);
    }
    return out;
  }

  // Prepare cc1plus argv (mount every -I/-isystem/-iquote directory at its real absolute path).
  // GCC 14/16 prints a deleted `@/tmp/ccXXXXXX` response file in `driver -###` when the command
  // line is long (RP2040, RP2350, STM32). In that case, build cc1Argv directly from the full
  // `compileLine` tokens emitted by `arduino-cli -v`, which never elide flags.
  const cc1RawProbe = splitShellLine(cc1Line).slice(1);
  let hasEphemeralResponse = cc1RawProbe.some((t) => t.startsWith('@') && !fs.existsSync(t.slice(1)));
  let cc1Raw = null;
  if (hasEphemeralResponse) {
    // Capture the exact cc1plus argv (including GCC's spec-translated flag order so
    // DWARF DW_AT_producer matches byte-for-byte!) via a -B shim before GCC deletes @tmp.
    const cShimDir = path.join(work, 'cc1-shim');
    const cCaptureFile = path.join(work, 'cc1-argv.nul');
    fs.rmSync(cShimDir, { recursive: true, force: true });
    fs.mkdirSync(cShimDir, { recursive: true });
    const cShim = path.join(cShimDir, 'cc1plus');
    fs.writeFileSync(cShim, `#!/usr/bin/env node
const fs = require('node:fs');
function expand(args) {
  const out = [];
  for (const a of args) {
    if (a.startsWith('@') && fs.existsSync(a.slice(1))) {
      const text = fs.readFileSync(a.slice(1), 'utf8');
      const toks = text.match(/"(?:\\\\.|[^"])*"|'(?:\\\\.|[^'])*'|\\S+/g) || [];
      out.push(...expand(toks.map((t) => (t.startsWith('"') || t.startsWith("'")) ? t.slice(1, -1) : t)));
    } else {
      out.push(a);
    }
  }
  return out;
}
fs.writeFileSync(${JSON.stringify(cCaptureFile)}, expand(process.argv.slice(2)).join('\\0'));
`, { mode: 0o755 });
    spawnSync(driver, [`-B${cShimDir}`, '-S', ...cTokens.slice(1).filter((t) => t !== '-c')], {
      env, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024,
    });
    if (fs.existsSync(cCaptureFile)) {
      cc1Raw = expandAtFiles(fs.readFileSync(cCaptureFile, 'utf8').split('\0').filter(Boolean));
      hasEphemeralResponse = false;
    }
  }
  if (!cc1Raw) {
    cc1Raw = hasEphemeralResponse
      ? ['-quiet', ...expandAtFiles(cTokens.slice(1))]
      : expandAtFiles(cc1RawProbe);
  }
  const cc1Argv = ['-nostdinc', '-nostdinc++'];
  const cc1Files = new Map();
  const mountedDirs = new Set();
  const sketchCppPath = path.join(buildDir, 'sketch', 'sketch.ino.cpp');
  cc1Files.set(sketchCppPath, fs.readFileSync(sketchCppPath));

  // Harvest the exact built-in C/C++ system include directories from the native driver
  // (including multilib flags like -mcpu/-mfloat-abi/-mfpu/-mthumb/-march/-mabi/-fno-rtti/-mdynconfig).
  const sysProbeFlags = cc1Raw.filter((t) =>
    /^(-mcpu=|-mfloat-abi=|-mfpu=|-mthumb|-march=|-mabi=|-mdynconfig=|-mfix-esp32-psram-cache|-fno-rtti|-fno-exceptions|-specs=|--specs=)/.test(t));
  const sysProbe = spawnSync(driver, ['-E', '-Wp,-v', '-x', 'c++', ...sysProbeFlags, '-'], {
    input: '', env, encoding: 'utf8', maxBuffer: 5 * 1024 * 1024,
  });
  const sysLines = (sysProbe.stderr || '').split('\n');
  let inSys = false;
  const sysDirs = [];
  for (const l of sysLines) {
    if (l.includes('#include <...> search starts here:')) { inSys = true; continue; }
    if (l.includes('End of search list.')) { inSys = false; continue; }
    if (inSys) {
      const d = l.trim();
      if (d && fs.existsSync(d) && fs.statSync(d).isDirectory()) sysDirs.push(path.resolve(d));
    }
  }

  const preserveDebug = Boolean(esptoolLine)
    || (args.fqbn.startsWith('rp2040:rp2040:') && !args.fqbn.includes('arch=riscv'));
  let iprefix = '';
  for (let i = 0; i < cc1Raw.length; i++) {
    const t = cc1Raw[i];
    if (t === '-o') { cc1Argv.push('-o', '/out/sketch.s'); i++; continue; }
    // In `cc1plus` argv (from `driver -###`), `-MD`/`-MMD` take a filename argument.
    if (!hasEphemeralResponse && (t === '-MD' || t === '-MMD')) { i++; continue; }
    if (t === '-MF' || t === '-MT' || t === '-MQ' || t === '-auxbase-strip' || t === '-auxbase' || t === '-x') { i++; continue; }
    if (args.stripDynconfig && (t.startsWith('-mdynconfig=') || t.startsWith('--dynconfig='))) continue;
    if (t === '-c' || t === '-pipe' || t === '-MD' || t === '-MMD' || t === '-MP' || t.startsWith('-Wp,') || t.startsWith('-Wa,') || t.startsWith('-Wl,') || t.startsWith('--specs=') || t.startsWith('-specs=')) continue;
    if (!preserveDebug && (t === '-g3' || t === '-g' || t === '-ggdb' || t.startsWith('-gdwarf'))) continue;
    if (t === '-dumpbase' || t === '-dumpdir') { i++; continue; }
    if (t === '-iprefix') { iprefix = cc1Raw[++i] || ''; continue; }
    if (t.startsWith('-iprefix') && t.length > '-iprefix'.length) {
      iprefix = t.slice('-iprefix'.length);
      continue;
    }
    if (t === '-iwithprefixbefore' || t === '-iwithprefix'
        || t.startsWith('-iwithprefixbefore') || t.startsWith('-iwithprefix')) {
      let sub;
      if (t === '-iwithprefixbefore' || t === '-iwithprefix') {
        sub = cc1Raw[++i] || '';
      } else if (t.startsWith('-iwithprefixbefore')) {
        sub = t.slice('-iwithprefixbefore'.length);
      } else {
        sub = t.slice('-iwithprefix'.length);
      }
      const dir = path.resolve(iprefix + sub);
      if (dir && fs.existsSync(dir)) {
        if (!mountedDirs.has(dir)) {
          mountedDirs.add(dir);
          addDirHeaders(cc1Files, dir, dir);
        }
        cc1Argv.push('-I', dir);
      }
      continue;
    }
    if (t.startsWith('-isystem') || t.startsWith('-I') || t.startsWith('-iquote')) {
      let flag = t;
      let dir;
      if (t === '-isystem' || t === '-I' || t === '-iquote') {
        dir = cc1Raw[++i];
      } else if (t.startsWith('-isystem')) {
        flag = '-isystem'; dir = t.slice('-isystem'.length);
      } else if (t.startsWith('-iquote')) {
        flag = '-iquote'; dir = t.slice('-iquote'.length);
      } else {
        flag = '-I'; dir = t.slice(2);
      }
      if (dir && fs.existsSync(dir)) {
        const norm = path.resolve(dir);
        if (!mountedDirs.has(norm)) {
          mountedDirs.add(norm);
          addDirHeaders(cc1Files, norm, norm);
        }
        // Use -I instead of -isystem so cc1plus never wraps C++ headers in implicit extern "C"
        // when compiled without target NO_IMPLICIT_EXTERN_C.
        cc1Argv.push(flag === '-isystem' ? '-I' : flag, norm);
      }
      continue;
    }
    if (t === '-imultilib' || t === '-isysroot') { i++; continue; }
    if (t.startsWith('/')) {
      const norm = path.resolve(t);
      if (fs.existsSync(norm) && fs.statSync(norm).isFile()) {
        cc1Files.set(norm, fs.readFileSync(norm));
      }
      cc1Argv.push(norm);
      continue;
    }
    cc1Argv.push(t);
  }
  for (const d of sysDirs) {
    if (!mountedDirs.has(d)) {
      mountedDirs.add(d);
      addDirHeaders(cc1Files, d, d);
    }
    cc1Argv.push('-I', d);
  }
  // Mount RP2040/RP2350 ArduinoCore-API and sibling variants/generic (referenced via `../generic/common.h`).
  for (const d of [...mountedDirs]) {
    if (d.endsWith('/cores/rp2040') || d.includes('/cores/rp2040/')) {
      const idx = d.indexOf('/cores/rp2040');
      const apiDir = path.join(d.slice(0, idx), 'ArduinoCore-API');
      if (fs.existsSync(apiDir) && !mountedDirs.has(apiDir)) {
        mountedDirs.add(apiDir);
        addDirHeaders(cc1Files, apiDir, apiDir);
      }
    }
    const vm = /^(.*\/variants)\/[^/]+$/.exec(d);
    if (vm) {
      const genDir = path.join(vm[1], 'generic');
      if (fs.existsSync(genDir) && !mountedDirs.has(genDir)) {
        mountedDirs.add(genDir);
        addDirHeaders(cc1Files, genDir, genDir);
      }
    }
    // Mount sibling <lib>/lib directory for libraries that use `../lib/...` (e.g. RP2040 LittleFS).
    if (d.endsWith('/src')) {
      const sibLib = path.join(path.dirname(d), 'lib');
      if (fs.existsSync(sibLib) && !mountedDirs.has(sibLib)) {
        mountedDirs.add(sibLib);
        addDirHeaders(cc1Files, sibLib, sibLib);
      }
    }
  }
  // Transitive closure for quoted relative includes containing `..` (e.g. Renesas FATFilesystem
  // `../BlockDevices/BlockDevice.h` and ESP32 BLE `../../../../controller/<chip>/esp_bt_cfg.h`).
  {
    const relIncRe = /^\s*#\s*include\s*"([^"]*\.\.[^"]*)"/gm;
    const scannedFiles = new Set();
    const queue = [...cc1Files.keys()];
    let extraDirs = 0;
    while (queue.length > 0) {
      const vp = queue.pop();
      if (scannedFiles.has(vp)) continue;
      scannedFiles.add(vp);
      if (!/\.(h|hpp|hxx|hh|inc|tcc|tpp|ipp|inl|c|cpp|cc|cxx)$/i.test(vp)) continue;
      const buf = cc1Files.get(vp);
      if (!buf || buf.length > 2 * 1024 * 1024) continue;
      const text = Buffer.from(buf).toString('utf8');
      let m;
      relIncRe.lastIndex = 0;
      while ((m = relIncRe.exec(text)) !== null) {
        const target = path.resolve(path.posix.dirname(vp), m[1]);
        if (cc1Files.has(target)) continue;
        if (!fs.existsSync(target)) continue;
        let st;
        try { st = fs.statSync(target); } catch { continue; }
        if (!st.isFile()) continue;
        const targetDir = path.dirname(target);
        if (!mountedDirs.has(targetDir) && extraDirs < 200) {
          mountedDirs.add(targetDir);
          extraDirs++;
          const beforeSize = cc1Files.size;
          addDirHeaders(cc1Files, targetDir, targetDir);
          if (cc1Files.size > beforeSize) {
            for (const f of cc1Files.keys()) {
              if (!scannedFiles.has(f) && f.startsWith(`${targetDir}/`)) queue.push(f);
            }
          }
        }
        if (!cc1Files.has(target)) {
          cc1Files.set(target, fs.readFileSync(target));
          queue.push(target);
        }
      }
    }
  }
  if (!preserveDebug) cc1Argv.push('-g0');
  else if (args.gnoLocViews) cc1Argv.push('-gno-variable-location-views');

  // Load WASM tools (objcopy is only needed for non-esptool families).
  const wasmPrefix = args.wasmPrefix || args.prefix;
  const cc1plusTool = await loadTool(args.tools, 'cc1plus');
  const asTool = await loadTool(args.tools, `${wasmPrefix}-as`);
  const ldTool = await loadTool(args.tools, `${wasmPrefix}-ld`);
  const objcopyTool = esptoolLine ? null : await loadTool(args.tools, `${wasmPrefix}-objcopy`);

  // Step 1: compile sketch.ino.cpp -> /out/sketch.s
  const debugCwd = preserveDebug ? process.cwd() : null;
  const t0 = Date.now();
  const cRes = await runTool(cc1plusTool, cc1Argv, cc1Files, ['/out/sketch.s'], debugCwd);
  const cc1Ms = Date.now() - t0;
  if (cRes.status !== 0 || !cRes.outputs.get('/out/sketch.s')) {
    throw new Error(`cc1plus.wasm failed (${cRes.status}):\n${cRes.stderr.slice(-2000)}`);
  }

  // Step 2: assemble /out/sketch.s -> /out/sketch.o
  let sketchAsm = cRes.outputs.get('/out/sketch.s');
  // Match native riscv32-esp-elf Tag_RISCV_stack_align: 16-bytes when cc1plus.wasm omits it.
  if (args.prefix === 'riscv32-esp-elf' && sketchAsm) {
    const asmText = Buffer.from(sketchAsm).toString('utf8');
    if (!asmText.includes('.attribute stack_align')) {
      const patched = asmText.replace(/(\.attribute arch,[^\n]*\n)/, '$1\t.attribute stack_align, 16\n');
      sketchAsm = Buffer.from(patched === asmText ? `\t.attribute stack_align, 16\n${asmText}` : patched, 'utf8');
    }
  }
  // Match native Renesas arm-none-eabi-gcc 7.2 COMDAT BSS groups when cc1plus.wasm emits legacy .gnu.linkonce.b.*.
  if (args.fqbn.startsWith('arduino:renesas_uno:') && sketchAsm) {
    const asmText = Buffer.from(sketchAsm).toString('utf8');
    if (asmText.includes('.gnu.linkonce.b.')) {
      const patched = asmText.replace(
        /(\.section\s+)\.gnu\.linkonce\.b\.([^\s,"]+),"aw",([@%]nobits)/g,
        '$1.bss.$2,"awG",$3,$2,comdat',
      );
      if (patched !== asmText) sketchAsm = Buffer.from(patched, 'utf8');
    }
  }
  const asRaw = expandAtFiles(splitShellLine(asLine).slice(1));
  const asArgv = [];
  for (let i = 0; i < asRaw.length; i++) {
    let t = asRaw[i];
    if (t === '-o') { asArgv.push('-o', '/out/sketch.o'); i++; continue; }
    if (t === '-I') { i++; continue; }
    if (t.startsWith('@')) continue;
    if (args.stripDynconfig && (t.startsWith('--dynconfig=') || t.startsWith('-mdynconfig='))) continue;
    if (t.startsWith('-march=') && /_xesppie(?![0-9p])/.test(t)) {
      t = t.replace(/_xesppie(?![0-9p])/g, '_xesppie1p0');
    }
    if (t.endsWith('.s') || t.startsWith('/tmp/')) { asArgv.push('/out/sketch.s'); continue; }
    asArgv.push(t);
  }
  if (!asArgv.includes('/out/sketch.s')) asArgv.push('/out/sketch.s');
  const aRes = await runTool(
    asTool,
    asArgv,
    new Map([['/out/sketch.s', sketchAsm]]),
    ['/out/sketch.o'],
    debugCwd,
  );
  if (aRes.status !== 0 || !aRes.outputs.get('/out/sketch.o')) {
    let asmCtx = '';
    const lm = /\/out\/sketch\.s:(\d+):/.exec(aRes.stderr || '');
    if (lm && sketchAsm) {
      const ln = Number(lm[1]);
      const allLines = Buffer.from(sketchAsm).toString('utf8').split('\n');
      const start = Math.max(0, ln - 6);
      const end = Math.min(allLines.length, ln + 5);
      asmCtx = '\n--- sketch.s context ---\n' + allLines.slice(start, end).map((l, idx) => `${start + idx + 1}: ${l}`).join('\n');
    }
    throw new Error(`as.wasm failed (${aRes.status}) argv=${JSON.stringify(asArgv)}:\n${aRes.stderr.slice(-1200)}${asmCtx}`);
  }

  // Step 3: link with ld.wasm using exact collect2 argv (stripping -plugin* flags).
  let ldRaw = expandAtFiles(splitShellLine(collectLine).slice(1));
  if (ldRaw.some((t) => t.startsWith('@') && !fs.existsSync(t.slice(1)))) {
    // GCC 14/16 emits ephemeral `@/tmp/ccXXXXXX` response files in `driver -###` for long links.
    // Re-run `lDriver` with `-Wl,-t`? No: use a tiny `-B<shimDir>` wrapper named `ld` that
    // records the exact argv `collect2` passes to `ld` (after expanding every spec/response file).
    const shimDir = path.join(work, 'ld-shim');
    const captureFile = path.join(work, 'ld-argv.nul');
    fs.rmSync(shimDir, { recursive: true, force: true });
    fs.mkdirSync(shimDir, { recursive: true });
    const shim = path.join(shimDir, 'ld');
    fs.writeFileSync(shim, `#!/usr/bin/env node
const fs = require('node:fs');
function expand(args) {
  const out = [];
  for (const a of args) {
    if (a.startsWith('@') && fs.existsSync(a.slice(1))) {
      const text = fs.readFileSync(a.slice(1), 'utf8');
      const toks = text.match(/"(?:\\\\.|[^"])*"|'(?:\\\\.|[^'])*'|\\S+/g) || [];
      out.push(...expand(toks.map((t) => (t.startsWith('"') || t.startsWith("'")) ? t.slice(1, -1) : t)));
    } else {
      out.push(a);
    }
  }
  return out;
}
fs.writeFileSync(${JSON.stringify(captureFile)}, expand(process.argv.slice(2)).join('\\0'));
`, { mode: 0o755 });
    // Also place a wrapper under the target-prefixed name if collect2 looks for it.
    const realLd = path.join(path.dirname(lDriver), `${args.prefix}-ld`);
    const capRes = spawnSync(lDriver, [`-B${shimDir}`, ...expandAtFiles(lTokens.slice(1))], {
      env: { ...env, COLLECT_GCC_OPTIONS: '' }, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024,
    });
    if (!fs.existsSync(captureFile) && fs.existsSync(realLd)) {
      // Fallback: extract real args from lTokens with spec-file libs already expanded above.
      throw new Error(`ld shim did not capture argv (status=${capRes.status}): ${capRes.stderr.slice(-500)}`);
    }
    const rawBuf = fs.readFileSync(captureFile);
    ldRaw = expandAtFiles(rawBuf.toString('utf8').split('\0').filter(Boolean));
  }
  const ldArgv = [];
  const ldFiles = new Map();
  const libDirs = [];
  let skipNext = false;
  for (let i = 0; i < ldRaw.length; i++) {
    if (skipNext) { skipNext = false; continue; }
    const t = ldRaw[i];
    if (t === '-plugin') { skipNext = true; continue; }
    if (t.startsWith('-plugin-opt=') || t.startsWith('--sysroot=')) continue;
    if (args.stripDynconfig && (t.startsWith('--dynconfig=') || t.startsWith('-mdynconfig='))) continue;
    if (t === '-o') { ldArgv.push('-o', '/out/sketch.elf'); skipNext = true; continue; }
    if (t.startsWith('-Map=') || t.startsWith('--Map=')) continue;
    if (t === '-Map' || t === '--Map') { skipNext = true; continue; }
    if (t.startsWith('-L')) {
      const dir = t.slice(2);
      if (dir && fs.existsSync(dir)) libDirs.push(path.resolve(dir));
      ldArgv.push(t.slice(0, 2) + path.resolve(dir));
      continue;
    }
    if (t === '-T') {
      const raw = ldRaw[++i];
      let sp = path.resolve(raw);
      if (!fs.existsSync(sp)) {
        for (const d of libDirs) {
          const cand = path.join(d, raw);
          if (fs.existsSync(cand)) { sp = cand; break; }
        }
      }
      if (fs.existsSync(sp)) addFileAndSiblings(ldFiles, sp, sp);
      ldArgv.push('-T', sp);
      continue;
    }
    if (t.startsWith('--default-script=') || t.startsWith('--script=')) {
      const eq = t.indexOf('=');
      const raw = t.slice(eq + 1);
      let sp = path.resolve(raw);
      if (!fs.existsSync(sp)) {
        for (const d of libDirs) {
          const cand = path.join(d, raw);
          if (fs.existsSync(cand)) { sp = cand; break; }
        }
      }
      if (fs.existsSync(sp)) addFileAndSiblings(ldFiles, sp, sp);
      ldArgv.push(`${t.slice(0, eq + 1)}${sp}`);
      continue;
    }
    if (t.startsWith('-T') && t.length > 2) {
      const raw = t.slice(2);
      let sp = path.resolve(raw);
      if (!fs.existsSync(sp)) {
        for (const d of libDirs) {
          const cand = path.join(d, raw);
          if (fs.existsSync(cand)) { sp = cand; break; }
        }
      }
      if (fs.existsSync(sp)) addFileAndSiblings(ldFiles, sp, sp);
      ldArgv.push(`-T${sp}`);
      continue;
    }
    if (t === sketchCppPath + '.o' || t.endsWith('/sketch.ino.cpp.o')) {
      ldFiles.set('/out/sketch.o', aRes.outputs.get('/out/sketch.o'));
      ldArgv.push('/out/sketch.o');
      continue;
    }
    if (t.startsWith('/') && fs.existsSync(t) && fs.statSync(t).isFile()) {
      const norm = path.resolve(t);
      addFileAndSiblings(ldFiles, norm, norm);
      ldArgv.push(norm);
      continue;
    }
    // Resolve relative object/archive paths (e.g. STM32 F407 `core/core.a`, `libraries/.../*.o`)
    // against buildDir when not absolute.
    if (!t.startsWith('-') && /\.(o|a)$/i.test(t)) {
      const cand = path.join(buildDir, t);
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        addFileAndSiblings(ldFiles, cand, cand);
        ldArgv.push(cand);
        continue;
      }
    }
    ldArgv.push(t);
  }

  // Mount every -l<name> library found across libDirs (both lib<name>.a and linker scripts).
  // Also mount libc.a/libm.a/libgcc.a/libnosys.a unconditionally since specs/ld scripts
  // may reference them even when the explicit command line uses -lc_nano.
  const wantedLibs = new Set(['c', 'm', 'gcc', 'nosys', 'c_nano']);
  for (const t of ldArgv) {
    if (t.startsWith('-l') && t.length > 2) wantedLibs.add(t.slice(2));
  }
  for (const name of wantedLibs) {
    for (const dir of libDirs) {
      const candA = path.join(dir, `lib${name}.a`);
      if (fs.existsSync(candA) && !ldFiles.has(candA)) {
        ldFiles.set(candA, fs.readFileSync(candA));
      }
    }
  }
  // Also resolve INCLUDE/INPUT/GROUP directives inside every mounted .ld script.
  for (const [p] of [...ldFiles]) {
    if (/\.(ld|lds|x|xn)$/i.test(p)) addLdScriptIncludes(ldFiles, p, libDirs);
  }

  const ldRes = await runTool(ldTool, ldArgv, ldFiles, ['/out/sketch.elf']);
  if (ldRes.status !== 0 || !ldRes.outputs.get('/out/sketch.elf')) {
    let extra = '';
    if ((ldRes.stderr || '').includes('flex scanner failed')) {
      const scripts = ldArgv.filter((t, i) => t === '-T' || t.startsWith('-T') || t.startsWith('--script=') || t.startsWith('--default-script=') || ldArgv[i - 1] === '-T');
      const info = scripts.map((s) => `${s}:${ldFiles.has(s) ? ldFiles.get(s).length + 'B' : 'MISSING'}`);
      extra = `\n[flex-diag] scripts=${JSON.stringify(info)} mounted=${ldFiles.size} ldArgvHead=${JSON.stringify(ldArgv.slice(0, 20))}`;
    }
    throw new Error(`ld.wasm failed (${ldRes.status}):\n${ldRes.stderr.slice(-2000)}${extra}`);
  }

  // Step 4: package ELF -> .bin / .hex using either esptool elf2image (ESP32) or objcopy.wasm.
  const refPath = path.join(buildDir, `sketch.ino.${args.ext}`);
  if (!fs.existsSync(refPath)) {
    throw new Error(`Reference artifact missing: ${refPath}`);
  }
  const candPath = path.join(work, `wasm.${args.ext}`);
  let wasmBytes = 0;

  if (esptoolLine) {
    const wasmElfPath = path.join(work, 'wasm.elf');
    fs.writeFileSync(wasmElfPath, ldRes.outputs.get('/out/sketch.elf'));
    const espRaw = splitShellLine(esptoolLine);
    const espCmd = espRaw[0];
    const espArgs = espRaw.slice(1).map((t) => {
      if (t.endsWith('sketch.ino.elf')) return wasmElfPath;
      if (t.endsWith(`sketch.ino.${args.ext}`)) return candPath;
      return t;
    });
    const espRes = spawnSync(espCmd, espArgs, { env, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    if (espRes.status !== 0 || !fs.existsSync(candPath)) {
      throw new Error(`esptool elf2image failed (${espRes.status}):\n${espRes.stderr || espRes.stdout}`);
    }
    wasmBytes = fs.statSync(candPath).size;
  } else {
    const ocArgv = [];
    if (objcopyLine) {
      const ocRaw = splitShellLine(objcopyLine).slice(1);
      for (const t of ocRaw) {
        if (t.endsWith('.elf')) ocArgv.push('/out/sketch.elf');
        else if (t.endsWith(`.${args.ext}`)) ocArgv.push(`/out/sketch.${args.ext}`);
        else ocArgv.push(t);
      }
    } else {
      ocArgv.push('-O', args.ext === 'hex' ? 'ihex' : 'binary', '/out/sketch.elf', `/out/sketch.${args.ext}`);
    }
    const ocRes = await runTool(
      objcopyTool,
      ocArgv,
      new Map([['/out/sketch.elf', ldRes.outputs.get('/out/sketch.elf')]]),
      [`/out/sketch.${args.ext}`],
    );
    const wasmOut = ocRes.outputs.get(`/out/sketch.${args.ext}`);
    if (ocRes.status !== 0 || !wasmOut) {
      throw new Error(`objcopy.wasm failed (${ocRes.status}):\n${ocRes.stderr.slice(-2000)}`);
    }
    fs.writeFileSync(candPath, wasmOut);
    wasmBytes = wasmOut.length;
  }

  const gate = spawnSync(process.execPath, [HASH_GATE, '--reference', refPath, '--candidate', candPath, '--board', args.fqbn], {
    encoding: 'utf8',
  });
  const verdict = JSON.parse(gate.stdout.trim());
  const out = { ...verdict, ext: args.ext, bytes: wasmBytes, cc1Ms };
  if (!verdict.match) {
    const refBuf = fs.readFileSync(refPath);
    const candBuf = fs.readFileSync(candPath);
    const minLen = Math.min(refBuf.length, candBuf.length);
    let diffCount = Math.abs(refBuf.length - candBuf.length);
    let firstDiff = -1;
    let lastDiff = -1;
    for (let i = 0; i < minLen; i++) {
      if (refBuf[i] !== candBuf[i]) {
        if (firstDiff < 0) firstDiff = i;
        lastDiff = i;
        diffCount++;
      }
    }
    out.diff = { refBytes: refBuf.length, wasmBytes: candBuf.length, diffBytes: diffCount, firstDiff, lastDiff };
    // Fast stage isolation: compare sketch.o (native vs WASM) and test swapping native sketch.o into ld.wasm.
    const refObjPath = path.join(buildDir, 'sketch', 'sketch.ino.cpp.o');
    const wasmObj = aRes.outputs.get('/out/sketch.o');
    const refElfPath = path.join(buildDir, 'sketch.ino.elf');
    const wasmElf = ldRes.outputs.get('/out/sketch.elf');
    const diag = { refObjBytes: fs.existsSync(refObjPath) ? fs.statSync(refObjPath).size : 0, wasmObjBytes: wasmObj?.length || 0, refElfBytes: fs.existsSync(refElfPath) ? fs.statSync(refElfPath).size : 0, wasmElfBytes: wasmElf?.length || 0 };
    if (fs.existsSync(refObjPath) && wasmObj) {
      const refObj = fs.readFileSync(refObjPath);
      diag.objExactMatch = refObj.equals(wasmObj);
      // Compare .text/.rodata/.data sizes via target objdump if available.
      const nativeObjdump = path.join(path.dirname(lDriver), `${args.prefix}-size`);
      if (fs.existsSync(nativeObjdump)) {
        const sRef = spawnSync(nativeObjdump, ['-A', refObjPath], { encoding: 'utf8' });
        const sWasm = path.join(work, 'wasm.o');
        fs.writeFileSync(sWasm, wasmObj);
        const sW = spawnSync(nativeObjdump, ['-A', sWasm], { encoding: 'utf8' });
        const sumSec = (txt) => {
          const m = {};
          for (const ln of (txt || '').split('\n')) {
            const mt = /^\s*(\.\S+)\s+(\d+)\s+(\d+)/.exec(ln);
            if (mt) m[mt[1]] = Number(mt[2]);
          }
          return m;
        };
        const rSec = sumSec(sRef.stdout);
        const wSec = sumSec(sW.stdout);
        const secDiffs = {};
        for (const k of new Set([...Object.keys(rSec), ...Object.keys(wSec)])) {
          if (rSec[k] !== wSec[k]) secDiffs[k] = [rSec[k] ?? 0, wSec[k] ?? 0];
        }
        diag.objSecDiffs = secDiffs;
        const nativeReadelf = path.join(path.dirname(lDriver), `${args.prefix}-readelf`);
        if (fs.existsSync(nativeReadelf) && secDiffs['.debug_str']) {
          const getStrs = (p) => {
            const r = spawnSync(nativeReadelf, ['-p', '.debug_str', p], { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024 });
            const out = new Set();
            for (const ln of (r.stdout || '').split('\n')) {
              const m = /^\s*\[\s*[0-9a-f]+\]\s+(.*)$/.exec(ln);
              if (m) out.add(m[1]);
            }
            return out;
          };
          const rs = getStrs(refObjPath);
          const ws = getStrs(sWasm);
          diag.debugStrOnlyRef = [...rs].filter((x) => !ws.has(x)).slice(0, 10);
          diag.debugStrOnlyWasm = [...ws].filter((x) => !rs.has(x)).slice(0, 10);
        }
        if (fs.existsSync(nativeReadelf) && secDiffs['.debug_line']) {
          const getRaw = (p) => {
            const r = spawnSync(nativeReadelf, ['--debug-dump=rawline', p], { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024 });
            return (r.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
          };
          const rlR = getRaw(refObjPath);
          const rlW = getRaw(sWasm);
          const setW = new Set(rlW);
          const setR = new Set(rlR);
          diag.debugLineOnlyRef = rlR.filter((l) => !setW.has(l)).slice(0, 12);
          diag.debugLineOnlyWasm = rlW.filter((l) => !setR.has(l)).slice(0, 12);
        }
        if (fs.existsSync(nativeReadelf) && secDiffs['.riscv.attributes']) {
          const rA = spawnSync(nativeReadelf, ['-A', refObjPath], { encoding: 'utf8' });
          const wA = spawnSync(nativeReadelf, ['-A', sWasm], { encoding: 'utf8' });
          diag.riscvAttrRef = (rA.stdout || '').trim().split('\n').slice(0, 10);
          diag.riscvAttrWasm = (wA.stdout || '').trim().split('\n').slice(0, 10);
        }
      }
      // Swap native sketch.o into ld.wasm and compare ELF against native sketch.ino.elf.
      const swapFiles = new Map(ldFiles);
      swapFiles.set('/out/sketch.o', refObj);
      const swapLd = await runTool(ldTool, ldArgv, swapFiles, ['/out/sketch.elf']);
      const swapElf = swapLd.outputs.get('/out/sketch.elf');
      if (swapLd.status === 0 && swapElf && fs.existsSync(refElfPath)) {
        const refElf = fs.readFileSync(refElfPath);
        diag.ldWithNativeObjMatchesRefElf = refElf.equals(swapElf);
        if (esptoolLine) {
          const swapElfPath = path.join(work, 'swap.elf');
          const swapBinPath = path.join(work, 'swap.bin');
          fs.writeFileSync(swapElfPath, swapElf);
          const espRaw2 = splitShellLine(esptoolLine);
          const espArgs2 = espRaw2.slice(1).map((t) => {
            if (t.endsWith('sketch.ino.elf')) return swapElfPath;
            if (t.endsWith(`sketch.ino.${args.ext}`)) return swapBinPath;
            return t;
          });
          const er2 = spawnSync(espRaw2[0], espArgs2, { env, encoding: 'utf8' });
          if (er2.status === 0 && fs.existsSync(swapBinPath)) {
            diag.binWithNativeObjMatchesRef = refBuf.equals(fs.readFileSync(swapBinPath));
            const sb = fs.readFileSync(swapBinPath);
            let sd = Math.abs(refBuf.length - sb.length);
            let sFirst = -1;
            for (let i = 0; i < Math.min(refBuf.length, sb.length); i++) {
              if (refBuf[i] !== sb[i]) { if (sFirst < 0) sFirst = i; sd++; }
            }
            diag.swapBinDiffBytes = sd;
            diag.swapBinFirstDiff = sFirst;
          }
        }
      }
      // Show first 8 differing bytes in final artifact (offset: ref->wasm).
      const samples = [];
      for (let i = 0; i < minLen && samples.length < 8; i++) {
        if (refBuf[i] !== candBuf[i]) samples.push(`${i}:0x${refBuf[i].toString(16)}->0x${candBuf[i].toString(16)}`);
      }
      diag.firstDiffSamples = samples;
    }
    out.stageDiag = diag;
  }
  if (args.exportBrowserPlan) {
    const outDir = path.resolve(args.exportBrowserPlan);
    fs.mkdirSync(outDir, { recursive: true });
    // Collect unique mounted files across cc1plus + ld, normalized to portable /vfs/... paths.
    const pathMap = new Map();
    const sysrootFiles = new Map();
    const toVfs = (absPath) => {
      if (typeof absPath !== 'string' || !absPath.startsWith('/')) return absPath;
      if (absPath.startsWith('/out/')) return absPath;
      if (pathMap.has(absPath)) return pathMap.get(absPath);
      const norm = absPath.replace(/^\/+/, '');
      const vfs = `/vfs/${norm}`;
      pathMap.set(absPath, vfs);
      return vfs;
    };
    const makeTarHeader = (name, size, typeFlag) => {
      const hdr = Buffer.alloc(512, 0);
      Buffer.from(name.slice(0, 100), 'utf8').copy(hdr, 0);
      writeOct(hdr, 100, 8, 0o644);
      writeOct(hdr, 108, 8, 0);
      writeOct(hdr, 116, 8, 0);
      writeOct(hdr, 124, 12, size);
      writeOct(hdr, 136, 12, 0);
      hdr.fill(0x20, 148, 156);
      hdr[156] = typeFlag;
      hdr.write('ustar\0', 257, 6, 'ascii');
      hdr.write('00', 263, 2, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i++) sum += hdr[i];
      writeOct(hdr, 148, 8, sum);
      return hdr;
    };
    const rewriteArgv = (argv, isCc1 = false) => argv
      .filter((tok, idx) => !(idx === 0 && tok === './this.program'))
      .map((tok) => {
      if (tok.startsWith('/out/')) return tok;
      if (isCc1 && (tok === sketchCppPath || tok.endsWith('/sketch.ino.cpp'))) return '/out/sketch.cpp';
      if (tok.startsWith('/')) return toVfs(tok);
      for (const flag of ['-I', '-L', '-T']) {
        if (tok.startsWith(flag + '/')) return flag + toVfs(tok.slice(flag.length));
      }
      const eq = tok.indexOf('=/');
      if (eq > 0 && tok.startsWith('--')) return tok.slice(0, eq + 1) + toVfs(tok.slice(eq + 1));
      return tok;
    });
    for (const [k, v] of cc1Files) {
      if (k.startsWith('/out/') || k === sketchCppPath || k.endsWith('/sketch.ino.cpp')) continue;
      const vfs = toVfs(k);
      if (!sysrootFiles.has(vfs)) sysrootFiles.set(vfs, v instanceof Uint8Array ? v : Buffer.from(v));
    }
    for (const [k, v] of ldFiles) {
      if (k.startsWith('/out/')) continue;
      const vfs = toVfs(k);
      if (!sysrootFiles.has(vfs)) sysrootFiles.set(vfs, v instanceof Uint8Array ? v : Buffer.from(v));
    }
    // Write portable ustar archive (matching web/gcc-toolchain.js parseTar()).
    const tarChunks = [];
    const writeOct = (buf, off, len, val) => {
      const s = val.toString(8).padStart(len - 1, '0') + '\0';
      buf.write(s.slice(-len), off, len, 'ascii');
    };
    for (const [vfsPath, data] of sysrootFiles) {
      const rel = vfsPath.replace(/^\/+/, '');
      const nameBytes = Buffer.from(rel, 'utf8');
      if (nameBytes.length <= 100) {
        tarChunks.push(makeTarHeader(rel, data.length, 48));
      } else {
        // GNU tar LongLink ('L') header supports arbitrary path lengths (e.g. STM32 multilib bits/c++config.h).
        const longNameBuf = Buffer.concat([nameBytes, Buffer.from([0])]);
        tarChunks.push(makeTarHeader('././@LongLink', longNameBuf.length, 76), longNameBuf);
        const lpad = (512 - (longNameBuf.length % 512)) % 512;
        if (lpad) tarChunks.push(Buffer.alloc(lpad, 0));
        tarChunks.push(makeTarHeader(rel.slice(-99), data.length, 48));
      }
      tarChunks.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) tarChunks.push(Buffer.alloc(pad, 0));
    }
    tarChunks.push(Buffer.alloc(1024, 0));
    const tarBuf = Buffer.concat(tarChunks);
    const { createHash } = await import('node:crypto');
    const tarSha = createHash('sha256').update(tarBuf).digest('hex');
    const tarPath = path.join(outDir, 'sysroot.tar');
    fs.writeFileSync(tarPath, tarBuf);
    const ocArgvExport = esptoolLine
      ? null
      : (objcopyLine
        ? splitShellLine(objcopyLine).slice(1).map((t) => {
          if (t.endsWith('.elf')) return '/out/sketch.elf';
          if (t.endsWith(`.${args.ext}`)) return `/out/sketch.${args.ext}`;
          return t;
        })
        : ['-O', args.ext === 'hex' ? 'ihex' : 'binary', '/out/sketch.elf', `/out/sketch.${args.ext}`]);
    const plan = {
      schema: 1,
      fqbn: args.fqbn,
      prefix: args.prefix,
      wasmPrefix: args.wasmPrefix || args.prefix,
      ext: args.ext,
      cc1Argv: rewriteArgv(cc1Argv, true),
      asArgv: rewriteArgv(asArgv),
      ldArgv: rewriteArgv(ldArgv),
      ocArgv: ocArgvExport,
      needsEsptool: Boolean(esptoolLine),
      sysroot: {
        file: 'sysroot.tar',
        bytes: tarBuf.length,
        sha256: tarSha,
        fileCount: sysrootFiles.size,
      },
      referenceMatch: Boolean(verdict.match),
      referenceSha256: verdict.referenceSha256 || createHash('sha256').update(fs.readFileSync(refPath)).digest('hex'),
      sketchSource: fs.existsSync(sketchCppPath) ? fs.readFileSync(sketchCppPath, 'utf8') : sketchSrc,
    };
    fs.writeFileSync(path.join(outDir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
    console.log(`[export-browser-plan] wrote ${outDir}/plan.json + sysroot.tar (${sysrootFiles.size} files, ${tarBuf.length} B, sha256=${tarSha.slice(0, 12)})`);
  }

  console.log(JSON.stringify(out));
  if (!verdict.match && !args.exportBrowserPlan) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
