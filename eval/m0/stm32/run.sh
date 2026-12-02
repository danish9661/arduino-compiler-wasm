#!/usr/bin/env bash
# Reproduce the M0 stm32 L1 seam proof from a clean build directory.
# Writes only under eval/m0/stm32/; never edits core or library source.
set -euo pipefail
cd "$(dirname "$0")"
node ./run.mjs
