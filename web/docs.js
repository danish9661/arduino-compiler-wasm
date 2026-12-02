// In-app documentation for arduino-compiler-wasm. Static, no network, no
// external markdown dependency. Links point to the full docs shipped with
// the site (docs/ is copied by the GitHub Pages workflow).

export const DOCS = [
  {
    id: 'overview',
    title: 'Overview',
    html: `
<h3>arduino-compiler-wasm</h3>
<p>Compile real Arduino sketches in the browser for 14 FQBNs. No build server: the
compiler, core packs and library packs are hash-pinned static assets fetched once
and cached by the browser.</p>
<p><b>Claim boundary:</b> this is a build/compile bench with simulator execution
evidence. It is not hardware verification (L3), it does not set a family
<code>ready</code> flag, and the reference <code>clang.wasm</code> is an external
hash-pinned artifact, not our build.</p>
<ul>
  <li>14 FQBNs · 1400 library rows · 983 real verified packs</li>
  <li>8 boards × 5 sketch types: 40/40 browser builds</li>
  <li>L2 passes on Uno, Pico, Pico 2, ESP32 C3/C6 with real emulators</li>
  <li>SHA-256 hash gate: byte-identical local reference vs browser artifact</li>
</ul>`,
  },
  {
    id: 'how',
    title: 'How it works',
    html: `
<h3>Compile pipeline</h3>
<ol>
  <li>Registry <code>data/fqbns.json</code> selects the FQBN, core pack and the
      100-row per-board library manifest.</li>
  <li>Immutable packs are fetched with exact byte/sha256 pinning; the worker
      mounts their headers and objects into a virtual filesystem.</li>
  <li>The sketch is preprocessed exactly like arduino-cli (merge tabs, inject
      <code>Arduino.h</code>, generate prototypes, <code>#line</code> directives).</li>
  <li><code>plan.json</code> steps, harvested from real <code>compile_commands.json</code>,
      supply the exact argv. ABI defines come from the pinned GCC, not by hand.</li>
  <li><code>clang.wasm</code> + <code>ld.lld</code> compile and link in a module worker;
      every step records exit code, timing and verbatim stderr.</li>
  <li>AVR/RP2040/STM32 ELFs are packaged with a JS writer; ESP32 boards get a
      real 0xE9 app image plus a 4 MB merged image from real pack blobs.</li>
  <li>Downloads expose the ELF, packaged firmware, merged image and download-all ZIP.</li>
</ol>
<p>Failed builds drop the old artifact and show the exact tool stderr. No size,
hash or <code>ready</code> value is ever fabricated.</p>`,
  },
  {
    id: 'devices',
    title: 'Device matrix',
    html: `
<h3>Boards verified in the browser</h3>
<table>
  <thead><tr><th>Board</th><th>Family</th><th>Build</th><th>L2 runner</th></tr></thead>
  <tbody>
    <tr><td>Uno</td><td>AVR</td><td>ok</td><td>avr8js — pass</td></tr>
    <tr><td>Pico</td><td>RP2040 M0+</td><td>ok</td><td>picoemu — pass</td></tr>
    <tr><td>Pico 2</td><td>RP2350 M33</td><td>ok</td><td>picoemu — pass</td></tr>
    <tr><td>Nucleo F411</td><td>STM32 F4</td><td>ok</td><td>no faithful QEMU machine</td></tr>
    <tr><td>Blue Pill F103C8</td><td>STM32 F1</td><td>ok</td><td>no faithful QEMU machine</td></tr>
    <tr><td>ESP32 classic</td><td>Xtensa</td><td>ok</td><td>no offline Xtensa emulator</td></tr>
    <tr><td>ESP32 C3</td><td>RISC-V</td><td>ok</td><td>esp-emu — pass</td></tr>
    <tr><td>ESP32 S3</td><td>Xtensa</td><td>ok</td><td>no offline Xtensa emulator</td></tr>
    <tr><td>ESP32 C6</td><td>RISC-V</td><td>ok</td><td>esp-emu — pass</td></tr>
  </tbody>
</table>
<p>Full machine-readable evidence: <a href="../eval/m0/browser-matrix.json">browser matrix</a>,
<a href="../eval/m0/l2-matrix.json">L2 matrix</a>,
<a href="../eval/m0/VERIFY.md">58/58 gate report</a>.</p>`,
  },
  {
    id: 'hash',
    title: 'Hash gate',
    html: `
<h3>Why the hash is not compared to arduino-cli GCC</h3>
<p>There are three artifacts:</p>
<ol>
  <li><b>arduino-cli reference</b> — built by GCC; used for size/RAM bands and needle parity.</li>
  <li><b>Browser candidate</b> — built here by clang.wasm 22.1.4 + ld.lld.</li>
  <li><b>Local same-toolchain reference</b> — rebuilt locally with the <i>same</i> pinned
      clang.wasm/ld.lld, packs, argv and packaging writer as the browser.</li>
</ol>
<p>GCC and clang cannot be byte-identical in practice (different codegen, DWARF,
section layout; GNU ld vs LLD). The strict SHA-256 gate therefore compares the
browser artifact with row 3, where equality holds by construction. Any mismatch
means real drift in source, preprocessing, libraries, board options, toolchain or
packaging.</p>
<p>Local rebuild: <code>node eval/host-reference/build.mjs --board=avr-uno</code>
(or <code>f1</code>, <code>f411</code>, <code>pico</code>, <code>pico2</code>,
<code>c3</code>, <code>c6</code>). Gate:
<code>node eval/hash-gate/check.mjs --reference REF --candidate CAND --board ID</code>.</p>
<p>Longer explanation: <a href="../docs/HASH-GATE-EXPLAINED.md">HASH-GATE-EXPLAINED.md</a>
and <a href="../docs/BYTE-IDENTITY.md">BYTE-IDENTITY.md</a>.</p>`,
  },
  {
    id: 'limits',
    title: 'Honest limits',
    html: `
<h3>What is not claimed</h3>
<ul>
  <li><b>No L3:</b> no physical hardware was used or is available.</li>
  <li><b>No ready flag:</b> an L2 pass is not a family-ready verdict.</li>
  <li><b>Inherent library gaps:</b> of 1400 manifest rows, 983 are real packs; the rest
      are honestly marked installable-not-packed or not-applicable (no Library Manager
      entry, GCC-only sources, missing user config, board-inapplicable, RV32 history).</li>
  <li><b>STM32 L2:</b> QEMU 10.1.5 does not model RCC ready bits, so exact F103C8/F411RE
      firmware cannot boot there.</li>
  <li><b>ESP32 classic/S3 L2:</b> no offline Xtensa emulator; C3/C6 are RISC-V and do run.</li>
  <li><b>Toolchain provenance:</b> clang.wasm is a hash-pinned external reference
      artifact, not built in this repo.</li>
</ul>
<p>Full documents: <a href="../README.md">README</a>,
<a href="../docs/HOW-IT-WORKS.md">HOW-IT-WORKS</a>,
<a href="../docs/DEVICE-MATRIX.md">DEVICE-MATRIX</a>,
<a href="../docs/INDEX.md">docs index</a>.</p>`,
  },
];
