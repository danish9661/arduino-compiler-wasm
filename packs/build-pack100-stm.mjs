#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// pack100-stm: build REAL library packs for the two STM32 FQBNs in the main registry.
//
// Reads only from read-only main (/home/danish1075/Pictures/wasm-compiler).
// Writes only into this worktree: dist/packs100/stm32/**, data/fqbns/**, eval/pack100/**.
// Scratch (arduino-cli installs + canary builds) lives under this worktree's scratch/
// and is removed at the end of the run. Upstream library/core source is never edited.
//
// For every `installable-not-packed` row:
//   1. pin the library (cached Library Manager index / documented store pin / core pin),
//   2. install it with arduino-cli into this worktree's scratch,
//   3. compile a real canary with arduino-cli for the exact FQBN,
//   4. harvest the GCC objects and verbatim headers from that real build,
//   5. serialize a pack with the canonical serializer (pack-format.mjs),
//   6. verify it offline against the FQBN's documented flagsHash,
//   7. record bytes / sha256 / source sha256 / pinned version.
// Failures keep a named reason and stay `installable-not-packed`; no hash is fabricated.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRATCH = path.join(OUT, 'scratch');
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const CONFIG = path.join(SCRATCH, 'arduino-cli.yaml');
const HOME_ARDUINO = `${HOME_DIR}/.arduino15`;
const STAGING_ZIPS = path.join(HOME_ARDUINO, 'staging/libraries');
const CORE_LIBS = path.join(HOME_ARDUINO, 'packages/STMicroelectronics/hardware/stm32/2.12.0/libraries');
// These five are bundled with STM32 core 2.12.0 and are the versions used by
// main's existing F411 store (Servo is 1.1.2 there, not the index's 1.3.0).
const CORE_BUNDLED = new Set(['EEPROM', 'SPI', 'Wire', 'SoftwareSerial', 'Servo']);
const LIBRARY_INDEX = path.join(HOME_ARDUINO, 'library_index.json');

const {
  sha256, flagsHash, serializePack, planBytes, fileHashes, verifyPackBuffer,
  deserializePack, canonicalJSON, verifyPackObjectsDeclared,
} = await import(path.join(MAIN, 'packs/pack-format.mjs'));

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
};
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

