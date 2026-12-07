# Browser engine memory — classic ESP32 build

Measured with `web/mem-profile.mjs`, which drives one real SSD1306 build in
Chrome and samples the **Chrome process-tree PSS** every 100 ms (PSS, not RSS:
shared pages are counted once, in proportion to mappings). Compile artifact
only: no engine run, no L2, no board/family ready claim.

Fixture: `esp32:esp32:esp32` · SPI, Wire, Adafruit GFX, Adafruit SSD1306,
Adafruit BusIO · 9 verified packs (142.2 MiB unpacked with the full core pack;
67.0 MiB with the pruned core pack — see the follow-up below).

## Result

| | Before | After (6 runs) |
|---|---|---|
| Idle before build | 482–496 MB | 464–480 MB |
| **Peak during build** | **1,481 MB** | **1,105–1,179 MB** |
| Idle after build | 1,470–1,480 MB | 578–934 MB (GC timing) |
| Warm unchanged source | no compile | no compile (result cache) |
| Edit → rebuild | ~1.5 s | ~3.5 s (packs reload; accepted) |

Peak is ~20–25% lower and the after-build floor drops by 0.6–0.9 GB. Firmware
bytes are unchanged: ELF `13,006,844 B`
`b3dfdb0ac3a10ab216306e409438a836dbf2ae2712ef2c95fcd6258b470c9b42` and merged
`4,194,304 B`
`a5419a047e4e389f9e6e5c505448aa02d07017941e9cfb1e269d004e604ecedc` in every run.

The deployed Pages build was checked the same way after the workflow
finished: 9 packs, 315 resolved archives, peak 1,162 MB, idle-after 622 MB,
both hashes identical, no console errors.

## Pruned classic pack (follow-up)

The classic ESP32 worker now loads **only the pruned core pack first**:
`esp32-esp32-esp32-pruned` is 10,483,380 B on the wire / 56,394,240 B unpacked,
instead of the full 25,568,431 B / 132,929,536 B pack. The full pack is fetched
only when a build fails on content the pruner omitted (`fallback: true`).

Four fresh runs of `web/mem-profile.mjs` on the same fixture:

| | Full pack (6 runs) | Pruned pack (4 runs) |
|---|---|---|
| Idle before build | 464–496 MB | 425–488 MB |
| **Peak during build** | **1,105–1,179 MB** | **976–1,089 MB** |
| Idle after build | 578–934 MB (GC timing) | 817–1,083 MB (GC timing) |
| Unpacked packs | 142.2 MiB | **67.0 MiB** (70,235,434 B) |

Every run produced the same firmware bytes: ELF `13,006,844 B`
`b3dfdb0ac3a10ab216306e409438a836dbf2ae2712ef2c95fcd6258b470c9b42` and merged
`4,194,304 B`
`a5419a047e4e389f9e6e5c505448aa02d07017941e9cfb1e269d004e604ecedc`, with no
console errors. The fallback path keeps both packs resident for one retry; that
worst case is not measured here.

## Pruned packs across the boards

All fourteen FQBNs ship a pruned pack and load it **first**: AVR, STM32 (GenF1
and Nucleo-64 F411RE), RP2040 (Pico, Pico W, Pico 2 ARM, Pico 2 RISC-V) and all
four ESP32 boards. AVR, STM32, RP2040 and ESP32 C3/S3/C6 prune headers only
(every archive stays byte-identical); the ESP32 classic pack additionally thins
archives, which was proven byte-exact for that pack only.

