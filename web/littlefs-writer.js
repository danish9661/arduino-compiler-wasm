/**
 * Pure-JS LittleFS v2.1 (`0x00020001`) filesystem image builder for ESP32 & RP2040.
 *
 * Byte-faithful port of the on-disk format written by littlefs itself
 * (lfs.c `lfs_dir_commitattr`/`lfs_dir_commitcrc`, SPEC.md):
 *  - tags are stored big-endian, XOR-chained with the previous tag (`ptag`),
 *    starting from `0xffffffff` after the revision count;
 *  - the commit CRC is the un-finalised CRC-32 state (init `0xffffffff`,
 *    seeded over the revision count, updated over the *stored* tag bytes and
 *    payloads, stored little-endian in the CCRC tag);
 *  - an FCRC tag (lfs2.1) covers the erased bytes after the commit;
 *  - superblock struct is INLINESTRUCT (`0x201`), id 0;
 *  - large files use real CTZ skip-lists: pointer words for block i at
 *    `4k` (k = 0..ctz(i)) point to block i-2^k, data follows the pointers,
 *    block indices/offsets computed with the same `lfs_ctz_index` recurrence
 *    as lfs.c. Block 0 carries no pointers.
 * Validated by mounting the output with a real littlefs reader in tests
 * (tests/web-compile-improvements.test.mjs) — magic-string checks alone are
 * not sufficient evidence of a mountable image.
 */

const LFS_VERSION = 0x00020001;
const LFS_TYPE_NAME = 0x000;
const LFS_TYPE_REG = 0x001;
const LFS_TYPE_SUPERBLOCK = 0x0ff;
const LFS_TYPE_INLINESTRUCT = 0x201;
const LFS_TYPE_CTZSTRUCT = 0x202;
const LFS_TYPE_CCRC = 0x500;
const LFS_TYPE_FCRC = 0x5ff;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

/** lfs_crc: raw CRC-32 state update, NO final XOR (callers seed 0xffffffff). */
function lfsCrc32(bytes, crc = 0xffffffff) {
  let c = crc >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    c = (c >>> 8) ^ CRC_TABLE[(c ^ bytes[i]) & 0xff];
  }
  return c >>> 0;
}

function mktag(type3, id, size) {
  return (((type3 & 0x7ff) << 20) | ((id & 0x3ff) << 10) | (size & 0x3ff)) >>> 0;
}

function popc(x) {
  let c = 0;
  let v = x >>> 0;
  while (v) { c += v & 1; v >>>= 1; }
  return c;
}

function ctz(x) {
  let n = 0;
  let v = x >>> 0;
  while (v && !(v & 1)) { n++; v >>>= 1; }
  return n;
}

/** Port of lfs_ctz_index: map a file offset to [blockIndex, offsetInBlock]. */
function ctzIndex(blockSize, size) {
  const b = blockSize - 8;
  let i = Math.floor(size / b);
  if (i === 0) return [0, size];
  i = Math.floor((size - 4 * (popc(i - 1) + 2)) / b);
  return [i, size - b * i - 4 * popc(i)];
}

/**
 * Build a LittleFS v2.1 image of `size` bytes (default 1.5 MiB = 0x160000)
 * containing flat `files: [{ name, bytes }]`. One commit is written to the
 * root metadata pair (blocks 0 and 1, identical mirrors).
 */
