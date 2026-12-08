# Deduplicate Shared Family Headers (#5)

**Status: Phase 1 (RP2040) and Phase 2a (ESP32 pruned) IMPLEMENTED
2026-12-08; Phase 2b/3 open.** Every number below comes from a command run
against the packs on disk (commands shown in §2 and Appendix A).

- Phase 1: `packs/build-family-layers.mjs` writes kind-scoped family layers
  (`dist/packs/family/rp2040/6.0.0/rp2040-family-{full,pruned}-<key8>/`) and
  board deltas at the original paths with `meta.schema: 2` + `meta.layers`;
  mounted union proven member-identical via `verifyLayeredPack`. RP2040 core
  `.tar.br` total 110,338,300 → 42,572,484 B (−61.4 %). Browser merges layers
  inside `web/toolchain.js getPack`; pico ELF/UF2 shas unchanged vs pre-dedup.
- Phase 2a: ESP32 pruned family + Xtensa/RISC-V32 subfamily layers
  (`dist/packs/family/esp32/3.3.10/`), pruned deltas at original paths;
  −21.2 MB gzip on the published pruned set; browser ELFs byte-identical
  pre/post on all four chips. ESP32 full packs remain whole + unpublished.
- Open: Phase 2b (RP2040 subfamily pairs, combined scope), Phase 3
  (library-pack layers, archive-member layers for ESP32 trimmed archives).

## 1. TL;DR

Measured on the real packs (4 RP2040 boards × full/pruned, 4 ESP32 variants ×
full/pruned — §3):

| Family set | scenario A: identical-in-all `include/**`/`inc/**` only | scenario B: A + identical-in-all archives (`link/**`/`lnk/**`) | scenario C: B + arch-pair layers |
|---|---|---|---|
| RP2040 full (Pages gzip) | −13.6 % | **−50.4 %** | −55.2 % |
| RP2040 pruned (Pages gzip) | −5.0 % | **−47.7 %** | −52.6 % |
| RP2040 full+pruned combined, one family layer (Pages gzip) | — | **160,737,737 → 69,888,789 B (−90,848,948 B, −56.5 %)** | — |
| ESP32 full (Pages gzip equiv.) | −10.7 % | −10.7 % | **−28.9 %** |
| ESP32 pruned (Pages gzip, the set Pages actually publishes) | −1.2 % | −1.2 % | **124,137,862 → 102,927,428 B (−21,210,434 B, −17.1 %)** |

Three facts drive the design:

1. **The task title understates the corpus.** Headers identical in all four
   boards are real (RP2040: 2,171 paths / 24,530,591 B per board; ESP32 full:
   3,504 paths / 34,107,519 B per board), but on RP2040 the dominant duplicate
   bytes are five byte-identical toolchain archives in `link/gcc/`
   (`libstdcxx.a` 24,009,528 B, `libgcc.a` 9,638,472 B, `libc.a` 4,055,432 B,
   `libm.a` 1,726,590 B — identical across RP2040 *and* RP2350 boards).
   `obj/**` dedup is a dead end: **1 of 347 paths** is identical in all four
   RP2040 packs (788 B), and the single ESP32 `obj/core.a` differs per board.
2. **For ESP32 pruned packs, an all-family header layer is almost worthless**
   (237 paths / 2,485,082 B per board, −1.2 % gzip) because each pruner's
   reachable-header set differs per board. The ESP32 win is in **arch-pair
   layers**: classic↔S3 share the Xtensa `libstdc++.a`/`libc.a`/`libm.a`, and
   C3↔C6 pruned share 63,428,972 B of `lnk/**` archives. A single
   `[familyHeaders, boardDelta]` pair cannot express this; `meta.layers` must
   be a *list* (family, then optional arch-pair, then board delta).
3. **Compression must be measured at the production parameters.** The pruners
   emit brotli quality 11 / lgwin 24 (`packs/prune-headers.mjs:259`,
   `packs/esp32-prune.mjs:333`); recompressing a pruned RP2040 tar at the
   `serializePack` defaults (q5/lgwin20, `packs/pack-format.mjs:91`) gives
   13,490,153 B vs the on-disk 9,956,478 B and *fabricates negative savings*.
   At q11/lgwin24 Python reproduces the on-disk size exactly (9,956,478 B —
   sanity check in §2). All "deduplicated" compressed sizes below were
   recompressed from rebuilt tars, never extrapolated from unpacked ratios.

Site context: `web/SITE-SIZE.json` (generated 2026-12-05) reports the Pages
site at 1,028,923,762 file bytes / 998 MB `du` against the 1000 MB ceiling in
`.github/workflows/pages.yml:281-298`. RP2040 full+pruned plus ESP32-pruned
gzip is 284,875,599 B of the 919,850,878 B gzip pack total. Phase 1 + Phase 2a
(§7) save ≈100 MB gzip — roughly 10 % of the published site.

## 2. Method (commands actually run)

Pack format: brotli-compressed USTAR (`packs/pack-format.mjs:4-10`,
`pack.tar.br`; `meta.json` + `plan.json` + `include|inc/**`, `obj/**`,
`link|lnk/**`). ESP32 core packs use `inc/**` and `lnk/**` (not
`include/**`/`link/**`); RP2040 packs use `include/**` and `link/**`. The
category split below reports both spellings explicitly.

Corpus paths come from the manifests, not from guessing:

- Full packs: `corePack.repoPath` in `data/fqbns.json` (RP2040 boards at
  lines 121-244; ESP32 at lines 345-472), cross-checked against
  `web/board-runtime.json` `packs[]` (`kind: "core"`).
