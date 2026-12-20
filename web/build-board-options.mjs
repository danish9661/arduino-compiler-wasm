#!/usr/bin/env node
// Generate web/board-options.json from the INSTALLED cores' real boards.txt and
// the harvested build inputs in read-only main eval/m0. No option is invented:
// a checklist item absent from a board's menus is emitted with an explicit
// named reason. Every option value carries the exact build.properties it sets
// and any exact token found in a harvested plan/compile_commands.
//
//   node web/build-board-options.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const CORE = {
  avr: '/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/boards.txt',
  rp2040: '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0/boards.txt',
  stm32: '/home/danish1075/.arduino15/packages/STMicroelectronics/hardware/stm32/2.12.0/boards.txt',
  esp32: '/home/danish1075/.arduino15/packages/esp32/hardware/esp32/3.3.10/boards.txt',
  renesas: '/home/danish1075/.arduino15/packages/arduino/hardware/renesas_uno/1.6.0/boards.txt',
};
const CHECKLIST = {
  avr: [['cpu', 'Processor'], ['clock', 'Clock'], ['bod', 'BOD settings']],
  rp2040: [['flash', 'Flash Size'], ['freq', 'CPU Speed'], ['opt', 'Optimisation'],
    ['usbstack', 'USB Stack'], ['boot2', 'Bootloader']],
  stm32: [['pnum', 'Board part number'], ['xserial', 'U(S)ART support'],
    ['opt', 'Optimise'], ['fab', 'Float ABI'], ['clock', 'Clock']],
  renesas: [['upload', 'Upload'], ['debug', 'Debug'], ['usbstack', 'USB Stack']],
  esp32: [['FlashSize', 'Flash Size'], ['FlashMode', 'Flash Mode'],
    ['FlashFreq', 'Flash Frequency'], ['PartitionScheme', 'Partition Scheme'],
    ['CPUFreq', 'CPU Frequency'], ['PSRAM', 'PSRAM'],
    ['DebugLevel', 'Core Debug Level'], ['UploadSpeed', 'Upload Speed']],
};
const BOARD_KEYS = {
  'arduino:avr:uno': 'uno',
  'arduino:avr:nano:cpu=atmega328old': 'nano',
  'arduino:avr:mega:cpu=atmega2560': 'mega',
  'arduino:avr:leonardo': 'leonardo',
  'rp2040:rp2040:rpipico': 'rpipico',
  'rp2040:rp2040:rpipicow': 'rpipicow',
  'rp2040:rp2040:rpipico2': 'rpipico2',
  'rp2040:rp2040:rpipico2w': 'rpipico2w',
  'rp2040:rp2040:rpipico2:arch=riscv': 'rpipico2',
  'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8': 'GenF1',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE': 'Nucleo_64',
  'STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX': 'GenF0',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB': 'Nucleo_64',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB': 'Nucleo_64',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8': 'Nucleo_64',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG': 'Disco',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI': 'Nucleo_144',
  'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX': 'GenH7',
  'STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX': 'GenH7',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC': 'Nucleo_32',
  'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB': 'Nucleo_32',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX': 'GenF4',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG': 'Disco',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI': 'Disco',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F746NG': 'Disco',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC': 'Disco',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI': 'Nucleo_144',
  'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX': 'GenH7',
  'STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX': 'GenH7',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC': 'Nucleo_32',
  'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB': 'Nucleo_32',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX': 'GenF4',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F746ZG': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI2': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI': 'Nucleo_144',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE': 'Nucleo_64',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE': 'GenF4',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX': 'GenF4',
  'STMicroelectronics:stm32:GenF7:pnum=GENERIC_F746ZGTX': 'GenF7',
  'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZITX': 'GenH7',
  'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZGTX': 'GenH7',
  'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX': 'GenWB',
  'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX': 'GenWB',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE': 'Nucleo_64',
  'STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX': 'GenWB0',
  'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX': 'GenG4',
  'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G431KBTX': 'GenG4',
  'STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX': 'GenF7',
  'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX': 'GenG4',
  'STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE': 'GenG4',
  'STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX': 'GenL4',
  'STMicroelectronics:stm32:GenF2:pnum=GENERIC_F207VGTX': 'GenF2',
  'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB': 'GenF1',
  'STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB': 'GenF1',
  'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX': 'GenF1',
  'STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC': 'GenF3',
  'STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX': 'GenF3',
  'arduino:renesas_uno:minima': 'minima',
  'arduino:renesas_uno:unor4wifi': 'unor4wifi',
  'esp32:esp32:esp32': 'esp32',
  'esp32:esp32:esp32s3': 'esp32s3',
  'esp32:esp32:esp32c3': 'esp32c3',
  'esp32:esp32:esp32c6': 'esp32c6',
  'esp32:esp32:esp32h2': 'esp32h2',
  'esp32:esp32:esp32p4': 'esp32p4',
  'esp32:esp32:esp32c5': 'esp32c5',
  'esp32:esp32:esp32s31': 'esp32s31',
};
const IMAGE_PROPS = new Set(['build.flash_mode', 'build.flash_size', 'build.flash_freq',
  'build.partitions', 'build.boot', 'build.psram_type']);
