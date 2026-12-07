import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { preprocess } from '../web/preprocess.js';
import { checkAvrAssemblyTabs } from '../web/asm-check.js';
import { parseDiagnostics } from '../web/diagnostics.js';
import { resolvePlatformioProject } from '../web/platformio.js';
import { buildLittleFsImage } from '../web/littlefs-writer.js';
import { parseIntelHex } from '../web/flasher.js';

test('preprocess accepts .S and .s assembly tabs alongside .ino/.cpp/.c/.h', () => {
  const res = preprocess([
    { name: 'main.ino', source: 'void setup() {}\nvoid loop() {}\n' },
    { name: 'fast.S', source: '.global fast_fn\nfast_fn:\n  ret\n' },
    { name: 'raw.s', source: '.global raw_fn\nraw_fn:\n  nop\n' },
    { name: 'helper.cpp', source: 'int helper() { return 1; }\n' },
    { name: 'helper.h', source: 'int helper();\n' },
  ]);
  assert.deepEqual(res.tus, ['helper.cpp']);
  assert.deepEqual(res.asmTus, ['fast.S', 'raw.s']);
  assert.deepEqual(res.headers, ['helper.h']);
});

test('preprocess handles multi-line signatures, default arguments, #if guards, and nested paths', () => {
  const res = preprocess([
    {
      name: 'main.ino',
      source: [
        '#ifdef USE_HELPER',
        'int addScaled(',
        '  int a,',
        '  int scale = 2',
        ') {',
        '  return a * scale;',
        '}',
        '#endif',
        'void setup() {}',
        'void loop() {}',
      ].join('\n'),
    },
    { name: 'src/motor.h', source: 'void motorInit();\n' },
    { name: 'src/motor.cpp', source: '#include "motor.h"\nvoid motorInit() {}\n' },
  ]);
  assert.deepEqual(res.tus, ['src/motor.cpp']);
  assert.deepEqual(res.headers, ['src/motor.h']);
  assert.ok(res.source.includes('#ifdef USE_HELPER\nint addScaled(int a, int scale = 2);\n#endif'), 'prototype keeps #if guard and default arg');
  assert.ok(res.source.includes('int addScaled(int a, int scale) {'), 'definition strips default arg');
  assert.throws(() => preprocess([{ name: '../bad.ino', source: '' }]), /invalid tab name/);
  assert.throws(() => preprocess([{ name: '/abs.ino', source: '' }]), /invalid tab name/);
});

test('preprocess switches to sdk framework when only .c/.cpp/.h tabs are present', () => {
  const picoSdk = preprocess([
    { name: 'main.c', source: '#include "pico/stdlib.h"\nint main(void) { return 0; }\n' },
  ]);
  assert.equal(picoSdk.framework, 'sdk');
  assert.equal(picoSdk.source, '');
  assert.deepEqual(picoSdk.tus, ['main.c']);

  const espIdf = preprocess([
    { name: 'main/main.c', source: '#include "freertos/FreeRTOS.h"\nvoid app_main(void) {}\n' },
  ]);
  assert.equal(espIdf.framework, 'sdk');
  assert.equal(espIdf.source, '');
  assert.deepEqual(espIdf.tus, ['main/main.c']);
});

