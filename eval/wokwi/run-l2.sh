#!/usr/bin/env bash
# L2 execution evidence via Wokwi CLI. Requires WOKWI_CLI_TOKEN in the environment.
# Never prints the token. Compares firmware sha256 before/after each upload.
set -u
ROOT=/home/danish1075/Pictures/wasm-compiler
CLI=/tmp/opencode/wokwi-cli/wokwi-cli
REPORT="$ROOT/eval/wokwi/L2-REPORT.md"
: > "$REPORT"
echo "# Wokwi L2 execution evidence" >> "$REPORT"
echo "" >> "$REPORT"
echo "Generated $(date -u +%FT%TZ); Wokwi CLI $($CLI --version | head -1)." >> "$REPORT"
echo "" >> "$REPORT"
echo "| Board | Firmware before | Firmware after | Needle | Exit | Serial tail |" >> "$REPORT"
echo "|---|---|---|---|---:|---|" >> "$REPORT"

run_board() {
  local board="$1" needle="$2" file="$3"
  local dir="$ROOT/eval/wokwi/$board"
  local before after log exit_code tail
  before=$(sha256sum "$dir/$file" | cut -d' ' -f1)
  log="$dir/serial.txt"
  "$CLI" "$dir" --timeout 30000 --serial-log-file "$log" \
    > "$dir/wokwi-run.log" 2>&1
  sim_exit=$?
  if grep -q "$needle" "$log" 2>/dev/null; then exit_code=0; else exit_code=$sim_exit; fi
  after=$(sha256sum "$dir/$file" | cut -d' ' -f1)
  tail=$(tail -c 160 "$log" 2>/dev/null | tr '\n' ' ' | cut -c1-120)
  echo "| $board | ${before:0:16} | ${after:0:16} | $needle | $exit_code | $tail |" >> "$REPORT"
  echo "--- $board (exit $exit_code) ---"
  tail -12 "$dir/wokwi-run.log"
}

run_board avr 'AVR-M0-CANARY' firmware.hex
run_board rp2040 'M0-HIGH' firmware.elf
run_board esp32 'M0_ESP32_CANARY' sketch.ino.merged.bin

echo "" >> "$REPORT"
echo "L3 note: Wokwi is a simulator. This is L2 execution evidence only, not physical-hardware L3." >> "$REPORT"
echo "Wrote $REPORT"
