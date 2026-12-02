# Native RP2040 L2 runner found (offline) — what it proves and what it does not

Scope: **L2 simulator execution only**. No hardware (L3), no `ready`, no edits to
main/web/upstream, no commits, no tokens printed or stored. Worktree:
`/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi`.

## Runner survey (2026-11-28 UTC)

| Candidate | Result |
|---|---|
| `/usr/bin/qemu-system-arm` 10.1.5 | **No RP2040 machine.** `-machine help` has `microbit`, `mps2-an505`, `raspi2b`, `netduino*`, `stm32*`, `virt*` but no `raspberrypi-pico`, `pico2`, `rp2040` or `rp2350`; `-device help` has no RP2040 device. Attempts to load our Pico 2 ARM ELF with `-M microbit` and `-M mps2-an505` abort with `qemu: fatal: Lockup: can't escalate 3 to HardFault (current priority -1)`; `-M raspi2b` hangs (SIGTERM at 8 s) with no serial output. QEMU is not a runner for this firmware. |
| Wokwi CLI / token | **Not available now.** No `wokwi-cli` in PATH or `~/.wokwi/bin`; no WOKWI token in the environment. Earlier evidence in this worktree (`eval/wokwi/pico2-arm/`) came from a prior session with a CLI/token; it was not reused or altered here. |
| Node/npm caches | No pico/Wokwi runner package in `~/.npm/_npx/*/package.json` (only husky, chrome-devtools-mcp, tsc, electron/asar, vitest, js-beautify, asar, vite, prettier, docusaurus, esbuild, docsify, playwright, vuena-assets-mcp). |
| Other tools | No `picotool`, `openocd`, `probe-rs`, `renode`, `picosim`, `rp2040emu`, `picemu`, `pico-emu`, `arm-none-eabi-gdb` in PATH. |
| **Native picoemu** | **Found and works.** `/home/danish1075/Documents/rp2350/Pico-emu/picoemu` (x86-64 ELF, sha256 `905fcd159228456789ee108930fa6f357693857e7bbed7186ee35a4784bd70f6`). Its `docs/PICOEMU.md` documents ELF/UF2 loading, `-arch m0+|m33|rv32`, UART TX on stdout, `-clock`, `-max-steps`, `-timeout`. A Node UF2 CLI also exists at `/home/danish1075/Documents/rp2350/Pico-emu/web/cli.js` but this run used the native ELF path. |

## Real canary executed through the native runner

- Source: `eval/picoemu/canary/sketch/sketch.ino` — emits the fixture needle
  `PICOSWEEP_TICK` over UART0 (`Serial1`) and USB CDC (`Serial`).
- Built with `/home/danish1075/bin/arduino-cli` 1.5.1 (01f3d4f2b), core
  `rp2040:rp2040@6.0.0`. Build logs: `eval/picoemu/canary/compile-*.log`.
- Invocation (both boards): `picoemu <ELF> -clock 125 -max-steps 10000000`
  (instruction-budgeted, deterministic — no wall-clock timeout in the evidence).

| Board | FQBN | Firmware SHA-256 before → after | Serial SHA-256 | `PICOSWEEP_TICK` lines | Exit |
|---|---|---|---|---:|---:|
| Pico (Cortex-M0+) | `rp2040:rp2040:rpipico` | `46b5122ad9599f241d36ba50f94a3f2f9ce2e52e4d8e2ac2c78adbc8ab7d7963` → same | `63bd3cd3f80dd7d330735dcacad6707013f5504b6e4ea898e1d9bb5de6a09008` | 397 | 0 |
| Pico 2 (Cortex-M33) | `rp2040:rp2040:rpipico2` | `b51d724f2cd1e71e1f75d209935df05f0ac6133fdc352099544d29973f9435d9` → same | `deb6649fe6941438b4e31d8abf9a9f7eeb9940901122dc1a2025a1f017741a67` | 18 | 0 |

Pico 2 emits fewer ticks because the Arduino USB/tinyusb path spends most of the
fixed budget in FIFO polling; the needle is present in real UART output and the
transcript is byte-identical across two runs. Evidence (one directory per board):
`eval/picoemu/canary/evidence/<board>/serial.txt`, `telemetry.json`,
`needles.json` (`{"PICOSWEEP_TICK": true}`) and `runner.stderr.log`. `serial.txt`
is raw stdout of the emulator process; `needles.json` is computed from it.

## Honest limit: runner found ≠ harness adapter wired

The native picoemu run is **real L2 simulator evidence**, but it is not a wired
frontend engine run. Main `eval/adapters/engine.mjs` is still a stub with
`ADAPTER_PRESENT = false`, and main `src/compile/client.ts` is a 27-line prototype
compile seam with **no run API and no runner**; this worktree has no frontend
repo. `eval/run.mjs` therefore still emits `verdict:"blocked"` — no L2 pass, no
L3, no `ready`. Nothing in main/web/upstream was edited.

### Minimal adapter shape (when a real client path exists)

Replace or override (via `OPENHW_ENGINE_ADAPTER`) `eval/adapters/engine.mjs` with
a module exporting:

```js
export const ADAPTER_PRESENT = true;
export async function runInEngine({ artifactPath, family, board, sketch, mode, workDir }) {
  // 1. Load the artifact via the real client path (src/compile/client.ts's
  //    successor / the app's worker runner) — not a test-only reimplementation.
  //    With this runner that means invoking the native picoemu ELF loader on
  //    artifactPath (or the vendored WASM engine through the same worker API),
  //    with -clock 125 -max-steps <fixed> so the result is reproducible.
  // 2. Capture the real transcript to <workDir>/serial.txt.
  // 3. Capture peripheral/host-device state to <workDir>/telemetry.json
  //    (runner identity, arch, step budget, exit code, firmware hash).
  // 4. needles.json = exact fixture vocabulary: { "<needle>": <seen in serial> }.
  // 5. Verify sha256(artifactPath) is unchanged; fail closed otherwise.
  return { serialPath, telemetryPath, needlesPath };
}
```

Both reference and candidate must have all three files before `eval/run.mjs` may
emit anything stronger than `blocked`. Required runner/machine for an adapter:
a real RP2040/RP2350 emulator with ELF/UF2 loading and a UART/serial transcript —
the native picoemu binary above satisfies that; QEMU 10.1.5 does not (no
RP2040 machine), and Wokwi would require the CLI plus a token (network), neither
of which is present now.

## Tests

`node --test eval/picoemu/canary/l2-canary.test.mjs` → **4 pass / 0 fail**:
fixture vocabulary check, deterministic M0+ canary, deterministic M33 canary
(each runs twice and asserts byte-identical stdout, unchanged firmware hash and
a true needle), and QEMU-has-no-RP2040-machine check.