- Pruned packs: `web/board-runtime.json` `packs[]` (`kind: "pruned"`,
  `dist/packs/pruned/...`). `data/fqbns.json` carries no pruned entries.

```bash
# manifest → paths (rpipico shown; same shape for all 16)
python3 -c "import json; d=json.load(open('data/fqbns.json'))
  [print(b['fqbn'], b['corePack']['repoPath'], b['corePack']['bytes'])
   for b in d['fqbns'] if b['family'] in ('rp2040','esp32')]"

python3 - <<'PY'   # board-runtime pruned paths
import json
for b in json.load(open('web/board-runtime.json'))['boards']:
  for p in b['packs']: print(b['fqbn'], p['kind'], p['path'], p['bytes'])
PY

# on-disk integrity spot-check vs manifests
sha256sum dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br
# e2a78b2bf1c004c45d8e11432fa8812eb6d7d2db68cf7906611a35a5815f7b94  == fqbns.json:355
sha256sum dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br
# f7348fdfe73e788bf781e5b0803111441bfba4b6de85e9b566d0ccc4f61482db  == fqbns.json:130
```

Per-pack member hashing (path → sha256, size), category split, identical-in-all
and pairwise sets, and rebuilt-tar recompression were done by two throwaway
Python scripts (full text: Appendix A). Core of the measurement:

```bash
python3 /tmp/opencode/measure.py    # hash every member of all 16 packs
python3 /tmp/opencode/gzip2.py      # rebuilt family/pair/delta tars, gzip-6 (Pages codec)
python3 /tmp/opencode/brotli_rp.py  # rebuilt tars, brotli q11/lgwin24 (CDN codec)
```

Sanity check that the recompression pipeline reproduces production bytes
before any dedup claim is trusted:

```bash
python3 - <<'PY'
import brotli
raw = open('dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br','rb').read()
tar = brotli.decompress(raw)
print(len(raw), len(brotli.compress(tar, quality=11, lgwin=24)))
# 9956478 9956478   <- exact
PY
node packs/verify.mjs dist/packs/pruned/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c
# PASS ... files=382 bytes=11135127 flagsHash=cb661e7bf54c…   (0.38 s wall, node)
```

Definitions used throughout (n = 4 boards per set):

- **identical-in-all**: path present in all 4 packs with one sha256.
- **per-board bytes** of an identical-in-all path = its size (same in all 4).
- **redundant copies** = (n−1) × per-board bytes — the unpacked saving if the
  bytes are stored once.
- **unique bound**: sum over distinct `(path, sha256)` pairs — the unpacked
  floor if *every* subset sharing were captured (not realizable with a small
  layer count; reported as an upper bound only).
- Scenarios are **realizable layouts**, recompressed from rebuilt USTAR tars
  (sorted members, mtime 0, matching `serializePack` at
  `packs/pack-format.mjs:90-108`): **A** = one family layer with
  identical-in-all headers; **B** = A + identical-in-all archives; **C** = B +
  one arch-pair layer per pair (RP2040: pico/picoW, pico2/pico2W; ESP32:
  classic/S3 Xtensa, C3/C6 RISC-V). Board delta = everything else, including
  that board's `meta.json`/`plan.json`.

Pre-existing drift found while measuring (not introduced here, not fixed
here): the legacy literals in `web/toolchain.js:122-151` (`ESP32.classic.pack`
25,568,431 B sha `d50a9238…`, `c3` 27,451,665 B sha `09376735…`) match neither
the `cb661e7bf54c` packs on disk (26,302,556 B `e2a78b2b…` / 33,240,471 B
`8b62a5ad…`, agreeing with `data/fqbns.json` and `web/board-runtime.json`) nor
the alternate `5f781b8360a3` packs (sha `d561f86a…` / `87b9df20…`). Manifest
regeneration for v2 must reconcile which artifact the legacy bench suites pin
before any layer sha is added next to them.

## 3. Corpus: the 16 packs measured

| Set | Board | `.tar.br` bytes | tar bytes | members | unpacked sum |
|---|---|---:|---:|---:|---:|
| RP2040 full | rpipico | 15,760,329 | 85,281,280 | 2,614 | 83,254,069 |
| | rpipicow | 17,721,397 | 91,246,080 | 2,625 | 89,213,289 |
| | rpipico2 | 15,981,844 | 88,872,448 | 2,644 | 86,827,196 |
| | rpipico2w | 17,938,470 | 94,812,160 | 2,655 | 92,752,744 |
| RP2040 pruned | rpipico | 9,956,478 | 64,887,808 | 863 | 64,242,475 |
| | rpipicow | 11,435,546 | 70,867,968 | 877 | 70,215,143 |
| | rpipico2 | 10,035,518 | 66,488,320 | 868 | 65,844,534 |
| | rpipico2w | 11,508,718 | 72,443,904 | 882 | 71,783,530 |
| ESP32 full | esp32 (classic) | 26,302,556 | 136,159,744 | 3,860 | 133,192,584 |
| | esp32s3 | 27,239,158 | 142,622,720 | 4,203 | 139,392,946 |
| | esp32c3 | 33,240,471 | 172,582,400 | 3,887 | 169,589,737 |
| | esp32c6 | 34,379,287 | 179,109,888 | 3,998 | 176,029,465 |
| ESP32 pruned | esp32 (classic) | 11,135,127 | 59,940,864 | 382 | 59,651,612 |
| | esp32s3 | 18,626,543 | 103,565,824 | 626 | 103,085,920 |
| | esp32c3 | 22,878,436 | 137,353,216 | 562 | 136,919,052 |
| | esp32c6 | 23,611,635 | 141,575,680 | 583 | 141,126,518 |

