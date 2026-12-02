# JS post-link packaging (replacing wasm llvm-objcopy)

The reference WASI host cannot run `llvm-objcopy` (`Function not implemented`).
`web/elf-package.js` therefore packages the **successfully linked ELF** in plain
JavaScript. Every writer verifies ELF magic/section bounds and refuses a failed
or empty build. No engine run, no L2, no `ready` claim.

| Family | Format | Writer | Evidence |
|---|---|---|---|
| AVR Uno | Intel HEX (`:02000004…` extended linear address + `:00000001FF` EOF, checksummed) | `intelHex()` over flash-backed SHF_ALLOC sections | 22,812 B, sha `a5d4dcfd9402…` |
| STM32 F1 | Section-scoped binary, RAM LOAD sections excluded | `flashSections()` + `binaryImage()` | 12,796 B @ `0x08000000` |
| RP2040 Pico | UF2, family id `0xe48bff56`, 256-byte payload / 512-byte block | `uf2Image()` over flash PT_LOAD segments | 142,848 B, 279 blocks |
| ESP32 | 0xE9 app + merged.bin | existing `web/esp32-image.js` (unchanged) | 4 MiB merged, offsets `0x1000/0x8000/0xe000/0x10000` |

Every packaged artifact is emitted as a **real build step** with its own name,
`ms`, `bytes` and `sha256`, and is included in the download-all ZIP. A family
without a supported writer prints a named limitation step and keeps the ELF;
nothing is silently claimed.

The legacy freestanding `-cc1` smoke mode was removed with the old controls, so
its `cannot find entry symbol _start` warning no longer exists in the public UI.
No synthetic `_start` stub is injected into any FQBN build — that would change
the real core-pack link.

`node web/test-elf-package.mjs` → **9/9 PASS** (`ELF-PACKAGE-REPORT.json`).
