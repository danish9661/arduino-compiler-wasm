// Full firmware-compile UI controller.
//
// Adds: FQBN selector, per-FQBN real demos + Custom, library manager, ZIP upload
// with IndexedDB persistence, arduino-cli-like size report, download-all ZIP and
// result persistence keyed by source + argv. All builds still run through the
// SAME worker and hash-verified real packs; no engine / L2 / ready claim.
import * as fflate from './vendor/fflate.js';
import { assetUrl } from './base-url.js';
import {
  configureFflate, resolveLibraries, resolveZipLibrary, ObjectCache,
  ZipLibraryError, ERROR,
} from './library-zip.js';
import { DEMOS, CUSTOM_DEMO } from './demos.js';
import { BIG_LIBRARIES } from './bigfirmware.js';
// The published site is served under /arduino-compiler-wasm/ on Pages, where
// the engine is copied to <site>/src/engine. Import it relative to the site
// root; `../src` would resolve above the project path and 404.
import {
  DEFAULT_CORE_POLICY, normalizeLibraryRow, resolveLibraryRows,
} from './src/engine/libraries.js';
import { createEngine } from './src/engine/index.js';
import { maybeResolveGCCFallback } from './gcc-fallback.js';
import { loadNonAvrGccPlan } from './gcc-plans.js';
import { resolveFSImage, FSImageError } from './esp32-fs.js';
import { buildLittleFsImage } from './littlefs-writer.js';
import { analyzeElfSizes, parseDebugLine, decodeBacktrace, parseElfSymbols, decodeBacktraceSymbols } from './elf-analysis.js';
import { preprocess, PREPROCESS_GAPS } from './preprocess.js';
import { resolvePlatformioProject } from './platformio.js';
import { detectMissingLibraries } from './auto-lib-detect.js';
import { fetchPioLibrary } from './pio-registry.js';
import { runPioExtraScripts } from './pio-extra-scripts.js';
import { compileOptionTokens, filterCompileTokens } from './option-tokens.js';
import { flashResultViaWebSerial } from './flasher.js';
import { postBuild, onResult, schedulePrewarm } from './app.js';
import * as store from './full-storage.js';
import {
  zipObjectKey, saveZipObject, loadZipObject, touchZipObject,
} from './zip-cache.js';
import {
  resolveBundleFamily,
  checkBundleUpdate,
  downloadAndCacheBundle,
  importLocalBundleZip,
  hasCachedBundle,
  fetchLatestManifest,
  pickBundleEntry,
  getCachedBundleMeta,
  formatBytes,
  BundleQuotaError,
  BundleIntegrityError,
} from './bundle-manager.js';

configureFflate(fflate);

const $ = (id) => document.getElementById(id);
const enc = new TextEncoder();
const dec = new TextDecoder();
let boards = [];
let engine = null;
let overlays = new Map();
let libraryRows = [];
let libraryCounts = null;
let corePolicy = DEFAULT_CORE_POLICY;
let optionBoards = new Map();
let selectedOptions = {};
let board = null;
let tabs = [{ name: 'main.ino', source: '' }];
let activeTab = 'main.ino';
let exampleKey = '';
let lastLoadedSource = '';
let pristineSource = true;
let selectedLibs = new Set();
let uploads = [];
let dataFiles = [];
let selectedZips = new Set();
let zipBytes = null;
let zipSha = null;
let currentZip = null;
let objectCache = new ObjectCache();
let pendingKeys = new Map();
let buildCount = 0;
let lastResult = null;
// The exact sketch/libraries/options captured when a build was dispatched.
// Downloads must describe THIS snapshot, never the live editor content.
let compiledSnapshot = null;
const pendingSources = new Map();
const libraryWorker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let zipPendingId = null;

// Browser compile host for the engine. The engine resolves the request; this
// adapter owns the worker transport and UI bookkeeping. The worker result is
// still rendered by the existing onResult hook, then the host promise resolves
// so engine.compile() can complete.
const pendingHostCompiles = new Map();
const compileHost = {
  compile(request, handlers = {}) {
    return new Promise((resolve) => {
      const id = postBuild({ mode: 'fqbn', source: request.source, cfg: request.cfg });
      if (!id) {
        resolve({
          type: 'result', id: null, ok: false, steps: [], artifact: null,
          error: { step: 'engine', exit: null, message: 'a build is already running', stderr: '' },
        });
        return;
      }
      if (request.cacheKey) pendingKeys.set(id, request.cacheKey);
      if (request.snapshot) pendingSources.set(id, request.snapshot);
      pendingHostCompiles.set(id, { resolve, handlers });
    });
  },
};

window.__fullBoards = null;
window.__fullLibraryRows = null;
window.__fullLibraryCounts = null;
window.__fullOptions = null;
window.__fullSelectedFqbn = null;
window.__fullTabs = null;
window.__fullPreprocessed = null;
window.__fullBuildCount = 0;
window.__fullLastResult = null;
window.__fullReused = false;
window.__fullUploads = null;
window.__fullDataFiles = null;
window.__fullSelectedLibs = null;
// The pruned core pack is always tried first. The full-pack retry is a safety
// net for genuinely unsupported sketches and stays ON by default; `#strict-packs`
// TU-pool A/B switch for tests (docs/multiworker-tu-plan.md §7/§8):
// ?tuPool=0 disables the pool, ?tuPool=1|2|3 forces that many workers
// (still capped by family/hardware limits in the worker).
{
  const q = /(?:^|[?&])tuPool=([0-3])(?:&|$)/.exec(location.search)?.[1];
  if (q !== undefined) window.__fullTuPool = Number(q);
  if (/(?:^|[?&])tuPoolKill=1(?:&|$)/.test(location.search)) window.__fullTuPoolKill = true;
}
// (or `?strictPacks=1`, or window.__fullSetAllowFullFallback(false)) turns it off
// and the UI then gets a loud, by-name failure instead of a full-pack build.
window.__fullAllowFullFallback = !location.search.includes('strictPacks=1');
window.__fullSetAllowFullFallback = (v) => {
  window.__fullAllowFullFallback = v !== false;
  const box = $('strict-packs');
  if (box) box.checked = v === false;
  renderPackPolicy();
};
window.__fullPackPolicy = null;
window.__zipLastResult = null;
window.__zipLastResolution = null;
window.__zipLastError = null;
window.__zipResolveCount = 0;
window.__zipBuildCount = 0;
window.__zipActive = false;

function setStatus(text, cls = '') {
  $('status').textContent = text;
  $('status').className = `pill ${cls}`.trim();
}
/** Visible core-pack policy for the last build (and the current setting before
 *  the first build). Strict mode must never show a fallback; a full-pack retry
 *  is surfaced as such instead of looking like a normal pruned build. */
function renderPackPolicy(result = null) {
  const el = $('pack-policy');
  if (!el) return;
  const allow = window.__fullAllowFullFallback !== false;
  const unavailable = board?.fallbackUnavailable ?? null;
  let label = allow ? 'pruned → full allowed' : 'strict · pruned only';
  let cls = allow ? '' : 'ok';
  if (result?.fallback) { label = 'FALLBACK · full pack used'; cls = 'warn'; }
  else if (result && !result.ok && result.omission) { label = 'strict · omission'; cls = 'fail'; }
  else if (unavailable) { label = 'strict · full pack not published here'; cls = 'ok'; }
  else if (result?.strictPacks) { label = 'strict · pruned only'; cls = 'ok'; }
  el.textContent = label;
  el.className = `pill ${cls}`.trim();
  const box = $('strict-packs');
  if (box) {
    box.disabled = !!unavailable;
    box.checked = !!unavailable || !allow;
  }
  window.__fullPackPolicy = {
    allowFullFallback: allow,
    effectiveAllowFullFallback: allow && !unavailable,
    strictPacks: !!result?.strictPacks,
    fallback: result?.fallback ?? null,
    omission: result?.omission ?? null,
    fallbackUnavailable: unavailable,
    label,
  };
}
/** Every refusal invalidates the previous build's artifact and downloads.
 *  Shared by showNamed(), showOptionError() and the stale-source guard so a
 *  failed/rejected build can never leave stale firmware downloadable. */
function invalidateArtifact(detail = 'no artifact') {
  $('artifact-sha').textContent = '—';
  $('artifact-size').textContent = '—';
  $('artifact-magic').textContent = '—';
  $('merged-size').textContent = '—';
  $('merged-sha').textContent = '—';
  $('merged-magic').textContent = '—';
  for (const id of ['download-all', 'download-firmware', 'download-elf', 'download-merged', 'download-fs']) {
    const el = $(id); if (el) el.disabled = true;
  }
  $('download-status').textContent = detail;
  $('obj-tu').textContent = '—';
  $('obj-size').textContent = '—';
  $('obj-sha').textContent = '—';
  $('obj-cache').textContent = '—';
  $('artifact').classList.remove('show');
  $('merged-artifact')?.classList.remove('show');
  lastResult = null;
}

function showNamed(e) {
  const box = $('named-error');
  box.hidden = false;
  box.dataset.code = e?.code ?? 'E_UNKNOWN';
  // Error messages from the ZIP/FS layers already include their code prefix.
  const msg = String(e?.message ?? e);
  const prefix = `${e?.code ?? 'E_UNKNOWN'}: `;
  box.textContent = msg.startsWith(prefix) ? msg : `${prefix}${msg}`;
  // A named ZIP/FS refusal is not a firmware build: clear any stale artifact
  // panel and download affordance from an earlier build so the UI cannot
  // suggest that the rejected input produced downloadable firmware.
  invalidateArtifact();
  // A source mismatch MUST render the catalog's exact clang stderr verbatim.
  if (e?.detail?.clangStderr) {
    const log = $('build-log');
    log.replaceChildren();
    $('log-empty').style.display = 'none';
    const pre = document.createElement('pre');
    pre.className = 'log-raw';
    pre.dataset.testid = 'stderr';
    pre.textContent = e.detail.clangStderr;
    log.append(pre);
  }
  setStatus(`FAILED · ${e?.code ?? 'E_UNKNOWN'}`, 'fail');
  window.__zipLastError = {
    code: e?.code ?? 'E_UNKNOWN', message: e?.message ?? String(e), detail: e?.detail ?? {},
  };
}
function clearNamed() {
  const box = $('named-error');
  box.hidden = true;
  delete box.dataset.code;
  box.textContent = '';
  window.__zipLastError = null;
}