const FQBNS = [
  {
    slug: 'stm32-genf1-bluepill-f103c8',
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/f1/build/harvest/plan.json',
    expectedFlagsHash: '5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377',
    sourceDoc: 'eval/m0/stm32/f1/build/harvest/plan.json (F1 core pack flagsHash)',
  },
  {
    slug: 'stm32-nucleo64-nucleo-f411re',
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/biglibs/build/harvest/plan.json',
    expectedFlagsHash: '7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7',
    sourceDoc: 'docs/stm32-top50-store.md (library store flagsHash)',
  },
  {
    slug: 'stm32-disco-disco-f407vg',
    fqbn: 'STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/disco407/build/harvest/plan.json',
    expectedFlagsHash: '887b60aa4981a6858bcdfd976ae38c4c1c8fd9a2ea52c47104c061761047704d',
    sourceDoc: 'DISCO_F407VG core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo144-nucleo-f429zi',
    fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/f429/build/harvest/plan.json',
    expectedFlagsHash: '815cf0e8cd58c71e9e8cf040aae8606b11de0ddc2d66128e45908f5aed94a88f',
    sourceDoc: 'NUCLEO_F429ZI core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-blackpill-f401ce',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/blackpill-f401ce/build/harvest/plan.json',
    expectedFlagsHash: 'a8a390fefc1d7f2f000ecc0307f9441d340d3ff740031a09bf524015988a0a16',
    sourceDoc: 'BLACKPILL_F401CE core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-blackpill-f411ce',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/blackpill-f411ce/build/harvest/plan.json',
    expectedFlagsHash: '6f4b163d6e8179edf589427a1b14c1d9f79e50c32f6848915692e059b88862be',
    sourceDoc: 'BLACKPILL_F411CE core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-generic-f407vetx',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic-f407vetx/build/harvest/plan.json',
    expectedFlagsHash: 'cf5624054047a75e0549ee4d608fee3a51467fec19902933e5bb59109b3729ae',
    sourceDoc: 'GENERIC_F407VETX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo64-nucleo-f401re',
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/f401re/build/harvest/plan.json',
    expectedFlagsHash: '76f1d1c5f585ad77e2aea4761119711e13a84ca37e296db1ef20725097b919c2',
    sourceDoc: 'NUCLEO_F401RE core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-generic-f401retx',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f401retx/build/harvest/plan.json',
    expectedFlagsHash: 'df050f7876ca51625c80653556d5c67a44e5d9a551c1c39478d2b34b6349c184',
    sourceDoc: 'GENERIC_F401RETX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-blackpill-f401cc',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/blackpill_f401cc/build/harvest/plan.json',
    expectedFlagsHash: '882478cf43a300993739d514ea29546d289ab9b3cf760ca80004d94e1efef05d',
    sourceDoc: 'BLACKPILL_F401CC core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-generic-f411retx',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f411retx/build/harvest/plan.json',
    expectedFlagsHash: '3180c2df56e30f554babb578e0f781050219bff906f9b79d1dd2e4c2b56a84af',
    sourceDoc: 'GENERIC_F411RETX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-generic-f407vgtx',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f407vgtx/build/harvest/plan.json',
    expectedFlagsHash: 'b766f5febbcf153082e48f9d7fbbc44a830577a7f87103dfc735e76d19ffbfd6',
    sourceDoc: 'GENERIC_F407VGTX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-black-f407ve',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/black_f407ve/build/harvest/plan.json',
    expectedFlagsHash: '9b5105b11738b4e53bc995ab34e15daf41667c50794ba619999ccf93757abcb9',
    sourceDoc: 'BLACK_F407VE core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-disco-disco-f429zi',
    fqbn: 'STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/disco_f429zi/build/harvest/plan.json',
    expectedFlagsHash: 'b1655fda7e5f4a9e0c8076d5f393e03775450b057b757c3ca50e0f13a85e9558',
    sourceDoc: 'DISCO_F429ZI core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-generic-f429zitx',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f429zitx/build/harvest/plan.json',
    expectedFlagsHash: 'e223fae2fae454cefe87456af04552ca3b7f03235de4a1659187348d55409fa9',
    sourceDoc: 'GENERIC_F429ZITX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genwb-generic-wb55ceux',
    fqbn: 'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_wb55ceux/build/harvest/plan.json',
    expectedFlagsHash: '3b7dd4e9bf6e5ac696386690e4cd9d6a3b727218b01d37e1b03049fa06e0b172',
    sourceDoc: 'GENERIC_WB55CEUX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genwb-generic-wb55ccux',
    fqbn: 'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_wb55ccux/build/harvest/plan.json',
    expectedFlagsHash: 'afe4561ffef52459d328efc6ef9ad0f94d64da4585ec8bfe99e6e2f3810de5b3',
    sourceDoc: 'GENERIC_WB55CCUX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-geng4-generic-g474retx',
    fqbn: 'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_g474retx/build/harvest/plan.json',
    expectedFlagsHash: '4851b8bf2700cbb7ab0a154d86349b32d53afb2b60b78e469904a0466b8818f8',
    sourceDoc: 'GENERIC_G474RETX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-geng4-weact-g474ce',
    fqbn: 'STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/weact_g474ce/build/harvest/plan.json',
    expectedFlagsHash: 'b311701e6d95b5e8a45f131a3c57138ecfa6e5eac6d55fc49b7e8b8bd04d7176',
    sourceDoc: 'WEACT_G474CE core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genl4-generic-l476rgtx',
    fqbn: 'STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_l476rgtx/build/harvest/plan.json',
    expectedFlagsHash: '9b9acddb3b9d3f4632b377e8dd6307db0b810dcb41f9e4a7b7e4bd680f29bed3',
    sourceDoc: 'GENERIC_L476RGTX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf1-bluepill-f103cb',
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/bluepill_f103cb/build/harvest/plan.json',
    expectedFlagsHash: '32ea8e25aeb8e69a141b0905eac169843b7657ecc5379d0c39d90c2bc055796a',
    sourceDoc: 'BLUEPILL_F103CB core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf1-blackpill-f103cb',
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/blackpill_f103cb/build/harvest/plan.json',
    expectedFlagsHash: 'aa16d1f4b46daecb5c81d567e395a8b2828a67c512b76e5e46060456ac4916f6',
    sourceDoc: 'BLACKPILL_F103CB core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf1-generic-f103cbtx',
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f103cbtx/build/harvest/plan.json',
    expectedFlagsHash: 'd4eb2690bad59284b29dc86cade510058ed3a8e245d0684971a263fdfc63d5c3',
    sourceDoc: 'GENERIC_F103CBTX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf3-blackpill-f303cc',
    fqbn: 'STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/blackpill_f303cc/build/harvest/plan.json',
    expectedFlagsHash: 'a94f54a93d3794233651ae8c088384cbdfb5608e18f9b7b7eb43a5ccd38833c8',
    sourceDoc: 'BLACKPILL_F303CC core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf3-generic-f303cctx',
    fqbn: 'STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f303cctx/build/harvest/plan.json',
    expectedFlagsHash: '046abb32b9e8169f49397fb1e1c392b51849c04c5924b931de56a66c96aab1da',
    sourceDoc: 'GENERIC_F303CCTX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-disco-disco-f303vc',
    fqbn: 'STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/disco_f303vc/build/harvest/plan.json',
    expectedFlagsHash: '682390b43dd3cda8107c639faae47df97b87dd49b834307eb00a37711a3690f4',
    sourceDoc: 'DISCO_F303VC core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo144-nucleo-h743zi2',
    fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI2',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_h743zi2/build/harvest/plan.json',
    expectedFlagsHash: '3dad2a873e6ff6000c9b25e76ad5a8257afe2747e3b9c8d4b4bfa7179c30f562',
    sourceDoc: 'NUCLEO_H743ZI2 core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo144-nucleo-h743zi',
    fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_h743zi/build/harvest/plan.json',
    expectedFlagsHash: 'f9b2225cd9d77a42a5d69be714035bd2bf433c4b135d0258eeca5a001f916ad8',
    sourceDoc: 'NUCLEO_H743ZI core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genh7-generic-h745zitx',
    fqbn: 'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZITX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_h745zitx/build/harvest/plan.json',
    expectedFlagsHash: 'faab777d7ab18b07110e1969da8c428cd51b237404b72c4fd84203a0a2f49eb2',
    sourceDoc: 'GENERIC_H745ZITX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genh7-generic-h745zgtx',
    fqbn: 'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZGTX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_h745zgtx/build/harvest/plan.json',
    expectedFlagsHash: '224a822a0c395a013264cd26239e377cc0748ec845c0d2c14e0d93bc2a08c93e',
    sourceDoc: 'GENERIC_H745ZGTX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf2-generic-f207vgtx',
    fqbn: 'STMicroelectronics:stm32:GenF2:pnum=GENERIC_F207VGTX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f207vgtx/build/harvest/plan.json',
    expectedFlagsHash: 'b8d4aa79fc6686b84e260ec42f4e94344cd411430e382f56259afb1b778c0670',
    sourceDoc: 'GENERIC_F207VGTX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo144-nucleo-f767zi',
    fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_f767zi/build/harvest/plan.json',
    expectedFlagsHash: '2bb43f4170409c8887db4108b65f5c2e6d87963731059c2b79409b3db1a7be03',
    sourceDoc: 'NUCLEO_F767ZI core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo144-nucleo-f413zh',
    fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_f413zh/build/harvest/plan.json',
    expectedFlagsHash: '3683fd97a773a230ce1fc18b4c36f76faaec1844b24b613e725708b6f78464e7',
    sourceDoc: 'NUCLEO_F413ZH core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo32-nucleo-l432kc',
    fqbn: 'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_l432kc/build/harvest/plan.json',
    expectedFlagsHash: '7f019c7cb2660711c40fc2a6b5ab6e101a8dd2b57c0b3708677fcc364d5a7480',
    sourceDoc: 'NUCLEO_L432KC core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo32-nucleo-g431kb',
    fqbn: 'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_g431kb/build/harvest/plan.json',
    expectedFlagsHash: '99a52cb404174f4bc1c8bb12abff4121db4f5e837e32508b22146f324da64dda',
    sourceDoc: 'NUCLEO_G431KB core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf4-generic-f405rgtx',
    fqbn: 'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f405rgtx/build/harvest/plan.json',
    expectedFlagsHash: 'f593f21fd9133eeb7fd01986964e967aed433fd816344ac011114287b8a8e798',
    sourceDoc: 'GENERIC_F405RGTX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo64-nucleo-wb09ke',
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_wb09ke/build/harvest/plan.json',
    expectedFlagsHash: '9550a29be5d4d2372488dee930123f61d2a51f664a29a8075f781ccf0edfae15',
    sourceDoc: 'NUCLEO_WB09KE core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genwb0-generic-wb05kzvx',
    fqbn: 'STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_wb05kzvx/build/harvest/plan.json',
    expectedFlagsHash: 'f463b2bc44c5a590e9267627407e6f588a4811c81fd7e772225343ee6930ed8d',
    sourceDoc: 'GENERIC_WB05KZVX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-geng4-generic-g491retx',
    fqbn: 'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_g491retx/build/harvest/plan.json',
    expectedFlagsHash: 'f3e6b74c9f19ad7404e5a6247af55e4bb56136cad28cf069d41ec6901872a4e3',
    sourceDoc: 'GENERIC_G491RETX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-geng4-generic-g431kbtx',
    fqbn: 'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G431KBTX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_g431kbtx/build/harvest/plan.json',
    expectedFlagsHash: '1bdd6c6ca4824a6c43a7d4389be65873bb80e98cb090e3dcb7f5f140823d6449',
    sourceDoc: 'GENERIC_G431KBTX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf7-generic-f765iitx',
    fqbn: 'STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f765iitx/build/harvest/plan.json',
    expectedFlagsHash: '87e9c45a64b814c62a4cc7ac497912521828ea5926539c2c6036d147632f5646',
    sourceDoc: 'GENERIC_F765IITX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genh7-generic-h742iitx',
    fqbn: 'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_h742iitx/build/harvest/plan.json',
    expectedFlagsHash: '2717b16bebd5460f1bd154d5ab70c1f7675eb1156623ec36dd6554da1d71ac9f',
    sourceDoc: 'GENERIC_H742IITX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genh7-weactminih750vbtx',
    fqbn: 'STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/weactminih750vbtx/build/harvest/plan.json',
    expectedFlagsHash: '1fbc96e6dace189115181fc468591e88c66f753b1b98c2ec58ef4f6fbab09899',
    sourceDoc: 'WeActMiniH750VBTX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo144-nucleo-u575zi-q',
    fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_u575zi_q/build/harvest/plan.json',
    expectedFlagsHash: 'd8058f8e289e0032547170279a1199343b0dbc49550a994aad139ddab9560583',
    sourceDoc: 'NUCLEO_U575ZI_Q core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo144-nucleo-h563zi',
    fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_h563zi/build/harvest/plan.json',
    expectedFlagsHash: 'c23bfc58d5122193a039b9ef57b16ac9efd8747ec349c53066c49c441e3a5b41',
    sourceDoc: 'NUCLEO_H563ZI core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo144-nucleo-l552ze-q',
    fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_l552ze_q/build/harvest/plan.json',
    expectedFlagsHash: 'df6593488fcf767dffd7d44b4bd4df7e9576d85c51cbdfa49d08aeba441b837b',
    sourceDoc: 'NUCLEO_L552ZE_Q core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo144-nucleo-f756zg',
    fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_f756zg/build/harvest/plan.json',
    expectedFlagsHash: '73013ae44c7ef7afb9daea75c16b5b8e17d72f3ff20e8bdf67d0fde4e0ee8819',
    sourceDoc: 'NUCLEO_F756ZG core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-genf0-generic-f042f6px',
    fqbn: 'STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/generic_f042f6px/build/harvest/plan.json',
    expectedFlagsHash: '55a94911c3fc970f3a52d39703688c7923cf4a60582f058bf182b7de5d30821b',
    sourceDoc: 'GENERIC_F042F6PX core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo64-nucleo-f072rb',
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_f072rb/build/harvest/plan.json',
    expectedFlagsHash: '0fc58b556a46fef9af1dc7e8fcccee8f31516dc76eeb58fbe9d3d864a8fd2bbe',
    sourceDoc: 'NUCLEO_F072RB core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo64-nucleo-g071rb',
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_g071rb/build/harvest/plan.json',
    expectedFlagsHash: 'ebeda4655ae629dec30b0022e41541247a547ebb4552e4c58279f048747ad119',
    sourceDoc: 'NUCLEO_G071RB core pack plan.json (flagsHash)',
  },
  {
    slug: 'stm32-nucleo64-nucleo-f030r8',
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8',
    coreVersion: '2.12.0',
    flagsPlan: 'eval/m0/stm32/nucleo_f030r8/build/harvest/plan.json',
    expectedFlagsHash: '57b760d3315779e86d2a75b21c56fd0ebb94307dd4896b19343b13916e87f12c',
    sourceDoc: 'NUCLEO_F030R8 core pack plan.json (flagsHash)',
  },
];

