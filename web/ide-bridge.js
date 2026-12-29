/**
 * Wires the borrowed cpq/stm32 IDE features cleanly onto the existing page:
 *   1. URL-hash project sharing (web/share.js)
 *   2. Live -fsyntax-only diagnostics (web/syntax-check.js)
 *   3. WebUSB ST-LINK / J-Link flashing for STM32 (web/flasher.js + web/stm32-flash.js)
 *   4. Cortex-M SWD debugger panel (web/swd-debug.js)
 *   5. window.ide programmatic automation API (web/ide-api.js)
 */
import { encodeShareState, buildShareUrl, readShareStateFromLocation, decodeShareState } from './share.js';
import { createLiveSyntaxChecker, jumpTextareaToLine, summarizeDiagnostics } from './syntax-check.js';
import { flashStm32ViaWebUsb } from './flasher.js';
import { SwdSession } from './swd-debug.js';
import { installIdeApi } from './ide-api.js';

const $ = (id) => document.getElementById(id);
const swd = new SwdSession();

function waitForHooks(timeoutMs = 10000) {
  return new Promise((resolve) => {
    if (window.__ideHooks) return resolve(window.__ideHooks);
    const deadline = Date.now() + timeoutMs;
    const t = setInterval(() => {
      if (window.__ideHooks) {
        clearInterval(t);
        resolve(window.__ideHooks);
      } else if (Date.now() > deadline) {
        clearInterval(t);
        resolve(null);
      }
    }, 50);
  });
}

function getSharePayload(hooks) {
  const board = hooks?.getBoard?.();
  return {
    fqbn: board?.fqbn ?? $('fqbn')?.value ?? '',
    libs: hooks?.getSelectedLibs?.() ?? [],
    tabs: hooks?.getTabs?.() ?? [{ name: 'main.ino', source: $('source')?.value ?? '' }],
    activeTab: hooks?.getActiveTab?.() ?? 'main.ino',
    breakpoints: swd.cpu ? [...swd.cpu.breakpoints.keys()] : [],
  };
}

async function applyShareState(state, hooks) {
  if (!state) return false;
  if (state.fqbn && hooks?.setBoard) {
    try { await hooks.setBoard(state.fqbn); } catch (e) { console.warn('[share] setBoard failed:', e); }
  }
  if (Array.isArray(state.tabs) && state.tabs.length && hooks?.setTabs) {
    await hooks.setTabs(state.tabs, state.activeTab || state.tabs[0].name);
  }
  if (Array.isArray(state.libs) && hooks?.setSelectedLibs) {
    hooks.setSelectedLibs(state.libs);
  }
  return true;
}

function renderSyntaxState({ status, diagnostics = [], error, ms }) {
  const pill = $('syntax-status');
  const box = $('syntax-diags');
  if (pill) {
    const sum = summarizeDiagnostics(diagnostics);
    if (status === 'checking') {
      pill.textContent = 'checking…';
      pill.className = 'pill warn';
    } else if (status === 'ok') {
      pill.textContent = `ok (${ms ?? 0}ms)`;
      pill.className = 'pill ok';
    } else if (status === 'issues') {
      pill.textContent = `${sum.errors} err · ${sum.warnings} warn`;
      pill.className = sum.errors ? 'pill fail' : 'pill warn';
    } else if (status === 'error') {
      pill.textContent = 'check error';
      pill.className = 'pill fail';
    } else {
      pill.textContent = status || 'idle';
      pill.className = 'pill';
    }
  }
  if (!box) return;
  box.replaceChildren();
  if (error) {
    box.textContent = error;
    return;
  }
  for (const d of diagnostics.slice(0, 20)) {
    const row = document.createElement('div');
    row.style.cursor = 'pointer';
    row.style.padding = '2px 4px';
    row.style.borderBottom = '1px solid #1a2433';
    row.style.color = d.severity === 'error' ? 'var(--err)' : d.severity === 'warning' ? 'var(--warn)' : 'var(--muted)';
    row.textContent = `${d.severity.toUpperCase()} L${d.line}:${d.col} — ${d.message}`;
    row.addEventListener('click', () => jumpTextareaToLine($('source'), d.line, d.col));
    box.append(row);
  }
}

