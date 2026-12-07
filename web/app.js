// UI glue for the FQBN-based firmware UI: one worker, one build per press of
// "Build board firmware". Never reuses an artifact after a failed build: the
// worker sends artifact=null on failure and this renderer hides the artifact.

const resultHooks = [];
export function onResult(fn) { resultHooks.push(fn); }

const $ = (id) => document.getElementById(id);
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });

let nextId = 0;
let pending = null;
window.__lastResult = null;
window.__buildCount = 0;

function setProgress(percent, detail) {
  $('progress-fill').style.width = `${Math.min(100, Math.max(0, percent))}%`;
  $('progress-percent').textContent = `${percent}%`;
  $('progress-detail').textContent = detail;
}

function setStatus(text, cls = '') {
  $('status').textContent = text;
  $('status').className = `pill ${cls}`.trim();
}

function clearArtifact() {
  $('artifact').classList.remove('show');
  $('artifact-size').textContent = '—';
  $('artifact-sha').textContent = '—';
  $('artifact-magic').textContent = '—';
  $('merged-artifact').classList.remove('show');
  $('merged-size').textContent = '—';
  $('merged-sha').textContent = '—';
  $('merged-magic').textContent = '—';
  $('merged-app').textContent = '—';
}

function renderLog(result) {
  const log = $('build-log');
  log.replaceChildren();
  $('log-empty').style.display = 'none';
  for (const step of result.steps ?? []) {
    const row = document.createElement('div');
    row.className = `log-row${step.trapped || step.exit !== 0 ? (step.fatal ? ' fail' : ' warn') : ''}`;
    const marker = document.createElement('span');
    marker.textContent = step.fatal && step.exit !== 0 ? '!' : (step.exit === 0 ? '·' : '?');
    const name = document.createElement('span');
    name.className = 'nm';
    name.textContent = `${step.name} · exit ${step.exit}${step.trapped ? ' · trapped' : ''}`;
    const ms = document.createElement('span');
    ms.className = 'ms';
    ms.textContent = `${step.ms} ms${step.bytes !== null ? ` · ${step.bytes} B` : ''}`;
    row.append(marker, name, ms);
    log.append(row);
    if (step.stderr) {
      const pre = document.createElement('pre');
      pre.className = `log-raw${step.fatal ? '' : ' warn'}`;
      pre.dataset.testid = step.fatal ? 'stderr' : 'stderr-warning';
      pre.textContent = step.stderr; // exact stderr, no paraphrase
      log.append(pre);
    }
    if (step.thrown) {
      const pre = document.createElement('pre');
      pre.className = 'log-raw';
      pre.textContent = step.thrown;
      log.append(pre);
    }
  }
  if (result.error?.stderr && !(result.steps ?? []).some(s => s.stderr === result.error.stderr)) {
    const pre = document.createElement('pre');
    pre.className = 'log-raw';
    pre.dataset.testid = 'stderr';
    pre.textContent = result.error.stderr;
    log.append(pre);
  }
}