// Header hints where the file name does not match the library name. Extra
// candidates are always also derived from the real installed file list.
const HEADER_HINTS = {
  'U8g2': ['U8g2lib.h'],
  'U8glib': ['U8glib.h'],
  'Time': ['TimeLib.h'],
  'Blynk': ['Blynk.h'],
  'ArduinoIoTCloud': ['ArduinoIoTCloud.h'],
  'WebSockets': ['WebSockets.h'],
  'ESPAsyncWebServer': ['ESPAsyncWebServer.h'],
  'AsyncMqttClient': ['AsyncMqttClient.h'],
  'TinyGSM': ['TinyGsmClient.h'],
  'GSM': ['GSM.h'],
  'Keypad': ['Keypad.h'],
  'Encoder': ['Encoder.h'],
  'Bounce2': ['Bounce2.h'],
  'TM1637': ['TM1637Display.h'],
  'LedControl': ['LedControl.h'],
  'Streaming': ['Streaming.h'],
  'AccelStepper': ['AccelStepper.h'],
  'Adafruit FONA Library': ['Adafruit_FONA.h'],
  'Adafruit GPS Library': ['Adafruit_GPS.h'],
  'Adafruit MQTT Library': ['Adafruit_MQTT.h'],
  'Adafruit DotStar': ['Adafruit_DotStar.h'],
  'Adafruit LIS3DH': ['Adafruit_LIS3DH.h'],
  'Adafruit TSL2591 Library': ['Adafruit_TSL2591.h'],
  'Adafruit APDS9960 Library': ['Adafruit_APDS9960.h'],
  'Adafruit BNO055': ['Adafruit_BNO055.h'],
  'Adafruit BME680 Library': ['Adafruit_BME680.h'],
  'Adafruit VEML7700 Library': ['Adafruit_VELLE7700.h', 'Adafruit_VEML7700.h'],
  'ModbusMaster': ['ModbusMaster.h'],
  'SimpleTimer': ['SimpleTimer.h'],
  'MsTimer2': ['MsTimer2.h'],
  'NeoGPS': ['NMEAGPS.h'],
  'TinyGPSPlus': ['TinyGPS++.h'],
  'RTCZero': ['RTCZero.h'],
  'Arduino Low Power': ['LowPower.h'],
  'ArduinoOTA': ['ArduinoOTA.h'],
  'ArduinoECCX08': ['ArduinoECCX08.h'],
  'ArduinoBearSSL': ['ArduinoBearSSL.h'],
  'ArduinoMqttClient': ['ArduinoMqttClient.h'],
  'WiFiManager': ['WiFiManager.h'],
  'WiFi101': ['WiFi101.h'],
  'WiFi': ['WiFi.h'],
  'Ethernet': ['Ethernet.h'],
  'ArduinoBLE': ['ArduinoBLE.h'],
  'ThingSpeak': ['ThingSpeak.h'],
  'DS3231': ['DS3231.h'],
  'TFT_eSPI': ['TFT_eSPI.h'],
  'lvgl': ['lvgl.h'],
  'WS2812FX': ['WS2812FX.h'],
  'CircularBuffer': ['CircularBuffer.h'],
  'AltSoftSerial': ['AltSoftSerial.h'],
  'Sensirion SHT31': ['SHT31.h'],
  'Arduino Modbus': ['Modbus.h'],
  'Arduino MQTT': ['ArduinoMQTT.h'],
  'Adafruit PN532 Library': ['Adafruit_PN532.h'],
};

