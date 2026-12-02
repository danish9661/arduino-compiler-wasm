#!/usr/bin/env bash
# L2 Wokwi runs for ESP32-C3 / S3 / C6 / P4 canary firmware.
# Usage: WOKWI_CLI_TOKEN=<token> bash eval/wokwi/run-variants.sh
# The token is read from the environment only; it is never written to a file or printed.
set -u

BASE="$(cd "$(dirname "$0")" && pwd)"
CLI=/tmp/opencode/wokwi-cli/wokwi-cli
NEEDLE='M0_ESP32_CANARY'
FIRMWARE='sketch.ino.bin'
BOARDS=(esp32-c3 esp32-s3 esp32-c6 esp32-p4)

if [ -z "${WOKWI_CLI_TOKEN:-}" ]; then
  echo "WOKWI_CLI_TOKEN is not set" >&2
  exit 2
fi

OUT="$BASE/esp32-variants-results.json"
printf '{\n  "cli": "%s",\n  "needle": "%s",\n  "timeout_ms": 30000,\n  "boards": [\n' \
  "$($CLI --version | head -1)" "$NEEDLE" > "$OUT"

first=1
for board in "${BOARDS[@]}"; do
  dir="$BASE/$board"
  fw="$dir/$FIRMWARE"
  before=$(sha256sum "$fw" | cut -d' ' -f1)
  bytes=$(stat -c %s "$fw")
  "$CLI" "$dir" --timeout 30000 --serial-log-file "$dir/serial.txt" \
    > "$dir/wokwi-run.log" 2>&1
  sim_exit=$?
  after=$(sha256sum "$fw" | cut -d' ' -f1)
  count=$(grep -c "$NEEDLE" "$dir/serial.txt" 2>/dev/null || true)
  part=$(grep -o '"type": "[^"]*"' "$dir/diagram.json" | head -1 | cut -d'"' -f4)
  if [ "$count" -gt 0 ]; then result=pass; else result=fail; fi

  if [ "$first" -eq 0 ]; then printf ',\n' >> "$OUT"; fi
  first=0
  printf '    {"board": "%s", "part": "%s", "firmware": "%s", "bytes": %s, "sha256_before": "%s", "sha256_after": "%s", "simulator_exit": %s, "needle_count": %s, "result": "%s"}' \
    "$board" "$part" "$FIRMWARE" "$bytes" "$before" "$after" \
    "$sim_exit" "$count" "$result" >> "$OUT"

  printf '%-10s part=%-28s exit=%-3s needle=%-3s sha %s -> %s\n' \
    "$board" "$part" "$sim_exit" "$count" "${before:0:12}" "${after:0:12}"
done

printf '\n  ]\n}\n' >> "$OUT"
echo "Wrote $OUT"