test('resolvePlatformioProject maps Arduino, ESP-IDF, Pico-SDK, and rejects unsupported frameworks', () => {
  const ini = [
    '[platformio]',
    'default_envs = esp32_arduino',
    '[env:esp32_arduino]',
    'platform = espressif32',
    'board = esp32dev',
    'framework = arduino',
    'build_flags = -DDEBUG=1 -Os',
    'lib_deps =',
    '  adafruit/Adafruit SSD1306@^2.5.7',
    '  ArduinoJson',
    '[env:pico_sdk]',
    'board = pico2w',
    'framework = picosdk',
    'extra_scripts = pre:gen.py',
    '[env:bad_fw]',
    'board = uno',
    'framework = zephyr',
  ].join('\n');

  const ard = resolvePlatformioProject({
    iniText: ini,
    files: [{ name: 'src/main.cpp', source: 'void setup(){}\nvoid loop(){}\n' }],
  });
  assert.equal(ard.fqbn, 'esp32:esp32:esp32');
  assert.equal(ard.framework, 'arduino');
  assert.deepEqual(ard.optionTokens, ['-DDEBUG=1', '-Os']);
  assert.deepEqual(ard.libNames, ['Adafruit SSD1306', 'ArduinoJson']);
  assert.deepEqual(ard.warnings, []);

  const pico = resolvePlatformioProject({
    iniText: ini,
    env: 'pico_sdk',
    files: [{ name: 'src/main.c', source: 'int main(void){return 0;}\n' }],
  });
  assert.equal(pico.fqbn, 'rp2040:rp2040:rpipico2w');
  assert.equal(pico.framework, 'sdk');
  assert.equal(pico.warnings.length, 1);
  assert.ok(pico.warnings[0].includes('extra_scripts'));

  assert.throws(
    () => resolvePlatformioProject({ iniText: ini, env: 'bad_fw', files: [] }),
    /E_PIO_UNSUPPORTED_FRAMEWORK/,
  );

  const fsIni = [
    '[env]',
    'monitor_speed = 115200',
    '[env:esp32_fs]',
    'board = esp32-s3-devkitc-1',
    'framework = espidf',
    'board_build.filesystem = littlefs',
    'board_build.partitions = default_8MB.csv',
    'board_build.f_cpu = 240000000L',
    'board_build.flash_mode = qio',
    'board_build.f_flash = 80000000L',
    'board_upload.flash_size = 8MB',
    'upload_speed = 921600',
    'build_flags = -DENABLE_WIFI -Os',
    'build_unflags = -Os',
    'lib_deps = ArduinoJson, FastLED',
    'lib_ignore = FastLED',
  ].join('\n');

  const fsProj = resolvePlatformioProject({
    iniText: fsIni,
    files: [
      { name: 'src/main.c', source: 'void app_main(void){}\n' },
      { name: 'data/index.html', source: '<h1>Hello</h1>' },
    ],
  });
  assert.equal(fsProj.fqbn, 'esp32:esp32:esp32s3');
  assert.equal(fsProj.framework, 'sdk');
  assert.deepEqual(fsProj.optionTokens, ['-DENABLE_WIFI']);
  assert.deepEqual(fsProj.libNames, ['ArduinoJson']);
  assert.equal(fsProj.monitorSpeed, 115200);
  assert.equal(fsProj.uploadSpeed, 921600);
  assert.deepEqual(fsProj.boardOptions, {
    PartitionScheme: 'default_8MB',
    CPUFreq: '240',
    FlashMode: 'qio',
    FlashFreq: '80',
    FlashSize: '8MB',
  });
  assert.equal(fsProj.filesystem.type, 'littlefs');
  assert.equal(fsProj.filesystem.scheme, 'default_8MB');
  assert.equal(fsProj.filesystem.dataFiles.length, 1);
  assert.equal(fsProj.filesystem.dataFiles[0].name, 'index.html');
});

test('buildLittleFsImage produces valid LittleFS v2.1 superblock and file entries', () => {
  const img = buildLittleFsImage([
    { name: 'config.json', bytes: new TextEncoder().encode('{"ok":true}') },
    { name: 'big.bin', bytes: new Uint8Array(2048).fill(0xab) },
  ], { size: 0x10000, blockSize: 4096 });
  assert.equal(img.length, 0x10000);
  // Superblock magic "littlefs" appears in block 0 and block 1
  const block0 = new TextDecoder('latin1').decode(img.subarray(0, 64));
  const block1 = new TextDecoder('latin1').decode(img.subarray(4096, 4096 + 64));
  assert.ok(block0.includes('littlefs'));
  assert.ok(block1.includes('littlefs'));
  // Large file written to block 2
  assert.equal(img[2 * 4096], 0xab);
});

