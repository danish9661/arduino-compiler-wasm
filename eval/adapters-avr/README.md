# AVR L2 execution adapter — survey, implementation, blocker

## 1. Emulator survey (offline, this machine)

Checked on 2026-11-28 in lane `m0/avr` (worktree `/home/danish1075/Pictures/wasm-worktrees/avr`).
No tokens/secrets were read or stored; only names, versions and paths are listed.

| Candidate | Result |
|---|---|
| `simavr` on PATH | **not found** |
| `wokwi-cli` on PATH | **not found**. A prior log exists (`eval/wokwi/avr/wokwi-run.log`, "Wokwi CLI v0.29.1") but `~/.wokwi/bin` is empty; the binary is gone, and that CLI talks to a remote Simulation API, so it is not an offline option. |
| `qemu-system-avr` on PATH / installed | **not found** (no qemu/avr dpkg packages installed) |
| `avr-gcc`, `avr-objcopy`, `avrdude`, `avr-gdb` on PATH | **not found**; AVR GCC is bundled inside the installed arduino:avr core and used by arduino-cli |
| `arduino-cli` | **found**: `/home/danish1075/bin/arduino-cli`, v1.5.1, with `arduino:avr` core v1.8.8 (can compile real Uno ELF/HEX offline) |
| Python `unicorn` | v2.1.4 installed, but **no `UC_ARCH_AVR`** (architectures: ARM, ARM64, M68K, MIPS, PPC, RISCV, S390X, SPARC, TRICORE, X86) |
| Python `capstone` | v6.0.0 installed, but **no `CS_ARCH_AVR`** |
| Python `intelhex` | installed (HEX helper only, not an emulator) |
| npm/npx cache (`~/.npm/_npx`) | husky, chrome-devtools-mcp, tsc, @electron/asar, vitest, js-beautify, asar, vite, prettier, create-docusaurus, playwright, esbuild, docsify-cli, vuena-assets-mcp — **no AVR emulator** |
| Global npm | makecode, pxt, @openchamber, opencode-ai — **no AVR emulator** |
| **avr8js** | **FOUND — genuine offline AVR emulator**: v0.21.0 (Wokwi, MIT) at `/home/danish1075/Documents/simulator/openhw-studio-emulator/node_modules/avr8js` (also in `OpenHW-studio-frontend/node_modules/avr8js`). CJS/ESM, works in Node 22. Supports ATmega328P CPU, timers, USART, GPIO — the same engine the app's `AVRSimulator.ts` uses. |
| Hardware | none; no L3 attempted |

**Conclusion:** an emulator IS genuinely available: `avr8js@0.21.0`, offline, no network and no hardware.

## 2. What was implemented in this worktree

- `eval/adapters/engine.mjs` — replaces the main stub with a real AVR/uno adapter:
  resolves local avr8js, parses the real Intel HEX emitted by arduino-cli, instantiates
  ATmega328P CPU + Timer0/1/2 + USART0 + PORTB/C/D, executes a deterministic 8 000 000-cycle
  budget (0.5 s simulated at 16 MHz), captures raw UART bytes via `onByteTransmit`, tracks
  D13/PB5 toggles, and writes `evidence/serial.txt`, `evidence/telemetry.json`,
  `evidence/needles.json`. Firmware SHA-256 is checked before **and after** execution;
  any change aborts the run. `needles.json` keys come only from `eval/fixtures/needles.json`
  (`familyOverrides[family][sketch] || sketches[sketch]`), and a value is `true` only if the
  exact token occurs in real captured serial. No invented needle names, no fabricated telemetry.
- `eval/adapters/test-engine.mjs` — deterministic real-firmware test (26 checks).
- `eval/corpus/blink/blink.ino` — verbatim copy of the existing AVR blink+serial canary so
  `eval/run.mjs --family avr --board uno --sketch blink` can compile a real reference artifact.
- `eval/adapters/captured/blink/` — real evidence emitted by `eval/run.mjs` through the adapter.
- `eval/report/avr/uno.json` — the harness report from that run (**blocked**, correctly).

Invocation (worktree only):

```sh
OPENHW_ENGINE_ADAPTER=$PWD/eval/adapters/engine.mjs \
  node eval/run.mjs --family avr --board uno --sketch blink --mode browser \
  --work /tmp/opencode/avr-harness-run
node eval/adapters/test-engine.mjs
node eval/run.mjs --self-test
```

## 3. Real canary execution — hashes and captured evidence

Artifact (arduino-cli GCC, AVR Uno, `sketch-wide` canary):

