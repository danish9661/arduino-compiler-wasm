# GitHub-SHA library tier (D5 tier 2) — measured implementation

Worktree `m0/lib-github-r1`. Status: **resolver implemented and browser-measured**;
**no L2 claim, no `ready` flag, no library/core source edits, no runtime server**.
Tier 3 (`zip:`) belongs to the other lane and is untouched except for a named
"resolver unavailable" error in the shared graph adapter.

## What changed

| File | Purpose |
|---|---|
| `src/compile/library-github.ts` | Browser-only resolver. Valid TypeScript **and** valid ESM JS (JSDoc-typed; served to Chrome as `application/javascript`). |
| `src/compile/library-github.manifest.json` | Published immutable pins: 3 real GitHub commits, per-file sha256 + canonical tree sha256. |
| `test/fixtures/github/…` | Byte-exact copies of the pinned sources for offline Node tests. |
| `packs/author-github-pins.mjs` | Authoring-only: API ref → SHA, API tree listing, raw fetch, hash publication. |
| `packs/test-library-github.mjs` | Node-runnable tests (39 cases) with offline fixtures. |
| `packs/test-library-github-browser.mjs`, `test/github-tier-browser.html` | Real Chrome/Playwright browser test; static test server only. |
| `packs/test-library-github-contract.mjs` | Integration proof against read-only MAIN catalog/local-store resolver (9 cases). |
| `packs/github-tier-{node,browser,contract,authoring}-report.json` | Raw measured reports. |

## Endpoint CORS research (measured, not assumed)

Browser: `/usr/bin/google-chrome` 154.0.8037.97, Playwright-core, origin
`http://127.0.0.1:<random port>`. Exact evidence:
`packs/github-tier-browser-report.json` → `endpoints`, `corsConsoleEvidence`.

| Endpoint | Result from browser | Header measured outside JS |
|---|---|---|
| `https://raw.githubusercontent.com/<owner>/<repo>/<sha>/library.properties` | **200, fetch succeeds** (363 bytes) | curl: `access-control-allow-origin: *` |
| `https://api.github.com/repos/<owner>/<repo>/tarball/<sha>` | **BLOCKED**. 302 → `https://codeload.github.com/<owner>/<repo>/legacy.tar.gz/<sha>`; final response has ACAO for `render.githubusercontent.com` only | curl: API 302 has `ACAO: *`, codeload 200 has `ACAO: https://render.githubusercontent.com` |
| `https://codeload.github.com/<owner>/<repo>/tar.gz/<sha>` | **BLOCKED** | same wrong ACAO value |
| `https://api.github.com/repos/<owner>/<repo>/commits/master` | **200** (authoring only) | curl/browser: `ACAO: *`, `x-ratelimit-limit: 60` (30 remaining at measurement) |
| `https://api.github.com/repos/<owner>/<repo>/git/trees/<sha>?recursive=1` | **200** (authoring only) | `ACAO: *`; `truncated:false` checked before publishing |

Chrome's exact reason (recorded verbatim in the JSON report):

> Access to fetch at 'https://codeload.github.com/adafruit/Adafruit_SSD1306/legacy.tar.gz/67dee7c809a9b1442362f1ba331cf4105e222526'
> (redirected from 'https://api.github.com/repos/adafruit/Adafruit_SSD1306/tarball/67dee7c809a9b1442362f1ba331cf4105e222526')
> from origin 'http://127.0.0.1:…' has been blocked by CORS policy:
> The 'Access-Control-Allow-Origin' header has a value 'https://render.githubusercontent.com'
> that is not equal to the supplied origin.

Note: `Access-Control-Allow-Origin` is **not** a CORS-safelisted response header,
so `Response.headers.get()` returns `null` in JS even when the server sent `*`.
The header values above were measured with `curl -I` and Chrome's own CORS
console; the browser's successful/failed fetch is the authoritative result.

**Working endpoint = `raw.githubusercontent.com` only.** The resolver never
calls the tarball endpoint, never untars, never uses an API token, and has no
fallback. API calls exist only in the authoring script to convert a moving ref
to an immutable SHA once and to enumerate the file list.