function logSwd(msg) {
  const out = $('swd-output');
  if (out) out.textContent = typeof msg === 'string' ? msg : JSON.stringify(msg, null, 2);
}

function setSwdButtons(connected) {
  for (const id of ['swd-disconnect', 'swd-halt', 'swd-resume', 'swd-step', 'swd-reset-halt', 'swd-regs', 'swd-faults', 'swd-bp-add', 'swd-bp-clear']) {
    const el = $(id);
    if (el) el.disabled = !connected;
  }
  const st = $('swd-status');
  if (st) {
    st.textContent = connected ? `connected (${swd.probe?.kind ?? 'swd'})` : 'disconnected';
    st.className = connected ? 'pill ok' : 'pill';
  }
}

function runWorkerSyntaxCheck(hooks, source, reqId) {
  const worker = hooks?.getWorker?.();
  if (!worker) return Promise.resolve({ ok: true, diagnostics: [], ms: 0 });
  const board = hooks.getBoard?.();
  const filename = hooks.getActiveTab?.() ?? 'main.ino';
  return new Promise((resolve) => {
    const onMsg = (ev) => {
      const m = ev.data ?? {};
      if (m.type === 'syntax-check-result' && m.id === `syn-${reqId}`) {
        worker.removeEventListener('message', onMsg);
        resolve({ ok: m.ok, stderr: m.stderr ?? '', ms: m.ms ?? 0 });
      }
    };
    worker.addEventListener('message', onMsg);
    const corePack = board?.packs?.find((p) => p.kind === 'core') ?? null;
    worker.postMessage({
      type: 'syntax-check',
      id: `syn-${reqId}`,
      source,
      filename,
      family: board?.family ?? 'avr',
      fqbn: board?.fqbn ?? '',
      corePack,
    });
  });
}

