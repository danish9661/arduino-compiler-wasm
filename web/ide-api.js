/**
 * Programmatic `window.ide` API for AI agents and browser automation.
 * Mirrors the ergonomics of cpq's stm32 IDE `window.ide` helper while staying
 * cleanly decoupled from UI internals via an adapter object.
 */

export function createIdeApi(adapter = {}) {
  const logs = [];
  const maxLogs = 200;

  function pushLog(entry) {
    logs.push({ ts: new Date().toISOString(), ...entry });
    if (logs.length > maxLogs) logs.splice(0, logs.length - maxLogs);
    adapter.onLog?.(logs[logs.length - 1]);
  }

  const api = {
    version: '1.0.0',

    help() {
      return {
        description: 'arduino-compiler-wasm browser automation API (window.ide)',
        methods: {
          'help()': 'List available commands and usage',
          'getState()': 'Return current board, tabs, libraries, and last build summary',
          'getBoard()': 'Return current board FQBN and metadata',
          'setBoard(fqbn)': 'Switch active board FQBN (returns Promise)',
          'getFiles()': 'Return list of sketch tab objects { name, source }',
          'getFile(name)': 'Return source text of a single tab',
          'setFile(name, source)': 'Update or create a sketch tab',
          'deleteFile(name)': 'Remove a non-primary sketch tab',
          'getLibs()': 'Return array of selected library names',
          'setLibs(names)': 'Replace selected library names',
          'build()': 'Run a firmware build and resolve with summary',
          'syntaxCheck()': 'Run -fsyntax-only check on the current sketch',
          'getLastResult()': 'Return metadata from the last build result',
          'getShareUrl()': 'Generate deflated URL-hash share link for current project',
          'loadShareUrl(urlOrHash)': 'Restore project state from a share link',
          'flash(mode)': 'Flash built firmware via "serial", "stlink", or "jlink"',
          'getLogs()': 'Return recent IDE API / build log entries',
          'clearLogs()': 'Clear stored log entries',
          'swd': 'Cortex-M SWD debugger handle (connect, disconnect, halt, resume, step, readRegs, decodeFaults, setBreakpoint, clearBreakpoints, readMem32, writeMem32)',
        },
      };
    },

    getState() {
      return {
        board: adapter.getBoard?.() ?? null,
        files: adapter.getFiles?.() ?? [],
        libs: adapter.getLibs?.() ?? [],
        lastResult: api.getLastResult(),
      };
    },

    getBoard() {
      return adapter.getBoard?.() ?? null;
    },

    async setBoard(fqbn) {
      if (typeof adapter.setBoard !== 'function') throw new Error('setBoard adapter not wired');
      pushLog({ level: 'info', message: `setBoard(${fqbn})` });
      return adapter.setBoard(fqbn);
    },

    getFiles() {
      return (adapter.getFiles?.() ?? []).map((t) => ({ name: t.name, source: t.source }));
    },

    getFile(name) {
      const f = (adapter.getFiles?.() ?? []).find((t) => t.name === name);
      return f ? f.source : null;
    },

    async setFile(name, source) {
      if (typeof adapter.setFile !== 'function') throw new Error('setFile adapter not wired');
      pushLog({ level: 'info', message: `setFile(${name}, ${String(source ?? '').length} chars)` });
      return adapter.setFile(name, String(source ?? ''));
    },

    async deleteFile(name) {
      if (typeof adapter.deleteFile !== 'function') throw new Error('deleteFile adapter not wired');
      pushLog({ level: 'info', message: `deleteFile(${name})` });
      return adapter.deleteFile(name);
    },

    getLibs() {
      return [...(adapter.getLibs?.() ?? [])];
    },

    async setLibs(names) {
      if (typeof adapter.setLibs !== 'function') throw new Error('setLibs adapter not wired');
      pushLog({ level: 'info', message: `setLibs(${(names ?? []).length} libs)` });
      return adapter.setLibs([...(names ?? [])]);
    },

    async build() {
      if (typeof adapter.build !== 'function') throw new Error('build adapter not wired');
      pushLog({ level: 'info', message: 'build() started' });
      const res = await adapter.build();
      pushLog({
        level: res?.ok ? 'ok' : 'error',
        message: res?.ok
          ? `build() ok: ${res.artifact?.size ?? 0} B (${res.totalMs ?? 0} ms)`
          : `build() failed: ${res?.error?.message ?? 'unknown error'}`,
      });
      return api.getLastResult();
    },

    async syntaxCheck() {
      if (typeof adapter.syntaxCheck !== 'function') throw new Error('syntaxCheck adapter not wired');
      return adapter.syntaxCheck();
    },

    getLastResult() {
      const r = adapter.getLastResult?.() ?? null;
      if (!r) return null;
      return {
        ok: Boolean(r.ok),
        fqbn: r.fqbn ?? null,
        family: r.family ?? null,
        totalMs: r.totalMs ?? null,
        artifact: r.artifact ? { name: r.artifact.name, size: r.artifact.size, sha256: r.artifact.sha256 } : null,
        packaged: r.packaged ? { name: r.packaged.name, size: r.packaged.size } : null,
        error: r.error ? { step: r.error.step, message: r.error.message, stderr: r.error.stderr } : null,
      };
    },

    async getShareUrl() {
      if (typeof adapter.getShareUrl !== 'function') throw new Error('getShareUrl adapter not wired');
      return adapter.getShareUrl();
    },

    async loadShareUrl(urlOrHash) {
      if (typeof adapter.loadShareUrl !== 'function') throw new Error('loadShareUrl adapter not wired');
      pushLog({ level: 'info', message: 'loadShareUrl()' });
      return adapter.loadShareUrl(urlOrHash);
    },

    async flash(mode = 'serial') {
      if (typeof adapter.flash !== 'function') throw new Error('flash adapter not wired');
      pushLog({ level: 'info', message: `flash(${mode})` });
      return adapter.flash(mode);
    },

    getLogs() {
      return [...logs];
    },

    clearLogs() {
      logs.length = 0;
    },

    swd: adapter.swd ?? null,
  };

  return api;
}

export function installIdeApi(adapter = {}) {
  const api = createIdeApi(adapter);
  if (typeof window !== 'undefined') {
    window.ide = api;
  }
  return api;
}