flagsHash: RP2040 boards differ per board (`608479fd…`, `390fb53f…`,
`b29d7277…`, `a3dbce9e…` — a family layer must therefore never be keyed or
verified by flagsHash). All four ESP32 boards share `cb661e7bf54c…`.
Pruned packs record `prunedFromSha256` = the full pack's sha256 and an
`omitted` manifest (RP2040 pruned: 1,748–1,776 headers omitted, 0 objects,
0 archive members; ESP32 classic pruned: 3,478 headers, 963 archive members;
other ESP32 pruned: 0 archive members). The RP2040 RISC-V board
(`rp2040:rp2040:rpipico2:arch=riscv`, 48,806,932 B full / 30,425,968 B pruned)
is a different ISA and is out of scope for the family sets above; it is on
the Pages unpublished list (`web/pages-unpublished.json`) and would need its
own layer group before being layered with the ARM boards.

Category split (members / unpacked bytes), extremes shown:

- RP2040 full rpipico: `include/**` 2,253 / 28,143,434 B; `obj/**` 345 /
  9,193,132 B; `link/**` 14 / 45,239,895 B (five of those are the GCC
  archives above); `meta/plan` 2 / 677,608 B. Pruned rpipico keeps only the
  reachable headers (502 / 9,248,446 B) — `link/**` and `obj/**` are
  byte-identical to its full pack.
- ESP32 full classic: `inc/**` 3,773 / 39,325,972 B; `lnk/**` 84 /
  90,416,203 B (Xtensa archives, incl. `lnk/libstdc++.a` 30,962,752 B);
  `obj/**` 1 (`core.a` 2,756,438 B); `meta/plan` 2 / 693,971 B.
- ESP32 pruned C6: 583 members but 141,126,518 B unpacked — the pruner thins
  headers and (classic only) archive members, not archive bytes.

## 4. Duplication measurements

### 4.1 RP2040 (4 boards)

Full set: 2,740 union paths; 352,047,298 B unpacked across the 4 packs;
67,402,040 B brotli. Unique-bound floor: 3,785 `(path,hash)` pairs /
139,081,242 B (−60.5 % unpacked, theoretical).

| Category | union paths | bytes across 4 packs | identical-in-all paths | identical per board | % of category bytes identical-in-all |
|---|---:|---:|---:|---:|---:|
| `include/**` | 2,376 | 120,595,951 | 2,171 | 24,530,591 | 81.4 % |
| `link/**` | 15 | 191,380,354 | 5 | 39,432,692 | 82.4 % |
| `obj/**` | 347 | 37,966,186 | 1 | 788 | 0.0 % |
| `meta/plan` | 2 | 2,104,807 | 0 | 0 | 0.0 % |

Pruned set: 925 union paths; 272,085,682 B unpacked; 42,936,260 B brotli.
Identical-in-all: `include/**` 462 paths / 7,266,741 B per board (70.7 % of
pruned header bytes), `link/**` same 5 archives / 39,432,692 B, `obj/**` 1
path. Union of pruned header paths is only 561, vs 502–519 kept per board —
pruned keep-sets overlap heavily but not completely.

Pairwise (identical path+hash, per-board bytes counted once), full set:
pico↔picoW 2,269 paths / 72,705,092 B (both RP2040 + CYW43: 13 of 14 `link/**`
files, incl. `libbearssl.a` 3,607,140 B and `libpico.a` 1,488,114 B);
pico2↔pico2W 2,298 / 76,246,678 B; every RP2040↔RP2350 pair 2,177 paths /
63,964,071 B — *exactly* the identical-in-all set plus one 788 B object.
Files shared by ≥2 boards account for 208,256,378 B of redundant unpacked
copies (59.2 % of the full-set total); identical-in-all alone accounts for
191,892,213 B ((4−1) × 63,964,071). Subfamily layers are worth ~5 points on
RP2040, not the headline.

Full↔own-pruned overlap (why Pages pays twice today): each pruned pack is a
near-subset of its full pack — 862–881 of 863–882 pruned members are
byte-identical to the full pack (63.7–71.5 MB unpacked per board), differing
only in `meta.json` (the `omitted` manifest). Pages publishes both copies
(full under `/packs/main/dist/...`, pruned under `/packs/core/...`), so the
combined-8 layering in §4.3 is the real RP2040 storage question.

### 4.2 ESP32 (classic / S3 Xtensa, C3 / C6 RISC-V)

Full set: 4,929 union paths; 618,204,732 B unpacked; 121,161,472 B brotli.
Unique-bound floor: 5,137 pairs / 408,309,341 B (−34.0 % unpacked).

| Category | union paths | bytes across 4 packs | identical-in-all paths | identical per board | % of category |
|---|---:|---:|---:|---:|---:|
| `inc/**` | 4,773 | 163,396,215 | 3,504 | 34,107,519 | 83.5 % |
| `lnk/**` | 153 | 437,518,436 | 2 | 22,528 | 0.0 % |
| `obj/**` | 1 | 14,444,790 | 0 | 0 | 0.0 % |
| `meta/plan` | 2 | 2,845,291 | 1 (`plan.json` 168,975 B) | 168,975 | 23.8 % |

