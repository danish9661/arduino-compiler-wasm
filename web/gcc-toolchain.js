// Browser-side loader and cache for the AVR GCC-WASM toolchain bundle.
//
// Expects the unpacked `avr-toolchain-wasm-1.1.0` bundle served same-origin
// under `baseUrl` (default `/toolchain/gcc-avr`). Compiles each `.wasm` module
// once and caches the `install` / `arduino` tar maps in worker memory so
// subsequent builds reuse the compiled modules with fresh Emscripten instances.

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

export async function loadAvrGccToolchain(baseUrl = '/toolchain/gcc-avr', onProgress = () => {}) {
  const base = baseUrl.replace(/\/+$/, '');
  if (cached && cached.base === base) return cached;

  onProgress('runtime', 'Loading AVR GCC-WASM runtime…', 5);
  const [{ createToolchain, PREFIX, TOOLS }, { readTar }] = await Promise.all([
    import(`${base}/runtime/toolchain.mjs`),
    import(`${base}/runtime/tar.mjs`),
  ]);

  // Patch runtime/arduino.mjs in memory to forward board.extraFlags (needed for Leonardo).
  const origArduinoSrc = await fetchText(`${base}/runtime/arduino.mjs`);
  const patchedArduinoSrc = origArduinoSrc.replace(
    "'-DARDUINO_ARCH_AVR'\n\t];",
    "'-DARDUINO_ARCH_AVR',\n\t\t...(board.extraFlags || [])\n\t];",
  );
  const arduinoBlobUrl = URL.createObjectURL(new Blob([patchedArduinoSrc], { type: 'text/javascript' }));
  let arduinoMod;
  try {
    arduinoMod = await import(arduinoBlobUrl);
  } finally {
    URL.revokeObjectURL(arduinoBlobUrl);
  }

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
  cached = {
    base,
    tc,
    arduino,
    buildSketch: arduinoMod.buildSketch,
    ARDUINO_ROOT: arduinoMod.ARDUINO_ROOT,
    MEGA: arduinoMod.MEGA,
    coreCache: new Map(),
  };
  onProgress('ready', 'AVR GCC-WASM ready', 80);
  return cached;
}
