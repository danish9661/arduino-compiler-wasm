# Pack format & packaging (measured, rp2040 M0)

This document describes the **actual** pack built by `packs/build-cores.mjs`,
not a target design. All numbers come from a real `arduino-cli 1.5.1` build of
`rp2040:rp2040@6.0.0` / `rp2040:rp2040:rpipico` in this worktree.

## Measured artifact

| Field | Value |
|---|---|
| Path | `dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br` |
| Pack sha256 | `016846cd0dad482e78a8769e779f141ae86d35dcd5ddaba962acabf6559e0e20` |
| Compressed bytes | **15,024,583** |
| Members in tar | **2,158** (`include` 1,953; `obj` 189; `link` 14; `meta.json`; `plan.json`) |
| flagsHash | `608479fd51c49e37f95057349a0ede8808a51ae583848aee584981ffe9d3f035` |
| Target | `thumbv6m-none-eabi`, soft float, `-march=armv6-m -mcpu=cortex-m0plus -mthumb` |
| Core objects | **188** archive members, all extracted into `obj/` (plus the repacked `obj/core.a`) |
| Defines | 109 (22 literal `-D` + 87 expanded from `@platform_def.txt` / `@rp2040/platform_def.txt`) |
| ABI flags harvested | 9 (`-march`, `-mcpu`, `-mthumb`, `-ffunction-sections`, `-fdata-sections`, `-fno-exceptions`, `-fno-rtti`, `-std=gnu++23`, `-Os`) |
| Verification | `node packs/verify.mjs dist/packs` → `1/1 packs OK`, exit 0 |
| Reproducibility | two consecutive rebuilds produced byte-identical `pack.tar.br` |

Side-by-side `meta.json` and `plan.json` copies are written next to the pack for
inspection; the manifest is `dist/packs/pack.manifest.json`.

## Measured board packs (all built from `rp2040:rp2040@6.0.0`)

| Board / FQBN | Chip / lib dir | Target triple | Pack bytes | sha256 | flagsHash | Verify |
|---|---|---|---:|---|---|---|
| pico `rp2040:rp2040:rpipico` | rp2040 / `lib/rp2040` | `thumbv6m-none-eabi`, soft | 15,024,583 | `016846cd0dad482e78a8769e779f141ae86d35dcd5ddaba962acabf6559e0e20` | `608479fd51c49e37f95057349a0ede8808a51ae583848aee584981ffe9d3f035` | OK |
| pico W `rp2040:rp2040:rpipicow` | rp2040 / `lib/rp2040` | `thumbv6m-none-eabi`, soft | 15,158,388 | `61a96062a1530cf1f50871e028c6518ea84fc1fd5d7babf13f4433fcd4261698` | `eda4c5910afee1ddd1bd2058b213206f681b70f4b0f556cd8531c0ef140bfba7` | OK |
| pico 2 `rp2040:rp2040:rpipico2` | rp2350 / `lib/rp2350` | `thumbv8m-none-eabi`, harvested `-mfloat-abi=softfp -march=armv8-m.main+fp+dsp -mcmse` | 15,246,757 | `89f353d6a23e9c32fb04d56cf4c76f29df1e1ac405edf23c59da9a02773bb28f` | `b29d72771a850c510c1e3f9bd81ddce25322c1b6bb5a1254ce60bcdde0ed25e5` | OK |

### Pruned board packs (measured before → after)

