# Main-lane verification

2026-12-08T14:32:20.172Z

**58/58 suites passed.** This is build/evidence verification only:
no suite here runs the engine, so **no L1→L2 upgrade and no ready flag** is implied.

Suites were executed in 35 bounded chunks (verify-packs-verify-results.json, verify-zip-library-tier-results.json, verify-toolchain-host-results.json, verify-gcc-library-fallback-results.json, verify-l2-harness-gate-results.json, verify-21-25-results.json, verify-26-30-results.json, verify-web-esp32-fs-results.json, verify-48-50-results.json, verify-1-10-results.json, verify-11-20-results.json, verify-21-30-results.json, verify-31-35-results.json, verify-36-40-results.json, verify-41-47-results.json, verify-web-browser-results.json, verify-web-stm32-browser-results.json, verify-web-board-options-results.json, verify-52-54-results.json, verify-web-gcc-fallback-ui-results.json, verify-55-58-results.json, verify-1-12-results.json, verify-13-24-results.json, verify-25-36-results.json, verify-37-48-results.json, verify-49-58-results.json, verify-rp2040-supplement-results.json, verify-rp2040-supplement-merge-results.json, verify-rp2040-family-all-results.json, verify-pack100-avr-results.json, verify-web-zip-tier-results.json, verify-rp2040-prune-results.json, verify-fqbn-library-matrix-results.json, verify-web-full-ui-results.json, verify-web-bigfirmware-results.json)
because the agent harness terminates long-lived processes at each turn boundary.
Each suite contributes one real exit code (the latest run; a corrected rerun supersedes an earlier one).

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
| web-full-ui | 0 | `cd web && node test-full-ui.mjs` |
| web-esp32-browser | 0 | `cd web && node test-esp32-browser.mjs` |
| web-zip-tier | 0 | `cd web && node test-zip-upload.mjs` |
| web-gcc-fallback-ui | 0 | `cd web && node test-gcc-fallback-ui.mjs` |
| web-elf-package | 0 | `cd web && node test-elf-package.mjs` |
| web-multifile | 0 | `cd web && node test-multifile.mjs` |
| web-esp32-fs | 0 | `cd web && node test-esp32-fs.mjs` |