// Pinned versions documented by main's own stores (web/libraries.json is the
// browser catalogue derived from those stores). Used where it records a real
// pin; otherwise the pinned version comes from the local Library Manager index.
function documentedPins() {
  const out = new Map();
  const p = path.join(MAIN, 'web/libraries.json');
  if (!fs.existsSync(p)) return out;
  for (const e of readJson(p).entries || []) {
    if (!e.name || !e.version) continue;
    const cur = out.get(e.name) || { any: null, byFamily: new Map(), byFlags: new Map() };
    if (!cur.any) cur.any = e.version;
    const list = cur.byFamily.get(e.family) || [];
    if (!list.includes(e.version)) list.push(e.version);
    cur.byFamily.set(e.family, list);
    if (e.flagsHash) cur.byFlags.set(e.flagsHash, e.version);
    out.set(e.name, cur);
  }
  return out;
}

function compareSemver(a, b) {
  const key = (v) => String(v).split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = key(a), y = key(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  }
  return 0;
}

function semverMax(versions) {
  return [...versions].sort(compareSemver).pop();
}

function pinCandidates(name, rowVersion, spec, pins, indexInfo, versionSets) {
  const valid = versionSets.get(name) || new Set();
  const out = [];
  const add = (v) => { if (v && valid.has(v) && !out.includes(v)) out.push(v); };
  add(rowVersion);
  const p = pins.get(name);
  if (p) {
    if (p.byFlags.has(spec.expectedFlagsHash)) add(p.byFlags.get(spec.expectedFlagsHash));
    const fam = p.byFamily.get(spec.family);
    if (fam && fam.length) {
      for (const v of [...fam].sort(compareSemver).reverse()) add(v);
    }
    add(p.any);
  }
  if (indexInfo?.version) add(indexInfo.version);
  // Exact-name Library Manager release fallbacks for API drift. Source stays
  // byte-for-byte unmodified; only the pinned release changes.
  //   Blynk 1.4.0 requires private template defines; 0.6.1 builds with the
  //   generic Arduino Client API.
  //   ArduinoOTA >=1.0.9 uses STM32 HAL flash enums absent from newer STM32
  //   core families; the official 1.0.8 release avoids them.
  const FALLBACK_VERSIONS = { Blynk: ['0.6.1'], ArduinoOTA: ['1.0.8'] };
  for (const v of FALLBACK_VERSIONS[name] || []) add(v);
  return out;
}

function libraryIndex() {
  const idx = readJson(LIBRARY_INDEX);
  const map = new Map();
  const versions = new Map();
  for (const l of idx.libraries || []) {
    if (!l.name) continue;
    // The index lists a library's releases oldest -> newest; the last entry is
    // the newest indexed release. Keep the full version set for real pins.
    map.set(l.name, l);
    if (l.version) {
      if (!versions.has(l.name)) versions.set(l.name, new Set());
      versions.get(l.name).add(l.version);
    }
  }
  map.versions = versions;
  return map;
}

function props(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][\w.]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function walk(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const go = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['examples', 'extras', 'tests', 'test', 'fontconvert', '.git'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) go(p);
      else if (!exts || exts.some((x) => e.name.toLowerCase().endsWith(x))) out.push(p);
    }
  };
  go(dir);
  return out.sort();
}

function canonicalDirHash(dir) {
  const h = crypto.createHash('sha256');
  for (const f of walk(dir)) {
    const rel = path.relative(dir, f).split(path.sep).join('/');
    h.update(rel + '\0');
    h.update(fs.readFileSync(f));
  }
  return h.digest('hex');
}

