# M0 collection — native seam results

Collected from `/home/danish1075/Pictures/wasm-worktrees` on 2026-11-28T11:59:42.050Z.

| Family | Verdict | Reference sha256 | Candidate sha256 | Deltas |
|---|---|---|---|---|
| stm32 | L1-build pass | 6561d9c7427c949c | b97f6294e3f57acf | {"textPct":0.2901,"dataPct":0,"bssPct":0,"rodataPct":-0.3356,"flashPct":0.2331,"flashBytes":{"reference":13728,"candidate":13760}} |
| rp2040 | pass | 50b6298f1d6f5afb | c9f6bed498192155 | {"sections":[{"name":".text","reference":52048,"candidate":51868,"deltaPct":-0.3458},{"name":".data","reference":4592,"candidate":4464,"deltaPct":-2.7875},{"name":".bss","reference":4132,"candidate":4104,"deltaPct":-0.6776},{"name":".rodata","reference":2528,"candidate":2520,"deltaPct":-0.3165},{"name":".boot2","reference":256,"candidate":256,"deltaPct":0},{"name":".ram_vector_table","reference":192,"candidate":192,"deltaPct":0}],"flashPct":-0.3137,"ramPct":-1.7497,"elfBytesPct":91.3864,"elfStrippedBytesPct":147.219,"binBytesPct":-0.403,"uf2BytesPct":-0.7143,"unresolvedDelta":-5,"ctorSymbolsCommon":["_GLOBAL__sub_I_USB","_GLOBAL__sub_I__ZN9SerialUSBC2Ev","_GLOBAL__sub_I_rp2040"],"ctorSymbolsOnlyInCandidate":["_GLOBAL__sub_D_rp2040"],"ctorSymbolsOnlyInReference":[]} |
| avr | L1 pass + progmem fix verified | — | — | — |
| esp32 | blocked | — | — | — |

## Blockers / notes

### stm32

- Reference ELF is produced by arduino-cli + the pinned xpack-arm-none-eabi-gcc 14.2.1 toolchain.
- clang compiles the arduino-cli-preprocessed sketch/sketch.ino.cpp (the canary already declares its own prototypes, so the cpp is the .ino plus #line directives).
- core.a alone is insufficient for this board: 187 other GCC-built objects (SrcWrapper HAL/LL/port + variant objects) and crt0/crti/crtbegin/crtend/crtn are required. An M2 core pack MUST carry them.
- Hard float preserved: -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb kept verbatim; candidate ELF flags show hard-float ABI.
- Global constructors check: .init_array is 16 bytes in both ELFs and contains premain, frame_dummy, and both _GLOBAL__sub_I_* constructors.
- Packaging: a plain `llvm-objcopy -O binary` on the lld-produced ELF measured 402,655,896 bytes because lld emits a PT_LOAD for RAM at 0x20000000; app.bin here is produced with -j over the flash-bearing sections (.isr_vector .text .rodata .ARM .init_array .fini_array .data), matching the GNU objcopy size class. stm32 consumes the ELF, so this is an M1/M2 packaging input, not an L1 failure.
- No L2 claim: no frontend repo, runner or engine exists in this worktree.

### avr

- {"id":"B1","severity":"resolved in this slice","status":"fixed by pack-local transformed header copy","title":"clang ignores AVR __attribute__((progmem)) — RESOLVED","detail":"Arduino F() depends on PROGMEM -> __attribute__((progmem)). clang 21 warns \"unknown attribute 'progmem' ignored\"; the literals land in .rodata/.data (RAM) instead of .progmem.data (flash): .data 42 vs 22 and _ZZ5setupE3__c at 0x00800100 in the unfixed F() candidate vs 0x0000006e in the GCC build.","resolution":"eval/m0/avr/progmem-fix/: transformed COPY of avr/pgmspace.h maps __ATTR_PROGMEM__ to __attribute__((address_space(1))) (clang's __flash mechanism) and PSTR returns a generic pointer via an explicit integer round-trip so the unmodified F() reinterpret_cast compiles. No -D flags, no upstream header edits. After fix: .data 22, RAM 192, literals at 0x0068/0x0076 (flash)."}
- {"id":"B2","severity":"resolved in this slice","status":"fixed in pack-local script copy","title":"ld.lld (19, 22 and 23) rejects GNU KEEP(SORT(*)(...)) in avr5.xn — RESOLVED","detail":"Exact: ld.lld: error: avr5.xn:118: ) expected, but got ( >>> KEEP(SORT(*)(.ctors)) ; same at line 119 for .dtors.","resolution":"packs/avr-linker-script.mjs produces a NEW pack-local copy build/pack-script/avr5.xn (sha e01cb19c461f5969caee3dcf3cf69417731e92c09eacdaa0ed29f2311e7cd422) by translating the two KEEP(SORT(*)(...)) lines. Upstream avr5.xn sha 064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954 unchanged. Both lld 22.1.2 and 23.1.1 link the wide canary with identical .text."}
- {"id":"B3","severity":"blocks stock lld 19; debug stripping needed for all lld","title":"LLD 19 has a broken AVR R_AVR_7_PCREL range check; all lld reject debug relocations","detail":"With adapted script, lld 19 reports \"relocation R_AVR_7_PCREL out of range: 66 is not in [-64, 63]\" (Print.cpp.o) and 86 (wiring.c.o, __vector_16). The 7-bit branch range is in instruction words: [-128, 126]; fixed upstream by llvm commit 5ae8567 (PR #92695). Unstripped GCC objects additionally hit \"unknown relocation (31)/(32)\" = R_AVR_DIFF16/R_AVR_DIFF32 in .debug_* even with lld 23.","needed":"lld >= 22 with the upstream AVR range-check fix (22.1.2, 22.1.8 and 23.1.1 all tested PASS) plus -g0 / --strip-debug on packed objects. See toolchain-notes.md."}

## Copy log

- stm32: 5 items
- rp2040: 2 items
- avr: 37 items
- esp32: 5 items
