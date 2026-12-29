/**
 * Register-level STM32 internal flash programmer over SWD (ST-LINK or J-Link).
 * No flash loader runs on the target MCU: unlocks the flash controller, erases
 * sectors/pages covering the image, writes firmware words, verifies readback,
 * and resets the chip.
 */

const DBGMCU_IDCODE_F4 = 0xe0042000;
const DBGMCU_IDCODE_H7 = 0x5c001000;
const DBGMCU_IDCODE_M0 = 0x40015800;

const DHCSR = 0xe000edf0;
const DHCSR_DBGKEY = 0xa05f0000;
const DHCSR_C_DEBUGEN = 1 << 0;
const DHCSR_C_HALT = 1 << 1;

const AIRCR = 0xe000ed0c;
const AIRCR_VECTKEY = 0x05fa0000;
const AIRCR_SYSRESETREQ = 1 << 2;

const FLASH_KEY1 = 0x45670123;
const FLASH_KEY2 = 0xcdef89ab;

// Family flash register maps (covers common Arduino STM32 families)
export const STM32_FLASH_PROFILES = {
  f1: {
    name: 'STM32F1/F0/F3',
    base: 0x40022000,
    keyr: 0x04, sr: 0x0c, cr: 0x10, ar: 0x14,
    bsyBit: 1 << 0,
    mode: 'page', pageSize: 1024,
    pgBit: 1 << 0, perBit: 1 << 1, strtBit: 1 << 6, lockBit: 1 << 7,
  },
  f4: {
    name: 'STM32F2/F4/F7',
    base: 0x40023c00,
    keyr: 0x04, sr: 0x0c, cr: 0x10,
    bsyBit: 1 << 16,
    mode: 'sector-f4',
    pgBit: 1 << 0, serBit: 1 << 1, strtBit: 1 << 16, lockBit: 1 << 31,
    psizeShift: 8, psize32: 2,
    snbShift: 3,
    sectorSizes: [16, 16, 16, 16, 64, 128, 128, 128, 128, 128, 128, 128].map((kb) => kb * 1024),
  },
  l4: {
    name: 'STM32L4/G4/WB',
    base: 0x40022000,
    keyr: 0x08, sr: 0x10, cr: 0x14,
    bsyBit: 1 << 16,
    mode: 'page-l4', pageSize: 2048,
    pgBit: 1 << 0, perBit: 1 << 1, pnbShift: 3, strtBit: 1 << 16, lockBit: 1 << 31,
  },
};

export const STM32_DEV_ID_TO_FAMILY = new Map([
  [0x410, 'f1'], [0x412, 'f1'], [0x414, 'f1'], [0x418, 'f1'], [0x422, 'f1'], [0x438, 'f1'], [0x440, 'f1'], [0x444, 'f1'], [0x448, 'f1'],
  [0x411, 'f4'], [0x413, 'f4'], [0x419, 'f4'], [0x421, 'f4'], [0x423, 'f4'], [0x431, 'f4'], [0x433, 'f4'], [0x434, 'f4'], [0x441, 'f4'], [0x449, 'f4'], [0x451, 'f4'], [0x452, 'f4'], [0x463, 'f4'],
  [0x415, 'l4'], [0x435, 'l4'], [0x461, 'l4'], [0x462, 'l4'], [0x464, 'l4'], [0x468, 'l4'], [0x469, 'l4'], [0x470, 'l4'], [0x479, 'l4'], [0x495, 'l4'],
]);

export function detectStm32Profile(devId) {
  const fam = STM32_DEV_ID_TO_FAMILY.get(devId & 0xfff);
  return fam ? STM32_FLASH_PROFILES[fam] : null;
}

export async function readStm32DeviceId(probe) {
  for (const addr of [DBGMCU_IDCODE_F4, DBGMCU_IDCODE_M0, DBGMCU_IDCODE_H7]) {
    try {
      const id = await probe.readMem32(addr);
      const devId = id & 0xfff;
      if (devId && devId !== 0xfff) return { raw: id >>> 0, devId, profile: detectStm32Profile(devId) };
    } catch { /* try next DBGMCU base */ }
  }
  return { raw: 0, devId: 0, profile: null };
}

async function waitFlashReady(probe, profile, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const sr = await probe.readMem32(profile.base + profile.sr);
    if ((sr & profile.bsyBit) === 0) return sr;
  }
  throw new Error(`STM32 flash busy timeout (${profile.name})`);
}

async function unlockFlash(probe, profile) {
  const cr = await probe.readMem32(profile.base + profile.cr);
  if ((cr & profile.lockBit) !== 0) {
    await probe.writeMem32(profile.base + profile.keyr, FLASH_KEY1);
    await probe.writeMem32(profile.base + profile.keyr, FLASH_KEY2);
  }
}

async function lockFlash(probe, profile) {
  const cr = await probe.readMem32(profile.base + profile.cr);
  await probe.writeMem32(profile.base + profile.cr, cr | profile.lockBit);
}

function f4SectorsForRange(profile, flashBase, startAddr, length) {
  const sectors = [];
  let cursor = flashBase;
  const end = startAddr + length;
  for (let i = 0; i < profile.sectorSizes.length; i++) {
    const size = profile.sectorSizes[i];
    if (cursor + size > startAddr && cursor < end) sectors.push(i);
    cursor += size;
  }
  return sectors;
}

