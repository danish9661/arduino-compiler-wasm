// Browser-side loader and cache for the AVR GCC-WASM toolchain bundle.
//
// Supports two sources:
//   1. Single SHA-256-pinned `.tar.gz` streamed through the Cloudflare Worker
//      CORS proxy (works on GitHub Pages, local dev, and any other origin like
//      an emulator project — 1 request per new visitor, cached in Cache API).
//   2. Unpacked local directory served same-origin at `/toolchain/gcc-avr`
//      (used when `GCC_AVR_DIR` is set on `web/dev-server.mjs`).
//
// Reuses compiled WebAssembly.Module instances while `createToolchain` spawns
// a fresh Emscripten instance per tool invocation.

import { openCachedBundleZip } from './bundle-manager.js';

export const GCC_WASM_RELEASE_TAG = 'gcc-wasm-v1';
export const GCC_WASM_PROXY_BASE =
  `https://arduino-wasm-proxy.muhd-danish9661.workers.dev/${GCC_WASM_RELEASE_TAG}`;

export const GCC_WASM_TOOLCHAINS = {
  avr: {
    prefix: 'avr',
    url: 'https://arduino-wasm-proxy.muhd-danish9661.workers.dev/gh/repath-sim/avr-toolchain-wasm/v1.1.0/avr-toolchain-wasm-1.1.0.tar.gz',
    sha256: 'f8112d1843977ec06b4e5eb59762cd61d703a3036a11684386e75afcbda4961a',
    verifiedExact: true,
    boards: 4,
  },
  renesas: {
    prefix: 'arm-none-eabi',
    url: `${GCC_WASM_PROXY_BASE}/renesas-gcc-wasm-7.2.0.tar.gz`,
    verifiedExact: true,
    boards: 2,
  },
  stm32: {
    prefix: 'arm-none-eabi',
    url: `${GCC_WASM_PROXY_BASE}/stm32-gcc-wasm-14.2.0.tar.gz`,
    verifiedExact: true,
    boards: 51,
  },
  'rp2040-arm': {
    prefix: 'arm-none-eabi',
    url: `${GCC_WASM_PROXY_BASE}/rp2040-gcc-wasm-16.1.0.tar.gz`,
    verifiedExact: true,
    boards: 4,
  },
  'rp2350-riscv': {
    prefix: 'riscv32-unknown-elf',
    url: `${GCC_WASM_PROXY_BASE}/rp2350-riscv-gcc-wasm-16.1.0.tar.gz`,
    verifiedExact: true,
    boards: 1,
  },
  'esp32-xtensa-classic': {
    prefix: 'xtensa-esp32-elf',
    url: `${GCC_WASM_PROXY_BASE}/xtensa-esp32-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz`,
    verifiedExact: false,
    boards: 1,
  },
  'esp32-xtensa-s3': {
    prefix: 'xtensa-esp32s3-elf',
    url: `${GCC_WASM_PROXY_BASE}/xtensa-esp32s3-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz`,
    verifiedExact: false,
    boards: 1,
  },
  'esp32-rv32': {
    prefix: 'riscv32-esp-elf',
    url: `${GCC_WASM_PROXY_BASE}/riscv32-esp-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz`,
    verifiedExact: false,
    boards: 5,
  },
  'esp32-s31': {
    prefix: 'riscv32-esp-elf',
    url: `${GCC_WASM_PROXY_BASE}/riscv32-esp-elf-gcc-wasm-esp-15.3.0_20261030.tar.gz`,
    verifiedExact: false,
    boards: 1,
  },
};

export const AVR_GCC_ARCHIVE_URL =
  'https://arduino-wasm-proxy.muhd-danish9661.workers.dev/gh/repath-sim/avr-toolchain-wasm/v1.1.0/avr-toolchain-wasm-1.1.0.tar.gz';
export const AVR_GCC_ARCHIVE_SHA256 =
  'f8112d1843977ec06b4e5eb59762cd61d703a3036a11684386e75afcbda4961a';
export const AVR_GCC_ARCHIVE_PREFIX = 'avr-toolchain-wasm-1.1.0/';
const CACHE_NAME = 'gcc-wasm-v1';

