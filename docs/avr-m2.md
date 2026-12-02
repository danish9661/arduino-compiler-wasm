# AVR M2 gate checklist (plan §8/§9)

M1 is the toolchain+pack milestone. **M2** is where `stm32`/`rp2040` must be L1+L2 green
and packs published. For AVR this is the list of gates that must be marked before
`families.json` may set `ready:true`. No gate is inferred from "it linked".

Status legend: **VERIFIED-LOCAL** = measured in this worktree with native tools /
fixtures; **UNVERIFIED** = needs the wasm toolchain, a browser or an engine, which do not
exist here. L2 is never claimed locally.

| # | Gate | Requirement | Status | Evidence / named gap |
|---|---|---|---|---|
| 1 | L1 build, F() canary | clang sketch + no-LTO GCC `core.a` + lld ≥22 → hex; 0 strong undefined; `.text` and RAM within §9.1 bands | **VERIFIED-LOCAL** | `eval/m0/avr/report.json`: `.text` 2708 vs GCC 2684 (+0.89%), RAM 192 = 192 |
| 2 | L1 build, plain-string control | RAM parity with GCC | **VERIFIED-LOCAL** | RAM 212 = 212; `sketch-noprogmem/` |
| 3 | L1 build, wide canary (F() + `sprintf_P(PSTR())` + static `PROGMEM` table + `String`) | RAM parity, no >±10% delta | **VERIFIED-LOCAL** | RAM 234 = 234, `.text` +16 B (+0.28%); unfixed build was +48 B RAM (+20.51%) and that over-band delta is explicitly recorded |
| 4 | L1 link script (B2) | pack-local LLD script accepted by lld 22.1.2 **and** 23.1.1, upstream `avr5.xn` sha unchanged | **VERIFIED-LOCAL** | `packs/test-avr-linker-script.mjs` 15/15; both produce `.text` 5664 B |
| 5 | L1 header transform (B1) | transformed `avr/pgmspace.h` copy, literal addresses in flash, no `-D` flags | **VERIFIED-LOCAL** | `packs/test-avr-progmemo.mjs` 12/12; literals `0x0068`/`0x0076` |
| 6 | L1 pack | real flagsHash, 420 verified members, deterministic rebuild | **VERIFIED-LOCAL** | `pack.tar.br` 950,205 B, sha `c4c2bd78…`, flagsHash `c258fcb9…`, `verify.mjs` PASS (4/4), four byte-identical rebuilds (14/14) |
| 7 | Family hook | AVR hook plugged into `families.mjs`, Uno pack produced, nano/mega named as unimplemented | **VERIFIED-LOCAL** | `packs/test-avr-family-hook.mjs` 17/17 |
| 8 | L2 corpus: F() | engine transcript matches reference for the F() custom canary | **UNVERIFIED** | fixture has empty `needles` (no canonical AVR token) and status `pending`; no engine run |
| 9 | L2 corpus: `sprintf_P` | `sprintf_P(PSTR())` transcript matches reference | **UNVERIFIED** | same fixture; no serial trace |
| 10 | L2 corpus: `PROGMEM` table | static table read-back transcript matches reference | **UNVERIFIED** | same fixture; no serial trace |
| 11 | L2 corpus: `String` | String+heap transcript matches reference with no crash | **UNVERIFIED** | `eval/corpus/avr/string-heap` pending; no serial trace |
| 12 | L2 timing | `delay`-based transcript within ±5%, cycle-tight needles exact | **UNVERIFIED** | no engine/telemetry |
| 13 | `-fpermissive` enumeration | every file that relies on GCC leniency is counted; no silent `-w` | **VERIFIED-LOCAL for canary corpus (3/3 sketch TUs compile with 0 errors with the flag dropped); UNVERIFIED for the 22-library corpus** | flag is GCC-only (clang reports `unknown argument: '-fpermissive'`), so it is dropped for all clang TUs per plan §7; the AVR core itself stays GCC-built, so its use of the flag is unaffected |
| 14 | Pack consumption by browser | `clang.wasm` + WASI host fetch/cache the pack, use its `plan.json` argv verbatim, refuse flagsHash mismatch | **UNVERIFIED** | no wasm toolchain / browser here; `verify.mjs` is only the offline equivalent |
| 15 | Family `ready` flag | flipped only when gates 8–12 pass | **VERIFIED-LOCAL: not flipped**; actual gate **UNVERIFIED** | `report.json` keeps `L2: not_claimed`; AVR remains not-ready |
| 16 | Rollback | one string reverts toolchain/family; previous pack remains immutable | **VERIFIED-LOCAL for pack paths** (new `flagsHash` dir, no overwrite); runtime rollback **UNVERIFIED** | `docs/avr-pack.md` immutable-pack rule |

## What must happen before M2 can be claimed for AVR

1. Build the pinned LLVM (lld ≥22 with the AVR range fix) to wasm, with WASI patches; run
   `clang --version` and an AVR object compile in the browser host.
2. Publish the AVR core pack on the static origin and consume it through the real
   `src/compile/*` path (not a test-only reimplementation, plan §9.4).
3. Run the f-string fixture and the full §9.2 corpus through the engine; capture
   `serial.txt`, `telemetry.json` and exact needles; diff against real GCC firmware.
4. Enumerate `-fpermissive` failures for all pinned libraries, not only the 3 canaries.
5. Only then flip `ready`; if any corpus cell fails, keep AVR on the prebuilt-ELF path.

## Explicit non-claims

- **No L2 result is claimed here.** Gated items 8–12 have fixtures but no runs.
- The pack's size advantage over rp2040 is a *download-size* fact; no cold/warm time was
  measured. See `docs/avr-pack.md` and `REPORT.md` for the arithmetic-only comparison.
- nano/mega/leonardo/attiny85 have no harvest profile; the hook names them rather than
  fabricating packs.