/** Tab manager: add/remove/rename tabs, active editor, persisted per FQBN. */
function renderTabs() {
  const bar = $('tab-bar');
  bar.replaceChildren();
  for (const tab of tabs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tab-btn${tab.name === activeTab ? ' active' : ''}`;
    btn.dataset.testid = 'sketch-tab';
    btn.dataset.name = tab.name;
    btn.textContent = tab.name;
    btn.addEventListener('click', () => {
      const cur = tabs.find((t) => t.name === activeTab);
      if (cur) cur.source = $('source').value;
      activeTab = tab.name;
      $('source').value = tab.source;
      store.putState(`tabs:${board?.fqbn ?? 'default'}`, { tabs, activeTab });
    });
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'tab-btn'; rm.textContent = '×';
    rm.dataset.testid = 'tab-remove'; rm.dataset.name = tab.name;
    rm.addEventListener('click', async () => {
      if (tabs.length === 1) return;
      tabs = tabs.filter((t) => t.name !== tab.name);
      if (activeTab === tab.name) { activeTab = tabs[0].name; $('source').value = tabs[0].source; }
      await store.putState(`tabs:${board?.fqbn ?? 'default'}`, { tabs, activeTab });
      renderTabs();
    });
    bar.append(btn, rm);
  }
  const add = document.createElement('button');
  add.type = 'button'; add.className = 'tab-btn'; add.textContent = '+ add tab';
  add.dataset.testid = 'tab-add';
  add.addEventListener('click', async () => {
    const cur = tabs.find((t) => t.name === activeTab);
    if (cur) cur.source = $('source').value;
    const name = window.prompt('New tab name (.ino/.cpp/.c/.h/.conf/.overlay):', `helper${tabs.length}.cpp`);
    if (!name) return;
    if (!/^[A-Za-z0-9_-]+\.(ino|cpp|c|h|conf|overlay)$/i.test(name)
      || tabs.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
      window.alert('Invalid or duplicate tab name');
      return;
    }
    tabs.push({ name, source: '' });
    activeTab = name;
    $('source').value = '';
    await store.putState(`tabs:${board?.fqbn ?? 'default'}`, { tabs, activeTab });
    renderTabs();
  });
  bar.append(add);
  window.__fullTabs = tabs;
}
function syncActiveTab() {
  const cur = tabs.find((t) => t.name === activeTab);
  if (cur) cur.source = $('source').value;
}

// ---- FQBN selector + demos ---------------------------------------------------

function fillFqbnSelect() {
  const sel = $('fqbn');
  sel.replaceChildren();
  const groups = {};
  for (const b of boards) (groups[b.family] ??= []).push(b);
  for (const [family, list] of Object.entries(groups)) {
    const g = document.createElement('optgroup');
    g.label = family.toUpperCase();
    for (const b of list) {
      const o = document.createElement('option');
      o.value = b.fqbn;
      const limited = b.support?.firmwareSupported && !b.corePack;
      o.textContent = `${b.board} · ${b.fqbn}${limited ? ' [firmware supported, simulator-limited, no core pack]' : ''}`;
      g.append(o);
    }
    sel.append(g);
  }
}

function fillExampleSelect() {
  const sel = $('example');
  sel.replaceChildren();
  const demo = DEMOS[board.demo];
  if (demo) {
    const o = document.createElement('option');
    o.value = board.demo;
    o.textContent = demo.label;
    sel.append(o);
  }
  const custom = document.createElement('option');
  custom.value = 'custom';
  custom.textContent = CUSTOM_DEMO.label;
  sel.append(custom);
}

function renderBoardDetails() {
  $('d-family').textContent = board.family;
  $('d-mode').textContent = board.mode;
  const core = board.packs.find((p) => p.kind === 'core') ?? board.packs[0];
  const pruned = board.packs.find((p) => p.kind === 'pruned');
  $('d-core').textContent = core
    ? `${core.key} (${core.path})${core.published === false ? ' · NOT published on this site (strict only)' : ''}`
    : 'NONE — simulator-only firmware support';
  $('d-bytes').textContent = core ? `${core.bytes.toLocaleString()} B${pruned ? ` + ${pruned.bytes.toLocaleString()} B pruned` : ''}` : '—';
  $('d-sha').textContent = core?.sha256 ?? '—';
  $('d-flags').textContent = board.flagsHash ?? '—';
  $('d-limits').textContent = board.limits
    ? `${board.limits.flash.toLocaleString()} B flash / ${board.limits.ram?.toLocaleString() ?? '?'} B RAM (${board.limits.source})`
    : '—';
  $('d-evidence').textContent = board.evidence.join(', ') || 'eval/m0 reference only';
  $('fqbn-note').textContent = board.note;
  const pill = $('fqbn-status');
  pill.textContent = board.status === 'pack' ? 'real pack' : 'firmware only · no pack';
  pill.className = `pill ${board.status === 'pack' ? 'ok' : 'warn'}`;
  // The effective policy can change per board (a deployment may not publish a
  // board's full pack), so the badge and toggle follow the selection.
  renderPackPolicy();
}

let fqbnSwitchPromise = null;

async function selectFqbn(fqbn, opts = {}) {
  const next = boards.find((b) => b.fqbn === fqbn);
  if (!next) return;
  // Track the in-flight switch: runFullBuild awaits it so a Build click
  // during a board change can never mix the old board's library selection
  // and rows into the new board's config (cross-family link garbage).
  const run = (async () => {
  const wasCustom = exampleKey === 'custom';
  const editedSource = $('source').value;
  const shouldLoadDemo = !wasCustom || pristineSource;
  // Never silently overwrite a draft: stash the previous FQBN's edited source.
  if (board && !wasCustom && editedSource !== lastLoadedSource) {
    await store.putState(`draft:${board.fqbn}`, $('source').value);
    $('draft-note').textContent = `Draft preserved for ${board.fqbn} (IndexedDB). Select it again to restore.`;
  } else {
    $('draft-note').textContent = '';
  }
  board = next;
  // Filesystem images are an ESP32-only partition feature. Never show that card for other boards.
  $('fs-card').hidden = board.family !== 'esp32';
  window.__fullSelectedFqbn = board.fqbn;
  const draft = await store.getState(`draft:${board.fqbn}`);
  const savedTabsEarly = await store.getState(`tabs:${board.fqbn}`);
  // On first load (preserveSource) an existing edited draft OR a saved single
  // tab wins over the built-in default; otherwise user edits vanish on reload.
  const savedSingle = savedTabsEarly?.tabs?.length === 1 ? savedTabsEarly.tabs[0].source : null;
  const draftToRestore = opts.preserveSource ? (draft ?? savedSingle) : null;
  if (draftToRestore) $('source').value = draftToRestore;
  const restoredSource = draftToRestore ?? editedSource;
  fillExampleSelect();
  if (opts.preserveSource) { exampleKey = 'custom'; lastLoadedSource = $('source').value; pristineSource = true; }
  const wanted = opts.preserveSource || (wasCustom && !opts.example && !shouldLoadDemo) ? 'custom'
    : (opts.example ?? (draft && !shouldLoadDemo ? 'custom' : board.demo));
  exampleKey = DEMOS[wanted] ? wanted : 'custom';
  $('example').value = exampleKey;
  if (exampleKey === 'custom') {
    // A Custom draft is never replaced by a demo when the board changes.
    $('source').value = restoredSource;
    lastLoadedSource = restoredSource;
    if (draft && opts.restoreDraft) { $('source').value = draft; lastLoadedSource = draft; }
  } else {
    lastLoadedSource = DEMOS[exampleKey].source;
    $('source').value = lastLoadedSource;
  }
  const savedTabs = await store.getState(`tabs:${board.fqbn}`);
  if (exampleKey === 'custom' && !opts.restoreDraft && !(savedTabs?.tabs?.length > 1)) {
    // An edited Custom draft is never replaced by another board's saved tabs.
    tabs = [{ name: 'main.ino', source: $('source').value }];
    activeTab = 'main.ino';
  } else if (savedTabs?.tabs?.length) {
    tabs = savedTabs.tabs;
    activeTab = savedTabs.activeTab ?? tabs[0].name;
    if (exampleKey === 'custom') $('source').value = tabs.find((t) => t.name === activeTab)?.source ?? $('source').value;
  } else {
    tabs = [{ name: 'main.ino', source: $('source').value }];
    activeTab = 'main.ino';
  }
  await store.putState(`tabs:${board.fqbn}`, { tabs, activeTab });
  renderTabs();
  renderBoardDetails();
  const savedOptions = await store.getState(`options:${board.fqbn}`);
  const spec = optionBoards.get(board.fqbn);
  selectedOptions = {};
  for (const menu of spec?.menus ?? []) {
    if (!menu.available) continue;
    selectedOptions[menu.id] = savedOptions?.[menu.id]
      ?? menu.options.find((o) => o.default)?.value ?? menu.options[0].value;
  }
  renderOptions();
  await loadLibraryManifest(board);
  const savedLibs = await store.getState(`libs:${board.slug}`);
  const builtinKeys = new Set(libraryRows.filter((r) => r.builtin).map(libKey));
  if (savedLibs === undefined || savedLibs === null) {
    // Only the AVR Uno big-firmware demo defaults to these library packs. Other
    // boards start with no library selected; applying Uno's list to ESP32/RP2040
    // was a stale-state bug that produced bogus cross-family link errors.
    // Built-in core libraries are implicit, so they are not part of the saved
    // manual selection (and the big demo would otherwise list them twice).
    selectedLibs = board.slug === 'arduino-avr-uno' ? new Set(libraryRows
      .filter((r) => !r.builtin && r.status === 'packed'
        && BIG_LIBRARIES.includes(`${r.name}@${r.version}`))
      .map(libKey)) : new Set();
  } else {
    // Old saved state may contain built-ins; drop them so the effective build
    // list is the union of implicit built-ins + explicit manual choices.
    selectedLibs = new Set(savedLibs.filter((k) => !builtinKeys.has(k)));
  }
  window.__fullSelectedLibs = selectedLibs;
  renderLibraries();
  await store.putState('fqbn', board.fqbn);
  await store.putState('example', exampleKey);
  })();
  fqbnSwitchPromise = run;
  try { await run; } finally { if (fqbnSwitchPromise === run) fqbnSwitchPromise = null; }
}

/** Arduino-IDE style board options. Every value comes from the installed core's
 *  boards.txt; an absent menu is shown as unavailable with its named reason. */
function renderOptions() {
  const box = $('board-options');
  box.replaceChildren();
  const spec = optionBoards.get(board.fqbn);
  window.__fullOptions = selectedOptions;
  if (!spec) return;
  for (const menu of spec.menus) {
    const row = document.createElement('div');
    row.className = 'opt-row';
    row.dataset.testid = 'board-option';
    row.dataset.menu = menu.id;
    const label = document.createElement('label');
    label.textContent = menu.label;
    const select = document.createElement('select');
    select.dataset.menu = menu.id;
    if (!menu.available) {
      const o = document.createElement('option');
      o.textContent = `Unavailable — ${menu.reason}`;
      select.append(o);
      select.disabled = true;
      row.dataset.available = 'false';
    } else {
      row.dataset.available = 'true';
      for (const opt of menu.options) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = `${opt.label}${opt.default ? ' (board default)' : ''}`;
        o.selected = selectedOptions[menu.id] === opt.value;
        select.append(o);
      }
      select.addEventListener('change', async (e) => {
        selectedOptions[menu.id] = e.target.value;
        await store.putState(`options:${board.fqbn}`, selectedOptions);
        window.__fullOptions = selectedOptions;
      });
    }
    const why = document.createElement('span');
    why.className = 'why';
    why.textContent = menu.informational ? 'informational: flash-time only'
      : menu.available ? '' : 'no installed-core menu';
    row.append(label, select, why);
    box.append(row);
  }
}

// ---- library manager ---------------------------------------------------------

/** Load the board's canonical 100-row manifest from read-only main, plus the
 *  optional family-specific `extensions` array (real packed libraries that are
 *  not part of the canonical 100). No row is invented, reordered or padded: the
 *  manifest is evaluation data, not a download queue. Only `packed` rows are
 *  selectable for the build. */
async function loadLibraryManifest(nextBoard) {
  const res = await fetch(assetUrl(nextBoard.libraryManifest));
  if (!res.ok) throw new Error(`library manifest fetch failed: ${nextBoard.libraryManifest}`);
  const manifest = await res.json();
  if (manifest.fqbn !== nextBoard.fqbn || manifest.count !== 100 || manifest.rows?.length !== 100) {
    throw new Error(`invalid 100-row manifest for ${nextBoard.fqbn}`);
  }
  const extensions = manifest.extensions ?? [];
  if (!Array.isArray(extensions)
    || (manifest.extensionCount !== undefined && manifest.extensionCount !== extensions.length)
    || extensions.some((r) => r?.extension !== true)) {
    throw new Error(`invalid extension rows for ${nextBoard.fqbn}`);
  }
  // Core-library policy is data (data/core-libraries.json). The pure engine
  // resolver normalises each row and decides `builtin`; the UI only renders.
  libraryRows = [...manifest.rows, ...extensions].map((r) => normalizeLibraryRow(r, corePolicy));
  libraryCounts = { ...manifest.counts };
  for (const row of extensions) {
    libraryCounts[row.status] = (libraryCounts[row.status] ?? 0) + 1;
  }
  window.__fullLibraryRows = libraryRows;
  window.__fullLibraryExtensions = extensions;
  window.__fullLibraryCounts = libraryCounts;
  window.__fullLibraryManifestPath = nextBoard.libraryManifest;
  window.__fullBuiltinLibs = libraryRows.filter((r) => r.builtin).map(libKey);
}

function libKey(row) { return `${row.name}@${row.version ?? ''}`; }

/** The libraries the next build will really contain: implicit built-ins first,
 *  then the user's manual selection. `selectedLibs` stays manual-only so the
 *  persisted state never duplicates a built-in. Rows without a real pack are
 *  omitted here for the same reason buildConfig refuses them.
 *
 *  The policy is in src/engine/libraries.js; the UI does not decide what is
 *  built-in, when Wire/SPI is needed, or which source wins when a ZIP and a
 *  catalog row share a name. */
function resolveLibRows() {
  const selectedUploads = uploads.filter((u) => selectedZips.has(`zip:${u.sha256}`));
  // The engine owns the policy; the UI passes raw intent (tabs, selection,
  // uploads) and renders the result. The fallback only covers code that runs
  // before initFullUI() has built the engine.
  if (engine) {
    return engine.resolve({
      board, rows: libraryRows, tabs,
      selected: [...selectedLibs], uploads: selectedUploads,
    }).libraries;
  }
  return resolveLibraryRows({
    rows: libraryRows,
    tabs,
    selected: [...selectedLibs],
    uploads: selectedUploads,
    policy: corePolicy,
  });
}

function effectiveLibKeys() {
  return resolveLibRows().map(libKey);
}

function renderLibraries() {
  const list = $('lib-list');
  list.replaceChildren();
  if (!board) return;
  const filter = ($('lib-filter').value ?? '').toLowerCase();
  const applicableOnly = !!$('lib-applicable-only')?.checked;
  const rows = libraryRows.filter((e) => (!filter || e.name.toLowerCase().includes(filter))
    && (!applicableOnly || e.status === 'packed'));
  let shown = 0;
  for (const e of rows) {
    const row = document.createElement('label');
    row.className = 'lib-row';
    row.dataset.testid = 'lib-row';
    row.dataset.rank = String(e.rank);
    row.dataset.status = e.status;
    row.dataset.builtin = e.builtin ? 'true' : 'false';
    const box = document.createElement('input');
    box.type = 'checkbox';
    // Built-ins are always part of the build, so their checkbox is checked and
    // locked: unchecking would claim the compiler left a core library out.
    box.checked = e.builtin || selectedLibs.has(libKey(e));
    box.disabled = e.status !== 'packed' || e.builtin;
    box.dataset.key = libKey(e);
    if (e.builtin) box.dataset.builtin = 'true';
    box.addEventListener('change', async () => {
      if (box.checked) selectedLibs.add(libKey(e)); else selectedLibs.delete(libKey(e));
      await store.putState(`libs:${board.slug}`, [...selectedLibs]);
      window.__fullSelectedLibs = selectedLibs;
    });
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = `${e.rank}. ${e.name}${e.version ? `@${e.version}` : ''}`;
    const meta = document.createElement('span');
    meta.className = 'meta';
    const reason = document.createElement('span');
    reason.className = 'reason';
    reason.textContent = e.builtin
      ? `built-in · auto-included when the sketch uses <${e.name}.h> · ${e.sha256?.slice(0, 12) ?? '—'}… · ${e.bytes?.toLocaleString() ?? '—'} B`
      : e.status === 'packed'
        ? `${e.flagsHash?.slice(0, 12) ?? '—'}… · ${e.sha256?.slice(0, 12) ?? '—'}… · ${e.bytes?.toLocaleString() ?? '—'} B`
        : (e.reason ?? '');
    reason.title = reason.textContent;
    const st = document.createElement('span');
    st.className = `st pill ${e.status === 'packed' ? 'ok' : e.status === 'installable-not-packed' ? 'warn' : ''}`;
    st.textContent = e.status;
    if (e.builtin) {
      const bi = document.createElement('span');
      bi.className = 'builtin pill ok';
      bi.textContent = 'built-in';
      meta.append(bi);
    }
    meta.append(reason, st);
    row.append(box, nm, meta);
    list.append(row);
    shown++;
  }
  for (const up of uploads) {
    const key = `zip:${up.sha256}`;
    if (filter && !up.name.toLowerCase().includes(filter)) continue;
    const row = document.createElement('label');
    row.className = 'zip-lib-row lib-row';
    row.dataset.testid = 'zip-row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = selectedZips.has(key);
    box.dataset.zipSha = up.sha256;
    box.addEventListener('change', async () => {
      if (box.checked) selectedZips.add(key); else selectedZips.delete(key);
      await store.putState('zips', [...selectedZips]);
    });
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = `${up.name}@${up.version}`;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = up.gccFallback
      ? `source verified identical · CI GCC pack ${up.gccFallback.sha256.slice(0, 12)}…`
      : `uploaded · ${up.sha256.slice(0, 12)}… · ${up.bytes ?? up.zipBytes ?? '?'} B · IndexedDB`;
    const st = document.createElement('span');
    st.className = 'st pill ok';
    st.textContent = up.gccFallback ? 'CI GCC pack' : 'packed';
    meta.append(st);
    row.append(box, nm, meta);
    list.append(row);
    shown++;
  }
  const c = libraryCounts ?? {};
  $('lib-count').textContent = `${libraryRows.length} canonical rows · packed ${c.packed ?? 0} · installable-not-packed ${c['installable-not-packed'] ?? 0} · not-applicable-to-family ${c['not-applicable-to-family'] ?? 0}${shown !== libraryRows.length ? ` · showing ${shown}` : ''}`;
}

/** Repo-relative pack path for /packs/main/ URLs. Older registry snapshots
 *  recorded absolute host paths (`/home/.../dist/...`); normalise to the
 *  `dist/...` suffix so the URL is valid on any host/checkout. */
function relRepoPath(p) {
  const s = String(p ?? '');
  const i = s.indexOf('dist/');
  return (i >= 0 ? s.slice(i) : s).replace(/^\/+/, '');
}

async function buildConfig() {
  // Only an exactly-matching real pack row is selectable. Everything else
  // stays an honest status row and is never silently substituted. Manifests
  // from different lanes use `path`, `repoPath`, or `pack.path` for the same
  // repo-relative location — resolveLibRows() normalises them and dedupes
  // implicit built-ins against the user's manual selection.
  const libSpecs = resolveLibRows().map((e) => {
    const repoPath = e.repoPath ?? e.pack?.repoPath ?? e.pack?.path;
    const sha256 = e.sha256 ?? e.pack?.sha256;
    return {
      name: e.name, version: e.version ?? null, builtin: Boolean(e.builtin),
      key: `${e.name}@${e.version}@${board.slug}`,
      url: assetUrl(`/packs/main/${relRepoPath(repoPath).split('/').map(encodeURIComponent).join('/')}`),
      bytes: e.bytes ?? e.pack?.bytes, sha256, flagsHash: e.flagsHash ?? e.pack?.flagsHash,
    };
  });
  // Selected Arduino-IDE options: exact harvested tokens / image config / limits.
  const options = [];
  const optionTokens = [];
  const imageConfig = {};
  const optionLimits = {};
  const spec = optionBoards.get(board.fqbn);
  for (const menu of spec?.menus ?? []) {
    if (!menu.available) continue;
    const value = selectedOptions[menu.id];
    const opt = menu.options.find((o) => o.value === value);
    if (!opt) continue;
    // A planInput harvested for an EMPTY boards.txt property value carries no
    // evidence: the generator matched it with `token.includes('')`, which
    // matches every token in the global pool — including other families'
    // linker flags (--defsym/--end-group/--gc-sections) that clang rejects as
    // unknown compile arguments. Drop those before they reach any compile argv.
    const planInputs = (opt.planInputs ?? []).filter((p) => String(p.value ?? '').trim() !== '');
    const compileTokens = compileOptionTokens(planInputs);
    options.push({
      id: menu.id, label: menu.label, value: opt.value, optionLabel: opt.label,
      default: !!opt.default, informational: !!menu.informational,
      harvested: !!opt.harvested,
      tokens: compileTokens,
      properties: opt.properties ?? {},
    });
    optionTokens.push(...compileTokens);
    Object.assign(imageConfig, opt.imageConfig ?? {});
    Object.assign(optionLimits, opt.limits ?? {});
  }
  window.__fullCfgOptions = JSON.parse(JSON.stringify(options));
  let fsImage = null;
  // Data files are not silently ignored on families without an FS image
  // writer. Refuse by name before any build is attempted, so the UI cannot
  // claim success while the uploaded bytes were dropped on the floor.
  if (dataFiles.length && board.family !== 'esp32' && board.family !== 'rp2040') {
    const e = new FSImageError('E_NO_FS_WRITER',
      `${board.fqbn}: filesystem images are supported on ESP32 and RP2040 boards; ${dataFiles.length} data file(s) were ignored — no build was attempted`);
    showNamed(e);
    throw e;
  }
  if (board.family === 'rp2040' && dataFiles.length) {
    // RP2040: build a real LittleFS image in-browser; the worker packs it
    // into the UF2 right after the firmware span (address reported back).
    const img = buildLittleFsImage(
      dataFiles.map((f) => ({ name: f.name, bytes: f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes) })),
      { size: 0x100000, blockSize: 4096, pageSize: 256 });
    fsImage = {
      tool: 'littlefs-js', family: 'rp2040',
      bytes: img.byteLength, size: img.byteLength,
      sha256: await store.sha256Hex(img), imageBytes: img.buffer,
    };
  }
  if (board.family === 'esp32' && dataFiles.length) {
    const scheme = selectedOptions.PartitionScheme ?? 'default';
    try {
      fsImage = await resolveFSImage(dataFiles, scheme, board.fqbn);
    } catch (e) {
      showNamed(e instanceof FSImageError ? e : new FSImageError('E_NO_FS_WRITER', e.message));
      throw e;
    }
  }
  window.__cfgDebug = { family: board.family, files: dataFiles.length, fsImage: !!fsImage };
  const zipSpecs = [];
  const gccFallbacks = [];
  for (const u of uploads) {
    if (!selectedZips.has(`zip:${u.sha256}`)) continue;
    if (u.gccFallback) {
      const g = u.gccFallback;
      // The CI GCC pack's objects are linked by the SAME board plan. This is a
      // real verified pack, never a faked object and never an in-page clang run.
      libSpecs.push({
        name: `${g.name} (CI GCC)`, key: g.key, url: g.url,
        bytes: g.bytes, sha256: g.sha256, flagsHash: g.flagsHash,
      });
      gccFallbacks.push({
        name: g.name, version: g.version, sha256: g.sha256, bytes: g.bytes,
        sourceSha256: g.sourceSha256, logLine: g.logLine, verified: g.verified,
      });
      continue;
    }
    const files = (u.files ?? []).map((f) => ({
      name: f.name,
      bytes: f.bytes instanceof ArrayBuffer ? f.bytes : new Uint8Array(f.bytes).buffer,
      sha256: f.sha256,
    }));
    zipSpecs.push({ name: u.name, version: u.version, sha256: u.sha256, bytes: u.zipBytes, files });
  }
  const pre = preprocess(tabs, pioFramework ? { framework: pioFramework } : {});
  return {
    tabs: JSON.parse(JSON.stringify(tabs)),
    framework: pre.framework,
    tus: pre.tus,
    asmTus: pre.asmTus,
    preprocessed: pre,
    // Legacy suite modes are mapped to the generic full-UI build path so that
    // every build here uses the selected FQBN, libraries and ZIPs.
    mode: ({
      big: 'generic-avr', rp2040: 'generic-rp2040', stm32: 'stm32',
      esp32: 'esp32', esp32c3: 'esp32c3',
    })[board.mode] ?? board.mode,
    fqbn: board.fqbn, board: board.boardId, family: board.family,
    // A pack the deployment does not publish is never sent to the worker, so a
    // fallback attempt cannot 404. Strict is forced for that board below.
    packs: board.packs.filter((p) => p.published !== false).map((p) => ({ ...p })),
    auxPacks: (board.auxPacks ?? []).map((p) => ({ ...p, url: assetUrl(p.url) })),
    triple: board.boardId === 's3' || board.boardId === 'classic' ? 'xtensa-esp-elf' : 'riscv32-esp-elf',
    arch: board.boardId === 's3' || board.boardId === 'classic' ? 'xtensa-esp-elf' : 'riscv32-esp-elf',
    libs: libSpecs, zips: zipSpecs, gccFallbacks,
    options, optionTokens: filterCompileTokens([...optionTokens, ...pioOptionTokens]), imageConfig, optionLimits, fsImage,
    usePch: $('use-pch')?.checked ?? false,
    tuPool: window.__fullTuPool,
    tuPoolKill: window.__fullTuPoolKill === true,
    compilerBackend: window.__fullCompilerBackend || 'clang',
    note: board.note, limits: { ...(board.limits ?? {}), ...optionLimits },
    // true = pruned-then-full retry (UI default safety net); false = strict
    // pruned-only, where omitted content fails the build by name. A board whose
    // full pack this deployment does not publish is always strict: the retry
    // target does not exist, so offering it would only produce a 404.
    allowFullFallback: window.__fullAllowFullFallback !== false && !board.fallbackUnavailable,
  };
}

/** ESP32 data files: the UI stores names + bytes in IndexedDB and resolves a
 *  harvested LittleFS image by exact file-set hash only. */
function renderDataFiles() {
  const box = $('fs-list');
  box.replaceChildren();
  for (const f of dataFiles) {
    const row = document.createElement('div');
    row.className = 'lib-row';
    row.dataset.testid = 'fs-row';
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = f.name;
    const meta = document.createElement('span'); meta.className = 'meta';
    meta.textContent = `${f.bytes?.byteLength ?? f.bytes?.length ?? 0} B · IndexedDB`;
    const btn = document.createElement('button'); btn.className = 'btn2'; btn.textContent = 'Remove';
    btn.addEventListener('click', async () => {
      dataFiles = dataFiles.filter((x) => x.name !== f.name);
      await store.putState('data-files', dataFiles);
      window.__fullDataFiles = dataFiles;
      renderDataFiles();
    });
    row.append(nm, meta, btn);
    box.append(row);
  }
  window.__fullDataFiles = dataFiles;
  $('fs-status').textContent = dataFiles.length
    ? `${dataFiles.length} data file(s). ESP32: harvested or in-browser LittleFS image. RP2040: in-browser LittleFS packed into the UF2.`
    : 'No data files.';
}

// ---- compile + persistence ---------------------------------------------------

async function resultKey(source, cfg) {
  const argv = JSON.stringify({
    fqbn: cfg.fqbn, packs: cfg.packs.map((p) => p.sha256),
    aux: (cfg.auxPacks ?? []).map((p) => p.sha256),
    libs: cfg.libs.map((l) => l.key), zips: cfg.zips.map((z) => z.sha256),
    options: cfg.options, limits: cfg.limits,
    tabs: cfg.tabs, tus: cfg.tus,
    fsImage: cfg.fsImage ? { ...cfg.fsImage } : null,
    allowFullFallback: cfg.allowFullFallback !== false,
    usePch: cfg.usePch === true,
    compilerBackend: cfg.compilerBackend || 'clang',
    tabs: cfg.tabs, tus: cfg.tus, preprocessed: cfg.preprocessed,
  });
  return store.sha256Hex(enc.encode(`${cfg.fqbn}\n${source}\n${argv}`));
}

/** Deep-copy the inputs that determine what the worker actually compiles. */
function captureBuildSnapshot() {
  return {
    tabs: tabs.map((t) => ({ name: t.name, source: String(t.source ?? '') })),
    libs: effectiveLibKeys(),
    zips: [...selectedZips],
    options: { ...selectedOptions },
    fqbn: board?.fqbn ?? null,
  };
}
function snapshotKey(snap) {
  return JSON.stringify(snap);
}

function showOptionError(message) {
  const box = $('named-error');
  box.hidden = false;
  box.dataset.code = 'E_NO_HARVESTED_PLAN';
  box.textContent = `E_NO_HARVESTED_PLAN: ${message}`;
  // Same invalidation as showNamed(): a refused option combination did not
  // produce an artifact, so no download from an earlier successful build may
  // remain enabled or readable through __fullLastResult.
  invalidateArtifact();
  setStatus('FAILED · E_NO_HARVESTED_PLAN', 'fail');
  window.__fullLastResult = {
    type: 'result', ok: false, artifact: null, packaged: null, merged: null, steps: [],
    error: { step: 'options', exit: null, message, stderr: '' },
    fqbn: board?.fqbn, options: selectedOptions,
  };
  window.__zipLastError = { code: 'E_NO_HARVESTED_PLAN', message, detail: {} };
  // Keep both counters in step: renderResultCompat() derives the public
  // counter from the module-local one, so incrementing only the public value
  // here makes the next real build look like a no-op to callers/tests.
  buildCount++;
  window.__fullBuildCount = buildCount;
}

async function runFullBuild() {
  // Never build against a half-switched board (stale rows/selection from the
  // previous FQBN): wait for any in-flight selectFqbn to finish first.
  while (fqbnSwitchPromise) {
    try { await fqbnSwitchPromise; } catch { break; }
  }
  syncActiveTab();
  let pre;
  try { pre = preprocess(tabs, pioFramework ? { framework: pioFramework } : {}); }
  catch (e) {
    // Unsupported tab types (e.g. .S) must surface as a named refusal in the
    // UI, never as an unhandled promise rejection that leaves status idle.
    showNamed({ code: 'E_UNSUPPORTED_TAB', message: `unsupported tab in sketch: ${e.message}` });
    return;
  }
  window.__fullPreprocessed = pre;
  const source = pre.source;
  let cfg;
  try { cfg = await buildConfig(); }
  catch (e) {
    if (!(e instanceof FSImageError)) showNamed(e);
    return;
  }
  const unharvested = (cfg.options ?? []).find((o) => !o.default && !o.informational && !o.harvested);
  if (unharvested) {
    showOptionError(`${board.fqbn}: option ${unharvested.id}=${unharvested.value} (${unharvested.optionLabel}) has no harvested plan inputs; no build was attempted`);
    return;
  }
  const key = await resultKey(source, cfg);
  const snap = captureBuildSnapshot();
  const hit = await store.getResult(key);
  if (hit?.ok && hit?.artifact && hit.fqbn === cfg.fqbn && hit.family === cfg.family) {
    window.__fullReused = true;
    hit.cache = { ...(hit.cache ?? {}), source: 'unchanged', compileSteps: 0, reused: true };
    compiledSnapshot = snap;
    renderResultCompat(hit);
    setStatus(`cached · ${hit.artifact?.size ?? 0} B (0 compiles)`, 'ok');
    return;
  }
  window.__fullReused = false;
  // Ensure the SHA-256-verified family bundle ZIP is downloaded and cached
  // before compiling (skip only when using a local unpacked AVR GCC dir).
  if (window.__bundleManager?.ensureBundleForBuild) {
    const bBackend = cfg.compilerBackend === 'gcc' ? 'gcc' : 'clang';
    const bFamily = resolveBundleFamily(cfg.family, cfg.fqbn);
    const hasDirectGccPlan = bBackend === 'gcc'
      && Boolean(window.__gccPlanConfig?.baseUrl && window.__gccPlanConfig?.toolchainBaseUrl);
    if (!(bBackend === 'gcc' && (window.__fullGccAvrLocal || hasDirectGccPlan))) {
      const ok = await window.__bundleManager.ensureBundleForBuild(bBackend, bFamily);
      if (!ok) return;
    }
  }
  if (cfg.compilerBackend === 'gcc') {
    if (window.__fullGccIdleTimer) clearTimeout(window.__fullGccIdleTimer);
    let nonAvr = null;
    if (!String(cfg.fqbn || '').startsWith('arduino:avr:')) {
      try {
        nonAvr = await loadNonAvrGccPlan(cfg.fqbn);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const fail = {
          ok: false, compilerBackend: 'gcc', fqbn: cfg.fqbn,
          error: { step: 'plan', message: msg, stderr: msg }, totalMs: 0,
        };
        window.__fullLastResult = fail;
        renderResultCompat(fail);
        setStatus(msg, 'err');
        return;
      }
    }
    const gccWorker = (window.__fullGccWorker ||= new Worker('./gcc-worker.js', { type: 'module' }));
    const id = `gcc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setStatus(`Compiling ${cfg.fqbn} with GCC-WASM…`, 'busy');
    await new Promise((resolve) => {
      const onMsg = (ev) => {
        const msg = ev.data || {};
        if (msg.id !== id) return;
        if (msg.type === 'progress') {
          setStatus(msg.message, msg.step === 'error' ? 'err' : 'busy');
          return;
        }
        if (msg.type !== 'result') return;
        gccWorker.removeEventListener('message', onMsg);
        window.__fullLastResult = msg;
        if (!msg.ok) {
          renderResultCompat(msg);
          setStatus(msg.error?.message || 'GCC-WASM build failed', 'err');
        } else {
          compiledSnapshot = snap;
          renderResultCompat(msg);
          setStatus(`gcc-wasm ok · ${msg.artifact.size} B · sha256 ${msg.artifact.sha256.slice(0, 12)}…`, 'ok');
        }
        // Auto-terminate idle GCC worker after 60 s so Chrome frees WASM linear memory.
        window.__fullGccIdleTimer = setTimeout(() => {
          try { window.__fullGccWorker?.terminate(); } catch {}
          window.__fullGccWorker = null;
          window.__fullGccIdleTimer = null;
        }, 60_000);
        resolve();
      };
      gccWorker.addEventListener('message', onMsg);
      const selectedUploads = uploads.filter((u) => selectedZips.has(`zip:${u.sha256}`));
      const gccLibraries = selectedUploads.map((u) => ({
        name: u.name,
        version: u.version || 'upload',
        files: Object.fromEntries((u.files ?? []).map((f) => [
          f.name,
          f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes),
        ])),
      }));
      const gccPreferred = libraryRows
        .filter((r) => r.builtin || selectedLibs.has(libKey(r)))
        .map((r) => r.name);
      const gccCatalogLibs = (cfg.libs ?? []).map((l) => ({
        name: l.name,
        version: l.version || null,
        builtin: Boolean(l.builtin),
        url: l.url,
        sha256: l.sha256 || null,
        family: resolveBundleFamily(cfg.family, cfg.fqbn),
      }));
      gccWorker.postMessage({
        type: 'build-gcc',
        id,
        fqbn: cfg.fqbn,
        source,
        tabs: JSON.parse(JSON.stringify(tabs ?? [])),
        libraries: gccLibraries,
        catalogLibs: gccCatalogLibs,
        preferredNames: gccPreferred,
        dataFiles: Array.isArray(dataFiles) ? dataFiles : [],
        baseUrl: window.__fullGccAvrLocal ? '/toolchain/gcc-avr' : null,
        ...(nonAvr ? {
          toolchainKey: nonAvr.toolchainKey,
          plan: nonAvr.plan,
          sysrootUrl: nonAvr.sysrootUrl,
          sysrootBytes: nonAvr.sysrootBytes || null,
          sysrootGzip: nonAvr.sysrootGzip,
          archiveUrl: nonAvr.archiveUrl,
          archiveBytes: nonAvr.archiveBytes || null,
        } : {}),
      });
    });
    return;
  }
  try {
    // The engine owns resolution and the compile-host boundary; the host above
    // posts the exact cfg/source snapshot to the existing worker.
    await engine.compile({
      board, fqbn: board.fqbn, source, cfg,
      rows: libraryRows, tabs,
      selected: [...selectedLibs],
      uploads: uploads.filter((u) => selectedZips.has(`zip:${u.sha256}`)),
      cacheKey: key, snapshot: snap,
    });
  } catch (e) {
    // A resolution refusal happens before any worker dispatch; surface it by
    // name rather than leaving the build button disabled.
    showNamed({ code: e.code ?? 'E_ENGINE', message: e.message });
  }
}

