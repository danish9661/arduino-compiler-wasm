// Deterministic ZIP fixtures built from the INSTALLED, UNMODIFIED AVR core.
// No upstream source is edited: files are read byte-for-byte and zipped.
// fflate zipSync with a fixed mtime gives reproducible archive hashes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';

const CORE = '/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8';
const AVRINC = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7/avr/include';
const MTIME = new Date('2020-01-01T00:00:00Z');
const OPTS = { level: 6, mtime: MTIME };

export const FIXTURE_SOURCE = Object.freeze({ core: CORE, avrInclude: AVRINC, library: 'SoftwareSerial@1.0' });

function readTree(dir, prefix, files, filter = () => true) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) readTree(full, `${prefix}/${e.name}`, files, filter);
    else if (e.isFile() && filter(e.name, full)) files[`${prefix}/${e.name}`] = new Uint8Array(fs.readFileSync(full));
  }
}

/** Patches one central-directory external-attributes field (12-bit Unix mode). */
function setUnixMode(zipBytes, rawName, mode) {
  const b = zipBytes;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('fixture ZIP has no EOCD');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  for (let i = 0; i < count; i++) {
    const fnLen = dv.getUint16(off + 28, true);
    const name = new TextDecoder().decode(b.subarray(off + 46, off + 46 + fnLen));
    if (name === rawName) { dv.setUint32(off + 38, (mode << 16) >>> 0, true); return zipBytes; }
    off += 46 + fnLen + dv.getUint16(off + 30, true) + dv.getUint16(off + 32, true);
  }
  throw new Error(`fixture entry not found: ${rawName}`);
}

function ordered(obj) {
  const out = {};
  for (const k of Object.keys(obj).sort()) out[k] = obj[k];
  return out;
}

/** The real, unmodified SoftwareSerial library + AVR core/avr-libc headers. */
export function buildValidZip() {
  const f = {};
  const lib = path.join(CORE, 'libraries/SoftwareSerial');
  readTree(lib, 'SoftwareSerial', f);
  // Header trees are mounted under /usr/include by the UI. They are the
  // installed core/libc bytes; nothing is rewritten.
  readTree(path.join(CORE, 'cores/arduino'), 'SoftwareSerial/include', f, n => n.endsWith('.h'));
  readTree(path.join(CORE, 'variants/standard'), 'SoftwareSerial/include', f, n => n.endsWith('.h'));
  readTree(AVRINC, 'SoftwareSerial/include', f);
  return ordered(f);
}

/** Deterministic ZIP bytes + hash for a file map. */
export function zip(files) {
  const bytes = new Uint8Array(zipSync(ordered(files), OPTS));
  return { bytes, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

/**
 * Deterministic fixture with an invalid UTF-8 byte in a central-directory
 * entry name while the UTF-8 flag is set. The strict reader must refuse it
 * with E_ZIP_BAD_ENTRY rather than leaking TextDecoder's TypeError.
 */
export function makeBadUtf8Fixture() {
  const { bytes } = zip({ 'MyLib/library.properties': strToU8('name=MyLib\nversion=1.0\n') });
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('fixture ZIP has no EOCD');
  let off = dv.getUint32(eocd + 16, true);
  const name = 'MyLib/library.properties';
  const found = new TextDecoder().decode(bytes.subarray(off + 46, off + 46 + dv.getUint16(off + 28, true)));
  if (found !== name) throw new Error(`fixture entry not found: ${found}`);
  dv.setUint16(off + 8, dv.getUint16(off + 8, true) | 0x800, true); // UTF-8 flag
  bytes[off + 46 + 5] = 0xff; // corrupt one byte of "MyLib"
  return { bytes, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

export function makeFixtures() {
  const base = buildValidZip();
  const validFiles = { ...base };

  const traversalFiles = { ...base };
  traversalFiles['SoftwareSerial/../../escape.cpp'] = strToU8('int escaped = 1;\n');
  const absoluteFiles = { ...base };
  absoluteFiles['/tmp/absolute-escape.cpp'] = strToU8('int absolute = 1;\n');

  const symlinkZip = zip(base);
  setUnixMode(symlinkZip.bytes, 'SoftwareSerial/src/SoftwareSerial.h', 0o120777);
  const symlink = {
    bytes: symlinkZip.bytes,
    sha256: crypto.createHash('sha256').update(symlinkZip.bytes).digest('hex'),
  };

  return {
    valid: { ...zip(validFiles), fileCount: Object.keys(validFiles).length },
    traversal: zip(traversalFiles),
    absolute: zip(absoluteFiles),
    symlink,
    wrongHash: '0'.repeat(64), // manifest expects this; valid ZIP actually hashes to valid.sha256
    tu: '/lib/SoftwareSerial/src/SoftwareSerial.cpp',
    objectPath: '/build/SoftwareSerial.o',
    argv: [
      '-target', 'avr', '-mmcu=atmega328p', '-std=gnu++11', '-Os',
      '-fno-exceptions', '-fno-rtti',
      '-DF_CPU=16000000UL', '-D__AVR_ATmega328P__',
      '-DARDUINO=10819', '-DARDUINO_AVR_UNO', '-DARDUINO_ARCH_AVR',
      '-I/lib/SoftwareSerial/src', '-c', '/lib/SoftwareSerial/src/SoftwareSerial.cpp',
      '-o', '/build/SoftwareSerial.o',
    ],
  };
}

/** VFS paths for every file returned by resolveZipLibrary(). */
export function vfsFiles(resolution) {
  const out = [];
  for (const f of resolution.files) {
    out.push({ path: `/lib/SoftwareSerial/${f.name}`, bytes: f.bytes });
    const m = /^include\/(.*)$/.exec(f.name);
    if (m) out.push({ path: `/usr/include/${m[1]}`, bytes: f.bytes });
  }
  return out;
}
