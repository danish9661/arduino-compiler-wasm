#!/usr/bin/env node
// REAL STM32 core-pack builder (CI/reference side) for the GenF4 boards
// BLACKPILL_F401CE, BLACKPILL_F411CE and GENERIC_F407VETX (Arduino_Core_STM32
// 2.12.0). SELF-HARVESTING: per FQBN it compiles a blink canary with
// arduino-cli, then packages the real GCC-built objects, headers, pinned
// syslibs and linker scripts with the canonical serializer
// (packs/pack-format.mjs, imported verbatim — never copied). Every ABI
// flag/define is harvested from compile_commands.json / the verbose link
// line; nothing is hand-invented. The pack plan mirrors the proven
// DISCO_F407VG / NUCLEO_F411RE packs (build-core-disco407.mjs /
// build-core-f411.mjs): defines keep their harvested "-D" tokens (the
// runtime substitutes plan.defines verbatim into the sketch step and
// flagsHash is computed over them), abiDefines are the GCC -dM integer-type
// macros, includes are pack-relative include/<i> in harvested -I order.
//
//   SOURCE_DATE_EPOCH=0 node packs/build-core-stm32.mjs [PNUM ...]
//
// Env overrides:
//   ARDUINO_CLI      arduino-cli binary (default: ~/bin/arduino-cli, else PATH)
//   STM32_CORE_DIR   installed STM32 core 2.12.0 root
//   STM32_REUSE=1    reuse an existing scratch harvest; skip arduino-cli
//
// Determinism: SOURCE_DATE_EPOCH fixes builtAt; the serializer uses fixed
// 0644 modes, mtime 0, sorted members, relative paths; core.a is repacked
// with `ar rcsD` (exact member order) so clean re-harvests are identical.
// If this builder is run under the OpenChamber heavy-job queue, wrap the
// whole invocation in one claimed slot (compiles stay sequential anyway).
// Scratch builds go under scratch/harvest-stm32/<pnum-lowercase>/.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync, rmSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, dirname, basename, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const { serializePack, fileHashes, planBytes, flagsHash, abiFlagsFrom, verifyPackBuffer } =
  await import(join(ROOT, 'packs/pack-format.mjs'));

const sha = (b) => createHash('sha256').update(b).digest('hex');
const epoch = process.env.SOURCE_DATE_EPOCH ?? '0';
const builtAt = new Date(Number(epoch) * 1000).toISOString();
const CORE_VERSION = '2.12.0';
const OUT = join(ROOT, 'dist/packs');
const REUSE = process.env.STM32_REUSE === '1';
const ARDUINO_CLI = process.env.ARDUINO_CLI
  || (existsSync(join(homedir(), 'bin/arduino-cli')) ? join(homedir(), 'bin/arduino-cli') : 'arduino-cli');
const CORE_ROOT = resolve(process.env.STM32_CORE_DIR
  || join(homedir(), '.arduino15/packages/STMicroelectronics/hardware/stm32', CORE_VERSION));

