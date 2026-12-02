// UI glue for TIER 3 (zip:sha256:<hash>). Browser-only: WebCrypto + fflate +
// the SAME in-page WASI compile path as the sketch bench. No runtime server.
import * as fflate from './vendor/fflate.js';
import {
  configureFflate, sha256Hex, resolveLibraries, resolveZipLibrary,
  ObjectCache, ZipLibraryError, ERROR,
} from './library-zip.js';

configureFflate(fflate);

const $ = (id) => document.getElementById(id);
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const cache = new ObjectCache();

// Freestanding AVR smoke flags for the canary TU. Not a board plan.json and
// not an ABI/L2 claim; the exact argv is recorded in the report.
const DEFAULT_ARGV = [
  '-target', 'avr', '-mmcu=atmega328p', '-std=gnu++11', '-Os',
  '-fno-exceptions', '-fno-rtti',
  '-DF_CPU=16000000UL', '-D__AVR_ATmega328P__',
  '-DARDUINO=10819', '-DARDUINO_AVR_UNO', '-DARDUINO_ARCH_AVR',
  '-I/lib/SoftwareSerial/src', '-c', '/lib/SoftwareSerial/src/SoftwareSerial.cpp',
  '-o', '/build/SoftwareSerial.o',
];
const TU = '/lib/SoftwareSerial/src/SoftwareSerial.cpp';
const OBJECT = '/build/SoftwareSerial.o';

let zipBytes = null;
let current = null; // { resolution, argv, cacheKey, tuBytes }
let nextId = 0;
let pending = null;

window.__zipLastResult = null;
window.__zipLastResolution = null;
window.__zipLastError = null;
window.__zipResolveCount = 0;
window.__zipBuildCount = 0;

function setStatus(text, cls = '') {
  $('status').textContent = text;
  $('status').className = `pill ${cls}`.trim();
}
function clearObject() {
  $('obj-tu').textContent = '—';
  $('obj-size').textContent = '—';
  $('obj-sha').textContent = '—';
  $('obj-cache').textContent = '—';
  $('artifact').classList.remove('show');
}
function showNamed(e) {
  const box = $('named-error');
  box.hidden = false;
  box.dataset.code = e?.code ?? 'E_UNKNOWN';
  box.textContent = `${e?.code ?? 'E_UNKNOWN'}: ${e?.message ?? e}`;
  $('build-log').replaceChildren();
  $('log-empty').style.display = 'none';
  clearObject();
  setStatus(`FAILED · ${e?.code ?? 'E_UNKNOWN'}`, 'fail');
  window.__zipLastError = { code: e?.code ?? 'E_UNKNOWN', message: e?.message ?? String(e), detail: e?.detail ?? {} };
}
function clearNamed() {
  const box = $('named-error');
  box.hidden = true;
  delete box.dataset.code;
  box.textContent = '';
  window.__zipLastError = null;
}
function renderLog(result) {
  const log = $('build-log');
  log.replaceChildren();
  $('log-empty').style.display = 'none';
  for (const step of result.steps ?? []) {
    const row = document.createElement('div');
    row.className = 'log-row';
    row.innerHTML = `<span>·</span><span class="nm"></span><span class="ms"></span>`;
    row.querySelector('.nm').textContent = `${step.name} · exit ${step.exit}`;
    row.querySelector('.ms').textContent = `${step.ms} ms${step.bytes !== null ? ` · ${step.bytes} B` : ''}`;
    log.append(row);
    if (step.stderr) {
      const pre = document.createElement('pre');
      pre.className = `log-raw${step.fatal ? '' : ' warn'}`;
      pre.dataset.testid = step.fatal ? 'stderr' : 'stderr-warning';
      pre.textContent = step.stderr; // exact, never paraphrased
      log.append(pre);
    }
  }
}

function renderObject(obj, cacheState) {
  $('obj-tu').textContent = TU;
  $('obj-size').textContent = `${obj.size} bytes`;
  $('obj-sha').textContent = obj.sha256;
  $('obj-cache').textContent = cacheState;
  $('artifact').classList.add('show');
  setStatus(`ok · ${obj.size} B object`, 'ok');
}