* `eval/m0/avr/build/sketch-wide/nolto/sketch-wide.ino.elf`
  SHA-256 `772775980909dd253f7beacccae4a185813ba49a8bd064d7906ebbf4db02de76`
* sibling `sketch-wide.ino.hex`
  SHA-256 `28e0363815a61e1a8408855bb288b50ddfde1ab835bc82ae1b02704b77deea9d`
* 355 HEX data records, 2828 nonzero program words, 5676 HEX bytes; SHA unchanged before/after emulation.
* Emulator run: 8 000 003 cycles, PC 1334, 127 UART bytes, 9615 baud, 2 runs byte-identical.

Real serial captured from that firmware (not authored by the adapter):

```
AVR-M0-WIDE
SPRINTF_P=P:1
TABLE=AVR-WIDE
STR:1
... (through SPRINTF_P=P:~7)
```

Blink canary compiled by the harness (`eval/corpus/blink/blink.ino`):

* ELF SHA-256 `77bbe24c049098205bb17883f5f1abe4fd281298b4efe9a626e214b4f034838d`
* HEX SHA-256 `e8ed81048630ac488436a13dedbc7c78fd70c04824669efe3231f2040b097af0`
* real serial: `AVR-M0-CANARY\r\nTICK 1\r\nTICK 2\r\n`; 3 real D13/PB5 transitions; 9615 baud.

`AVR-M0-CANARY`, `TICK n`, `SPRINTF_P=`, `TABLE=AVR-WIDE` and `STR:n` are **firmware output
tokens**, not fixture needles. `eval/fixtures/needles.json` has `familyOverrides.avr.blink = []`
and plan §9.2 quotes no AVR needle, so `needles.json` is truthfully `{}`. No needle was invented.

## 4. Honest blocker — why no L2 pass / no `ready` / no L3

1. **No real client code path exists here.** Main's `src/compile/client.ts` is a prototype:
   `compileCode()` calls `handleBuild()` in `src/compile/worker.ts`, which plans steps and then
   throws `not-implemented` ("no WASI execution in this prototype"); there is no frontend repo
   and no `src/` in this worktree. The harness therefore cannot obtain a browser/pack-linked
   candidate artifact through the app's compile path. The adapter can only execute the real
   arduino-cli reference artifact. This is the plan §9.4 requirement that remains unmet.
2. **The harness does not populate reference evidence.** `buildReference()` creates only
   `evidenceDir` (no files), so `makeReport()` always reports "reference evidence missing" and
   `verdict: "blocked"`. The observed report is correctly blocked, with real candidate evidence.
3. **No seeded AVR needle.** Empty needle array with status `seeded` is not a pass criterion;
   no new needle may be invented from `matrix.md` because that file is absent.

Nothing in this worktree claims L2 pass, L3, or `ready`.

## 5. Exact recipe for a genuine L2 verdict when the runner exists

1. Wire the real worker: implement WASI clang/ld.lld execution in `src/compile/worker.ts` so
   `compileCode()` returns a real ELF/HEX; have `eval/run.mjs` call that path (not arduino-cli)
   for `browser` and `pack-linked` artifacts.
2. Have the same adapter execute **both** reference and candidate artifacts through avr8js and
   write `serial.txt` / `telemetry.json` / `needles.json` into both evidence dirs; never reuse a
   prior ELF or copy reference evidence into the candidate slot.
3. Seed an AVR needle **only** from actual matrix evidence quoted in the plan (ask for the
   AVR column of `matrix.md`); until then keep AVR needles empty and verdict blocked.
4. Keep the SHA-before/after check and the fixed 8 M-cycle budget so traces stay deterministic;
   compare with `normalizeSerial()` and require every seeded needle true.
5. Install avr8js in the frontend repo (`npm i avr8js@0.21.0`) or keep the offline path override
   `OPENHW_AVR8JS_PATH`; no network emulator is required.
6. Only after all of the above may the harness emit `pass`/`fail` at level `L2`. L3 requires a
   physical board and is out of scope here.

## 6. Test totals

* `node eval/adapters/test-engine.mjs` — **26/26 passed** (real firmware in avr8js, determinism,
  hash immutability, evidence gate, harness wiring; no synthetic serial).
* `node eval/run.mjs --self-test` — **8/8 passed** (existing synthetic evidence-gate checks;
  explicitly "no L2 claim").
* Combined: **34 checks, 0 failures**. Emulator-backed checks: 26. Harness verdict: `blocked`
  (correct, by design).