let pioOptionTokens = [];
let pioFramework = null;

$('pio-file')?.addEventListener('change', () => {
  if ($('pio-import')) $('pio-import').disabled = !$('pio-file').files?.length;
});

$('pio-import')?.addEventListener('click', async () => {
  const file = $('pio-file')?.files?.[0];
  if (!file) return;
  try {
    let iniText = '';
    const projFiles = [];
    if (/\.zip$/i.test(file.name)) {
      const unzipped = fflate.unzipSync(new Uint8Array(await file.arrayBuffer()));
      const entries = Object.entries(unzipped);
      const iniEntry = entries.find(([k]) => /(^|\/)platformio\.ini$/i.test(k));
      if (!iniEntry) throw new Error('ZIP does not contain platformio.ini');
      const prefix = iniEntry[0].slice(0, iniEntry[0].length - 'platformio.ini'.length);
      iniText = dec.decode(iniEntry[1]);
      for (const [k, bytes] of entries) {
        if (!bytes.length) continue;
        const rel = prefix && k.startsWith(prefix) ? k.slice(prefix.length) : k;
        if (rel === 'platformio.ini') continue;
        if (/^data\//i.test(rel)) projFiles.push({ name: rel, bytes });
        else if (/\.(ino|cpp|c|h|S|s|csv|py|conf|overlay)$/i.test(rel)) projFiles.push({ name: rel, source: dec.decode(bytes) });
      }
    } else {
      iniText = await file.text();
    }
    const proj = resolvePlatformioProject({ iniText, files: projFiles });
    pioOptionTokens = proj.optionTokens ?? [];
    pioFramework = proj.framework ?? null;
    if (proj.extraScripts?.length) {
      const pyScripts = proj.extraScripts
        .map((name) => {
          const hit = projFiles.find((f) => f.name === name || f.name.endsWith(`/${name}`));
          return hit?.source ? { name: hit.name, source: hit.source } : null;
        })
        .filter(Boolean);
      if (pyScripts.length) {
        setStatus(`Running ${pyScripts.length} PlatformIO extra_script(s) via Pyodide…`, 'busy');
        try {
          const pyRes = await runPioExtraScripts({
            scripts: pyScripts,
            context: { env: proj.env, board: proj.fqbn, framework: proj.rawFramework },
          });
          pioOptionTokens = [...pioOptionTokens, ...pyRes.optionTokens];
          if (pyRes.optionTokens.length) proj.warnings.push(`extra_scripts emitted: ${pyRes.optionTokens.join(' ')}`);
          if (pyRes.warnings.length) proj.warnings.push(...pyRes.warnings);
        } catch (err) {
          proj.warnings.push(`Pyodide extra_scripts failed: ${err?.message || String(err)}`);
        }
      }
    }
    if ($('fqbn') && boards.some((b) => b.fqbn === proj.fqbn)) {
      $('fqbn').value = proj.fqbn;
      await selectFqbn(proj.fqbn);
    }
    if (proj.boardOptions && typeof proj.boardOptions === 'object') {
      const applied = [];
      for (const [k, v] of Object.entries(proj.boardOptions)) {
        const sel = document.querySelector(`[data-menu-key="${k}"], #opt-${k}, select[name="${k}"]`);
        if (!sel) continue;
        const opt = [...sel.options].find((o) => o.value === v || o.value.toLowerCase() === String(v).toLowerCase() || o.textContent.toLowerCase().includes(String(v).toLowerCase()));
        if (opt) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          applied.push(`${k}=${opt.value}`);
        }
      }
      if (applied.length) proj.warnings.push(`applied board options: ${applied.join(', ')}`);
    }
    if (proj.tabs.length) {
      tabs = proj.tabs;
      activeTab = tabs[0].name;
      $('source').value = tabs[0].source;
      renderTabs();
      await store.putState(`tabs:${board?.fqbn ?? 'default'}`, { tabs, activeTab });
    }
    if (proj.libNames.length) {
      selectedLibs.clear();
      const unmatched = [];
      for (const name of proj.libNames) {
        const row = libraryRows.find((r) => r.name.toLowerCase() === name.toLowerCase());
        if (row) selectedLibs.add(libKey(row));
        else unmatched.push(name);
      }
      renderLibraries();
      if (unmatched.length) {
        const fetched = [];
        const stillMissing = [];
        for (const name of unmatched) {
          const spec = (proj.libSpecs ?? []).find((s) => s.toLowerCase().includes(name.toLowerCase())) || name;
          try {
            setStatus(`Fetching ${spec} from PlatformIO Registry…`, 'busy');
            const lib = await fetchPioLibrary(spec);
            const srcFiles = lib.files.filter((f) => /\.(h|hpp|c|cpp)$/i.test(f.name));
            for (const sf of srcFiles.slice(0, 64)) {
              tabs.push({ name: `lib/${lib.name}/${sf.name}`, source: dec.decode(sf.bytes) });
            }
            fetched.push(`${lib.name}@${lib.version}`);
          } catch {
            stillMissing.push(name);
          }
        }
        if (fetched.length) {
          renderTabs();
          window.__ideSyncExplorer?.();
          proj.warnings.push(`fetched from PlatformIO Registry: ${fetched.join(', ')}`);
        }
        if (stillMissing.length) proj.warnings.push(`libraries not found: ${stillMissing.join(', ')}`);
      }
    }
    if (proj.filesystem?.dataFiles?.length) {
      dataFiles = proj.filesystem.dataFiles;
      window.__fullDataFiles = dataFiles;
      await store.putState('data-files', dataFiles);
      renderDataFiles();
    }
    const warn = proj.warnings.length ? ` (${proj.warnings.join('; ')})` : '';
    setStatus(`Imported PlatformIO [${proj.env}] → ${proj.fqbn}${warn}`, 'ok');
  } catch (e) {
    showNamed({ code: e.code ?? 'E_PIO_IMPORT', message: e.message });
  }
});

