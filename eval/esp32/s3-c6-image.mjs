#!/usr/bin/env node
// OFFLINE proof: ESP32-S3 / ESP32-C6 real image + merge path.
// Uses only hash-pinned local fixtures harvested from real arduino-cli builds,
// real core packs and the pinned esptool 5.3.0. No network, no upstream/web edits,
// no engine run, no L1/L2/ready claim.
//
// Run: node test/s3-c6-image.mjs
// Writes: eval/s3-c6-image.json (deterministic evidence).

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEspImage, mergeEspImage } from './esp32-image.proposed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const F = join(HERE, 'fixtures');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const buf = (n) => readFileSync(join(F, n));
let checks = 0;
const check = (ok, msg) => { checks++; assert.ok(ok, msg); };

// Hashes harvested from the real files; any substitution fails before the proof.
const INPUTS = {
  's3-app.elf': '3424afeefa98c24b643caa21a7721f6f93fc0495a7f46e702fde0170cab730d5',
  'c6-app.elf': 'a1335de09ecdc6e321e1ac4784a7c632dbbb00e8bd45415b291b995828020137',
  's3-app.expected.bin': 'f228cd9c6a362ec39b34b6e40abd7a52fa8468305d44a7ec8a59794f050d0688',
  'c6-app.expected.bin': '894378ccfbee2e763774b196b37b25d30aab66d4fe31aedb06a39f8ac5a5f49b',
  'esp32s3-bootloader.bin': 'cc521020f118145ddb9841692442976c0feda6c5969147d51fb64dca8e1e497d',
  'esp32s3-partitions.bin': '148b959cbff1c38aa8e1d5c0ba9d612c54997b945e56a63f41223eef650653a1',
  'esp32s3-boot_app0.bin': 'f94c5d786a7a8fab06ac5d10e33bf37711a6697636dc037559ea19cc410a17f0',
  'esp32c6-bootloader.bin': 'c493007432054c421b946a05c4e4124eae969c357010ead9bc2f3249396f8123',
  'esp32c6-partitions.bin': '148b959cbff1c38aa8e1d5c0ba9d612c54997b945e56a63f41223eef650653a1',
  'esp32c6-boot_app0.bin': 'f94c5d786a7a8fab06ac5d10e33bf37711a6697636dc037559ea19cc410a17f0',
};
// Real arduino-cli sketch.ino.merged.bin hashes (not copied: 4 MB each).
const REAL_MERGED = {
  s3: '65989a12b555dfa488450523f281bf87b970f246024d64c2ab1fd81c12b26330',
  c6: '2177cd58a49cc26f673427fee23ab609245564ea9df876f67ef190a31b59ba9a',
};
const CHIPS = {
  s3: { chipId: 9, freqByte: 0x2f, prefix: 'esp32s3', bootloader: 0x0 },
  c6: { chipId: 13, freqByte: 0x20, prefix: 'esp32c6', bootloader: 0x0 },
};

