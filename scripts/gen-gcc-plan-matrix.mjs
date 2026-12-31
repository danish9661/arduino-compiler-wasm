#!/usr/bin/env node
// Emits a JSON matrix covering ALL 70 boards in data/fqbns.json for parallel
// GitHub Actions execution (one job per board, zero shortcuts).
//
// Usage:
//   node scripts/gen-gcc-plan-matrix.mjs [--non-avr-only] [--family avr|stm32|...]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const nonAvrOnly = args.includes('--non-avr-only');
const famIdx = args.indexOf('--family');
const filterFamily = famIdx >= 0 ? args[famIdx + 1] : null;

const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const boards = (reg.fqbns || []).filter((b) => {
  if (nonAvrOnly && b.family === 'avr') return false;
  if (filterFamily && b.family !== filterFamily) return false;
  return true;
});

function specForBoard(b) {
  const { fqbn, family, slug } = b;
  if (family === 'avr') {
    return {
      fqbn, slug, family,
      toolchainKey: 'avr',
      tarball: 'avr-toolchain-wasm-1.1.0.tar.gz',
      prefix: 'avr',
      wasmPrefix: 'avr',
      coreInstall: 'arduino:avr',
      coreUrl: '',
      ext: 'hex',
      extraArgs: '',
    };
  }
  if (family === 'renesas') {
    return {
      fqbn, slug, family,
      toolchainKey: 'renesas',
      tarball: 'renesas-gcc-wasm-7.2.0.tar.gz',
      prefix: 'arm-none-eabi',
      wasmPrefix: 'arm-none-eabi',
      coreInstall: 'arduino:renesas_uno',
      coreUrl: '',
      ext: 'bin',
      extraArgs: '',
    };
  }
  if (family === 'stm32') {
    return {
      fqbn, slug, family,
      toolchainKey: 'stm32',
      tarball: 'stm32-gcc-wasm-14.2.0.tar.gz',
      prefix: 'arm-none-eabi',
      wasmPrefix: 'arm-none-eabi',
      coreInstall: 'STMicroelectronics:stm32',
      coreUrl: 'https://github.com/stm32duino/BoardManagerFiles/raw/main/package_stmicroelectronics_index.json',
      ext: 'bin',
      extraArgs: '',
    };
  }
  if (family === 'rp2040') {
    const isRiscv = fqbn.includes('arch=riscv');
    return {
      fqbn, slug, family,
      toolchainKey: isRiscv ? 'rp2350-riscv' : 'rp2040-arm',
      tarball: isRiscv ? 'rp2350-riscv-gcc-wasm-16.1.0.tar.gz' : 'rp2040-gcc-wasm-16.1.0.tar.gz',
      prefix: isRiscv ? 'riscv32-unknown-elf' : 'arm-none-eabi',
      wasmPrefix: isRiscv ? 'riscv32-unknown-elf' : 'arm-none-eabi',
      coreInstall: 'rp2040:rp2040',
      coreUrl: 'https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json',
      ext: 'bin',
      extraArgs: '',
    };
  }
  if (family === 'esp32') {
    if (fqbn.endsWith(':esp32')) {
      return {
        fqbn, slug, family,
        toolchainKey: 'esp32-xtensa-classic',
        tarball: 'xtensa-esp32-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
        prefix: 'xtensa-esp-elf',
        wasmPrefix: 'xtensa-esp32-elf',
        coreInstall: 'esp32:esp32@3.3.10',
        coreUrl: 'https://espressif.github.io/arduino-esp32/package_esp32_index.json',
        ext: 'bin',
        extraArgs: '--strip-dynconfig',
      };
    }
    if (fqbn.endsWith(':esp32s3')) {
      return {
        fqbn, slug, family,
        toolchainKey: 'esp32-xtensa-s3',
        tarball: 'xtensa-esp32s3-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
        prefix: 'xtensa-esp-elf',
        wasmPrefix: 'xtensa-esp32s3-elf',
        coreInstall: 'esp32:esp32@3.3.10',
        coreUrl: 'https://espressif.github.io/arduino-esp32/package_esp32_index.json',
        ext: 'bin',
        extraArgs: '--strip-dynconfig',
      };
    }
    if (fqbn.endsWith(':esp32s31')) {
      return {
        fqbn, slug, family,
        toolchainKey: 'esp32-s31',
        tarball: 'riscv32-esp-elf-gcc-wasm-esp-15.3.0_20261030.tar.gz',
        prefix: 'riscv32-esp-elf',
        wasmPrefix: 'riscv32-esp-elf',
        coreInstall: 'esp32:esp32@4.0.0',
        coreUrl: 'https://espressif.github.io/arduino-esp32/package_esp32_index.json',
        ext: 'bin',
        extraArgs: '',
      };
    }
    return {
      fqbn, slug, family,
      toolchainKey: 'esp32-rv32',
      tarball: 'riscv32-esp-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
      prefix: 'riscv32-esp-elf',
      wasmPrefix: 'riscv32-esp-elf',
      coreInstall: 'esp32:esp32@3.3.10',
      coreUrl: 'https://espressif.github.io/arduino-esp32/package_esp32_index.json',
      ext: 'bin',
      extraArgs: '',
    };
  }
  throw new Error(`Unknown family ${family} for ${fqbn}`);
}

const matrix = boards.map(specForBoard);
console.log(JSON.stringify(matrix));