window.__ideApplyProjectMode = async (mode, cfg) => {
  pioFramework = cfg.framework ?? null;
  if (cfg.preferredFqbnPrefix && board?.fqbn && !board.fqbn.startsWith(cfg.preferredFqbnPrefix)) {
    const match = boards.find((b) => b.fqbn.startsWith(cfg.preferredFqbnPrefix));
    if (match && $('fqbn')) {
      $('fqbn').value = match.fqbn;
      await selectFqbn(match.fqbn);
    }
  }
  const tabName = cfg.tabLabel || 'main.ino';
  if (tabs.length) {
    tabs[0] = { ...tabs[0], name: tabName, source: cfg.code };
  } else {
    tabs = [{ name: tabName, source: cfg.code }];
  }
  activeTab = tabName;
  if ($('source')) {
    $('source').value = cfg.code;
    $('source').dispatchEvent(new Event('input', { bubbles: true }));
  }
  renderTabs();
  await store.putState(`tabs:${board?.fqbn ?? 'default'}`, { tabs, activeTab });
  window.__ideSyncExplorer?.();
  setStatus(`Switched project mode → ${mode}${cfg.framework ? ` (${cfg.framework})` : ''}`, 'ok');
};

let _autoLibDismissed = new Set();
let _autoLibTimer = null;

function scheduleAutoLibCheck() {
  if (_autoLibTimer) clearTimeout(_autoLibTimer);
  _autoLibTimer = setTimeout(renderAutoLibBanner, 250);
}

function renderAutoLibBanner() {
  const banner = $('auto-lib-banner');
  if (!banner) return;
  const curSrc = $('source')?.value ?? '';
  const sources = [curSrc, ...tabs.map((t) => t.source ?? '')];
  const localTabNames = new Set(tabs.map((t) => t.name || ''));
  const uploadedHeaders = new Set(
    uploads
      .filter((u) => selectedZips.has(`zip:${u.sha256}`))
      .flatMap((u) => (u.files ?? []).map((f) => f.name || '')),
  );
  const { suggested, unknown } = detectMissingLibraries({
    sources,
    libraryRows,
    selectedKeys: selectedLibs,
    localTabNames,
    uploadedHeaders,
    keyOf: libKey,
  });
  const activeSuggested = suggested.filter((s) => !_autoLibDismissed.has(`s:${libKey(s.row)}`));
  const activeUnknown = unknown.filter((h) => !_autoLibDismissed.has(`u:${h}`));

  if (!activeSuggested.length && !activeUnknown.length) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }

  banner.innerHTML = '';
  const msg = document.createElement('span');
  msg.className = 'alb-msg';
  if (activeSuggested.length && activeUnknown.length) {
    msg.textContent = `Detected #include: ${activeSuggested.map((s) => s.header).join(', ')} · Unknown: ${activeUnknown.join(', ')} (upload library .zip)`;
  } else if (activeSuggested.length) {
    msg.textContent = `Detected #include <${activeSuggested[0].header}>${activeSuggested.length > 1 ? ` (+${activeSuggested.length - 1} more)` : ''} — add from catalog?`;
  } else {
    msg.textContent = `Unknown header(s): ${activeUnknown.join(', ')} — upload the library .zip in Libraries to compile.`;
  }
  banner.appendChild(msg);

  for (const s of activeSuggested.slice(0, 4)) {
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'alb-btn';
    addBtn.textContent = `Add ${s.row.name}`;
    addBtn.addEventListener('click', async () => {
      selectedLibs.add(libKey(s.row));
      if (board?.slug) await store.putState(`libs:${board.slug}`, [...selectedLibs]);
      window.__fullSelectedLibs = selectedLibs;
      renderLibraries();
      renderAutoLibBanner();
      setStatus(`Added library ${s.row.name} from #include <${s.header}>`, 'ok');
    });
    banner.appendChild(addBtn);
  }

  if (activeUnknown.length) {
    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'alb-btn';
    upBtn.textContent = 'Upload ZIP';
    upBtn.addEventListener('click', () => {
      document.querySelector('.act-btn[data-side="libs"]')?.click();
    });
    banner.appendChild(upBtn);
  }

  const dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'alb-btn ghost';
  dismissBtn.textContent = 'Dismiss';
  dismissBtn.addEventListener('click', () => {
    for (const s of activeSuggested) _autoLibDismissed.add(`s:${libKey(s.row)}`);
    for (const h of activeUnknown) _autoLibDismissed.add(`u:${h}`);
    banner.hidden = true;
  });
  banner.appendChild(dismissBtn);
  banner.hidden = false;
}

$('source')?.addEventListener('input', scheduleAutoLibCheck);

function jumpToDiagnostic(d) {
  if (!d) return;
  if (d.tab && tabs.some((t) => t.name === d.tab) && activeTab !== d.tab) {
    const cur = tabs.find((t) => t.name === activeTab);
    if (cur) cur.source = $('source').value;
    activeTab = d.tab;
    $('source').value = tabs.find((t) => t.name === activeTab)?.source ?? '';
    renderTabs();
  }
  const ta = $('source');
  if (!ta) return;
  const text = ta.value;
  const targetLine = Math.max(1, Number(d.line) || 1);
  const targetCol = Math.max(1, Number(d.col) || 1);
  let pos = 0;
  let line = 1;
  while (line < targetLine && pos < text.length) {
    const nl = text.indexOf('\n', pos);
    if (nl < 0) { pos = text.length; break; }
    pos = nl + 1;
    line++;
  }
  const lineEnd = text.indexOf('\n', pos);
  const maxCol = (lineEnd < 0 ? text.length : lineEnd) - pos;
  const offset = pos + Math.min(targetCol - 1, Math.max(0, maxCol));
  ta.focus();
  ta.setSelectionRange(offset, offset);
}

// app.js renders the shared log/artifact; this hook adds CLI lines, persistence
// and the download button, and exposes the full-UI globals.
/** Flash/RAM symbol-size breakdown (nm --size-sort equivalent) + card show/hide. */
function renderElfAnalysis(result) {
  const card = $('elf-analysis-card');
  if (!card) return;
  const list = $('elf-analysis-list');
  if (!result?.ok || !result.artifact?.bytes) {
    card.classList.remove('show');
    list?.replaceChildren();
    return;
  }
  try {
    const a = analyzeElfSizes(new Uint8Array(result.artifact.bytes));
    card.classList.add('show');
    list.replaceChildren();
    if (!a.symbolCount) {
      $('elf-analysis-summary').textContent = 'No sized symbols in .symtab (stripped ELF?) — nothing to break down.';
      return;
    }
    $('elf-analysis-summary').textContent =
      `${a.symbolCount} sized symbols · Flash ${a.totalFlash.toLocaleString()} B · RAM ${a.totalRam.toLocaleString()} B (from .symtab)`;
    const mk = (title, syms) => {
      if (!syms.length) return;
      const h = document.createElement('div');
      h.className = 'subtle';
      h.style.marginTop = '8px';
      h.textContent = title;
      list.append(h);
      for (const s of syms) {
        const row = document.createElement('div');
        row.className = 'lib-row';
        const nm = document.createElement('span');
        nm.className = 'nm';
        nm.textContent = s.name.length > 72 ? s.name.slice(0, 69) + '…' : s.name;
        const meta = document.createElement('span');
        meta.className = 'meta';
        meta.textContent = `${s.size.toLocaleString()} B · ${s.sectionName}`;
        row.append(nm, meta);
        list.append(row);
      }
    };
    mk('Largest in Flash', (a.topFlash ?? []).slice(0, 10));
    mk('Largest in RAM', (a.topRam ?? []).slice(0, 10));
  } catch (e) {
    card.classList.add('show');
    $('elf-analysis-summary').textContent = `ELF analysis unavailable: ${e.message}`;
  }
}