// Every recipe value below was harvested from these real, hash-pinned artifacts.
const PROVENANCE = {
  esptoolBinary: {
    path: '~/.arduino15/packages/esp32/tools/esptool_py/5.3.0/esptool',
    sha256: '7a2862c7c5d0467f2cd8e4c0b0dc8ae9b59e065489027db63875a19e21ea7122',
    harvested: ['esptool v5.3.0', 'chip ids 9/13', 'IROM/DROM ranges', 'flash_freq encodings', 'elf2image 0xb0 agreement'],
  },
  esptoolPyz: {
    path: 'PYZ-00.pyz embedded in esptool 5.3.0 (PyInstaller CArchive)',
    sha256: '33c76278478c2c4f285e87dd47745398fe2f8673eec20317c84efec17cef81da',
    codeObjects: {
      'esptool.targets.esp32s3': 'b8a74ea0db5290e97a4255578f1f117ba70aa7ddaa5ba1936bac613f970feb29',
      'esptool.targets.esp32c6': '80bc742bab80dcb32d00fb79c329881941cd39ba88f834f9e3bd9ff01c0a3390',
      'esptool.bin_image': 'd83038017fbba4c31befc3fba5696b040e474f20f6bd799c0c921265a3fe5048',
    },
    harvested: [
      'S3 IMAGE_CHIP_ID=0x9, IROM=[0x42000000,0x44000000], DROM=[0x3c000000,0x3e000000]',
      'C6 IMAGE_CHIP_ID=0xd, IROM=[0x42000000,0x42800000], DROM=[0x42800000,0x43000000]',
      'BOOTLOADER_FLASH_OFFSET=0x0 for both',
      'C6 FLASH_FREQUENCY 80m=0x0, 40m=0x0, 20m=0x2',
    ],
  },
  boardsTxt: {
    path: '~/.arduino15/packages/esp32/hardware/esp32/3.3.10/boards.txt',
    sha256: 'cd9f4d6ebc60cc7764689644db89d77c8ebe05452094255d953d28f3cfa1da72',
    harvested: ['esp32s3.build.flash_size=4MB, flash_freq=80m, flash_mode=dio', 'esp32c6.build.flash_size=4MB, flash_freq=80m'],
  },
  flashArgs: {
    path: 'eval/m0/esp32/build/{s3,c6}/flash_args',
    sha256: '2a14bcd532a563a48319d13f11d3d8f3f9cb9d90658fb9733350b42f517c5e33',
    harvested: ['--flash-mode dio --flash-freq 80m --flash-size 4MB', '0x0 bootloader, 0x8000 partitions, 0xe000 boot_app0, 0x10000 app'],
  },
  realBuilds: {
    path: 'eval/m0/esp32/build/{s3,c6}/ (arduino-cli, core 3.3.10)',
    elf: { s3: INPUTS['s3-app.elf'], c6: INPUTS['c6-app.elf'] },
    appBin: { s3: INPUTS['s3-app.expected.bin'], c6: INPUTS['c6-app.expected.bin'] },
    mergedBin: REAL_MERGED,
    harvested: ['ELF SHA-256 at app image offset 0xb0', 'chip id bytes 12..13', 'app/merged byte-oracle'],
  },
  corePacks: {
    s3: {
      path: 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32s3/cb661e7bf54c/pack.tar.br',
      sha256: '05f7b3cb392575baa196d79e060d6add3f1dba8ce1eae2c76c90412ab1e7a30f',
    },
    c6: {
      path: 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c6/cb661e7bf54c/pack.tar.br',
      sha256: '04b766bda56b4488524fad09c7828df3ac4e798ba9d1574d98d122b91970bac1',
    },
    harvested: ['lnk/bootloader.bin', 'lnk/partitions.bin', 'lnk/boot_app0.bin (byte-identical to arduino-cli build blobs)'],
  },
  linkEvidenceOnly: {
    s3: { path: 'eval/esp32/s3-link-proof.json', sha256: 'f6ba2eac8ce1e520cc1b324c346b256f651df6187fe131dd8622d430479c75d2' },
    c6: { path: 'eval/pack100/esp-fini.json', sha256: '86efd15dae9b8c140d5aef19a335e0245c9d6d940af9e0c453ff454975c58124' },
    note: 'link-shim evidence; neither stores the linked ELF bytes, so the offline image proof uses the real arduino-cli ELFs above.',
  },
};

const RECIPE = {
  'web/esp32-image.js': [
    "add CHIPS.s3 = { chipId: 9, drom: [0x3c000000, 0x3e000000], irom: [0x42000000, 0x44000000], workaround: false, bootloader: 0x0000 }",
    "add CHIPS.c6 = { chipId: 13, drom: [0x42800000, 0x43000000], irom: [0x42000000, 0x42800000], workaround: false, bootloader: 0x0000, flashFreq: { '80m': 0x0, '40m': 0x0, '20m': 0x2 } }",
    "in makeEspImage: const freqName = opts.flashFreq ?? '80m'; const flashSizeFreq = FLASH_SIZE[opts.flashSize ?? '4MB'] + (chip.flashFreq?.[freqName] ?? FLASH_FREQ[freqName]);",
  ],
  'web/full-worker.js': [
    'replace the ELF-only early return guard `if (cfg.board !== \'classic\' && cfg.board !== \'c3\')` with a guard that also admits \'s3\' and \'c6\' (e.g. `const IMAGE_BOARDS = new Set([\'classic\',\'c3\',\'s3\',\'c6\']); if (!IMAGE_BOARDS.has(cfg.board))`).',
    'no other change: elfSha256Offset 0xb0 and mergeEspImage offsets 0x0/0x8000/0xe000/0x10000 already match flash_args for s3/c6.',
  ],
};

