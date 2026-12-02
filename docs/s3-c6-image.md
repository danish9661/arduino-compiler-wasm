# ESP32-S3 / ESP32-C6 real image + merge path (offline proof only)

No web/upstream edits. No engine run. No L1/L2/ready claim.

## Harvested values (source → value)

| Value | S3 | C6 | Source (sha256) |
| --- | --- | --- | --- |
| chipId | `9` | `13` | pinned esptool 5.3.0 `esptool` binary `7a2862c7…7122` (PYZ `esptool.targets.esp32s3` `b8a74ea0…`, `esp32c6` `80bc742b…`); real `sketch.ino.bin` header bytes 12–13 |
| drom | `0x3c000000–0x3e000000` | `0x42800000–0x43000000` | same PYZ class constants `DROM_MAP_START/END` |
| irom | `0x42000000–0x44000000` | `0x42000000–0x42800000` | same PYZ class constants `IROM_MAP_START/END` |
| bootloader offset | `0x0` | `0x0` | `eval/m0/esp32/build/{s3,c6}/flash_args` `2a14bcd5…`, esptool `BOOTLOADER_FLASH_OFFSET` |
| workaround | `false` | `false` | esptool 5.3.0 `save_flash_segment` is ESP32-classic-only; byte-exact reproduction |
| ELF SHA-256 offset | `0xb0` | `0xb0` | esptool 5.3.0 `elf2image --elf-sha256-offset 0xb0` reproduces real app bins byte-for-byte |
| flash freq bits | default map (`80m=0xf`) | `80m=0x0, 40m=0x0, 20m=0x2` | esptool 5.3.0 `elf2image` header byte 3 for each frequency; real `flash_args` says `80m` |
| flash size bits | shared (`4MB=0x20`) | shared | esptool 5.3.0 `elf2image` 1/2/4/8/16 MB probes |
| merge offsets | `0x0 / 0x8000 / 0xe000 / 0x10000`, pad 4 MB | same | real `flash_args` |

Full source paths/hashes in `eval/s3-c6-image.json` → `provenance`.

## Minimal main-web recipe

`web/esp32-image.js`: add the two `CHIPS` entries and the optional per-chip flash-frequency lookup shown in `test/esp32-image.proposed.mjs` (diff is 3 hunks / 4 changed lines). `mergeEspImage` needs **no** change.

`web/full-worker.js`: widen the ELF-only early-return guard to admit `s3` and `c6`; keep `elfSha256Offset: 0xb0` and the existing blob/merge path.

## Proof

`node test/s3-c6-image.mjs` → `ALL PASS (34 checks)`, deterministic evidence `eval/s3-c6-image.json` (same sha256 on rerun).

- S3 app: 313856 B `f228cd9c…d0688` (byte-identical to arduino-cli/esptool); merged 4194304 B `65989a12…26330` (byte-identical to arduino-cli `sketch.ino.merged.bin`).
- C6 app: 276272 B `894378cc…5f49b` (byte-identical); merged 4194304 B `2177cd58…9ba9a` (byte-identical).

Inputs: real arduino-cli ELFs from `eval/m0/esp32/build/{s3,c6}` + `lnk/{bootloader,partitions,boot_app0}.bin` from the pinned 3.3.10 core packs (byte-identical to the arduino-cli blobs).

## Limitation

`eval/esp32/s3-link-proof.json` and `eval/pack100/esp-fini.json` record linked-ELF hashes for the browser/WASM link shims but do not store the ELF bytes, so they cannot serve as image inputs; the proof uses the real arduino-cli reference ELFs instead. The browser-produced ELF → image seam is therefore proven by code-path identity and byte-exact app/merge output against the real reference, not by re-running the browser build here.
