# AVR library tiers (decision D5) — prototype status

D5 order: **catalog (prebuilt pack) → GitHub-SHA (in-page) → zip upload (in-page)**.
Only tier 1 is implemented in this worktree. Tiers 2 and 3 are **named stubs**: the resolver
throws an explicit error rather than guessing URLs, sources or flags. There is **no runtime
compile server**; tier 2/3 work, if implemented, must happen in the page.

## Tier 1 — catalog pack: IMPLEMENTED (`VERIFIED-LOCAL`)

Evidence:

- `packs/build-libs-avr.mjs` builds 5 real GCC-built library packs (no source edits):
  EEPROM 2.0, HID 1.0, SoftwareSerial 1.0, SPI 1.0, Wire 1.0.
- `packs/build-catalog-avr.mjs` produces `dist/packs/catalog.json` (schema 1) with pinned
  version, `arch:["avr"]`, `depends`, `packs.avr:{path,bytes,sha256}`, `verified:{avr:false}`,
  `license`, and the Uno core `flagsHash c258fcb9…`.
- `packs/test-catalog.mjs` → **41/41 PASS** (pack sha256/bytes, flagsHash parity, no
  `verified:true` without an L2 report, named skip path).
- `packs/library-resolve.mjs` + `packs/test-library-resolve.mjs` → **14/14 PASS**:
  `Name@version`, one version per name, arch filter, `depends` BFS with cycle detection,
  pack path/bytes/sha256/flagsHash checks, named errors for all failures.
- `eval/m0/avr/libs.json`: all five packs consumed at L1 with 0 strong unresolved, Δ RAM 0.

`verified.avr` stays **false** for every row and every board `ready` stays **false**: no
engine/L2 report exists. A library pack linking at L1 is not evidence of L2.

## Tier 2 — `github:owner/repo@<sha>`: NAMED STUB (`UNVERIFIED`)

Input format in `library.txt`: `github:owner/repo@<40-char commit SHA>`. The manifest must
be rewritten to the immutable SHA, never a moving branch/tag, so builds are reproducible.

The resolver currently throws:
`library tier not implemented: github:owner/repo@<sha> (GitHub-SHA tier is a named stub)`.

Questions that must be answered by the frontend lane before this tier can be claimed:

1. Who resolves a non-SHA ref to a commit SHA, and when? Plan §6.4 says "resolved once and
   rewritten to the commit SHA", but the runtime has no server. Is the client allowed to
   call `api.github.com` (CORS + unauthenticated rate limits)? If not, the user must supply
   the full SHA and no resolution is performed at all.
2. Which URL fetches sources in-page: `codeload.github.com/.../tar.gz/<sha>` or
   `raw.githubusercontent.com` per file? Are those reachable from the app origin and
   compatible with the CSP? What is the integrity hash?
3. How is the zip/tar layout detected — `src/**` (modern) vs legacy `utility/` — and how are
   `library.properties`, `architectures=` and `depends=` parsed before compile?
4. How are in-page compiled objects cached: `sha256(source) + argv` (plan §6.5) with the
   same `flagsHash` as the core pack? What happens when clang cannot compile a GCC-ism?
5. What is the user-facing error when the fetch fails offline, and how is "previous ELF
   discarded" enforced (plan §3.2)?

No implementation, no URL is assumed, and no fake pack is emitted. D5 forbids a request-time
compiler server; any solution must be browser-only.

## Tier 3 — `zip:sha256:<hash>`: NAMED STUB (`UNVERIFIED`)

Input format: `zip:sha256:<sha256 of the uploaded zip>`. The user drops a local zip; the
client must verify its sha256 before use. The resolver currently throws:
`library tier not implemented: zip:sha256:… (zip-upload tier is a named stub)`.

Open questions: which in-page unzip implementation (no server, no Node APIs); how the zip
root is mapped to `src/**`/`utility/**`; how `library.properties` and `depends` are read;
whether objects are compiled in-page or rejected with a named "library not verifiable"
message; and how the zip is cached offline (plan §6.5). No support is claimed.

## Invariants for all tiers

- One version per library name per project; resolved version/SHA is written back.
- `architectures` filter; `*` passes; mismatch is a named error, never a silent skip.
- Library source is consumed **unmodified**; failures are reported, never patched or
  silenced with `-w` (plan §3.9).
- `flagsHash` parity with the core pack is checked before linking; mismatch is stop-the-line.
- `verified:true` requires an actual L2 report (`verdict:"pass"`, `level:"L2"`). None exists
  for AVR; all rows stay false.
- No `src/compile` file was edited by this lane — that code belongs to the frontend lane.
