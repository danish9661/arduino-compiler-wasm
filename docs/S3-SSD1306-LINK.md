# ESP32-S3 SSD1306: browser ld.lld link proof (lane `m0/esp32-browser`)

Status: **L1-build artifact only**. No engine run, no L2, no `ready` claim, no
upstream/main/web source edits. All inputs are read-only real artifacts from
pinned `esp32:esp32@3.3.10` / `fqbns.json`; the only new file is a **pack-local
overlay** with a byte-exact, documented transform of a real IDF linker script.

Generated 2026-11-28. Reproduce with:

```bash
node test/build-s3-overlay.mjs   # deterministic overlay from the real script
node test/s3-link-proof.mjs      # baseline error + fixed clean link, offline
```

Evidence: `test/s3-link-proof.json`, `test/s3-link-proof.log`,
`assets/esp32/s3-overlay.json`, `assets/esp32/s3-overlay.tar.br`.

## 1. Exact root cause

The browser builds `esp32:esp32:esp32s3` with `web/full-worker.js` `espBuild()`:
`plan.targets[fqbn].link.argv` is passed to `ld.lld` with every `-T <name>`
remapped to `/lnk/<name>`. The core pack has `lnk/memory.ld` but **no**
`lnk/sections.ld`; the mounted S3 Wire pack supplies
`lnk/sections.ld` byte-identical to the pinned real IDF
`esp32s3-libs/3.3.10/qio_qspi/sections.ld`:

| Artifact | Bytes | SHA256 |
|---|---:|---|
| installed real `qio_qspi/sections.ld` | 99,632 | `82fe0db9fd6b0378a5b137bd7ad2b6dbfb2478edd5bd3e4ef6ffcb57793c27b8` |
| Wire pack member `lnk/sections.ld` | 99,632 | `82fe0db9…` (identical) |
| S3 Wire pack (`24e6de49…`) | 166,298 | `24e6de490e46cc634ba02bda5009e0fc19d14f9a978c837bbc0a00e9a7d4901e` |

Line 182 of that script, inside `.iram0.vectors`, is

```
    . = 0x0;          /* then 0x180, 0x1c0, … 0x400 */
```

GNU ld reads a bare `. = <value>` inside an output section as a **section-relative
offset**; the Espressif `ld.lld` 22.1.4 in `clang.wasm` reads it as an **absolute
VMA**. At `iram0_0_seg` origin `0x40374000`, lld tries to move the counter back
to `0x0`:

```
ld.lld: error: /lnk/sections.ld:182: unable to move location counter (0x40374000) backward to 0x0 for section '.iram0.vectors'
```

This is LLVM issue 40514 (also recorded in main
`eval/m0/esp32/l1-final/error-log.md` for classic `.rtc.dummy` / `.iram0.vectors`).
It is **not** a missing script, not a bad `-T` path, and not a wrong library
pack. There is **no lld-compatible "real" S3 script variant**: all five pinned
`3.3.10` S3 scripts (`qio_qspi`, `dio_qspi`, `qio_opi`, `dio_opi`, `opi_opi`)
carry the same `. = 0x0;` construct. Replacing the Wire script with another
real variant cannot fix the link.

Offline reproduction used the exact browser argv; baseline `ld.lld` exit 1,
20 unique errors, stderr sha256
`4d6bd8280eee186d66d96d32b49a8f6d67daef3dc07f69149e66a82b8e561895`.
The first error is the exact browser error above.

## 2. Honest fix: pack-local overlay, not a new "real" script

`test/build-s3-overlay.mjs` reads the Wire pack member (and independently the
installed pinned file), checks both against `82fe0db9…`, and applies **16 exact
line changes** (provenance + every `from`/`to` string in
`assets/esp32/s3-overlay.json`):

1. eleven vector offsets: `. = 0x0;` → `. = _iram_start;` and
   `. = 0x180;` … `. = 0x400;` → `. = _iram_start + <off>;` (symbol already
   defined at the top of `.iram0.vectors`; same transform as main's classic
   `eval/m0/esp32/link-lld/esp32-l1/sections.ld`);
2. keep clang's `.init_array` in `__init_array_start` using the exact construct
   from the **real** C3 IDF script (`c3-parity/sections.ld`), instead of letting
   the orphan land in `rtc_reserved_seg`;
3. discard `.dtors` (same pack-local fix as the classic lld overlay; IDF does
   not use it);