function renderResultCompat(result) {
  const snapped = pendingSources.get(result.id);
  if (snapped) { compiledSnapshot = snapped; pendingSources.delete(result.id); }
  $('cache-steps').textContent = String(result.cache?.compileSteps ?? 0);
  $('cache-source').textContent = result.cache?.source ?? '—';
  buildCount++;
  window.__fullLastResult = result;
  window.__fullBuildCount = buildCount;
  lastResult = result;
  const buildLog = $('build-log');
  if (buildLog && Array.isArray(result.diagnostics) && result.diagnostics.length) {
    const existing = buildLog.querySelector('[data-testid="diagnostics"]');
    if (existing) existing.remove();
    const diagBox = document.createElement('div');
    diagBox.className = 'diag-list';
    diagBox.dataset.testid = 'diagnostics';
    for (const d of result.diagnostics) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `diag-item diag-${String(d.severity ?? 'note').replace(/\s+/g, '-')}`;
      btn.dataset.testid = 'diag-item';
      const loc = d.tab ? `${d.tab}:${d.line ?? 1}:${d.col ?? 1}` : (d.file ? `${d.file}:${d.line ?? ''}` : 'linker');
      btn.textContent = `[${d.severity}] ${loc} — ${d.message}`;
      btn.addEventListener('click', () => jumpToDiagnostic(d));
      diagBox.append(btn);
    }
    buildLog.prepend(diagBox);
  }
  renderPackPolicy(result);
  renderCli(result);
  renderElfAnalysis(result);
  if (!result.ok && /E_NO_HARVESTED_PLAN/.test(result.error?.message ?? '')) {
    const box = $('named-error');
    box.hidden = false;
    box.dataset.code = 'E_NO_HARVESTED_PLAN';
    box.textContent = `E_NO_HARVESTED_PLAN: ${result.error.message}`;
    $('artifact').classList.remove('show');
  } else if (!result.ok && result.omission) {
    // Strict mode: the pruned pack deliberately omitted a header the sketch
    // needs. Name the header and the pruned pack so the caller can act, rather
    // than leaving only the compiler's "file not found" in the log.
    const box = $('named-error');
    box.hidden = false;
    box.dataset.code = result.omission.code ?? 'E_PRUNED_OMISSION';
    box.textContent = `${result.omission.code ?? 'E_PRUNED_OMISSION'}: ${result.omission.message}`;
    setStatus(`FAILED · ${result.omission.code ?? 'E_PRUNED_OMISSION'}`, 'fail');
    $('artifact').classList.remove('show');
  } else {
    // Every new result supersedes an earlier named refusal. Without this a
    // successful rebuild keeps the old E_NO_HARVESTED_PLAN box visible while
    // app.js re-enables the artifact panel and all download buttons.
    clearNamed();
  }
  if (!result.reused && !result.cache?.reused) {
    const id = result.id;
    const key = pendingKeys.get(id);
    if (key) {
      pendingKeys.delete(id);
      if (result.ok && result.artifact) store.putResult(key, store.serializableResult(result)).catch(() => {});
      else store.deleteResult(key).catch(() => {});
    }
  }
  const hasResult = !!result.ok && !!result.artifact;
  $('download-all').disabled = !hasResult;
  $('download-firmware').disabled = !hasResult || !(result.packaged?.bytes || result.artifact?.bytes);
  $('download-elf').disabled = !hasResult || !result.artifact?.bytes;
  $('download-merged').disabled = !hasResult || !result.merged?.bytes;
  const fsBytes = result.merged?.fs?.bytesBuffer;
  $('download-fs').disabled = !hasResult || !fsBytes;
  $('download-fs').hidden = !fsBytes;
  if ($('flash-serial')) $('flash-serial').disabled = !hasResult;
  $('download-status').textContent = hasResult
    ? `${result.artifact.name} · ${result.artifact.size} B${result.packaged ? ` + ${result.packaged.name}` : ''}` : 'no artifact';
}

onResult((result) => {
  if (!result || result.kind === 'library') return;
  try {
    renderResultCompat(result);
  } finally {
    const pending = pendingHostCompiles.get(result.id);
    if (pending) {
      pendingHostCompiles.delete(result.id);
      pending.resolve(result);
    }
  }
});

/** Read a 32-bit ELF's section headers (name/type/flags/addr/size). The size
 *  numbers below are ELF section accounting, not a claim of arduino-cli
 *  execution. */
function elfSections(bytes) {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const shoff = view.getUint32(32, true);
    const entsize = view.getUint16(46, true);
    const count = view.getUint16(48, true);
    const shstrndx = view.getUint16(50, true);
    if (!shoff || !entsize || !count || shoff + count * entsize > bytes.length) return null;
    if (shstrndx >= count) return null;
    const strOff = view.getUint32(shoff + shstrndx * entsize + 16, true);
    const strSize = view.getUint32(shoff + shstrndx * entsize + 20, true);
    if (strOff + strSize > bytes.length) return null;
    const dec = new TextDecoder('latin1');
    const sections = [];
    for (let i = 0; i < count; i++) {
      const o = shoff + i * entsize;
      const nameOff = view.getUint32(o, true);
      if (nameOff >= strSize) continue;
      let end = strOff + nameOff;
      while (end < strOff + strSize && bytes[end] !== 0) end++;
      sections.push({
        name: dec.decode(bytes.subarray(strOff + nameOff, end)),
        type: view.getUint32(o + 4, true),
        flags: view.getUint32(o + 8, true),
        addr: view.getUint32(o + 12, true),
        size: view.getUint32(o + 20, true),
      });
    }
    return sections;
  } catch { return null; }
}

/** Static RAM = writable allocated PROGBITS/NOBITS sections. ESP32's DROM
 *  (`.flash.rodata`) carries SHF_WRITE in its output section flags but lives in
 *  flash-mapped address space, and `.ext_ram*` is PSRAM, so neither is on-chip
 *  RAM. `.rtc_*` reserved regions are counted: they are real internal RAM. */
function elfRam(bytes) {
  const sections = elfSections(bytes);
  if (!sections) return null;
  let used = 0;
  let found = false;
  for (const s of sections) {
    if (!(s.flags & 2) || !(s.flags & 1)) continue;
    if (s.type !== 1 && s.type !== 8) continue;
    if (s.name.startsWith('.flash') || s.name.startsWith('.ext_ram')) continue;
    used += s.size; found = true;
  }
  return found ? used : null;
}

/** Flash load image = allocated PROGBITS sections (text/rodata/data). NOBITS
 *  (.bss) is RAM only. ESP32 callers prefer the real app.bin size instead. */
function elfFlash(bytes) {
  const sections = elfSections(bytes);
  if (!sections) return null;
  let used = 0;
  let found = false;
  for (const s of sections) {
    if (!(s.flags & 2) || s.type !== 1) continue;
    if (s.name.startsWith('.debug')) continue;
    used += s.size; found = true;
  }
  return found ? used : null;
}

function renderCli(result) {
  const out = $('cli-output');
  out.replaceChildren();
  if (result.fqbn) {
    const optText = (result.options ?? []).map((o) => `${o.id}=${o.value}`).join(', ') || '(defaults)';
    const div = document.createElement('div');
    div.className = 'cli-line'; div.dataset.testid = 'cli-line';
    div.textContent = `Board: ${result.fqbn} · options: ${optText}`;
    out.append(div);
  }
  if (!result.ok || !result.artifact) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = result.error?.message ?? 'No artifact — no size report.';
    out.append(p);
    return;
  }
  const limits = board?.limits ?? result.limits ?? null;
  const elfBytes = new Uint8Array(result.artifact.bytes);
  // ESP32 flashes the 0xE9 app image; other families flash the ELF load image
  // (allocated PROGBITS), never the debug-laden ELF file itself.
  const used = result.merged?.appBinBytes ?? elfFlash(elfBytes) ?? result.artifact.size;
  const ram = elfRam(elfBytes);
  const lines = [];
  if (limits?.flash) {
    lines.push(`Sketch uses ${used.toLocaleString()} bytes (${Math.floor(used * 100 / limits.flash)}%) of program storage space. Maximum is ${limits.flash.toLocaleString()} bytes.`);
  } else {
    lines.push(`Sketch uses ${used.toLocaleString()} bytes of program storage space. Board limit not measured.`);
  }
  if (limits?.ram && ram !== null) {
    const pct = Math.floor(ram * 100 / limits.ram);
    lines.push(`Global variables use ${ram.toLocaleString()} bytes (${pct}%) of dynamic memory, leaving ${(limits.ram - ram).toLocaleString()} bytes for local variables. Maximum is ${limits.ram.toLocaleString()} bytes.`);
  } else {
    lines.push(`Global variables use ${ram === null ? 'n/a' : ram.toLocaleString()} bytes of dynamic memory (ELF section accounting; board limit not measured).`);
  }
  for (const g of result.gccFallbacks ?? []) lines.push(g.logLine);
  if (result.fallback) {
    lines.push(`Pack: pruned core pack omitted ${result.fallback.named?.[0] ?? 'content'} → rebuilt from the full core pack (fallback)`);
  }
  lines.push(`Artifact: ${result.artifact.name} · ${result.artifact.size} bytes · sha256 ${result.artifact.sha256}`);
  if (result.packaged) {
    lines.push(`Packaged: ${result.packaged.name} · ${result.packaged.size} bytes · sha256 ${result.packaged.sha256}`);
  }
  if (result.merged?.fs) {
    const f = result.merged.fs;
    lines.push(`Filesystem: ${f.name} · ${f.bytes} bytes · sha256 ${f.sha256} · offset 0x${f.offset.toString(16)} · scheme ${f.scheme}`);
  }
  if (result.merged) {
    lines.push(`Image: ${result.merged.name} · ${result.merged.size} bytes · flash ${result.merged.flashSize ?? '4MB'} / ${result.merged.flashMode ?? 'dio'} / ${result.merged.flashFreq ?? '80m'} · partition ${result.merged.partitionScheme ?? 'default'}`);
    lines.push(`Offsets: ${Object.entries(result.merged.placed ?? {}).map(([k, v]) => `${k}=${String(v)}`).join(' ')}`);
  }
  for (const s of result.steps ?? []) {
    lines.push(`  ${s.name} · ${s.tool} · exit ${s.exit} · ${s.ms} ms${s.bytes !== null ? ` · ${s.bytes} B` : ''}`);
  }
  lines.push('Compile artifact only — no engine run, no L2 verification, no family-ready claim.');
  for (const line of lines) {
    const div = document.createElement('div');
    div.className = 'cli-line';
    div.dataset.testid = 'cli-line';
    div.textContent = line;
    out.append(div);
  }
}

// ---- ZIP upload (TIER 3) with IndexedDB persistence -------------------------

/** Legacy, display-only argv for the object cache key shown in the UI. The
 *  actual ZIP TU compile uses the board core pack's harvested plan.json argv
 *  in the worker; this list is never passed to clang. */
function zipLegacyArgv(_name, _fileName, path, objectPath) {
  const dir = path.slice(0, path.lastIndexOf('/'));
  return window.__zipArgv ?? [
    '-target', 'avr', '-mmcu=atmega328p', '-std=gnu++11', '-Os',
    '-fno-exceptions', '-fno-rtti',
    '-DF_CPU=16000000UL', '-D__AVR_ATmega328P__',
    '-DARDUINO=10819', '-DARDUINO_AVR_UNO', '-DARDUINO_ARCH_AVR',
    `-I${dir}`, '-c', path, '-o', objectPath,
  ];
}

async function resolveZip() {
  clearNamed();
  setStatus('verifying ZIP…', 'warn');
  try {
    if (!zipBytes || !zipSha) throw new ZipLibraryError(ERROR.BAD_ZIP, 'select a ZIP first');
    const manifest = $('manifest').value;
    const handlers = {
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
      github: async () => {
        throw new ZipLibraryError('E_GITHUB_RESOLVER_UNAVAILABLE',
          'no GitHub-SHA resolver wired for this manifest', {});
      },
      zip: async ({ zipBytes: bytes, arch }) => resolveZipLibrary({
        zipBytes: bytes, manifest, arch: arch ?? board?.family ?? 'avr',
      }),
    };
    const resolutions = await resolveLibraries({
      manifest, handlers, zipBytes, arch: board?.family ?? 'avr',
    });
    const zipRes = resolutions.find((r) => r.tier === 'zip');
    if (!zipRes) throw new ZipLibraryError(ERROR.MANIFEST_NO_ZIP, 'manifest did not resolve a ZIP tier');
    // GCC-only contract: a verified CI GCC pack may be selected ONLY for an
    // identical canonical source tree. No in-page clang, no substitution.
    const gcc = await maybeResolveGCCFallback({
      zipBytes,
      name: zipRes.name, version: zipRes.version,
      family: board?.family ?? 'avr',
      flagsHash: board?.libraryFlagsHash ?? board?.flagsHash,
    });
    if (gcc) {
      currentZip = null;
      window.__zipActive = false;
      window.__fullGccFallback = gcc;
      const rec = {
        sha256: zipRes.hash, name: zipRes.name, version: zipRes.version,
        zipBytes: zipBytes.byteLength, bytes: zipBytes.buffer,
        addedAt: new Date().toISOString(), arch: board?.family ?? 'avr',
        // The CI GCC pack supplies the objects: keep the ZIP bytes and identity,
        // not thousands of duplicated extracted file buffers.
        files: [],
        sourceSha256: gcc.sourceSha256, gccFallback: gcc,
      };
      window.__gccStage = 'putUpload';
      await store.putUpload(rec);
      window.__gccStage = 'listUploads';
      uploads = await store.listUploads();
      window.__gccStage = 'render';
      window.__fullUploads = uploads;
      await loadZipTiers();
      selectedZips = new Set((await store.getState('zips')) ?? []);
      selectedZips.add(`zip:${rec.sha256}`);
      await store.putState('zips', [...selectedZips]);
      renderLibraries();
      $('zip-hash').textContent = `${zipRes.hash} (${zipBytes.byteLength.toLocaleString()} bytes)`;
      $('resolved-name').textContent = `${zipRes.name}@${zipRes.version} · CI GCC pack`;
      $('resolved-files').textContent = `source sha ${gcc.sourceSha256} · pack ${gcc.bytes.toLocaleString()} B · sha ${gcc.sha256}`;
      $('cache-key').textContent = 'GCC source identity (no clang object cache)';
      renderFallbackLog(gcc.logLine);
      renderGccArtifact(gcc);
      setStatus('ok · CI GCC pack (no in-page clang)', 'ok');
      window.__zipLastResolution = {
        name: zipRes.name, version: zipRes.version, spec: zipRes.spec, hash: zipRes.hash,
        fileCount: zipRes.fileCount, totalBytes: zipRes.totalBytes,
        gccFallback: gcc, logLine: gcc.logLine,
      };
      window.__zipResolveCount++;
      return;
    }
    // A ZIP may contain several real translation units. Compile and cache each
    // one; a header-only ZIP is still valid and is persisted/selected, it just
    // produces zero objects (the old early return left the UI at "verifying").
    const sourceFiles = zipRes.files
      .filter((f) => /\.(c|cc|cpp|cxx)$/i.test(f.name))
      .sort((a, b) => {
        const pref = (n) => n === 'src/SoftwareSerial.cpp' ? 0 : 1;
        return pref(a.name) - pref(b.name) || a.name.localeCompare(b.name);
      });
    const corePack = board?.packs?.find((p) => p.kind === 'core') ?? null;
    const tus = [];
    for (let i = 0; i < sourceFiles.length; i++) {
      const f = sourceFiles[i];
      const path = `/lib/${zipRes.name}/${f.name}`;
      const objectPath = `/build/zip${i}.o`;
      const legacyArgv = zipLegacyArgv(zipRes.name, f.name, path, objectPath);
      tus.push({
        name: f.name, bytes: f.bytes, sha256: f.sha256, path, objectPath,
        legacyArgv,
        // The visible legacy key keeps the historical sha256(source):sha256(argv)
        // shape. The durable record key is the full compile identity and is
        // what both the Cache API and IndexedDB are keyed by.
        cacheKey: await objectCache.key(f.bytes, legacyArgv),
        recordKey: await zipObjectKey({
          zipSha256: zipRes.hash, fqbn: board?.fqbn ?? '',
          flagsHash: board?.flagsHash ?? board?.libraryFlagsHash ?? null,
          coreSha256: corePack?.sha256 ?? null,
          tuSha256: f.sha256,
        }),
      });
    }
    const tu = tus[0] ?? null;
    currentZip = tu ? { resolution: zipRes, tus, cacheKey: tu.cacheKey } : null;
    window.__zipResolveResult = { headerOnly: !tu };
    const rec = {
      sha256: zipRes.hash, name: zipRes.name, version: zipRes.version,
      zipBytes: zipBytes.byteLength, bytes: zipBytes.buffer,
      addedAt: new Date().toISOString(), arch: board?.family ?? 'avr',
      files: zipRes.files.map((f) => ({
        name: f.name, sha256: f.sha256,
        bytes: f.bytes instanceof ArrayBuffer ? f.bytes : new Uint8Array(f.bytes).buffer,
      })),
      tu: tu ? { name: tu.name, bytes: tu.bytes.byteLength, sha256: tu.sha256 } : null,
      tus: tus.map((t) => ({
        name: t.name, bytes: t.bytes.byteLength, sha256: t.sha256,
        cacheKey: t.cacheKey, recordKey: t.recordKey,
      })),
      cacheKey: tu?.cacheKey ?? null,
      headerOnly: !tu,
    };
    await store.putUpload(rec);
    uploads = await store.listUploads();
    window.__fullUploads = uploads;
    await loadZipTiers();
    selectedZips = new Set((await store.getState('zips')) ?? []);
    selectedZips.add(`zip:${rec.sha256}`);
    await store.putState('zips', [...selectedZips]);
    window.__zipActive = true;
    renderLibraries();
    $('zip-hash').textContent = `${zipRes.hash} (${zipBytes.byteLength.toLocaleString()} bytes)`;
    $('resolved-name').textContent = `${zipRes.name}@${zipRes.version} · ${zipRes.spec}`;
    $('resolved-files').textContent = `${zipRes.fileCount} files · ${zipRes.totalBytes.toLocaleString()} bytes · ${tus.length} TU${tus.length === 1 ? '' : 's'}`;
    $('cache-key').textContent = tu?.cacheKey ?? '—';
    $('zip-run').disabled = !tu;
    setStatus(`resolved · ${zipRes.name}@${zipRes.version}${tu ? '' : ' · header-only (0 TUs)'}`, 'ok');
    window.__zipLastResolution = {
      name: zipRes.name, version: zipRes.version, spec: zipRes.spec, hash: zipRes.hash,
      fileCount: zipRes.fileCount, totalBytes: zipRes.totalBytes,
      cacheKey: tu?.cacheKey ?? null,
      headerOnly: !tu,
      files: zipRes.files.map((f) => ({ name: f.name, bytes: f.bytes.length, sha256: f.sha256 })),
      tu: tu ? { name: tu.name, bytes: tu.bytes.length, sha256: tu.sha256 } : null,
      tus: tus.map((t) => ({
        name: t.name, bytes: t.bytes.length, sha256: t.sha256,
        cacheKey: t.cacheKey, recordKey: t.recordKey,
      })),
    };
    window.__zipResolveCount++;
  } catch (e) {
    currentZip = null;
    window.__zipActive = false;
    $('resolved-name').textContent = '—';
    $('resolved-files').textContent = '—';
    $('cache-key').textContent = '—';
    showNamed(e);
  }
}

