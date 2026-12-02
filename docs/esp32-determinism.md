# ESP32 deterministic builds — before/after, method, remaining causes

Branch `m0/esp32-det2`, 2026-11-28. **NATIVE arduino-cli evidence only.** No L1/L2,
no `ready` flag. Full byte-level diagnosis: `eval/m0/esp32/determinism/root-cause.md`.

## Fix

`packs/esp32-deterministic.mjs` clones the installed SDK response files
(`esp32{,c3,s3,c6}-libs/3.3.10/flags/{c,cpp,S}_flags`) into this worktree, removes **only**
`-gdwarf-4 -ggdb`, and overrides `compiler.{c,cpp,S}.flags` with `--build-property`.
Every other ABI/link flag, include path, `-Os` and `--build-property`-free board option is
unchanged. Two clean builds per board use `SOURCE_DATE_EPOCH=0`.

## Before — `node eval/verify-cli-all.mjs` (main lane, debug-enabled builds)

| Board | artifact | build 1 sha256 | build 2 sha256 |
|---|---|---|---|
| esp32 | elf | `533910cd7f43067928421515e56ab7eb54b87df873bde41242786f921da7c7bf` | `5723fdedf55e2c3893afc7296caad6686755011dda721ab38e26e63e2b0f562c` |
| esp32 | bin | `bb4e9e5e0c35f908117d5404ec49e67bb76ada842ee460c5ecbbc4fdd7330c77` | `d0ce8e7ef50b769b1c41390e6311e21a27d683fb9f402f7147e747a3b6166be7` |
| esp32 | merged | `8c79b8b0d01f7b4cb35178b5bd956a339e9d26f5802dae9ed0b41b63e54e88dc` | `0e6a2b4096fe324268481e78fbec8a2cfcc5df21fe0b5d97ed6a35a21361cc3e` |
| esp32c3 | elf | `d0f5098a326c2f98bf4d3f58aa4ab33eed34800f3b249084f390130c9b3bd6a5` | `30b31e3b8249aba97b0c9c2bab73f59f0cc9f33c641d086a2eb70eb26f9f191c` |
| esp32c3 | bin | `027a2d8b8458903fbdd024a232d786e22fe8df710589d71fe19c49d0a7786bbd` | `c11e183515d6e517a6c54e6de98af232de60308b7bbf30cf0b392e11c2c4d599` |
| esp32c3 | merged | `b9ed161e52b62b611a8794bb0710e3772ef38c6c4a01a8b07c79187265777f9b` | `aba4d5e1ae91abfdd0d34c81eda72a4a55c26934adfe4abad349cd7e28452676` |
| esp32s3 | elf | `7fe25b7a3d42152a3c83f0227bad3f34120d97ca2c9df0067df5711b3693fc0b` | `ecb0aa382ae2b280287909ba73da949bce17bb19f59a72a949ac8ae1f3c96f60` |
| esp32s3 | bin | `ce76fc575d5a2324e634154616bffabd8998709afe202f7ff2fa6dc6532ff15a` | `2b789e7540f4f312242aa234197bf419092bb483c4a728cf4e4697238dc70749` |
| esp32s3 | merged | `d6fd3096fae50c9112cfe9b167241b81e4fd8863130d5c43e3cd9eef0816dcb1` | `973c8e3e65008db8d7f54a35c897303759d43aa5dcc32e2fbb90c406b54ac371` |
| esp32c6 | elf | `ca7319f3deb1600c396d29c4b542e63a1b36cd08bcd5f3d9cf5028641687acdb` | `4ce09d06617531f75c0f0e93aaf9a4e87ee7ab6d688d0cdf5f25e91fdfd61458` |
| esp32c6 | bin | `05d2cbe29974d2ab890a23d64c65cbd04edf9f31d1b47f30eacadbe34847d9ef` | `8abb87f495dba263c3c2f104fb9d09b8d0cf5bc37b029f24f6871f55e1badd72` |
| esp32c6 | merged | `63c678860a14a3e3726a12782b4d8a1bc338ed47f4531840ec5a3312838457ff` | `3ee9bae1a39824e6b16cbf72855196ffb665683f1ea6058ba0d9528c45d23c28` |