function sourceEvidence(dir, name, version) {
  const zipName = `${path.basename(dir)}-${version}.zip`;
  const zip = path.join(STAGING_ZIPS, zipName);
  if (fs.existsSync(zip)) {
    return { sourceSha256: sha256(fs.readFileSync(zip)), sourceHashKind: 'arduino-cli-downloaded-zip',
      sourceArtifact: zipName, sourceVersion: version };
  }
  // Core-bundled libraries have no downloaded zip: hash their real source tree.
  const p = props(path.join(dir, 'library.properties'));
  return { sourceSha256: canonicalDirHash(dir), sourceHashKind: 'installed-source-tree',
    sourceArtifact: `${name}@${version}${p.version ? '' : ''}`, sourceVersion: version || p.version || null };
}

function installedDir(name) {
  const root = path.join(SCRATCH, 'libraries');
  if (!fs.existsSync(root)) return null;
  const target = norm(name);
  const dirs = fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => { try { return fs.statSync(path.join(root, e.name)).isDirectory(); } catch { return false; } })
    .map((e) => path.join(root, e.name));
  for (const d of dirs) {
    if (props(path.join(d, 'library.properties')).name === name) return d;
  }
  for (const d of dirs) if (norm(path.basename(d)) === target) return d;
  for (const d of dirs) if (norm(props(path.join(d, 'library.properties')).name || '') === target) return d;
  return null;
}

export function candidateHeaders(dir, name) {
  const out = [];
  // Respect the library's declared public header first.
  const declared = String(props(path.join(dir, 'library.properties')).includes || '')
    .split(',').map((h) => h.trim()).filter((h) => /\.h(pp|xx)?$/i.test(h));
  for (const h of [...declared, ...(HEADER_HINTS[name] || [])]) if (!out.includes(h)) out.push(h);
  const base = norm(name);
  const tokens = name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t && !['library', 'arduino', 'by', 'the'].includes(t));
  const headers = walk(dir, ['.h', '.hpp', '.hh', '.hxx'])
    .map((f) => path.relative(dir, f).split(path.sep).join('/'))
    // Platform-only fold-outs are not Arduino public headers.
    .filter((h) => !/^(linux|extras|examples|tests?|scripts|docs)\//i.test(h));
  // Prefer shallow headers whose file name contains the library-name tokens.
  const scored = headers.map((h) => {
    const bn = norm(path.basename(h).replace(/\.[^.]+$/, ''));
    const hits = tokens.filter((t) => bn.includes(t)).length;
    return {
      h, depth: h.split('/').length,
      match: bn === base ? 0 : (hits ? -hits : 2),
    };
  }).sort((a, b) => a.match - b.match || a.depth - b.depth || a.h.localeCompare(b.h));
  for (const s of scored) if (!out.includes(s.h)) out.push(s.h);
  // Include-path form: a subdirectory header may need its subdir prefix.
  const withDirs = [];
  for (const h of out) {
    withDirs.push(h);
    if (h.includes('/')) withDirs.push(path.basename(h));
  }
  return [...new Set(withDirs)].slice(0, 8);
}

