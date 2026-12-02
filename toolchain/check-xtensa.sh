#!/usr/bin/env bash
# M1 acceptance gate for the Xtensa wasm toolchain (plan §5.1 / §14).
#
#   bash toolchain/check-xtensa.sh              # gate: exit 0 ONLY if all 3 checks PASS
#   bash toolchain/check-xtensa.sh --self-test  # verify the script is honest on this machine
#
# Environment overrides: CLANG, LLD, OBJDUMP, NM, WORK.
#
# Three named checks:
#   [xtensa-target]  clang -print-targets lists xtensa
#   [xtensa-ld]      ld.lld accepts an e_machine-94 object
#   [call8-thunk]    an out-of-range call8 emits an R_XTENSA_SLOT0_OP thunk
#
# Current machine (clang 21.1.8 / NDK lld 19.0.1): all three FAIL loudly:
#   /usr/bin/clang -print-targets | grep -i xtensa                 -> no output
#   ld.lld xt.o -o out.elf                                          -> unsupported e_machine value: 94
#   clang -target xtensa-esp-elf -fintegrated-as -c caller.S        -> unknown target triple 'xtensa-esp-unknown-elf'
set -uo pipefail

CLANG="${CLANG:-/usr/bin/clang}"
LLD="${LLD:-$HOME/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld}"
OBJDUMP="${OBJDUMP:-/usr/bin/llvm-objdump}"
NM="${NM:-/usr/bin/llvm-nm}"
WORK="${WORK:-/tmp/opencode/xtensa-m1-check}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAMES="xtensa-target xtensa-ld call8-thunk"

# ------------------------------------------------------------------ reporting
RESULTS=()
record() {
  local name="$1" status="$2" msg="$3" cmd="$4" out="$5"
  printf '%s [%s] %s\n' "$status" "$name" "$msg"
  printf '  command: %s\n' "$cmd"
  printf '  output:\n'
  if [ -n "$out" ]; then printf '%s\n' "$out" | sed 's/^/  | /'; else printf '  | (no output)\n'; fi
  RESULTS+=("$name:$status")
}

# ------------------------------------------------------------------ self-test
if [ "${1:-}" = "--self-test" ]; then
  CHILD_OUTPUT="$(bash "$0" 2>&1)"
  CHILD_CODE=$?
  printf '%s\n' "$CHILD_OUTPUT"
  printf '\n=== SELF-TEST ===\n'
  problem=0
  pass_count="$(printf '%s\n' "$CHILD_OUTPUT" | grep -c '^PASS \[' || true)"
  fail_count="$(printf '%s\n' "$CHILD_OUTPUT" | grep -c '^FAIL \[' || true)"
  for name in $NAMES; do
    n="$(printf '%s\n' "$CHILD_OUTPUT" | grep -c "\[$name\]" || true)"
    if [ "$n" -ne 1 ]; then
      echo "FAIL self-test: expected exactly one [$name] result, found $n"
      problem=1
      continue
    fi
    line="$(printf '%s\n' "$CHILD_OUTPUT" | grep -E "^(PASS|FAIL) \[$name\]")"
    case "$line" in
      PASS*)
        if [ "$CHILD_CODE" -ne 0 ] || ! [ -x "$CLANG" ] || ! [ -x "$LLD" ]; then
          echo "FAIL self-test: [$name] claims PASS without a real successful toolchain"
          problem=1
        fi
        ;;
      FAIL*)
        if [ "$CHILD_CODE" -eq 0 ]; then
          echo "FAIL self-test: [$name] reports FAIL but the gate exited 0"
          problem=1
        fi
        # A loud failure must carry both the exact command and some tool output.
        if ! printf '%s\n' "$CHILD_OUTPUT" | grep -A3 "FAIL \[$name\]" | grep -q 'command:'; then
          echo "FAIL self-test: [$name] did not print its exact command"
          problem=1
        fi
        if ! printf '%s\n' "$CHILD_OUTPUT" | grep -A4 "FAIL \[$name\]" | grep -q '  | '; then
          echo "FAIL self-test: [$name] did not print tool output"
          problem=1
        fi
        ;;
    esac
  done
  if [ "$pass_count" -gt 0 ] && [ "$fail_count" -gt 0 ]; then
    echo "FAIL self-test: mixed PASS/FAIL — a fake PASS is never allowed"
    problem=1
  fi
  if [ "$CHILD_CODE" -eq 0 ] && [ "$pass_count" -ne 3 ]; then
    echo "FAIL self-test: gate exited 0 without three real PASS results"
    problem=1
  fi
  if [ "$CHILD_CODE" -ne 0 ] && [ "$fail_count" -ne 3 ]; then
    echo "FAIL self-test: gate exited 1 without three loud FAIL results"
    problem=1
  fi
  if [ "$problem" -ne 0 ]; then
    echo 'SELFTEST FAIL: the script did not report honestly.'
    exit 1
  fi
  if [ "$CHILD_CODE" -eq 0 ]; then
    echo 'SELFTEST PASS: all three checks PASSED with an actual toolchain.'
  else
    echo 'SELFTEST PASS: all three checks failed loudly with exact commands and output; no fake PASS.'
  fi
  exit 0
fi

