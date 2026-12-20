#!/usr/bin/env node
// Generates docs/FQBN-LIBRARY-MATRIX.md from the real registry and per-FQBN
// library manifests. No counts or library statuses are hardcoded here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'docs/FQBN-LIBRARY-MATRIX.md');
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const corePolicy = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/core-libraries.json'), 'utf8'));
const optionManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/board-options.json'), 'utf8'));
const optionBoards = new Map((optionManifest.boards ?? []).map((b) => [b.fqbn, b]));
const runtime = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/board-runtime.json'), 'utf8'));
const boardLabels = new Map((runtime.boards ?? []).map((b) => [b.fqbn, b.label]));
const BUILTIN_NAMES = corePolicy.builtin ?? [];

const BARE_METAL = {
  avr: 'Yes — raw `int main(void)` (AVR libc/core, no `.ino`)',
  rp2040: 'Yes — bare-SDK `pico-sdk` (`int main(void)`)',
  stm32: 'Yes — bare-SDK STM32Cube / CMSIS / HAL (`int main(void)`)',
  esp32: 'Yes — bare-SDK ESP-IDF (`void app_main(void)`; use `.c` or `extern "C"` in `.cpp`)',
  renesas: 'No — Arduino core only (core `main` conflicts with user `main`)',
};
const BARE_METAL_CPP_ONLY = 'Yes† — `.cpp` `int main(void)` works; `.c` fails on board-option object tokens';

/** Default board options whose harvested planInputs include object/archive
 *  paths. Those tokens are appended to compile argv by the UI; with a `.c`
 *  tab clang's forced `-x c` then sees multiple inputs and errors. `.cpp`
 *  tabs still build. Derived from the shipped board-options data. */
function needsCppForC(fqbn) {
  const spec = optionBoards.get(fqbn);
  for (const menu of spec?.menus ?? []) {
    if (!menu.available) continue;
    const opt = menu.options?.find((o) => o.default) ?? menu.options?.[0];
    for (const p of opt?.planInputs ?? []) {
      if (!String(p.value ?? '').trim()) continue;
      const kind = String(p.kind ?? '');
      const token = String(p.token ?? '');
      if (kind === 'directObjects' || kind.startsWith('artifacts.')
          || /(?:^|\/)[^/]+\.(?:o|a)$/.test(token)) return true;
    }
  }
  return false;
}

const countByStatus = (rows) => {
  const c = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
  for (const r of rows) c[r.status] = (c[r.status] ?? 0) + 1;
  return c;
};

const names = (rows, status) => rows.filter((r) => r.status === status).map((r) => r.name);
const codeList = (list) => (list.length ? list.map((n) => `\`${n}\``).join(', ') : '—');
const esc = (text) => String(text).replace(/\|/g, '\\|');

