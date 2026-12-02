# AVR Uno byte-identity investigation — EVIDENCE (honest)

**Question:** can browser-built (clang.wasm/lld) AVR Uno firmware be made byte-identical
to the local arduino-cli GCC firmware?

**Verdict: NO — byte equality with the GCC artifact is impossible.**
The only way two hashes can genuinely match is to build *both* sides with the same
toolchain; that is determinism, not GCC/clang parity, and relabeling a clang build as
the GCC reference is explicitly refused. **No L1/L2/L3 verdict. No `ready`.**
All pre-existing evidence (`eval/report/avr/**`, `eval/adapters/**`, `eval/m0/avr/**`,
`dist/packs/**`, `packs/**`) was left untouched.

## Exact hashes (sha256, recomputed by `verify.mjs`)

Board `arduino:avr:uno`, core `arduino:avr@1.8.8`, `SOURCE_DATE_EPOCH=0`.
Same sketch on both sides: `eval/adapters/browser-candidate/sketch.ino`,
sha256 `e6f1e2cc992d36c1e9aa9ebb7d0f0e00036a3e6b27fa62c51bdd94082959d7e1`.

| Artifact | bytes | sha256 |
|---|---:|---|
| **arduino-cli GCC 7.3.0, LTO — ELF (clean build 1)** | 28344 | `32dd52915abb83a10b601baa0476bbdbd1bc4ac252bab3a64386ac02f0c1fcd5` |
| arduino-cli GCC 7.3.0, LTO — ELF (clean build 2) | 28344 | `32dd52915abb83a10b601baa0476bbdbd1bc4ac252bab3a64386ac02f0c1fcd5` |
| **arduino-cli GCC 7.3.0, LTO — Intel hex** | 6367 | `e8ed81048630ac488436a13dedbc7c78fd70c04824669efe3231f2040b097af0` |
| arduino-cli GCC, no-LTO (harvested flags) — ELF | 82644 | `96283d9824f97b8f1a1c59fa6551ff491312412a2481ac2bc26da94ed46e480a` |
| arduino-cli GCC, no-LTO — Intel hex | 7635 | `66d5395053e569a624d5547c446a6efb7ed965227cd4d4ecd75f921a7060d2f3` |
| **REAL browser-built ELF (clang.wasm 22.1.4 + lld, from the UI)** | 19796 | `793059d963f62d30b2302f0b860afc538acca055a268e210f2fa4160608c9dd9` |
| **REAL browser-built Intel hex** | 12254 | `dc74520191e29bc9b8f29b306c00985ec0a4a88a131ec3d4492de0d7a2592d59` |
| hash-pinned reference `clang.wasm` (upstream clang-v3) | 80735841 | `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5` |

The two clean arduino-cli builds are byte-identical: the **reference is deterministic**.
The browser artifact is genuine: produced by the real UI, UI-reported hash equals the
downloaded file hash, `browser-build.json` records clang(plan.json) + ld.lld(plan.json)
+ objcopy steps, and `captured/browser-candidate/browser-candidate-report.json` records
the same ELF/hex sha256 through avr8js. **Browser hex ≠ GCC hex (LTO and no-LTO).**

## Route 1 — make arduino-cli use the pinned clang/lld with harvested flags

**Tested.** `--build-property` recipe overrides redirected
`recipe.{cpp,c,S}.o.pattern` to `/usr/bin/clang++ -target avr -mmcu=atmega328p`
with `-nostdinc` plus the harvested AVR `-isystem` paths. See `gcc-cli-clang.log`.

- **Compile: PASS.** clang compiled the sketch and all core TUs with 0 errors after
  `-fno-rtti` was added (clang emits RTTI typeinfo that the Arduino GCC link recipe
  does not provide) and the AVR sysroot was made explicit.
- **Link: FAIL.** `HardwareSerial.cpp.o` has `GLOBAL DEFAULT UND _Z11serialEventv`
  under clang, whereas GCC emits a **weak** undefined reference. The standard
  `recipe.c.combine.pattern` (avr-gcc) cannot consume a clang-compiled core. No
  firmware artifact is produced by this route as-is.
- **Even if patched to link:** the compiler would be native clang 21.1.8, not the
  browser's wasm clang 22.1.4, and the linker would be avr-gcc, not lld. Result is
  clang-built, so byte equality with the GCC reference is impossible by construction.
  No WASI executable wrapper for the wasm clang exists in this worktree, so the same
  pinned wasm binary cannot literally be dropped into arduino-cli here.

## Route 2 — build the reference with the SAME wasm clang/lld through our TS host

**Tested (bounded).** `wasm-run.mjs` verifies the clang.wasm hash then runs it through
**our** WASI host (`eval/wasi-host/wasi.mjs`) with the plan's cc1 argv.