function renderResult(result) {
  window.__lastResult = result;
  window.__buildCount++;
  pending = null;
  // Render the step log FIRST: result hooks (full-ui clickable diagnostics)
  // append into #build-log, and renderLog's replaceChildren() would wipe them.
  renderLog(result);
  for (const fn of resultHooks) {
    try { fn(result); } catch (e) { console.error('result hook', e); }
  }
  $('build-firmware').disabled = false;
  setProgress(100, `finished in ${result.totalMs} ms`);

  const c = result.cache ?? {};
  $('cache-clang').textContent = c.clang ?? '—';
  $('cache-source').textContent = c.source ?? '—';
  $('cache-steps').textContent = String(c.compileSteps ?? 0);
  $('cache-module').textContent = c.moduleDownloadMs !== undefined
    ? `download ${c.moduleDownloadMs} ms · compile ${c.moduleCompileMs} ms` : '—';
  $('cache-vfs').textContent = c.vfsFiles ? `${c.vfsFiles} files · ${c.vfsMs} ms` : '—';
  $('cache-packs').textContent = c.packs ?? '—';
  $('cache-sysroot').textContent = c.sysroot ?? '—';
  $('cache-wasi').textContent = c.imports ?? '—';
  if (result.ok && result.artifact) {
    const a = result.artifact;
    $('artifact').classList.add('show');
    $('artifact-name').textContent = a.name;
    $('artifact-size').textContent = `${a.size.toLocaleString()} bytes`;
    $('artifact-sha').textContent = a.sha256;
    $('artifact-magic').textContent = `0x${a.magic} (ELF)`
      + (a.machine !== undefined ? ` · machine ${a.machine}` : '');
    setStatus(`ok · ${a.size} B`, 'ok');
    if (result.merged) {
      const m = result.merged;
      $('merged-artifact').classList.add('show');
      $('merged-name').textContent = m.name;
      $('merged-size').textContent = `${m.size.toLocaleString()} bytes`;
      $('merged-sha').textContent = m.sha256;
      $('merged-magic').textContent = `app.bin 0x${m.appBinMagic} (0xE9) · merged padded 0xff`;
      $('merged-app').textContent = `${m.appBinBytes} B · ${m.appBinSha256.slice(0, 16)}…`;
    }
  } else {
    clearArtifact();
    setStatus(`FAILED · ${result.error?.message ?? 'unknown error'}`, 'fail');
  }
  if (result.targetNote) {
    const p = document.createElement('div');
    p.className = 'log-row warn';
    const n = document.createElement('span'); n.textContent = 'i';
    const t = document.createElement('span');
    t.className = 'nm'; t.textContent = result.targetNote;
    const blank = document.createElement('span');
    p.append(n, t, blank);
    $('build-log').append(p);
  }
}

/** Send a board build to the single shared worker from the full FQBN UI. */
export function postBuild(msg) {
  if (pending) return null;
  const id = ++nextId;
  pending = id;
  $('build-firmware').disabled = true;
  $('log-empty').style.display = '';
  $('build-log').replaceChildren();
  clearArtifact();
  setStatus('running', 'warn');
  setProgress(0, `starting ${msg.cfg?.fqbn ?? msg.fqbn ?? 'board build'}`);
  worker.postMessage({ type: 'build', id, ...msg });
  return id;
}

/** Ask a build worker to compile clang.wasm + mount the include VFS during
 *  idle time after page load, so the first Build click does not pay the
 *  ~0.7-1.5 s compileStreaming cost. Best effort: failures are silent here
 *  (the first real build retries and reports through the normal path). */
export function schedulePrewarm(w) {
  const run = () => {
    try { w.postMessage({ type: 'prewarm' }); } catch { /* worker gone */ }
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 3000 });
  else setTimeout(run, 1000);
}

worker.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'prewarmed') {
    window.__prewarmed = msg;
    return;
  }
  if (!pending || msg.id !== pending) return;
  if (msg.type === 'progress') {
    setProgress(msg.percent, msg.detail);
    return;
  }
  if (msg.type === 'result') renderResult(msg);
};

worker.onerror = (event) => {
  // A worker that dies mid-build never posts a result. Without clearing the
  // pending id here the build button stays disabled forever and a stale
  // artifact/download affordance survives a crashed build. Report a real
  // failed result through the normal hook so every renderer invalidates.
  const id = pending;
  const message = String(event?.message ?? 'worker error');
  if (id != null) {
    pending = null;
    renderResult({
      type: 'result', id, ok: false, steps: [], artifact: null, merged: null,
      error: { step: 'worker', exit: null, message, stderr: '' }, totalMs: 0,
    });
  }
  $('build-firmware').disabled = false;
  setStatus(`worker error: ${message}`, 'fail');
  setProgress(100, message);
  clearArtifact();
  if (typeof event?.preventDefault === 'function') event.preventDefault();
};

schedulePrewarm(worker);

// Full firmware UI (FQBN, board options, demos, library manager, ZIP persistence,
// downloads). It is the only public compile path.
import('./full-ui.js').then((m) => m.initFullUI()).catch((e) => {
  console.error('full UI init failed', e);
  const note = document.getElementById('draft-note');
  if (note) note.textContent = `full UI unavailable: ${e.message}`;
});
