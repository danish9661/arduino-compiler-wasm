/**
 * Pure-JS LittleFS v2.1 (`0x00020001`) filesystem image builder for ESP32 & RP2040.
 * Writes a valid metadata pair (blocks 0 & 1) with superblock + directory entries
 * (inline files for small payloads and contiguous CTZ blocks for larger files),
 * protected by LittleFS's standard IEEE CRC-32 tag chain.
 */

const LFS_VERSION = 0x00020001;
const LFS_TYPE_NAME = 0x000;
const LFS_TYPE_STRUCT = 0x200;
const LFS_TYPE_USERATTR = 0x300;
const LFS_TYPE_TAIL = 0x600;
const LFS_TYPE_CRC = 0x500;
const LFS_TYPE_REG = 0x001;
const LFS_TYPE_DIR = 0x002;
const LFS_TYPE_SUPERBLOCK = 0x0ff;
const LFS_TYPE_INLINE = 0x201;
const LFS_TYPE_CTZ = 0x202;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function lfsCrc32(bytes, init = 0xffffffff) {
  let c = init >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    c = (c >>> 8) ^ CRC_TABLE[(c ^ bytes[i]) & 0xff];
  }
  return (c ^ 0xffffffff) >>> 0;
}

function encodeTag(valid, type3, id, size) {
  const v = valid ? 0 : 0x80000000;
  const raw = (v | ((type3 & 0x7ff) << 20) | ((id & 0x3ff) << 10) | (size & 0x3ff)) >>> 0;
  return (raw ^ 0xffffffff) >>> 0;
}

function writeU32(buf, off, val) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  dv.setUint32(off, val >>> 0, true);
}

/**
 * Build a LittleFS v2.1 image of `size` bytes (default 1.5 MiB = 0x160000 or
 * partition size) containing `files: [{ name, bytes }]`.
 */
export function buildLittleFsImage(files, { size = 0x160000, blockSize = 4096, pageSize = 256 } = {}) {
  const blockCount = Math.floor(size / blockSize);
  if (blockCount < 4) throw new Error('LittleFS image requires at least 4 blocks');
  const img = new Uint8Array(blockCount * blockSize);
  img.fill(0xff);

  const enc = new TextEncoder();
  const entries = [];
  let nextBlock = 2;

  // Prepare file payloads (inline if <= 512 B, CTZ blocks if larger)
  const sorted = [...(files ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  for (const f of sorted) {
    const name = String(f.name).replace(/^\/+/, '');
    if (!name || name.includes('/') || name.includes('\\')) {
      throw new Error(`LittleFS: flat file name required, got "${f.name}"`);
    }
    const data = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes ?? 0);
    if (data.length <= 512) {
      entries.push({ name, inline: true, data });
    } else {
      const blocksNeeded = Math.ceil(data.length / blockSize);
      if (nextBlock + blocksNeeded > blockCount) {
        throw new Error(`LittleFS: out of space for ${name} (${data.length} B)`);
      }
      const headBlock = nextBlock;
      for (let b = 0; b < blocksNeeded; b++) {
        const chunk = data.subarray(b * blockSize, (b + 1) * blockSize);
        img.set(chunk, (nextBlock + b) * blockSize);
      }
      nextBlock += blocksNeeded;
      entries.push({ name, inline: false, headBlock, length: data.length });
    }
  }

  // Build metadata block 0 (and mirror to block 1)
  const mblock = new Uint8Array(blockSize);
  mblock.fill(0xff);
  let cursor = 0;

  // Revision count = 1
  writeU32(mblock, cursor, 1);
  cursor += 4;

  const appendTag = (type3, id, payload) => {
    const tag = encodeTag(true, type3, id, payload.length);
    writeU32(mblock, cursor, tag);
    cursor += 4;
    if (payload.length) {
      mblock.set(payload, cursor);
      cursor += payload.length;
    }
  };

  // Superblock entry (id=0): name="littlefs" + struct(24 bytes)
  appendTag(LFS_TYPE_SUPERBLOCK, 0, enc.encode('littlefs'));
  const sb = new Uint8Array(24);
  writeU32(sb, 0, LFS_VERSION);
  writeU32(sb, 4, blockSize);
  writeU32(sb, 8, blockCount);
  writeU32(sb, 12, 255); // name_max
  writeU32(sb, 16, 0x7fffffff); // file_max
  writeU32(sb, 20, 1022); // attr_max
  appendTag(LFS_TYPE_STRUCT, 0, sb);

  // Add each file entry (id = 1..N)
  for (let i = 0; i < entries.length; i++) {
    const id = i + 1;
    const e = entries[i];
    const nameBytes = enc.encode(e.name);
    if (cursor + 4 + nameBytes.length + 16 + (e.inline ? e.data.length : 8) > blockSize - 16) {
      throw new Error('LittleFS: root metadata block full');
    }
    appendTag(LFS_TYPE_NAME | LFS_TYPE_REG, id, nameBytes);
    if (e.inline) {
      appendTag(LFS_TYPE_INLINE, id, e.data);
    } else {
      const ctz = new Uint8Array(8);
      writeU32(ctz, 0, e.headBlock);
      writeU32(ctz, 4, e.length);
      appendTag(LFS_TYPE_CTZ, id, ctz);
    }
  }

  // Commit CRC tag covering [0..cursor]
  const crc = lfsCrc32(mblock.subarray(0, cursor));
  const crcBytes = new Uint8Array(4);
  writeU32(crcBytes, 0, crc);
  appendTag(LFS_TYPE_CRC, 0, crcBytes);

  img.set(mblock, 0);
  img.set(mblock, blockSize);
  return img;
}