async function zipRun() {
  if (!currentZip?.tus?.length) {
    showNamed(new ZipLibraryError('E_ZIP_NOT_RESOLVED', 'no ZIP with a translation unit resolved yet'));
    return;
  }
  clearNamed();
  const tus = currentZip.tus;
  const corePack = board?.packs?.find((p) => p.kind === 'core') ?? null;
  const hits = new Map();
  const hitSources = new Set();
  const misses = [];
  for (const tu of tus) {
    if (window.__zipForceCompile) { misses.push(tu); continue; }
    // 1) memory, 2) browser Cache API, 3) durable IndexedDB record. Each hit is
    // re-hashed before it can be rendered or linked.
    const mem = objectCache.mem.get(tu.recordKey);
    if (mem?.objectBytes) {
      const actual = await store.sha256Hex(mem.objectBytes);
      if (actual === mem.meta?.sha256) {
        hits.set(tu.recordKey, {
          bytes: new Uint8Array(mem.objectBytes), sha256: actual,
          argv: mem.meta?.argv ?? tu.legacyArgv, steps: mem.meta?.steps ?? [],
          cache: 'memory-hit',
        });
        hitSources.add('memory');
        continue;
      }
      objectCache.mem.delete(tu.recordKey);
    }
    const api = await objectCache.getByKey(tu.recordKey);
    if (api.objectBytes) {
      const actual = await store.sha256Hex(api.objectBytes);
      if (actual === api.meta?.sha256) {
        hits.set(tu.recordKey, {
          bytes: api.objectBytes, sha256: actual,
          argv: api.meta?.argv ?? tu.legacyArgv, steps: api.meta?.steps ?? [],
          cache: 'cache-api-hit',
        });
        hitSources.add('cache-api');
        continue;
      }
    }
    const rec = await loadZipObject(tu.recordKey);
    if (rec && !rec.corrupt) {
      const bytes = new Uint8Array(rec.object.bytes);
      objectCache.mem.set(tu.recordKey, {
        objectBytes: bytes,
        meta: { sha256: rec.object.sha256, bytes: rec.object.size, argv: rec.argv, steps: rec.steps },
      });
      await touchZipObject(rec);
      hits.set(tu.recordKey, {
        bytes, sha256: rec.object.sha256, argv: rec.argv, steps: rec.steps,
        cache: 'indexeddb-hit',
      });
      hitSources.add('indexeddb');
      continue;
    }
    misses.push(tu);
  }

  if (!misses.length) {
    const objects = tus.map((tu) => {
      const h = hits.get(tu.recordKey);
      return {
        tu: tu.name, path: tu.path, objectPath: tu.objectPath,
        argv: h.argv, steps: h.steps,
        object: { size: h.bytes.byteLength, sha256: h.sha256 },
      };
    });
    const primary = objects[0];
    const source = hitSources.size === 1 ? `${[...hitSources][0]}-hit` : 'cache-hit';
    const result = {
      type: 'result', id: ++window.__zipBuildCount, ok: true, kind: 'library',
      cache: `${source} · 0 compile steps`, object: primary.object, objects,
      steps: [], error: null, reused: true, totalMs: 0,
    };
    window.__zipLastResult = result;
    renderZipObject(primary.object, result.cache, primary);
    return;
  }

  const id = ++zipPendingId;
  const r = currentZip.resolution;
  const files = r.files.map((f) => ({ path: `/lib/${r.name}/${f.name}`, bytes: f.bytes }));
  // Every directory that holds a ZIP header can be an include dir. This is
  // derived from the real archive layout, not a library-name special case.
  const zipDirs = [...new Set(r.files
    .filter((f) => /\.(h|hpp|hh|hxx)$/i.test(f.name))
    .map((f) => {
      const at = `/lib/${r.name}/${f.name}`;
      return at.slice(0, at.lastIndexOf('/'));
    }))].sort();
  setStatus(`compiling ${misses.length} ZIP TU${misses.length === 1 ? '' : 's'}…`, 'warn');
  currentZip.pendingHits = hits;
  libraryWorker.postMessage({
    type: 'build-library', id, files, zipDirs,
    tus: misses.map((tu) => ({
      name: tu.name, path: tu.path, objectPath: tu.objectPath,
    })),
    packs: corePack ? [corePack] : [],
    family: board?.family, fqbn: board?.fqbn,
    tuPool: window.__fullTuPool,
  });
}

function renderLibraryLog(msg) {
  const log = $('build-log');
  log.replaceChildren();
  $('log-empty').style.display = 'none';
  for (const s of msg.steps ?? []) {
    const row = document.createElement('div');
    row.className = 'log-row';
    const marker = document.createElement('span'); marker.textContent = s.exit === 0 ? '·' : '!';
    const name = document.createElement('span'); name.className = 'nm';
    name.textContent = `${s.name} · exit ${s.exit}`;
    const ms = document.createElement('span'); ms.className = 'ms';
    ms.textContent = `${s.ms} ms${s.bytes !== null ? ` · ${s.bytes} B` : ''}`;
    row.append(marker, name, ms);
    log.append(row);
    if (s.stderr) {
      const pre = document.createElement('pre');
      pre.className = 'log-raw';
      pre.dataset.testid = s.fatal ? 'stderr' : 'stderr-warning';
      pre.textContent = s.stderr; // exact tool stderr, never paraphrased
      log.append(pre);
    }
  }
}

libraryWorker.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type !== 'result' || msg.id !== zipPendingId) return;
  window.__zipBuildCount++;
  renderLibraryLog(msg);
  const corePack = board?.packs?.find((p) => p.kind === 'core') ?? null;
  const compiled = new Map((msg.objects ?? []).map((o) => [o.tu, o]));
  const persisted = [];
  for (const tu of currentZip?.tus ?? []) {
    const o = compiled.get(tu.name);
    if (!o?.object) continue;
    const bytes = new Uint8Array(o.object.bytes);
    const actual = await store.sha256Hex(bytes);
    if (actual !== o.object.sha256) {
      showNamed({ code: 'E_OBJECT_HASH_MISMATCH', message: 'object sha256 mismatch',
        detail: { expected: o.object.sha256, actual } });
      return;
    }
    // Cache API (fast, cross-reload while the origin storage survives) and
    // IndexedDB (the durable record with argv + steps) are both keyed by the
    // same compile identity.
    await objectCache.putByKey(tu.recordKey, bytes, {
      sha256: actual, bytes: bytes.length, argv: o.argv, steps: o.steps,
      zipSha256: currentZip.resolution.hash, fqbn: board?.fqbn,
    });
    await saveZipObject({
      key: tu.recordKey,
      zipSha256: currentZip.resolution.hash,
      zipName: currentZip.resolution.name,
      zipVersion: currentZip.resolution.version,
      fqbn: board?.fqbn,
      flagsHash: board?.flagsHash ?? board?.libraryFlagsHash ?? null,
      coreSha256: corePack?.sha256 ?? null,
      tu: { name: tu.name, sha256: tu.sha256, bytes: tu.bytes.byteLength },
      argv: o.argv,
      steps: o.steps,
      objectBytes: bytes,
      objectSha256: actual,
    });
    persisted.push({
      tu: tu.name, path: tu.path, objectPath: tu.objectPath,
      argv: o.argv, steps: o.steps,
      object: { size: bytes.length, sha256: actual },
    });
  }
  if (!msg.ok) {
    window.__zipLastResult = { ...msg, objects: persisted, object: persisted[0]?.object ?? null };
    showNamed({ code: 'E_LIBRARY_COMPILE_FAILED', message: msg.error?.message ?? 'compile failed',
      detail: { stderr: msg.error?.stderr ?? '' } });
    return;
  }
  const hits = currentZip?.pendingHits ?? new Map();
  const objects = (currentZip?.tus ?? []).map((tu) => {
    const h = hits.get(tu.recordKey);
    if (h) {
      return {
        tu: tu.name, path: tu.path, objectPath: tu.objectPath,
        argv: h.argv, steps: h.steps,
        object: { size: h.bytes.byteLength, sha256: h.sha256 },
      };
    }
    return persisted.find((p) => p.tu === tu.name) ?? null;
  }).filter(Boolean);
  const primary = objects[0] ?? null;
  const result = {
    ...msg, ok: true, object: primary?.object ?? null, objects,
    cache: `compiled ${persisted.length} · reused ${hits.size}`,
    reused: persisted.length === 0 && hits.size > 0,
  };
  if (currentZip) delete currentZip.pendingHits;
  window.__zipLastResult = result;
  if (primary) renderZipObject(primary.object, result.cache, primary);
};

function renderFallbackLog(logLine) {
  const log = $('build-log');
  log.replaceChildren();
  $('log-empty').style.display = 'none';
  const row = document.createElement('div');
  row.className = 'log-row';
  row.dataset.testid = 'fallback-log';
  const marker = document.createElement('span'); marker.textContent = '·';
  const name = document.createElement('span'); name.className = 'nm'; name.textContent = logLine;
  const ms = document.createElement('span'); ms.className = 'ms'; ms.textContent = 'CI pack · no clang';
  row.append(marker, name, ms);
  log.append(row);
}
function renderGccArtifact(gcc) {
  $('artifact').classList.add('show');
  $('artifact-name').textContent = `${gcc.name}@${gcc.version} (CI GCC pack)`;
  $('artifact-size').textContent = `${gcc.bytes.toLocaleString()} bytes`;
  $('artifact-sha').textContent = gcc.sha256;
  $('artifact-magic').textContent = 'source identity verified · no in-page clang, no L2 claim';
}

function renderZipObject(obj, cacheState, primary = null) {
  const tuName = primary?.tu ?? currentZip?.tus?.[0]?.name ?? '—';
  $('obj-tu').textContent = tuName;
  $('obj-size').textContent = `${obj.size} bytes`;
  $('obj-sha').textContent = obj.sha256;
  $('obj-cache').textContent = cacheState;
  $('artifact').classList.add('show');
  $('artifact-name').textContent = `${String(tuName).split('/').pop().replace(/\.(cpp|cc|c|cxx)$/i, '')}.o`;
  $('artifact-size').textContent = `${obj.size.toLocaleString()} bytes`;
  $('artifact-sha').textContent = obj.sha256;
  $('artifact-magic').textContent = 'ELF object (library TU) · cached by compile identity';
  setStatus(`ok · ${obj.size} B object`, 'ok');
}


// ---- download all files ------------------------------------------------------