| Board | Full pack | Pruned pack | Saved |
|---|---:|---:|---:|
| AVR Uno | 950,205 | 209,336 | 78.0% |
| AVR Nano | 951,384 | 210,245 | 77.9% |
| AVR Mega | 960,675 | 218,811 | 77.2% |
| AVR Leonardo | 968,415 | 227,373 | 76.5% |
| STM32 GenF1 | 3,373,834 | 2,263,519 | 32.9% |
| STM32 Nucleo-64 F411RE | 5,175,892 | 2,482,822 | 52.0% |
| RP2040 Pico | 15,760,329 | 9,956,478 | 36.8% |
| RP2040 Pico W | 15,896,094 | 9,991,608 | 37.1% |
| RP2040 Pico 2 | 15,981,844 | 10,035,518 | 37.2% |
| RP2040 Pico 2 RISC-V | 48,806,932 | 30,425,968 | 37.7% |
| ESP32 classic | 25,568,431 | 10,483,380 | 59.0% |
| ESP32-C3 | 27,451,665 | 18,210,979 | 33.7% |
| ESP32-S3 | 22,215,358 | 14,337,397 | 35.5% |
| ESP32-C6 | 28,616,979 | 18,976,318 | 33.7% |

Exactness was proven per family: `packs/pack-build.mjs` compares full vs pruned
object, ELF and packaged bytes offline for AVR/STM32/RP2040, and
`web/test-esp32-browser.mjs` proves C3/S3/C6 produce the full pack's exact ELF
(`b55b81f5…`, `e69f1b84…`, `5fee2430…`) while fetching only the pruned pack.
The two new packs were checked the same way before wiring: F411RE ELF
`39a2b56d…` and packaged `7d851ecf…`; Pico 2 RISC-V object `f230d3b5…`, ELF
`51c6c308…` and UF2 `a13b917f…` are identical from the pruned and full packs.

Coverage and the no-fallback requirement are enforced, not implied:

- `packs/test-pruned-coverage.mjs` is registry-driven and has **no exclusions**:
  every FQBN with a core pack must publish exactly one pruned pack whose
  `prunedFromSha256` equals that core's sha256, whose recorded bytes are
  smaller, and whose `pack-files.json` route agrees. It passes **187/187**.
- `web/test-pruned-only-all.mjs` builds the shipped demo on **all 14 boards**
  in strict mode (`?strictPacks=1`) with the pruned pack only and requires
  `fallback` to be absent, `strictPacks: true`, exactly one request for that
  board's pruned pack, zero requests for that board's full core pack, the
  loaded core stats to be the pruned bytes, and a real ELF for the family.
  **ALL PASS**, with F411RE ELF `39a2b56d…` and Pico 2 RISC-V UF2
  `a13b917f…` matching the offline full-vs-pruned proof exactly.
- `web/test-pruned-fallback.mjs` still proves the safety net itself (forced
  omitted header → one full-pack retry, `fallback: true`, byte-identical ELF).
  The fallback exists for genuinely unsupported sketches; it is not reachable
  for any shipped board demo, which is what `test-pruned-only-all` asserts.

Strict mode for integrations that must never fetch the full pack:
`cfg.allowFullFallback: false` (UI: `?strictPacks=1` or
`window.__fullSetAllowFullFallback(false)`) removes the second attempt. The
pruned pack still loads alone, and an omitted header now fails the build by
name with `strictPacks: true`, a `strict pruned packs: full-pack fallback
disabled` step and zero full-core requests. The UI default stays `true`, so the
safety net is intact. `web/test-pruned-fallback.mjs` covers both policies per
family: fallback works, strict fails loudly without the full pack, and both
produce the same bytes when content is present.

Regeneration is no longer a trap: `web/build-manifests.mjs` now keys each STM32
board uniquely (`stm32-f1`, `stm32-f411`, …), gives the RISC-V Pico 2 its own
`rp2040-rpipico2-riscv` key, enables the real `stm32` / `generic-rp2040` build
modes, uses each board's own core hash for `libraryFlagsHash`, and preserves the
per-board lld and LEDC auxiliary packs. Re-running it reproduces this 14/14
overlay, so the coverage guard is checking generated truth rather than a manual
patch that the next regeneration would erase. `npm run test:packs` runs both the
record checks and the coverage guard; `npm run test:pruned-only` runs the
all-board proof.

## ESP32 library extensions

