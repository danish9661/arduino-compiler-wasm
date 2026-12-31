/**
 * Lightweight `#include` scanner that suggests matching libraries from the
 * board's packed catalog (196+ non-builtin libraries) and tells users to
 * upload a library `.zip` for unknown third-party headers.
 */

const INCLUDE_RE = /^\s*#\s*include\s*([<"])([^>"]+)[>"]/gm;

const STD_HEADERS = new Set([
  'arduino.h', 'stdint.h', 'stddef.h', 'stdbool.h', 'stdio.h', 'stdlib.h',
  'string.h', 'strings.h', 'math.h', 'float.h', 'limits.h', 'ctype.h',
  'errno.h', 'assert.h', 'stdarg.h', 'inttypes.h', 'time.h', 'signal.h',
  'pgmspace.h', 'pins_arduino.h', 'variant.h', 'wiring_private.h',
  'avr/io.h', 'avr/interrupt.h', 'avr/pgmspace.h', 'avr/sleep.h', 'avr/wdt.h',
  'freertos/freertos.h', 'freertos/task.h', 'freertos/queue.h', 'freertos/semphr.h',
  'pico/stdlib.h', 'hardware/gpio.h', 'hardware/i2c.h', 'hardware/spi.h',
  'cstdint', 'cstddef', 'cstdio', 'cstdlib', 'cstring', 'cmath', 'algorithm',
  'array', 'vector', 'string', 'memory', 'functional', 'type_traits',
]);

function normHeader(h) {
  return String(h ?? '').trim().replace(/^\/+/, '').toLowerCase();
}

function normLibStem(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Scan sources and return `{ suggested: Array<{header, row}>, unknown: string[] }`.
 */
export function detectMissingLibraries({
  sources = [],
  libraryRows = [],
  selectedKeys = new Set(),
  localTabNames = new Set(),
  uploadedHeaders = new Set(),
  keyOf = (r) => `${r.name}@${r.version}`,
}) {
  const seen = new Set();
  const includes = [];
  for (const raw of sources) {
    const text = String(raw ?? '');
    INCLUDE_RE.lastIndex = 0;
    let m;
    while ((m = INCLUDE_RE.exec(text)) !== null) {
      const kind = m[1];
      const hdr = m[2].trim();
      const norm = normHeader(hdr);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      includes.push({ hdr, norm, isAngle: kind === '<' });
    }
  }

  const localLower = new Set([...localTabNames].map((n) => normHeader(n.split('/').pop())));
  const uploadedLower = new Set([...uploadedHeaders].map((n) => normHeader(n.split('/').pop())));

  // Index packed non-builtin rows by canaryHeader, headers[], and normalized stem.
  const byHeader = new Map();
  const byStem = new Map();
  for (const r of libraryRows) {
    if (!r || r.builtin) continue;
    if (r.availability && r.availability !== 'packed') continue;
    const candidates = [
      ...(r.canaryHeader ? [r.canaryHeader] : []),
      ...(Array.isArray(r.headers) ? r.headers : []),
    ];
    for (const c of candidates) {
      const nh = normHeader(c);
      if (nh && !byHeader.has(nh)) byHeader.set(nh, r);
      const base = nh.split('/').pop();
      if (base && !byHeader.has(base)) byHeader.set(base, r);
    }
    const stem = normLibStem(r.name);
    if (stem && !byStem.has(stem)) byStem.set(stem, r);
  }

  // Also collect built-in headers so we never warn about Wire/SPI/EEPROM/SoftwareSerial.
  const builtinHeaders = new Set();
  for (const r of libraryRows) {
    if (!r?.builtin) continue;
    for (const c of [...(r.canaryHeader ? [r.canaryHeader] : []), ...(Array.isArray(r.headers) ? r.headers : [])]) {
      builtinHeaders.add(normHeader(c));
      builtinHeaders.add(normHeader(c).split('/').pop());
    }
    builtinHeaders.add(`${normLibStem(r.name)}.h`);
  }

  const suggested = [];
  const suggestedKeys = new Set();
  const unknown = [];

  for (const { hdr, norm, isAngle } of includes) {
    const base = norm.split('/').pop();
    if (STD_HEADERS.has(norm) || norm.startsWith('zephyr/') || builtinHeaders.has(norm) || builtinHeaders.has(base)) continue;
    if (localLower.has(base) || uploadedLower.has(base)) continue;
    // Skip relative quoted includes like "my_helper.h" unless they match a catalog library.
    const stem = normLibStem(base.replace(/\.(h|hpp)$/i, ''));
    const match = byHeader.get(norm) ?? byHeader.get(base) ?? byStem.get(stem) ?? null;
    if (match) {
      const k = keyOf(match);
      if (selectedKeys.has(k) || suggestedKeys.has(k)) continue;
      suggestedKeys.add(k);
      suggested.push({ header: hdr, row: match });
    } else if (isAngle && /\.(h|hpp)$/i.test(base)) {
      unknown.push(hdr);
    }
  }

  return { suggested, unknown };
}