const LIMIT_PROPS = new Set(['upload.maximum_size', 'upload.maximum_data_size']);
// ESP32 tokens are expanded from the INSTALLED core's own boards.txt + platform.txt.
// No token may be borrowed from another family: an AVR plan's -DF_CPU=16000000L or
// crtatmega*.o is never a valid ESP32 argv element (audit bugs 2 and 3).
const ESP32_PLATFORM = '/home/danish1075/.arduino15/packages/esp32/hardware/esp32/3.3.10/platform.txt';
const ESP32_CORE_40 = '/tmp/opencode/a15/packages/esp32/hardware/esp32/4.0.0';
function espCoreFile(fqbn) { return fqbn === 'esp32:esp32:esp32s31' ? `${ESP32_CORE_40}/boards.txt` : CORE.esp32; }
function espPlatformFile(fqbn) { return fqbn === 'esp32:esp32:esp32s31' ? `${ESP32_CORE_40}/platform.txt` : ESP32_PLATFORM; }
function espCoreLabel(fqbn) { return fqbn === 'esp32:esp32:esp32s31' ? 'esp32@4.0.0' : 'esp32@3.3.10'; }
const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const numberedLines = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/);
const findRule = (file, needle) => {
  const lines = numberedLines(file);
  const no = lines.findIndex((l) => l.includes(needle));
  if (no < 0) throw new Error(`${file}: no rule containing ${needle}`);
  return { no: no + 1, text: lines[no], sha256: sha256File(file) };
};

function readPack(file) {
  const tar = zlib.brotliDecompressSync(fs.readFileSync(file));
  const files = new Map();
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => h.subarray(a, b).toString('latin1').replace(/\0.*$/, '');
    const name = str(0, 100);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0') files.set(name, tar.subarray(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
// Exact tokens from harvested plans / compile_commands. A property value is
// claimable only when one of these tokens contains it verbatim.
function harvestedTokens() {
  const out = [];
  const add = (value, source, kind) => {
    if (typeof value === 'string' && value.length > 1) out.push({ value, source, kind });
    else if (Array.isArray(value)) for (const v of value) add(v, source, kind);
  };
  const walk = (dir, test) => fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? walk(p, test) : (test(p) ? [p] : []);
    }) : [];
  for (const file of walk(path.join(MAIN, 'dist/packs'), (f) => f.endsWith('pack.tar.br'))) {
    const files = readPack(file);
    if (!files.has('plan.json')) continue;
    let plan;
    try { plan = JSON.parse(files.get('plan.json').toString()); } catch { continue; }
    const src = path.relative(MAIN, file);
    for (const key of ['defines', 'abiFlags', 'includes', 'libraries', 'directObjects']) add(plan[key], src, key);
    add(plan.linkerScript, src, 'linkerScript');
    for (const [k, v] of Object.entries(plan.artifacts ?? {})) add(v, src, `artifacts.${k}`);
    for (const t of Object.values(plan.targets ?? {})) {
      for (const key of ['includes', 'abiFlags']) add(t[key], src, `targets.${key}`);
      if (t.compile?.argv) add(t.compile.argv, src, 'targets.compile.argv');
      if (t.link?.argv) add(t.link.argv, src, 'targets.link.argv');
    }
  }
  for (const file of walk(path.join(MAIN, 'eval/m0'), (f) => f === 'compile_commands.json')) {
    try {
      const list = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const e of list) for (const a of e.arguments ?? e.command?.split(' ') ?? []) {
        add(a, path.relative(MAIN, file), 'compile_commands');
      }
    } catch { /* skip malformed harness output */ }
  }
  return out;
}
const TOKENS = harvestedTokens();

function parseBoards(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const menus = new Map();
  for (const line of lines) {
    const m = /^menu\.([^=]+)=(.*)$/.exec(line);
    if (m) menus.set(m[1], m[2]);
  }
  return { lines, menus };
}

