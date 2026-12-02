# STM32 `eeprom-spi` — real EEPROM dependency objects, plan-declared

> **NATIVE-ONLY L1 (build) evidence.** No browser re-run was performed in this
> worktree; no engine/L2 measurement; no `ready` flag. Main worktree
> (`/home/danish1075/Pictures/wasm-compiler`) was **not** edited.

Branch/worktree: `m0/stm32-fix1`, `/home/danish1075/Pictures/wasm-worktrees/stm32`.

## Failure and root cause (measured, not assumed)

`board-extra/eval/m0/browser-matrix-extra.json` records, for `f411/eeprom-spi`
and `f1/eeprom-spi`:

```
ld.lld: error: undefined symbol: eeprom_write_byte
>>> referenced by sketch.cpp
>>>               /build/sketch.o:(setup)
ld.lld: error: undefined symbol: eeprom_read_byte
```

`web/full-worker.js` builds `{{OBJS}}` from the core plan's `directObjects` plus
**`libPacks.flatMap(l => l.plan.artifacts?.objects ?? l.plan.objects ?? [])`**.
Both old STM32 EEPROM packs contained the correct GCC object under `obj/…` but
their `plan.json` had **no `objects` and no `artifacts.objects`**, so the browser
linker never received it. The SPI pack (rebuilt by the SSD1306 dependency fix)
already declares its two objects — which is why only the EEPROM symbols failed.

**The symbols are library objects, not core objects.** Proof:
`compile_commands.json` from the real arduino-cli build compiles
`/home/danish1075/.arduino15/packages/STMicroelectronics/hardware/stm32/2.12.0/libraries/EEPROM/src/utility/stm32_eeprom.c`
→ `libraries/EEPROM/utility/stm32_eeprom.c.o`; the link map cross-references
`eeprom_write_byte` / `eeprom_read_byte` to that object; `llvm-nm --defined-only`
shows both as `T` (defined) in it. No core pack change is needed or made.

## Exact harvest + rebuild recipe (from this worktree root)

```sh
SOURCE_DATE_EPOCH=0 node packs/harvest-eeprom-evidence.mjs
SOURCE_DATE_EPOCH=0 node packs/rebuild-eeprom-deps.mjs
node packs/update-worktree-manifests.mjs
node packs/test-eeprom-deps.mjs                      # 24/24
node /home/danish1075/Pictures/wasm-compiler/packs/verify.mjs \
  dist/packs100/stm32/stm32-genf1-bluepill-f103c8/eeprom/2.0.1/5509950b \
  --flags-hash 5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377
node /home/danish1075/Pictures/wasm-compiler/packs/verify.mjs \
  dist/packs100/stm32/stm32-nucleo64-nucleo-f411re/eeprom/2.0.1/7cea0993 \
  --flags-hash 7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7
```

`harvest-eeprom-evidence.mjs` compiles the **verbatim** `eeprom-spi` sketch from
the browser matrix with pinned arduino-cli 1.5.1 / core 2.12.0 for both FQBNs
and copies `compile_commands.json`, `build.options.json`, the GCC verbose link
line, link map and ELF into `eval/m0/stm32/eeprom-spi/<tag>/harvest/`. The real
EEPROM object is copied into `<tag>/evidence/` with sha256 provenance; all other
link inputs are copied verbatim and hashed for the offline re-link test. The
harvest scratch directory is disposable; the rebuild reads only committed
evidence. ABI flags/defines are inherited from the old pack's harvested plan and
rechecked against the documented flagsHash — nothing is hand-written.

`rebuild-eeprom-deps.mjs` keeps headers/`library.properties` verbatim, places the
harvested object at the pack's original object path, adds `plan.objects` and
`plan.artifacts.objects` (plus canary/map/elf/object sha256 provenance), uses
main's read-only deterministic serializer (`quality=11`, `lgwin=24`, fixed tar
mtimes/modes) and refuses an unverified pack. Two full harvest+rebuild cycles
produced byte-identical packs.

## Packs and hashes

