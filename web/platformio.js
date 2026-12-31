/**
 * PlatformIO (`platformio.ini`) parser and project mapper for
 * arduino-compiler-wasm. Maps `[env:*]` settings (`board`, `framework`,
 * `build_flags`, `build_unflags`, `lib_deps`, `lib_ignore`, `board_build.*`,
 * `board_upload.*`, `monitor_speed`, `upload_speed`), `src/`/`include/` TUs,
 * and `data/` filesystem firmware files to our 70 FQBNs, Arduino/SDK mode,
 * board options, and packed library names.
 */

export class PlatformioError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'PlatformioError';
    this.code = code;
  }
}

export const PIO_BOARD_TO_FQBN = Object.freeze({
  uno: 'arduino:avr:uno',
  nanoatmega328: 'arduino:avr:nano:cpu=atmega328old',
  nanoatmega328new: 'arduino:avr:nano:cpu=atmega328old',
  megaatmega2560: 'arduino:avr:mega:cpu=atmega2560',
  leonardo: 'arduino:avr:leonardo',
  uno_r4_minima: 'arduino:renesas_uno:minima',
  uno_r4_wifi: 'arduino:renesas_uno:unor4wifi',
  pico: 'rp2040:rp2040:rpipico',
  rpipico: 'rp2040:rp2040:rpipico',
  picow: 'rp2040:rp2040:rpipicow',
  rpipicow: 'rp2040:rp2040:rpipicow',
  pico2: 'rp2040:rp2040:rpipico2',
  rpipico2: 'rp2040:rp2040:rpipico2',
  pico2w: 'rp2040:rp2040:rpipico2w',
  rpipico2w: 'rp2040:rp2040:rpipico2w',
  'rpipico2-riscv': 'rp2040:rp2040:rpipico2:arch=riscv',
  waveshare_rp2040_zero: 'rp2040:rp2040:rpipico',
  adafruit_feather_rp2040: 'rp2040:rp2040:rpipico',
  bluepill_f103c8: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
  nucleo_f401re: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE',
  nucleo_f411re: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
  nucleo_l476rg: 'STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX',
  blackpill_f401cc: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC',
  blackpill_f411ce: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE',
  esp32dev: 'esp32:esp32:esp32',
  'nodemcu-32s': 'esp32:esp32:esp32',
  'esp32-s3-devkitc-1': 'esp32:esp32:esp32s3',
  lolin_s3: 'esp32:esp32:esp32s3',
  seeed_xiao_esp32s3: 'esp32:esp32:esp32s3',
  'esp32-c3-devkitm-1': 'esp32:esp32:esp32c3',
  seeed_xiao_esp32c3: 'esp32:esp32:esp32c3',
  'esp32-c5-devkitc-1': 'esp32:esp32:esp32c5',
  'esp32-c6-devkitc-1': 'esp32:esp32:esp32c6',
  'esp32-c6-devkitm-1': 'esp32:esp32:esp32c6',
  'esp32-h2-devkitm-1': 'esp32:esp32:esp32h2',
  'esp32-p4-function-ev-board': 'esp32:esp32:esp32p4',
});

/** Parse an ESP-IDF / PlatformIO `partitions.csv` into structured rows. */
export function parsePartitionsCsv(csvText) {
  const rows = [];
  for (const raw of String(csvText ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const cols = line.split(',').map((c) => c.trim());
    if (cols.length < 5) continue;
    const [name, type, subType, offset, size, flags = ''] = cols;
    if (!name || name.toLowerCase() === 'name') continue;
    rows.push({ name, type, subType, offset: offset || null, size: size || null, flags });
  }
  return rows;
}

const SUPPORTED_FRAMEWORKS = new Map([
  ['arduino', 'arduino'],
  ['espidf', 'sdk'],
  ['picosdk', 'sdk'],
  ['stm32cube', 'sdk'],
  ['zephyr', 'sdk'],
]);

const PARTITION_ALIASES = Object.freeze({
  'default.csv': 'default',
  default: 'default',
  'default_8mb.csv': 'default_8MB',
  'default_16mb.csv': 'default_8MB',
  'huge_app.csv': 'huge_app',
  huge_app: 'huge_app',
  'no_ota.csv': 'no_ota',
  no_ota: 'no_ota',
  'minimal.csv': 'minimal',
  minimal: 'minimal',
  'min_spiffs.csv': 'min_spiffs',
  min_spiffs: 'min_spiffs',
  'no_fs.csv': 'no_fs',
  no_fs: 'no_fs',
  'ffat.csv': 'ffat',
  ffat: 'ffat',
});

function splitFlags(raw) {
  const out = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(raw ?? ''))) !== null) {
    out.push(m[1] ?? m[2] ?? m[3]);
  }
  return out;
}

