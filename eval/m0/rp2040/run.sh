#!/usr/bin/env bash
# M0 seam proof — rp2040 (rpipico, thumbv6m, soft float).
# Reproduces steps 2-4 from a clean build dir:
#   2. arduino-cli reference compile (real GCC core) + harvest
#   3. clang sketch compile + direct ld.lld link against real core.a + GCC libs
#   4. compare and write report.json / REPORT.md
# Writes ONLY under this directory. Never edits core/library source.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLI=/home/danish1075/bin/arduino-cli
FQBN=rp2040:rp2040:rpipico

echo "=== [2/4] reference build: $FQBN ==="
rm -rf "$ROOT/build"
mkdir -p "$ROOT/build/reference" "$ROOT/build/candidate"
cd "$ROOT"
"$CLI" compile -b "$FQBN" --build-path "$ROOT/build/reference" sketch --verbose \
  > "$ROOT/build/reference-compile.log" 2>&1
test -f "$ROOT/build/reference/compile_commands.json"
test -f "$ROOT/build/reference/build.options.json"
test -f "$ROOT/build/reference/core/core.a"
test -f "$ROOT/build/reference/sketch/sketch.ino.cpp"
echo "reference ELF: $(ls -l "$ROOT/build/reference/sketch.ino.elf" | awk '{print $5}') bytes"

echo "=== [3/4] clang compile + ld.lld direct link ==="
node "$ROOT/tools/build-candidate.mjs" "$ROOT" > "$ROOT/build/candidate/build.log" 2>&1
test -f "$ROOT/build/candidate/app.elf"
echo "candidate ELF: $(ls -l "$ROOT/build/candidate/app.elf" | awk '{print $5}') bytes"

echo "=== [4/4] compare + report ==="
node "$ROOT/tools/compare.mjs" "$ROOT"
echo "Wrote: $ROOT/harvest.json $ROOT/report.json $ROOT/REPORT.md"
echo "DONE — verdict in $ROOT/report.json (L1 only; L2 not claimed)"
