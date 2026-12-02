# ESP32 app image + merged flash image (verified byte layout)

Source of truth: arduino-cli 1.5.1 + esp32:esp32@3.3.10 + esptool 5.3.0 reference build
(`eval/m0/esp32/build/reference/`), reproduced by `packs/esp-image.mjs` and
`packs/esp-merge.mjs` **byte-for-byte**. All offsets below are file offsets in `sketch.ino.bin`
unless stated otherwise.

## 1. App image header (24 bytes)

| Offset | Size | Value (this build) | Meaning |
|---|---|---|---|
| `0x00` | 1 | `0xE9` | `ESP_IMAGE_MAGIC` |
| `0x01` | 1 | `0x06` | segment count after MMU-alignment padding (patched last; not checksummed) |
| `0x02` | 1 | `0x02` | flash mode `dio` (`qio=0,qout=1,dio=2,dout=3`) |
| `0x03` | 1 | `0x2F` | flash size/freq = `0x20` (4 MB) + `0x0F` (80 m) |
| `0x04` | 4 | `0x40081A74` | ELF entry point, little-endian |
| `0x08` | 1 | `0xEE` | extended header: `wp_pin` (disabled) |
| `0x09`–`0x0B` | 3 | `0` | SPI drive strengths, two nibbles per byte |
| `0x0C`–`0x0D` | 2 | `0` | `chip_id` (0 for ESP32) |
| `0x0E` | 1 | `0` | `min_rev` |
| `0x0F`–`0x10` | 2 | `0` | `min_rev_full` |
| `0x11`–`0x12` | 2 | `0xFFFF` | `max_rev_full` — **this is the offset that matters** |
| `0x13`–`0x16` | 4 | `0` | reserved |
| `0x17` | 1 | `0x01` | `append_digest` flag |

Exact first 24 bytes (hex): `e9 06 02 2f 74 1a 08 40 ee 00 00 00 00 00 00 00 00 ff ff 00 00 00 00 01`.
The image header (byte `0x01`) is written as the *initial* section count, then overwritten with
the final count after padding segments are inserted.

## 2. Segments, checksum, digests

From `0x18`, each segment is `<addr:u32><len:u32><data:len>`; data is padded to a 4-byte
multiple when its address is nonzero. Measured table:

| # | Header offset | Load address | Length | Data ends |
|---|---|---|---|---|
| 0 | `0x18` | `0x3F400020` | `0x11868` | `0x11888` |
| 1 | `0x11888` | `0x3FFBDB60` | `0x41C4` | `0x15A54` |
| 2 | `0x15A54` | `0x40080000` | `0xA5BC` | `0x20018` |
| 3 | `0x20018` | `0x400D0020` | `0x20980` | `0x409A0` |
| 4 | `0x409A0` | `0x4008A5BC` | `0x503C` | `0x459E4` |
| 5 | `0x459E4` | `0x50000200` | `0x20` | `0x45A0C` |

Segments 1 and 2 are *fronts of RAM segments* consumed as 64 KB MMU-alignment padding for
segment 3 (`call8`/flash mapping constraint: after the 8-byte segment header,
`file_pos % 0x10000 == addr % 0x10000`). The remainder of segment 2 is segment 4.

- `0x45A0C`–`0x45A0E`: three zero pad bytes.
- `0x45A0F`: checksum byte `0x42`; seeded `0xEF`, XOR-folded over every emitted segment's data
  (including padding segments), never over the header.
- `0x45A10`–`0x45A2F`: 32-byte SHA256 of bytes `[0x00, 0x45A0F]` (checksum inclusive).
- Total file length `0x45A30` = **285,232 bytes**.
- ELF SHA256 is patched into the image at file offset **`0xB0`** (inside `.flash.appdesc`),
  over 32 zero bytes. Here it equals `f991c441…6d88666e5` (the sha256 of the input ELF).
  This patch happens *before* checksum and digest computation.

## 3. The three exact gotchas debugged

1. **`max_rev_full` lives at `0x11`, not `0x0E`/`0x0F`.** Writing `0xFFFF` at `0x0E` or `0x0F`
   corrupts `min_rev`/`min_rev_full` and produced a 4-byte diff at offsets 15–18. The
   16-byte extended header starts at `0x08`; `min_rev_full` is `0x0F`–`0x10` (zero here) and
   `max_rev_full` is `0x11`–`0x12` (`0xFFFF`).
2. **MMU-alignment padding segments keep the RAM segment's address.** esptool's
   `ImageSegment.split_image()` copies the segment including its `addr`; the front chunk is
   emitted as its own segment at the *original* RAM address (`0x3FFBDB60`, `0x40080000`), and
   only the remaining chunk's address advances. Emitting those pads at address `0` produced
   two wrong segment headers (4-byte diffs at `0x11888` and `0x15A54`).
3. **Checksum alignment is `(16 - 1) - (pos % 16)`, not `(16 - pos % 16) % 16`.** At
   `pos = 0x45A0C` esptool seeks forward **3** bytes and writes the checksum at `0x45A0F`;
   the "obvious" formula seeks 4 and shifts the digest by one byte (33-byte tail diff,
   285,233-byte file). The digest is appended immediately after the checksum byte.

A fourth, non-byte-level trap: `llvm-objcopy -O binary` on the ESP32 ELF yields
**281,018,880 bytes** because the LOAD LMAs span `0x3F4…`–`0x500…`. A segment-aware writer is
mandatory.

## 4. Merge offsets (`esptool merge-bin`, padded to 4 MiB with `0xFF`)

| Component | Classic `esp32:esp32:esp32` | `esp32:esp32:esp32c3` | Bytes here |
|---|---|---|---|
| bootloader | **`0x1000`** | **`0x0000`** | 25,024 |
| partitions | `0x8000` | `0x8000` | 3,072 |
| `boot_app0.bin` | `0xE000` | `0xE000` | 8,192 |
| app image | `0x10000` | `0x10000` | 285,232 |

Offsets come from each board's `build/flash_args` — plan §6.6's "bootloader @0x0" is wrong for
classic ESP32. The merged file is 4,194,304 bytes; every gap is filled with `0xFF`.

## 5. Verification

```bash
cd /tmp/opencode/wasm-m0/esp32
node packs/test-esp-image.mjs
```

Both writers require provenance: `--meta eval/m0/esp32/image/meta.json --flags-hash <flagsHash>`.
`meta.json` must carry `flagsHash` matching the expected value and `elfSha256` / `appSha256`
matching the input bytes; a missing or mismatched hash refuses the build before writing any
output. The test includes two negative cases (swapped `flagsHash`, deleted provenance hash)
and verifies the valid artifacts are unchanged.

Expected output: six `PASS` lines and `ALL PASS`. Expected sha256 values:

```text
app.bin    6c9e199e9b56fb3b8bf7e5c88a4fbfa55b5062fee4fe142f4efeea08968acce8
merged.bin f41c475e1a011913eedcd5bdc423a768f341a86755757a256c3c3c1cb04f1e95
```

The writer supports `--chip esp32|esp32c3` (default `esp32`; C3 sets `IMAGE_CHIP_ID=5` at
offset `0x0C` and uses DROM `0x3C000000`/IROM `0x42000000` ranges with no `<0x24` page-end
workaround), `--elf ... --flash-mode dio --flash-size 4MB --flash-freq 80m
--elf-sha256-offset 0xb0 --oracle <reference>` and `--app <prebuilt.bin>` pass-through;
the merger supports `--board esp32|esp32c3` or explicit `<offset> <file>` pairs. This proves
packaging parity only — it is not an L1/L2 result and does not imply a clang/lld link works.
