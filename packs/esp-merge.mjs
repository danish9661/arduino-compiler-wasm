#!/usr/bin/env node
// ESP32 merged flash image writer — byte-compatible with `esptool merge-bin`.
// Gaps and trailing space are filled with 0xff (esptool's default erase value).
//
// Usage (explicit pairs):
//   node packs/esp-merge.mjs --out merged.bin --pad-to-size 4MB \
//     0x1000 bootloader.bin 0x8000 partitions.bin 0xe000 boot_app0.bin 0x10000 app.bin
// Usage (named, esp32 board preset):
//   node packs/esp-merge.mjs --board esp32 --bootloader bl.bin --partitions part.bin \
//     --boot-app0 boot_app0.bin --app app.bin --out merged.bin --oracle ref.bin \
//     --meta meta.json --flags-hash <expected-from-plan.json>
//
// Provenance is mandatory: meta.json must carry `flagsHash` matching --flags-hash
// and `appSha256` matching the app image. Refuses before writing on mismatch.
//
// Board offsets (measured from the arduino-cli reference build):
//   esp32   bootloader @0x1000, partitions @0x8000, boot_app0 @0xe000, app @0x10000
//   esp32c3 bootloader @0x0000, partitions @0x8000, boot_app0 @0xe000, app @0x10000
// Do not hardcode one bootloader offset for the whole family — read flash_args.

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const offsets = {
  esp32: { bootloader: 0x1000, partitions: 0x8000, bootApp0: 0xe000, app: 0x10000 },
  esp32c3: { bootloader: 0x0000, partitions: 0x8000, bootApp0: 0xe000, app: 0x10000 },
};

function parseArgs(argv) {
  const o = { padToSize: 4 * 1024 * 1024, fill: 0xff, pairs: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    switch (a) {
      case '--out': o.out = v(); break;
      case '--oracle': o.oracle = v(); break;
      case '--meta': o.meta = v(); break;
      case '--flags-hash': o.flagsHash = v(); break;
      case '--board': o.board = v(); break;
      case '--pad-to-size': {
        const s = v();
        const m = /^(\d+)([kmKM]?)$/.exec(s);
        if (!m) throw new Error(`bad pad-to-size ${s}`);
        o.padToSize = Number(m[1]) * ({ '': 1, k: 1024, K: 1024, m: 1048576, M: 1048576 })[m[2]];
        break;
      }
      case '--fill': o.fill = Number(v()); break;
      case '--bootloader': o.bootloader = v(); break;
      case '--partitions': o.partitions = v(); break;
      case '--boot-app0': o.bootApp0 = v(); break;
      case '--app': o.app = v(); break;
      default:
        if (/^0x[0-9a-fA-F]+$/.test(a)) o.pairs.push([Number(a), v()]);
        else throw new Error(`unknown argument ${a}`);
    }
  }
  if (!o.out) throw new Error('need --out');
  if (!o.pairs.length) {
    if (!offsets[o.board]) throw new Error(`need --board esp32|esp32c3 or explicit offset/file pairs`);
    for (const k of ['bootloader', 'partitions', 'bootApp0', 'app']) {
      if (!o[k]) throw new Error(`need --${k === 'bootApp0' ? 'boot-app0' : k}`);
      o.pairs.push([offsets[o.board][k], o[k]]);
    }
  }
  return o;
}

const o = parseArgs(process.argv);

// Mandatory provenance binding (plan §5.4).
if (!o.meta || !o.flagsHash) {
  throw new Error('provenance required: pass --meta <meta.json> and --flags-hash <expected>; refusing to merge');
}
const meta = JSON.parse(readFileSync(o.meta, 'utf8'));
if (typeof meta.flagsHash !== 'string' || meta.flagsHash.toLowerCase() !== o.flagsHash.toLowerCase()) {
  throw new Error(`flagsHash mismatch: meta=${meta.flagsHash} expected=${o.flagsHash}; refusing to merge`);
}
const appPath = o.app ?? o.pairs.find(([off]) => off === 0x10000 || off === 0)?.[1];
if (!appPath || typeof meta.appSha256 !== 'string') {
  throw new Error('meta.json needs appSha256 and the merge needs an app image; refusing to merge');
}
const appSha = sha256(readFileSync(appPath));
if (meta.appSha256.toLowerCase() !== appSha.toLowerCase()) {
  throw new Error(`provenance sha256 mismatch: meta=${meta.appSha256} actual=${appSha}; refusing to merge`);
}

const end = Math.max(o.padToSize, ...o.pairs.map(([off, f]) => off + readFileSync(f).length));
const image = Buffer.alloc(end, o.fill);
const placed = [];
for (const [off, f] of o.pairs.sort((a, b) => a[0] - b[0])) {
  const data = readFileSync(f);
  if (off + data.length > end) throw new Error(`${f} overflows image at 0x${off.toString(16)}`);
  data.copy(image, off);
  placed.push(`0x${off.toString(16)} ${f} (${data.length} B)`);
}
writeFileSync(o.out, image);
console.log(`wrote ${o.out}: ${image.length} bytes sha256=${sha256(image)}`);
for (const line of placed) console.log(`  ${line}`);
if (o.oracle) {
  const ref = readFileSync(o.oracle);
  const same = ref.equals(image);
  console.log(`oracle ${o.oracle}: ${same ? 'PASS (byte-identical)' : 'FAIL'}`);
  if (!same) {
    let first = -1;
    for (let i = 0; i < Math.min(ref.length, image.length); i++) {
      if (ref[i] !== image[i]) { first = i; break; }
    }
    console.log(`first difference at ${first < 0 ? 'n/a' : '0x' + first.toString(16)}, lengths ${ref.length}/${image.length}`);
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
  }
}
