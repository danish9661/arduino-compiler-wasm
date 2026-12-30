# L3 Hardware Verification Template

No L3 (physical board) run has been recorded yet. When you flash a real board
from **https://arduino-compiler-wasm.danish9661.me/** (via Web Serial or downloaded
`.hex`/`.bin`/`merged.bin`), record the evidence here for **that single board only**:

## Checklist
- [ ] Board name & FQBN: e.g. `arduino:avr:uno` or `esp32:esp32:esp32c3`
- [ ] Git commit SHA: `<sha>`
- [ ] Compiler backend: `clang` or `gcc`
- [ ] Firmware filename, size & SHA-256: `<file>` / `<bytes>` / `<sha256>`
- [ ] Flash tool used: `Web Serial` / `esptool` / `avrdude` / `ST-LINK`
- [ ] Serial log captured (unique string + board name + counter)
- [ ] Flash readback SHA-256 (where supported)
- [ ] Photo of running board attached under `eval/l3-hardware/<board>.jpg`
