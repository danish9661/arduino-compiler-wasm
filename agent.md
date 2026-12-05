# agent.md — working contract for `wasm-compiler/`

Read `./plan.md` first. This file is the **rules**, not the design.
Root rules (`../AGENTS.md`, `../agent.md`) still apply; where they conflict, the root wins.

---

## 0. Mission

Put the Arduino toolchain in the browser, with the **real** Arduino cores.
No compile server at runtime. Every claim of "it compiles" must be backed by an artifact
that ran in the engine and matched the reference firmware (§9 of `plan.md`).

**This folder owns** the toolchain build, the pack builders, the eval harness, and the docs.
**The runtime lives in** `OpenHW-studio-frontend/src/compile/` — edits there are allowed,
but they follow the same rules below.

---

## 1. Non-negotiables

1. **Never fake a build.** A Run that did not compile must not execute a previous ELF.
   If the toolchain, a pack, or a step fails, the UI says so and drops the old artifact.
2. **No runtime compile server.** CI/static origin only. If a feature needs a request-time
   compiler, it is out of scope — file a note in `plan.md` §15 instead of building it.
3. **Real cores only.** Do not write, fork, or vendor a replacement Arduino core/runtime.
   (Decision D1; re-litigating it costs a week and loses.)
4. **Packs are immutable.** Never mutate a published pack. Change the flags, the version,
   or the content — the hash changes. A hash collision in `flagsHash` is a **stop-the-line**
   bug: refuse to link, report, fix the hashing.
5. **Flags come from `plan.json`, never from memory.** Any ABI-affecting flag added by hand
   is a bug, even if it "fixes" the build.
6. **Engines are read-only.** `src/engines/*`, `public/vendor/board-engines/*`, and the owner
   folders are off-limits (root `AGENTS.md` §Engine sourcing).
7. **Evidence or it didn't happen.** A family/board cell is green only with a report file
   (serial + needles) and the matching reference run. "It links" is not a result.
8. **`npm run build` stays green**; revert `public/version.json` noise after builds.
9. **No pushes, no branch switches.** Branch `md`; commit only if told.
10. **No source edits while an e2e/eval run is in flight** (Vite HMR kills pages).
11. **No edits to core or library source to make a build pass.** Unmodified Arduino-cli cores and
    libraries only (plan §3.9). If clang rejects a library, build it with native GCC into a pack;
    if that is impossible, report a named failure — never patch upstream code.

---

## 2. Folder map

| Path | What lives here | Who may edit |
|---|---|---|
| **Worktrees** | ALWAYS create agent worktrees under `/home/danish1075/Pictures/wasm-worktrees/<lane>` (permanent, beside the repo). **Never create a new worktree in `/tmp`** — it is wiped on every restart and uncollected work is lost. `/tmp/opencode/wasm-m0/<lane>` may exist only as a symlink for legacy scripts. | this lane |
| `plan.md` | the design + decisions | this lane, with a note in the report |
| `agent.md` | this contract | this lane |
| `docs/` | library spec, packaging, flag tables | this lane |
| `toolchain/` | `build-wasm-clang.sh`, `Dockerfile` | this lane |
| `patches/` | the two mandatory WASI patches | this lane |
| `packs/` | `build-cores.mjs`, `build-libs.mjs`, `pack-format.mjs` | this lane |
| `eval/` | corpus, golden hashes/traces, `run.mjs`, reports | this lane |
| `OpenHW-studio-frontend/src/compile/` | runtime worker + linker + packager | this lane, same rules |
| `OpenHW-studio-frontend/src/worker/runners/` | **not ours** — report bugs, do not edit | other lanes |
| `openhw-studio-backend/` | reference builder only (`compileController.js` stays as CI tool) | this lane for CI glue only |

---

## 3. Commands

Everything below is the intended interface. If a script does not exist yet, **create it** with
exactly this name and flags — other lanes and CI depend on them.