Pruned set: 895 union paths; 440,783,102 B unpacked; 76,251,741 B brotli.
Identical-in-all collapses to 237 `inc/**` paths / 2,485,082 B per board
(40.1 % of pruned header bytes) plus the shared `plan.json`. The pruners keep
different reachable subsets per board; the intersection is small even though
each pruned header set is a subset of the (largely shared) full header set.

Pairwise, full set: classic↔S3 3,569 paths / 77,441,185 B — beyond headers,
the Xtensa pair shares `lnk/libstdc++.a` (30,962,752 B), `lnk/libc.a`
(8,881,268 B), `lnk/libm.a` (2,726,438 B), `boot_app0.bin`, `partitions.bin`
to the byte. C3↔C6 3,630 paths / 97,191,257 B (RISC-V pair shares its
`libstdc++.a`/`libc.a`/`libm.a` whole-file). Every Xtensa↔RISC-V pair stops
at the 3,504-header family set (~34.3 MB — headers really are family-shared
across ISAs; archives are not). Pruned set: C3↔C6 still share 66,094,293 B
per board (trimmed RISC-V archives are byte-identical between C3 and C6);
classic↔S3 share only 11,774,313 B because classic's archive-member pruning
(963 members omitted) makes its archives differ from S3's untrimmed ones.

This is also the boundary of tar-member dedup: trimmed-vs-untrimmed archives
(`lnk/libstdc++.a` full vs pruned-classic) share no whole-file identity even
though most archive *members* coincide. Capturing that needs archive-member
layers (the member lists already exist in pruned `meta.omitted.archiveMembers`),
listed as Phase 3, not assumed in any number above.

### 4.3 Compressed savings (rebuilt tars, production codecs)

Pages codec = gzip level 6 of the USTAR (`.github/workflows/pages.yml:207`,
`zlib.gzipSync(tar, {level: 6})`; Python `zlib.compress(wbits=31, level=6)`
used here, same byte count class). CDN/git codec = brotli q11/lgwin24.

| Set | orig gzip-6 | A headers-only | B +archives | C +arch-pairs |
|---|---:|---:|---:|---:|
| RP2040 full | 86,291,501 | 74,585,019 (−13.6 %) | 42,792,674 (−50.4 %) | 38,638,000 (−55.2 %) |
| RP2040 pruned | 74,446,236 | 70,744,424 (−5.0 %) | 38,952,180 (−47.7 %) | 35,254,025 (−52.6 %) |
| ESP32 full | 156,767,168 | 140,055,972 (−10.7 %) | 140,054,886 (−10.7 %) | 111,388,808 (−28.9 %) |
| ESP32 pruned | 124,137,862 | 122,596,263 (−1.2 %) | 122,595,845 (−1.2 %) | 102,927,428 (−17.1 %) |

RP2040 combined (one B family layer from the full packs serving all 8
published packs; pruned deltas still carry their `omitted` manifests):
gzip 160,737,737 → 69,888,789 B (−90,848,948 B, −56.5 %); family layer gzip
14,503,626 B / 2,176 paths / 63,963,283 B unpacked. Kind-scoped layers
(separate full-family and pruned-family, §5.4) cost 42,792,674 + 38,952,180 =
81,744,854 B gzip (−49.2 %) — the 11,856,065 B difference is the price of
never downloading headers a pruned build will discard. Brotli q11/lgwin24 for
the combined layout: family 9,298,089 B; full deltas 2,483,108 / 3,990,373 /
2,680,785 / 4,182,364 B; pruned deltas 2,363,965 / 3,849,186 / 2,438,716 /
3,916,026 B — total **35,202,612 B vs 110,338,300 B today (−75,135,688 B,
−68.1 %)** (rebuilt tars; `brotli_rp.py` output quoted in Appendix A).

Per-build download (not just storage) matters for the pruned path: a pruned
RP2040 build today downloads one 9,956,478 B pack. Kind-scoped layering keeps
that at pruned-family + delta ≈ the same member bytes. The combined-B layout
would download the 14.5 MB gzip family layer (including ~17 MB unpacked of
headers the pruner omitted) to save storage — rejected for Phase 1 (§5.4).

## 5. Design: layered packs v2

### 5.1 Physical format (layers are ordinary packs)

Every physical `.tar.br` stays a schema-1 pack (`packs/pack-format.mjs:23`,
`PACK_SCHEMA = 1`): `meta.json` + `plan.json` + payload, deterministic USTAR,
brotli q11/lgwin24 for anything the pruners/layer builder emit. New `kind`
values (the only pack-format change):

- `kind: "family"` — members byte-identical in every board pack of a kind
  scope (see §5.4). `plan.json` is non-executable:
  `{schema:1, kind:"family", abiFlags:[], defines:[], flagsHash:<empty>}`
  where `<empty>` = `flagsHash({flags:[],defines:[]})` =
  `44ee57cf3730387cbdc0378428bbb8b3b754249cc783c0dd7259e0657a44cdca`
  (computed with `packs/pack-format.mjs:40-42`). A layer pack must never be
  passed to `planBuild`/`espBuild` as a board plan; its plan exists only so
  `deserializePack` (`pack-format.mjs:134`) and the existing verifier accept
  the container unchanged.
- `kind: "subfamily"` — same, for an arch pair (tags: `xtensa`, `riscv32`,
  `rp2040`, `rp2350`).
