# Byte-identity verdict — browser clang.wasm/lld + JS image writer vs arduino-cli GCC + esptool

Date: 2026-11-29. Scope: ESP32-C3 and ESP32-C6 canary (`M0_ESP32_CANARY`), `esp32:esp32@3.3.10`.
**No L3, no `ready`, no claim that GCC == clang.** The pre-existing L2 Wokwi evidence in
`docs/esp32-variants-wokwi.md` and `eval/wokwi/` was not edited. No main/web/upstream file was
edited; all new files are under `eval/byte-identity/` and this document.

Toolchain: pinned reference `clang.wasm` sha256
`7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`
(Espressif/LLVM 22.1.4 guest; reference artifact, not our build). Native reference:
`arduino-cli 1.5.1`, `esptool 5.3.0` (Arduino package), GCC 14.2.0 core objects.

## Hashes (all measured, none relabelled)

| Artifact | ESP32-C3 | ESP32-C6 |
|---|---|---|
| GCC reference ELF | `cb0fee5df372a7ec172622413d2089eeb7fac4ecb62edb05b28aca9fa7b60b28` | `a1335de09ecdc6e321e1ac4784a7c632dbbb00e8bd45415b291b995828020137` |
| GCC reference app (`0xE9`) | `0d7edbce62147b1f14a24f5533971bc4472640ed5e789d96dc0c2518696136d6` | `894378ccfbee2e763774b196b37b25d30aab66d4fe31aedb06a39f8ac5a5f49b` |
| GCC reference merged | `4ed17e96f0cb8051a92da0b279a00d8a7d5a044820f24f76ee73e74ad4a8fda9` | `2177cd58a49cc26f673427fee23ab609245564ea9df876f67ef190a31b59ba9a` |
| Browser clang/lld ELF | `8345ad85d21261bc22b65800196cf954e66238e3a7c53efc38ad70468c714de4` | `d271d414ef4b4ae21791b85e93ed57c2bf2e60c81b2a6705182530ff97f87145` |
| Browser clang/lld app (`0xE9`) | `a794dbd15f9e18d4c56694cc16e211e1770db6797339f281a605dd2916480ee0` | `d27d885f4be894c8606a1d93acacce6e9a11dd6d66642b90425e1be068fe4edf` |
| Browser clang/lld merged | `69c973080420ae40c6d52c581996791c84d4d5fe0fe340ff26625d8ce1d3b538` | `eed0ec3ae104f55e1dfb700e51912225833f78aa6bbfc7ad730883ead500803f` |
| Node-wasm-host build (same guest + writer) | identical to browser row, all four hashes | identical to browser row, all four hashes |

The browser ELF hash was re-captured live from the real UI (`browser-capture.mjs`), not trusted
from metadata: measured `8345ad85…` = `build-metadata.json` reported value.

## Route 1 — arduino-cli/esptool with the same pinned clang/lld + image writer: FAIL (not GCC-identical)

- **Writer parity: PASS.** Feeding the *same clang-built ELF* to `esptool 5.3.0 elf2image`
  and to the JS writer produces byte-identical `app.bin` for both C3 and C6
  (`writerParity.c3/c6.byteIdentical = true`, exit 0). Feeding the GCC reference ELF to the JS
  writer reproduces the GCC app/merged byte-for-byte too (C3 `0d7edbce…`, C6 `894378cc…`).
  So the JS writer is not the cause of any hash difference and needs no change.
