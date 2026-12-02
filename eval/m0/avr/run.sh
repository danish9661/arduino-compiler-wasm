#!/usr/bin/env bash
# M0 AVR seam proof (plan.md §14 / D4). Reproducible from scratch.
# Writes ONLY under eval/m0/avr/ . No upstream source is ever edited.
set -euo pipefail

# Artifact root must never be a hard-coded temporary worktree. Explicit
# overrides win; otherwise resolve the lane that contains THIS script, so the
# same file works in the permanent worktree and in the collected main lane.
#   AVR_ROOT  - lane root (eval/ + packs/ + dist/ + data/)
#   AVR_EVAL  - eval directory (defaults to $ROOT/eval/m0/avr)
#   AVR_MAIN  - main lane, used as a read-only fallback for missing artifacts
ROOT=${AVR_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)}
EVAL=${AVR_EVAL:-$ROOT/eval/m0/avr}
MAIN=${AVR_MAIN:-/home/danish1075/Pictures/wasm-compiler}
for rel in eval/m0/avr/report.mjs packs/avr-progmemo.mjs packs/avr-linker-script.mjs; do
  if [ ! -f "$ROOT/$rel" ] && [ -f "$MAIN/$rel" ]; then
    ROOT=$MAIN; EVAL=$MAIN/eval/m0/avr; break
  fi
done
BUILD=$EVAL/build
CLI=/home/danish1075/bin/arduino-cli
GCCH=/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7
CORE=/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8
CLANGXX=/usr/bin/clang++
CLANG=/usr/bin/clang
OBJCOPY=/usr/bin/llvm-objcopy
READELF=/usr/bin/llvm-readelf
LLD19=/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld
LLD23=$(ls -1 /home/danish1075/.rustup/toolchains/*/lib/rustlib/*/bin/gcc-ld/ld.lld | sort -V | tail -1)
LLD22=$(ls -1 /home/danish1075/.rustup/toolchains/*/lib/rustlib/*/bin/gcc-ld/ld.lld | sort -V | head -1)
FQBN=arduino:avr:uno

command -v python3 >/dev/null
[ -x "$CLI" ] && [ -x "$CLANGXX" ] && [ -x "$OBJCOPY" ] && [ -x "$LLD19" ] && [ -x "$LLD23" ] || {
  echo "MISSING TOOL: CLI=$CLI CLANGXX=$CLANGXX OBJCOPY=$OBJCOPY LLD19=$LLD19 LLD23=$LLD23" >&2; exit 2; }

rm -rf "$BUILD"
mkdir -p "$BUILD"/{link,strip,probe}

