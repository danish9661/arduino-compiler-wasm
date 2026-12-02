#!/usr/bin/env bash
# Build the browser compiler toolchain described in plan.md §5.1.
#
#   bash toolchain/build-wasm-clang.sh --help
#   bash toolchain/build-wasm-clang.sh --dry-run
#   bash toolchain/build-wasm-clang.sh            # CI only: hours, multi-GB
#
# Pinned inputs
#   LLVM:      espressif/llvm-project  esp-22.1.4_20260825  (Xtensa lld)
#   WASI SDK:  wasi-sdk-34.0           wasm32-wasip1 sysroot + compiler
#   Patches:   patches/llvm-wasi-portability.patch   (YoWASP 69bd8547e9)
#              patches/llvm-wasi-close-errno.patch   (TODO — see TODO file)
# Targets: clang, ld.lld, llvm-objcopy compiled to wasm32-wasip1.
# Output:   dist/toolchain/clang-v1/{clang.wasm,ld.lld.wasm,llvm-objcopy.wasm,
#                                    bundle.json,include.tgz,sha256}
#
# The script is idempotent: a verified sha256 file makes a re-run a no-op;
# per-phase stamps avoid re-cloning / re-configuring. Every failure is fatal.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/.." && pwd)"
PATCH_DIR="$REPO/patches"

LLVM_REPO="https://github.com/espressif/llvm-project.git"
LLVM_REF="esp-22.1.4_20260825"
WASI_SDK_VERSION="34"
WASI_SDK_FULL="34.0"
WASI_SDK_URL="https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_SDK_VERSION}/wasi-sdk-${WASI_SDK_FULL}-x86_64-linux.tar.gz"
TC_VERSION="clang-v1"

PATCH1="$PATCH_DIR/llvm-wasi-portability.patch"
PATCH1_SHA="7e8382ae0804331bf9aea848df0da6282c407498a6461feb1f005422f0d0c0bb"
PATCH1_URL="https://github.com/YoWASP/llvm-project/commit/69bd8547e9cc1268ca41339c98b2b17d13d69be3.patch"
PATCH2="$PATCH_DIR/llvm-wasi-close-errno.patch"
PATCH2_SHA="a32be01312ca94ca48c52cbb97e68dabf116e1c94586c89c24eca9568062b256"
PATCH2_TODO="$PATCH_DIR/llvm-wasi-close-errno.patch.TODO"
PATCH2_URL="derived-locally-from-patch-1-WASI-branch+documented-stale-errno; see $PATCH2_TODO"

OUT="${OUT:-$REPO/dist/toolchain/$TC_VERSION}"
WORK="${WORK:-$REPO/.build/$TC_VERSION}"
SRC="$WORK/llvm-project"
WASI="$WORK/wasi-sdk"
BUILD_HOST="$WORK/build-host"
BUILD_WASM="$WORK/build-wasm"
STAMPS="$WORK/stamps"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 4)}"

DRY_RUN=0
CHECK=0
FORCE=0
usage() {
  cat <<EOF
Usage: bash toolchain/build-wasm-clang.sh [options]
  --help        show this message and exit
  --dry-run     validate inputs and print the exact plan; no network, no build
  --check       run plan.md §5.1 acceptance against $OUT (fails loudly if absent)
  --force       ignore stamps and the existing sha256, rebuild everything
  --jobs N      parallel build jobs (default: $JOBS)
Environment:
  OUT=DIR       output directory (default: $OUT)
  WORK=DIR      scratch/source/build directory (default: $WORK)
  WASI_SDK_SHA256=<sha>   pin the wasi-sdk tarball (recommended in CI)
Example:
  OUT=/srv/toolchain/clang-v1 bash toolchain/build-wasm-clang.sh --dry-run
EOF
}
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
info() { printf '[clang-v1] %s\n' "$*"; }
note() { printf '[clang-v1] NOTE: %s\n' "$*"; }
sha() { sha256sum "$1" | awk '{print $1}'; }
stamp() { mkdir -p "$STAMPS"; printf '%s\n' "$(date -u +%FT%TZ)" > "$STAMPS/$1"; }
have_stamp() { [[ -f "$STAMPS/$1" ]]; }
need() { command -v "$1" >/dev/null 2>&1 || die "required command '$1' not found on PATH"; }