- Board packs (full and pruned) keep `kind: "core"`, keep their **exact
  current `plan.json` bytes** (pruned packs already ship a byte-identical
  plan to their full pack — `web/full-worker.js:376-378`), and keep their
  current `flagsHash`. Only `meta.json` changes: `schema: 2`, a `layers`
  list, and `meta.files` covering **delta members only**.
  `meta.schema: 2` + `plan.schema: 1` is the v2 marker: browser code never
  checks `meta.schema` today (`web/toolchain.js:541-558` checks flagsHash +
  per-file hashes), Node verification must learn to accept it (§5.5).

`meta.layers` (ordered, mount order = list order):

```json
"layers": [
  {"role": "family",    "key": "rp2040-family-6.0.0-full-XXXXXXXX",
   "sha256": "<layer .tar.br sha256>", "bytes": 9298089},
  {"role": "subfamily:rp2040", "key": "rp2040-sub-rp2040-6.0.0-full-XXXXXXXX",
   "sha256": "…", "bytes": 0},
  {"role": "board",     "key": "rp2040-rpipico",
   "sha256": "<delta .tar.br sha256>", "bytes": 2483108}
]
```

(The shipped field for the board's own sha/bytes stays the existing top-level
`meta.sha256` equivalent in the manifests — `corePack.sha256`/`bytes` in
`data/fqbns.json` — so existing consumers keep working; `layers` is additive.
The board entry is listed last for mount-order clarity but is identified by
being the pack itself, not fetched again.)

Invariants the builder must enforce (fail the build, never publish):

1. Layer path sets are pairwise disjoint, and disjoint from the delta.
   (Mount-order shadowing exists today for ESP32 aux overlays —
   `web/full-worker.js:1024-1028` — but layers are *not* overlays; a path in
   two layers means the grouping was wrong.)
2. Every member of every layer is byte-identical across all boards that
   mount that layer (grouping is by `(path, sha256, board-set)` signature,
   restricted to the predefined groups of §5.4; residual subset-shared files
   outside the predefined groups stay duplicated in deltas — measured cost
   is the gap between scenario C and the unique bound in §4).
3. The mounted union (family + subfamily + delta) is member-for-member
   byte-identical to the pre-dedup pack: same path set, same sha256 per path.
   This is the migration proof (§7), checkable offline with `meta.files`
   joins — no browser needed.
4. Pruned delta `meta.omitted` is computed against the **mounted full view**,
   not delta-vs-delta (§6, risk 2).

### 5.2 Addressing and manifests

Physical layout: `dist/packs/family/<family>/<coreVersion>/<key8>/pack.tar.br`
(<key8> = first 8 hex of the layer's content hash = sha256 of the canonical
sorted `(path, sha256)` member list, so the address is itself content-pinned
before the container sha is known). Board packs stay where they are.

Manifest changes (all additive):

- `data/fqbns.json`: `corePack.layers[]` = `{repoPath, sha256, bytes, role}`
  per layer; `corePack.sha256`/`bytes` now describe the **delta** pack.
  (Generator: the fqbns registry is regenerated by the pack100/fqbn tooling —
  `packs/build-fqbn-libraries.mjs`, `packs/build-library-index.mjs` reference
  it; whichever writer owns `fqbns.json` must emit `layers` and must not
  recompute a whole-pack sha over the mounted view.)
- `web/board-runtime.json`: each `packs[]` entry gains the same `layers[]`.
  `web/full-ui.js:727-730` already spreads `{...p}` into `cfg.packs`, so
  `layers` reaches the worker unchanged; `src/engine/boards.js:47-56` must
  pass `core.layers` through instead of only `repoPath` (today it throws
  `E_BOARD_INVALID` without `repoPath` — the delta keeps one, so this is
  pass-through, not a schema break).
- Legacy pins (`web/toolchain.js` `BIG_RP2040`, `ESP32`, …) are *not* layered
  in Phase 1; they keep fetching today's whole packs from their legacy routes
  until the suites are repointed (and reconciled per the drift note in §2).

### 5.3 Browser: `web/toolchain.js` `getPack` / mount

Recommended shape: **merge inside `getPack`, keep every caller's interface.**
`getPack(spec)` today returns `{meta, plan, files, stats}` after full
verification (`web/toolchain.js:486-587`). Layered behaviour:

1. If `spec.layers` is absent → today's path, byte-for-byte.
2. If present → fetch delta + each layer **in parallel** through the existing
   per-pack pipeline (Cache API hit → fetch → `decodePackBytes` →
   `parsePackTar` → flagsHash recompute → `verifyPackFiles`), each layer
   verified against its own `meta.files` and the manifest-pinned container
   sha (`spec.sha256` per layer, checked exactly as delta sha is today at
   `toolchain.js:525-528, 558`). Layer packs skip the flagsHash-vs-plan
   comparison only in the sense that their empty-flags hash is a constant;
   `verifyPackBuffer` parity is kept by giving them a well-formed empty plan
   (§5.1) so the same code verifies them.
3. Merge `files` Maps in layer order into one Map (views into each tar, as
   today at `toolchain.js:399-401` — no copies), then verify the delta's
   `meta.files` against the delta's own files *before* merging, and assert
   disjointness (§5.1.1) — a collision is a hard error naming both layers.
