# RP2040 firmware build determinism (native arduino-cli evidence only)

Scope: Pico 1 (`rp2040:rp2040:rpipico`) is the priority; Pico 2
(`rp2040:rp2040:rpipico2`) and Pico W (`rp2040:rp2040:rpipicow`) are covered too.
This is **L1 native-arduino-cli evidence**: no WASM, no engine, no L2 verdict,
no `ready` change. No upstream core/library source was edited and no published
pack was mutated.

## 1. Finding

`node eval/verify-cli-all.mjs` (main folder) reported all three RP2040 boards
NONDETERMINISTIC across two clean builds with `SOURCE_DATE_EPOCH=0`, while AVR
and STM32 F411 were deterministic. Re-checking the two build trees
(`/tmp/opencode/cli-rp2040-<board>-{1,2}`) showed:

| board | ELF: differing byte positions | BIN | UF2 |
|---|---|---|---|
| pico | 16,506 | byte-identical | byte-identical |
| pico-w | 8,041 | byte-identical | byte-identical |
| pico2 | 3,207 | byte-identical | byte-identical |

Mapping every differing ELF offset back to its section (readelf `-SW`, skipping
NOBITS) gave, for all three boards, differences **only** in DWARF:

| board | `.debug_info` | `.debug_str` | `.debug_line` | other sections |
|---|---|---|---|---|
| pico | 9,080 | 7,425 | 1 | 0 |
| pico-w | 4,949 | 3,091 | 1 | 0 |
| pico2 | 1,912 | 1,294 | 1 | 0 |

No `.text`, `.data`, `.rodata`, `.comment`, `.symtab`, `.strtab`, ELF header or
section-header differences. Section sizes and total ELF size were identical.
So the flash image was already reproducible; only debug metadata was not.

## 2. Root cause (two independent volatile fields)

1. **Embedded build path.** The `.debug_str` string sets differed by exactly one
   entry: `/tmp/opencode/cli-rp2040-<board>-1/sketch/sketch.ino.cpp` vs
   `...-2/...` — the `DW_AT_comp_dir` / `DW_AT_name` of the generated sketch TU.
   The two `--build-path` directories make this string differ. Also, most core
   CUs carry `DW_AT_comp_dir` = the invocation working directory.
2. **GCC debug-string ordering.** The *set* of `.debug_str` entries was otherwise
   identical, but their **order** differed between compiler invocations (GCC
   hash-table iteration). That reorders the pool and changes every `DW_FORM_strp`
   offset in `.debug_info`. Controlled check: building twice with only
   `-frandom-seed=rp2040-det` (no prefix map) produced non-path `.debug_str`
   strings in identical order, while the ELF still differed by 20,678 bytes
   (pico) solely because of the build-path string. So `-frandom-seed` fixes the
   ordering; `-ffile-prefix-map` fixes the path.

Not the cause (ruled out by the byte evidence above): embedded `__DATE__` /
`__TIME__` in code, UF2 block timestamps, generated-file mtimes in ELF headers,
build-id, or path strings in `.comment`/`.symtab`.

## 3. Fix

`packs/rp2040-deterministic.mjs` builds with `SOURCE_DATE_EPOCH=0` and passes
three debug-metadata-only flags to all four relevant arduino-cli recipe
properties (`compiler.c.extra_flags`, `compiler.cpp.extra_flags`,
`compiler.S.extra_flags`, `compiler.c.elf.extra_flags`):

```
-ffile-prefix-map=<invocation-cwd>=/workdir
-ffile-prefix-map=<absolute-build-path>=/firmware
-frandom-seed=rp2040-det
```

Order matters: GCC uses the **last matching** `-ffile-prefix-map`, so the CWD
map is listed first and the more specific build-path map last. (A big-libs
build with the build directory inside the CWD exposed this: with the reverse
order the CWD map shadowed the build-path map and the sketch path leaked back
into DWARF. Fixing the order made that reference build reproducible too.) The
CWD map is skipped when the CWD is inside the build path. No codegen flag is
touched. Firmware content is provably unchanged: BIN and UF2 hashes before and
after are identical for all three boards (see §5).

## 4. Exact command

From the worktree `/home/danish1075/Pictures/wasm-worktrees/rp2040` (branch
`m0/rp2040-fix1`):

```bash
node packs/rp2040-deterministic.mjs --board all   # builds twice per board, prints hashes
node packs/test-rp2040-deterministic.mjs          # 8 assertions; fails on any mismatch
node packs/test-rp2040-deterministic.mjs --out /tmp/opencode/rp2040-det-alt --quick
```

