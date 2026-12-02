# Byte-identical parity investigation — pointer

Full measured record: `eval/m0/stm32/byte-identical/REPORT.md`
(evidence: `evidence-f1.json`, `evidence-f411.json`, `evidence.json`).

**Verdict: byte-identical = NO on both F1 and F411.** No `ready`, no L3, no L2
(QEMU cannot run exact-FQBN firmware — RCC ready bits). All hashes recomputed by
`node --test eval/m0/stm32/byte-identical/test.mjs` (7/7 pass).

Reproduce (per board, separate processes to avoid a node:wasi 80 MB-wasm segfault):
`node eval/m0/stm32/byte-identical/verify.mjs --board=f1`, then `f411`, then
`node eval/m0/stm32/byte-identical/summarize.mjs`.