## Real pinned libraries (GitHub API → SHA, raw → bytes)

Resolved from `master` via `GET /repos/<owner>/<repo>/commits/master` at authoring
time; the manifest stores only the full 40-char SHA. No branch/tag is accepted by
the build path (`GITHUB_REF_NOT_PINNED`).

| Library | Manifest SHA | Exact raw URL (first file) | Files | Bytes | Canonical tree sha256 |
|---|---|---|---:|---:|---|
| Adafruit SSD1306 2.5.18 | `67dee7c809a9b1442362f1ba331cf4105e222526` | `https://raw.githubusercontent.com/adafruit/Adafruit_SSD1306/67dee7c809a9b1442362f1ba331cf4105e222526/Adafruit_SSD1306.cpp` | 5 | 70,733 | `44bad7790ea6fa2d70f8530f93743294744d61b2167b2aa08a341e19fbdb83ae` |
| Adafruit GFX Library 2.0.0 | `249bc2b105bdeb0022f7e4762e77a38e94aa0d7b` | `https://raw.githubusercontent.com/adafruit/Adafruit-GFX-Library/249bc2b105bdeb0022f7e4762e77a38e94aa0d7b/src/Adafruit_GFX.cpp` | 81 | 2,202,753 | `7f833fd2ca459d5c737db339b01fd55739ee71b97029fcb8770cf42ec81e205d` |
| Adafruit BusIO 1.17.4 | `3b8364267c3ee6e16bad91bc2101aefbd5b5915f` | `https://raw.githubusercontent.com/adafruit/Adafruit_BusIO/3b8364267c3ee6e16bad91bc2101aefbd5b5915f/Adafruit_BusIO_Register.cpp` | 11 | 53,898 | `d40e734bf6a124b37e926de14fb66c3b4de31203e332a0bf8e15a9827523ef9d` |

Total: 97 files / 2,327,384 bytes. Browser measurement: 97 raw fetches, all
HTTP 200, all from `raw.githubusercontent.com`, ~8–10 s end-to-end for the full
BFS graph (8,757 ms in the retained report; timing varies per run); every
per-file sha256 and every recomputed tree sha256 matched the published pin. `library.properties` values were parsed from the fetched,
unmodified bytes (SSD1306 `depends=Adafruit GFX Library`, GFX `depends=Adafruit
BusIO`, BusIO no deps, all `architectures=*`).

Archive hash probe (Node only, because CORS blocks it in the browser):
`https://codeload.github.com/adafruit/Adafruit_SSD1306/tar.gz/<ssd-sha>` →
25,998 bytes, sha256 `63f4c97cdbcf03856179d5402abb058e953e496a81022c566f01a211b962e104`
on two consecutive downloads (byte-stable). It is **not** used as the published
integrity value, because a browser cannot fetch that URL; instead the canonical
tree hash is:

```
treeSha256 = sha256( concat over sorted paths of (path + "\n" + sha256(fileBytes) + "\n") )
```

Verified **before** any file map is returned: per-file sha256 first, tree
sha256 over all fetched files second. A mismatch throws before the caller sees
the map.

## Contract integration (catalog → local store → GitHub-SHA → ZIP)

`resolveLibraryGraph()` takes `catalogResolver(name, version, arch)` — the
per-row adapter over the existing `packs/library-resolve.mjs` +
`packs/library-store.mjs` contract — and calls it **before** the GitHub pin
lookup. `zipResolver` is injected by the other lane; without it a `zip:` entry
is a named error. MAIN files were imported read-only; their sha256 was checked
before and after (see `packs/github-tier-contract-report.json`): unchanged.
MAIN's own `github:` handling remains the named stub — our adapter intercepts
those entries before MAIN sees them.

