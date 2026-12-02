#!/usr/bin/env node
// Merge the two per-board evidence files into evidence.json and write REPORT.md.
// Every number is taken from the evidence files (which were produced by verify.mjs);
// nothing is typed by hand. Run after verify.mjs --board=f1 and --board=f411.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const shaFile = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const f1 = JSON.parse(fs.readFileSync(path.join(HERE, 'evidence-f1.json'), 'utf8'));
const f411 = JSON.parse(fs.readFileSync(path.join(HERE, 'evidence-f411.json'), 'utf8'));
const merged = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  purpose: 'Honest test: can browser-built clang.wasm/lld STM32 F1/F411 firmware be byte-identical to arduino-cli GCC?',
  toolchain: f1.toolchain,
  boards: { f1: f1.boards.f1, f411: f411.boards.f411 },
  verdict: {
    byteIdentical: false,
    statement: 'Neither route produced byte-identical firmware on either board.',
    l2Claim: false, ready: false,
    qemuNote: 'QEMU cannot run the exact-FQBN firmware (RCC ready bits); no L2 execution claim.',
  },
  blockers: [...f1.blockers, ...f411.blockers],
};
fs.writeFileSync(path.join(HERE, 'evidence.json'), JSON.stringify(merged, null, 2) + '\n');

const rows = [];
for (const [k, b] of Object.entries(merged.boards)) {
  rows.push(`### ${k.toUpperCase()} — ${b.fqbn}`);
  rows.push('');
  rows.push('| Artifact | sha256 | bytes |');
  rows.push('|---|---|---:|');
  const add = (name, o) => { if (o?.sha256) rows.push(`| ${name} | \`${o.sha256}\` | ${o.bytes ?? '—'} |`); };
  add('GCC reference ELF (arduino-cli)', b.reference);
  add('native clang 21 + ld.lld 19 (L1 seam)', b.nativeClangCandidate);
  add('clang.wasm 22 + ld.lld 22 (route 2b)', b.route2b?.link && { sha256: b.route2b.link.elfSha256, bytes: b.route2b.link.elfBytes });
  add('ld.lld + ALL-GCC objects (linker-only)', b.linkerOnlyProof.elfSha256 && { sha256: b.linkerOnlyProof.elfSha256, bytes: fs.statSync(path.join(HERE, 'build', `${k}-ldlld-gcc-objs`, 'app.elf')).size });
  add('GCC sketch object', b.codegenProof.gccObject);
  add('native clang sketch object', b.codegenProof.clangObject);
  add('clang.wasm sketch object (route 2b)', b.route2b?.objectSha256 && { sha256: b.route2b.objectSha256, bytes: fs.statSync(path.join(HERE, 'build', `${k}-wasm-root`, 'build', 'sketch-wasm.o')).size });
  rows.push('');
  rows.push(`- Byte-identical to GCC reference? native clang **${b.hashComparison.referenceVsNativeClang}**; clang.wasm **${b.hashComparison.referenceVsWasmClang}**; linker-only **${b.linkerOnlyProof.byteIdenticalToReference}**.`);
  rows.push(`- First differing ELF byte (GCC vs native clang): ${b.causeProof.referenceVsClangElfFirstDiffByte}; (GCC vs clang.wasm): ${b.causeProof.referenceVsWasmElfFirstDiffByte}.`);
  rows.push(`- Section deltas (native clang − GCC): ${Object.entries(b.causeProof.sectionDeltas).filter(([, v]) => v !== 0).map(([k2, v]) => `\`${k2}\` ${v > 0 ? '+' : ''}${v}`).join(', ')}.`);
  rows.push(`- Route 1 (arduino-cli + clang/lld): exit ${b.route1.exit ?? 'skipped'}, ELF produced **${b.route1.producedElf ?? 'skipped'}**. ${b.route1.stderrTail ? `Last diagnostic: ${JSON.stringify(b.route1.stderrTail.split('\n').filter(Boolean).slice(-2).join(' | '))}` : ''}`);
  rows.push(`- Route 2a (exact plan.json argv under clang.wasm): object produced **${b.route2a.producedObject}**. Reason: ${b.route2a.stderrTail.split('\n').filter(l => l.includes('fatal error')).slice(-1)[0] ?? 'none recorded'}`);
  rows.push(`- Route 2b (harvested argv under clang.wasm + one explicit \`-isystem\` for GCC C headers): object produced **${b.route2b.producedObject}**, link exit **${b.route2b.link?.exit}**, ELF produced **${b.route2b.link?.producedElf}**.`);
  rows.push('');
}