| Board | Full bytes / sha256 / flagsHash | Pruned bytes / sha256 | Saved |
|---|---|---|---:|
| pico | 15,024,583 / `016846cd0dad482e78a8769e779f141ae86d35dcd5ddaba962acabf6559e0e20` / `608479fd…` | 2,033,897 / `7418c18ec5e04c506ee68abb7d18e0adbbaf88d09aca63c90403b2ab3f1ca72e` | 86.46 % |
| pico W | 15,158,388 / `61a96062a1530cf1f50871e028c6518ea84fc1fd5d7babf13f4433fcd4261698` / `eda4c591…` | 2,086,198 / `0df7564edfaa0b548911e2a6247322bf70cc9f8151d5e16debe0c4d1eb22757b` | 86.24 % |
| pico 2 (pack-local link.ld transform) | 15,246,757 / `89f353d6a23e9c32fb04d56cf4c76f29df1e1ac405edf23c59da9a02773bb28f` / `b29d7277…` | 2,125,837 / `8caa61827d24bf84aef566bcbb62181a2359cfd18a2cde835df632a668704ce0` | 86.04 % |

Pico 2 additionally carries a **pack-local linker-script copy**: the GNU-ld
  `EXCLUDE_FILE(*libgcc.a: …)` colon form is not matched by ld.lld, so the pack
  copy uses `*libgcc.a*` to route libgcc softfp helpers into `.data` (RAM), as
  verified with both ld.lld 19 and 23. It was pruned with its own harvested plan: `--target=thumbv8m-none-eabi`
and the harvested `-mcpu=cortex-m33 -march=armv8-m.main+fp+dsp -mfloat-abi=softfp
-mcmse` flags — no pico soft-float flags were reused. Each pruned pack's canary
was recompiled and linked with native clang/ld.lld (0 strong undefined symbols);
exact section deltas and the L1 verdict per board are in
`eval/m0/rp2040/boards/<board>/seam.json` and `docs/rp2040-family.md`.