const BOARDS = [
  { pnum: 'BLACKPILL_F401CE', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE' },
  { pnum: 'BLACKPILL_F411CE', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE' },
  { pnum: 'GENERIC_F407VETX', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX' },
  { pnum: 'GENERIC_F401RETX', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX' },
  { pnum: 'BLACKPILL_F401CC', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC' },
  { pnum: 'GENERIC_F411RETX', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX' },
  { pnum: 'GENERIC_F407VGTX', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX' },
  { pnum: 'BLACK_F407VE', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE' },
  { pnum: 'GENERIC_F429ZITX', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX' },
  { pnum: 'DISCO_F429ZI', fqbn: 'STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI' },
  { pnum: 'DISCO_F746NG', fqbn: 'STMicroelectronics:stm32:Disco:pnum=DISCO_F746NG' },
  { pnum: 'DISCO_F303VC', fqbn: 'STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC' },
  { pnum: 'NUCLEO_F746ZG', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F746ZG' },
  { pnum: 'NUCLEO_H743ZI2', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI2' },
  { pnum: 'NUCLEO_H743ZI', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI' },
  { pnum: 'GENERIC_F746ZGTX', fqbn: 'STMicroelectronics:stm32:GenF7:pnum=GENERIC_F746ZGTX' },
  { pnum: 'GENERIC_H745ZITX', fqbn: 'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZITX' },
  { pnum: 'GENERIC_H745ZGTX', fqbn: 'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZGTX' },
  { pnum: 'GENERIC_WB55CEUX', fqbn: 'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX' },
  { pnum: 'GENERIC_WB55CCUX', fqbn: 'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX' },
  { pnum: 'GENERIC_G474RETX', fqbn: 'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX' },
  { pnum: 'WEACT_G474CE', fqbn: 'STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE' },
  { pnum: 'GENERIC_L476RGTX', fqbn: 'STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX' },
  { pnum: 'GENERIC_F207VGTX', fqbn: 'STMicroelectronics:stm32:GenF2:pnum=GENERIC_F207VGTX' },
  { pnum: 'BLACKPILL_F303CC', fqbn: 'STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC' },
  { pnum: 'GENERIC_F303CCTX', fqbn: 'STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX' },
  { pnum: 'BLUEPILL_F103CB', fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB' },
  { pnum: 'BLACKPILL_F103CB', fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB' },
  { pnum: 'GENERIC_F103CBTX', fqbn: 'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX' },
  { pnum: 'GENERIC_H742IITX', fqbn: 'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX' },
  { pnum: 'WeActMiniH750VBTX', fqbn: 'STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX' },
  { pnum: 'GENERIC_G491RETX', fqbn: 'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX' },
  { pnum: 'GENERIC_G431KBTX', fqbn: 'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G431KBTX' },
  { pnum: 'GENERIC_F042F6PX', fqbn: 'STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX' },
  { pnum: 'NUCLEO_F072RB', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB' },
  { pnum: 'NUCLEO_G071RB', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB' },
  { pnum: 'NUCLEO_F030R8', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8' },
  { pnum: 'NUCLEO_F767ZI', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI' },
  { pnum: 'NUCLEO_F413ZH', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH' },
  { pnum: 'NUCLEO_L432KC', fqbn: 'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC' },
  { pnum: 'NUCLEO_G431KB', fqbn: 'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB' },
  { pnum: 'GENERIC_F405RGTX', fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX' },
  { pnum: 'NUCLEO_WB09KE', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE' },
  { pnum: 'GENERIC_WB05KZVX', fqbn: 'STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX' },
  { pnum: 'GENERIC_F765IITX', fqbn: 'STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX' },
  { pnum: 'NUCLEO_U575ZI_Q', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q' },
  { pnum: 'NUCLEO_H563ZI', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI' },
  { pnum: 'NUCLEO_L552ZE_Q', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q' },
  { pnum: 'NUCLEO_F756ZG', fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG' },
];
const ONLY = process.argv.slice(2).map(a => a.toUpperCase());
for (const p of ONLY) if (!BOARDS.some(b => b.pnum.toUpperCase() === p)) throw new Error(`unknown board selector: ${p} (expected one of ${BOARDS.map(b => b.pnum).join(', ')})`);
const SELECTED = ONLY.length ? BOARDS.filter(b => ONLY.includes(b.pnum.toUpperCase())) : BOARDS;

function must(c, m) { if (!c) throw new Error(m); }
function run(cmd, args, { env = process.env, input } = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env, input });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || ''), error: r.error ? String(r.error) : '' };
}
function stripAnsi(s) { return s.replace(/\x1b\[[0-9;]*m/g, ''); }
function firstErrorLine(log) {
  const lines = stripAnsi(log).split('\n').map(l => l.trim()).filter(Boolean);
  const hit = lines.find(l => /\berror\b/.test(l)) || lines[lines.length - 1] || '';
  return hit.slice(0, 500);
}
function walk(dir, prefix, out = {}) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, `${prefix}/${name}`, out);
    else out[`${prefix}/${name}`] = readFileSync(p);
  }
  return out;
}
function parseProps(file) {
  const map = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m) map.set(m[1].trim(), m[2].trim());
  }
  return map;
}

// ---- board metadata harvested from the installed core's boards.txt ---------
must(existsSync(join(CORE_ROOT, 'boards.txt')), `STM32 core not found at ${CORE_ROOT}; set STM32_CORE_DIR`);
const boardsProps = parseProps(join(CORE_ROOT, 'boards.txt'));
const platformProps = parseProps(join(CORE_ROOT, 'platform.txt'));
function boardProps(boardId, pnum) {
  const get = (suffix) => boardsProps.get(`${boardId}.menu.pnum.${pnum}.${suffix}`);
  const board = get('build.board');
  must(board, `boards.txt has no ${boardId} pnum entry for ${pnum}`);
  return {
    board,
    variant: get('build.variant'),
    variantH: (get('build.variant_h') || platformProps.get('build.variant_h') || 'variant_generic.h')
      .replaceAll('{build.board}', board),
    productLine: get('build.product_line'),
    maxSize: get('upload.maximum_size'),
    maxDataSize: get('upload.maximum_data_size'),
  };
}

// LED_BUILTIN check on the board's actual variant header: PNUM_NOT_DEFINED
// (generic variants) or a missing define means the blink canary cannot use
// it, so the fallback empty setup/loop with Serial is compiled instead.
function ledBuiltinOf(boardId, pnum) {
  const meta = boardProps(boardId, pnum);
  must(meta.variant, `boards.txt has no build.variant for ${pnum}`);
  const header = join(CORE_ROOT, 'variants', meta.variant, meta.variantH);
  if (!existsSync(header)) return { value: null, header, usable: false, reason: `variant header missing: ${meta.variantH}` };
  const text = readFileSync(header, 'utf8');
  const m = text.match(/^\s*#define\s+LED_BUILTIN\s+(\S+)/m);
  if (!m) return { value: null, header, usable: false, reason: 'LED_BUILTIN not defined in variant header' };
  return { value: m[1], header, usable: m[1] !== 'PNUM_NOT_DEFINED', reason: m[1] === 'PNUM_NOT_DEFINED' ? 'LED_BUILTIN is PNUM_NOT_DEFINED in variant header' : '' };
}

const BLINK_SKETCH = `#include <Arduino.h>
void setup() { pinMode(LED_BUILTIN, OUTPUT); }
void loop() { digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN)); delay(500); }
`;
const FALLBACK_SKETCH = `#include <Arduino.h>
void setup() { Serial.begin(115200); }
void loop() { delay(500); }
`;

// arduino-cli version, harvested (plan/meta carry it).
const verRun = run(ARDUINO_CLI, ['version', '--format', 'json']);
const arduinoCliVersion = (verRun.out.match(/(\d+\.\d+\.\d+)/) || [])[1];
must(arduinoCliVersion, `cannot harvest arduino-cli version: ${verRun.out.slice(0, 300)}`);

const TMPDIR = join(ROOT, 'scratch/tmpdir');
mkdirSync(TMPDIR, { recursive: true });

function buildOne({ pnum, fqbn }) {
  const slug = pnum.toLowerCase();
  const boardId = fqbn.split(':')[2];
  const boardMeta = boardProps(boardId, pnum);
  const scratchRoot = join(ROOT, 'scratch/harvest-stm32');
  const REF = join(scratchRoot, slug);
  const SKETCH = join(scratchRoot, `${slug}-sketch`);
  const HAR = join(scratchRoot, `${slug}-harvest`);
  const CAND_LINK = join(HAR, 'candidate-link');
  const led = ledBuiltinOf(boardId, pnum);
  const canary = { kind: led.usable ? 'blink' : 'fallback', ledBuiltin: led.value, reason: led.reason };

  // ---- 1. harvest: clean arduino-cli reference build of the canary --------
  if (!REUSE) {
    const attempts = led.usable ? ['blink', 'fallback'] : ['fallback'];
    let done = false;
    let lastErr = '';
    for (const kind of attempts) {
      rmSync(SKETCH, { recursive: true, force: true });
      rmSync(REF, { recursive: true, force: true });
      mkdirSync(SKETCH, { recursive: true });
      mkdirSync(HAR, { recursive: true });
      // arduino-cli requires the main sketch file to be named after its directory.
      writeFileSync(join(SKETCH, `${basename(SKETCH)}.ino`), kind === 'blink' ? BLINK_SKETCH : FALLBACK_SKETCH);
      const ref = run(ARDUINO_CLI,
        ['compile', '--fqbn', fqbn, '--warnings', 'none', '--verbose', '--build-path', REF, SKETCH],
        { env: { ...process.env, SOURCE_DATE_EPOCH: epoch, TMPDIR } });
      writeFileSync(join(HAR, `compile-${kind}.log`), ref.out);
      writeFileSync(join(HAR, 'compile.log'), ref.out);
      const elfBuilt = existsSync(REF) && readdirSync(REF).some(n => n.endsWith('.ino.elf'));
      if (ref.status === 0 && elfBuilt && existsSync(join(REF, 'compile_commands.json'))) {
        canary.kind = kind;
        if (kind === 'fallback' && led.usable && canary.blinkError) canary.reason = `blink canary failed: ${canary.blinkError}`;
        done = true;
        break;
      }
      lastErr = firstErrorLine(ref.out);
      canary.blinkError = lastErr;
    }
    must(done, `arduino-cli compile failed for ${fqbn}: ${lastErr}`);
    copyFileSync(join(REF, 'compile_commands.json'), join(HAR, 'compile_commands.json'));
    if (existsSync(join(REF, 'build.options.json'))) copyFileSync(join(REF, 'build.options.json'), join(HAR, 'build.options.json'));
    writeFileSync(join(HAR, 'canary.json'), JSON.stringify(canary, null, 2) + '\n');
  } else {
    must(existsSync(join(HAR, 'compile_commands.json')), `STM32_REUSE=1 but no harvest for ${pnum} under ${HAR}`);
    must(existsSync(join(REF, 'core/core.a')), `STM32_REUSE=1 but no reference build for ${pnum} under ${REF}`);
    if (existsSync(join(HAR, 'canary.json'))) Object.assign(canary, JSON.parse(readFileSync(join(HAR, 'canary.json'), 'utf8')));
    mkdirSync(CAND_LINK, { recursive: true });
  }

  // ---- 2. flags/defines/includes harvested verbatim ----------------------------
  const cc = JSON.parse(readFileSync(join(HAR, 'compile_commands.json'), 'utf8'));
  const sketchEntry = cc.find(e => e.file.includes('/sketch/') && e.file.endsWith('.ino.cpp'));
  must(sketchEntry, 'sketch entry missing from compile_commands.json');
  const argv = sketchEntry.arguments;
  const compiler = argv[0];
  must(compiler.includes('arm-none-eabi-g++'), `unexpected compiler: ${compiler}`);
  const gccRoot = resolve(dirname(compiler), '..');
  const gccExe = join(gccRoot, 'bin', 'arm-none-eabi-gcc');
  const gccVer = (basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
  must(gccVer, `cannot derive GCC version from ${gccRoot}`);

  const targetFlags = argv.filter(a => /^-m(cpu|fpu|float-abi|thumb)/.test(a));
  const mcpuFlag = targetFlags.find(a => a.startsWith('-mcpu=')) || '';
  const floatFlag = targetFlags.find(a => a.startsWith('-mfloat-abi=')) || '';
  const target = mcpuFlag.slice('-mcpu='.length);
  // Cortex-M3 (F1/F2/F3) has no FPU: harvested argv carries no -mfloat-abi=,
  // which GCC treats as soft float. Default to 'soft' only in that case.
  const floatAbi = floatFlag ? floatFlag.slice('-mfloat-abi='.length) : 'soft';
  must(target, `no -mcpu= in harvested argv: ${JSON.stringify(targetFlags)}`);

  const probe = run(gccExe, [...targetFlags, '-print-libgcc-file-name']);
  must(probe.status === 0, `gcc multilib probe failed: ${probe.out}`);
  const libgccFile = resolve(probe.out.trim());
  must(existsSync(libgccFile), `libgcc missing: ${libgccFile}`);
  const crtDir = dirname(libgccFile);
  const gccCoreDir = join(gccRoot, 'lib', 'gcc', 'arm-none-eabi', gccVer);
  const multilibRel = relative(gccCoreDir, crtDir).split(/[\\/]/).join('/');
  must(multilibRel, 'empty GCC multilib');
  const sysLibDir = join(gccRoot, 'arm-none-eabi', 'lib', multilibRel);
  const libs = {
    libgcc: libgccFile, libc: join(sysLibDir, 'libc.a'), libm: join(sysLibDir, 'libm.a'),
    libcNano: join(sysLibDir, 'libc_nano.a'), libmNano: join(sysLibDir, 'libm_nano.a'),
    libstdcxxNano: join(sysLibDir, 'libstdc++_nano.a'), crt0: join(sysLibDir, 'crt0.o'),
    crti: join(crtDir, 'crti.o'), crtbegin: join(crtDir, 'crtbegin.o'),
    crtend: join(crtDir, 'crtend.o'), crtn: join(crtDir, 'crtn.o'),
  };
  for (const [k, v] of Object.entries(libs)) must(existsSync(v), `${k} missing: ${v}`);
  writeFileSync(join(HAR, 'libs.json'), JSON.stringify(
    Object.fromEntries(Object.entries(libs).map(([k, v]) => [k, { path: v, bytes: statSync(v).size, sha256: sha(readFileSync(v)) }])), null, 2) + '\n');

  // ---- 3. link line, direct objects, linker scripts ----------------------------
  let linkLine;
  const linkLineFile = join(HAR, 'link-line.txt');
  if (REUSE && existsSync(linkLineFile)) {
    linkLine = readFileSync(linkLineFile, 'utf8').trim();
  } else {
    const log = stripAnsi(readFileSync(join(HAR, 'compile.log'), 'utf8'));
    linkLine = log.split('\n').find(l => l.includes('--unresolved-symbols=report-all')) || '';
    must(linkLine, 'reference link line not found');
    writeFileSync(linkLineFile, linkLine + '\n');
  }
  const defsyms = [...linkLine.matchAll(/--defsym=(\S+)/g)].map(m => '--defsym=' + m[1].replace(/,$/, ''));
  must(defsyms.length > 0, 'no harvested --defsym flags in link line');
  if (boardMeta.maxSize) must(defsyms.includes(`--defsym=LD_MAX_SIZE=${boardMeta.maxSize}`),
    `expected LD_MAX_SIZE=${boardMeta.maxSize} from boards.txt, got ${JSON.stringify(defsyms)}`);
  if (boardMeta.maxDataSize) must(defsyms.includes(`--defsym=LD_MAX_DATA_SIZE=${boardMeta.maxDataSize}`),
    `expected LD_MAX_DATA_SIZE=${boardMeta.maxDataSize} from boards.txt, got ${JSON.stringify(defsyms)}`);
  const defaultScript = (linkLine.match(/--default-script=(\S+)/) || [])[1];
  const extraScript = (linkLine.match(/--script=(\S+)/) || [])[1];
  must(defaultScript && extraScript, 'both linker scripts required');
  must(existsSync(defaultScript) && existsSync(extraScript), 'harvested linker script missing on disk');
  // Direct objects: .o tokens under the build dir (sketch.ino.cpp.o excluded —
  // it is replaced by {{SKETCH_OBJ}}; core.a and library cache archives are
  // .a tokens, never direct objects). For long build paths arduino-cli groups
  // them into `--whole-archive objs.a` archives instead of listing every .o;
  // expand those archives in link order (archive member order), exactly as
  // the F411 seam's directObjects were harvested.
  const linkTokens = linkLine.trim().split(/\s+/).map(t => t.replace(/^"|"$/g, '')).filter(t => t && !t.startsWith('-'));
  const wholeArchive = linkLine.includes('--whole-archive');
  const gccObjs = [];
  {
    const ar = join(gccRoot, 'bin', 'arm-none-eabi-ar');
    const seen = new Set();
    const push = (raw) => {
      const p = resolve(raw);
      if (p.startsWith(resolve(REF) + sep) && !seen.has(p) && !/\.ino\.cpp\.o$/.test(p)) { seen.add(p); gccObjs.push(p); }
    };
    for (const t of linkTokens) {
      const p = t.startsWith('/') ? t : join(REF, t);
      if (t.endsWith('.o')) push(p);
      else if (wholeArchive && p.endsWith('/objs.a')) {
        must(existsSync(ar), `ar missing: ${ar}`);
        const lst = run(ar, ['t', p]);
        must(lst.status === 0, `ar t failed for ${p}: ${lst.out.slice(-500)}`);
        for (const m of lst.out.split(/\r?\n/).filter(Boolean)) push(join(dirname(p), m));
      }
    }
  }
  must(gccObjs.length > 0, 'no direct objects harvested');
  for (const o of gccObjs) must(existsSync(o), `direct object missing: ${o}`);
  const coreA = join(REF, 'core', 'core.a');
  must(existsSync(coreA), 'core.a missing');
  for (const t of ['-lc', '-lm', '-lgcc', '-lstdc++']) must(linkLine.includes(` ${t} `) || linkLine.endsWith(t), `expected ${t} in harvested link line`);

  // ---- 4. pack-ready plan (steps[] + pack-relative paths only) -----------------
  const abiFlags = abiFlagsFrom(argv);
  const defines = argv.filter(a => a.startsWith('-D'));
  const harvestedIncludeFlags = argv.filter(a => a.startsWith('-I'));
  // Only dirs under the installed STM32 package tree (hardware core + its
  // CMSIS/CMSIS_DSP tools, exactly as the DISCO/F411 packs ship them);
  // the user sketch dir and any scratch/build dirs are excluded.
  const pkgRootAbs = resolve(dirname(dirname(dirname(CORE_ROOT))));
  const includeMap = [];
  const excludedIncludeDirs = [];
  harvestedIncludeFlags.forEach((inc, i) => {
    const dir = inc.slice(2);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      excludedIncludeDirs.push({ index: i, reason: 'missing or not a directory' }); return;
    }
    if (resolve(dir) === resolve(SKETCH) || resolve(dir).startsWith(resolve(SKETCH) + '/')) {
      excludedIncludeDirs.push({ index: i, reason: 'user sketch dir, not core headers' }); return;
    }
    if (!(resolve(dir) === pkgRootAbs || resolve(dir).startsWith(pkgRootAbs + sep))) {
      excludedIncludeDirs.push({ index: i, reason: 'outside installed STM32 package tree' }); return;
    }
    includeMap.push(`include/${i}`);
  });
  must(includeMap.length > 0, 'no core include dirs harvested');

  // GCC -dM int type macros for library symbol mangling parity (harvested, never guessed).
  const dm = run(gccExe, [...targetFlags, '-dM', '-E', '-'], { input: '' });
  must(dm.status === 0, `gcc -dM -E failed: ${dm.out}`);
  const abiDefines = dm.out.split('\n').filter(l => /^#define __(INT32|UINT32)_TYPE__ /.test(l))
    .map(l => '-D' + l.slice(8).trim().replace(' ', '=')).sort();
  must(abiDefines.length === 2, `expected two GCC integer-type macros, got ${JSON.stringify(abiDefines)}`);

  // ld.lld-compatible merged linker script (same transforms as DISCO/F411):
  // move MEMORY above the _estack assignment (ld.lld rejects forward
  // ORIGIN(RAM)), strip (READONLY) output-section attributes, then append
  // system/ldscript.ld from its SECTIONS marker (keeps INSERT AFTER .bss).
  const transforms = [];
  let variant = readFileSync(defaultScript, 'utf8');
  const system = readFileSync(extraScript, 'utf8');
  const insert = system.slice(system.indexOf('SECTIONS'));
  must(insert.length > 0 && system.includes('INSERT AFTER .bss'), 'system ldscript INSERT AFTER .bss missing');
  // MEMORY block location is family-dependent: F4 scripts mark it with
  // /* Memories definition */ ... /* Sections */ comments, H7 scripts use
  // /* Specify the memory areas */. Locate the MEMORY keyword line and its
  // closing brace directly instead of relying on comment markers.
  const entryEnd = variant.indexOf('\n', variant.indexOf('ENTRY(Reset_Handler)')) + 1;
  must(entryEnd > 0, 'ENTRY(Reset_Handler) missing in variant ldscript');
  const memKw = variant.indexOf('MEMORY', entryEnd);
  must(memKw > entryEnd, 'MEMORY block missing in variant ldscript');
  const mStart = variant.lastIndexOf('\n', memKw) + 1;
  const mEndRel = variant.indexOf('\n}\n', memKw);
  must(mEndRel > memKw, 'MEMORY block closing brace missing in variant ldscript');
  const mEnd = mEndRel + 3;
  const mem = variant.slice(mStart, mEnd);
  variant = variant.slice(0, entryEnd) + mem + variant.slice(entryEnd, mStart) + variant.slice(mEnd);
  transforms.push('Moved MEMORY block above _estack (ld.lld rejects forward ORIGIN(RAM)).');
  if (variant.includes('(READONLY)')) {
    variant = variant.replace(/\s*\(READONLY\)/g, '');
    transforms.push('Stripped (READONLY) output-section attributes (ld.lld: "symbol not found: READONLY").');
  }
  transforms.push('Merged variant --default-script + system --script (ld.lld has no --default-script); kept INSERT AFTER .bss.');
  mkdirSync(CAND_LINK, { recursive: true });
  const combined = join(CAND_LINK, 'combined.ld');
  writeFileSync(combined, variant + '\n/* appended from platform system/ldscript.ld */\n' + insert + '\n');

  const productDefine = (defines.find(d => /^-DSTM32F\d/.test(d) && d !== '-DSTM32F4xx' && d !== '-DSTM32F1xx') || '').slice(2);
  const notes = [
    `${floatAbi}-float ${target} ${pnum} ABI harvested verbatim (${productDefine || boardMeta.productLine || 'STM32F4'}, ${boardMeta.maxSize || '?'}B FLASH / ${boardMeta.maxDataSize || '?'}B RAM); F411/F1 flags never reused.`,
    'steps[] argv are harvested from compile_commands.json + GCC verbose link line; no flag hand-written.',
    'No absolute host path is stored in the plan; includes[] are pack-relative.',
    'obj/core.a repacked deterministically with ar rcsD (exact member order) so clean re-harvests yield identical pack bytes.',
  ];
  if (wholeArchive) notes.push('arduino-cli grouped the direct objects into --whole-archive objs.a archives for this build path; directObjects[] is the exact archive-member expansion in link order.');
  if (canary.kind === 'fallback') notes.push(`Canary used the fallback empty setup/loop with Serial${canary.reason ? ` (${canary.reason})` : ''}.`);

  const flagsH = flagsHash({ flags: abiFlags, defines });
  const plan = {
    schema: 1, kind: 'family-plan', family: 'stm32', board: pnum, fqbn,
    arduinoCli: arduinoCliVersion, coreVersion: CORE_VERSION, target, floatAbi,
    abiFlags, defines, abiDefines, includes: includeMap, compiler: 'clang',
    artifacts: { elf: '/build/app.elf', bin: '/build/app.bin' },
    linkerScript: 'lnk/combined.ld',
    placeholders: ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}', '{{OBJS}}',
      '{{LIBS}}', '{{SKETCH_OBJ}}', '{{LINK_SCRIPT}}'],
    steps: [
      {
        id: 'sketch', tool: 'clang', argv: [
          '--target=arm-none-eabi', `-fgnuc-version=${gccVer}`, '-c',
          ...abiDefines, ...abiFlags, '{{DEFINES}}', '{{INCLUDES}}', '{{IN}}', '-o', '{{OUT}}',
        ],
      },
      {
        id: 'link', tool: 'ld.lld', argv: [
          '-m', 'armelf', '--gc-sections', '--entry=Reset_Handler',
          '--unresolved-symbols=report-all', '--warn-common', '--cref', '--check-sections',
          ...defsyms, '--script={{LINK_SCRIPT}}', '-o', '{{OUT}}', '{{OBJS}}', '{{LIBS}}',
        ],
      },
      { id: 'objcopy', tool: 'llvm-objcopy', argv: ['-O', 'binary', '{{IN}}', '{{OUT}}'] },
    ],
    directObjects: [
      '/lnk/crt0.o', '/lnk/crti.o', '/lnk/crtbegin.o',
      ...gccObjs.map(p => `/obj/direct/${relative(REF, p)}`),
      '{{SKETCH_OBJ}}', '/obj/core.a',
    ],
    libraries: [
      '/lnk/libstdc++_nano.a', '/lnk/libc_nano.a', '/lnk/libm_nano.a', '/lnk/libgcc.a',
      '/lnk/crtend.o', '/lnk/crtn.o',
    ],
    flagsHash: flagsH,
    linkerScripts: {
      defaultScript: 'lnk/variant-ldscript.ld', extraScript: 'lnk/system-ldscript.ld',
      combined: 'lnk/combined.ld', transforms,
    },
    notes,
  };
  if (/\/(home|tmp)\/|arduino15|wasm-worktrees/.test(JSON.stringify(plan))) {
    throw new Error('refusing: plan contains an absolute host path');
  }
  writeFileSync(join(HAR, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');

  // ---- 5. pack assembly (canonical serializer, pack-relative layout) ----------
  // Repack core.a with `ar rcsD` (deterministic: zero mtime/uid/gid) keeping
  // the exact member order (same as build-core-disco407.mjs).
  let coreADet = coreA;
  {
    const ar = join(gccRoot, 'bin', 'arm-none-eabi-ar');
    must(existsSync(ar), `ar missing: ${ar}`);
    const lst = run(ar, ['t', coreA]);
    must(lst.status === 0, `ar t core.a failed: ${lst.out.slice(-500)}`);
    const members = lst.out.split(/\r?\n/).filter(Boolean);
    must(new Set(members).size === members.length, 'duplicate core.a member names; cannot repack deterministically');
    const extractDir = join(HAR, 'core-members');
    rmSync(extractDir, { recursive: true, force: true });
    mkdirSync(extractDir, { recursive: true });
    const extract = spawnSync(ar, ['x', coreA], { cwd: extractDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    must(extract.status === 0, `ar x core.a failed: ${extract.stderr || ''}`);
    coreADet = join(HAR, 'core.deterministic.a');
    rmSync(coreADet, { force: true });
    const repack = run(ar, ['rcsD', coreADet, ...members.map(m => join(extractDir, m))]);
    must(repack.status === 0, `ar rcsD failed: ${repack.out.slice(-500)}`);
    rmSync(extractDir, { recursive: true, force: true });
  }
  const files = {};
  let includeCount = 0;
  for (const packDir of includeMap) {
    const i = Number(packDir.split('/')[1]);
    const dir = harvestedIncludeFlags[i].slice(2);
    const tree = walk(dir, packDir);
    Object.assign(files, tree);
    includeCount += Object.keys(tree).length;
  }
  files['obj/core.a'] = readFileSync(coreADet);
  const direct = gccObjs.map(p => relative(REF, p));
  for (const rel of direct) files[`obj/direct/${rel}`] = readFileSync(join(REF, rel));

  const syslibNames = ['libgcc.a', 'libc.a', 'libm.a', 'libc_nano.a', 'libm_nano.a',
    'libstdc++_nano.a', 'crt0.o', 'crti.o', 'crtbegin.o', 'crtend.o', 'crtn.o'];
  for (const v of Object.values(libs)) {
    const name = basename(v);
    if (!syslibNames.includes(name)) throw new Error(`unexpected syslib: ${name}`);
    files[`lnk/${name}`] = readFileSync(v);
  }
  for (const n of syslibNames) if (!(`lnk/${n}` in files)) throw new Error(`syslib not harvested: ${n}`);

  for (const [packName, src] of [
    ['lnk/variant-ldscript.ld', defaultScript],
    ['lnk/system-ldscript.ld', extraScript],
    ['lnk/combined.ld', combined],
  ]) {
    if (!existsSync(src)) throw new Error(`linker script missing: ${packName}`);
    files[packName] = readFileSync(src);
  }

  const planB = planBytes(plan);
  const meta = {
    schema: 1, kind: 'core', name: `stm32-${pnum.toLowerCase()}-${boardId.toLowerCase()}-core`, version: CORE_VERSION,
    family: 'stm32', fqbn, board: pnum,
    coreVersion: CORE_VERSION, arduinoCliVersion,
    target, floatAbi, gccMultilib: multilibRel,
    flagsHash: flagsH, builtAt, sourceDateEpoch: epoch,
    cliArgs: [`compile --fqbn ${fqbn} --warnings none --verbose --build-path <build> sketch`],
    counts: {
      headers: includeCount, coreArchives: 1, directObjects: direct.length,
      syslibs: syslibNames.length, linkerScripts: 3, steps: plan.steps.length,
    },
    linkerScriptTransforms: transforms,
    excludedIncludeDirs,
    omitted: { headers: [], objects: [], archiveMembers: [] },
    files: fileHashes({ ...files, 'plan.json': planB }),
  };
  if (/\/(home|tmp)\/|arduino15|wasm-worktrees/.test(JSON.stringify(meta))) {
    throw new Error('refusing: meta contains an absolute host path');
  }

  const pack = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
  const v = verifyPackBuffer(pack, { expectedFlagsHash: flagsH });
  if (!v.ok) throw new Error(`pack verification FAILED for ${pnum} (refusing to write): ${v.errors.join('; ')}`);
  const packSlug = fqbn.replace(/:/g, '-');
  const packDir = join(OUT, 'cores/stm32', CORE_VERSION, packSlug, flagsH.slice(0, 12));
  mkdirSync(packDir, { recursive: true });
  const packPath = join(packDir, 'pack.tar.br');
  writeFileSync(packPath, pack);
  writeFileSync(join(packDir, 'meta.json'), Buffer.from(JSON.stringify(meta, null, 2) + '\n'));

  const report = {
    schema: 1, generator: 'packs/build-core-stm32.mjs',
    serializer: 'packs/pack-format.mjs',
    serializerSha256: sha(readFileSync(join(ROOT, 'packs/pack-format.mjs'))),
    fqbn, board: pnum, family: 'stm32', core: `STMicroelectronics:stm32@${CORE_VERSION}`,
    target, floatAbi, mcu: target, gccMultilib: multilibRel,
    sourceDateEpoch: epoch, builtAt, flagsHash: flagsH,
    packPath: relative(ROOT, packPath), bytes: pack.length, sha256: sha(pack),
    files: Object.keys(files).length + 2, counts: meta.counts,
    planSteps: plan.steps.map(s => `${s.id}:${s.tool}`),
    planIncludes: plan.includes.length,
    canary,
    verify: { ok: v.ok, errors: v.errors, stats: v.stats },
    ready: false, l1Only: true,
  };
  writeFileSync(join(ROOT, `packs/${slug}-pack-report.json`), JSON.stringify(report, null, 2) + '\n');
  return report;
}

let failures = 0;
for (const boardDef of SELECTED) {
  const slug = boardDef.pnum.toLowerCase();
  try {
    const report = buildOne(boardDef);
    console.log(`pack: ${report.packPath}`);
    console.log(`bytes=${report.bytes} sha256=${report.sha256}`);
    console.log(`flagsHash=${report.flagsHash} files=${report.files} verify=${report.verify.ok ? 'PASS' : 'FAIL'}`);
    console.log(`steps=${report.planSteps.join(', ')} includes=${report.planIncludes} canary=${report.canary.kind}`);
    console.log(JSON.stringify(report.counts));
  } catch (e) {
    failures++;
    const logPath = join(ROOT, 'scratch/harvest-stm32', `${slug}-harvest/compile.log`);
    let detail = '';
    try { detail = stripAnsi(readFileSync(logPath, 'utf8')).split('\n').slice(-30).join('\n').trim().slice(-2000); } catch { /* no log */ }
    const blocked = {
      schema: 1, generator: 'packs/build-core-stm32.mjs',
      fqbn: boardDef.fqbn, board: boardDef.pnum, family: 'stm32',
      status: 'BLOCKED', error: firstErrorLine(e.message),
      detail: e.message,
      compileLogTail: detail || undefined,
      sourceDateEpoch: epoch, builtAt,
      ready: false, l1Only: true,
    };
    writeFileSync(join(ROOT, `packs/${slug}-pack-report.json`), JSON.stringify(blocked, null, 2) + '\n');
    console.error(`BLOCKED ${boardDef.pnum}: ${e.message}`);
  }
}
if (failures) process.exitCode = 1;