function normalizeLibDep(spec) {
  let s = String(spec ?? '').trim();
  if (!s || s.startsWith('http://') || s.startsWith('https://') || s.startsWith('symlink://')) return null;
  s = s.replace(/@[^@]+$/, '').trim();
  if (s.includes('/')) s = s.split('/').pop().trim();
  return s || null;
}

function parseFreqMhz(raw) {
  const n = Number.parseInt(String(raw ?? '').replace(/[^0-9]/g, ''), 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n >= 1_000_000 ? String(Math.round(n / 1_000_000)) : String(n);
}

function resolveEnvInheritance(envs, name, seen = new Set()) {
  if (seen.has(name)) return {};
  seen.add(name);
  const raw = envs[name] ?? {};
  const shared = envs.__shared__ ?? {};
  const parentRefs = String(raw.extends ?? '')
    .split(/[,\s]+/)
    .map((s) => s.trim().replace(/^env:/, ''))
    .filter(Boolean);
  let merged = { ...shared };
  for (const p of parentRefs) {
    if (envs[p]) merged = { ...merged, ...resolveEnvInheritance(envs, p, seen) };
  }
  return { ...merged, ...raw };
}

/** Parse `platformio.ini` into `{ defaultEnvs, envs }`. */
export function parsePlatformioIni(text) {
  const envs = {};
  let defaultEnvs = [];
  let section = null;
  let lastKey = null;

  const targetObj = () => {
    if (section === 'env') {
      if (!envs.__shared__) envs.__shared__ = {};
      return envs.__shared__;
    }
    if (section?.startsWith('env:')) {
      const name = section.slice(4).trim();
      if (!envs[name]) envs[name] = {};
      return envs[name];
    }
    return null;
  };

  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const noComment = rawLine.replace(/\s*[;#].*$/, '');
    if (!noComment.trim()) continue;

    const secMatch = /^\s*\[([^\]]+)\]\s*$/.exec(noComment);
    if (secMatch) {
      section = secMatch[1].trim();
      lastKey = null;
      targetObj();
      continue;
    }

    if (/^\s+/.test(noComment) && section && lastKey) {
      const obj = targetObj();
      if (obj) obj[lastKey] = `${obj[lastKey] ?? ''}\n${noComment.trim()}`.trim();
      continue;
    }

    const kv = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(noComment);
    if (!kv || !section) continue;
    const key = kv[1].trim();
    const val = kv[2].trim();
    lastKey = key;

    if (section === 'platformio' && key === 'default_envs') {
      defaultEnvs = val.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    } else {
      const obj = targetObj();
      if (obj) obj[key] = val;
    }
  }

  return { defaultEnvs, envs };
}

/**
 * Resolve a PlatformIO project (`platformio.ini` + project files) into
 * `{ env, fqbn, framework, optionTokens, boardOptions, libNames, tabs, filesystem, monitorSpeed, uploadSpeed, warnings }`.
 */
export function resolvePlatformioProject({ iniText, files = [], env: requestedEnv = null }) {
  const parsed = parsePlatformioIni(iniText);
  const envNames = Object.keys(parsed.envs).filter((k) => k !== '__shared__');
  if (!envNames.length) {
    throw new PlatformioError('E_PIO_NO_ENV', 'platformio.ini has no [env:*] section');
  }
  const envName = requestedEnv ?? parsed.defaultEnvs[0] ?? envNames[0];
  if (!parsed.envs[envName]) {
    throw new PlatformioError('E_PIO_UNKNOWN_ENV', `unknown PlatformIO env "${envName}"`);
  }
  const cfg = resolveEnvInheritance(parsed.envs, envName);

  const rawBoard = String(cfg.board ?? '').trim();
  const fqbn = PIO_BOARD_TO_FQBN[rawBoard] ?? (rawBoard.includes(':') ? rawBoard : null);
  if (!fqbn) {
    throw new PlatformioError('E_PIO_UNKNOWN_BOARD', `unsupported PlatformIO board "${rawBoard}"`);
  }

  const rawFramework = String(cfg.framework ?? 'arduino').trim().toLowerCase();
  const framework = SUPPORTED_FRAMEWORKS.get(rawFramework);
  if (!framework) {
    throw new PlatformioError(
      'E_PIO_UNSUPPORTED_FRAMEWORK',
      `framework "${rawFramework}" is not supported (supported: arduino, espidf, picosdk, stm32cube)`,
    );
  }

  const warnings = [];
  if (rawFramework === 'zephyr') {
    warnings.push('zephyr uses real CI libzephyr.a plans when loaded, or lightweight API compat headers as fallback');
  }
  const extraScripts = String(cfg.extra_scripts ?? '')
    .split(/\r?\n|,/)
    .map((s) => s.trim().replace(/^(pre:|post:)/, ''))
    .filter(Boolean);

  const unflags = new Set(splitFlags(cfg.build_unflags ?? ''));
  const optionTokens = splitFlags(cfg.build_flags ?? '').filter((f) => !unflags.has(f));

  const ignoredLibs = new Set(
    String(cfg.lib_ignore ?? '')
      .split(/\r?\n|,/)
      .map(normalizeLibDep)
      .filter(Boolean)
      .map((s) => s.toLowerCase()),
  );
  const rawLibSpecs = String(cfg.lib_deps ?? '')
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter((s) => s && !/^https?:\/\//i.test(s) && !/^symlink:\/\//i.test(s));
  const libSpecs = rawLibSpecs.filter((raw) => {
    const n = normalizeLibDep(raw);
    return n && !ignoredLibs.has(n.toLowerCase());
  });
  const libNames = rawLibSpecs
    .map(normalizeLibDep)
    .filter((name) => name && !ignoredLibs.has(name.toLowerCase()));

  // Board options & filesystem settings from `.ini`
  const boardOptions = {};
  if (cfg['board_build.partitions']) {
    const rawPart = String(cfg['board_build.partitions']).trim();
    const mapped = PARTITION_ALIASES[rawPart.toLowerCase()] ?? rawPart.replace(/\.csv$/i, '');
    boardOptions.PartitionScheme = mapped;
  }
  if (cfg['board_build.f_cpu']) {
    const mhz = parseFreqMhz(cfg['board_build.f_cpu']);
    if (mhz) boardOptions.CPUFreq = mhz;
  }
  if (cfg['board_build.flash_mode']) {
    boardOptions.FlashMode = String(cfg['board_build.flash_mode']).trim().toLowerCase();
  }
  if (cfg['board_build.f_flash']) {
    const mhz = parseFreqMhz(cfg['board_build.f_flash']);
    if (mhz) boardOptions.FlashFreq = mhz;
  }
  const flashSize = cfg['board_upload.flash_size'] ?? cfg['board_build.flash_size'];
  if (flashSize) {
    boardOptions.FlashSize = String(flashSize).trim().toUpperCase().replace(/M$/, 'MB');
  }

  const fsType = String(cfg['board_build.filesystem'] ?? 'littlefs').trim().toLowerCase();
  const dataFiles = [];
  const tabs = [];
  let customPartitions = null;
  const partCsvName = cfg['board_build.partitions']
    ? String(cfg['board_build.partitions']).trim().toLowerCase()
    : null;
  for (const f of files) {
    const clean = String(f?.name ?? '').replace(/^\/+/, '');
    if (/\.csv$/i.test(clean) && (clean.toLowerCase() === partCsvName || /(^|\/)partitions\.csv$/i.test(clean))) {
      const csvText = f.source !== undefined ? String(f.source) : new TextDecoder().decode(f.bytes ?? new Uint8Array());
      customPartitions = parsePartitionsCsv(csvText);
      continue;
    }
    if (clean.startsWith('data/')) {
      const relData = clean.slice('data/'.length);
      if (relData) {
        dataFiles.push({
          name: relData,
          bytes: f.bytes ?? (f.source !== undefined ? new TextEncoder().encode(String(f.source)) : new Uint8Array()),
        });
      }
      continue;
    }
    if (!/\.(ino|cpp|c|h|S|s)$/.test(clean)) continue;
    tabs.push({ name: clean, source: String(f.source ?? '') });
  }

  const monitorSpeed = cfg.monitor_speed ?? cfg.monitor_baud ?? null;
  const uploadSpeed = cfg.upload_speed ?? null;

  return {
    env: envName,
    fqbn,
    framework,
    rawFramework,
    optionTokens,
    boardOptions,
    libNames,
    libSpecs,
    extraScripts,
    tabs,
    filesystem: {
      type: fsType,
      scheme: boardOptions.PartitionScheme ?? 'default',
      partitions: customPartitions,
      dataFiles,
    },
    monitorSpeed: monitorSpeed ? Number(monitorSpeed) : null,
    uploadSpeed: uploadSpeed ? Number(uploadSpeed) : null,
    warnings,
  };
}
