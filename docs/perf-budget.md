# Cold-download budget — final numbers

> **ARITHMETIC ONLY — BROWSER BENCHMARK PENDING.** Every second in this file is
> a projection from measured byte counts divided by the 20 Mbit/s link rate.
> No cold first-run was measured in a browser here. `eval/bench-first-run.mjs
> --dry-run` validates protocol structure only; the real benchmark remains
> required (see `docs/benchmark-protocol.md`).

**Verdict: the speed blocker is largely removed, NOT benchmarked.** The
accepted pack cost 14,679,678 B on wire (12.111871 s download-only at 20 Mbit/s
with the toolchain, projected 20.67–21.97 s first run). The pruned pack is
**2,033,897 B** (86.46 % smaller), bringing download-only to **7.053559 s** and
the projection to **15.55–16.85 s** — within 0.75 s of the plan's 14.8–16.1 s
throttled reference. **No browser timing was measured here.** A real Chromium
`eval/bench-first-run.mjs` is still required before any performance claim
(plan §10); this file only measures bytes and does the division.

Plan §10 still records the original blocker (30.28 MB → 12.11 s download-only,
projected 20.7–22.0 s). This document records the fix, not an edit to the plan.

## Measured inputs

| Input | Bytes | Source / command |
|---|---:|---|
| Toolchain on wire (brotli) | 15,600,000 | plan §10: "~15.6 MB brotli on wire" |
| Accepted core pack `pack.tar.br` | 14,679,678 | `dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br`, sha256 `952fd37a…` |
| Accepted pack raw tar | 77,631,488 | `brotliDecompressSync(pack).length` (ratio 5.288×) |
| **Pruned core pack `pack.tar.br`** | **2,033,897** | `dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br`, sha256 `7418c18e…03b2ab3f1ca72e`, brotli **q11 / lgwin 24** |
| Pruned pack raw tar | 13,135,360 | ratio 7.047× |
| Throttle | 20 Mbit/s = 2,500,000 B/s | plan §10 |
| Reference throttled | 14.8–16.1 s at 4× CPU + 20 Mbit/s | plan §10 (external reference, measured 2026-10-26) |
| Desktop target | ≤ 12 s cold | plan §10 |

## Before / after arithmetic

```
accepted: 15,600,000 + 14,679,678 = 30,279,678 B / 2,500,000 = 12.111871 s download-only
          projected first run = 14.8 + 5.871871 … 16.1 + 5.871871 = 20.671871 … 21.971871 s

pruned:   15,600,000 +  2,033,897 = 17,633,897 B / 2,500,000 =  7.053559 s download-only
          projected first run = 14.8 + 0.813559 … 16.1 + 0.813559 = 15.613559 … 16.913559 s
```

| Metric | Accepted | Pruned | Δ |
|---|---:|---:|---:|
| Pack bytes | 15,024,583 | **2,033,897** | −12,990,686 (**−86.46 %**) |
| Raw tar bytes | (not re-measured after direct-object harvest) | (not re-measured) | — |
| First-visit bytes (toolchain+pack) | 30,279,678 | 17,633,897 | −12,990,686 (−43.44 %) |
| Download-only @20 Mbit/s | 12.111871 s | **7.053559 s** | −5.058312 s |
| Projected throttled first run | 20.67–21.97 s | **15.55–16.85 s** | −5.13 s |
| Download @100 Mbit/s | 2.422374 s | 1.410712 s | −1.011662 s |

The pruned pack adds only **0.813559 s** of download over the toolchain-only
reference, versus 5.871871 s before. The upper projection (16.85 s) is still
0.75 s above the reference's high end — that residual must be measured in a
browser, not argued from byte counts.

Because the pack is immutable and cached under
`(family, fqbn, coreVersion, flagsHash)` (plan §6.5), **return visits and
edit+Run carry zero pack bytes**. This is a first-visit-only cost.

## What the pruner did (measured, conservative)

- Headers: clang `-M` reachability from the M0 Blink+Serial canary over the
  pack's **own copied headers**, plus every `include/cores/rp2040/**` and
  `include/variants/**` public API header → 888 kept, 1,496 omitted.
- Objects: archives thin-split to the **union** of the GNU ld reference map and
  the ld.lld candidate map (lld keeps sections GNU ld GCs) → 46 `core.a`
  members kept, 3,206 archive members and 142 extracted objects omitted.
- The accepted pack was missing extensionless C++ headers (`cstdlib`) and the
  `ArduinoCore-API`/`variants/generic` trees that core headers reach by
  relative include. The pruner adds those as **copies from the pinned
  toolchain/core** (no upstream edit) and then prunes to reachability, so the
  output is self-contained.
- Every omitted file is listed in `meta.json` under `omitted` with counts;
  `OmittedPackFileError` in `packs/pack-format.mjs` throws the full name when a
  later sketch requests one. A real clang compile of an omitted header also
  fails naming it (`packs/test-prune-pack.mjs`).
- Rebuilt with brotli quality 11; `node packs/verify.mjs dist/packs` →
  **8/8 packs OK** (three board packs, three pruned packs and pico's two supplements); `flagsHash`
  unchanged (`608479fd…`); two consecutive prunes are byte-identical; the canary
  recompiles and links against the pruned pack with **0 undefined global
  symbols** and soft-float ARM ELF flags.
- Long tail: a second I2C/Wire sketch gets a signature-scoped supplement instead
  of the full pack — measured **105,981 B delta** (20 tar members) or
  **2,088,075 B full** per-signature pack; both link with 0 undefined globals.
  Key scheme in `docs/packaging.md`. These are measured artifact bytes, not
  projected browser timings.

## Exact commands

```bash
cd /tmp/opencode/wasm-m0/rp2040
node packs/prune-pack.mjs                      # writes dist/packs/pruned/.../pack.tar.br
node packs/verify.mjs dist/packs               # 8/8 packs OK, exit 0
node packs/test-prune-pack.mjs                 # 7/7 pass, prints before/after bytes
node --input-type=module -e '
import fs from "node:fs"; import {brotliDecompressSync} from "node:zlib";
const p="dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br";
const b=fs.readFileSync(p); console.log(b.length, brotliDecompressSync(b).length);
'
node -e '
const tc=15.6e6, pack=1864253, rate=20e6/8;
console.log("bytes",tc+pack,"download seconds",(tc+pack)/rate);
console.log("projected",14.8+pack/rate,16.1+pack/rate);
'
```

## Required before any performance claim

`eval/bench-first-run.mjs` must drive a real Chromium (fresh profile → new tab
→ third edit, median of 3, plus 4× CPU / 20 Mbit/s / 40 ms) and compare the
pruned pack end-to-end. Until that report exists, **all seconds in this file are
projections from byte counts**, not measured browser timings.
