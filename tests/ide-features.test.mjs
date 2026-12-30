import test from 'node:test';
import assert from 'node:assert/strict';

import { encodeShareState, decodeShareState, buildShareUrl } from '../web/share.js';
import { parseClangDiagnostics, summarizeDiagnostics } from '../web/syntax-check.js';
import { CortexMDebug, decodeFaultRegisters, REG } from '../web/swd-cpu.js';
import { resolveSymbolForPc } from '../web/swd-debug.js';
import { detectStm32Profile, flashStm32Binary } from '../web/stm32-flash.js';
import { createIdeApi } from '../web/ide-api.js';

test('share: encode/decode deflated URL hash round-trip', async () => {
  const state = {
    fqbn: 'stm32:stm32:nucleo64',
    options: { pnum: 'NUCLEO_F411RE' },
    libs: ['Wire', 'SPI'],
    tabs: [
      { name: 'main.ino', source: 'void setup(){}\nvoid loop(){}\n' },
      { name: 'helper.h', source: '#pragma once\nint x = 1;\n' },
    ],
    activeTab: 'main.ino',
    breakpoints: [0x080001a4],
  };
  const hash = await encodeShareState(state);
  assert.ok(hash.startsWith('#s='));
  const url = await buildShareUrl(state, 'https://example.com/app/');
  assert.ok(url.startsWith('https://example.com/app/#s='));
  const decoded = await decodeShareState(url);
  assert.equal(decoded.fqbn, state.fqbn);
  assert.deepEqual(decoded.libs, state.libs);
  assert.deepEqual(decoded.tabs, state.tabs);
  assert.deepEqual(decoded.breakpoints, [0x080001a4]);
});

test('syntax-check: parses clang diagnostics and summarizes counts', () => {
  const stderr = [
    '/project/sketch.cpp:12:5: error: use of undeclared identifier foo',
    '/project/sketch.cpp:18:1: warning: non-void function does not return a value',
    '/project/sketch.cpp:20:3: note: previous declaration is here',
  ].join('\n');
  const diags = parseClangDiagnostics(stderr);
  assert.equal(diags.length, 3);
  assert.deepEqual(diags[0], {
    file: '/project/sketch.cpp',
    line: 12,
    col: 5,
    severity: 'error',
    message: 'use of undeclared identifier foo',
    raw: '/project/sketch.cpp:12:5: error: use of undeclared identifier foo',
  });
  assert.deepEqual(summarizeDiagnostics(diags), { errors: 1, warnings: 1, total: 3 });
});

test('swd-cpu: decodes Cortex-M fault registers accurately', () => {
  const info = decodeFaultRegisters({
    cfsr: (1 << 9) | (1 << 15) | (1 << 25), // PRECISERR | BFARVALID | DIVBYZERO
    hfsr: 1 << 30, // FORCED
    bfar: 0xdeadbeef,
    mmfar: 0x12345678,
  });
  assert.equal(info.hasFault, true);
  assert.equal(info.bfar, 0xdeadbeef);
  assert.equal(info.mmfar, null);
  assert.ok(info.reasons.some((r) => r.includes('PRECISERR')));
  assert.ok(info.reasons.some((r) => r.includes('DIVBYZERO')));
  assert.ok(info.reasons.some((r) => r.includes('FORCED')));
});

test('swd-cpu: mock probe init, halt, register read, breakpoints', async () => {
  const mem = new Map([
    [REG.FP_CTRL, (1 << 28) | (6 << 4)], // FPB v2, 6 breakpoints
    [REG.DHCSR, (1 << 17) | (1 << 16)], // S_HALT | S_REGRDY
    [REG.DCRDR, 0x08000201],
  ]);
  const probe = {
    async readMem32(addr) { return (mem.get(addr >>> 0) ?? 0) >>> 0; },
    async writeMem32(addr, val) { mem.set(addr >>> 0, val >>> 0); },
  };
  const cpu = new CortexMDebug(probe);
  const info = await cpu.init();
  assert.equal(info.maxBreakpoints, 6);
  assert.equal(info.fpbRev, 1);
  assert.equal(await cpu.halt(), true);
  assert.equal(await cpu.readRegister(15), 0x08000201);
  const slot = await cpu.setBreakpoint(0x080001a4);
  assert.equal(slot, 0);
  assert.equal(mem.get(REG.FP_COMP0), 0x080001a5);
  assert.equal(await cpu.clearBreakpoint(0x080001a4), true);
  assert.equal(mem.get(REG.FP_COMP0), 0);
});