// Exact, family-scoped evidence for ESP32 menus. Every token below is either
// the literal boards.txt value or the exact platform.txt expansion of that
// value; the file sha256 and line number travel with it. An empty property
// value never matches a token (that is how AVR defines leaked in before).
function esp32Evidence(boardKey, menuId, opt, boardsFile, platformFile, coreLabel) {
  const lines = numberedLines(boardsFile);
  const boardsSha = sha256File(boardsFile);
  const ruleFcpu = findRule(platformFile, '-DF_CPU={build.f_cpu}');
  const ruleDebug = findRule(platformFile, '-DCORE_DEBUG_LEVEL={build.code_debug}');
  const ruleDefines = findRule(platformFile, '{build.defines}');
  const planInputs = [];
  const add = (token, property, value, rule) => {
    const prefix = `${boardKey}.menu.${menuId}.${opt.value}.${property}=${value}`;
    const lineNo = lines.findIndex((l) => l === prefix) + 1;
    if (!lineNo) throw new Error(`${boardsFile}: missing ${prefix}`);
    planInputs.push({
      property, value, token,
      kind: rule?.kind ?? 'boards.txt',
      source: `${coreLabel}/boards.txt:${lineNo}${rule ? ` + platform.txt:${rule.no}` : ''}`,
      sha256: boardsSha,
      ...(rule?.sha256 ? { ruleSha256: rule.sha256 } : {}),
    });
  };
  for (const [property, value] of Object.entries(opt.properties)) {
    if (property === 'build.f_cpu') {
      add(`-DF_CPU=${value}`, property, value, { ...ruleFcpu, kind: 'platform.txt:recipe.cpp.o.pattern' });
    } else if (property === 'build.code_debug') {
      add(`-DCORE_DEBUG_LEVEL=${value}`, property, value, { ...ruleDebug, kind: 'platform.txt:build.extra_flags' });
    } else if (property === 'build.defines' && value) {
      // boards.txt stores several argv elements in one string; append them separately.
      for (const token of value.split(/\s+/)) {
        add(token, property, value, { ...ruleDefines, kind: 'platform.txt:build.extra_flags' });
      }
    }
  }
  const partitions = opt.properties['build.partitions'];
  if (menuId === 'PartitionScheme' && partitions !== 'default') {
    // The only harvested partition blob in the published pack is `default`.
    // There are no real blobs for the other schemes: refuse before the build.
    return {
      planInputs, harvested: false,
      reason: `no harvested partition blob for ${partitions || 'custom'} in any ESP32 pack; only default is harvested; no blob was fabricated`,
    };
  }
  const imageConfig = Object.fromEntries(Object.entries(opt.properties)
    .filter(([k]) => IMAGE_PROPS.has(k)).map(([k, v]) => [k.replace(/^build\./, ''), v]));
  const limits = Object.fromEntries(Object.entries(opt.properties)
    .filter(([k]) => LIMIT_PROPS.has(k)).map(([k, v]) => [k.replace(/^upload\./, ''), Number(v)]));
  const hasEvidence = planInputs.length > 0 || Object.keys(imageConfig).length > 0
    || Object.keys(limits).length > 0;
  // PSRAM=disabled is boards.txt's empty build.defines: no extra argv token,
  // the harvested default ESP32 plan applies unchanged.
  const noPsramDefines = menuId === 'PSRAM' && !String(opt.properties['build.defines'] ?? '');
  return { planInputs, harvested: hasEvidence || noPsramDefines };
}

