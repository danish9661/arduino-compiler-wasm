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
`esp32-esp32-esp32-pruned` is 9,349,548 B on the wire / 50,113,024 B unpacked,
instead of the full 25,273,382 B / 131,643,392 B pack. The full pack is fetched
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
| ESP32 browser (classic + C3) | 21/21 |
| Full firmware UI | 71/71 |
| Browser UI | 20/20 |
| STM32 browser | 13/13 |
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