- Real TU proof (`route2-tu-proof.mjs`, `route2-tu-proof.json`): same source
  `int add(int a,int b){return a+b+7;}`, same `-Os`, same target `avr`/`atmega328p`:

  | Compiler | object bytes | sha256 |
  |---|---:|---|
  | arduino-cli avr-gcc 7.3.0 | 708 | `bb186b0878689e82994a937ce120212f549fae28164f8e37cf0485e58b5654a3` |
  | hash-verified clang.wasm 22.1.4 via our host | 648 | `38a23b0512746bf01353fc79a82f241051d626247f6f094abf49d01ea192b5da` |

  **NOT byte-identical.** Both `.text` sections are *exactly* the same 8 bytes
  (`86 0f 97 1f 07 96 08 95`), yet the objects differ: GCC emits `.data`, `.bss`,
  `.comment` (GCC version string), `.shstrtab`, a 192-byte `.symtab`, `.strtab`,
  `.text` alignment 1; clang emits `.strtab`, `.comment` (clang version string),
  `.note.GNU-stack`, a 128-byte `.symtab`, `.text` alignment 4. Identical
  instructions still do not give identical bytes.
- Full 26-TU firmware rebuild through our in-memory host is **not completed**: the
  harvested absolute `-I` paths do not resolve through this host's `path_open`
  (real finding, logged in `route2-wasm-compile.json`), so a full reference rebuild
  was not claimed.
- If both sides were rebuilt with the *same* wasm clang/lld and plan, hashes would
  match **by construction** — but that artifact is a clang build. Calling it the GCC
  reference would be relabeling, which this investigation refuses.

## Route 3 — precise proof that GCC byte equality is impossible

Real section/symbol diff, `llvm-readelf -S/-s -W` (GCC LTO ELF vs browser ELF):

| Section | GCC (LTO) | Browser (clang.wasm/lld) |
|---|---:|---:|
| `.text` | 2232 | 4306 (+2074, +92.9%) |
| `.data` | 22 | 40 |
| `.bss` | 170 | 405 |
| `.comment` | 17 | 228 |
| `.debug_info` | 8585 | absent (stripped) |
| section count | 17 | 12 |
| FUNC symbols | 20 | 52 |

Intel-hex data bytes: GCC LTO 2254, GCC no-LTO 2706, browser 4346. Against
no-LTO GCC (the fair, same-optimization-mode comparison) the browser `.text` is
still ~60% larger and keeps ~2.6× as many functions — lld's section GC and clang's
inlining/codegen keep a different set of core functions than avr-gcc + GNU ld.

Root causes, each independently sufficient to break byte equality:

1. **Compiler identity.** GCC 7.3.0 vs clang 22.1.4: different prologues, register
   allocation, inlining, weak-symbol emission (see `serialEvent` above), alignment,
   and ELF metadata (`.comment`, section order, `.note.GNU-stack`).
2. **Linker identity.** GNU avr-ld (binutils 2.30, `avr5.xn`) vs lld 22: different
   section ordering, `--gc-sections` live-set, relocation handling, and symbol
   resolution. The pack needs a *transformed* `avr5.xn` (`KEEP(SORT(*)(.ctors))`
   rewrite) and debug-stripped objects because lld rejects `R_AVR_DIFF16/32`.
3. **Optimization mode.** arduino-cli default uses `-flto -fuse-linker-plugin`;
   the browser plan is no-LTO. LTO alone changes `.text` from 2232 to 2684 bytes.
4. **Debug/ELF packaging.** GCC ELF carries `.debug_info` (8585 B) and 17 sections;
   the browser ELF is stripped and has 12.

Even holding the source, `-Os`, and target constant, the tiny-TU experiment shows
byte equality fails while the machine code is identical — proving that toolchain
identity (not just codegen) is required for byte-equal artifacts.

## What changed / how to reproduce

Added only under `dist/byte-identity/` in this worktree: `wasm-run.mjs`,
`route2-wasm-compile.mjs`, `route2-tu-proof.mjs`, `evidence.json`, `EVIDENCE.md`,
`verify.mjs`, plus measured artifacts (`gcc-ref1/`, `gcc-ref2/`, `gcc-nolto/`,
`tu-gcc.o`, `tu.o`, logs, JSON reports). No main/web/upstream edits, no commits.

```bash
cd /home/danish1075/Pictures/wasm-worktrees/avr
node dist/byte-identity/verify.mjs          # 20/20 PASS, no verdict emitted
node dist/byte-identity/route2-tu-proof.mjs # real wasm-clang vs avr-gcc TU proof
```

**Rollback:** delete `dist/byte-identity/`; nothing else references it.
