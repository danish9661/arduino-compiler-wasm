#!/usr/bin/env bash
# Reproduce the M0 esp32 (Xtensa LX6) seam assessment. Run from anywhere.
# Writes ONLY under eval/m0/esp32/ in this worktree. No patches to core/libs,
# no compile server, no pushes, no commits.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLI="$HOME/bin/arduino-cli"
SKETCH="$HERE/sketch"
mkdir -p "$HERE/logs" "$HERE/build/reference" "$HERE/build/c3" "$HERE/toolchain-probes"

# 1. Reference build: compile database first, then full verbose build.
"$CLI" compile -b esp32:esp32:esp32 "$SKETCH" --build-path "$HERE/build/reference" \
  --only-compilation-database >"$HERE/logs/reference-compile-db.stdout" 2>"$HERE/logs/reference-compile-db.stderr"
cp "$HERE/build/reference/compile_commands.json" "$HERE/logs/compile_commands.only-db.json"
"$CLI" compile -b esp32:esp32:esp32 "$SKETCH" --build-path "$HERE/build/reference" --verbose \
  >"$HERE/logs/reference-compile-full.stdout" 2>"$HERE/logs/reference-compile-full.stderr"
echo "reference esp32 compile exit=$?"

# 2. Harvest flags, linker scripts, boot artifact from the pinned toolchain.
ESP_LIBS="$HOME/.arduino15/packages/esp32/tools/esp32-libs/3.3.10"
mkdir -p "$HERE/build/reference/flags" "$HERE/build/reference/ld"
cp "$ESP_LIBS"/flags/* "$HERE/build/reference/flags/"
cp "$ESP_LIBS"/ld/* "$HERE/build/reference/ld/"
cp "$HOME/.arduino15/packages/esp32/hardware/esp32/3.3.10/tools/partitions/boot_app0.bin" "$HERE/build/reference/"

# 3. Local tool capability probes (clang targets, lld emulations, objcopy).
printf 'int f(void){return 42;}\n' >"$HERE/toolchain-probes/t.c"
node "$HERE/tools/probe-tools.mjs"

# 4. Flatten the harvested sketch argv (@response files expanded).
node "$HERE/tools/expand-cc.mjs" "$HERE/build/reference/compile_commands.json" \
  'sketch.ino.cpp' >"$HERE/toolchain-probes/sketch.argv.json"

# 5. The declared blocker: clang on the Xtensa triple, with and without drops.
DROPS='-mlongcalls,-mdisable-hardware-atomics,-mfix-esp32-psram-cache-issue,-mfix-esp32-psram-cache-strategy=memw,-fstrict-volatile-bitfields,-fno-tree-switch-conversion'
XT="$HOME/.arduino15/packages/esp32/tools/esp-x32/2601/xtensa-esp-elf"
node "$HERE/tools/clang-probe.mjs" "$HERE/toolchain-probes/sketch.argv.json" xtensa-esp32-elf \
  "$HERE/toolchain-probes/sketch.xtensa.o" "$HERE/toolchain-probes/clang-xtensa.log"
EXTRA="--sysroot=$XT -isystem $XT/include -isystem $XT/include/c++/14.2.0 -isystem $XT/include/c++/14.2.0/xtensa-esp-elf" \
  node "$HERE/tools/clang-probe.mjs" "$HERE/toolchain-probes/sketch.argv.json" xtensa-esp32-elf \
  "$HERE/toolchain-probes/sketch.xtensa.o" "$HERE/toolchain-probes/clang-xtensa-full-includes.log" "$DROPS"
echo "xtensa clang compile expected to fail: see toolchain-probes/clang-xtensa*.log"

# 6. Control experiment: RISC-V C3 (real core headers; NOT an L1/L2 result).
"$CLI" compile -b esp32:esp32:esp32c3 "$SKETCH" --build-path "$HERE/build/c3" \
  --only-compilation-database >"$HERE/logs/c3-compile-db.stdout" 2>"$HERE/logs/c3-compile-db.stderr"
"$CLI" compile -b esp32:esp32:esp32c3 "$SKETCH" --build-path "$HERE/build/c3" --verbose \
  >"$HERE/logs/c3-compile-full.stdout" 2>"$HERE/logs/c3-compile-full.stderr"
node "$HERE/tools/expand-cc.mjs" "$HERE/build/c3/compile_commands.json" \
  'sketch.ino.cpp' >"$HERE/toolchain-probes/sketch-c3.argv.json"
RV="$HOME/.arduino15/packages/esp32/tools/esp-rv32/2601/riscv32-esp-elf"
EXTRA="--sysroot=$RV -isystem $RV/include/c++/14.2.0 -isystem $RV/include/c++/14.2.0/riscv32-esp-elf" \
  node "$HERE/tools/clang-probe.mjs" "$HERE/toolchain-probes/sketch-c3.argv.json" riscv32-unknown-elf \
  "$HERE/toolchain-probes/sketch-c3.o" "$HERE/toolchain-probes/clang-c3-sysroot.log" \
  '-fstrict-volatile-bitfields,-fno-tree-switch-conversion'
node "$HERE/tools/lld-link-c3.mjs"

# 7. Confirm the GCC-only drop set and regenerate the report from measured files.
node "$HERE/tools/scan-gcc-flags.mjs" >"$HERE/toolchain-probes/gcc-flag-scan.json"
node "$HERE/tools/make-report.mjs"

# 8. Byte-exact ESP image writer + merger (prints PASS/FAIL per artifact).
node "$HERE/../../packs/test-esp-image.mjs" || true

# 9. Core-pack harvest skeleton (manifest only; add --copy to materialise).
node "$HERE/../../packs/esp32-harvest.mjs" --out "$HERE/harvest/manifest.json"

# 10. Pack-local linker-script transforms + measured C3 link recipe (no L1/L2 claim).
node "$HERE/../../packs/transform-esp32-ld.mjs"
node "$HERE/../../packs/test-esp32-linker-scripts.mjs" || true
node "$HERE/../../packs/esp32-link-recipe.mjs" || true
node "$HERE/../../packs/esp32-abi-test.mjs" || true
node "$HERE/../../packs/propose-ld-edits.mjs" || true
SCRIPTS_DIR="$HERE/link-lld/c3-proposed" SKETCH_OBJ=toolchain-probes/sketch-c3-int32.o \
  LINK_LOG=c3-proposed.log node "$HERE/../../packs/esp32-link-recipe.mjs" || true
node "$HERE/../../packs/esp32-plan.mjs" --out "$HERE/plan.json" || true
node "$HERE/../../packs/test-esp32-plan.mjs" || true
node "$HERE/../../packs/esp32-layout-parity.mjs" || true

# 12. Real ESP32 core packs + canonical verifier + FAMILIES hook contract.
node "$HERE/../../packs/build-cores-esp32.mjs" --all --out "$HERE/../../dist/packs" || true
node "$HERE/../../packs/verify-esp32-packs.mjs" "$HERE/../../dist/packs" \
  --flags-hash cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2 || true
node "$HERE/../../packs/test-esp32-family-hook.mjs" || true
node "$HERE/../../packs/test-prune-esp32.mjs" || true
node "$HERE/../../packs/esp32-thunk-probes.mjs" || true
node "$HERE/../../packs/test-esp32-fallback.mjs" || true
node "$HERE/../../packs/test-esp32-golden.mjs" || true

# 13. Combined suite (long-running; ~160 s for prune alone):
#     node "$HERE/../../packs/test-esp32-all.mjs"

# 11. M1 Xtensa gate — expected to FAIL loudly on this machine, with self-test.
bash "$HERE/../../toolchain/check-xtensa.sh" || true
bash "$HERE/../../toolchain/check-xtensa.sh" --self-test || true

echo "verdict: blocked (see $HERE/REPORT.md and ../../docs/esp32-toolchain.md)"