The test runs pico first, then pico2, then pico-w. For pico and pico2 it also
builds once **without** the flags and asserts BIN+UF2 are unchanged.

## 5. Before / after hashes (sha256)

"Before" = two builds with `SOURCE_DATE_EPOCH=0` and no determinism flags.
"After" = two builds with the fix; identical for both builds and also identical
when the build root is changed from `/tmp/opencode/rp2040-det-test` to
`/tmp/opencode/rp2040-det-alt`.

### Pico 1 — `rp2040:rp2040:rpipico` (priority)

| artifact | before build 1 | before build 2 | after (both builds) |
|---|---|---|---|
| ELF | `3ce8be3a1dfc6b36702cadddc045a1c13e411bddefceb86d2156409b4fb959f5` | `f3030cdbf75a35e0267614cd012cef91baef77f0e0a94f49b4930cbf516fa8a8` | `f702e6fff6a09f9d20e618bb4102bc87ffe3583e2cc3164cf13dca212cd97602` |
| BIN | `6668fafef142f2183299e4117ea82401403141c790134665df82d409d5235e1c` | same | `6668fafef142f2183299e4117ea82401403141c790134665df82d409d5235e1c` |
| UF2 | `e533d5ba8ed51dcc6d29282e15f571f6aec4c9c0926ee0363821705ebd254e19` | same | `e533d5ba8ed51dcc6d29282e15f571f6aec4c9c0926ee0363821705ebd254e19` |

### Pico 2 — `rp2040:rp2040:rpipico2`

| artifact | before build 1 | before build 2 | after (both builds) |
|---|---|---|---|
| ELF | `7445138a2b076c32d582cc8a72511f9e07cb43349bbf464053735938cf545203` | `90ed316e695a388b4aa21cc8894c669f96f34fb8b7873abd0b2682ab4eb1454f` | `729d96ed3350fd9e9de9b4ce0ef98a1470c96f7e00c0e1d65650a2f396511c27` |
| BIN | `107ccd64c940d45980342a7869ac35d34d6118f5a1b8873e268260dc4692948b` | same | `107ccd64c940d45980342a7869ac35d34d6118f5a1b8873e268260dc4692948b` |
| UF2 | `d6530cb7a0cf00142df3a2933fe9c13d7d85c53ba8e0057fbc2adb6d5fa12245` | same | `d6530cb7a0cf00142df3a2933fe9c13d7d85c53ba8e0057fbc2adb6d5fa12245` |

### Pico W — `rp2040:rp2040:rpipicow`

| artifact | before build 1 | before build 2 | after (both builds) |
|---|---|---|---|
| ELF | `3d052fd697ca4b03475bd491d4584bc2159ee85fc44ad607043f982dca7e8f8f` | `4fd80b7487b3acdd6b4d5707a45350f6b7e7df7931cf0f67a019a25f0d8156d2` | `69221495e197481ba36851f67c4bea32f53e8fb97c2ef4100aac743cb75b807b` |
| BIN | `a7381e5b396018bf91e712518eebf101989223f1ab63430338f095d148e6e693` | same | `a7381e5b396018bf91e712518eebf101989223f1ab63430338f095d148e6e693` |
| UF2 | `5a12acef99184168a77c3f595c6f2d1b6adee2b268967b501903940bdf170b5f` | same | `5a12acef99184168a77c3f595c6f2d1b6adee2b268967b501903940bdf170b5f` |

## 6. Remaining causes / limits

- The original sketch source path
  `/home/danish1075/Pictures/wasm-compiler/eval/m0/rp2040/sketch/sketch.ino`
  still occurs once in `.debug_str`. It is stable for two builds on one
  checkout; moving the repo changes the ELF (not the firmware). Map the sketch
  parent directory too if cross-checkout ELF equality is required.
- A prebuilt-toolchain path `/workdir/repo/gcc-gnu/...` remains in
  `.debug_line_str`; it is baked into the installed GCC and stable.
- If invoked from inside a build path, the CWD map is deliberately skipped;
  run from a stable directory outside the two build paths (the test's default
  does this).
- The fixed `-frandom-seed` value is part of the recipe: changing it changes
  DWARF string order (never BIN/UF2).
- This is native-arduino-cli reproducibility only. No WASM/engine run, no L2
  claim, no `ready` flip. L1 results in the main lane remain honest:
  `node packs/test-family-all.mjs` → 15 checks passed, no L2 verdict emitted.
