import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePlatformioIni,
  parsePartitionsCsv,
  resolvePlatformioProject,
  PlatformioError,
} from '../web/platformio.js';

test('parsePlatformioIni handles default_envs, shared [env], and multiline keys', () => {
  const parsed = parsePlatformioIni(`
[platformio]
default_envs = s3

[env]
monitor_speed = 115200

[env:s3]
board = esp32-s3-devkitc-1
framework = arduino
build_flags =
  -DDEBUG=1
  -DFOO="bar baz"
`);
  assert.deepEqual(parsed.defaultEnvs, ['s3']);
  assert.equal(parsed.envs.__shared__.monitor_speed, '115200');
  assert.equal(parsed.envs.s3.board, 'esp32-s3-devkitc-1');
  assert.ok(parsed.envs.s3.build_flags.includes('-DFOO="bar baz"'));
});

test('resolvePlatformioProject resolves extends, build_unflags, lib_ignore, and board options', () => {
  const proj = resolvePlatformioProject({
    iniText: `
[env:base]
board = esp32-s3-devkitc-1
framework = arduino
build_flags = -O2 -DOLD_FLAG=1 -DKEEP=yes
lib_deps =
  Wire
  SPI
  https://example.com/ignored-url.git
  bblanchon/ArduinoJson@^7.0.0

[env:prod]
extends = base
build_unflags = -DOLD_FLAG=1
lib_ignore = SPI
board_build.partitions = huge_app.csv
board_build.f_cpu = 240000000L
board_build.flash_mode = qio
board_build.filesystem = littlefs
`,
    env: 'prod',
    files: [
      { name: 'src/main.cpp', source: 'void setup(){} void loop(){}' },
      { name: 'data/config.json', source: '{"ok":true}' },
    ],
  });

  assert.equal(proj.fqbn, 'esp32:esp32:esp32s3');
  assert.equal(proj.framework, 'arduino');
  assert.deepEqual(proj.optionTokens, ['-O2', '-DKEEP=yes']);
  assert.deepEqual(proj.libNames, ['Wire', 'ArduinoJson']);
  assert.equal(proj.boardOptions.PartitionScheme, 'huge_app');
  assert.equal(proj.boardOptions.CPUFreq, '240');
  assert.equal(proj.boardOptions.FlashMode, 'qio');
  assert.equal(proj.tabs.length, 1);
  assert.equal(proj.filesystem.dataFiles.length, 1);
  assert.equal(proj.filesystem.dataFiles[0].name, 'config.json');
});

test('resolvePlatformioProject parses custom partitions.csv', () => {
  const csv = `
# Name,   Type, SubType, Offset,  Size, Flags
nvs,      data, nvs,     0x9000,  0x5000,
app0,     app,  ota_0,   0x10000, 0x1E0000,
spiffs,   data, spiffs,  0x1F0000,0x10000,
`;
  const rows = parsePartitionsCsv(csv);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].name, 'app0');

  const proj = resolvePlatformioProject({
    iniText: `[env:dev]\nboard = esp32dev\nframework = espidf\nboard_build.partitions = custom_parts.csv\n`,
    files: [
      { name: 'custom_parts.csv', source: csv },
      { name: 'src/main.c', source: 'void app_main(void){}' },
    ],
  });
  assert.equal(proj.framework, 'sdk');
  assert.equal(proj.filesystem.partitions?.length, 3);
  assert.equal(proj.filesystem.partitions[2].subType, 'spiffs');
});

test('resolvePlatformioProject supports picosdk, stm32cube, uno_r4, and zephyr compat warning', () => {
  const r4 = resolvePlatformioProject({
    iniText: '[env:r4]\nboard = uno_r4_wifi\nframework = arduino\n',
  });
  assert.equal(r4.fqbn, 'arduino:renesas_uno:unor4wifi');

  const stm = resolvePlatformioProject({
    iniText: '[env:f4]\nboard = nucleo_f411re\nframework = stm32cube\n',
  });
  assert.equal(stm.fqbn, 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE');
  assert.equal(stm.framework, 'sdk');

  const z = resolvePlatformioProject({
    iniText: '[env:z]\nboard = rpipico\nframework = zephyr\n',
  });
  assert.equal(z.fqbn, 'rp2040:rp2040:rpipico');
  assert.equal(z.framework, 'sdk');
  assert.ok(z.warnings.some((w) => w.includes('compat headers')));
});

test('resolvePlatformioProject throws PlatformioError on unsupported framework/board', () => {
  assert.throws(
    () => resolvePlatformioProject({ iniText: '[env:bad]\nboard = nope_board\n' }),
    (err) => err instanceof PlatformioError && err.code === 'E_PIO_UNKNOWN_BOARD',
  );
  assert.throws(
    () => resolvePlatformioProject({ iniText: '[env:bad]\nboard = uno\nframework = mbed\n' }),
    (err) => err instanceof PlatformioError && err.code === 'E_PIO_UNSUPPORTED_FRAMEWORK',
  );
});