# ---------------------------------------------------------------------------
# 1. Reference (normal, LTO) builds for both canaries.
# ---------------------------------------------------------------------------
for pair in "sketch:sketch.ino" "sketch-noprogmem:sketch-noprogmem.ino" "sketch-wide:sketch-wide.ino"; do
  dir=${pair%%:*}; ino=${pair#*:}
  mkdir -p "$BUILD/$dir/reference" "$BUILD/$dir/nolto" "$BUILD/$dir/candidate"
  "$CLI" compile -b "$FQBN" "$EVAL/$dir" --build-path "$BUILD/$dir/reference" \
      > "$BUILD/$dir/reference.compile.log" 2>&1
done

# ---------------------------------------------------------------------------
# 2. Harvest exact flags/defines/includes from the reference compilation DB.
#    -fno-lto properties are the SAME strings minus -flto/-fno-fat-lto-objects
#    and minus -flto/-fuse-linker-plugin in the link recipe. No source edits.
# ---------------------------------------------------------------------------
python3 - "$BUILD/sketch/reference/compile_commands.json" "$CORE/platform.txt" "$GCCH/bin/avr-g++" "$BUILD" <<'PY'
import json, os, re, shlex, subprocess, sys
db, platform, gxx, build = sys.argv[1:5]
entries = json.load(open(db))
by_lang = {}
for e in entries:
    a = e['arguments']; comp = a[0]; src = e['file']
    lang = 'cpp' if comp.endswith('g++') else ('S' if src.endswith('.S') else 'c')
    if lang in by_lang: continue
    i = a.index(src)
    flags = a[1:i]
    m = next((j for j, t in enumerate(flags) if t.startswith('-mmcu=')), len(flags))
    by_lang[lang] = flags[:m]                       # compiler.*.flags prefix
    if lang == 'cpp':
        all_cpp = flags                             # prefix + -mmcu + defines + includes
drop = {'-flto', '-fno-fat-lto-objects', '-fuse-linker-plugin', '-fpermissive',
        '-mrelax', '-mcall-prologues', '-fintegrated-as'}
def strip_lto(xs): return [x for x in xs if x not in drop and not x.startswith('--param=')]
props = {k: strip_lto(v) for k, v in by_lang.items()}
warn = '-w' if '-w' in by_lang['c'] else ''
elf = ''
for line in open(platform):
    if line.startswith('compiler.c.elf.flags='):
        elf = line.split('=', 1)[1].strip().replace('{compiler.warning_flags}', warn)
elf = [x for x in elf.split() if x not in {'-flto', '-fuse-linker-plugin'}]

# clang translation (plan.md §7): drop GCC-only, rename narrowing, add target.
def to_clang(xs):
    out = []
    for x in xs:
        if x in drop or x.startswith('--param=') or x.startswith('-MMD'): continue
        out.append('-Wno-narrowing' if x == '-Wno-error=narrowing' else x)
    return ['-target', 'avr', '-mmcu=atmega328p'] + out

# System includes are the avr-gcc builtin search list; clang has no AVR sysroot here.
v = subprocess.run([gxx, '-E', '-v', '-x', 'c++', '-'], input='',
                   text=True, capture_output=True).stderr
sysinc = []
grab = False
for line in v.splitlines():
    if 'search starts here:' in line: grab = True; continue
    if 'End of search list.' in line: grab = False; continue
    if grab and line.startswith(' '): sysinc += ['-isystem', os.path.normpath(line.strip())]

defines = [x for x in all_cpp if x.startswith('-D')]
includes = [x for x in all_cpp if x.startswith('-I')]
data = {
  'harvested': {k: v for k, v in by_lang.items()},
  'nolto_properties': {k: ' '.join(v) for k, v in props.items()},
  'nolto_elf_flags': ' '.join(elf),
  'defines': defines, 'includes': includes, 'system_includes': sysinc,
  'clang_sketch_argv': to_clang(by_lang['cpp']) + defines + includes + sysinc,
}
json.dump(data, open(os.path.join(build, 'harvest.json'), 'w'), indent=2)
with open(os.path.join(build, 'harvest.sh'), 'w') as f:
    for k in ('c', 'cpp', 'S'):
        f.write(f"PROP_{k.upper()}={shlex.quote(' '.join(props[k]))}\n")
    f.write(f"PROP_ELF={shlex.quote(' '.join(elf))}\n")
    f.write(f"DEFINES={shlex.quote(' '.join(defines))}\n")
    f.write(f"INCLUDES={shlex.quote(' '.join(includes))}\n")
    f.write(f"SYSINCLUDES={shlex.quote(' '.join(sysinc))}\n")
PY
# shellcheck source=/dev/null
source "$BUILD/harvest.sh"

# ---------------------------------------------------------------------------
# 2b. B1 fix: pack-local TRANSFORMED COPY of avr-libc pgmspace.h.
#     __progmem__ -> address_space(1) (clang's supported mechanism), and PSTR
#     returns a generic pointer via an explicit integer round-trip so the
#     unmodified Arduino F() reinterpret_cast still compiles. Upstream untouched.
# ---------------------------------------------------------------------------
node "$ROOT/packs/avr-progmemo.mjs" \
  --src "$GCCH/avr/include" --out "$BUILD/progmem-fix" \
  --rel avr/pgmspace.h --manifest "$BUILD/progmem-fix/manifest.json" \
  > "$BUILD/progmem-fix.transform.json"

# ---------------------------------------------------------------------------
# 3. -fno-lto GCC rebuilds (flags only), then clang sketch compiles.
# ---------------------------------------------------------------------------
for dir in sketch sketch-noprogmem sketch-wide; do
  "$CLI" compile -b "$FQBN" "$EVAL/$dir" --build-path "$BUILD/$dir/nolto" \
      --build-property "compiler.c.flags=$PROP_C" \
      --build-property "compiler.cpp.flags=$PROP_CPP" \
      --build-property "compiler.S.flags=$PROP_S" \
      --build-property "compiler.c.elf.flags=$PROP_ELF" \
      > "$BUILD/$dir/nolto.compile.log" 2>&1
  ino=$(basename "$EVAL/$dir"/*.ino)
  python3 - "$BUILD/harvest.json" "$BUILD/$dir/nolto/sketch/$ino.cpp" \
      "$BUILD/$dir/candidate/sketch.ino.cpp.o" "$BUILD/$dir/candidate.compile.log" <<'PY2'
import json, subprocess, sys
j, src, out, log = sys.argv[1:5]
# argv is harvested from compile_commands.json and translated per plan §7.
a = json.load(open(j))['clang_sketch_argv'] + [src, '-o', out]
with open(log, 'w') as f:
    p = subprocess.run(['/usr/bin/clang++'] + a, stdout=f, stderr=f)
raise SystemExit(p.returncode)
PY2
  # Same sketch, but with the transformed pack-local pgmspace.h for F()/PROGMEM.
  python3 - "$BUILD/harvest.json" "$BUILD/$dir/nolto/sketch/$ino.cpp" \
      "$BUILD/$dir/candidate/sketch-fixed.ino.cpp.o" "$BUILD/$dir/candidate/compile-fix.log" \
      "$BUILD/progmem-fix" <<'PY3'
import json, subprocess, sys
j, src, out, log, fixinc = sys.argv[1:6]
a = list(json.load(open(j))['clang_sketch_argv'])
i = a.index('-isystem')
a = a[:i] + ['-isystem', fixinc] + a[i:]
a += [src, '-o', out]
with open(log, 'w') as f:
    p = subprocess.run(['/usr/bin/clang++'] + a, stdout=f, stderr=f)
raise SystemExit(p.returncode)
PY3
done

# ---------------------------------------------------------------------------
# 4. Harvest link inputs (verbatim copies) + PACK-LOCAL transformed script.
#    Upstream avr5.xn is NEVER edited; the LLD-accepted copy is produced by
#    packs/avr-linker-script.mjs into build/pack-script/avr5.xn.
# ---------------------------------------------------------------------------
cp "$GCCH/avr/lib/ldscripts/avr5.xn" "$BUILD/link/avr5.xn"   # raw copy: negative diagnostics
node "$ROOT/packs/avr-linker-script.mjs" \
  --src "$GCCH/avr/lib/ldscripts" --out "$BUILD/pack-script" \
  --rel avr5.xn --manifest "$BUILD/pack-script/manifest.json" \
  --expect-sha256 064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954 \
  > "$BUILD/pack-script.transform.json"
for f in crtatmega328p.o; do cp "$GCCH/avr/lib/avr5/$f" "$BUILD/link/$f"; done
for f in libgcc.a; do cp "$GCCH/lib/gcc/avr/7.3.0/avr5/$f" "$BUILD/link/$f"; done
for f in libc.a libm.a libatmega328p.a; do cp "$GCCH/avr/lib/avr5/$f" "$BUILD/link/$f"; done
# Plan §5.4: strip debug from PACK copies (GCC objects carry R_AVR_DIFF16/32).
for f in "$BUILD"/link/*.a "$BUILD"/link/*.o; do
  "$OBJCOPY" --strip-debug "$f" "$BUILD/strip/$(basename "$f")"
done
mkdir -p "$BUILD/strip/coreobj"
(cd "$BUILD/strip/coreobj" && ar x "$BUILD/sketch/nolto/core/core.a" && \
 for f in *.o; do "$OBJCOPY" --strip-debug "$f"; done && \
 ar rcs "$BUILD/strip/core-stripped.a" *.o)

# ---------------------------------------------------------------------------
# 5. Diagnostics (expected failures) + the successful LLD 23 link.
# ---------------------------------------------------------------------------
LINK_RAW=(--gc-sections "$BUILD/link/crtatmega328p.o"
  "$BUILD/sketch/candidate/sketch.ino.cpp.o" "$BUILD/sketch/nolto/core/core.a"
  -L"$BUILD/link" --start-group -lgcc -lm -lc -latmega328p --end-group)
set +e
"$LLD19" -T "$BUILD/link/avr5.xn" "${LINK_RAW[@]}" -o "$BUILD/probe/lld19-raw.elf" \
    > "$BUILD/probe/lld19-raw.log" 2>&1; echo "lld19 raw exit=$?"
"$LLD23" -T "$BUILD/link/avr5.xn" "${LINK_RAW[@]}" -o "$BUILD/probe/lld23-raw.elf" \
    > "$BUILD/probe/lld23-raw.log" 2>&1; echo "lld23 raw exit=$?"
"$LLD19" -T "$BUILD/pack-script/avr5.xn" --gc-sections \
    "$BUILD/link/crtatmega328p.o" "$BUILD/sketch/candidate/sketch.ino.cpp.o" \
    "$BUILD/strip/core-stripped.a" -L"$BUILD/strip" \
    --start-group -lgcc -lm -lc -latmega328p --end-group \
    -o "$BUILD/probe/lld19-adapted.elf" > "$BUILD/probe/lld19-adapted.log" 2>&1
echo "lld19 adapted exit=$?" >> "$BUILD/probe/lld19-adapted.log"
set -e

for dir in sketch sketch-noprogmem sketch-wide; do
  "$LLD23" -T "$BUILD/pack-script/avr5.xn" --gc-sections -Tdata 0x800100 \
      "$BUILD/link/crtatmega328p.o" "$BUILD/$dir/candidate/sketch.ino.cpp.o" \
      "$BUILD/strip/core-stripped.a" -L"$BUILD/strip" \
      --start-group -lgcc -lm -lc -latmega328p --end-group \
      -o "$BUILD/$dir/candidate/lld23.elf" > "$BUILD/$dir/candidate.link.log" 2>&1
  "$OBJCOPY" -O ihex "$BUILD/$dir/candidate/lld23.elf" "$BUILD/$dir/candidate/lld23.hex"
  "$LLD23" -T "$BUILD/pack-script/avr5.xn" --gc-sections -Tdata 0x800100 \
      "$BUILD/link/crtatmega328p.o" "$BUILD/$dir/candidate/sketch-fixed.ino.cpp.o" \
      "$BUILD/strip/core-stripped.a" -L"$BUILD/strip" \
      --start-group -lgcc -lm -lc -latmega328p --end-group \
      -o "$BUILD/$dir/candidate/lld23-fixed.elf" > "$BUILD/$dir/candidate.link-fix.log" 2>&1
  "$OBJCOPY" -O ihex "$BUILD/$dir/candidate/lld23-fixed.elf" "$BUILD/$dir/candidate/lld23-fixed.hex"
done

# Wider canary also links with an LLD 22.x (the version family of the planned
# Xtensa fork), not only LLD 23.
"$LLD22" -T "$BUILD/pack-script/avr5.xn" --gc-sections -Tdata 0x800100 \
    "$BUILD/link/crtatmega328p.o" "$BUILD/sketch-wide/candidate/sketch-fixed.ino.cpp.o" \
    "$BUILD/strip/core-stripped.a" -L"$BUILD/strip" \
    --start-group -lgcc -lm -lc -latmega328p --end-group \
    -o "$BUILD/sketch-wide/candidate/lld22-fixed.elf" > "$BUILD/sketch-wide/candidate.link-lld22.log" 2>&1
"$OBJCOPY" -O ihex "$BUILD/sketch-wide/candidate/lld22-fixed.elf" \
    "$BUILD/sketch-wide/candidate/lld22-fixed.hex"

# Independent cross-check: real GCC driver links the clang object with the
# no-LTO GCC core (proves the ABI seam without depending on lld at all).
# shellcheck disable=SC2086
"$GCCH/bin/avr-gcc" $PROP_ELF -mmcu=atmega328p \
    -o "$BUILD/sketch/candidate/gcc-relink.elf" \
    "$BUILD/sketch/candidate/sketch.ino.cpp.o" "$BUILD/sketch/nolto/core/core.a" \
    -L"$BUILD/sketch/nolto" -lm > "$BUILD/sketch/candidate/gcc-relink.log" 2>&1
"$OBJCOPY" -O ihex "$BUILD/sketch/candidate/gcc-relink.elf" "$BUILD/sketch/candidate/gcc-relink.hex"

# Standalone progmem-attribute probe (no upstream edits).
printf 'const char x[] __attribute__((progmem)) = "abc";\nconst char y[] __attribute__((address_space(1))) = "def";\n' > "$BUILD/probe/progmem.c"
set +e
"$CLANG" -target avr -mmcu=atmega328p -c "$BUILD/probe/progmem.c" \
    -o "$BUILD/probe/progmem.o" > "$BUILD/probe/progmem.log" 2>&1
echo "clang progmem exit=$?" >> "$BUILD/probe/progmem.log"
set -e

# ---------------------------------------------------------------------------
# 6. Report + hashes.
# ---------------------------------------------------------------------------
# Library compatibility enumeration (5 bundled AVR libraries, -w removed).
node "$EVAL/fpermissive.mjs" > "$BUILD/fpermissive.run.log" 2>&1

node "$EVAL/report.mjs" "$EVAL" "$LLD23" "$LLD19" "$GCCH" "$LLD22"
echo "M0 AVR seam proof finished. See $EVAL/REPORT.md and $EVAL/report.json"
