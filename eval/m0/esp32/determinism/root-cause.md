# ESP32 arduino-cli nondeterminism — root cause (objective evidence)

Worktree `m0/esp32-det2`, 2026-11-28. All data from two clean builds of the same sketch
with `SOURCE_DATE_EPOCH=0` (`node eval/verify-cli-all.mjs` in the main lane, report
`eval/verify-cli-hashes.json`, generated 2026-11-28T01:09:01Z). Build dirs:
`/tmp/opencode/cli-esp32-<board>-1` and `-2`. Nothing here claims L1/L2.

## 1. What differs, byte counts (`cmp -l`)

| Board | ELF differing bytes | app.bin differing bytes | merged.bin differing bytes | sizes |
|---|---|---|---|---|
| esp32 | 3580 | 65 | 65 | identical sizes |
| esp32c3 | 2740 | 65 | 65 | identical sizes |
| esp32s3 | 1554 | 65 | 65 | identical sizes |
| esp32c6 | 5430 | 65 | 65 | identical sizes |

Fixed core artifacts are byte-identical in every pair: `boot_app0.bin` (8192 B),
`sketch.ino.bootloader.bin` (19520–25024 B), `sketch.ino.partitions.bin` (3072 B).

## 2. ELF: every differing byte is in DWARF

Mapped each differing file offset to `readelf -SW` section ranges:

| Board | `.debug_info` | `.debug_str` | `.debug_line` | other sections |
|---|---|---|---|---|
| esp32 | 2550 | 1029 | 1 | 0 |
| esp32c3 | 2259 | 480 | 1 | 0 |
| esp32s3 | 987 | 566 | 1 | 0 |
| esp32c6 | 4247 | 1182 | 1 | 0 |

No `.flash.text`, `.flash.rodata`, `.dram0.data`, `.dram0.bss`, `.iram0.text`,
`.flash.appdesc`, symbol-table, header, or program-header byte differs.

### Cause A — the numbered build path is embedded in DWARF

`strings -t x` / `readelf -p .debug_str` show the only path strings present in one build
and absent in the other are exactly (example, classic):

```text
/tmp/opencode/cli-esp32-esp32-1/sketch
/tmp/opencode/cli-esp32-esp32-1/sketch/sketch.ino.cpp
```

(and the analogous `-2` paths in build 2). The single differing `.debug_line` byte is the
same digit: classic file offset `0x2de18d` = `0x31` (`'1'`) → `0x32` (`'2'`).

### Cause B — `.debug_str` emission ORDER is nondeterministic

After replacing the numbered path with a canonical same-length path in both ELFs, the
ELFs still differ in 3579 bytes (classic), all in `.debug_info`/`.debug_str`.
`readelf -p .debug_str` shows both builds contain the **same set** of 14500 strings
(classic; 17197 for C3) but in a **different order** — first divergence at index 59:

```text
build 1: /tmp/opencode/cli-esp32-esp32-0/sketch/sketch.ino.cpp
build 2: _ZSt9nextafteree
```

The `.debug_info` differences are DWARF string *offsets* (LEB128 references) shifting to
follow that reordered string table (e.g. `0x51119`: `04 01 a0 01` vs `04 13 08 00`;
`0x5289c`: `8c 06` vs `56 06`). GCC's debug-string interning order is pointer/hash
iteration order, so it varies run-to-run even with the same sources and `SOURCE_DATE_EPOCH`.

The installed SDK response files force this on every compilation unit:

```text
/home/danish1075/.arduino15/packages/esp32/tools/esp32-libs/3.3.10/flags/{c_flags,cpp_flags,S_flags}
  … -gdwarf-4 -ggdb -freorder-blocks …
```

## 3. app.bin / merged.bin: only two hash fields

All 65 differing bytes of `sketch.ino.bin` are at:

- `0xB0`–`0xCF` (32 B): esptool patches `sha256(input ELF)` into the app image here. It
  changes because the DWARF bytes above change the ELF hash.
- `0x45A10`–`0x45A2F` (32 B, file size `0x45A30`): SHA256 digest of bytes
  `[0x00, 0x45A0F]`; it changes because the patched field changed. (`0x45A0F` is the
  checksum byte; it is unchanged — the flash segment bytes are unchanged.)

`sketch.ino.merged.bin` differs in the same 65 bytes at app-partition offset `0x10000`:
`0x100B0`–`0x100CF` and `0x55A10`–`0x55A2F`. App-description time/date fields are
identical (`SOURCE_DATE_EPOCH=0` works); build-path strings do **not** appear in the
flash image.

## 4. Consequence

Golden ELF hashes are meaningless (DWARF order), and Wokwi-style hash comparison of
`sketch.ino.bin`/`merged.bin` fails only because the ELF-SHA field is derived from a
nondeterministic ELF — the flashed bytes themselves are stable. Fix in
`packs/esp32-deterministic.mjs`: clone the installed response files into the worktree,
strip only `-gdwarf-4 -ggdb`, and point `compiler.{c,cpp,S}.flags` at the clones with
`arduino-cli --build-property`. This keeps every ABI/link flag byte-identical and removes
all volatile DWARF. Verified in `docs/esp32-determinism.md`.
