// Native command-line shim for the hash-pinned WASI clang/lld toolchain.
// Usage: node pinned-tool.mjs <clang|ld.lld|llvm-objcopy> [args...]
// The tool name is argv[0] inside the WASI module (LLVM multicall convention).
// This is a REAL invocation of clang.wasm via Node's preview-1 host with the
// host filesystem preopened; it is NOT native clang/lld and not a compile
// service. Used only to test whether arduino-cli can drive the pinned tools.
import fs from 'node:fs';
import { WASI } from 'node:wasi';

const WASM = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3/clang.wasm';
const EXPECT = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
import crypto from 'node:crypto';
const bytes = fs.readFileSync(WASM);
const got = crypto.createHash('sha256').update(bytes).digest('hex');
if (got !== EXPECT) throw new Error(`clang.wasm hash ${got} != ${EXPECT}`);

const [tool, ...rest] = process.argv.slice(2);
if (process.env.SHIM_LOG) fs.appendFileSync(process.env.SHIM_LOG, JSON.stringify([tool, ...rest]) + '\n');
if (!['clang', 'ld.lld', 'llvm-objcopy'].includes(tool ?? '')) {
  console.error('usage: pinned-tool.mjs <clang|ld.lld|llvm-objcopy> [args...]');
  process.exit(2);
}
const wasi = new WASI({
  version: 'preview1',
  args: [tool, ...rest],
  env: {},
  preopens: { '/': '/' },
});
const module = await WebAssembly.compile(bytes);
const instance = await WebAssembly.instantiate(module, wasi.getImportObject());
try { wasi.start(instance); }
catch (e) {
  if (e?.name === 'WasiExitError') process.exit(e.code ?? 1);
  throw e;
}