export const AVR_GCC_BOARDS = {
  'arduino:avr:uno': undefined,
  'arduino:avr:nano:cpu=atmega328old': {
    mcu: 'atmega328p',
    fCpu: '16000000L',
    board: 'AVR_NANO',
    variant: 'eightanaloginputs',
  },
  'arduino:avr:mega:cpu=atmega2560': {
    mcu: 'atmega2560',
    fCpu: '16000000L',
    board: 'AVR_MEGA2560',
    variant: 'mega',
  },
  'arduino:avr:leonardo': {
    mcu: 'atmega32u4',
    fCpu: '16000000L',
    board: 'AVR_LEONARDO',
    variant: 'leonardo',
    extraFlags: [
      '-DUSB_VID=0x2341',
      '-DUSB_PID=0x8036',
      '-DUSB_MANUFACTURER="Unknown"',
      '-DUSB_PRODUCT="Arduino Leonardo"',
    ],
  },
};

export function isAvrGccSupported(fqbn) {
  return Object.prototype.hasOwnProperty.call(AVR_GCC_BOARDS, fqbn);
}

let cached = null;
const dec = new TextDecoder();

async function sha256Hex(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

function patchArduinoMjs(src) {
  return src.replace(
    "'-DARDUINO_ARCH_AVR'\n\t];",
    "'-DARDUINO_ARCH_AVR',\n\t\t...(board.extraFlags || [])\n\t];",
  );
}

async function importFromSource(src) {
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  try {
    return await import(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function parseTar(tarBytes) {
  const files = new Map();
  let off = 0;
  let pendingLongName = null;
  while (off + 512 <= tarBytes.length) {
    const hdr = tarBytes.subarray(off, off + 512);
    let zero = true;
    for (let i = 0; i < 512; i++) {
      if (hdr[i] !== 0) { zero = false; break; }
    }
    if (zero) break;
    const rawName = dec.decode(hdr.subarray(0, 100)).replace(/\0.*$/, '');
    const rawPrefix = dec.decode(hdr.subarray(345, 500)).replace(/\0.*$/, '');
    const sizeStr = dec.decode(hdr.subarray(124, 136)).replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr || '0', 8) || 0;
    const typeFlag = hdr[156];
    off += 512;
    const body = tarBytes.subarray(off, off + size);
    off += Math.ceil(size / 512) * 512;
    // 'L' (76) = GNU tar LongLink filename for next entry (e.g. deep STM32 multilib headers)
    if (typeFlag === 76) {
      pendingLongName = dec.decode(body).replace(/\0.*$/, '');
      continue;
    }
    const name = pendingLongName || (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    pendingLongName = null;
    // '0' or '\0' = regular file
    if ((typeFlag === 48 || typeFlag === 0) && name) {
      files.set(name, body);
    }
  }
  return files;
}

async function fetchArchiveWithCache(url, expectedSha256, onProgress) {
  let cache = null;
  try {
    if (typeof caches !== 'undefined') cache = await caches.open(CACHE_NAME);
  } catch {}

  if (cache) {
    const hit = await cache.match(url);
    if (hit) {
      onProgress('download', 'Loading AVR GCC-WASM from browser cache…', 12);
      const buf = new Uint8Array(await hit.arrayBuffer());
      const got = await sha256Hex(buf);
      if (got === expectedSha256) return buf;
    }
  }

  onProgress('download', 'Downloading AVR GCC-WASM (14.3 MB)…', 8);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  onProgress('verify', 'Verifying SHA-256 of AVR GCC-WASM archive…', 25);
  const got = await sha256Hex(buf);
  if (expectedSha256 && got !== expectedSha256) {
    throw new Error(`E_SHA_MISMATCH: expected ${expectedSha256}, got ${got}`);
  }
  if (cache) {
    try {
      await cache.put(url, new Response(buf, {
        headers: { 'Content-Type': 'application/gzip' },
      }));
    } catch {}
  }
  return buf;
}

async function gunzip(gzBytes) {
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([gzBytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function loadFromArchive(archiveUrl, expectedSha256, onProgress) {
  let gzBytes = null;
  try {
    const bundle = await openCachedBundleZip('gcc', 'avr');
    const embedded = bundle?.getBytes('avr-toolchain-wasm-1.1.0.tar.gz');
    if (embedded) {
      onProgress('verify', 'Loaded AVR GCC-WASM from verified local bundle ZIP…', 25);
      const got = await sha256Hex(embedded);
      if (!expectedSha256 || got === expectedSha256) {
        gzBytes = embedded;
      }
    }
  } catch {
    // Fall back to direct Worker archive fetch if no bundle ZIP is cached.
  }
  if (!gzBytes) {
    gzBytes = await fetchArchiveWithCache(archiveUrl, expectedSha256, onProgress);
  }
  onProgress('unpack', 'Unpacking AVR GCC-WASM archive…', 32);
  const tarBytes = await gunzip(gzBytes);
  const rawFiles = parseTar(tarBytes);

  const files = new Map();
  for (const [k, v] of rawFiles) {
    const norm = k.startsWith(AVR_GCC_ARCHIVE_PREFIX)
      ? k.slice(AVR_GCC_ARCHIVE_PREFIX.length)
      : k;
    files.set(norm, v);
  }

  const getText = (p) => {
    const b = files.get(p);
    if (!b) throw new Error(`Missing ${p} in AVR GCC-WASM archive`);
    return dec.decode(b);
  };
  const getBytes = (p) => {
    const b = files.get(p);
    if (!b) throw new Error(`Missing ${p} in AVR GCC-WASM archive`);
    return b;
  };

  const [{ createToolchain, PREFIX, TOOLS }, { readTar }, arduinoMod] = await Promise.all([
    importFromSource(getText('runtime/toolchain.mjs')),
    importFromSource(getText('runtime/tar.mjs')),
    importFromSource(patchArduinoMjs(getText('runtime/arduino.mjs'))),
  ]);

  onProgress('tools', `Compiling ${TOOLS.length} AVR GCC-WASM tool modules…`, 40);
  const tools = {};
  let done = 0;
  await Promise.all(TOOLS.map(async (name) => {
    const [mod, module] = await Promise.all([
      importFromSource(getText(`tools/${name}.mjs`)),
      WebAssembly.compile(getBytes(`tools/${name}.wasm`)),
    ]);
    tools[name] = { factory: mod.default, module };
    done++;
    onProgress('tools', `Compiled ${name}.wasm (${done}/${TOOLS.length})`, 40 + Math.round((done / TOOLS.length) * 40));
  }));

  const install = new Map([
    ...readTar(getBytes('install.tar'), PREFIX),
    ...readTar(getBytes('install-atmega2560.tar'), PREFIX),
  ]);
  const arduino = new Map([
    ...readTar(getBytes('arduino.tar'), arduinoMod.ARDUINO_ROOT),
    ...readTar(getBytes('arduino-atmega2560.tar'), arduinoMod.ARDUINO_ROOT),
  ]);

  const tc = createToolchain({ tools, install });
  return {
    key: archiveUrl,
    tc,
    arduino,
    buildSketch: arduinoMod.buildSketch,
    ARDUINO_ROOT: arduinoMod.ARDUINO_ROOT,
    MEGA: arduinoMod.MEGA,
    coreCache: new Map(),
  };
}

async function loadFromLocal(baseUrl, onProgress) {
  const base = baseUrl.replace(/\/+$/, '');
  onProgress('runtime', 'Loading AVR GCC-WASM runtime…', 5);
  const [{ createToolchain, PREFIX, TOOLS }, { readTar }] = await Promise.all([
    import(`${base}/runtime/toolchain.mjs`),
    import(`${base}/runtime/tar.mjs`),
  ]);

  const origArduinoSrc = await fetchText(`${base}/runtime/arduino.mjs`);
  const arduinoMod = await importFromSource(patchArduinoMjs(origArduinoSrc));

  onProgress('tools', `Compiling ${TOOLS.length} AVR GCC-WASM tool modules…`, 15);
  const tools = {};
  let done = 0;
  await Promise.all(TOOLS.map(async (name) => {
    const [mod, wasmBuf] = await Promise.all([
      import(`${base}/tools/${name}.mjs`),
      fetchBytes(`${base}/tools/${name}.wasm`),
    ]);
    const module = await WebAssembly.compile(wasmBuf);
    tools[name] = { factory: mod.default, module };
    done++;
    onProgress('tools', `Compiled ${name}.wasm (${done}/${TOOLS.length})`, 15 + Math.round((done / TOOLS.length) * 45));
  }));

  onProgress('sysroot', 'Fetching AVR GCC sysroot & Arduino core archives…', 65);
  const [installTar, installMegaTar, arduinoTar, arduinoMegaTar] = await Promise.all([
    fetchBytes(`${base}/install.tar`),
    fetchBytes(`${base}/install-atmega2560.tar`),
    fetchBytes(`${base}/arduino.tar`),
    fetchBytes(`${base}/arduino-atmega2560.tar`),
  ]);

  const install = new Map([
    ...readTar(installTar, PREFIX),
    ...readTar(installMegaTar, PREFIX),
  ]);
  const arduino = new Map([
    ...readTar(arduinoTar, arduinoMod.ARDUINO_ROOT),
    ...readTar(arduinoMegaTar, arduinoMod.ARDUINO_ROOT),
  ]);

  const tc = createToolchain({ tools, install });
  return {
    key: base,
    tc,
    arduino,
    buildSketch: arduinoMod.buildSketch,
    ARDUINO_ROOT: arduinoMod.ARDUINO_ROOT,
    MEGA: arduinoMod.MEGA,
    coreCache: new Map(),
  };
}

export async function loadAvrGccToolchain(opts = {}, onProgress = () => {}) {
  const options = typeof opts === 'string' ? { baseUrl: opts } : (opts || {});
  const archiveUrl = options.archiveUrl || AVR_GCC_ARCHIVE_URL;
  const key = options.baseUrl ? options.baseUrl.replace(/\/+$/, '') : archiveUrl;
  if (cached && cached.key === key) return cached;

  cached = options.baseUrl
    ? await loadFromLocal(options.baseUrl, onProgress)
    : await loadFromArchive(archiveUrl, options.sha256 ?? AVR_GCC_ARCHIVE_SHA256, onProgress);
  onProgress('ready', 'AVR GCC-WASM ready', 82);
  return cached;
}

const _genericCache = new Map();

/**
 * Lazy-load any non-AVR GCC-WASM tool bundle (`renesas`, `stm32`, `rp2040-arm`,
 * `rp2350-riscv`, `esp32-xtensa-classic`, `esp32-xtensa-s3`, `esp32-rv32`,
 * `esp32-s31`) from the live Cloudflare Worker proxy and compile all `tools/*.wasm`.
 */
export async function loadGccToolchainArchive(key, opts = {}, onProgress = () => {}) {
  const spec = GCC_WASM_TOOLCHAINS[key];
  if (!spec) throw new Error(`Unknown GCC-WASM toolchain key: ${key}`);
  const archiveUrl = opts.archiveUrl || spec.url;
  const cacheKey = opts.archiveBytes ? `bundle:${key}` : archiveUrl;
  if (_genericCache.has(cacheKey)) return _genericCache.get(cacheKey);

  const gzBytes = opts.archiveBytes
    ? (opts.archiveBytes instanceof Uint8Array ? opts.archiveBytes : new Uint8Array(opts.archiveBytes))
    : await fetchArchiveWithCache(archiveUrl, opts.sha256 ?? spec.sha256 ?? null, onProgress);
  onProgress('unpack', `Unpacking ${key} GCC-WASM archive…`, 35);
  const tarBytes = await gunzip(gzBytes);
  const rawFiles = parseTar(tarBytes);

  const toolNames = [];
  for (const k of rawFiles.keys()) {
    const m = /^(?:\.\/)?tools\/([^/]+)\.wasm$/.exec(k);
    if (m) toolNames.push(m[1]);
  }
  toolNames.sort();
  if (!toolNames.length) throw new Error(`No tools/*.wasm found in ${key} archive`);

  onProgress('tools', `Compiling ${toolNames.length} ${key} WASM tools…`, 45);
  const tools = {};
  let done = 0;
  await Promise.all(toolNames.map(async (name) => {
    const mjsBytes = rawFiles.get(`tools/${name}.mjs`) || rawFiles.get(`./tools/${name}.mjs`);
    const wasmBytes = rawFiles.get(`tools/${name}.wasm`) || rawFiles.get(`./tools/${name}.wasm`);
    if (!mjsBytes || !wasmBytes) throw new Error(`Missing ${name}.mjs/.wasm in ${key} archive`);
    const [mod, module] = await Promise.all([
      importFromSource(dec.decode(mjsBytes)),
      WebAssembly.compile(wasmBytes),
    ]);
    tools[name] = { factory: mod.default, module };
    done++;
    onProgress('tools', `Compiled ${name}.wasm (${done}/${toolNames.length})`, 45 + Math.round((done / toolNames.length) * 50));
  }));

  const handle = { key, prefix: spec.prefix, tools, toolNames };
  _genericCache.set(cacheKey, handle);
  onProgress('ready', `${key} GCC-WASM ready`, 100);
  return handle;
}

/**
 * Run a single Emscripten-compiled GCC/binutils tool (`cc1plus`, `<prefix>-as`,
 * `<prefix>-ld`, `<prefix>-objcopy`, etc.) in an isolated browser MEMFS instance.
 */
export async function runGccTool(toolchain, toolName, argv, files = new Map(), outPaths = []) {
  const tool = toolchain?.tools?.[toolName];
  if (!tool) throw new Error(`Tool '${toolName}' not found in ${toolchain?.key} (have: ${toolchain?.toolNames?.join(', ')})`);
  let stdout = '';
  let stderr = '';
  const inst = await tool.factory({
    noInitialRun: true,
    noExitRuntime: false,
    print: (s) => { stdout += `${s}\n`; },
    printErr: (s) => { stderr += `${s}\n`; },
    instantiateWasm: (imports, ok) => {
      WebAssembly.instantiate(tool.module, imports).then((i) => ok(i, tool.module));
      return {};
    },
    preRun: [(m) => {
      const made = new Set(['/']);
      const mkdirp = (dir) => {
        if (!dir || made.has(dir)) return;
        let cur = '';
        for (const p of dir.split('/').filter(Boolean)) {
          cur += `/${p}`;
          if (!made.has(cur)) {
            try { m.FS.mkdir(cur); } catch {}
            made.add(cur);
          }
        }
      };
      for (const [p, buf] of files) {
        mkdirp(p.slice(0, p.lastIndexOf('/')) || '/');
        m.FS.writeFile(p, buf instanceof Uint8Array ? buf : new TextEncoder().encode(String(buf)));
      }
      for (const p of outPaths) mkdirp(p.slice(0, p.lastIndexOf('/')) || '/');
      if (m.ENV) {
        m.ENV.SOURCE_DATE_EPOCH = '0';
        delete m.ENV.XTENSA_GNU_CONFIG;
      }
    }],
  });
  let status = 0;
  try {
    // Emscripten's callMain mutates argv via unshift(thisProgram); pass a clean copy.
    const cleanArgv = argv.filter((tok, idx) => !(idx === 0 && tok === './this.program'));
    status = inst.callMain(cleanArgv);
  } catch (e) {
    if (typeof e?.status === 'number') status = e.status;
    else throw e;
  }
  const outputs = new Map();
  for (const p of outPaths) {
    try { outputs.set(p, inst.FS.readFile(p)); } catch {}
  }
  return { status, stdout, stderr, outputs };
}

/**
 * Unpack a `sysroot.tar` (or `.tar.gz`) produced by
 * `scripts/verify-gcc-wasm.mjs --export-browser-plan` into a VFS Map
 * keyed by `/vfs/...` paths ready for cc1plus/ld MEMFS mounting.
 */
export async function unpackSysrootArchive(bytes, { gzip = false, expectedSha256 = null } = {}) {
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const tarBytes = gzip ? await gunzip(raw) : raw;
  if (expectedSha256) {
    const exp = expectedSha256.toLowerCase();
    const gotTar = await sha256Hex(tarBytes);
    const gotRaw = gzip && gotTar !== exp ? await sha256Hex(raw) : gotTar;
    if (gotTar !== exp && gotRaw !== exp) {
      throw new Error(`E_SYSROOT_SHA_MISMATCH: expected ${exp.slice(0, 12)}…, got ${gotTar.slice(0, 12)}…`);
    }
  }
  const parsed = parseTar(tarBytes);
  const vfs = new Map();
  for (const [k, v] of parsed) {
    vfs.set(k.startsWith('/') ? k : `/${k}`, v);
  }
  return vfs;
}

/**
 * Replay a recorded non-AVR board build plan (`plan.json` + `sysroot.tar` Map)
 * completely in browser MEMFS: cc1plus -> as -> ld -> objcopy.
 */
export async function buildNonAvrGccSketch(toolchain, plan, sysrootFiles, sketchSrc, onProgress = () => {}) {
  if (!plan?.cc1Argv || !plan?.asArgv || !plan?.ldArgv) {
    throw new Error('buildNonAvrGccSketch requires plan.json with cc1Argv, asArgv, and ldArgv');
  }
  const prefix = plan.wasmPrefix || plan.prefix || toolchain.prefix;
  const cc1Files = new Map(sysrootFiles);
  cc1Files.set('/out/sketch.cpp', sketchSrc);

  onProgress('cc1plus', `Compiling ${plan.fqbn} with cc1plus.wasm…`, 25);
  const cRes = await runGccTool(toolchain, 'cc1plus', plan.cc1Argv, cc1Files, ['/out/sketch.s']);
  cc1Files.clear(); // Drop duplicate sysroot references promptly to reduce peak RAM.
  const asmBytes = cRes.outputs.get('/out/sketch.s');
  if (cRes.status !== 0 || !asmBytes) {
    return { ok: false, step: 'cc1plus', stderr: cRes.stderr, stdout: cRes.stdout };
  }

  onProgress('as', `Assembling ${plan.fqbn} with ${prefix}-as.wasm…`, 50);
  let aRes = await runGccTool(
    toolchain, `${prefix}-as`, plan.asArgv,
    new Map([['/out/sketch.s', asmBytes]]), ['/out/sketch.o'],
  );
  let objBytes = aRes.outputs.get('/out/sketch.o');
  if ((aRes.status !== 0 || !objBytes) && /\.uleb128 only supports constant or subtract expressions/i.test(aRes.stderr || '')) {
    const noDebugArgv = plan.cc1Argv.filter((tok) => !/^-g(?:dwarf.*|\d+)?$/.test(tok));
    noDebugArgv.push('-g0');
    const retryFiles = new Map(sysrootFiles);
    retryFiles.set('/out/sketch.cpp', sketchSrc);
    const cRetry = await runGccTool(toolchain, 'cc1plus', noDebugArgv, retryFiles, ['/out/sketch.s']);
    retryFiles.clear();
    const asmRetry = cRetry.outputs.get('/out/sketch.s');
    if (cRetry.status === 0 && asmRetry) {
      aRes = await runGccTool(
        toolchain, `${prefix}-as`, plan.asArgv,
        new Map([['/out/sketch.s', asmRetry]]), ['/out/sketch.o'],
      );
      objBytes = aRes.outputs.get('/out/sketch.o');
    }
  }
  if (aRes.status !== 0 || !objBytes) {
    return { ok: false, step: 'as', stderr: aRes.stderr, stdout: aRes.stdout };
  }

  onProgress('ld', `Linking ${plan.fqbn} with ${prefix}-ld.wasm…`, 75);
  const ldFiles = new Map(sysrootFiles);
  ldFiles.set('/out/sketch.o', objBytes);
  const ldRes = await runGccTool(toolchain, `${prefix}-ld`, plan.ldArgv, ldFiles, ['/out/sketch.elf']);
  ldFiles.clear(); // Release linker MEMFS staging map immediately after link.
  const elfBytes = ldRes.outputs.get('/out/sketch.elf');
  if (ldRes.status !== 0 || !elfBytes) {
    return { ok: false, step: 'ld', stderr: ldRes.stderr, stdout: ldRes.stdout };
  }

  if (plan.needsEsptool || !plan.ocArgv) {
    onProgress('done', `Linked ${plan.fqbn} ELF (${elfBytes.length} B)`, 100);
    return { ok: true, fqbn: plan.fqbn, elf: elfBytes, bin: null, ext: 'elf' };
  }

  onProgress('objcopy', `Packaging ${plan.fqbn} .${plan.ext || 'bin'}…`, 90);
  const outPath = `/out/sketch.${plan.ext || 'bin'}`;
  const ocRes = await runGccTool(
    toolchain, `${prefix}-objcopy`, plan.ocArgv,
    new Map([['/out/sketch.elf', elfBytes]]), [outPath],
  );
  const binBytes = ocRes.outputs.get(outPath);
  if (ocRes.status !== 0 || !binBytes) {
    return { ok: false, step: 'objcopy', stderr: ocRes.stderr, stdout: ocRes.stdout };
  }
  onProgress('done', `Built ${plan.fqbn} .${plan.ext || 'bin'} (${binBytes.length} B)`, 100);
  return { ok: true, fqbn: plan.fqbn, elf: elfBytes, bin: binBytes, ext: plan.ext || 'bin' };
}