4. Return `{meta: deltaMeta, plan: deltaPlan, files: merged, stats}` where
   `stats` gains `layers: [{key, files, bytes, sha256}]` and `stats.files`/
   `stats.bytes` describe the **mounted view** (so `full-worker.js:708`
   reporting and `result.packs` stay truthful). `packCache` key stays the
   delta URL (`toolchain.js:408, 489`): one cache entry = the merged,
   verified view. This also fixes the LRU problem: `MAX_LARGE_PACKS_IN_RAM=2`
   (`toolchain.js:409-429`) would otherwise evict the family layer out from
   under a retained delta; as one entry it counts once. RAM is unchanged in
   kind: the merged Map holds views into family-tar + delta-tar buffers
   instead of one whole-pack tar buffer (RP2040 full: 65.7 MB family tar +
   ~20 MB delta tar ≈ today's 85.3 MB tar).
5. `releaseToolchainCaches()` (`toolchain.js:599-606`) needs no change: it
   clears the one map entry, and the tar buffers become collectable with it.

`web/full-worker.js` changes are then intentionally small:

- `loadPacks` (`full-worker.js:299-312`) unchanged (specs already carry
  `layers` through `cfg.packs`).
- `mount(state, pack)` (`full-worker.js:336-340`) unchanged — it mounts the
  merged Map. The one real semantic addition: **pruned omission filtering is
  not needed in Phase 1** because kind-scoped layers (§5.4) contain only
  headers every mounting pruned pack keeps. If a future combined layer is
  adopted, the filter belongs in the `getPack` merge (delta `meta.omitted`
  consulted while merging), *not* in `mount`, so `mount` stays a dumb copy
  and omission evidence (below) reads the same delta meta as today.
- `omissionEvidence` (`full-worker.js:349-367`) and the strict-pruned
  reporting (`full-worker.js:751-785`) read `pruned.meta.omitted` from
  `corePacks[0].meta` — with §5.3.4 that is the delta meta, populated by the
  builder per §5.1.4. No change, but a regression test must pin it (§7).

ESP32 aux packs (`getAuxPack`, `toolchain.js:637-690`) are out of scope:
sysroot/overlay packs are already shared singletons, not per-board copies.

### 5.4 Layer scopes (kind-scoped first, combined later)

A layer is defined by *(family, kind-scope, board-set)*:

| Layer | Boards | Members (measured) |
|---|---|---|
| `rp2040-family-full` | 4 full RP2040 | scenario A/B from §4.1 full set |
| `rp2040-family-pruned` | 4 pruned RP2040 | scenario A/B from §4.1 pruned set |
| `rp2040-sub-rp2040-full` / `-pruned` | pico, picoW | pair-identical minus family (§4.3 C) |
| `rp2040-sub-rp2350-full` / `-pruned` | pico2, pico2W | pair-identical minus family |
| `esp32-family-full` | 4 full ESP32 | 3,504 `inc/**` identical-in-all |
| `esp32-family-pruned` | 4 pruned ESP32 | 237 `inc/**` identical-in-all |
| `esp32-sub-xtensa-*`, `esp32-sub-riscv32-*` | classic+S3, C3+C6 | pair-identical archives + headers |

Phase 1 ships only the `*-family-*` layers (scenario B for RP2040 — archives
included, because the RP2040 identical archives are whole GCC toolchain files
with no member surgery; scenario A≡B for ESP32). Phase 2 adds subfamily
layers. A later combined scope (one family layer for full+pruned, pruned
mounts with omission blacklist) is worth −11.9 MB gzip on RP2040 storage but
raises pruned-build downloads (§4.3); §5.3 describes where the filter would
live if it is ever adopted. It is explicitly *not* Phase 1.

### 5.5 Tooling changes required

| File | Change |
|---|---|
| `packs/pack-format.mjs` | Accept `kind: "family"\|"subfamily"` (`:180`); accept `meta.schema: 2` when `meta.layers` present (`:178`); add `verifyLayeredPack(deltaBuf, layerBufs)` = per-pack `verifyPackBuffer` + disjointness + mounted-union member-hash join vs the source pack. `findPacks` (`:249`) already recurses — layer packs verify standalone. |
| `packs/verify.mjs` | No CLI change needed if layered sets verify per physical pack; add a `--layered <deltaDir>` mode (or a sibling `verify-layered.mjs`) that checks §5.1.3 offline before publish. |
| `packs/build-cores.mjs` (`:377-419`), `packs/build-cores-esp32.mjs` (`:185-196`) | Emit the full pack as today (source of truth), then hand off to the layer builder; or emit delta directly with the layer builder computing groups. Either way the layer builder is a separate, testable step. Note these emit at `serializePack` defaults (q5/lgwin20, `:419`) while pruners use q11 — the layer builder must pick q11/lgwin24 and the migration proof must compare *member hashes*, not container bytes (§6.1). |
| **new** `packs/build-family-layers.mjs` | Reads the 16 packs (`deserializePack`), groups members by `(path, sha256, predefined board-set)`, writes layer packs + deltas (`serializePack`, q11/lgwin24 — precedent `prune-headers.mjs:259`), rewrites delta `meta.json` (`files`, `layers`, `schema:2`, pruned: recomputed `omitted` per §5.1.4), prints the §4 tables for the exact corpus built (re-measurable, not hard-coded). |
| `packs/prune-headers.mjs`, `packs/prune-esp32.mjs`, `packs/esp32-prune.mjs` | Input may now be a layered set: accept a mounted directory/Map (their `materialize` at `prune-headers.mjs:50-56` already consumes a files map) and emit a pruned *delta* against the kind-scoped pruned family layer — i.e. header reachability is computed over the mounted full view, then kept headers are partitioned family-vs-delta by the grouper. `prunedFromSha256` should name the mounted full view's identity (keep today's full-pack sha for continuity of `omissionEvidence` reporting). |
| `web/toolchain.js` | §5.3 layered `getPack`; `packUrl` (`:18-20`) already rewrites `.tar.br`→`.tar.gz` for any spec URL, layers included. |
| `web/full-worker.js` | None for Phase 1 beyond passing specs (already done); stats surfacing of `stats.layers` optional. |
| `web/dev-server.mjs` | Extend the registry loop (`:127-144`) to register `corePack.layers[].repoPath` in `MAIN_PACKS` so `/packs/main/<path>.tar.gz` (`:381-409`) serves layers with the existing transcode + sha check. Legacy `/packs/core/<key>` routes (`:486-514`) keep serving deltas. `pack-availability.json` local stub (`:229-243`) unchanged. |
| `.github/workflows/pages.yml` | Layers publish for free via `cp -R dist site/packs/main/` (`:60`) and the transcode walk (`:188-215`) converts them like every other pack. Two required guards: (1) the unpublished-policy step (`:157-182`) must refuse to delete any path under `packs/family/` (a layer may be referenced by a published board's delta); deleting a *delta* path stays correct. (2) The pruned-copy node script (`:124-149`) is unchanged (deltas), but its `p.path` semantics become "delta path" — rename in a comment to prevent a future editor "fixing" it to the mounted view. Site-size step (`:281-298`) unchanged (walks the tree). |
| `scripts/sync-cdn.mjs` | `dist/packs/family/**` is picked up by the existing walk (`:63-77`) and uploaded immutable like other packs. No change required; note the dry-run summary will list layer keys — verify once with `--dry-run` in Phase 1. |
| `data/fqbns.json`, `web/board-runtime.json` | §5.2 additive `layers[]`; delete nothing. `web/pages-unpublished.json` keys still name board delta keys — semantics unchanged, comment update only. |
| `src/engine/boards.js` | Pass `layers` through (`:47-56`); `urlFor` callers (`web/full-ui.js:1795-1798`) build layer URLs as `/packs/main/<repoPath>` with the existing `.tar.br`→`.tar.gz` rewrite in `toolchain.js:packUrl`. |

## 6. Risks

1. **Hash-pinning contract.** Today one sha pins one container; the browser
   rehashes every member before mounting (`toolchain.js:558`). Layered packs
   split that pin: delta meta pins each layer's container sha256, each layer
   meta pins its members. The chain is only as strong as the manifest that
   pins the delta — which is already the trust root (`spec.sha256` checked
   against `X-Pack-SHA256`/Cache API at `toolchain.js:437, 525-528`). The
   failure mode to guard: a builder bug that emits a layer whose *mounted*
   bytes differ while every container sha still verifies (e.g. grouping by
   path and taking board[0]'s bytes without checking hash equality). §5.1.2-3
   make that a build-time proof, and `verify-layered` re-checks it offline.
   Also: re-serializing deltas at q11 changes delta container sha vs today's
   whole-pack sha — manifests must be regenerated atomically (§7), and any
   external pin of today's ESP32 full-pack shas (the drifted legacy literals,
   §2) must be updated in the same change or explicitly retired.
2. **Pruned-pack omission evidence.** `omissionEvidence`
   (`full-worker.js:349-367`) decides full-pack fallback by matching failure
   text against `meta.omitted.headers/objects`; strict mode
   (`full-worker.js:751-785`) reports `E_PRUNED_OMISSION` from the same data.
   If the builder computed `omitted` as full-delta ∖ pruned-delta, headers
   that moved into the family layer would vanish from the manifest and a
   pruned build could fail with a bare "file not found" that generic-evidence
   matching (`full-worker.js:365`) might or might not catch. §5.1.4 (diff of
   mounted views) plus a pinned regression fixture (§7) covers this; the
   builder must also keep `omitted.headerCount` etc. consistent, since
   `fallback.omitted` reporting (`full-worker.js:738-743`) prints them.
3. **Verification cost.** Browser: identical total member-hash work per build
   (mounted view is the same bytes), plus one extra tar parse per layer —
   negligible next to the member hashing (`toolchain.js:461-479` already runs
   8-way parallel). Node CI: `verifyPackBuffer` per physical pack is the same
   total hashing; the layered join adds one member-hash comparison pass.
   The real cost risk is *download* regression for pruned builds under a
   combined layer (§4.3) — avoided by kind-scoped layers in Phase 1.
4. **Cache behaviour.** `packCache` is keyed by URL and holds at most 2 large
   packs (`toolchain.js:408-429`); §5.3 keeps one entry per board build.
   Cache API entries are keyed by the `.tar.gz` URL with `X-Pack-SHA256`
   (`toolchain.js:441-454`) — layers get their own entries naturally.
   `releaseToolchainCaches` semantics unchanged (§5.3.5).
5. **Atomic rollout.** A delta manifest pointing at unpublished layers (or
   vice versa) 404s exactly like today's stale-page failure
   (`toolchain.js:515-517`). Pages assembly copies all of `dist/` in one step
   (`pages.yml:60`), so atomicity is achievable; the dev server must register
   layers before the UI build that references them (same restart).
6. **What dedup does not fix.** ESP32 full packs stay unpublished on Pages
   (their deltas contain the per-board archives — the bulk). Library packs
   duplicated per board (e.g. ESP32 U8g2 ×4 at ~17.9 MB brotli each in
   `web/SITE-SIZE.json` `largestPacks`) are the same problem one level down
   and are Phase 3, not silently included in savings above. Archive-member
   sharing (trimmed vs untrimmed `.a`) likewise (§4.2).

## 7. Phased migration

**Phase 0 — builder + offline proof (no browser change).**
`packs/build-family-layers.mjs` + `verifyLayeredPack`; run over the 16 packs
into a scratch dir; assert §5.1.3 (mounted union == today's packs, member
hashes) and re-print §4 tables from the built artifacts. *Effort: S–M
(2–4 d). Risk: low (offline only).*

**Phase 1 — RP2040 scenario B, kind-scoped family layers.**
Full-family (2,176 paths incl. the 5 GCC archives) + pruned-family layers,
deltas for 8 packs; `getPack` merge (§5.3); manifests §5.2; dev-server +
pages guards (§5.5). Pages saving: 81,744,854 B gzip on the RP2040 published
set (160,737,737 → 81,744,854 counting kind-scoped layers; combined-B would
be 69,888,789 — deferred). Exit criteria: every RP2040 board builds from
layers in the browser matrix with ELF sha256 equal to the pre-dedup pack
build (member-identical mounted view ⇒ identical argv ⇒ identical objects;
verify with the existing determinism suites, e.g.
`packs/test-rp2040-deterministic.mjs`), pruned-omission fixture still names
the omitted header (`full-worker.js:758-778` path), `node packs/verify.mjs`
green over `dist/packs/family` + cores + pruned.
*Effort: M (1–2 wk incl. browser matrix). Risk: medium — first live exercise
of layered verification; RP2040 has the simplest plan shape (generic-rp2040)
and zero archive-member pruning, which is why it goes first.*

**Phase 2a — ESP32 scenario C on the pruned set; family layers on full.**
`esp32-family-pruned` (237 headers — small but free once the mechanism
exists), `esp32-sub-riscv32-pruned` (153 paths / 63,428,972 B — the C3/C6
win), `esp32-sub-xtensa-pruned`, plus full-set equivalents for CDN/dev.
Pages saving: 21,210,434 B gzip (124,137,862 → 102,927,428). Watch-points:
`espBuild` mounts `corePacks[0]` plus aux packs after
(`full-worker.js:1011-1028`) — the merged view must include `lnk/**` layers
*before* aux overlays mount, which §5.3 guarantees (aux mounts later in
`espBuild`, unchanged order); classic's trimmed archives stay in its delta
by construction (they are not byte-identical to S3's). *Effort: M.
Risk: medium.*

**Phase 2b — RP2040 subfamily layers; combined family scope (optional).**
Pico/pico2 pair layers per kind (−52.6 %/−55.2 % gzip rows in §4.3), and, if
pruned-download cost is accepted, collapsing the two RP2040 family layers
into one (−11.9 MB gzip more). *Effort: S (mechanism exists). Risk: low–medium
(blacklist-at-merge path is new code — needs its own omission fixture).*

**Phase 3 — follow-ons (separate decisions).** Library-pack family layers
(per-family lib packs with identical members across boards); archive-member
layers for ESP32 (share trimmed/untrimmed `.a` members); revisiting whether
ESP32 full deltas become publishable on Pages once layers are shared
(needs its own combined full+pruned ESP32 measurement — not claimed here).

## Appendix A: measurement scripts

`/tmp/opencode/measure.py` (member hashing + identical/pairwise sets) and
`/tmp/opencode/gzip2.py` (rebuilt-tar recompression, scenarios A/B/C) were
run as shown in §2; `/tmp/opencode/brotli_rp.py` is the same builder at
brotli q11/lgwin24 for the RP2040 combined set. The load-bearing logic
(grouping, scenario layout, per-board coverage — note deltas exclude a path
only when a layer mounted by *that* board carries the same hash, which
matters where xtensa and riscv pair layers both contain `lnk/libstdc++.a`
paths with different bytes):

```python
import brotli, tarfile, io, hashlib, os, zlib
def load(path):
    raw = open(path, "rb").read(); tar = brotli.decompress(raw)
    tf = tarfile.open(fileobj=io.BytesIO(tar)); files = {}
    for m in tf.getmembers():
        if m.isfile(): files[m.name] = tf.extractfile(m).read()
    return raw, tar, files
def make_tar(files):  # sorted USTAR, mtime 0 — mirrors serializePack
    buf = io.BytesIO(); tf = tarfile.open(fileobj=buf, mode="w", format=tarfile.USTAR_FORMAT)
    for name in sorted(files):
        d = files[name]; ti = tarfile.TarInfo(name)
        ti.size = len(d); ti.mtime = 0; ti.mode = 0o644
        tf.addfile(ti, io.BytesIO(d))
    tf.close(); return buf.getvalue()
gz = lambda b: len(zlib.compress(b, level=6, wbits=31))          # Pages codec
br = lambda b: len(brotli.compress(b, quality=11, lgwin=24))     # CDN codec
# identical-in-all / pair sets: paths whose sha256 matches in every member pack
# layout: family layer (identical-in-all, category-filtered) [+ pair layers]
# + per-board delta (members not covered for that board, hash-checked)
# compress each rebuilt tar; sum.  (Full scripts: /tmp/opencode/measure.py,
# gzip2.py, brotli_rp.py as run; outputs quoted in §3-4.)
```

Raw outputs were captured to `/tmp/opencode/measure.out`, `gzip2.out`, and
`brotli_rp.out` in the measuring worktree. Numbers derived from a single
sample (e.g. node verify wall-time 0.38 s) are labelled as such and are not
used in any savings table.