function mountList(resolution) {
  const out = [];
  for (const f of resolution.files) {
    out.push({ path: `/lib/SoftwareSerial/${f.name}`, bytes: f.bytes });
    const m = /^include\/(.*)$/.exec(f.name);
    if (m) out.push({ path: `/usr/include/${m[1]}`, bytes: f.bytes });
  }
  return out;
}

async function resolve() {
  clearNamed();
  setStatus('resolving…', 'warn');
  try {
    const manifest = $('manifest').value;
    const handlers = {
      // The chain is a contract, not a fallback ladder: each tier either
      // returns a complete resolution or throws its own named error.
      catalog: async ({ entry }) => {
        const hit = (window.__zipCatalog ?? {})[entry.name];
        if (!hit || hit.version !== entry.version) {
          throw new ZipLibraryError('E_CATALOG_MISS', `catalog has no ${entry.raw}`, { spec: entry.raw });
        }
        return { tier: 'catalog', name: entry.name, version: entry.version, spec: entry.raw };
      },
      local: async ({ entry }) => {
        const hit = (window.__zipLocalStore ?? {})[entry.name];
        if (!hit) throw new ZipLibraryError('E_LOCAL_STORE_MISS', `local store has no ${entry.name}`);
        return { tier: 'local', name: entry.name, version: hit.version, spec: entry.raw };
      },
      github: async ({ entry }) => {
        const fn = window.__zipGithubResolver;
        if (typeof fn !== 'function') {
          throw new ZipLibraryError('E_GITHUB_RESOLVER_UNAVAILABLE',
            `no GitHub-SHA resolver wired for ${entry.raw}`, { spec: entry.raw });
        }
        const r = await fn(entry);
        if (!r) throw new ZipLibraryError('E_GITHUB_SHA_MISS', `GitHub SHA not found for ${entry.raw}`);
        return r;
      },
      zip: async ({ zipBytes: bytes, arch }) => resolveZipLibrary({
        zipBytes: bytes, manifest: $('manifest').value, arch: arch ?? 'avr',
      }),
    };
    const resolutions = await resolveLibraries({ manifest, handlers, zipBytes, arch: 'avr' });
    const zipRes = resolutions.find(r => r.tier === 'zip');
    if (!zipRes) {
      throw new ZipLibraryError(ERROR.MANIFEST_NO_ZIP, 'manifest did not resolve a ZIP library tier');
    }
    const argv = window.__zipArgv ?? DEFAULT_ARGV;
    const tu = zipRes.files.find(f => f.name === 'src/SoftwareSerial.cpp');
    if (!tu) {
      throw new ZipLibraryError('E_ZIP_NO_TU', 'ZIP has no src/SoftwareSerial.cpp translation unit');
    }
    const cacheKey = await cache.key(tu.bytes, argv);
    current = { resolution: zipRes, argv, cacheKey, tuBytes: tu.bytes };
    $('zip-hash').textContent = zipRes.hash;
    $('resolved-name').textContent = `${zipRes.name}@${zipRes.version} · ${zipRes.spec}`;
    $('resolved-files').textContent = `${zipRes.fileCount} files · ${zipRes.totalBytes.toLocaleString()} bytes`;
    $('cache-key').textContent = cacheKey;
    $('run').disabled = false;
    renderLog({ steps: [] });
    $('log-empty').style.display = '';
    $('log-empty').textContent = 'Resolved. Run the unmodified TU to compile it in-page.';
    clearObject();
    setStatus(`resolved · ${zipRes.name}@${zipRes.version}`, 'ok');
    window.__zipLastResolution = {
      name: zipRes.name, version: zipRes.version, spec: zipRes.spec, hash: zipRes.hash,
      fileCount: zipRes.fileCount, totalBytes: zipRes.totalBytes, cacheKey,
      files: zipRes.files.map(f => ({ name: f.name, bytes: f.bytes.length, sha256: f.sha256 })),
      tu: { name: tu.name, bytes: tu.bytes.length, sha256: tu.sha256 },
    };
    window.__zipResolveCount++;
  } catch (e) {
    current = null;
    $('run').disabled = true;
    $('resolved-name').textContent = '—';
    $('resolved-files').textContent = '—';
    $('cache-key').textContent = '—';
    showNamed(e);
  }
}

