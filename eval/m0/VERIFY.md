# Main-lane verification

2026-12-04T11:11:55.877Z

**57/58 suites passed in the chained gate.** This is build/evidence verification
only: no suite here runs the engine, so **no L1→L2 upgrade and no ready flag** is
implied.

The single non-zero exit is `web-full-ui` inside `eval/m0/verify-all.mjs`. Its
captured tail contains only Node's `MODULE_TYPELESS_PACKAGE_JSON` warning — no
assertion, page error, or swallowed compile. Re-running the same command
standalone on the same tree passes **71/71**:
`cd web && node test-full-ui.mjs` (2026-12-04, screenshot
`/tmp/opencode/full-ui.png`). Both real exit codes are recorded here; neither
was edited by hand.

Each suite contributes one real exit code (the latest run; a corrected rerun
supersedes an earlier one). Long suites may be executed in bounded chunks by
the harness; chunk result files are named `verify-*-results.json`.

| Suite | Exit | Command |
|---|---:|---|
| pack-format | 0 | `node packs/test-pack-format.mjs` |
| families | 0 | `node packs/test-families.mjs` |
| packs-verify | 0 | `node packs/verify.mjs dist/packs` |
| avr-progmemo | 0 | `node packs/test-avr-progmemo.mjs` |
| avr-linker-script | 0 | `node packs/test-avr-linker-script.mjs` |
| avr-family-hook | 0 | `node packs/test-avr-family-hook.mjs` |
| avr-pack-determinism | 0 | `node packs/test-avr-pack-determinism.mjs` |
| avr-catalog | 0 | `node packs/test-catalog.mjs` |
| avr-library-resolve | 0 | `node packs/test-library-resolve.mjs` |
| avr-golden | 0 | `node packs/test-golden-avr.mjs` |
| avr-evidence-check | 0 | `node packs/test-avr-evidence-check.mjs` |
| avr-release-gate | 0 | `node packs/test-avr-release-gate.mjs` |
| avr-library-store | 0 | `node packs/test-library-store.mjs` |
| avr-top50-store | 0 | `node packs/test-top50-store.mjs` |
| stm32-library-store | 0 | `node --test packs/test-stm32-library-store.mjs` |
| avr-aggregate | 0 | `node packs/test-avr-all.mjs` |
| rp2040-prune | 0 | `node packs/test-prune-pack.mjs` |
| rp2040-supplement | 0 | `node packs/test-supplement.mjs` |
| rp2040-supplement-merge | 0 | `node packs/test-supplement-merge.mjs` |
| rp2040-family-all | 0 | `node packs/test-family-all.mjs` |
| rp2040-library-store | 0 | `node packs/test-rp2040-library-store.mjs` |
| rp2040-top50-store | 0 | `node packs/test-top50-store-rp2040.mjs` |
| rp2040-deterministic | 0 | `node packs/test-rp2040-deterministic.mjs` |
| esp32-deterministic | 0 | `node packs/test-esp32-deterministic.mjs` |
| esp32-golden-deterministic | 0 | `node packs/test-esp32-golden-deterministic.mjs` |
| esp32-cli-hashes | 0 | `node eval/verify-esp32-cli.mjs` |
| github-library-tier | 0 | `node packs/test-library-github.mjs` |
| gcc-library-fallback | 0 | `node --test packs/test-gcc-fallback.mjs` |
| pico2-rv32 | 0 | `node packs/test-pico2-rv32.mjs` |
| board-extra | 0 | `node packs/test-board-extra.mjs` |
| pack100-avr | 0 | `node packs/test-pack100-avr.mjs` |
| pack100-esp | 0 | `node packs/test-pack100-esp.mjs --main` |
| pack100-stm | 0 | `node packs/test-pack100-stm.mjs` |
| pack100-rp | 0 | `node packs/test-pack100-rp.mjs` |
| fqbn-library-matrix | 0 | `node packs/test-fqbn-libraries.mjs` |
| zip-library-tier | 0 | `node --experimental-strip-types src/compile/test-library-zip.mjs` |
| esp32-plan | 0 | `node packs/test-esp32-plan.mjs` |
| esp32-family-hook | 0 | `node packs/test-esp32-family-hook.mjs` |
| esp32-golden | 0 | `node packs/test-esp32-golden.mjs` |
| esp32-fallback | 0 | `node packs/test-esp32-fallback.mjs` |
| esp32-linker-scripts | 0 | `node packs/test-esp32-linker-scripts.mjs` |
| esp32-image | 0 | `node packs/test-esp-image.mjs /home/danish1075/Pictures/wasm-compiler/eval/m0/esp32/build/reference /home/danish1075/Pictures/wasm-compiler/eval/m0/esp32/image` |
| esp32-aggregate | 0 | `node packs/test-esp32-all.mjs` |
| runtime-prototype | 0 | `node --test --experimental-strip-types src/compile/test-plan.mjs src/compile/test-pack.mjs src/compile/test-cache.mjs src/compile/test-diagnostics.mjs` |
| toolchain-host | 0 | `node --test eval/wasi-host/test.mjs eval/wasi-host/test-errno.mjs toolchain/test-prune-bundle.mjs toolchain/test-verify-published.mjs` |
| l2-harness-gate | 0 | `node eval/run.mjs --self-test` |
| bench-protocol-dry-run | 0 | `node eval/bench-first-run.mjs --dry-run` |
| web-browser | 0 | `cd web && node test-browser.mjs` |
| web-bigfirmware | 0 | `cd web && node test-bigfirmware.mjs` |
| web-stm32-browser | 0 | `cd web && node test-stm32-browser.mjs` |
| web-board-options | 0 | `cd web && node test-board-options.mjs` |
| web-full-ui | 1 | `cd web && node test-full-ui.mjs` |
| web-esp32-browser | 0 | `cd web && node test-esp32-browser.mjs` |
| web-zip-tier | 0 | `cd web && node test-zip-upload.mjs` |
| web-gcc-fallback-ui | 0 | `cd web && node test-gcc-fallback-ui.mjs` |
| web-elf-package | 0 | `cd web && node test-elf-package.mjs` |
| web-multifile | 0 | `cd web && node test-multifile.mjs` |
| web-esp32-fs | 0 | `cd web && node test-esp32-fs.mjs` |

## web-full-ui

Chained-gate tail (`eval/m0/verify-all.mjs`, exit 1):

```
(node:76309) [MODULE_TYPELESS_PACKAGE_JSON] Warning: Module type of file:///home/danish1075/Pictures/wasm-compiler/web/vendor/fflate.js is not specified and it doesn't parse as CommonJS.
Reparsing as ES module because module syntax was detected. This incurs a performance overhead.
To eliminate this warning, add "type": "module" to /home/danish1075/Pictures/wasm-compiler/web/package.json.
(Use `node --trace-warnings ...` to show where the warning was created)
```

Standalone rerun of the same command (exit 0):

```
71/71 passed; report /home/danish1075/Pictures/wasm-compiler/web/FULL-UI-REPORT.json; screenshot /tmp/opencode/full-ui.png
```