test('swd-debug: resolveSymbolForPc matches nearest symbol within size', () => {
  const syms = [
    { name: 'setup', addr: 0x08000100, size: 0x20, section: '.text' },
    { name: 'loop', addr: 0x08000140, size: 0x40, section: '.text' },
  ];
  const hit = resolveSymbolForPc(0x08000151, syms);
  assert.equal(hit.name, 'loop');
  assert.equal(hit.offset, 0x10);
  assert.equal(resolveSymbolForPc(0x08000300, syms), null);
});

test('stm32-flash: detects STM32 profiles and flashes mock F4 MCU with verify', async () => {
  assert.equal(detectStm32Profile(0x410).name, 'STM32F1/F0/F3');
  assert.equal(detectStm32Profile(0x431).name, 'STM32F2/F4/F7');
  assert.equal(detectStm32Profile(0x468).name, 'STM32L4/G4/WB');

  const flash = new Uint8Array(64).fill(0xff);
  const regs = new Map([[0xe0042000, 0x10000431]]); // F411
  const probe = {
    async readMem32(addr) { return regs.get(addr >>> 0) ?? 0; },
    async writeMem32(addr, val) { regs.set(addr >>> 0, val >>> 0); },
    async writeMem(addr, data) {
      const off = addr - 0x08000000;
      flash.set(data, off);
    },
    async readMem(addr, len) {
      const off = addr - 0x08000000;
      return flash.slice(off, off + len);
    },
  };
  const fw = new Uint8Array([0x00, 0x00, 0x02, 0x20, 0x01, 0x02, 0x00, 0x08]);
  const res = await flashStm32Binary(probe, fw, { verify: true, reset: true });
  assert.equal(res.family, 'STM32F2/F4/F7');
  assert.equal(res.bytes, 8);
  assert.equal(res.verified, true);
  assert.deepEqual(flash.slice(0, 8), fw);
});

test('ide-api: exposes help, file CRUD, and build logging', async () => {
  let files = [{ name: 'main.ino', source: 'void setup(){}' }];
  const ide = createIdeApi({
    getBoard: () => ({ fqbn: 'arduino:avr:uno' }),
    getFiles: () => files,
    setFile: async (name, source) => {
      files = [...files.filter((f) => f.name !== name), { name, source }];
    },
    getLibs: () => ['Wire'],
    build: async () => ({ ok: true, artifact: { name: 'sketch.elf', size: 1024, sha256: 'abc' }, totalMs: 42 }),
    getLastResult: () => ({ ok: true, fqbn: 'arduino:avr:uno', artifact: { name: 'sketch.elf', size: 1024, sha256: 'abc' }, totalMs: 42 }),
  });
  assert.ok(ide.help().methods['build()']);
  await ide.setFile('helper.h', 'int v = 1;');
  assert.equal(ide.getFile('helper.h'), 'int v = 1;');
  const out = await ide.build();
  assert.equal(out.ok, true);
  assert.ok(ide.getLogs().some((l) => l.message.includes('build() ok')));
});

test('compiler-backend: AVR GCC-WASM uses pinned CF Worker archive and Clang worker refuses non-clang', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const ui = fs.readFileSync(new URL('../web/full-ui.js', import.meta.url), 'utf8');
  const tc = fs.readFileSync(new URL('../web/gcc-toolchain.js', import.meta.url), 'utf8');
  const worker = fs.readFileSync(new URL('../web/full-worker.js', import.meta.url), 'utf8');

  assert.match(html, /id="compiler-backend-toggle"/);
  assert.match(html, /GCC-WASM \(AVR\)/);
  assert.doesNotMatch(ui, /56\/70/);
  assert.match(ui, /\/toolchain\/gcc-avr\/status\.json/);
  assert.match(tc, /arduino-wasm-proxy\.muhd-danish9661\.workers\.dev/);
  assert.match(tc, /f8112d1843977ec06b4e5eb59762cd61d703a3036a11684386e75afcbda4961a/);
  assert.match(worker, /E_BACKEND_UNAVAILABLE: GCC-WASM is not wired into the browser yet/);
  assert.match(worker, /compilerBackend:\s*'clang'/);
});