test('buildLittleFsImage output mounts in a real littlefs reader and reads back byte-identical', (t) => {
  // Oracle: python `littlefs` (C library) when available. Magic-string checks
  // alone previously passed while a real reader rejected the image with
  // LFS_ERR_CORRUPT (wrong tag endianness/XOR chain, CRC, CTZ layout).
  const { execFileSync, spawnSync } = require('node:child_process');
  const probe = spawnSync('python3', ['-c', 'import littlefs'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip('python littlefs module not available');
    return;
  }
  const big = new Uint8Array(5000);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) % 256;
  const huge = new Uint8Array(40000);
  for (let i = 0; i < huge.length; i++) huge[i] = (i * 17 + 3) % 256;
  const img = buildLittleFsImage([
    { name: 'small.txt', bytes: new TextEncoder().encode('hello littlefs\n') },
    { name: 'big.bin', bytes: big },
    { name: 'huge.bin', bytes: huge },
    { name: 'empty', bytes: new Uint8Array(0) },
  ], { size: 0x40000, blockSize: 4096, pageSize: 256 });
  const script = `
import sys, hashlib
from littlefs import LittleFS
data = sys.stdin.buffer.read()
fs = LittleFS(block_size=4096, block_count=len(data)//4096, read_size=256, prog_size=256, mount=False)
fs.context.buffer = bytearray(data)
fs.mount()
names = sorted(fs.listdir('/'))
assert names == ['big.bin', 'empty', 'huge.bin', 'small.txt'], names
def rd(p):
    with fs.open(p, 'rb') as f:
        return f.read()
assert rd('small.txt') == b'hello littlefs\\n'
assert rd('big.bin') == bytes((i*31+7)%256 for i in range(5000))
assert rd('huge.bin') == bytes((i*17+3)%256 for i in range(40000))
assert rd('empty') == b''
print('oracle-ok')
`;
  const out = execFileSync('python3', ['-c', script], { input: Buffer.from(img), encoding: 'utf8' });
  assert.match(out, /oracle-ok/);
});

test('parseIntelHex decodes AVR Intel HEX records', () => {
  const hex = ':040000000C94340044\n:00000001FF\n';
  const bin = parseIntelHex(hex);
  assert.deepEqual(Array.from(bin), [0x0c, 0x94, 0x34, 0x00]);
});

test('checkAvrAssemblyTabs catches out-of-range AVR operands and accepts valid ones', () => {
  const bad = checkAvrAssemblyTabs([
    {
      name: 'bad.S',
      source: [
        'ldi r16, 300',
        'sbi 32, 0',
        'cbi 5, 8',
        'in r16, 64',
        'adiw r24, 64',
      ].join('\n'),
    },
  ]);
  assert.equal(bad.ok, false);
  assert.equal(bad.diagnostics.length, 5);
  assert.ok(bad.stderr.includes('bad.S:1:1: error: ldi immediate 300'));
  assert.ok(bad.stderr.includes('bad.S:2:1: error: sbi I/O address 32'));
  assert.ok(bad.stderr.includes('bad.S:3:1: error: cbi bit number 8'));
  assert.ok(bad.stderr.includes('bad.S:4:1: error: in I/O address 64'));
  assert.ok(bad.stderr.includes('bad.S:5:1: error: adiw immediate 64'));

  const good = checkAvrAssemblyTabs([
    {
      name: 'good.S',
      source: [
        'ldi r16, 0xff ; comment with 999',
        'sbi 5, 7',
        'out 0x18, r16',
        'sbiw r24, 1',
      ].join('\n'),
    },
  ]);
  assert.equal(good.ok, true);
  assert.equal(good.diagnostics.length, 0);
});

test('parseDiagnostics maps /build/<tab> and bare tab names into clickable records', () => {
  const stderr = [
    'main.ino:12:5: error: use of undeclared identifier \'foo\'',
    '/build/helper.cpp:4:9: warning: unused variable \'x\' [-Wunused-variable]',
    'ld.lld: error: undefined symbol: missing_fn',
  ].join('\n');
  const diags = parseDiagnostics(stderr, ['main.ino', 'helper.cpp']);
  assert.equal(diags.length, 3);
  assert.deepEqual(diags[0], {
    file: 'main.ino',
    line: 12,
    col: 5,
    severity: 'error',
    message: "use of undeclared identifier 'foo'",
    pathKind: 'project',
    tab: 'main.ino',
  });
  assert.deepEqual(diags[1], {
    file: '/build/helper.cpp',
    line: 4,
    col: 9,
    severity: 'warning',
    message: "unused variable 'x' [-Wunused-variable]",
    pathKind: 'project',
    tab: 'helper.cpp',
  });
  assert.equal(diags[2].severity, 'error');
  assert.equal(diags[2].tab, null);
});