The four ESP32 manifests carry three family-specific extension libraries after the
canonical 100 rows: the official **BLE 3.3.10** (317,592 B classic / 306,344 B S3 /
466,493 B C3 / 466,312 B C6; the classic pack bundles its `Preferences` dependency),
**NimBLE-Arduino 2.6.0** (1,339,929 B classic / 1,332,050 B S3 /
1,577,321 B C3 / 1,549,838 B C6) and **ESP32 HID Keyboard 1.0.1** (18,354 / 18,143 /
22,541 / 22,594 B). They are ordinary library packs, mounted only when selected, so
they do not change the core-pack memory measurements above; `libraries/index.json`
now lists **995 packed entries** (983 canonical + 12 extension entries) and
`counts.extensionRows = 12`. `packs/esp32-extensions.mjs --check` re-opens every
extension pack and re-verifies size/sha256 and embedded flagsHash.

The official BLE sketch builds in strict pruned mode on C3/C6 (real ELF). On the
Xtensa boards the pack is complete but ld.lld cannot link it: classic overflows
IRAM by 2,595 B, S3 hits `R_XTENSA_SLOT0_OP out of range`. The full pack fails the
same way, so this is a toolchain limit, not an omission.


## What was holding the memory

Instrumenting the WASI host on the baseline build showed:

- `path_open` copied every file it opened: **270,959,045 B** copied in one
  build, of which `fd_close` wrote **296,990,942 B** back into the FS map.
  Headers and the ~84 MB of core archives were therefore duplicated on top of
  the 131.6 MB unpacked pack.
- The compiled `clang.wasm` module, the decompressed pack tars and the include
  VFS stayed resident for the worker's whole lifetime, so the post-build floor
  was as high as the peak.
- `getModule()` used `response.body.tee()` plus a drain loop, keeping a second
  copy of the wasm alive whenever compilation lagged behind the download.

## Engine changes

`web/wasi.js`

- Read-only `path_open` now shares the pack's verified `Uint8Array` instead of
  copying it.
- `fd_write` / `fd_filestat_set_size` are copy-on-write and mark the fd
  `dirty`; `fd_close` persists only dirty files. A read-only close no longer
  replaces the shared view with a private copy.

`web/toolchain.js`

- `releaseToolchainCaches()` drops `packCache`, `auxCache`, `sysrootPromise`,
  `fsPromise`, `modulePromise` and `moduleMeta` after a build.
- Pack and aux Cache API entries store the **compressed** source bytes
  (25.3 MB for the classic core) and decode on every hit, instead of storing
  the 131.6 MB decompressed tar. `decodePackBytes` still accepts old raw-USTAR
  entries, so existing caches keep working.
- `getModule()` compiles directly from the response stream; the `tee()`
  counter branch is gone.
- `bytesStream()` feeds `DecompressionStream` without `Blob([bytes])`, which
  copied the compressed pack before decompression started.

`web/worker.js`

- Builds and library builds release the toolchain caches in `finally`;
  `fullCtx.module` is cleared after each build. Unchanged-source reuse still
  answers from the result cache without compiling, but an edit re-fetches and
  re-verifies packs — slower by design.

Not changed: linker argv is still plan-driven and the full resolved archive
list is still passed. Deduping `target.libs` to 58 distinct archives and
`--threads=1` were both tried and rejected: dedupe changed the ELF and broke
the 297-resolved-archive check; `--threads=1` produced identical bytes with no
measurable memory win.

## Tests after the change

| Suite | Result |
|---|---|
| ESP32 browser (classic + C3/S3/C6) | 29/29 |
| Full firmware UI | 71/71 |
| Browser UI (AVR pruned) | 20/20 |
| STM32 browser (pruned-first) | 13/13 |
| Multifile | 14/14 |
| Big firmware | 20/20 |

Evidence: `web/ESP32-BROWSER.md`, `web/FULL-UI-REPORT.json`, `web/TEST.md`,
`web/STM32-BROWSER.md`, `web/MULTIFILE-REPORT.json`, `web/BIGFIRMWARE.md`.

## Reproduce

```bash
node web/mem-profile.mjs                     # JSON to stdout
OUT=/tmp/mem.json node web/mem-profile.mjs   # or write a file
```

`CHROME` (default `/usr/bin/google-chrome`), `PORT` (8795), `CDP` (9333) and
`BASE` (use an already-running site) are environment-overridable.
