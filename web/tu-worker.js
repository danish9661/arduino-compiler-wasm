// Parallel translation-unit worker for multi-file builds.
//
// The main build worker posts the ALREADY-COMPILED WebAssembly.Module (a
// structured clone shares the compiled code, it is not re-downloaded or
// re-compiled here) plus the attempt's verified pack specs. Each TU worker
// rebuilds the same immutable VFS through toolchain.js (decompressed-tar cache
// hits, one whole-tar sha256 per pack) and runs clang exactly as the main
// worker would. Results come back as transferable object bytes.
//
// Failure semantics: a TU that fails reports exit/trapped/stderr verbatim; the
// main worker decides whether to keep the build, and falls back to sequential
// compilation if the pool itself errors.
import { WASIHost, createWasiImports, WasiExitError } from './wasi.js';
import { getFs, getPack, sha256Hex } from './toolchain.js';

const PREOPENS = ['/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj'];
const enc = new TextEncoder();

let module = null;
let packSpecs = [];
let vfs = null;

self.onmessage = async (event) => {
  const msg = event.data ?? {};
  if (msg.type === 'init') {
    try {
      module = msg.module;
      packSpecs = msg.packs ?? [];
      vfs = (await getFs(() => {})).files;
      self.postMessage({ type: 'ready', id: msg.id });
    } catch (e) {
      self.postMessage({ type: 'init-error', id: msg.id, error: `${e.name}: ${e.message}` });
    }
    return;
  }
  if (msg.type !== 'tu') return;
  try {
    const files = new Map(vfs);
    for (const spec of packSpecs) {
      const pack = await getPack(spec);
      for (const [p, bytes] of pack.files) files.set('/' + p.replace(/^\/+/, ''), bytes);
    }
    for (const h of msg.headers ?? []) files.set(h.path, enc.encode(String(h.text ?? '')));
    files.set(msg.srcPath, new Uint8Array(msg.source));
    const t0 = performance.now();
    const host = new WASIHost({
      args: ['clang', ...(msg.argv ?? [])], env: {}, files, preopens: PREOPENS,
    });
    const instance = new WebAssembly.Instance(module, createWasiImports(host));
    host.attach(instance);
    let exit = 0;
    let trapped = false;
    let thrown = null;
    try {
      instance.exports._start();
    } catch (e) {
      if (e instanceof WasiExitError) exit = e.code;
      else { trapped = true; thrown = `${e.name}: ${e.message}`; }
    }
    const out = files.get(msg.outPath);
    const object = out?.byteLength ? out.slice().buffer : null;
    self.postMessage({
      type: 'tu-result', id: msg.id, exit, trapped, thrown,
      stdout: host.output.stdout, stderr: host.output.stderr,
      ms: Math.round(performance.now() - t0), bytes: out?.byteLength ?? null,
      sha256: out?.byteLength ? await sha256Hex(out) : null, object,
    }, object ? [object] : []);
  } catch (e) {
    self.postMessage({
      type: 'tu-result', id: msg.id, exit: null, trapped: false,
      thrown: `${e.name}: ${e.message}`, stderr: e.stack ?? '', object: null,
    });
  }
};
