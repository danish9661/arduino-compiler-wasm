# AVR `-fpermissive` / clang compatibility enumeration

Measured, not assumed. No upstream source was edited and no diagnostic was silenced with
`-w`: the harvested `-w` is **removed** for every compile below.

## Method

1. Five canaries, one per bundled library, in `eval/m0/avr/probe-libs/<Lib>/<Lib>.ino`:
   EEPROM, HID, SoftwareSerial, SPI, Wire (the complete `libraries/` set in
   `arduino:avr@1.8.8`).
2. Each is compiled by real `arduino-cli 1.5.1` for `arduino:avr:uno`, producing a real
   `compile_commands.json` with the exact argv for the sketch TU and every library TU.
3. Each TU's argv is translated by plan §7 only: drop `-fpermissive`, `-flto`,
   `-fno-fat-lto-objects`, `-MMD`, and rename `-Wno-error=narrowing` → `-Wno-narrowing`;
   add `-target avr`; add the avr-gcc builtin `-isystem` dirs. **`-w` is removed.**
4. Each TU is compiled twice with clang 21.1.8:
   - **harvested** — headers exactly as harvested (unmodified upstream).
   - **withPackTransform** — an LLD/pack-local transformed copy of `avr/pgmspace.h`
     (sha `d3308d89895f616571188180f59ca6c539dc05b85221d7510c2c7b23a7b5d9c6`) searched
     before the system headers, i.e. the configuration the published pack uses.
5. Reproduce: `node eval/m0/avr/fpermissive.mjs` → `eval/m0/avr/build/fpermissive.json`.

Note: clang 21 **accepts** `-fpermissive` as a no-op (probe: `clang -target avr
-mmcu=atmega328p -fpermissive -c` exits 0 with no diagnostic). It is still dropped per §7;
the counts below are what remains without it.

## Counts

| Library | TUs | harvested: affected / errors / warnings | with pack transform: affected / errors / warnings | GCC canary exit |
|---|---:|---|---|---:|
| EEPROM | 1 | 1 / 0 / 6 | **0 / 0 / 0** | 0 |
| HID | 2 | 2 / 0 / 12 | **0 / 0 / 0** | 0 |
| SoftwareSerial | 2 | 2 / 0 / 15 | 1 / 0 / 3 | 0 |
| SPI | 2 | 2 / 0 / 12 | **0 / 0 / 0** | 0 |
| Wire | 3 | 2 / 0 / 13 | 1 / 0 / 1 | 0 |
| **Total** | **10** | **9 / 0 / 58** | **2 / 0 / 4** | all 0 |

`-fpermissive` failures: **0 files affected** in this corpus. No TU needed GCC leniency;
there are **0 errors** in all ten TUs in both configurations.

## Exact diagnostics

Harvested-header configuration, repeated once per TU (6 of the 58 warnings):

```
/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/cores/arduino/Arduino.h:164:23: warning: unknown attribute '__progmem__' ignored [-Wunknown-attributes]
/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/cores/arduino/Arduino.h:165:23: warning: unknown attribute '__progmem__' ignored [-Wunknown-attributes]
/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/cores/arduino/Arduino.h:166:23: warning: unknown attribute '__progmem__' ignored [-Wunknown-attributes]
/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/cores/arduino/Arduino.h:168:22: warning: unknown attribute '__progmem__' ignored [-Wunknown-attributes]
/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/cores/arduino/Arduino.h:170:22: warning: unknown attribute '__progmem__' ignored [-Wunknown-attributes]
/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/cores/arduino/Arduino.h:171:22: warning: unknown attribute '__progmem__' ignored [-Wunknown-attributes]
```

The pack-local `pgmspace.h` transform removes all 54 of those. The four warnings that
remain with the shipped pack configuration (all non-fatal, all in library sources):

```
.../libraries/SoftwareSerial/src/SoftwareSerial.cpp:228:1: warning: unknown attribute 'externally_visible' ignored [-Wunknown-attributes]
.../libraries/SoftwareSerial/src/SoftwareSerial.cpp:235:1: warning: unknown attribute 'externally_visible' ignored [-Wunknown-attributes]
.../libraries/SoftwareSerial/src/SoftwareSerial.cpp:239:1: warning: unknown attribute 'externally_visible' ignored [-Wunknown-attributes]
.../libraries/Wire/src/utility/twi.c:503:1: warning: unknown attribute 'externally_visible' ignored [-Wunknown-attributes]
```

Exact untruncated paths, counts and per-TU diagnostics are in
`eval/m0/avr/build/fpermissive.json`.

## Interpretation / boundaries

- These five bundled libraries are **clang-clean at L1** with the packed header transform:
  0 errors, 2 TUs with 4 harmless unknown-attribute warnings.
- The `externally_visible` attribute is a GCC optimisation hint; ignoring it does not
  change ABI or symbol visibility here, but it is recorded rather than hidden.
- This does **not** prove L2 (no engine here), nor does it cover the 22 pinned catalog
  libraries — plan §5.3/§6.4 still requires per-library packs and canaries for those.
- No library or core source was edited to obtain these results.
