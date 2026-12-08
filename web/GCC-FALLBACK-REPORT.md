# GCC-only fallback UI acceptance

Generated 2026-12-08T14:30:30.894Z.

Real FastLED@3.10.10 source from read-only main; CI GCC pack `dist/gcc-fallback/FastLED@3.10.10@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03/pack.tar.br` (9,233,067 B, sha `f6e75dea357c7b292e90bd2b600293896336465a010134c1e5cb086843e3b7f3`).
No GCC-in-browser, no L2, no ready claim.

| Result | Check | Detail |
|---|---|---|
| PASS | fixtures derive from unmodified main FastLED source | source d064b645e7a2… · 4872 files |
| PASS | identical source selects verified CI GCC pack | pack 9,233,067 B · sha f6e75dea357c… |
| PASS | exact explicit log line rendered (no synthetic clang step) | ·source verified identical to catalog FastLED@3.10.10 — using CI GCC pack (clang cannot compile this source)CI pack · no |
| PASS | status + artifact area show CI GCC pack, no in-page clang | ok · CI GCC pack (no in-page clang) · FastLED@3.10.10 · CI GCC pack |
| PASS | CI GCC pack objects are used in the board build | 3 steps · artifact 36676 B · no error ·  |
| PASS | modified source is a named GCC_SOURCE_MISMATCH | source sha256 mismatch for FastLED@3.10.10@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03: uploaded ZIP = a6b7b1202c99ff7f9f142ac94b6bcfcfd1df3e79b2d795aeb1fa6a3a9640f0f8, catalog = d064b645e7a239de7fe8fba2c9caa328f21270897fce72cd361d11458041872b. |
| PASS | exact catalog clang stderr rendered verbatim, no artifact | 67356 B stderr · status FAILED · GCC_SOURCE_MISMATCH |
| PASS | no console or page errors | console=[] page=[] |

Total: **8/8 passed, 0 failed**.