function optionsFor(family, boardKey, menuId, label, fqbnDefaults, boardsFile = CORE[family], platformFile = ESP32_PLATFORM, coreLabel = 'esp32@3.3.10') {
  const parsed = parseBoards(boardsFile);
  const prefix = `${boardKey}.menu.${menuId}.`;
  const found = new Map();
  for (const line of parsed.lines) {
    if (!line.startsWith(prefix)) continue;
    const rest = line.slice(prefix.length);
    const eq = rest.indexOf('=');
    if (eq < 0) continue;
    const left = rest.slice(0, eq), value = rest.slice(eq + 1);
    const parts = left.split('.');
    const opt = parts[0];
    if (!found.has(opt)) found.set(opt, { value: opt, label: '', properties: {} });
    if (parts.length === 1) found.get(opt).label = value;
    else found.get(opt).properties[parts.slice(1).join('.')] = value;
  }
  if (!found.size) {
    return {
      id: menuId, label, available: false,
      reason: `no ${boardKey}.menu.${menuId}.* entry in installed ${path.basename(path.dirname(boardsFile))}/${path.basename(boardsFile)} boards.txt; option does not exist for this FQBN`,
      options: [],
    };
  }
  const options = [...found.values()].map((o) => {
    const properties = o.properties;
    const imageConfig = {};
    const limits = {};
    for (const [k, v] of Object.entries(properties)) {
      if (IMAGE_PROPS.has(k)) imageConfig[k.replace(/^build\./, '')] = v;
      if (LIMIT_PROPS.has(k)) limits[k.replace(/^upload\./, '')] = Number(v);
    }
    let planInputs = [];
    for (const [k, v] of Object.entries(properties)) {
      if (LIMIT_PROPS.has(k) || IMAGE_PROPS.has(k)) continue;
      for (const t of TOKENS) {
        if (t.value.includes(v) && planInputs.length < 6) {
          planInputs.push({ property: k, value: v, token: t.value, kind: t.kind, source: t.source });
        }
      }
    }
    let harvested = planInputs.length > 0 || Object.keys(imageConfig).length > 0
      || Object.keys(limits).length > 0;
    let reason;
    if (family === 'esp32') {
      const ev = esp32Evidence(boardKey, menuId, o, boardsFile, platformFile, coreLabel);
      planInputs = ev.planInputs;
      harvested = ev.harvested;
      reason = ev.reason;
    }
    return {
      value: o.value, label: o.label || o.value, properties,
      default: fqbnDefaults.get(menuId) === o.value,
      imageConfig, limits, planInputs, harvested,
      ...(reason ? { reason } : {}),
    };
  });
  if (!options.some((o) => o.default)) options[0].default = true;
  return {
    id: menuId, label: parsed.menus.get(menuId) ?? label, available: true,
    informational: menuId === 'UploadSpeed',
    note: menuId === 'UploadSpeed' ? 'Upload/flash-time only: no compile flag, define or artifact change.' : undefined,
    options,
  };
}

const registry = JSON.parse(fs.readFileSync(path.join(MAIN, 'data/fqbns.json'), 'utf8'));
const boards = registry.fqbns.map((b) => {
  const family = b.family;
  const boardKey = BOARD_KEYS[b.fqbn];
  const defaults = new Map();
  for (const part of b.fqbn.split(':').slice(3)) {
    const kv = /^([^=]+)=(.*)$/.exec(part);
    if (kv) defaults.set(kv[1], kv[2]);
  }
  const boardsFile = family === 'esp32' ? espCoreFile(b.fqbn) : CORE[family];
  const platformFile = family === 'esp32' ? espPlatformFile(b.fqbn) : ESP32_PLATFORM;
  const coreLabel = family === 'esp32' ? espCoreLabel(b.fqbn) : 'esp32@3.3.10';
  const menus = (CHECKLIST[family] ?? []).map(([id, label]) =>
    optionsFor(family, boardKey, id, label, defaults, boardsFile, platformFile, coreLabel));
  return {
    fqbn: b.fqbn, slug: b.slug, family, boardKey,
    boardsTxt: boardsFile,
    supportedMenuCount: menus.filter((m) => m.available).length,
    unavailableMenuCount: menus.filter((m) => !m.available).length,
    menus,
  };
});
const manifest = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  provenance: `Generated from installed cores' boards.txt + read-only main eval/m0 plans/compile_commands; ESP32 argv tokens expanded from esp32@3.3.10 boards.txt (sha256 ${sha256File(CORE.esp32)}) + platform.txt (sha256 ${sha256File(ESP32_PLATFORM)}) and esp32@4.0.0 boards.txt (sha256 ${sha256File(`${ESP32_CORE_40}/boards.txt`)}) + platform.txt (sha256 ${sha256File(`${ESP32_CORE_40}/platform.txt`)}) only. Files: ${[...Object.values(CORE), `${ESP32_CORE_40}/boards.txt`, `${ESP32_CORE_40}/platform.txt`].join(', ')}.`,
  honesty: 'Menu options are evidence-backed only. Unavailable items are named, never invented. Unharvested ESP32 partition schemes carry a named refusal reason; no partition blob is fabricated. Upload Speed is informational. No L2 / ready claim.',
  boards,
};
fs.writeFileSync(path.join(WEB, 'board-options.json'), JSON.stringify(manifest, null, 2) + '\n');
for (const b of boards) {
  console.log(`${b.fqbn}: ${b.menus.filter((m) => m.available).length}/${b.menus.length} menus available`);
  for (const m of b.menus) {
    console.log(`  ${m.available ? 'yes' : 'NO '} ${m.label} (${m.id})${m.available ? ` ${m.options.length} values` : ` — ${m.reason.slice(0, 60)}…`}`);
  }
}