# ------------------------------------------------------------------ check 1
mkdir -p "$WORK"
CMD="$CLANG -print-targets | grep -i xtensa"
OUT="$("$CLANG" -print-targets 2>&1 | grep -i xtensa || true)"
if [ -n "$OUT" ]; then
  record xtensa-target PASS 'xtensa present in clang targets' "$CMD" "$OUT"
else
  record xtensa-target FAIL 'clang has no Xtensa backend' "$CMD" '(no line matching xtensa in clang -print-targets)'
fi

# ------------------------------------------------------------------ check 2
OBJ="$WORK/xt.o"
CMD2=''
OUT2=''
if [ -f "$ROOT/eval/m0/esp32/toolchain-probes/xt.o" ]; then
  cp "$ROOT/eval/m0/esp32/toolchain-probes/xt.o" "$OBJ"
else
  printf 'int f(void){return 42;}\n' > "$WORK/xt.c"
  CMD2="$CLANG -target xtensa-esp-elf -c $WORK/xt.c -o $OBJ"
  OUT2="$("$CLANG" -target xtensa-esp-elf -c "$WORK/xt.c" -o "$OBJ" 2>&1)"
fi
if [ -s "$OBJ" ]; then
  CMD="$LLD $OBJ -o $WORK/xt-link.elf"
  OUT="$("$LLD" "$OBJ" -o "$WORK/xt-link.elf" 2>&1)"
  if [ $? -eq 0 ] && [ -s "$WORK/xt-link.elf" ]; then
    record xtensa-ld PASS 'ld.lld linked an e_machine-94 object' "$CMD" "$OUT"
  else
    record xtensa-ld FAIL 'ld.lld rejected the Xtensa object' "$CMD" "$OUT"
  fi
else
  record xtensa-ld FAIL 'could not produce an Xtensa test object' "$CMD2" "$OUT2"
fi

# ------------------------------------------------------------------ check 3
cat > "$WORK/caller.S" <<'EOF'
    .section .text.caller,"ax",@progbits
    .globl caller
    .type caller,@function
caller:
    call8 far_target
    ret
    .size caller, .-caller
EOF
cat > "$WORK/far.S" <<'EOF'
    .section .text.far,"ax",@progbits
    .globl far_target
    .type far_target,@function
far_target:
    ret
    .size far_target, .-far_target
EOF
cat > "$WORK/far.ld" <<'EOF'
SECTIONS
{
  . = 0x40000000;
  .text.caller : { *(.text.caller) }
  . = 0x40100000;          /* 1 MiB away: beyond call8's ~256 KB reach */
  .text.far : { *(.text.far) }
  /DISCARD/ : { *(.comment) *(.xtensa.info) }
}
EOF
ASM_CMDS=()
ASM_OUT=()
ASM_OK=1
for src in caller far; do
  c="$CLANG -target xtensa-esp-elf -mcpu=esp32 -fintegrated-as -c $WORK/$src.S -o $WORK/$src.o"
  o="$("$CLANG" -target xtensa-esp-elf -mcpu=esp32 -fintegrated-as -c "$WORK/$src.S" -o "$WORK/$src.o" 2>&1)"
  st=$?
  ASM_CMDS+=("$c"); ASM_OUT+=("$o")
  [ "$st" -eq 0 ] || ASM_OK=0
done
if [ "$ASM_OK" -ne 1 ]; then
  record call8-thunk FAIL 'clang cannot assemble Xtensa call8 objects' \
    "$(printf '%s ; ' "${ASM_CMDS[@]}")" "$(printf '%s\n' "${ASM_OUT[@]}")"
else
  CMD="$LLD -T $WORK/far.ld $WORK/caller.o $WORK/far.o -o $WORK/far.elf"
  OUT="$("$LLD" -T "$WORK/far.ld" "$WORK/caller.o" "$WORK/far.o" -o "$WORK/far.elf" 2>&1)"
  if [ $? -ne 0 ]; then
    record call8-thunk FAIL 'lld could not link the out-of-range call8 test' "$CMD" "$OUT"
  else
    SYMS="$("$NM" "$WORK/far.elf" 2>&1)"
    DIS="$("$OBJDUMP" -d "$WORK/far.elf" 2>&1)"
    THUNKS="$(printf '%s\n%s\n' "$SYMS" "$DIS" | grep -Ei 'thunk|trampoline' | head -5)"
    if [ -n "$THUNKS" ]; then
      record call8-thunk PASS 'lld emitted a call8 thunk/trampoline' "$CMD; $NM far.elf; $OBJDUMP -d far.elf" "$THUNKS"
    else
      record call8-thunk FAIL 'no thunk/trampoline in linked ELF' \
        "$CMD; $NM $WORK/far.elf; $OBJDUMP -d $WORK/far.elf" 'no symbol or disassembly line matched thunk|trampoline'
    fi
  fi
fi

# ------------------------------------------------------------------ summary
printf '\n=== SUMMARY ===\n'
printf '%s\n' "${RESULTS[@]}"
for name in $NAMES; do
  if ! printf '%s\n' "${RESULTS[@]}" | grep -qx "$name:PASS"; then
    echo 'BLOCKED: see the FAIL lines above. Do not claim ESP32 in-page compile.'
    exit 1
  fi
done
echo 'ALL PASS: Xtensa backend + lld + call8 thunks are usable. M1 gate satisfied.'
exit 0