## After — two clean `-g0` builds, `SOURCE_DATE_EPOCH=0` (identical hashes)

| Board | artifact | sha256 (both builds) |
|---|---|---|
| esp32 | elf | `a023442733aca3eb5405c00043ba1a7986918a41174fba98d2e828f5a2bdbf93` |
| esp32 | bin | `2be6bd1e3dadcc1ff4bf10d00445c11f7250f0d4f69d7dbc2d170f633df89daf` |
| esp32 | merged | `71d07c66d697bb367cc74e571e023e696e723283d4dff33a9bdc5bca96abe629` |
| esp32c3 | elf | `206d4b966b52dad2dcfee8a74d0d603676184ca2fba26533ef8e8f4c540a4f19` |
| esp32c3 | bin | `67cb33600be04752438cd095ca47c0dc4db32eb471e7a93a24346b82d8939856` |
| esp32c3 | merged | `b5fdec45c78eb1fa1a636401b05eb948d83986a85e190ce99df6f1b07aee8a42` |
| esp32s3 | elf | `9429add0b174cd8ef201564c4f2afbb696e1178c84bc81282e5a4bbdce0dafc6` |
| esp32s3 | bin | `d55168b425f2ae0371010413f1a16e66d842c7a2cf6f813bf5038e4cbaa94f28` |
| esp32s3 | merged | `a559cc715655f92d0a22da97cdca7c86b5907f687d4e3db7c1cc2888417dba4f` |
| esp32c6 | elf | `93ce89b2f5f949619f0a7543960040f3d0bd0503926728e621c4edab15754b40` |
| esp32c6 | bin | `ad2c12d2511f7c01f9fd870a0a45b4d601a1fe2940393a70761c12ab4b1a90a2` |
| esp32c6 | merged | `aecd0e1e5694087a202427fc44304ae013eb4f3b264d7f3637ddc2fe7c6fccb8` |

## Verification

```text
node packs/test-esp32-deterministic.mjs  → 27/27 checks PASS
node eval/verify-cli-all.mjs (worktree copy) → 12/12 boards reproducible
```

`packs/test-esp32-deterministic.mjs` re-runs two clean builds for all four boards and fails
on any sha256 or byte-size mismatch; it also asserts the baseline was genuinely
nondeterministic and that only `-g*` tokens were removed.

The main-lane baseline was 5/12 reproducible: RP2040 `pico`/`pico-w`/`pico2` were also
nondeterministic (same DWARF cause, `-g` embedded in `platform.txt` compiler properties).
The worktree verifier strips those `-g` tokens with `--build-property` as well, giving
**12/12 boards reproducible** (`eval/verify-cli-all-r5.out`, `eval/verify-cli-hashes.json`).
RP2040 UF2 files were already byte-identical; only their ELFs changed.

## Remaining causes / caveats

1. **The golden hashes in the main lane are still the old debug-enabled ones.** They must be
   regenerated from the deterministic path before Wokwi hash comparison; this task does not
   edit the main lane. The deterministic hashes above are the ones to use.
2. **`-g0` changes codegen relative to the `-ggdb` baseline.** For classic, `.flash.text`
   grows by `0x1c` (28 B) and the app image is 32 B larger; `.iram0.text`, `.dram0.data`,
   `.dram0.bss`, `.flash.rodata`, `.flash.appdesc` sizes are unchanged. This is a consequence
   of GCC's `-ggdb` variable-tracking assignments, not of another flag change. Only
   **`-g0`-to-`-g0` reproducibility** is claimed, not byte-equality with the old golden image.
3. **No debug symbols in the produced ELF** (by design). If a debug build is needed, the
   residual nondeterminism is GCC's `.debug_str` ordering (same string set, different order),
   which would require a post-build DWARF normalizer or an upstream GCC fix.
4. **No L1/L2 claim.** Determinism fixes golden-hash/Wokwi comparability; it does not prove
   the sketch runs or that ESP32 is browser-ready. All boards keep `ready=false`.

## Final section — golden regeneration (2026-11-28)