while (($#)); do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --check) CHECK=1; shift ;;
    --force) FORCE=1; shift ;;
    --jobs) shift; [[ $# -gt 0 ]] || die '--jobs needs a value'; JOBS="$1"; shift ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

# ---- plan / validation (also the dry-run path) ----------------------------
PLAN=()
plan() { PLAN+=("$1"); }

check_patches() {
  [[ -f "$PATCH1" ]] || die "missing $PATCH1"
  local got; got="$(sha "$PATCH1")"
  [[ "$got" == "$PATCH1_SHA" ]] || die "patch #1 sha256 mismatch: got $got, expected $PATCH1_SHA ($PATCH1_URL)"
  if [[ ! -f "$PATCH2" ]]; then
    if (( DRY_RUN )); then
      note "BLOCKED for real build: patch #2 missing; $PATCH2_TODO"
      [[ -f "$PATCH2_TODO" ]] || die "patch #2 TODO marker is missing too"
      return
    fi
    {
      printf 'Mandatory patch #2 is absent: %s\n' "$PATCH2"
      [[ -f "$PATCH2_TODO" ]] && cat "$PATCH2_TODO"
      printf 'Upstream commit that introduced the affected WASI close() branch: '
      printf '%s\n' 'YoWASP/llvm-project 69bd8547e9cc1268ca41339c98b2b17d13d69be3'
    } >&2
    die "refusing to build without patch #2 (no patch fabricated)"
  fi
  local got2; got2="$(sha "$PATCH2")"
  [[ "$got2" == "$PATCH2_SHA" ]] || die "patch #2 sha256 mismatch: got $got2, expected $PATCH2_SHA ($PATCH2_TODO)"
  info "patch #1 sha256 $got (verified)"
  info "patch #2 sha256 $got2 (verified; dry-run against esp-22.1.4_20260825)"
}

print_plan() {
  info "LLVM       $LLVM_REPO @ $LLVM_REF"
  info "WASI SDK   $WASI_SDK_URL"
  info "target     wasm32-wasip1; backends RISCV;AVR;ARM + experimental Xtensa"
  info "projects   clang;lld ; tools clang, ld.lld, llvm-objcopy"
  info "patches    #1 $PATCH1_URL"
  if [[ -f "$PATCH2" ]]; then info "patches    #2 $PATCH2"; else info "patches    #2 MISSING (see TODO)"; fi
  info "out        $OUT"
  info "work       $WORK"
  printf '%s\n' "${PLAN[@]}"
}

if (( CHECK )); then
  command -v node >/dev/null 2>&1 || die "--check requires node on PATH"
  exec node "$SCRIPT_DIR/check.mjs" --out "$OUT" --work "$WORK"
fi

if (( DRY_RUN )); then
  for c in git cmake ninja curl tar python3 sha256sum; do
    command -v "$c" >/dev/null 2>&1 || note "'$c' not on PATH (needed for a real build)"
  done
  check_patches || true
  plan "git clone --depth 1 --branch $LLVM_REF $LLVM_REPO $SRC"
  plan "curl -fsSL $WASI_SDK_URL -o $WORK/wasi-sdk.tar.gz && tar xf ... -C $WORK"
  plan "git -C $SRC apply --check $PATCH1 && git -C $SRC apply $PATCH1"
  plan "git -C $SRC apply --check $PATCH2 && git -C $SRC apply $PATCH2"
  plan "cmake -G Ninja -S $SRC/llvm -B $BUILD_HOST (host tablegen tools)"
  plan "cmake -G Ninja -S $SRC/llvm -B $BUILD_WASM -DCMAKE_TOOLCHAIN_FILE=$WORK/wasi-toolchain.cmake ..."
  plan "cmake --build $BUILD_WASM --target clang ld.lld llvm-objcopy -j$JOBS"
  plan "package -> $OUT/{clang.wasm,ld.lld.wasm,llvm-objcopy.wasm,bundle.json,include.tgz,sha256}"
  print_plan
  exit 0
fi

# ---- real build -----------------------------------------------------------
for c in git cmake ninja curl tar python3 sha256sum clang++ brotli; do need "$c"; done
check_patches
mkdir -p "$WORK" "$STAMPS" "$OUT"

up_to_date() {
  (( FORCE )) && return 1
  [[ -f "$OUT/sha256" && -f "$OUT/clang.wasm" && -f "$OUT/clang.wasm.br" && -f "$OUT/bundle.json" && -f "$OUT/include.tgz" ]] || return 1
  (cd "$OUT" && sha256sum -c sha256 >/dev/null 2>&1)
}
if up_to_date; then info "outputs already verified ($OUT/sha256); nothing to do. Use --force to rebuild."; exit 0; fi

# 1. sources
if ! have_stamp llvm-src || (( FORCE )); then
  if [[ ! -d "$SRC/.git" ]]; then
    info "cloning $LLVM_REPO @ $LLVM_REF"
    git clone --depth 1 --branch "$LLVM_REF" "$LLVM_REPO" "$SRC"
  fi
  ACTUAL="$(git -C "$SRC" rev-parse HEAD)"
  REMOTE="$(git ls-remote --tags "$LLVM_REPO" "refs/tags/$LLVM_REF*" \
    | awk -v ref="refs/tags/$LLVM_REF" \
        '$2==ref"^{}"{peeled=$1} $2==ref{plain=$1} END{print (peeled ? peeled : plain)}')"
  [[ -n "$REMOTE" && "$ACTUAL" == "$REMOTE" ]] || die "LLVM source commit $ACTUAL != pinned tag $LLVM_REF ($REMOTE)"
  printf '%s %s\n' "$LLVM_REF" "$ACTUAL" > "$STAMPS/llvm-src"
  info "LLVM source pinned at $ACTUAL"
else
  info "LLVM source already staged: $(cat "$STAMPS/llvm-src")"
fi

# 2. wasi-sdk
if ! have_stamp wasi-sdk || (( FORCE )); then
  if [[ ! -f "$WORK/wasi-sdk.tar.gz" ]]; then
    info "downloading $WASI_SDK_URL"
    curl -fsSL --retry 3 --max-time 1200 "$WASI_SDK_URL" -o "$WORK/wasi-sdk.tar.gz"
  fi
  if [[ -n "${WASI_SDK_SHA256:-}" ]]; then
    got="$(sha "$WORK/wasi-sdk.tar.gz")"
    [[ "$got" == "$WASI_SDK_SHA256" ]] || die "wasi-sdk sha256 mismatch: $got"
  else
    note "WASI_SDK_SHA256 not set; recording observed sha $(sha "$WORK/wasi-sdk.tar.gz")"
  fi
  if [[ ! -x "$WASI/bin/clang" ]]; then
    info "extracting wasi-sdk into $WORK"
    rm -rf "$WORK/wasi-sdk.tmp"; mkdir -p "$WORK/wasi-sdk.tmp"
    tar xf "$WORK/wasi-sdk.tar.gz" -C "$WORK/wasi-sdk.tmp" --strip-components=1
    mv "$WORK/wasi-sdk.tmp" "$WASI"
  fi
  [[ -x "$WASI/bin/clang" && -d "$WASI/share/wasi-sysroot" ]] || die "wasi-sdk extraction incomplete"
  printf 'wasi-sdk-%s %s %s\n' "$WASI_SDK_FULL" "$WASI_SDK_URL" "$(sha "$WORK/wasi-sdk.tar.gz")" > "$STAMPS/wasi-sdk"
else
  info "wasi-sdk already staged: $(cat "$STAMPS/wasi-sdk")"
fi

# 3. patches, strictly in order
apply_one() {
  local p="$1"
  if git -C "$SRC" apply --check "$p" 2>/dev/null; then
    git -C "$SRC" apply "$p"
  elif git -C "$SRC" apply --check --3way "$p" 2>/dev/null; then
    git -C "$SRC" apply --3way "$p"
  else
    die "cannot apply $p to $SRC (plan.md §5.1 says patch #1 applies at a 1-line offset; investigate, do not edit core source)"
  fi
}
if ! have_stamp patches || (( FORCE )); then
  apply_one "$PATCH1"
  apply_one "$PATCH2"
  printf '1:%s 2:%s\n' "$(sha "$PATCH1")" "$(sha "$PATCH2")" > "$STAMPS/patches"
  info "both patches applied in order"
else
  info "patches already applied: $(cat "$STAMPS/patches")"
fi

# 4. CMake configuration (two-stage: native tablegen, then wasm cross build)
cat > "$WORK/wasi-toolchain.cmake" <<EOF
set(CMAKE_SYSTEM_NAME WASI)
set(CMAKE_SYSTEM_VERSION 1)
set(CMAKE_SYSTEM_PROCESSOR wasm32)
set(CMAKE_C_COMPILER "$WASI/bin/clang")
set(CMAKE_CXX_COMPILER "$WASI/bin/clang++")
set(CMAKE_C_COMPILER_TARGET wasm32-wasip1)
set(CMAKE_CXX_COMPILER_TARGET wasm32-wasip1)
set(CMAKE_SYSROOT "$WASI/share/wasi-sysroot")
set(CMAKE_C_FLAGS_INIT "--target=wasm32-wasip1 --sysroot=$WASI/share/wasi-sysroot -O2 -fno-exceptions -fno-rtti")
set(CMAKE_CXX_FLAGS_INIT "--target=wasm32-wasip1 --sysroot=$WASI/share/wasi-sysroot -O2 -fno-exceptions -fno-rtti")
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
set(CMAKE_FIND_ROOT_PATH "$WASI/share/wasi-sysroot")
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
EOF

if ! have_stamp configured || (( FORCE )); then
  info "configuring host tablegen tools"
  cmake -G Ninja -S "$SRC/llvm" -B "$BUILD_HOST" \
    -DCMAKE_BUILD_TYPE=Release \
    -DLLVM_ENABLE_PROJECTS="clang" \
    -DLLVM_TARGETS_TO_BUILD="WebAssembly" \
    -DLLVM_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_BENCHMARKS=OFF \
    -DLLVM_INCLUDE_EXAMPLES=OFF -DLLVM_ENABLE_ASSERTIONS=OFF
  cmake --build "$BUILD_HOST" --target llvm-tblgen clang-tblgen -j"$JOBS"

  info "configuring wasm32-wasip1 toolchain"
  cmake -G Ninja -S "$SRC/llvm" -B "$BUILD_WASM" \
    -DCMAKE_TOOLCHAIN_FILE="$WORK/wasi-toolchain.cmake" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_CROSSCOMPILING=TRUE \
    -DLLVM_NATIVE_BUILD="$BUILD_HOST" \
    -DLLVM_TABLEGEN="$BUILD_HOST/bin/llvm-tblgen" \
    -DCLANG_TABLEGEN="$BUILD_HOST/bin/clang-tblgen" \
    -DLLVM_TARGETS_TO_BUILD="RISCV;AVR;ARM" \
    -DLLVM_EXPERIMENTAL_TARGETS_TO_BUILD="Xtensa" \
    -DLLVM_ENABLE_PROJECTS="clang;lld" \
    -DLLVM_ENABLE_ASSERTIONS=OFF \
    -DLLVM_ENABLE_THREADS=OFF \
    -DLLVM_ENABLE_ZLIB=OFF -DLLVM_ENABLE_ZSTD=OFF \
    -DLLVM_ENABLE_LIBXML2=OFF -DLLVM_ENABLE_TERMINFO=OFF \
    -DLLVM_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_BENCHMARKS=OFF \
    -DLLVM_INCLUDE_EXAMPLES=OFF -DLLVM_INCLUDE_DOCS=OFF \
    -DLLVM_INSTALL_UTILS=OFF \
    -DCLANG_ENABLE_ARCMT=OFF -DCLANG_ENABLE_STATIC_ANALYZER=OFF
  stamp configured
else
  info "CMake already configured: $(cat "$STAMPS/configured")"
fi

if ! have_stamp compiled || (( FORCE )); then
  info "building clang, ld.lld, llvm-objcopy for wasm32-wasip1 ($JOBS jobs)"
  cmake --build "$BUILD_WASM" --target clang ld.lld llvm-objcopy -j"$JOBS"
  stamp compiled
fi

# 5. package
info "packaging $OUT"
mkdir -p "$OUT/include"
for t in clang ld.lld llvm-objcopy; do
  [[ -f "$BUILD_WASM/bin/$t" ]] || die "expected tool binary $BUILD_WASM/bin/$t missing"
  cp "$BUILD_WASM/bin/$t" "$OUT/$t.wasm"
done
# plan.md §5.1/§10: serve clang.wasm with Content-Encoding: br. Compress here
# so the published sha256 covers the exact bytes the static origin will serve.
for t in clang ld.lld llvm-objcopy; do
  (cd "$OUT" && brotli --force --keep --quality=11 "$t.wasm")
  [[ -s "$OUT/$t.wasm.br" ]] || die "brotli produced no output for $t.wasm"
done

# include.tgz: resource headers + WASI libc/C++ headers a freestanding build opens.
RES_INC="$BUILD_WASM/lib/clang"
rm -rf "$WORK/include-stage"; mkdir -p "$WORK/include-stage"
cp -a "$WASI/share/wasi-sysroot/include/." "$WORK/include-stage/"
if [[ -d "$RES_INC" ]]; then cp -a "$RES_INC/." "$WORK/include-stage/clang/"; fi
if [[ -d "$WASI/include/c++/v1" ]]; then cp -a "$WASI/include/c++/v1" "$WORK/include-stage/c++/v1"; fi
tar -czf "$OUT/include.tgz" -C "$WORK/include-stage" .

python3 - "$OUT/bundle.json" "$TC_VERSION" "$LLVM_REF" "$(git -C "$SRC" rev-parse HEAD)" \
    "$WASI_SDK_URL" "$(cat "$STAMPS/wasi-sdk")" "$PATCH1_URL" "$(sha "$PATCH1")" \
    "${PATCH2_URL}" "$(sha "$PATCH2")" <<'PY'
import json, sys
(p, version, llvm_ref, llvm_sha, wasi_url, wasi_info, p1url, p1sha, p2url, p2sha) = sys.argv[1:]
json.dump({
  "schema": 1,
  "version": version,
  "target": "wasm32-wasip1",
  "tools": {"clang": "clang.wasm", "ld.lld": "ld.lld.wasm", "llvm-objcopy": "llvm-objcopy.wasm"},
  "compression": {"algorithm": "brotli", "quality": 11, "files": ["clang.wasm.br", "ld.lld.wasm.br", "llvm-objcopy.wasm.br"]},
  "backends": ["RISCV", "AVR", "ARM", "Xtensa(experimental)"],
  "source": {"repo": "https://github.com/espressif/llvm-project.git", "ref": llvm_ref, "commit": llvm_sha},
  "wasiSdk": {"url": wasi_url, "stamp": wasi_info},
  "patches": [
    {"file": "llvm-wasi-portability.patch", "url": p1url, "sha256": p1sha},
    {"file": "llvm-wasi-close-errno.patch", "url": p2url, "sha256": p2sha},
  ],
  "notes": [
    "ld.lld is called directly by the runtime; never via the clang driver (WASI has no fork/exec).",
    "AVR needs lld >= 22 (measured pass on 22.1.2/22.1.8/23.1.1; lld 19 fails); esp-22.1.4 Xtensa lld is 22.1.4 and must be verified by CI acceptance — see toolchain/README.md.",
  ],
}, open(p, "w"), indent=2)
PY

(cd "$OUT" && sha256sum clang.wasm ld.lld.wasm llvm-objcopy.wasm \
    clang.wasm.br ld.lld.wasm.br llvm-objcopy.wasm.br bundle.json include.tgz > sha256)
(cd "$OUT" && sha256sum -c sha256)
info "done: $(ls -1 "$OUT" | tr '\n' ' ')"