const families = new Map();
const rows = [];
const details = [];
const bareMetalCounts = new Map();
let totals = { packed: 0, installable: 0, na: 0, ext: 0, extPacked: 0 };
const cppOnlyFqbns = [];
for (const [i, b] of registry.fqbns.entries()) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, b.libraryManifest), 'utf8'));
  const canonicalRows = manifest.rows ?? [];
  const extensionRows = manifest.extensions ?? [];
  const canonicalCounts = countByStatus(canonicalRows);
  const extensionCounts = countByStatus(extensionRows);
  const builtins = BUILTIN_NAMES.filter((name) => canonicalRows.some(
    (r) => r.name === name && r.status === 'packed',
  ));
  const familySummary = families.get(b.family) ?? {
    boards: 0, builtinProfiles: new Map(), packed: 0, installable: 0, na: 0, ext: 0, extPacked: 0,
    bare: {},
  };
  familySummary.boards += 1;
  familySummary.packed += canonicalCounts.packed;
  familySummary.installable += canonicalCounts['installable-not-packed'];
  familySummary.na += canonicalCounts['not-applicable-to-family'];
  familySummary.ext += extensionRows.length;
  familySummary.extPacked += extensionCounts.packed;
  const profile = builtins.length ? builtins.join(', ') : '(none)';
  familySummary.builtinProfiles.set(profile, (familySummary.builtinProfiles.get(profile) ?? 0) + 1);
  families.set(b.family, familySummary);
  totals = {
    packed: totals.packed + canonicalCounts.packed,
    installable: totals.installable + canonicalCounts['installable-not-packed'],
    na: totals.na + canonicalCounts['not-applicable-to-family'],
    ext: totals.ext + extensionRows.length,
    extPacked: totals.extPacked + extensionCounts.packed,
  };

  const canonicalTotal = canonicalRows.length;
  const extensionTotal = extensionRows.length;
  const extensionPacked = extensionCounts.packed ?? 0;
  const isRenesas = b.family === 'renesas';
  const cppOnly = !isRenesas && needsCppForC(b.fqbn);
  if (cppOnly) cppOnlyFqbns.push(b.fqbn);
  const bareMetal = isRenesas ? BARE_METAL.renesas
    : cppOnly ? BARE_METAL_CPP_ONLY
      : (BARE_METAL[b.family] ?? 'Not documented');
  const bareKey = isRenesas ? 'no' : cppOnly ? 'cpp' : 'yes';
  bareMetalCounts.set(bareKey, (bareMetalCounts.get(bareKey) ?? 0) + 1);
  familySummary.bare[bareKey] = (familySummary.bare[bareKey] ?? 0) + 1;

  rows.push([
    i + 1,
    `\`${b.fqbn}\``,
    boardLabels.get(b.fqbn) ?? b.board,
    `${b.family} / ${b.coreVersion}`,
    builtins.length ? builtins.map((n) => `\`${n}\``).join(', ') : '—',
    `${canonicalCounts.packed} / ${canonicalCounts['installable-not-packed']} / ${canonicalCounts['not-applicable-to-family']} (${canonicalTotal})`,
    extensionTotal ? `${extensionPacked} / ${extensionTotal}` : '—',
    esc(bareMetal),
  ]);

  details.push(`### ${i + 1}. \`${b.fqbn}\``, '',
    `- **Family / board:** ${b.family} / ${b.board} (core ${b.coreVersion})`,
    `- **Built-in libraries:** ${codeList(builtins)}`,
    `- **Bare-metal support:** ${bareMetal}`,
    `- **Canonical libraries packed (${canonicalCounts.packed}):** ${codeList(names(canonicalRows, 'packed'))}`,
    `- **Canonical installable-not-packed (${canonicalCounts['installable-not-packed']}):** ${codeList(names(canonicalRows, 'installable-not-packed'))}`,
    `- **Canonical not-applicable-to-family (${canonicalCounts['not-applicable-to-family']}):** ${codeList(names(canonicalRows, 'not-applicable-to-family'))}`,
  );
  if (extensionTotal) {
    details.push(
      `- **Extension libraries packed (${extensionCounts.packed}):** ${codeList(names(extensionRows, 'packed'))}`,
      `- **Extension installable-not-packed (${extensionCounts['installable-not-packed']}):** ${codeList(names(extensionRows, 'installable-not-packed'))}`,
      `- **Extension not-applicable-to-family (${extensionCounts['not-applicable-to-family']}):** ${codeList(names(extensionRows, 'not-applicable-to-family'))}`,
    );
  } else {
    details.push('- **Extension libraries:** none');
  }
  details.push('');
}

if (registry.fqbnCount !== registry.fqbns.length || registry.fqbns.length !== 70) {
  throw new Error(`registry FQBN count mismatch: fqbnCount=${registry.fqbnCount} fqbns=${registry.fqbns.length}`);
}
if (registry.canonicalLibraryCount !== 100
    || rows.some((r) => !String(r[5]).endsWith('(100)'))) {
  throw new Error('expected 100 canonical rows per FQBN');
}
if (registry.totalLibraryRows !== totals.packed + totals.installable + totals.na
    || registry.totalPackedRows !== totals.packed
    || registry.totalExtensionRows !== totals.ext) {
  throw new Error('registry totals do not match per-FQBN manifests');
}

const bareProbe = `${bareMetalCounts.get('yes') ?? 0} boards build with a .c tab; `
  + `${bareMetalCounts.get('cpp') ?? 0} require a .cpp tab†; `
  + `${bareMetalCounts.get('no') ?? 0} are Arduino-core-only`;