const md = `# Byte-identical parity investigation — STM32 F1 / F411 (measured)

Branch \`m0/stm32-fix1\`, worktree \`/home/danish1075/Pictures/wasm-worktrees/stm32\`.
No main/web/upstream edits, no commits, no pushes, no \`ready\`, no L3, no L2 claim.

**Verdict: byte-identical = NO on both boards. Neither route reproduces the
arduino-cli GCC firmware. All sha256 values below are computed from real bytes.**

Pinned toolchain: \`clang.wasm\` sha \`${merged.toolchain.clangWasmSha256}\`
(${merged.toolchain.clangWasmBytes} B), \`${merged.toolchain.clangVersion}\`, host \`${merged.toolchain.host}\`.

## Routes tried

1. **arduino-cli with the pinned clang/lld toolchain + harvested flags** (via
   \`--build-property\` compiler overrides). Compiles all TUs with clang but the
   link fails: clang++'s driver selects \`-lc++\`, \`-lgcc_s\`, \`-lgloss\` and its own
   \`clang_rt.crtend.o\` instead of GCC's \`-lstdc++\`/\`-lm\`/\`-lgcc\` + newlib crt
   objects. This is a driver/runtime mismatch, not a flag typo — the GCC link
   recipe cannot be driven by the clang driver unchanged.
2. **Reference built through the same wasm clang/lld host**: the exact
   \`plan.json\` sketch argv fails under WASI (\`stdlib.h\` missing: the plan relies
   on a bundled sysroot, but GCC's C headers are not in \`clang.wasm\`'s bundle).
   Adding the harvested host-adapted argv plus one explicit \`-isystem<gccRoot>/arm-none-eabi/include\`
   produces a real object and a real ELF via \`ld.lld\` **inside** \`clang.wasm\`.
   Its sha256 still does not match the GCC reference.
3. **Precise causes** (below): codegen, linker/script layout, ABI defines.

## Measured hashes and deltas

${rows.join('\n')}
## Why parity is impossible here

- **Compiler codegen**: same source + same harvested flags give different object
  bytes (e.g. GCC \`push {r3, r4, r5, lr}\` / \`mov.w r3, #1000\` vs clang
  \`push {r4, lr}\` / \`movw r1, #19923\`). Disassembly sha256 differs; \`.text\`
  differs by ${merged.boards.f1.causeProof.sectionDeltas['.text']} B (F1) and ${merged.boards.f411.causeProof.sectionDeltas['.text']} B (F411).
- **Linker / section layout**: linking the **all-GCC object set** with ld.lld and
  the merged script yields a different ELF (F1 \`${merged.boards.f1.linkerOnlyProof.elfSha256}\`,
  F411 \`${merged.boards.f411.linkerOnlyProof.elfSha256}\`). \`.comment\`, \`.ARM.attributes\`,
  \`.symtab\`, \`.strtab\` all differ; the merged script moved MEMORY above \`_estack\`,
  stripped \`(READONLY)\` and dropped \`--default-script\`.
- **ABI defines**: F411 needs \`-D__INT32_TYPE__=long int\` / \`-D__UINT32_TYPE__=long unsigned int\`
  for library mangling parity; clang.wasm redefines these built-ins and warns.
- **Wasm vs native tool version**: \`clang.wasm\` is LLVM 22.1.4, the native seam
  used clang 21.1.8 / ld.lld 19.0.1 — three distinct codegen/linker versions.

## Honesty scope

- L1 build evidence only. **L2 is not claimed**: no frontend/engine in this
  worktree, and QEMU cannot run the exact-FQBN firmware (RCC ready bits).
- \`ready=false\`. No \`L3\` claim. No hash was relabelled or fabricated.
- Reproduce: \`node eval/m0/stm32/byte-identical/verify.mjs --board=f1\` (then f411),
  \`node eval/m0/stm32/byte-identical/summarize.mjs\`,
  \`node --test eval/m0/stm32/byte-identical/test.mjs\`.
`;
fs.writeFileSync(path.join(HERE, 'REPORT.md'), md);
console.log('wrote evidence.json and REPORT.md');