`node packs/verify.mjs dist/packs` → **8/8 packs OK** (3 board packs + 3 pruned
packs + pico's full/delta supplements). All flags/defines come
from each FQBN's `compile_commands.json`; the target triple is only the clang
cross-driver equivalent. `pico2 W` stays a named stub: no verified RP2350+CYW43
boot2/OTA profile. No L2 execution claim is made for any board.

## Exact tar layout

`pack.tar.br` is a **deterministic USTAR tar** (512-byte headers, fixed mtime 0,
mode `0644`, uid/gid 0, paths sorted, two zero blocks at the end) compressed
with brotli (quality 5, window 20). Paths longer than 100 bytes use the USTAR
`prefix` field. No external libraries, no network, no child processes in the
reader/writer (`packs/pack-format.mjs`).

```
pack.tar.br
├── meta.json               provenance + sha256 of every other member
├── plan.json               the only CI → browser contract
├── include/                headers, original relative layout
│   ├── build-core/         generated headers from <build>/core
│   ├── cores/rp2040/       Arduino.h, api/, ...
│   ├── variants/rpipico/   pins_arduino.h
│   ├── include/rp2040/     platform headers
│   ├── pico-sdk/           Pico SDK include trees
│   ├── gcc/                pinned GCC sysroot + arm-none-eabi C++ headers
│   └── other/<n>/          any other harvested -I directory
├── obj/
│   ├── core.a              deterministic `ar rcsD` repack of the real core objects
│   └── <188 members>       exact `arm-none-eabi-ar t core.a` list
└── link/
    ├── memmap_default.ld         linker script generated by arduino-cli
    ├── memmap_default.template.ld core's unmodified template
    ├── platform_wrap.txt         --wrap= list (platform)
    ├── core_wrap.txt             --wrap= list (core)
    ├── boot2.o, boot2.bin        256-byte stage2 (bin extracted from .boot2)
    ├── ota.o
    ├── libpico.a, liblwip.a, libbearssl.a
    └── gcc/
        ├── libc.a          <pinned GCC>/arm-none-eabi/lib/thumb/libc.a
        ├── libm.a          .../thumb/libm.a
        ├── libstdc++.a     .../thumb/libstdc++.a
        └── libgcc.a        .../lib/gcc/arm-none-eabi/16.1.0/thumb/libgcc.a
```

`plan.json` steps carry placeholders so the browser never re-expands
`platform.txt`:

```json
{ "id": "sketch",   "tool": "clang",         "argv": ["--target=thumbv6m-none-eabi","-c", ..., "{{INCLUDES}}","{{DEFINES}}","{{IN}}","-o","{{OUT}}"] },
{ "id": "link",     "tool": "ld.lld",        "argv": ["--gc-sections","--unresolved-symbols=report-all", ..., "--script={{LINKER_SCRIPT}}","-o","{{OUT}}","--start-group","{{OBJS}}","{{LIBS}}","--end-group"] },
{ "id": "objcopy",  "tool": "llvm-objcopy",  "argv": ["-O","binary","{{IN}}","{{OUT}}"] }
```

The link roots `-u _printf_float`, `-u _scanf_float` and every `-Wl,--undefined=`
runtime-init symbol from `compiler.ldflags` are harvested into the link step.
Dropping the two float roots shrinks `.text` by ~23 KB and fails the M1 size gate.

## flagsHash recipe

```
flagsHash = sha256( canonicalJSON({
  flags:   <ABI-affecting argv flags, in harvested order>,
  defines: <all -D flags, response files expanded, in harvested order>
}) )
```

- `canonicalJSON` sorts **object keys at every level**, emits no whitespace, and
  preserves **array order** — include/flag order is part of the ABI contract.
- ABI flags are selected by `abiFlagsFrom()` in `packs/pack-format.mjs`
  (`-march`, `-mcpu`, `-mtune`, `-mfpu`, `-mfloat-abi`, `-std`, `-O*`,
  `-mthumb`, `-f{function-sections,data-sections,no-exceptions,no-rtti,
  no-threadsafe-statics,short-enums,no-lto}`). Every value comes from
  `compile_commands.json`; **none is hand-written**.
- The same hash is stored in `meta.flagsHash` and `plan.flagsHash`. Verification
  recomputes it from `plan.abiFlags`/`plan.defines`, refuses any difference, and
  additionally accepts an `--flags-hash <expected>` argument from the caller
  (the project plan's hash) to refuse a swapped pack.
- `-Wno-psabi`, `-Wno-volatile`, `-MMD`, `-pipe` and GCC-ld diagnostic flags are
  dropped per plan §7, never folded into the hash.

## Cache key

```
corePackKey = (family, fqbn, coreVersion, flagsHash)
static path = /cores/<family>/<coreVersion>/<fqbn-slug>/<flagsHash[:8]>/pack.tar.br
```

`fqbn-slug` replaces every non-alphanumeric character with `-`
(`rp2040:rp2040:rpipico` → `rp2040-rp2040-rpipico`). The browser caches the
pack bytes under this tuple and invalidates on any of its four members. The
runtime refuses to link a pack whose `flagsHash` differs from the project plan
(`packs/verify.mjs --flags-hash <hash>` is the offline equivalent). Object caches
are keyed by `sha256(source) + argv`; the ELF key is
`(board, fileSignature)` per plan §6.5.

## Immutable-pack rule

A published pack is **never mutated**. Changing a flag, a define, the core
version or any harvested byte changes `flagsHash`/the file sha256 and therefore
creates a **new** path — it does not overwrite the old one. A hash collision or
a mismatched `flagsHash` is a stop-the-line error: refuse to link, report it,
fix the builder (agent.md §1.4). `packs/verify.mjs` enforces this offline by:

1. recomputing the sha256 of **every** tar member against `meta.files` (including
   `plan.json`, excluding only self-referential `meta.json`);
2. rejecting missing **and** unreferenced members (so an injected file cannot
   hide);
3. recomputing `flagsHash` and comparing it to both `meta.flagsHash` and
   `plan.flagsHash`, plus the caller's expected hash if supplied;
4. checking both schemas.

Any mismatch exits non-zero with a per-file reason. Tests in
`packs/test-pack-format.mjs` cover an immutable/deterministic hash, a tampered
object, a dropped/added file, a plan/meta flagsHash collision, a caller-hash
mismatch, and tar/brotli round-trip (10/10 passing).

### Determinism requirements discovered while building this pack

- The build directory **must be wiped before every compile**: arduino-cli's
  incremental mode emits only changed TUs into `compile_commands.json`, which
  otherwise changes the provenance hash.
- arduino-cli writes compilation-database entries in **parallel completion
  order**, so `sourceHashes.compileCommands` hashes a copy sorted by `file`,
  not the raw bytes.
- The harvested `core.a` is repacked with `arm-none-eabi-ar rcsD` (zero
  mtime/uid/gid) to remove archive timestamp variance.
- `builtAt` is fixed to the Unix epoch (override with `SOURCE_DATE_EPOCH`), and
  verification-only CLI arguments are excluded from `meta.cliArgs`.

## Commands

```bash
node packs/test-pack-format.mjs
node packs/build-cores.mjs --family rp2040 --fqbn rp2040:rp2040:rpipico \
     --core 6.0.0 --out dist/packs --verify-against "$PWD/eval/m0/rp2040/harvest.json"
node packs/verify.mjs dist/packs
```

`--verify-against <harvest.json>` diffs the regenerated plan's flags against the
M0 harvest (9 flags, 22 literal defines, 4 response files — all identical).

## Per-family hook contract (`packs/families.mjs`)

`build-cores.mjs` no longer contains a family matrix. `packs/families.mjs`
exports `FAMILIES` with one entry per family, each carrying:
`implemented`, `reason`, `core`, `target`, `package`, `fqbns`, `unimplementedFqbns`
and the four hooks below. Helpers: `assertImplemented(id)` throws
`[id] <reason>` before any filesystem work; `fqbnReason(id, fqbn)` returns a
named reason for an unsupported board or `null`.

| Hook | Signature | Contract |
|---|---|---|
| `transformIncludeTree` | `({files, ctx}) -> files` | Receives the harvested `include/**` map (`relative path -> Buffer`) and returns the map to serialize. A family may add/replace headers **without editing upstream source**. AVR's slot is reserved for the pack-local `pgmspace.h` transform (PROGMEM must resolve inside the pack); the rp2040 implementation is the identity because its unmodified tree was verified in M0. |
| `transformLinkerScript` | `({name, bytes, ctx}) -> {name, bytes}` | Called for every `.ld` member. Returns an **LLD-compatible copy**; the original core script is never rewritten on disk. rp2040 returns the input unchanged (ld.lld 19 accepted `memmap_default.ld` with `EXCLUDE_FILE(*libgcc.a: …)`). |
| `bootArtifacts` | `(ctx) -> [{packPath, source}]` | Declares the boot/bl bootloader payload. Every `source` must already exist on disk when called; the builder copies bytes verbatim and fails loudly if missing. rp2040 returns `link/boot2.o`, `link/boot2.bin`, `link/ota.o`. ESP32 must return `bootloader.bin`, `partitions.bin`, `boot_app0.bin`. |
| `writeEspImage` | `({packPath, packBuf, plan, meta, ctx}) -> {name, bytes, sha256}` | Optional family image writer, called after the pack is written. ESP32 must emit the magic-`0xE9` app image plus the merged `[bootloader@0x0][partitions@0x8000][boot_app0@0xe000][app@0x10000]` binary (plan §6.6). `null` for rp2040/avr/stm32. |

`ctx` = `{family, fqbn, coreVersion, target, coreDir, toolchain, gccPkg, vendor, arch,
linkDir, buildDir, workDir, boot2bin}`.

**Stub status** (all throw `UnimplementedFamilyHook` with a named reason; never a
placeholder pack):

- **avr** — core 1.8.8 ships GCC LTO IR (plan D4); `-fno-lto` GCC rebuild and the
  `pgmspace` include transform are not implemented. No AVR linker script or boot
  list is guessed.
- **stm32** — core 2.12.0 not installed here; per-board CMSIS/HAL include and
  memmap profiles not implemented.
- **esp32** — Xtensa LLD linker-script differences (R1) and the ESP image writer
  are not implemented.
- **rp2040 boards other than `rpipico`** — Pico W needs CYW43/LWIP options;
  pico2/pico2w are RP2350 (`lib/rp2350`, Hazard3 boot2). Named in
  `unimplementedFqbns`; `rpipico` is the only fully implemented board.

`node packs/build-cores.mjs --all --out dist/packs` therefore emits exactly one
pack (rpipico) and prints one `SKIP <fqbn>: [family] <reason>` line for every
other board. A direct `--family <stub>` invocation exits 1 with `FAIL <fqbn>:
[family] <reason>` and writes no pack. Tests: `node packs/test-families.mjs`
(7/7 pass).

## Sketch-scoped supplements (long tail)

A signature-scoped add-on covers sketches whose include graph exceeds the base
pruned pack. It is a **second immutable object**, never a rewrite of the base.

```
sketchSignature = sha256( canonicalJSON({
  source:   <exact .ino text>,
  includes: [[<#include name>, sha256(<resolved header bytes>)], ...]  // sorted by name
}) )

static URL = /supplement/<family>/<flagsHash>/<sketchSignature[:12]>/<mode>/pack.tar.br
mode       = delta | full
```

On disk in this worktree the supplement is written under the base pack's
directory: `dist/packs/pruned/.../<flagsHash8>/supplement/rp2040/<flagsHash>/
<sig12>/<mode>/pack.tar.br`; the URL above is the logical static-origin path.

- **base pack** = `/cores/<family>/<coreVersion>/<fqbn-slug>/<flagsHash[:8]>/pack.tar.br`
  (the pruned 1.86 MB object). `meta.basePackSha256` pins the exact base bytes.
- **delta** contains only the extra headers plus **individual extra object
  files** under `obj/extra/<archive>/<member>` listed in `plan.extraObjs`; it
  never ships a second copy of a whole `.a`, and never contains `link/*.a`.
  The runtime merges `base files + delta files` (delta wins) and appends
  `extraObjs` to `{{OBJS}}` at link time.
- **full** is a self-contained per-signature pruned pack for the same sketch.
  Pick it when a single download is cheaper than two.

Rules:

1. The runtime **must verify** `meta.basePackSha256` against the cached base
   pack before applying a delta; a mismatch is a stop-the-line error.
2. `flagsHash` must match the project's plan in both objects
   (`packs/verify.mjs --flags-hash <hash>` checks this offline).
3. **No silent fallback to the 15,024,583 B full pack.** `prune-pack.mjs
   --for-sketch` reads the full pack only to source the specific headers /
   archive members a signature needs (recorded in `meta.omitted.addedHeaders`
   and the delta object list). Shipping the full pack requires an explicit
   `--base <full pack>`; a missing supplement fails loudly.
4. Omitted files remain guarded by `OmittedPackFileError` naming the file.
   `packs/test-supplement.mjs` proves both the Blink+Serial canary (base pack)
   and a different I2C/Wire sketch (its own delta/full pack) compile and link
   with **0 undefined globals**, and that a missing header still throws by name.

Measured for `eval/fixtures/i2c-wire.ino` (signature `7ce963048446…`):
base 2,033,897 B → **delta 105,981 B** (20 tar members) or **full 2,088,075 B**.
`node packs/verify.mjs dist/packs` → **8/8 packs OK**.

Commands:

```bash
node packs/prune-pack.mjs --for-sketch eval/fixtures/i2c-wire.ino --mode delta
node packs/prune-pack.mjs --for-sketch eval/fixtures/i2c-wire.ino --mode full
node packs/test-supplement.mjs
```

Note: `meta.cliArgs` records the **exact invocation**, so a pack built by `--all`
and one built by explicit `--family/--fqbn/--core` carry different provenance
hashes even though the harvested bytes are identical. The accepted pack in
`dist/packs` was built with the explicit form; the hook refactor kept its bytes
untouched (it lives in a separate verification output tree).