4. remove the unused NOLOAD `.ext_ram.dummy` output section (no input pattern;
   lld rejects the intentional `extern_ram_seg`/`drom0_0_seg` VMA overlap
   documented in the core pack's `lnk/memory.ld:94-98`);
5. move `*(.*Vector.literal)` into a `.vector_literals` section **before**
   `.iram0.vectors` (classic overlay precedent, fixes `R_XTENSA_SLOT0_OP`
   out-of-range on `libxtensa.a` vectors).

| New artifact | Bytes | SHA256 |
|---|---:|---|
| `assets/esp32/s3-overlay.tar.br` (on-wire) | 11,716 | `1074922d62657e81a73fa2641660472ac892fd1920d8a7be3d883eb8a477121b` |
| unpacked tar | 101,376 | `8b29140cdb8a8579edb40019623fef8faf94b657721018555bd5e722b33ab617` |
| member `lnk/sections.ld` (pack-local transform) | 99,578 | `21b30a6f9b6ec03e9e7b121550cd6cf8454cade871717ae61a43618ede299a7b` |

Rebuilding the overlay twice produced byte-identical br/tar/script hashes.

## 3. Exact web-side recipe (not applied — web is read-only for this lane)

No argv token changes: keep the harvested `target.link.argv` exactly as
`espBuild()` builds it. `espBuild()` already mounts every `cfg.auxPacks` file
into `state.files` **after** core and library packs, so adding one aux spec
overrides `/lnk/sections.ld` at the plan's `-T` path. Two edits would be needed
by the web lane:

1. publish `assets/esp32/s3-overlay.tar.br` at
   `/packs/esp32/s3-overlay.tar.br` and add this entry to `web/esp32-assets.js`:

```js
"s3-overlay": {
  "url": "/packs/esp32/s3-overlay.tar.br",
  "bytes": 11716,
  "sha256": "1074922d62657e81a73fa2641660472ac892fd1920d8a7be3d883eb8a477121b",
  "unpackedSha256": "8b29140cdb8a8579edb40019623fef8faf94b657721018555bd5e722b33ab617",
  "files": 1,
  "unpackedBytes": 101376
}
```

2. in `web/board-runtime.json`, board `esp32:esp32:esp32s3`, append to
   `auxPacks` (after the existing `x32-sysroot` entry — `espBuild()` mounts all
   aux packs after the library packs, so this overwrite wins):

```json
{ "key": "s3-overlay", "url": "/packs/esp32/s3-overlay.tar.br",
  "bytes": 11716,
  "sha256": "1074922d62657e81a73fa2641660472ac892fd1920d8a7be3d883eb8a477121b",
  "unpackedSha256": "8b29140cdb8a8579edb40019623fef8faf94b657721018555bd5e722b33ab617",
  "files": 1 }
```

If the web lane instead repacks a core pack, the lld-compatible
`lnk/sections.ld` must be placed at that exact path; but that script is a
pack-local transform, **not** a byte-for-byte real IDF file, so it must carry
the provenance above. Do not claim a "real IDF script" for it.

## 4. Proof totals (offline, real browser toolchain)

Inputs verified in test: `clang.wasm` sha
`7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`
(reference asset, not our build), S3 core pack sha `05f7b3cb39…` (22,215,358 B,
flagsHash `cb661e7b…`), x32-sysroot sha `2568fa7a…`, and the five library packs
Wire / SPI / Adafruit_BusIO / Adafruit_GFX_Library / Adafruit_SSD1306 with the
exact hashes recorded in `test/s3-link-proof.json`.

| Check | Result |
|---|---|
| baseline reproduces exact browser error at `/lnk/sections.ld:182` | PASS (20 unique errors, exit 1) |
| fixed `ld.lld` exit | **0** (not trapped) |
| `ld.lld: error:` lines in fixed stderr | **0** |
| ELF magic / machine / type | `7f454c46` / **94 (EM_XTENSA)** / 2 (ET_EXEC) |
| ELF bytes / sha256 | 8,913,940 / `596e1e8de2a772b2ff64c07009a0e50997fb9323d743ad2d02ff29e22c782cbf` |
| strong undefined symbols (`llvm-nm`) | **0** (7 weak undefined, all pre-existing IDF hooks) |
| fixed stderr | 3 benign orphan-placement warnings, sha `dab73ec2bc…` |
| clang compile of SSD1306 sketch | exit 0, 799 tokens, object sha `3e560eadcf0e…` |
| link argv | 428 tokens (exact `espBuild` transformation), sha `cb053e21ef…`; 302/703 plan archives resolved from mounted real packs |
| repeatability | second run: identical baseline stderr sha, identical fixed ELF sha, identical overlay sha |

## 5. Blockers / not claimed

- No web/board-runtime edit was made in this lane; the browser will keep
  failing until the web lane mounts `s3-overlay` as described above.
- The overlay is a **pack-local transform**, not a real IDF file; it must be
  labelled as such in any UI provenance note.
- No image merge, engine run, serial trace or L2/ready claim: this is an ELF
  link proof only. The EE/provenance note in main board-runtime already says
  "no engine run, no L2, no ready claim" and must remain.
- The real SSD1306 sketch used here is a deterministic test sketch in
  `test/s3-link-proof.mjs`, not the UI's canary source; it exercises the same
  five real library packs and the same plan argv.