- **Compiler/linker parity: FAIL.** With harvested flags, clang 22.1.4 + lld 22.1.4 still emit a
  different ELF, therefore a different image. Measured causes (full numbers in
  `eval/byte-identity/out/diff-gcc-vs-clang.json`):
  - `.flash.text`: C3 GCC `166724` B (`4f4a8d07…`) vs clang `179774` B (`55def0f6…`);
    C6 GCC `145124` B (`1ed46385…`) vs clang `159694` B (`e1b8880b…`). Codegen differs.
  - Layout/GC: `.dram0.data` C3 `0x3fc8e000`/7806 B vs `0x3fc8ca00`/7052 B;
    `.dram0.bss` 6448 vs 7368 B; `.eh_frame` 10716 vs 20336 B. C6 `.dram0.data`
    `0x4080da50` vs `0x4080c420`. lld keeps/discards different sections than GNU ld.
  - ELF entry in the image header: C3 `0x403807ca` (GCC) vs `0x40381ef0` (clang);
    C6 `0x40800828` vs `0x408025fa`.
  - Image segment order/count: C3 both 6 segments but different addresses/lengths
    (GCC `0x3c030020:66904, 0x3fc8e000:7808, 0x40380000:56336, 0x42000020:166724, 0x4038dc10:964, 0x50000000:32`;
    clang `0x3c030020:77144, 0x3fc8ca00:7052, 0x40380000:46852, 0x42000020:179776, 0x4038b704:4772, 0x50000000:32`).
    C6 GCC has **5** segments, clang **4**.
  - ELF SHA-256 descriptor patched at offset `0xb0`: C3 GCC `cb0fee5d…60b28` vs clang
    `8345ad85…714de4`; C6 GCC `a1335de0…020137` vs clang `d271d414…87145`. This field alone
    guarantees a different image digest even where segments happened to match.
  - App byte diff: C3 298880 vs 315744 B, 289909 differing bytes (97%); C6 276272 vs
    294240 B, 267724 differing bytes (96.91%).
- Verdict: swapping the compiler into arduino-cli/esptool cannot yield GCC-identical bytes;
  matching flags are insufficient because the two compilers/linkers are different programs.

## Route 2 — reference through the SAME wasm clang/lld host + JS writer: PASS (reproducibility, not GCC parity)

`route2-wasm-host.mjs` rebuilds the canary on the Node host through the identical pinned
`clang.wasm`/`ld.lld` guest (WASI host) and the identical JS image writer, using the hash-pinned
core pack (`cb661e…`), sysroot and overlay, the exact browser-preprocessed source
(`01849e31ed4c7b7f8448332c62b79e22e0a70bbea0801a0f628b7d8f7d564d5e`, 206 B) and the exact
default Arduino-IDE option tokens. Result: ELF, app and merged hashes equal the real browser
artifact for **both** C3 and C6; `downloadedMerged` matches too. Repeated runs give identical
hashes. This is an honest host↔browser *reproducibility* match; it is not GCC parity and does
not imply L2/L3/ready.

## Blockers / residual risk

- GCC byte-identity: blocked by compiler codegen and lld-vs-GNU-ld layout (numbers above).
  No flag-only fix was found or attempted here; do not relabel the clang artifact as GCC output.
- Route 2 depends on the hash-pinned reference `clang.wasm` and CI core packs being present;
  the browser source is UI-preprocessed, so raw `.ino` bytes must not be substituted (that alone
  changes the ELF SHA at 0xb0; measured earlier as a 12-byte object difference).
- No L3/physical hardware, no `ready`, no new L2 claim. Existing L2 pass evidence unchanged.

## Reproduce

```bash
# optional: re-capture the browser ELF/argv (dev server at 127.0.0.1:8791 must be up)
node eval/byte-identity/browser-capture.mjs
node eval/byte-identity/route2-wasm-host.mjs
CHIP=c6 node eval/byte-identity/route2-wasm-host.mjs
node eval/byte-identity/diff-gcc-vs-clang.mjs
node --test eval/byte-identity/test-evidence.mjs     # 4/4 pass
```

Evidence: `eval/byte-identity/out/{route2-result-c3.json,route2-result-c6.json,diff-gcc-vs-clang.json}`
and the ELF/app/merged artifacts with `route2-*`, `diff-*` and `browser-c3-*` prefixes.