export async function flashStm32Binary(probe, binBytes, {
  baseAddress = 0x08000000,
  verify = true,
  reset = true,
  profile: explicitProfile = null,
  onProgress = () => {},
} = {}) {
  const bytes = binBytes instanceof Uint8Array ? binBytes : new Uint8Array(binBytes);
  if (!bytes.length) throw new Error('Empty firmware binary');

  // Halt CPU before touching flash controller
  await probe.writeMem32(DHCSR, DHCSR_DBGKEY | DHCSR_C_DEBUGEN | DHCSR_C_HALT);

  const info = await readStm32DeviceId(probe);
  const profile = explicitProfile || info.profile;
  if (!profile) {
    throw new Error(`Unsupported or unrecognized STM32 DBGMCU devId=0x${info.devId.toString(16)}`);
  }

  onProgress(5, `Detected ${profile.name} (devId=0x${info.devId.toString(16)})`);
  await unlockFlash(probe, profile);
  await waitFlashReady(probe, profile);

  // Erase phase
  if (profile.mode === 'sector-f4') {
    const sectors = f4SectorsForRange(profile, 0x08000000, baseAddress, bytes.length);
    for (let i = 0; i < sectors.length; i++) {
      const s = sectors[i];
      onProgress(10 + Math.round((i / Math.max(1, sectors.length)) * 25), `Erasing sector ${s}…`);
      const cr = (profile.psize32 << profile.psizeShift) | (s << profile.snbShift) | profile.serBit;
      await probe.writeMem32(profile.base + profile.cr, cr);
      await probe.writeMem32(profile.base + profile.cr, cr | profile.strtBit);
      await waitFlashReady(probe, profile, 8000);
    }
  } else if (profile.mode === 'page') {
    const first = Math.floor((baseAddress - 0x08000000) / profile.pageSize);
    const last = Math.floor((baseAddress + bytes.length - 1 - 0x08000000) / profile.pageSize);
    for (let p = first; p <= last; p++) {
      const pAddr = (0x08000000 + p * profile.pageSize) >>> 0;
      onProgress(10 + Math.round(((p - first) / Math.max(1, last - first + 1)) * 25), `Erasing page ${p}…`);
      await probe.writeMem32(profile.base + profile.cr, profile.perBit);
      await probe.writeMem32(profile.base + profile.ar, pAddr);
      await probe.writeMem32(profile.base + profile.cr, profile.perBit | profile.strtBit);
      await waitFlashReady(probe, profile, 4000);
    }
  } else if (profile.mode === 'page-l4') {
    const first = Math.floor((baseAddress - 0x08000000) / profile.pageSize);
    const last = Math.floor((baseAddress + bytes.length - 1 - 0x08000000) / profile.pageSize);
    for (let p = first; p <= last; p++) {
      onProgress(10 + Math.round(((p - first) / Math.max(1, last - first + 1)) * 25), `Erasing page ${p}…`);
      const cr = (p << profile.pnbShift) | profile.perBit;
      await probe.writeMem32(profile.base + profile.cr, cr);
      await probe.writeMem32(profile.base + profile.cr, cr | profile.strtBit);
      await waitFlashReady(probe, profile, 4000);
    }
  }

  // Program phase
  const paddedLen = Math.ceil(bytes.length / 4) * 4;
  const padded = new Uint8Array(paddedLen);
  padded.fill(0xff);
  padded.set(bytes);

  const crProg = profile.mode === 'sector-f4'
    ? (profile.psize32 << profile.psizeShift) | profile.pgBit
    : profile.pgBit;
  await probe.writeMem32(profile.base + profile.cr, crProg);

  const chunkSize = 256;
  for (let off = 0; off < paddedLen; off += chunkSize) {
    const slice = padded.subarray(off, Math.min(off + chunkSize, paddedLen));
    await probe.writeMem((baseAddress + off) >>> 0, slice);
    await waitFlashReady(probe, profile, 4000);
    const pct = 35 + Math.round(((off + slice.length) / paddedLen) * 45);
    onProgress(pct, `Writing ${off + slice.length}/${paddedLen} B…`);
  }

  await lockFlash(probe, profile);

  // Verify phase
  if (verify) {
    onProgress(85, 'Verifying flash readback…');
    const back = await probe.readMem(baseAddress >>> 0, bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      if (back[i] !== bytes[i]) {
        throw new Error(`Flash verify mismatch at 0x${(baseAddress + i).toString(16)}: wrote 0x${bytes[i].toString(16)}, read 0x${back[i].toString(16)}`);
      }
    }
  }

  if (reset) {
    onProgress(98, 'Resetting MCU…');
    await probe.writeMem32(DHCSR, DHCSR_DBGKEY); // release debug halt
    await probe.writeMem32(AIRCR, AIRCR_VECTKEY | AIRCR_SYSRESETREQ);
  }

  onProgress(100, `Flashed ${bytes.length} B (${profile.name})`);
  return { bytes: bytes.length, baseAddress, devId: info.devId, family: profile.name, verified: verify };
}