function downloadBytes(name, bytes) {
  if (!bytes) return;
  const url = URL.createObjectURL(new Blob([bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes)],
    { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function downloadSingle(kind) {
  const r = window.__fullLastResult;
  if (!r?.ok || !r.artifact) return;
  if (kind === 'firmware') {
    const source = r.packaged?.bytes ?? r.artifact.bytes;
    downloadBytes(r.packaged?.name ?? r.artifact.name, source);
  } else if (kind === 'elf') {
    downloadBytes(r.artifact.name, r.artifact.bytes);
  } else if (kind === 'merged') {
    downloadBytes(r.merged.name, r.merged.bytes);
  } else if (kind === 'fs') {
    const fs = r.merged?.fs;
    downloadBytes(fs?.name ?? `${r.board}-fs.bin`, fs?.bytesBuffer);
  }
}

async function downloadAll() {
  const result = window.__fullLastResult;
  if (!result?.ok || !result.artifact) return;
  const src = $('source').value;
  // Bundle the inputs captured when the worker was dispatched, never the
  // live editor: editing a sketch after a build must not pair new source with
  // an old ELF/report. Fall back only for results produced outside runFullBuild.
  const snapshot = compiledSnapshot ?? {
    tabs: window.__fullTabs?.length ? window.__fullTabs.map((t) => ({ name: t.name, source: t.source ?? '' }))
      : [{ name: 'main.ino', source: src }],
    libs: effectiveLibKeys(), zips: [...selectedZips], options: { ...selectedOptions }, fqbn: result.fqbn,
  };
  const manifestLines = [
    ...snapshot.libs.map((k) => {
      const e = libraryRows.find((x) => libKey(x) === k);
      return e ? `${e.name}@${e.version ?? ''}` : k;
    }),
    ...snapshot.zips.map((k) => `zip:sha256:${k.slice(4)}`),
  ];
  const plan = result.plan ?? {
    fqbn: result.fqbn, flagsHash: board?.flagsHash,
    packs: (result.packs ?? []).map((p) => ({ name: p.name, bytes: p.compressedBytes, flagsHash: p.flagsHash })),
    libraries: result.libraries ?? [], zips: result.zips ?? [],
    note: 'Plan-derived build; no ABI flag is invented by the UI.',
  };
  const compiledTabs = await Promise.all(snapshot.tabs.map(async (t) => ({
    name: t.name, source: t.source, sha256: await store.sha256Hex(enc.encode(t.source)),
  })));
  const report = {
    schema: 1, generatedAt: new Date().toISOString(),
    fqbn: result.fqbn, board: result.board, family: result.family,
    tabs: compiledTabs.map((t) => ({ name: t.name, sha256: t.sha256 })),
    sourceProvenance: 'exact sketch/libraries/options captured at build dispatch, not the live editor',
    options: snapshot.options,
    tus: result.tus ?? [],
    ok: result.ok, targetNote: result.targetNote,
    fallback: result.fallback ?? null,
    provenance: 'clang.wasm reference artifact, NOT our build; real immutable packs from main dist. No engine run, no L2, no ready claim.',
    artifact: { name: result.artifact.name, size: result.artifact.size, sha256: result.artifact.sha256 },
    steps: (result.steps ?? []).map((s) => ({ name: s.name, tool: s.tool, exit: s.exit, ms: s.ms, bytes: s.bytes, sha256: s.sha256 })),
    error: result.error, cache: result.cache,
  };
  const logText = [...document.querySelectorAll('#build-log .log-row, #build-log .log-raw')]
    .map((el) => el.textContent).join('\n')
    + '\n' + [...document.querySelectorAll('#cli-output .cli-line')].map((el) => el.textContent).join('\n');
  const entries = {};
  for (const tab of (compiledTabs.length ? compiledTabs : [{ name: 'main.ino', source: src }])) {
    entries[tab.name] = fflate.strToU8(String(tab.source ?? ''));
  }
  Object.assign(entries, {
    'manifest.txt': fflate.strToU8(manifestLines.join('\n') + '\n'),
    'plan.json': fflate.strToU8(JSON.stringify(plan, null, 2) + '\n'),
    'build.log': fflate.strToU8(logText + '\n'),
    'report.json': fflate.strToU8(JSON.stringify(report, null, 2) + '\n'),
  });
  entries[result.artifact.name] = new Uint8Array(result.artifact.bytes);
  if (result.packaged?.bytes) entries[result.packaged.name] = new Uint8Array(result.packaged.bytes);
  if (result.merged?.bytes) entries[result.merged.name] = new Uint8Array(result.merged.bytes);
  // The FS image is offered as its own download; the "all files" bundle must
  // contain the very same named bytes (no re-encoding, no omission).
  if (result.merged?.fs?.bytesBuffer) {
    const fs = result.merged.fs;
    entries[fs.name ?? `${result.board}-fs.bin`] = new Uint8Array(fs.bytesBuffer);
  }
  const zipped = fflate.zipSync(entries);
  const url = URL.createObjectURL(new Blob([zipped], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'firmware-build.zip';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  window.__fullLastDownload = {
    bytes: zipped.byteLength,
    entries: Object.keys(entries),
    sourceStale: snapshotKey(snapshot) !== snapshotKey(captureBuildSnapshot()),
  };
}

// ---- init --------------------------------------------------------------------

/** Merge the authoritative registry with the local UI-only overlay. Every
 *  FQBN, core pack hash and 100-row manifest path comes from read-only main. */
/** Wire the catalog/local ZIP tiers from the same data the UI already ships.
 *  Without this the resolver's handlers saw empty globals and every catalog or
 *  local manifest line failed with E_CATALOG_MISS / E_LOCAL_STORE_MISS. */
async function loadZipTiers() {
  // The generated per-FQBN catalog is the only resolution source for the
  // catalog tier. It is produced from the same 100-row manifests and every
  // pack file is re-opened and re-hashed by packs/build-library-index.mjs.
  // web/libraries.json is a family-level version-pin document for the pack
  // builders, not a UI resolution source: it lags the per-FQBN manifests
  // (e.g. 0 of the ESP32 rows), so using it here would claim catalog hits for
  // versions the board does not actually pack.
  const rows = board?.fqbn ? (engine?.libraries?.rowsFor(board.fqbn) ?? []) : [];
  const byName = new Map();
  for (const e of rows) {
    if (byName.has(e.name)) {
      // The resolver links one version per name. Two catalog versions for one
      // board is a generator bug; surface it instead of picking silently.
      console.warn(`catalog has two versions of ${e.name} for ${board.fqbn}`);
      continue;
    }
    byName.set(e.name, e);
  }
  window.__zipCatalog = Object.fromEntries([...byName].map(([name, e]) => [name, {
    version: e.version, sha256: e.sha256, bytes: e.bytes,
    builtin: !!e.builtin, repoPath: e.repoPath,
  }]));
  window.__zipCatalogSource = {
    catalog: engine?.catalog ? 'libraries/index.json' : 'unavailable',
    fqbn: board?.fqbn ?? null,
    entries: byName.size,
  };
  window.__zipLocalStore = Object.fromEntries((uploads ?? [])
    .filter((u) => u.name && u.version)
    .map((u) => [u.name, { version: u.version, sha256: u.sha256 }]));
}

export async function initFullUI() {
  const [fqRes, overlayRes, optRes] = await Promise.all([
    fetch(assetUrl('/fqbns.json')), fetch(assetUrl('/board-runtime.json')), fetch(assetUrl('/board-options.json')),
  ]);
  if (!fqRes.ok || !overlayRes.ok || !optRes.ok) throw new Error('FQBN registry / overlay / options fetch failed');
  const registry = await fqRes.json();
  const overlay = await overlayRes.json();
  const optionManifest = await optRes.json();
  optionBoards = new Map(optionManifest.boards.map((b) => [b.fqbn, b]));
  if (registry.fqbnCount !== registry.fqbns?.length) {
    throw new Error(`registry fqbnCount ${registry.fqbnCount} != fqbns length ${registry.fqbns?.length}`);
  }
  // Core-library defaults are data, not code in this file. A missing policy
  // falls back to the embedded copy so the UI still loads, but the warning
  // makes the deployment mistake visible instead of silently changing policy.
  try {
    const policyRes = await fetch(assetUrl('/data/core-libraries.json'));
    if (policyRes.ok) corePolicy = await policyRes.json();
    else console.warn(`core-library policy unavailable (HTTP ${policyRes.status}); using embedded defaults`);
  } catch (e) {
    console.warn('core-library policy unavailable; using embedded defaults', e);
  }
  window.__fullCorePolicy = corePolicy;

  // The generated catalog is the engine's library index. A missing catalog
  // leaves catalog-tier ZIP manifests refusing by name (E_CATALOG_MISS); it
  // never falls back to the stale family-level web/libraries.json.
  let catalog = null;
  try {
    const catalogRes = await fetch(assetUrl('/libraries/index.json'));
    if (catalogRes.ok) catalog = await catalogRes.json();
    else console.warn(`library catalog unavailable (HTTP ${catalogRes.status}); catalog-tier ZIP manifests will refuse by name`);
  } catch (e) {
    console.warn('library catalog unavailable; catalog-tier ZIP manifests will refuse by name', e);
  }
  window.__fullCatalog = catalog;

  // The engine owns FQBN normalisation and library resolution. URL policy
  // stays here at the edge so the same engine works under any base path.
  engine = createEngine({
    registry, overlay, catalog, policy: corePolicy, host: compileHost,
    urlFor: (pack) => (pack.kind === 'core'
      ? assetUrl(`/packs/main/${relRepoPath(pack.repoPath).split('/').map(encodeURIComponent).join('/')}`)
      : assetUrl(`/packs/core/${pack.key}/pack.tar.br`)),
  });
  boards = engine.boards();
  // A deployment (the Pages site) may deliberately not publish a full core pack
  // because the site exceeds GitHub's 1 GB cap. Never let that turn into a 404
  // at fallback time: mark the pack unpublished, pin its board to strict, and
  // say so in the policy badge. A missing file means every pack is published
  // (the local dev server), which is the normal development case.
  let availability = null;
  try {
    const avRes = await fetch(assetUrl('/pack-availability.json'));
    if (avRes.ok) availability = await avRes.json();
  } catch (e) {
    console.warn('pack availability unavailable; assuming every referenced pack is published', e);
  }
  window.__fullPackAvailability = availability;
  const unpublished = new Map((availability?.unpublished ?? []).map((u) => [u.key, u]));
  const unpublishedByFqbn = new Map((availability?.unpublished ?? []).map((u) => [u.fqbn, u]));
  for (const b of boards) {
    const unavailable = unpublishedByFqbn.get(b.fqbn);
    const missing = [];
    for (const p of b.packs ?? []) {
      // A by-FQBN unpublished entry names the board's FULL pack only: it
      // must never unpublish the pruned pack (that left the board with no
      // core pack at all on Pages). By-key entries apply to their pack.
      const u = unpublished.get(p.key) ?? (p.kind !== 'pruned' ? unavailable : null);
      if (!u) continue;
      p.published = false;
      p.unavailableReason = u.reason ?? availability?.reason ?? null;
      if (p.kind !== 'pruned') missing.push(p);
    }
    b.fallbackUnavailable = missing.length
      ? { keys: missing.map((p) => p.key), reason: missing[0].unavailableReason }
      : null;
  }
  overlays = new Map(overlay.boards?.map((b) => [b.fqbn, b]) ?? []);
  window.__fullBoards = boards;
  window.__fullRegistry = registry;
  window.__fullEngine = engine;
  fillFqbnSelect();

  uploads = await store.listUploads();
  window.__fullUploads = uploads;
  // Core-pack policy is a user/integration choice, persisted like the board.
  // Precedence: explicit ?strictPacks=0|1, then the saved setting, then the
  // default (fallback allowed).
  const queryStrict = /(?:^|[?&])strictPacks=([01])(?:&|$)/.exec(location.search)?.[1];
  const savedStrict = await store.getState('strict-packs');
  window.__fullAllowFullFallback = queryStrict !== undefined
    ? queryStrict !== '1'
    : savedStrict === undefined ? window.__fullAllowFullFallback : savedStrict !== true;
  $('strict-packs').checked = window.__fullAllowFullFallback === false;
  renderPackPolicy();
  $('strict-packs').addEventListener('change', async (e) => {
    window.__fullAllowFullFallback = !e.target.checked;
    await store.putState('strict-packs', e.target.checked);
    renderPackPolicy();
  });
  selectedZips = new Set((await store.getState('zips')) ?? []);
  const saved = await store.getState('fqbn');
  const initial = boards.find((b) => b.fqbn === saved) ?? boards[0];
  // First load keeps the legacy bench's default freestanding source intact;
  // an explicit FQBN/example change is what loads a demo.
  await selectFqbn(initial.fqbn, { preserveSource: true });
  await loadZipTiers();

  $('fqbn').addEventListener('change', (e) => {
    selectFqbn(e.target.value).then(loadZipTiers).catch(console.error);
  });
  $('source').addEventListener('input', () => {
    if ($('source').value !== lastLoadedSource) pristineSource = false;
    syncActiveTab();
    // Persist edited source so a reload restores the SAME sketch and reuses
    // its cached artifact. Multi-tab state is saved by syncActiveTab(); the
    // single-tab case needs the draft key explicitly.
    if (board?.fqbn) store.putState(`draft:${board.fqbn}`, $('source').value).catch(() => {});
  });
  $('example').addEventListener('change', async (e) => {
    exampleKey = e.target.value;
    pristineSource = false;
    if (exampleKey === 'custom') {
      const draft = await store.getState(`draft:${board.fqbn}`);
      $('source').value = draft ?? $('source').value;
    } else {
      lastLoadedSource = DEMOS[exampleKey].source;
      $('source').value = lastLoadedSource;
      tabs = [{ name: 'main.ino', source: lastLoadedSource }];
      activeTab = 'main.ino';
      renderTabs();
      await store.putState(`tabs:${board.fqbn}`, { tabs, activeTab });
    }
    await store.putState('example', exampleKey);
  });
  dataFiles = (await store.getState('data-files')) ?? [];
  window.__fullSetTabs = async (list, newActive = list[0]?.name) => {
    tabs = list;
    activeTab = newActive;
    $('source').value = tabs.find((t) => t.name === activeTab)?.source ?? '';
    await store.putState(`tabs:${board?.fqbn ?? 'default'}`, { tabs, activeTab });
    renderTabs();
  };
  window.__fullSetDataFiles = async (files) => {
    dataFiles = files;
    await store.putState('data-files', dataFiles);
    renderDataFiles();
  };
  window.__ideHooks = {
    getBoard: () => board,
    setBoard: async (fqbn) => {
      const sel = $('fqbn');
      if (!sel) throw new Error('FQBN selector not found');
      sel.value = fqbn;
      sel.dispatchEvent(new Event('change'));
      while (fqbnSwitchPromise) {
        try { await fqbnSwitchPromise; } catch { break; }
      }
      return board;
    },
    getTabs: () => tabs.map((t) => ({ name: t.name, source: t.source })),
    getActiveTab: () => activeTab,
    setTabs: (list, newActive) => window.__fullSetTabs(list, newActive),
    getSelectedLibs: () => [...selectedLibs],
    setSelectedLibs: (names) => {
      selectedLibs = new Set(names ?? []);
      renderLibraries();
    },
    build: async () => {
      await runFullBuild();
      return lastResult;
    },
    getLastResult: () => lastResult,
    getWorker: () => libraryWorker,
    flashSerial: (onProgress) => flashResultViaWebSerial(lastResult, onProgress),
    setStatus,
    showNamed,
  };
  renderDataFiles();
  $('fs-file').addEventListener('change', async (e) => {
    for (const file of e.target.files ?? []) {
      const bytes = await file.arrayBuffer();
      dataFiles = dataFiles.filter((x) => x.name !== file.name);
      dataFiles.push({ name: file.name, bytes });
    }
    await store.putState('data-files', dataFiles);
    renderDataFiles();
  });
  $('fs-demo').addEventListener('click', async () => {
    dataFiles = [{ name: 'hello.txt', bytes: new TextEncoder().encode('hello from spiffs\n').buffer }];
    await store.putState('data-files', dataFiles);
    renderDataFiles();
  });
  // Top compiler backend slider: Clang WASM (70 boards) <-> AVR GCC-WASM
  // (served via Cloudflare Worker CORS proxy, or local /toolchain/gcc-avr when present).
  window.__fullGccAvrLocal = false;
  const applyCompilerBackend = (mode) => {
    const next = mode === 'gcc' ? 'gcc' : 'clang';
    window.__fullCompilerBackend = next;
    try { localStorage.setItem('compiler-backend', next); } catch {}
    const toggle = $('compiler-backend-toggle');
    if (toggle) {
      toggle.disabled = false;
      toggle.checked = next === 'gcc';
    }
    const lblGcc = $('lbl-gcc');
    if (lblGcc) {
      lblGcc.textContent = window.__fullGccAvrLocal ? 'GCC-WASM (AVR local)' : 'GCC-WASM (AVR)';
      lblGcc.setAttribute('aria-disabled', 'false');
    }
    $('lbl-clang')?.classList.toggle('active', next === 'clang');
    $('lbl-gcc')?.classList.toggle('active', next === 'gcc');
    const note = $('compiler-backend-note');
    if (note) {
      note.textContent = next === 'gcc'
        ? (window.__fullGccAvrLocal
          ? 'Active: AVR GCC-WASM 7.3.0 (local bundle) · exact arduino-cli SHA · GPL-3.0'
          : 'Active: AVR GCC-WASM 7.3.0 (CF Worker CDN · 14.3 MB cached) · exact arduino-cli SHA · GPL-3.0')
        : 'Active: clang.wasm 22.1.4 · 70/70 boards · Apache-2.0 · AVR GCC-WASM ready via CF CDN';
    }
  };
  window.__fullSetCompilerBackend = applyCompilerBackend;
  let initialBackend = 'clang';
  try { initialBackend = localStorage.getItem('compiler-backend') || 'clang'; } catch {}
  applyCompilerBackend(initialBackend);
  fetch('/toolchain/gcc-avr/status.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((st) => {
      if (st?.available) {
        window.__fullGccAvrLocal = true;
        applyCompilerBackend(window.__fullCompilerBackend);
      }
    })
    .catch(() => {});
  $('compiler-backend-toggle')?.addEventListener('change', (e) => {
    applyCompilerBackend(e.target.checked ? 'gcc' : 'clang');
    refreshBundleStatus();
  });
  $('lbl-clang')?.addEventListener('click', () => {
    applyCompilerBackend('clang');
    refreshBundleStatus();
  });
  $('lbl-gcc')?.addEventListener('click', () => {
    applyCompilerBackend('gcc');
    refreshBundleStatus();
  });

  // Bundle ZIP status, SHA-256 verification, and opt-in update notification banner.
  let pendingBundleUpdate = null;
  let bundleCheckSeq = 0;
  const dismissedUpdates = new Set();
  const updatePill = (text, kind = '') => {
    const el = $('bundle-status');
    if (!el) return;
    el.textContent = text;
    el.className = kind ? `pill ${kind}` : 'pill';
  };
  const showUpdateBanner = (info) => {
    pendingBundleUpdate = info;
    const banner = $('bundle-update-banner');
    const txt = $('bundle-update-text');
    if (!banner || !txt) return;
    const key = `${info.latest.slot}@${info.latest.version}:${info.latest.sha256}`;
    if (dismissedUpdates.has(key)) {
      banner.hidden = true;
      return;
    }
    txt.textContent =
      `New engine bundle available for ${info.latest.slot}: v${info.cached.version} → v${info.latest.version} `
      + `(sha256 ${info.latest.sha256.slice(0, 10)}…). Update now or keep using your cached version?`;
    banner.hidden = false;
  };
  const hideUpdateBanner = () => {
    const banner = $('bundle-update-banner');
    if (banner) banner.hidden = true;
  };
  const showQuotaBanner = (msg) => {
    const banner = $('bundle-quota-banner');
    const txt = $('bundle-quota-text');
    if (txt && msg) txt.textContent = msg;
    if (banner) banner.hidden = false;
  };
  const hideQuotaBanner = () => {
    const banner = $('bundle-quota-banner');
    if (banner) banner.hidden = true;
  };
  const updateBundleProgress = (p) => {
    const fill = $('progress-fill');
    const detail = $('progress-detail');
    const pct = $('progress-percent');
    if (fill) fill.style.width = `${p.pct}%`;
    if (pct) pct.textContent = `${p.pct}%`;
    if (detail) {
      if (p.phase === 'download') {
        const via = p.originKind === 'local' ? ' (local frontend)' : '';
        detail.textContent = p.total > 0
          ? `Downloading ${p.filename}${via} (${formatBytes(p.loaded)} / ${formatBytes(p.total)})…`
          : `Downloading ${p.filename}${via} (${formatBytes(p.loaded)})…`;
      } else if (p.phase === 'verify') {
        detail.textContent = `Verifying SHA-256 for ${p.filename}…`;
      } else if (p.phase === 'store') {
        detail.textContent = `Caching verified ${p.filename}…`;
      } else {
        detail.textContent = `Verified & cached ${p.filename} (sha256 ${p.sha256.slice(0, 10)}…)`;
      }
    }
  };
  const runBundleDownload = async (entry) => {
    const btn = $('bundle-update-now');
    if (btn) btn.disabled = true;
    hideQuotaBanner();
    updatePill(`downloading ${entry.slot} v${entry.version}…`, 'warn');
    try {
      const { meta } = await downloadAndCacheBundle({
        entry,
        onProgress: updateBundleProgress,
      });
      pendingBundleUpdate = null;
      hideUpdateBanner();
      updatePill(`cached ${meta.slot} v${meta.version}`, 'ok');
      setStatus(`bundle updated · ${meta.slot} v${meta.version} (${formatBytes(meta.size)})`, 'ok');
    } catch (err) {
      window.__bundleLastError = err instanceof Error ? err.message : String(err);
      if (err instanceof BundleQuotaError) {
        updatePill('worker limit (429)', 'fail');
        showQuotaBanner(err.message);
      } else if (err instanceof BundleIntegrityError) {
        updatePill('SHA-256 mismatch!', 'fail');
      } else {
        updatePill('bundle error', 'fail');
      }
      setStatus(window.__bundleLastError, 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  };
  const refreshBundleStatus = async () => {
    const seq = ++bundleCheckSeq;
    const fqbn = $('fqbn')?.value || '';
    const board = (typeof boards !== 'undefined' ? boards.find((b) => b.fqbn === fqbn) : null) || null;
    const backend = window.__fullCompilerBackend === 'gcc' ? 'gcc' : 'clang';
    const family = resolveBundleFamily(board?.family || '', fqbn);
    const cached = getCachedBundleMeta(backend, family);
    if (cached) {
      updatePill(`cached ${cached.slot} v${cached.version}`, 'ok');
    } else {
      updatePill(`bundle: ${backend}-${family} (not cached)`);
    }
    const check = await checkBundleUpdate(backend, family);
    if (seq !== bundleCheckSeq) return;
    if (check.status === 'update-available') {
      hideQuotaBanner();
      updatePill(`update v${check.latest.version} available`, 'warn');
      showUpdateBanner(check);
    } else if (check.status === 'up-to-date') {
      hideUpdateBanner();
      hideQuotaBanner();
      updatePill(`cached ${check.cached.slot} v${check.cached.version}`, 'ok');
    } else if (check.status === 'none' && check.latest) {
      hideUpdateBanner();
      hideQuotaBanner();
      updatePill(`ready: ${check.latest.slot} v${check.latest.version}`);
    } else if (check.status === 'quota-exceeded') {
      hideUpdateBanner();
      updatePill(check.cached ? `429 · using v${check.cached.version}` : 'worker limit (429)', 'fail');
      showQuotaBanner(check.error);
    } else if (check.status === 'offline' && check.cached) {
      hideUpdateBanner();
      updatePill(`offline · using v${check.cached.version}`, 'warn');
    } else {
      hideUpdateBanner();
    }
  };
  const triggerLocalBundlePicker = () => $('bundle-local-zip-input')?.click();
  $('bundle-local-zip-btn')?.addEventListener('click', triggerLocalBundlePicker);
  $('bundle-quota-load-local')?.addEventListener('click', triggerLocalBundlePicker);
  $('bundle-quota-dismiss')?.addEventListener('click', hideQuotaBanner);
  $('bundle-local-zip-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const fqbn = $('fqbn')?.value || '';
    const board = (typeof boards !== 'undefined' ? boards.find((b) => b.fqbn === fqbn) : null) || null;
    const backend = window.__fullCompilerBackend === 'gcc' ? 'gcc' : 'clang';
    const family = resolveBundleFamily(board?.family || '', fqbn);
    const expectedPrompt = window.prompt(
      `SHA-256 verification for ${file.name}:\nLeave blank to verify against release SHA256SUMS.txt, or paste the expected 64-hex SHA-256:`,
      '',
    );
    if (expectedPrompt === null) return;
    updatePill('verifying local ZIP…', 'warn');
    try {
      const { meta } = await importLocalBundleZip({
        file,
        backend,
        family,
        expectedSha256: expectedPrompt.trim() || null,
        onProgress: updateBundleProgress,
      });
      hideQuotaBanner();
      hideUpdateBanner();
      updatePill(`cached ${meta.slot} v${meta.version} (local)`, 'ok');
      setStatus(`local bundle verified & cached · sha256 ${meta.sha256.slice(0, 12)}…`, 'ok');
    } catch (err) {
      updatePill(err instanceof BundleIntegrityError ? 'SHA-256 mismatch!' : 'local ZIP error', 'fail');
      setStatus(err instanceof Error ? err.message : String(err), 'err');
    }
  });
  $('bundle-update-now')?.addEventListener('click', () => {
    if (pendingBundleUpdate?.latest) runBundleDownload(pendingBundleUpdate.latest);
  });
  $('bundle-update-later')?.addEventListener('click', () => {
    if (pendingBundleUpdate?.latest) {
      const l = pendingBundleUpdate.latest;
      dismissedUpdates.add(`${l.slot}@${l.version}:${l.sha256}`);
    }
    hideUpdateBanner();
  });
  $('fqbn')?.addEventListener('change', () => {
    refreshBundleStatus();
  });
  const ensureBundleForBuild = async (backend, family) => {
    if (await hasCachedBundle(backend, family)) return true;
    const slot = `${backend}-${family}`;
    hideQuotaBanner();
    setStatus(`Downloading ${slot} bundle ZIP…`, 'busy');
    updatePill(`downloading ${slot}…`, 'warn');
    try {
      const manifest = await fetchLatestManifest();
      const entry = pickBundleEntry(manifest, backend, family);
      if (!entry) {
        updatePill('bundle unavailable', 'fail');
        setStatus(`No release bundle ZIP found for ${slot} in v${manifest.version}`, 'err');
        return false;
      }
      const { meta } = await downloadAndCacheBundle({
        entry,
        onProgress: updateBundleProgress,
      });
      hideUpdateBanner();
      updatePill(`cached ${meta.slot} v${meta.version}`, 'ok');
      setStatus(`bundle ready · ${meta.slot} v${meta.version} (${formatBytes(meta.size)})`, 'ok');
      return true;
    } catch (err) {
      if (err instanceof BundleQuotaError) {
        updatePill('worker limit (429)', 'fail');
        showQuotaBanner(err.message);
      } else if (err instanceof BundleIntegrityError) {
        updatePill('SHA-256 mismatch!', 'fail');
      } else {
        updatePill('bundle error', 'fail');
      }
      setStatus(err instanceof Error ? err.message : String(err), 'err');
      return false;
    }
  };
  window.__bundleManager = { refreshBundleStatus, runBundleDownload, importLocalBundleZip, ensureBundleForBuild, resolveBundleFamily };
  refreshBundleStatus();

  $('build-firmware').addEventListener('click', () => runFullBuild());
  $('lib-filter').addEventListener('input', renderLibraries);
  $('lib-applicable-only').addEventListener('change', renderLibraries);
  $('zip-file').addEventListener('change', async (e) => {
    schedulePrewarm(libraryWorker);
    const file = e.target.files?.[0];
    clearNamed();
    currentZip = null;
    window.__zipActive = false;
    $('zip-run').disabled = true;
    $('resolved-name').textContent = '—';
    $('resolved-files').textContent = '—';
    $('cache-key').textContent = '—';
    if (!file) {
      zipBytes = null; zipSha = null;
      $('zip-hash').textContent = '—';
      $('resolve').disabled = true;
      return;
    }
    zipBytes = new Uint8Array(await file.arrayBuffer());
    zipSha = await store.sha256Hex(zipBytes);
    $('zip-hash').textContent = `${zipSha} (${zipBytes.byteLength.toLocaleString()} bytes)`;
    if (!$('manifest').value.trim()) $('manifest').value = `zip:sha256:${zipSha}\n`;
    $('resolve').disabled = false;
    setStatus('ZIP selected · verify to add', 'warn');
  });
  $('resolve').addEventListener('click', resolveZip);
  $('zip-run').addEventListener('click', zipRun);
  $('download-all').addEventListener('click', downloadAll);
  $('download-firmware').addEventListener('click', () => downloadSingle('firmware'));
  $('download-elf').addEventListener('click', () => downloadSingle('elf'));
  $('download-merged').addEventListener('click', () => downloadSingle('merged'));
  $('download-fs').addEventListener('click', () => downloadSingle('fs'));
  $('flash-serial')?.addEventListener('click', async () => {
    if (!lastResult?.ok) return;
    const btn = $('flash-serial');
    btn.disabled = true;
    try {
      setStatus('Connecting to board via Web Serial…', 'busy');
      const info = await flashResultViaWebSerial(lastResult, (pct, msg) => {
        setStatus(`${msg} (${pct}%)`, 'busy');
      });
      setStatus(`Flashed ${info.bytes} B (${info.family}) via Web Serial`, 'ok');
    } catch (e) {
      showNamed({ code: 'E_WEB_SERIAL', message: e.message });
    } finally {
      btn.disabled = !lastResult?.ok;
    }
  });
  $('backtrace-decode')?.addEventListener('click', () => {
    const box = $('backtrace-result');
    if (!box) return;
    box.replaceChildren();
    if (!lastResult?.ok || !lastResult.artifact?.bytes) {
      box.textContent = 'Build a firmware first.';
      return;
    }
    const elfBytes = new Uint8Array(lastResult.artifact.bytes);
    const input = $('backtrace-input')?.value ?? '';
    let rows = null;
    try {
      rows = parseDebugLine(elfBytes, { allowPartial: true });
    } catch (e) {
      rows = null;
      if (e.code !== 'E_NO_DEBUG_LINE') {
        box.textContent = `Decode failed: ${e.code ? `${e.code}: ` : ''}${e.message}`;
        return;
      }
    }
    if (rows) {
      const decoded = decodeBacktrace(input, rows);
      if (!decoded.length) {
        box.textContent = 'No 0x… addresses found in the pasted text.';
        return;
      }
      for (const d of decoded) {
        const row = document.createElement('div');
        row.className = 'lib-row';
        const nm = document.createElement('span');
        nm.className = 'nm';
        nm.textContent = `${d.pc} → ${d.file ? `${d.file}:${d.line}` : '(unresolved)'}`;
        row.append(nm);
        box.append(row);
      }
      if (rows.skippedUnits) {
        const note = document.createElement('p');
        note.className = 'subtle';
        note.textContent = `${rows.skippedUnits} DWARF v5 line-program units were skipped (partial coverage; v2–v4 units decoded).`;
        box.append(note);
      }
      return;
    }
    // No DWARF line info (AVR plan ELFs): resolve by symbol table instead of
    // guessing, and say exactly what was used.
    const decoded = decodeBacktraceSymbols(input, parseElfSymbols(elfBytes));
    if (!decoded.length) {
      box.textContent = 'No 0x… addresses found in the pasted text.';
      return;
    }
    const note = document.createElement('p');
    note.className = 'subtle';
    note.textContent = 'This ELF has no .debug_line (no DWARF in the AVR plan build) — resolved from .symtab: function + offset, not file:line.';
    box.append(note);
    for (const d of decoded) {
      const row = document.createElement('div');
      row.className = 'lib-row';
      const nm = document.createElement('span');
      nm.className = 'nm';
      nm.textContent = `${d.pc} → ${d.symbol ? `${d.symbol}+0x${d.offset.toString(16)}${d.section ? ` (${d.section})` : ''}` : '(unresolved)'}`;
      row.append(nm);
      box.append(row);
    }
  });
  // NOTE: the ZIP/library worker is deliberately NOT pre-warmed at page
  // load — a second compiled clang.wasm costs ~200 MB RAM for a rare path.
  // It is warmed lazily on first ZIP file selection (below).
}

if (typeof window !== 'undefined' && location.search.includes('mode=check')) {
  window.__fullCheckMode = true;
}