for (const [name, expected] of Object.entries(INPUTS)) {
  check(sha(buf(name)) === expected, `fixture hash mismatch: ${name}`);
}

const outputs = {};
for (const [chip, cfg] of Object.entries(CHIPS)) {
  const elf = buf(`${chip}-app.elf`);
  const elfSha = sha(elf);
  const expectedApp = buf(`${chip}-app.expected.bin`);
  const app = Buffer.from(await makeEspImage(elf, {
    chip, flashMode: 'dio', flashSize: '4MB', flashFreq: '80m', elfSha256Offset: 0xb0,
  }));

  check(app[0] === 0xe9, `${chip}: app has 0xE9 header`);
  check(app.readUInt16LE(12) === cfg.chipId, `${chip}: chip id in extended header`);
  check(app[3] === cfg.freqByte, `${chip}: flash size/freq byte`);
  check(app.subarray(0xb0, 0xd0).toString('hex') === elfSha, `${chip}: ELF SHA-256 at image offset 0xb0`);
  check(app.equals(expectedApp), `${chip}: app bin byte-identical to arduino-cli/esptool output`);

  const blobs = {
    bootloader: buf(`${cfg.prefix}-bootloader.bin`),
    partitions: buf(`${cfg.prefix}-partitions.bin`),
    bootApp0: buf(`${cfg.prefix}-boot_app0.bin`),
    app,
  };
  const merged = mergeEspImage(blobs, chip, 4 * 1024 * 1024);
  const bytes = Buffer.from(merged.bytes);
  const mergedSha = sha(bytes);
  const expectedPlaced = [
    `0x${cfg.bootloader.toString(16)} ${blobs.bootloader.length} B`,
    `0x8000 ${blobs.partitions.length} B`,
    `0xe000 ${blobs.bootApp0.length} B`,
    `0x10000 ${app.length} B`,
  ];
  check(bytes.length === 4 * 1024 * 1024, `${chip}: merged image is 4 MB`);
  check(JSON.stringify(merged.placed) === JSON.stringify(expectedPlaced), `${chip}: flash_args offsets`);
  check(bytes[0] === 0xe9 && bytes.readUInt16LE(12) === cfg.chipId, `${chip}: bootloader slot image header`);
  check(bytes.subarray(0x6000, 0x7000).every((b) => b === 0xff), `${chip}: inter-slot gap padding is 0xff`);
  check(bytes.subarray(4 * 1024 * 1024 - 0x1000).every((b) => b === 0xff), `${chip}: tail padding is 0xff`);
  check(bytes.subarray(0x10000, 0x10000 + app.length).equals(app), `${chip}: app placed at 0x10000`);
  check(mergedSha === REAL_MERGED[chip], `${chip}: merged image byte-identical to arduino-cli merged.bin`);

  outputs[chip] = {
    fqbn: `esp32:esp32:esp32${chip === 's3' ? 's3' : 'c6'}`,
    elfSha256: elfSha,
    elfBytes: elf.length,
    appBytes: app.length,
    appSha256: sha(app),
    appHeader: app.subarray(0, 4).toString('hex'),
    chipId: cfg.chipId,
    elfSha256Offset: 0xb0,
    segments: app[1],
    mergedBytes: bytes.length,
    mergedSha256: mergedSha,
    realMergedSha256: REAL_MERGED[chip],
    placed: merged.placed,
  };
}

const evidence = {
  kind: 's3-c6-image-merge-offline-proof',
  note: 'Offline image/merge proof only. No engine run, no L1/L2, no ready claim. No web/upstream edits.',
  module: { path: 'test/esp32-image.proposed.mjs', sha256: sha(readFileSync(join(HERE, 'esp32-image.proposed.mjs'))) },
  provenance: PROVENANCE,
  proposedMainWebRecipe: RECIPE,
  inputs: INPUTS,
  outputs,
  checks,
  result: 'PASS',
};
mkdirSync(join(ROOT, 'eval'), { recursive: true });
writeFileSync(join(ROOT, 'eval', 's3-c6-image.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(`ALL PASS (${checks} checks)`);
for (const [chip, o] of Object.entries(outputs)) {
  console.log(`${chip}: app ${o.appBytes} B sha256=${o.appSha256} merged ${o.mergedBytes} B sha256=${o.mergedSha256}`);
}