export function buildLittleFsImage(files, { size = 0x160000, blockSize = 4096, pageSize = 256 } = {}) {
  const progSize = pageSize;
  const blockCount = Math.floor(size / blockSize);
  if (blockCount < 4) throw new Error('LittleFS image requires at least 4 blocks');
  if (blockSize % 4 !== 0 || progSize <= 0 || blockSize % progSize !== 0) {
    throw new Error('LittleFS: block size must be a multiple of the program size');
  }
  const img = new Uint8Array(blockCount * blockSize);
  img.fill(0xff);
  const enc = new TextEncoder();
  const dv = new DataView(img.buffer);

  // ---- prepare files: inline (<= blockSize/8) or CTZ skip-list -------------
  const inlineMax = Math.floor(blockSize / 8);
  const prepared = [];
  let nextBlock = 2;
  const sorted = [...(files ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  for (const f of sorted) {
    const name = String(f.name).replace(/^\/+/, '');
    if (!name || name.includes('/') || name.includes('\\')) {
      throw new Error(`LittleFS: flat file name required, got "${f.name}"`);
    }
    const nameBytes = enc.encode(name);
    if (nameBytes.length > 255) throw new Error(`LittleFS: file name too long: ${name}`);
    const data = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes ?? 0);
    if (data.length <= inlineMax) {
      prepared.push({ nameBytes, inline: true, data });
      continue;
    }
    const lastIndex = ctzIndex(blockSize, data.length - 1)[0];
    const blocksNeeded = lastIndex + 1;
    if (nextBlock + blocksNeeded > blockCount) {
      throw new Error(`LittleFS: out of space for ${name} (${data.length} B)`);
    }
    const blocks = [];
    for (let b = 0; b < blocksNeeded; b++) blocks.push(nextBlock + b);
    // Pointer words: block i (i>=1) k-th word -> block i-2^k, stored LE32.
    for (let i = 1; i < blocksNeeded; i++) {
      const base = blocks[i] * blockSize;
      const skips = ctz(i) + 1;
      for (let k = 0; k < skips; k++) {
        dv.setUint32(base + 4 * k, blocks[i - (1 << k)], true);
      }
    }
    let pos = 0;
    while (pos < data.length) {
      const [idx, off] = ctzIndex(blockSize, pos);
      const room = blockSize - off;
      const n = Math.min(room, data.length - pos);
      img.set(data.subarray(pos, pos + n), blocks[idx] * blockSize + off);
      pos += n;
    }
    prepared.push({ nameBytes, inline: false, head: blocks[blocksNeeded - 1], length: data.length });
    nextBlock += blocksNeeded;
  }

  // ---- one commit in the root metadata block -------------------------------
  const ERROR_FULL = 'LittleFS: root metadata block full';
  let cursor = 4; // revision count occupies bytes [0,4)
  let ptag = 0xffffffff;
  let crc = 0xffffffff;
  const put = (bytes) => {
    if (cursor + bytes.length > blockSize) throw new Error(ERROR_FULL);
    img.set(bytes, cursor);
    crc = lfsCrc32(bytes, crc);
    cursor += bytes.length;
  };
  const putU32StoredTag = (logicalTag) => {
    // stored big-endian (tag ^ ptag); CRC covers the stored bytes
    const stored = (logicalTag ^ ptag) >>> 0;
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, stored, false);
    put(b);
    ptag = logicalTag >>> 0;
  };

  // revision count (LE32), covered by the commit CRC seed
  const rev = new Uint8Array(4);
  new DataView(rev.buffer).setUint32(0, 1, true);
  img.set(rev, 0);
  crc = lfsCrc32(rev, crc);

  // superblock entry id 0: name "littlefs" + inline struct
  putU32StoredTag(mktag(LFS_TYPE_SUPERBLOCK, 0, 8));
  put(enc.encode('littlefs'));
  const sb = new Uint8Array(24);
  const sbv = new DataView(sb.buffer);
  sbv.setUint32(0, LFS_VERSION, true);
  sbv.setUint32(4, blockSize, true);
  sbv.setUint32(8, blockCount, true);
  sbv.setUint32(12, 255, true); // name_max
  sbv.setUint32(16, 0x7fffffff, true); // file_max
  sbv.setUint32(20, 1022, true); // attr_max
  putU32StoredTag(mktag(LFS_TYPE_INLINESTRUCT, 0, 24));
  put(sb);

  // file entries, ids 1..N (name tag must precede struct tag for each id)
  prepared.forEach((e, i) => {
    const id = i + 1;
    putU32StoredTag(mktag(LFS_TYPE_NAME | LFS_TYPE_REG, id, e.nameBytes.length));
    put(e.nameBytes);
    if (e.inline) {
      putU32StoredTag(mktag(LFS_TYPE_INLINESTRUCT, id, e.data.length));
      if (e.data.length) put(e.data);
    } else {
      putU32StoredTag(mktag(LFS_TYPE_CTZSTRUCT, id, 8));
      const ctzBytes = new Uint8Array(8);
      const cv = new DataView(ctzBytes.buffer);
      cv.setUint32(0, e.head, true);
      cv.setUint32(4, e.length, true);
      put(ctzBytes);
    }
  });

  // commit tail: align to prog units, FCRC (if it fits), then CCRC.
  const alignUp = (n, a) => Math.ceil(n / a) * a;
  const end = alignUp(Math.min(cursor + 20, blockSize), progSize);
  let noff = Math.min(end - (cursor + 4), 0x3fe) + cursor + 4;
  if (noff >= end && noff <= blockSize - progSize) {
    // erased bytes after the commit are 0xff; FCRC = crc of progSize of them
    const fcrcCrc = lfsCrc32(new Uint8Array(progSize).fill(0xff), 0xffffffff);
    putU32StoredTag(mktag(LFS_TYPE_FCRC, 0x3ff, 8));
    const fcrc = new Uint8Array(8);
    const fv = new DataView(fcrc.buffer);
    fv.setUint32(0, progSize, true);
    fv.setUint32(4, fcrcCrc, true);
    put(fcrc);
  }
  if (cursor + 8 > end) throw new Error(ERROR_FULL);
  noff = cursor + 4 + Math.max(4, end - cursor - 4);
  if (noff > blockSize) throw new Error(ERROR_FULL);
  const ccrcTag = mktag(LFS_TYPE_CCRC, 0x3ff, noff - (cursor + 4));
  const storedCrcTag = (ccrcTag ^ ptag) >>> 0;
  const tagBytes = new Uint8Array(4);
  new DataView(tagBytes.buffer).setUint32(0, storedCrcTag, false);
  crc = lfsCrc32(tagBytes, crc);
  img.set(tagBytes, cursor);
  cursor += 4;
  const crcBytes = new Uint8Array(4);
  new DataView(crcBytes.buffer).setUint32(0, crc, true);
  img.set(crcBytes, cursor);
  cursor += 4;
  // remainder of the CCRC payload stays erased (0xff) — padding is not CRC'd.

  // mirror the metadata block into block 1 (the pair's second half)
  img.copyWithin(blockSize, 0, blockSize);
  return img;
}