| FQBN / flagsHash | Pack (worktree repoPath) | bytes | sha256 | object sha256 |
|---|---|---:|---|---|
| GenF1 BLUEPILL_F103C8 `5509950b606e…` | `dist/packs100/stm32/stm32-genf1-bluepill-f103c8/eeprom/2.0.1/5509950b/pack.tar.br` | **5825** | `6c0ccd3c82f0aaa810f27ecf0100ea39fdc6564811588a8537afada25f3ee07b` | `ff9a5fd1c381d9e15f66f36460fca5b54451b07414a9d94273809c4581fb53e4` (2452 B) |
| Nucleo_64 NUCLEO_F411RE `7cea09935768…` | `dist/packs100/stm32/stm32-nucleo64-nucleo-f411re/eeprom/2.0.1/7cea0993/pack.tar.br` | **5819** | `3efe762cbe884a1b30b7218ece4c96c54848834c595fb85e8b3fed2af0b0b60c` | `893b6549f637581653d5f95ad78ba8ddbe7208bc1855d9180972d9106127714c` (2460 B) |

Object paths declared in each pack: F1 `obj/EEPROM/src/utility/stm32_eeprom.c.o`,
F411 `obj/EEPROM/utility/stm32_eeprom.c.o`. Both are byte-identical to the object
in the original packs and to the reference-build object. `meta.sourceHashes`
carries `gcc/stm32_eeprom.c.o` and `canary.json` sha256.

## Link evidence (offline, real argv + real GCC objects)

| Tag | map sha256 (first 12) | ELF sha256 (first 12) | link exit | unresolved | negative control |
|---|---|---|---:|---:|---|
| F1 | `0b2ff3e0c899` | `0d4ace240b26` | 0 | **0** | exit 1, both symbols reproduced |
| F411 | `30eb9822e94d` | `e882a1c8a718` | 0 | **0** | exit 1, both symbols reproduced |

The re-linked ELF is byte-identical to the reference ELF in both cases
(F1 38,460 B, F411 39,504 B). Valid 32-bit ARM EXEC ELF (`machine=40`).
Omitting the EEPROM object reproduces `eeprom_write_byte` and
`eeprom_read_byte` in the linker error — proving the plan declaration is the fix.

## Test totals

| Suite | Result |
|---|---|
| worktree `packs/test-eeprom-deps.mjs` | **24/24** |
| main `packs/test-stm-ssd1306-deps.mjs` | 1/1 (no regression) |
| main `packs/test-stm32-library-store.mjs` | 7/7 |
| worktree `packs/test-f1-seam.mjs` / `test-f1-families.mjs` / `test-f1-plan-browser.mjs` / `test-f411-core.mjs` | 5/5 + 6/6 + 5/5 + 6/6 |
| main `packs/verify.mjs` on the two new packs | 1/1 each (with the matching `--flags-hash`) |

Total **54/54** new + regression assertions, plus main pack-tree verify
113/113 (`dist/packs100/stm32`), 18/18 (`dist/stm32-libs`), 4/4 (`dist/packs/cores/stm32`).

## Exact web-side recipe (main lane; not done here)

1. Copy the two rebuilt `pack.tar.br`, `meta.json`, `plan.json` directories from
   this worktree to the **same** `dist/packs100/stm32/<slug>/eeprom/2.0.1/<flags8>/`
   paths in main (F1 already exists there; F411 is new under `dist/packs100/stm32`).
2. Copy this worktree's `data/fqbns/<slug>/libraries.json` over main's copies —
   only the `EEPROM` row differs (new repoPath, sha256, bytes, object sha256).
   Alternatively point the dev-server's `MAIN_PACKS` map at the worktree paths.
3. Re-run `board-extra/eval/m0/browser-matrix-extra.mjs --case eeprom-spi`; the
   `f1` and `f411` cells should now link. The four ESP32 `pwm-analog` failures are
   a separate lane and are untouched here.

## Blockers / open items

- No browser re-run in this worktree (main dev-server is a separate lane); the
  web-side recipe above must be applied and measured before any claim.
- L2/serial/telemetry parity unmeasured; `ready=false`.
- The `gcc-ar` ar-index mtime non-determinism noted in `docs/stm32-f1.md` is
  unchanged; these packs contain no archives, so their bytes are reproducible.
- M1 under `clang.wasm` + WASI still pending; the re-link test uses host GCC.