Measured in one mixed manifest:
`EEPROM@2.0` (catalog) + `Servo@1.3.0` (local store) + GitHub SSD1306 → order
`EEPROM, Servo, Adafruit SSD1306, Adafruit GFX Library, Adafruit BusIO`.
Cross-tier one-version-per-name is enforced: MAIN's store has SSD1306 2.5.17,
our pin is 2.5.18, and a manifest containing both throws
`two versions requested for Adafruit SSD1306: 2.5.17 and 2.5.18`.

`depends` BFS (plan §6.4) uses request order for roots, then breadth-first
dependencies, dedupes by name, detects cycles before dedupe, and rejects arch
mismatches. Include order (plan §6.4 #1) is
`sketch → core → variant → libraries` with arch-exact libraries before
wildcard (`*`) libraries and alphabetical ties; within a library:
`src → root → utility` (legacy `utility/` appended only when present).

## Named errors (no silent fallback)

Every failure is `LibraryGithubError` with stable `code`, `owner/repo/sha` in the
message, and a `details` object with URL / HTTP status / expected / actual /
reason as applicable:

`GITHUB_REF_NOT_PINNED`, `GITHUB_ENTRY_INVALID`, `GITHUB_PIN_MISSING`,
`GITHUB_PIN_SHA_MISMATCH`, `GITHUB_PIN_INVALID`, `GITHUB_CORS_OR_NETWORK`,
`GITHUB_HTTP`, `GITHUB_SHA256_MISMATCH`, `GITHUB_TREE_SHA256_MISMATCH`,
`GITHUB_LIBRARY_PROPERTIES_INVALID`, `GITHUB_LIBRARY_PROPERTIES_MISSING`,
`GITHUB_PIN_CONTENT_MISMATCH`, `GITHUB_ARCH_MISMATCH`, `GITHUB_NO_SOURCE`,
`LIBRARY_DUPLICATE_VERSION`, `LIBRARY_DEPENDENCY_CYCLE`,
`LIBRARY_NOT_FOUND_IN_ANY_TIER`, `LIBRARY_ZIP_RESOLVER_MISSING`,
`LIBRARY_MANIFEST_INVALID`, `LIBRARY_MANIFEST_EMPTY`,
`LIBRARY_VERSION_MISMATCH` (plus authoring-only `GITHUB_REF_*` / `GITHUB_TREE_*`).

Browser negative case measured: a pinned pin cloned to an unknown SHA produced
`GITHUB_HTTP` / `HTTP 404` for
`https://raw.githubusercontent.com/adafruit/Adafruit_SSD1306/bbbb…/Adafruit_SSD1306.cpp`.

## Test evidence

| Suite | Result | Report |
|---|---|---|
| Node offline fixtures | **39/39 PASS** | `packs/github-tier-node-report.json` |
| Real Chrome/Playwright browser | **10/10 PASS** | `packs/github-tier-browser-report.json` |
| MAIN contract integration | **9/9 PASS** | `packs/github-tier-contract-report.json` |
| Consolidated | see file | `packs/github-tier-report.json` |

## Failures, limits, blockers (honest status)

1. **Blocked:** API tarball and codeload archive endpoints cannot be used in-page
   (wrong ACAO). Implemented the working per-file `raw` path instead; no tar/gzip
   decoder was added because it would be dead code. If an app ever needs a
   single-request archive, it must be republished on a CORS-enabled origin —
   out of scope here.
2. **Not measured:** in-page clang compilation of these libraries. This lane
   resolves and verifies source only. `verified` stays `false`, `ready` stays
   `false`; no L2 report exists, so no "it compiles" claim is made.
3. **Rate limits:** `api.github.com` is unauthenticated (60/hour). The build path
   never calls it; a new library requires authoring a pin (one-time API use).
4. **Performance:** 97 individual fetches for the GFX dependency chain took
   ~8–10 s in headless Chrome on this network (8,757 ms in the retained report). Cache API keying by
   `(owner, repo, sha, path)` is a follow-up; not implemented here.
5. **ZIP tier:** not implemented by this lane; the graph adapter only provides
   the named "resolver unavailable" error until the other lane injects one.
6. No runtime server was added. The local HTTP server in the browser test is a
   static file server for the test page and the module only.