export function compileCanary(spec, key, dir, header) {
  // Optional warm-build mode: one sketch/build path per board lets arduino-cli
  // reuse the already-compiled core objects across library canaries. Each
  // library still compiles its own real GCC objects with the exact FQBN flags.
  const shared = process.env.PACK100_SHARED_BUILD === '1';
  const sketchDir = path.join(SCRATCH, 'sketches', spec.slug, shared ? 'canary' : key);
  const buildDir = path.join(SCRATCH, 'build', spec.slug, shared ? 'canary' : key);
  const sketchName = shared ? 'canary' : key;
  if (!shared) {
    fs.rmSync(sketchDir, { recursive: true, force: true });
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
  fs.mkdirSync(sketchDir, { recursive: true });
  fs.mkdirSync(buildDir, { recursive: true });
  if (shared) {
    // A shared build reuses the board's core artifacts, but this library's
    // cached objects must be rebuilt when a fallback pin version is installed.
    fs.rmSync(path.join(buildDir, 'libraries', path.basename(dir)), { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(sketchDir, `${sketchName}.ino`),
    `// pack100-stm real canary for ${key} (unmodified installed library).\n` +
    `#include <Arduino.h>\n#include <${header}>\nvoid setup() {}\nvoid loop() {}\n`);
  // Cap parallel TU compiles (PACK100_JOBS, default 4; 0 = arduino-cli
  // default = all cores). The unbounded default spawns a cc1plus swarm that
  // contributed to host OOM kills when several boards build at once.
  const jobs = parseInt(process.env.PACK100_JOBS ?? '4', 10) || 0;
  const r = spawnSync(CLI, [
    '--config-file', CONFIG, 'compile', ...(jobs ? ['-j', String(jobs)] : []), '--fqbn', spec.fqbn,
    '--build-path', buildDir, '--libraries', path.join(SCRATCH, 'libraries'), sketchDir,
  ], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 180000 });
  if (r.status !== 0) {
    return { ok: false, error: `arduino-cli compile failed for header ${header}: ${String(r.stderr || r.stdout || '').slice(-280)}` };
  }
  const ccPath = path.join(buildDir, 'compile_commands.json');
  if (!fs.existsSync(ccPath)) return { ok: false, error: `no compile_commands.json for header ${header}` };
  const cc = readJson(ccPath);
  const srcRoot = fs.realpathSync(dir);
  const entries = cc.filter((e) => {
    const f = fs.existsSync(e.file) ? fs.realpathSync(e.file) : e.file;
    return f.startsWith(srcRoot + path.sep);
  });
  const hasTUs = walk(dir, ['.cpp', '.c', '.cc', '.S']).length > 0;
  if (!entries.length && hasTUs) return { ok: false, error: `no objects from library for header ${header}` };
  return { ok: true, entries, buildDir };
}

function flagsForSpec(spec) {
  const p = path.join(MAIN, spec.flagsPlan);
  if (fs.existsSync(p)) return readJson(p);
  // Harvest plan may not be retained for newer boards; the published core
  // pack's plan.json carries the same abiFlags/defines and flagsHash.
  const reg = readJson(path.join(MAIN, 'data/fqbns.json'));
  const board = reg.fqbns.find((b) => b.slug === spec.slug);
  if (!board?.corePack?.path) throw new Error(`missing flags plan ${spec.flagsPlan} and no corePack path for ${spec.slug}`);
  const packPath = path.join(MAIN, board.corePack.path);
  const d = deserializePack(fs.readFileSync(packPath));
  if (d.plan?.flagsHash !== spec.expectedFlagsHash) throw new Error(`core pack flagsHash drift for ${spec.slug}: ${d.plan?.flagsHash} != ${spec.expectedFlagsHash}`);
  return { flags: d.plan.abiFlags || [], defines: d.plan.defines || [], includes: d.plan.includes || [] };
}

function buildPack(spec, name, version, dir, compile, source) {
  const srcRoot = fs.realpathSync(dir);
  const files = {};
  const sourceHashes = {};
  const sources = [];
  let objects = 0;
  for (const e of compile.entries) {
    const oi = e.arguments.indexOf('-o');
    if (oi < 0 || !e.arguments[oi + 1]) throw new Error(`no -o for ${e.file}`);
    const obj = e.arguments[oi + 1];
    if (!fs.existsSync(obj)) throw new Error(`GCC object missing: ${obj}`);
    const rel = path.relative(srcRoot, fs.realpathSync(e.file)).split(path.sep).join('/');
    files[`obj/${name}/${rel}.o`] = fs.readFileSync(obj);
    sourceHashes[rel] = sha256(fs.readFileSync(obj));
    sources.push(rel);
    objects++;
  }
  const headers = walk(dir, ['.h', '.hpp', '.hh', '.hxx']);
  for (const h of headers) {
    const rel = path.relative(dir, h).split(path.sep).join('/');
    const buf = fs.readFileSync(h);
    files[`include/${name}/${rel}`] = buf;
    sourceHashes[rel] = sha256(buf);
  }
  const propsFile = path.join(dir, 'library.properties');
  if (fs.existsSync(propsFile)) files['library.properties'] = fs.readFileSync(propsFile);
  const lic = ['LICENSE', 'LICENSE.txt', 'license.txt', 'COPYING'].map((n) => path.join(dir, n)).find((p) => fs.existsSync(p));
  if (lic) files['LICENSE'] = fs.readFileSync(lic);

  // Every object member must be declared in plan.json, not merely present in
  // meta.files. Older published packs omitted this; new/versioned packs must
  // not repeat it (published packs are immutable and are never rewritten).
  const objectNames = Object.keys(files).filter((p) => p.startsWith('obj/') && p.endsWith('.o')).sort();
  if (objectNames.length !== objects) {
    throw new Error(`object declaration drift for ${name}@${version}: ${objectNames.length} members vs ${objects} built`);
  }
  const flags = flagsForSpec(spec);
  const plan = {
    schema: 1, kind: 'lib', name, version, family: 'stm32', fqbn: spec.fqbn,
    coreVersion: spec.coreVersion, flagsHash: spec.expectedFlagsHash,
    abiFlags: flags.flags || flags.abiFlags || [], defines: flags.defines || [],
    includes: flags.includes || [], source: sources,
    objects: objectNames,
    artifacts: { headers: `include/${name}`, objects: objectNames },
    steps: [{ id: 'lib-compile', tool: 'arm-none-eabi-g++',
      argv: ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}'] }],
    notes: [
      `Objects built by the pinned GCC via arduino-cli for ${spec.fqbn}; headers copied verbatim from the pinned, unmodified library source.`,
      `ABI flags/defines read from ${spec.sourceDoc}; flagsHash recomputed from the canonical serializer, never hand-added.`,
    ],
  };
  if (flagsHash({ flags: plan.abiFlags, defines: plan.defines }) !== spec.expectedFlagsHash) {
    throw new Error('flagsHash drift from documented artifact — refusing to build');
  }
  const declared = verifyPackObjectsDeclared(plan, files);
  if (!declared.ok) {
    throw new Error(`refusing pack with undeclared/phantom objects for ${name}@${version}: ` +
      `undeclared=${declared.undeclared.join(',') || 'none'} phantom=${declared.phantom.join(',') || 'none'}`);
  }
  const meta = {
    schema: 1, kind: 'lib', name, version, family: 'stm32', fqbn: spec.fqbn,
    coreVersion: spec.coreVersion, flagsHash: spec.expectedFlagsHash,
    arduinoCliVersion: '1.5.1', builtAt: '1970-01-01T00:00:00.000Z',
    architectures: propsFile && fs.existsSync(propsFile) ? (props(propsFile).architectures || '*') : '*',
    license: lic ? 'see LICENSE member' : 'unspecified',
    sourceHashes, counts: { headers: headers.length, objects },
    files: fileHashes({ ...files, 'plan.json': planBytes(plan) }),
  };
  const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: spec.expectedFlagsHash });
  if (!v.ok) throw new Error(`refusing unverified pack: ${v.errors.join('; ')}`);
  const dirOut = path.join(OUT, 'dist/packs100/stm32', spec.slug, norm(name), version, spec.expectedFlagsHash.slice(0, 8));
  fs.mkdirSync(dirOut, { recursive: true });
  const packPath = path.join(dirOut, 'pack.tar.br');
  fs.writeFileSync(packPath, buf);
  fs.writeFileSync(path.join(dirOut, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  fs.writeFileSync(path.join(dirOut, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  return {
    path: packPath,
    repoPath: path.relative(OUT, packPath),
    sha256: sha256(buf), bytes: buf.length, version,
    flagsHash: spec.expectedFlagsHash, objects, headers: headers.length,
    ...source,
    verified: true,
    fqbn: spec.fqbn, coreVersion: spec.coreVersion,
  };
}

function installPinned(name, version, indexByName) {
  const info = indexByName.get(name);
  if (!info) return { ok: false, reason: `no Library Manager index entry for ${name}@${version}` };
  if (!info.url || !info.archiveFileName) return { ok: false, reason: `index entry for ${name}@${version} has no download URL` };
  const r = spawnSync(CLI, ['--config-file', CONFIG, 'lib', 'install', '--no-deps', `${name}@${version}`],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 180000 });
  if (r.status !== 0) {
    const text = String(r.stderr || r.stdout || '').slice(-280);
    return { ok: false, reason: `arduino-cli lib install ${name}@${version} failed: ${text}` };
  }
  const dir = installedDir(name);
  if (!dir) return { ok: false, reason: `installed directory not found for ${name}@${version}` };
  return { ok: true, dir };
}

// Test/debug knobs: PACK100_ONLY="Name,Name" and PACK100_LIMIT=N only affect
// which installable rows are attempted; a full run uses neither.
const ONLY = process.env.PACK100_ONLY ? new Set(process.env.PACK100_ONLY.split(',')) : null;
const SLUGS = process.env.PACK100_SLUGS ? new Set(process.env.PACK100_SLUGS.split(',')) : null;
const LIMIT = parseInt(process.env.PACK100_LIMIT || '0', 10) || 0;
const START = parseInt(process.env.PACK100_START || '0', 10) || 0;
// In chunk mode only packs + progress are written; a final full run writes the
// manifests/reports from the accumulated progress.
// PACK100_WRITE=1 lets a selective retry (PACK100_ONLY/SLUGS) still write the
// updated manifests/reports; a full build writes them without it.
const CHUNK = Boolean(ONLY || LIMIT || START) && process.env.PACK100_WRITE !== '1';

function buildAll() {
  fs.mkdirSync(SCRATCH, { recursive: true });
  fs.mkdirSync(path.join(SCRATCH, 'libraries'), { recursive: true });
  if (!fs.existsSync(CONFIG)) throw new Error(`missing scratch config ${CONFIG}`);
  const indexByName = libraryIndex();
  const versionSets = indexByName.versions || new Map();
  const pins = documentedPins();
  const progressPath = process.env.PACK100_PROGRESS || path.join(SCRATCH, 'pack100-progress.json');
  const progress = fs.existsSync(progressPath) ? readJson(progressPath) : {};
  const summary = [];

  for (const spec of FQBNS) {
    if (SLUGS && !SLUGS.has(spec.slug)) continue;
    const manifest = readJson(path.join(MAIN, `data/fqbns/${spec.slug}/libraries.json`));
    const rows = manifest.rows.map((r) => ({ ...r }));
    const reportRows = [];
    console.log(`\n=== ${spec.slug} (${spec.fqbn}) flagsHash ${spec.expectedFlagsHash} ===`);
    let attempted = 0;
    for (const row of rows) {
      if (row.status !== 'installable-not-packed') {
        if (row.status === 'packed' && row.pack) {
          // The 18 real packs inherited from main have no explicit source-sha
          // field: derive one from the pack's own embedded sourceHashes so the
          // manifest still records a real, recomputable source identity.
          const d = deserializePack(fs.readFileSync(row.pack.path));
          row.pack.sourceSha256 = sha256(Buffer.from(canonicalJSON(d.meta.sourceHashes || {})));
          row.pack.sourceHashKind = 'embedded-in-main-pack';
          row.pack.sourceArtifact = `${row.pack.repoPath} :: meta.sourceHashes`;
          row.pack.sourceVersion = row.pack.version;
        }
        reportRows.push({ rank: row.rank, name: row.name, status: row.status,
          reason: row.reason, pack: row.pack ? { repoPath: row.pack.repoPath, bytes: row.pack.bytes,
            sha256: row.pack.sha256, flagsHash: row.pack.flagsHash, version: row.pack.version,
            sourceSha256: row.pack.sourceSha256 } : null });
        continue;
      }
      const idx = attempted++;
      if ((ONLY && !ONLY.has(row.name)) || (START && idx + 1 < START) || (LIMIT && idx + 1 > START + LIMIT)) {
        reportRows.push({ rank: row.rank, name: row.name, status: row.status,
          reason: row.reason, pack: null });
        continue;
      }
      const key = norm(row.name);
      const progressKey = `${spec.slug}:${key}`;
      if (progress[progressKey] && progress[progressKey].ok) {
        const rec = progress[progressKey];
        row.status = 'packed';
        // Progress stores source evidence at the record level; merge it into
        // the pack object so every manifest row carries a real source sha256.
        row.pack = { ...rec.pack,
          sourceSha256: rec.sourceSha256, sourceHashKind: rec.sourceHashKind,
          sourceArtifact: rec.sourceArtifact, sourceVersion: rec.sourceVersion };
        row.reason = rec.reason;
        reportRows.push({ rank: row.rank, name: row.name, status: 'packed', ...rec });
        console.log(`  RESUME  ${row.name}`);
        continue;
      }
      if (process.env.PACK100_SKIP_FAILED === '1' && progress[progressKey] && progress[progressKey].ok === false) {
        const rec = progress[progressKey];
        row.status = 'installable-not-packed';
        row.pack = null;
        row.reason = rec.reason;
        const failure = String(rec.reason || '').replace(/^Installed\/pinned library exists but no real pack:\s*/, '').slice(0, 400);
        row.failure = { stage: 'pack100-stm', message: failure };
        reportRows.push({ rank: row.rank, name: row.name, status: 'installable-not-packed',
          version: null, sourceKind: null, reason: row.reason, failure: row.failure });
        console.log(`  RESUME-FAIL ${row.name}`);
        continue;
      }
      const indexed = indexByName.get(row.name);
      const versions = indexByName.versions || new Map();
      const coreBundled = !indexed || CORE_BUNDLED.has(row.name);
      let candidates = coreBundled ? [null] : pinCandidates(row.name, row.version, spec, pins, indexed, versions);
      let version = candidates[0];
      let dir = null;
      let sourceKind = null;
      let failure = null;
      try {
        if (coreBundled) {
          // Core-bundled libraries are pinned to the installed STM32 core (the
          // same versions main's real F411 store uses). Use the real core
          // source directly. Do NOT copy into scratch/libraries: the core copy
          // wins include resolution and a scratch copy would never be compiled.
          const coreDir = path.join(CORE_LIBS, row.name);
          if (!fs.existsSync(coreDir)) throw new Error(`${row.name}: no Library Manager index entry and no core-bundled library`);
          dir = coreDir;
          sourceKind = 'core-bundled@2.12.0';
          version = props(path.join(coreDir, 'library.properties')).version || 'core-2.12.0';
        }
        if (!candidates.length) throw new Error(`no real pinned version for ${row.name}`);
        let compiled = null;
        let lastError = '';
        for (const cand of candidates) {
          if (!coreBundled) {
            version = cand;
            const got = installPinned(row.name, version, indexByName);
            if (!got.ok) { lastError = got.reason; continue; }
            dir = got.dir;
            sourceKind = `arduino-cli@${version}`;
          }
          const headers = candidateHeaders(dir, row.name);
          if (!headers.length) { lastError = 'no header found in installed library source'; continue; }
          for (const h of headers) {
            const r = compileCanary(spec, key, dir, h);
            if (r.ok) { compiled = r; break; }
            lastError = r.error;
          }
          if (compiled) break;
        }
        if (!compiled) throw new Error(candidates.length > 1 ? `all versions/header candidates failed (${candidates.join(', ')}): ${lastError}` : `all header candidates failed: ${lastError}`);
        // Record the version actually installed in scratch (a dependency pin may
        // have installed a different version than the requested one).
        const installedVersion = props(path.join(dir, 'library.properties')).version || version;
        const source = sourceEvidence(dir, row.name, installedVersion);
        const pack = buildPack(spec, row.name, installedVersion, dir, compiled, {
          ...source, sourceKind: `${sourceKind} (requested ${version})`,
          requestedVersion: version,
        });
        version = installedVersion;
        row.status = 'packed';
        row.pack = pack;
        row.reason = `Real library pack: ${pack.objects} GCC object(s), ${pack.headers} verbatim header(s); installed ${sourceKind}, compiled by arduino-cli for ${spec.fqbn}; flagsHash read from ${spec.sourceDoc}.`;
        const rec = { ok: true, version, sourceKind, sourceSha256: pack.sourceSha256,
          sourceHashKind: pack.sourceHashKind, sourceArtifact: pack.sourceArtifact,
          pack: { path: pack.path, repoPath: pack.repoPath, sha256: pack.sha256, bytes: pack.bytes,
            version: pack.version, flagsHash: pack.flagsHash, objects: pack.objects,
            headers: pack.headers, verified: true, fqbn: pack.fqbn, coreVersion: pack.coreVersion },
          reason: row.reason };
        progress[progressKey] = rec;
        reportRows.push({ rank: row.rank, name: row.name, status: 'packed',
          version, sourceKind, sourceSha256: pack.sourceSha256, sourceHashKind: pack.sourceHashKind,
          sourceArtifact: pack.sourceArtifact, pack: rec.pack, reason: row.reason });
        console.log(`  PACKED   ${row.name}@${version} -> ${pack.bytes} B (${pack.objects} obj / ${pack.headers} hdr)`);
      } catch (e) {
        failure = String(e.message || e).slice(0, 400);
        row.status = 'installable-not-packed';
        row.pack = null;
        row.reason = `Installed/pinned library exists but no real pack: ${failure}`;
        row.failure = { stage: 'pack100-stm', message: failure };
        reportRows.push({ rank: row.rank, name: row.name, status: 'installable-not-packed',
          version: version || null, sourceKind: sourceKind || null, reason: row.reason, failure: row.failure });
        progress[progressKey] = { ok: false, reason: row.reason };
        console.log(`  NOT PACKED ${row.name}: ${failure.slice(0, 140)}`);
      }
      writeJson(progressPath, progress);
    }
    if (!CHUNK) {
      const counts = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
      for (const r of rows) counts[r.status]++;
      manifest.counts = counts;
      manifest.rows = rows;
      manifest.generatedAt = new Date().toISOString();
      manifest.source = 'data/top-100-libraries.json canonical order; packed rows are real, offline-verified packs built in the pack100-stm worktree; failures keep named reasons.';
      manifest.note = 'Evaluation manifest only. No L2/ready claim. A packed row is backed by a real pack.tar.br with recomputed sha256/bytes and the FQBN flagsHash; it is not a browser download.';
      manifest.libraryFlagsHash = counts.packed > 0
        ? rows.find((r) => r.status === 'packed').pack.flagsHash : null;
      writeJson(path.join(OUT, `data/fqbns/${spec.slug}/libraries.json`), manifest);

      const bytes = rows.filter((r) => r.status === 'packed').reduce((a, r) => a + r.pack.bytes, 0);
      const failures = reportRows.filter((r) => r.status === 'installable-not-packed');
      const report = {
        schema: 1, slug: spec.slug, fqbn: spec.fqbn, family: 'stm32',
        coreVersion: spec.coreVersion, flagsHash: spec.expectedFlagsHash,
        flagsSource: spec.sourceDoc, generatedAt: new Date().toISOString(),
        claim: 'No L2/ready claim. Filesystem/ABI evidence only.',
        counts, packedBytes: bytes,
        packedNames: reportRows.filter((r) => r.status === 'packed').map((r) => r.name),
        failures: failures.map((r) => ({ rank: r.rank, name: r.name, version: r.version, reason: r.reason })),
        rows: reportRows,
      };
      writeJson(path.join(OUT, `eval/pack100/${spec.slug}.json`), report);
      summary.push({ slug: spec.slug, fqbn: spec.fqbn, flagsHash: spec.expectedFlagsHash, counts, packedBytes: bytes,
        failures: failures.map((r) => ({ name: r.name, reason: r.reason })) });
    }
  }
  if (!CHUNK && !process.env.PACK100_ONLY) {
    writeJson(path.join(OUT, 'eval/pack100/summary.json'), {
      schema: 1, generatedAt: new Date().toISOString(),
      claim: 'No L2/ready claim. Filesystem/ABI evidence only.',
      totalRows: 200,
      totalPacked: summary.reduce((a, s) => a + s.counts.packed, 0),
      totalBytes: summary.reduce((a, s) => a + s.packedBytes, 0), fqbns: summary,
    });
    console.log('\n=== summary ===');
    for (const s of summary) console.log(`${s.slug}: packed=${s.counts.packed} not-packed=${s.counts['installable-not-packed']} na=${s.counts['not-applicable-to-family']} bytes=${s.packedBytes}`);
  }
}

if (process.argv[1] && path.basename(process.argv[1]) === 'build-pack100-stm.mjs') buildAll();