The golden identity vectors were regenerated **from measured deterministic build bytes** by
`eval/verify-esp32-cli.mjs`; no hash was hand-written. Each board was built twice with the
same `-g0` build properties; both builds had to match before the golden file was written.
The golden files now live at `eval/golden/esp32/<board>/blink/sha256.json` in this worktree
and carry the provenance note **`-g0 deterministic path; old debug golden superseded`**.

| Board | artifact | old golden (debug path, main lane) | new golden (deterministic) |
|---|---|---|---|
| esp32 | elf | `b2389b625e32417c13989ca486e41b33f09d90ad2516ec86a4f44bedf4b29228` | `a023442733aca3eb5405c00043ba1a7986918a41174fba98d2e828f5a2bdbf93` |
| esp32 | appBin | `99bb6c2bac3ee4df1bd3398b0b6573cbe1d17ef2d21c28110793d50851fafafe` | `2be6bd1e3dadcc1ff4bf10d00445c11f7250f0d4f69d7dbc2d170f633df89daf` |
| esp32 | mergedBin | `0daeacab3d5c03363dce491f79bf567c3454057671587cb8304b7f4e656b61ee` | `71d07c66d697bb367cc74e571e023e696e723283d4dff33a9bdc5bca96abe629` |
| esp32c3 | elf | `0191e7e06a9d169294cf6de2e50b0a79ff51a9848b1d88bb18400b93d5bb836d` | `206d4b966b52dad2dcfee8a74d0d603676184ca2fba26533ef8e8f4c540a4f19` |
| esp32c3 | appBin | `aa0569714dbf7f2bad3197b0e6211d41a07f8ac0a1569543e2f88983c228d8ad` | `67cb33600be04752438cd095ca47c0dc4db32eb471e7a93a24346b82d8939856` |
| esp32c3 | mergedBin | `885a3d8ae40bbc062af47f33a7ec6ad234154e4f5923a0212b439ddcf17e0b8b` | `b5fdec45c78eb1fa1a636401b05eb948d83986a85e190ce99df6f1b07aee8a42` |
| esp32s3 | elf / appBin / mergedBin | *no golden existed* | `9429add0b174cd8ef201564c4f2afbb696e1178c84bc81282e5a4bbdce0dafc6` / `d55168b425f2ae0371010413f1a16e66d842c7a2cf6f813bf5038e4cbaa94f28` / `a559cc715655f92d0a22da97cdca7c86b5907f687d4e3db7c1cc2888417dba4f` |
| esp32c6 | elf / appBin / mergedBin | *no golden existed* | `93ce89b2f5f949619f0a7543960040f3d0bd0503926728e621c4edab15754b40` / `ad2c12d2511f7c01f9fd870a0a45b4d601a1fe2940393a70761c12ab4b1a90a2` / `aecd0e1e5694087a202427fc44304ae013eb4f3b264d7f3637ddc2fe7c6fccb8` |

The fixed bootloader and partitions hashes are unchanged; the old debug golden for
`esp32s3`/`esp32c6` was simply absent, so those two files are new.

**Why regenerate:** the old golden values came from debug-enabled builds whose ELF hash is
path- and `.debug_str`-order-dependent; two identical clean builds produced different
hashes, so those vectors could never be reproduced and Wokwi hash comparison was
impossible. The new vectors come from byte-stable `-g0` builds whose two-build equality is
proven by `packs/test-esp32-golden-deterministic.mjs` (54/54 checks PASS, including a
flipped-hash negative control).

**`-g0` codegen caveat:** removing `-gdwarf-4 -ggdb` changes GCC's variable-tracking
assignments, so the flashable bytes are not identical to the old debug build. On classic
ESP32 `.flash.text` is 28 bytes larger (`0x20980` → `0x2099c`) and `app.bin` is 32 bytes
larger; `.iram0.text`, `.dram0.data`, `.dram0.bss`, `.flash.rodata` and `.flash.appdesc`
sizes are unchanged. This is not a change of any hand-added flag. Only `-g0`-to-`-g0`
reproducibility is claimed.

No L1/L2 is claimed and every board remains `ready=false`.