async function run() {
  if (pending || !current) return;
  clearNamed();
  const id = ++nextId;
  pending = id;
  $('run').disabled = true;
  clearObject();
  setStatus('compiling…', 'warn');

  // Cache is keyed by sha256(source)+argv. A hit is reported explicitly with
  // zero compile steps; it never pretends a fresh compile happened.
  const hit = await cache.get(current.tuBytes, current.argv);
  if (hit.objectBytes && !window.__zipForceCompile) {
    const obj = {
      size: hit.objectBytes.byteLength,
      sha256: hit.meta?.sha256 ?? await sha256Hex(hit.objectBytes),
    };
    const result = {
      type: 'result', id, ok: true, kind: 'library', cache: hit.cache,
      object: obj, steps: [], error: null, reused: true, totalMs: 0,
    };
    window.__zipLastResult = result;
    window.__zipBuildCount++;
    renderObject(obj, `${hit.cache} · 0 compile steps`);
    $('log-empty').style.display = '';
    $('log-empty').textContent = 'Reused cached object; no clang step ran.';
    pending = null;
    $('run').disabled = false;
    return;
  }

  $('log-empty').style.display = 'none';
  $('build-log').replaceChildren();
  worker.postMessage({
    type: 'build-library', id,
    files: mountList(current.resolution),
    tu: TU, argv: current.argv, objectPath: OBJECT, cacheKey: current.cacheKey,
  });
}

worker.onmessage = async (event) => {
  const msg = event.data;
  if (!pending || msg.id !== pending) return;
  if (msg.type === 'progress') {
    setStatus(msg.detail, 'warn');
    return;
  }
  if (msg.type !== 'result') return;
  pending = null;
  $('run').disabled = false;
  window.__zipLastResult = msg;
  window.__zipBuildCount++;
  renderLog(msg);
  if (!msg.ok) {
    showNamed({ code: msg.error?.code ?? 'E_LIBRARY_COMPILE_FAILED',
      message: msg.error?.message ?? 'unknown compile failure',
      detail: { stderr: msg.error?.stderr ?? '' } });
    return;
  }
  const obj = new Uint8Array(msg.object.bytes);
  // Verify the worker's object against its advertised hash before caching it.
  const actual = await sha256Hex(obj);
  if (actual !== msg.object.sha256) {
    showNamed({ code: 'E_OBJECT_HASH_MISMATCH', message: 'worker object sha256 does not match',
      detail: { expected: msg.object.sha256, actual } });
    return;
  }
  await cache.put(current.tuBytes, current.argv, obj,
    { sha256: actual, bytes: obj.byteLength, cacheKey: current.cacheKey });
  renderObject({ size: obj.byteLength, sha256: actual },
    `cache miss · ${msg.cache?.vfsFiles ?? '?'} mounted files · ${msg.totalMs} ms`);
};

worker.onerror = (event) => {
  pending = null;
  $('run').disabled = false;
  showNamed({ code: 'E_LIBRARY_WORKER', message: `worker error: ${event.message}` });
};

$('zip-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  clearNamed();
  $('run').disabled = true;
  current = null;
  $('resolved-name').textContent = '—';
  $('resolved-files').textContent = '—';
  $('cache-key').textContent = '—';
  clearObject();
  if (!file) { $('zip-hash').textContent = '—'; $('resolve').disabled = true; return; }
  zipBytes = new Uint8Array(await file.arrayBuffer());
  const h = await sha256Hex(zipBytes);
  $('zip-hash').textContent = `${h} (${zipBytes.byteLength.toLocaleString()} bytes)`;
  $('resolve').disabled = false;
  setStatus('ZIP selected', 'ok');
});

$('resolve').addEventListener('click', resolve);
$('run').addEventListener('click', run);