const out = [];
out.push('# FQBN library and bare-metal matrix (70 boards)', '',
  'Generated by `scripts/gen-fqbn-library-matrix.mjs` from `data/fqbns.json`,',
  '`data/fqbns/<slug>/libraries.json`, `data/core-libraries.json`,',
  '`web/board-options.json`, and `web/board-runtime.json`. Counts and statuses below',
  'are read from the real 100-row per-FQBN manifests and their `extensions` arrays;',
  'no library rows are invented.', '',
  '## Conventions', '',
  '- **Built-in libraries:** core-library policy names (`EEPROM`, `SPI`, `Wire`,',
  '  `SoftwareSerial`) whose real pack is `packed` on that board. Built-ins are',
  '  mounted automatically by `src/engine/libraries.js`; a name that is not packed',
  '  on a board is omitted from its built-in list.',
  '- **Canonical libraries:** the per-FQBN 100-row manifest counts in the form',
  '  `packed / installable-not-packed / not-applicable-to-family (total rows)`.',
  '  Only `packed` rows have a real hash-pinned pack; `installable-not-packed`',
  '  rows are recorded named failures, never fabricated packs.',
  '- **Extension libraries:** board/family extra packed rows outside the canonical',
  '  100, in the form `packed / total`; `—` means the board has no extension rows.',
  '- **Bare-metal support:** this repository\'s bare-SDK/freestanding path',
  '  (`framework: \'sdk\'`, a `.c`/`.cpp` tab with no `.ino`, so `Arduino.h` is not',
  '  injected): RP2040 uses `pico-sdk` (`int main`), STM32 uses STM32Cube/CMSIS/HAL',
  '  (`int main`), ESP32 uses ESP-IDF (`void app_main`). AVR accepts a raw',
  '  `int main(void)` build with AVR libc/core. This is compile/link evidence in the',
  '  browser worker, not a hardware-run or L3 claim. Renesas Uno R4 is',
  '  Arduino-core-only: the core ships its own `main`, so a user `main` fails with',
  '  `ld.lld: error: duplicate symbol: main`.',
  '- **† `.cpp`-only SDK boards:** a default board option in `web/board-options.json`',
  '  contributes object/archive paths to `optionTokens`; those reach compile argv.',
  '  A `.c` tab adds `-x c`, so clang treats them as extra source inputs and fails',
  '  with `clang: error: cannot specify -o when generating multiple output files`.',
  '  A `.cpp` tab builds to a real ELF on all five boards listed with †.', '',
  '## Aggregate totals', '',
  '| Metric | Count |',
  '|---|---:|',
  `| FQBNs | ${registry.fqbns.length} |`,
  `| Canonical library rows | ${registry.totalLibraryRows.toLocaleString('en-US')} (${totals.packed.toLocaleString('en-US')} packed / ${totals.installable.toLocaleString('en-US')} installable-not-packed / ${totals.na} not-applicable) |`,
  `| Extension library rows | ${totals.ext} (${totals.extPacked} packed / ${totals.ext - totals.extPacked} installable-not-packed) |`,
  `| Bare-SDK compile/link result | ${bareProbe} |`,
  '', '## Matrix', '',
  '| # | FQBN | Board | Family / core | Built-in libraries | Canonical libraries (packed / not-packed / n-a) | Extensions (packed / total) | Bare-metal support |',
  '|---:|---|---|---|---|---|---|---|');

for (const row of rows) out.push(`| ${row.join(' | ')} |`);

out.push('', '## Family summary', '',
  '| Family | Boards | Built-in library profiles (boards) | Canonical packed / not-packed / n-a | Extensions (packed / total) | Bare-metal support |',
  '|---|---:|---|---|---|---|');
for (const [family, info] of families) {
  const profiles = [...info.builtinProfiles.entries()]
    .map(([profile, count]) => `${profile} (${count})`).join('; ');
  const cpp = info.bare.cpp ?? 0;
  const base = BARE_METAL[family] ?? 'Not documented';
  const bare = family === 'renesas' ? base
    : cpp ? `${base} — ${cpp} need \`.cpp\`†` : base;
  out.push(`| ${family} | ${info.boards} | ${profiles} | ${info.packed} / ${info.installable} / ${info.na} | ${info.ext ? `${info.extPacked} / ${info.ext}` : '—'} | ${esc(bare)} |`);
}

out.push('',
  `† \`.cpp\`-only SDK boards (${cppOnlyFqbns.length}): ${cppOnlyFqbns.map((f) => `\`${f}\``).join(', ')}.`, '',
  '## Library details per FQBN', '',
  'Packed names are the real libraries available for a build on that board;',
  'installable-not-packed rows are recorded named failures (no fabricated pack),',
  'and not-applicable-to-family rows are outside that architecture/family.', '',
  ...details);

fs.writeFileSync(OUT, out.join('\n'));
console.log(`wrote ${path.relative(ROOT, OUT)}: ${registry.fqbns.length} FQBNs, ${rows.length} matrix rows, ${out.length} lines; `
  + `canonical=${totals.packed}/${totals.installable}/${totals.na} ext=${totals.extPacked}/${totals.ext}; ${bareProbe}`);