```bash
# toolchain (hours; run in CI, not locally unless needed)
bash wasm-compiler/toolchain/build-wasm-clang.sh --version clang-v1 --out dist/toolchain
# expects: dist/toolchain/clang-v1/{clang.wasm,bundle.json,include.tgz,sha256}

# core packs
node wasm-compiler/packs/build-cores.mjs --family stm32 --fqbn FQBN --core 2.12.0 --out dist/packs
node wasm-compiler/packs/build-cores.mjs --all --out dist/packs       # full matrix

# library packs
node wasm-compiler/packs/build-libs.mjs --catalog data/catalog.json --all --out dist/packs
node wasm-compiler/packs/build-libs.mjs --lib FastLED --family avr --out dist/packs

# runtime unit tests (frontend)
cd OpenHW-studio-frontend && npx vitest run src/compile --reporter=dot

# eval (needs backend + vite up; see root AGENTS.md for the health checks)
node wasm-compiler/eval/run.mjs --board openhw-pico --sketch blink --mode all
node wasm-compiler/eval/run.mjs --family stm32 --all --report dist/eval

# pack integrity (no network) — must pass before publishing
node wasm-compiler/packs/verify.mjs dist/packs
```

**Pre-flight (root rules):** `curl localhost:5173` and `curl localhost:5000/api/health` must be
alive before any eval/e2e run; `TMPDIR=TEMP=TMP=<repo>/.tmp-vitest`; e2e serially per file
(`--workers=1`), parallel only across files in separate shells with staggered starts.

---

## 4. Adding a board family (checklist)

1. Add the FQBNs to `eval/corpus/families.json` (mirror `simulatorConstants.js`).
2. `build-cores.mjs`: add the harvest profile — core source dirs, linker script path, boot
   artifacts (`boot2.bin`, `bootloader/partitions`, …), packaging mode.
3. Produce a `plan.json` and **diff it against `compile_commands.json`** for a canary sketch.
   Any flag present in the reference but absent in the plan must be either carried or listed
   in `plan.md` §7 with a reason.
4. Run the corpus reference side → `eval/golden/<family>/…`.
5. Run the corpus browser side → must hit **L1 + L2** (§9.3).
6. Write `eval/report/<family>/<board>.json` and the row in `plan.md` §9.7.
7. Flip `ready` for the family in `families.json` **only after** every cell is `pass`.

**Do not** add a family to `families.json` with `ready:true` "to unblock the UI".

---

## 5. Adding a library (checklist)

1. Add to the catalog source with `name`, pinned `version`, `license`, `depends`.
2. `build-libs.mjs --lib <name> --family <all>`; record `TUs`, native build time, stripped
   size. If `TUs > 10` or native `> 5 s` → it **must** ship a pack.
3. Canary compile per family; a family that fails gets `verified:false` — never a silent skip.
4. Confirm the pack links with the **same** `flagsHash` the core pack uses.
5. Add one corpus sketch that exercises the library; add the needle to §9.2.
6. Never re-publish a pack under an existing hash. Bump the version or the flags.

**In-page compile (no pack):** allowed for small libraries only; every object cached by
`sha256(source) + argv`. A library that fails in-page must fail **at add time**, not at Run.

---

## 6. Bumping a core version (checklist)

1. Bump the version in `packs/cores.json` (and `plan.md` §2).
2. Rebuild **all** packs of that family (core + every library pack pinned to it).
3. Regenerate `eval/golden` with the reference builder; diff against the old report.
4. If any L2 cell regresses: **do not ship the bump**. Record the delta in the report.
5. Update `docs/flags.md` if the platform changed flags (this is where `-fpermissive`-class
   surprises show up).

---

## 7. Failure taxonomy — what to do

| Symptom | Meaning | Action |
|---|---|---|
| `unable to execute command: WASI does not support spawning subprocesses` | a step asked the driver to spawn | split into two runs (§6.2 of plan) |
| `WebAssembly.RuntimeError` with stderr | a normal failed build (clang aborts on some diagnostics) | surface diagnostics; `trapped:true`; no crash UI |
| `WebAssembly.RuntimeError` with **empty** stderr | genuine tool trap | report "compiler crashed (tool, step)"; file the step + inputs |
| `unresolved symbol` involving libc/newlib | pack's libc not linked or wrong order | fix `plan.json` link step, not the code |
| `flagsHash mismatch` | pack built with different flags | rebuild pack; never link anyway |
| `unknown relocation` / out-of-range branch (Xtensa) | §7 risk R1 | record; fall back to prebuilt ELF; do not hide |
| `-fpermissive`-related errors | §7 risk R2 | count affected files; report; do not silence with `-w` |
| header shadowing between core and library | include order wrong | fix `library.ts` order to match arduino-cli; do **not** rename headers |