async function init() {
  const hooks = await waitForHooks();

  // 1. Live syntax checker (3s after typing pauses)
  const checker = createLiveSyntaxChecker({
    delayMs: 3000,
    runCheck: (source, reqId) => runWorkerSyntaxCheck(hooks, source, reqId),
    onUpdate: renderSyntaxState,
  });
  $('live-check-toggle')?.addEventListener('change', (e) => checker.setEnabled(e.target.checked));
  $('source')?.addEventListener('input', () => checker.schedule(() => $('source')?.value ?? ''));

  // 2. URL-hash project sharing
  $('share-link')?.addEventListener('click', async () => {
    try {
      const url = await buildShareUrl(getSharePayload(hooks));
      history.replaceState(null, '', await encodeShareState(getSharePayload(hooks)));
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
      hooks?.setStatus?.('Share link copied to clipboard', 'ok');
    } catch (e) {
      hooks?.showNamed?.({ code: 'E_SHARE', message: e.message });
    }
  });

  const shared = await readShareStateFromLocation();
  if (shared) await applyShareState(shared, hooks);

  // 3. SWD Flash & Debug panel
  const connectHandler = (kind) => async () => {
    try {
      logSwd(`Connecting to ${kind.toUpperCase()} via WebUSB…`);
      const info = await swd.connect(kind);
      const last = hooks?.getLastResult?.();
      if (last?.artifact?.bytes) swd.setElfBytes(last.artifact.bytes);
      setSwdButtons(true);
      logSwd(info);
    } catch (e) {
      setSwdButtons(false);
      logSwd(`Connect error: ${e.message}`);
    }
  };
  $('swd-connect-stlink')?.addEventListener('click', connectHandler('stlink'));
  $('swd-connect-jlink')?.addEventListener('click', connectHandler('jlink'));
  $('swd-disconnect')?.addEventListener('click', async () => {
    await swd.disconnect();
    setSwdButtons(false);
    logSwd('Disconnected.');
  });

  const flashHandler = (kind) => async () => {
    const last = hooks?.getLastResult?.();
    if (!last?.ok) { logSwd('Build a firmware first.'); return; }
    try {
      const res = await flashStm32ViaWebUsb(last, swd.connected && swd.probe?.kind === kind ? swd.probe : kind, (pct, msg) => {
        logSwd(`[${pct}%] ${msg}`);
      });
      logSwd(res);
    } catch (e) {
      logSwd(`Flash error: ${e.message}`);
    }
  };
  $('swd-flash-stlink')?.addEventListener('click', flashHandler('stlink'));
  $('swd-flash-jlink')?.addEventListener('click', flashHandler('jlink'));

  $('swd-halt')?.addEventListener('click', async () => {
    try {
      const last = hooks?.getLastResult?.();
      if (last?.artifact?.bytes) swd.setElfBytes(last.artifact.bytes);
      logSwd(await swd.halt());
    } catch (e) { logSwd(`Halt error: ${e.message}`); }
  });
  $('swd-resume')?.addEventListener('click', async () => {
    try { logSwd(await swd.resume()); } catch (e) { logSwd(`Resume error: ${e.message}`); }
  });
  $('swd-step')?.addEventListener('click', async () => {
    try { logSwd(await swd.step()); } catch (e) { logSwd(`Step error: ${e.message}`); }
  });
  $('swd-reset-halt')?.addEventListener('click', async () => {
    try { logSwd(await swd.resetHalt()); } catch (e) { logSwd(`Reset+Halt error: ${e.message}`); }
  });
  $('swd-regs')?.addEventListener('click', async () => {
    try { logSwd(await swd.readRegs()); } catch (e) { logSwd(`Regs error: ${e.message}`); }
  });
  $('swd-faults')?.addEventListener('click', async () => {
    try { logSwd(await swd.decodeFaults()); } catch (e) { logSwd(`Faults error: ${e.message}`); }
  });
  $('swd-bp-add')?.addEventListener('click', async () => {
    try {
      const addr = $('swd-bp-addr')?.value?.trim();
      if (!addr) { logSwd('Enter a hex address (e.g. 0x080001a4).'); return; }
      logSwd(await swd.setBreakpoint(addr));
    } catch (e) { logSwd(`Breakpoint error: ${e.message}`); }
  });
  $('swd-bp-clear')?.addEventListener('click', async () => {
    try {
      await swd.clearBreakpoints();
      logSwd('All hardware breakpoints cleared.');
    } catch (e) { logSwd(`Clear BP error: ${e.message}`); }
  });

  // 4. window.ide programmatic automation API
  installIdeApi({
    getBoard: () => hooks?.getBoard?.() ?? null,
    setBoard: (fqbn) => hooks?.setBoard?.(fqbn),
    getFiles: () => hooks?.getTabs?.() ?? [],
    setFile: async (name, source) => {
      const list = [...(hooks?.getTabs?.() ?? [])];
      const idx = list.findIndex((t) => t.name === name);
      if (idx >= 0) list[idx] = { name, source };
      else list.push({ name, source });
      await hooks?.setTabs?.(list, name);
      return list;
    },
    deleteFile: async (name) => {
      const list = (hooks?.getTabs?.() ?? []).filter((t) => t.name !== name);
      if (!list.length) throw new Error('Cannot delete the last sketch tab');
      await hooks?.setTabs?.(list, list[0].name);
      return list;
    },
    getLibs: () => hooks?.getSelectedLibs?.() ?? [],
    setLibs: (names) => hooks?.setSelectedLibs?.(names),
    build: () => hooks?.build?.(),
    syntaxCheck: () => runWorkerSyntaxCheck(hooks, $('source')?.value ?? '', Date.now()),
    getLastResult: () => hooks?.getLastResult?.() ?? null,
    getShareUrl: () => buildShareUrl(getSharePayload(hooks)),
    loadShareUrl: async (urlOrHash) => applyShareState(await decodeShareState(urlOrHash), hooks),
    flash: async (mode = 'serial') => {
      const last = hooks?.getLastResult?.();
      if (!last?.ok) throw new Error('Build must succeed before flashing');
      if (mode === 'stlink' || mode === 'jlink') {
        return flashStm32ViaWebUsb(last, swd.connected && swd.probe?.kind === mode ? swd.probe : mode);
      }
      return hooks?.flashSerial?.();
    },
    swd,
  });
}

init();