---

## 8. Definition of done (per lane slice)

A slice is done only when the report contains:

1. **What changed** — files, hashes, new pack ids.
2. **Proof** — `eval/report/…json` with `verdict:"pass"`, or the exact failing cell.
3. **Delta** — size/RAM/serial differences vs the reference (numbers, not adjectives).
4. **Flags** — every dropped/renamed GCC flag and the file count it affected.
5. **Rollback** — the one string to flip (toolchain version / family `ready` / pack id).
6. **Build** — `npm run build` green, `version.json` noise reverted.
7. **Open issues** — anything intentionally left, with the risk id from `plan.md` §12.

---

## 9. Do not

- Do not add a "temporary server compile" fallback. The answer is a prebuilt ELF + a message.
- Do not vendor `clang.wasm` into the repo. It is fetched, hashed, cached.
- Do not build packs with `-g` and ship them (7.5 MB → 48 MB for FastLED). Strip debug.
- Do not compile cores in the browser "to simplify CI". That is D2, it is settled.
- Do not trust a green build without a serial/telemetry trace.
- Do not edit `matrix.md` cells we did not personally re-measure.
- Do not touch UI/SVG owned by another agent; report UI-side bugs instead.

---

## 10. Current state

| Item | State |
|---|---|
| Plan | v1 written (2026-11-02); final SSD1306 browser evidence in `plan.md` Appendix D |
| `clang.wasm` | hash-pinned reference toolchain (NOT our build) served from static cache |
| Core packs | 14 FQBNs; RP2040/STM32/ESP32 real immutable packs with provenance |
| Library packs | 991 verified rows (983 canonical + 8 ESP32 extensions) across 14 FQBN manifests; 100 canonical rows per FQBN |
| Runtime (`src/compile/`) | TypeScript host glue + browser worker; no Rust |
| Eval harness | `node eval/m0/verify-all.mjs` — **58/58 suites passed** (`eval/m0/VERIFY.md`) |
| Backend compile route | no runtime compile server; all toolchain/packs are hash-pinned static assets |
| SSD1306 browser builds | **ok on all 8 boards**; all four ESP32 variants produce real 4 MB merged images; 8 boards × 5 sketch types = 40/40 (`eval/m0/browser-matrix.json`) |
| L2 / L3 | Harness-wired L2 pass on 6 boards (uno/pico/pico2/c3/c6/bluepill-F1); F1 uses `stm32f1-emu` with a seeded ADC needle. F411 and ESP32 classic/S3 blocked by lack of faithful runner; L3 impossible (no hardware). No `ready` flag. |

**Main-lane verification (2026-11-29):** `node eval/m0/verify-all.mjs` → **48/48 suites passed**
(`eval/m0/VERIFY.md`): native big-firmware L1 (9 AVR libraries, 8 RP2040 + 3 deps, 10 STM32),
all four library tiers (catalog/store/GitHub-SHA/ZIP), build determinism, Chrome browser tests
(19/19 minimal + 20/20 big firmware). This proves build/pack/browser-compile tooling only —
no engine, no L2, no `ready` flag.

**Next action (2026-11-30):** no new family work. Re-verify after any runtime/CI change and
finish release hygiene: Pages site size/compression, npm package contents, then publish.
M1 is obsolete as written — the pinned external `clang.wasm` is the toolchain, and all 14
FQBNs already build in the browser. The full gate is 58/58 and the harness-wired L2 matrix
is 6/6 (uno, pico, pico2, c3, c6, bluepill/F1 with a real ADC needle). F411 and ESP32
classic/S3 remain honestly blocked, L3 is impossible here, and no `ready` flag is set.
