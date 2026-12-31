/**
 * Execute PlatformIO `extra_scripts` in the browser via lazy-loaded Pyodide.
 *
 * Provides a clean `Import("env")` / `env.Append(...)` / `env.Replace(...)` /
 * `env.ProcessFlags(...)` shim so common PlatformIO Python scripts that compute
 * `CPPDEFINES`, `CCFLAGS`, or `BUILD_FLAGS` (e.g. git/build timestamps, feature
 * flags, version defines) run directly in-browser instead of being skipped.
 */

const PYODIDE_CDN = 'https://cdn.jsdelivr.net/pyodide/v0.27.4/full/pyodide.js';
let _pyodidePromise = null;

async function ensurePyodide() {
  if (_pyodidePromise) return _pyodidePromise;
  _pyodidePromise = (async () => {
    if (typeof globalThis.loadPyodide !== 'function') {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = PYODIDE_CDN;
        s.async = true;
        s.onload = resolve;
        s.onerror = () => reject(new Error(`Failed to load Pyodide from ${PYODIDE_CDN}`));
        document.head.appendChild(s);
      });
    }
    return globalThis.loadPyodide();
  })();
  return _pyodidePromise;
}

const PIO_ENV_SHIM_PY = `
import json, shlex

class _PioEnv:
    def __init__(self, initial):
        self._data = {
            "CPPDEFINES": [],
            "CCFLAGS": [],
            "CFLAGS": [],
            "CXXFLAGS": [],
            "LINKFLAGS": [],
            "BUILD_FLAGS": [],
            "CPPPATH": [],
            "BOARD_MCU": initial.get("board", ""),
            "PIOENV": initial.get("env", ""),
            "PIOPLATFORM": initial.get("platform", ""),
            "PIOFRAMEWORK": [initial.get("framework", "arduino")],
        }
    def get(self, k, default=None):
        return self._data.get(k, default)
    def __getitem__(self, k):
        return self._data.get(k, "")
    def __setitem__(self, k, v):
        self._data[k] = v
    def _coerce_list(self, v):
        if isinstance(v, (list, tuple)):
            return list(v)
        return [v]
    def Append(self, **kwargs):
        for k, v in kwargs.items():
            cur = self._data.setdefault(k, [])
            if isinstance(cur, list):
                cur.extend(self._coerce_list(v))
            else:
                self._data[k] = self._coerce_list(v)
    def Prepend(self, **kwargs):
        for k, v in kwargs.items():
            cur = self._data.setdefault(k, [])
            if isinstance(cur, list):
                self._data[k] = self._coerce_list(v) + cur
    def Replace(self, **kwargs):
        for k, v in kwargs.items():
            self._data[k] = v
    def ProcessFlags(self, flags):
        toks = shlex.split(flags) if isinstance(flags, str) else list(flags or [])
        for t in toks:
            if t.startswith("-D"):
                self._data.setdefault("CPPDEFINES", []).append(t[2:])
            elif t.startswith("-I"):
                self._data.setdefault("CPPPATH", []).append(t[2:])
            else:
                self._data.setdefault("CCFLAGS", []).append(t)
    def AddPostAction(self, *args, **kwargs):
        pass
    def AddPreAction(self, *args, **kwargs):
        pass
    def AddBuildMiddleware(self, *args, **kwargs):
        pass
    def subst(self, s):
        return str(s)
    def to_tokens(self):
        out = []
        for d in self._data.get("CPPDEFINES", []):
            if isinstance(d, (list, tuple)) and len(d) == 2:
                out.append(f"-D{d[0]}={d[1]}")
            else:
                out.append(f"-D{d}")
        for k in ("CCFLAGS", "CXXFLAGS", "BUILD_FLAGS"):
            for t in self._data.get(k, []):
                out.append(str(t))
        return out

_pio_env = _PioEnv(json.loads(_INITIAL_JSON))
def Import(name):
    if name == "env":
        return _pio_env
    return None
def DefaultEnvironment():
    return _pio_env
env = _pio_env
`;

/**
 * Run one or more Python `extra_scripts` via Pyodide and collect emitted compiler flags.
 * @param {{ scripts: Array<{ name: string, source: string }>, context?: object }} opts
 */
export async function runPioExtraScripts({ scripts = [], context = {} }) {
  if (!scripts.length) return { optionTokens: [], warnings: [] };
  const py = await ensurePyodide();
  const warnings = [];
  py.globals.set('_INITIAL_JSON', JSON.stringify(context));
  await py.runPythonAsync(PIO_ENV_SHIM_PY);

  for (const sc of scripts) {
    try {
      const cleanSrc = String(sc.source ?? '').replace(/^\s*(pre:|post:)/, '');
      await py.runPythonAsync(cleanSrc);
    } catch (err) {
      warnings.push(`extra_script "${sc.name}" error: ${err?.message || String(err)}`);
    }
  }

  const tokensJson = await py.runPythonAsync('json.dumps(_pio_env.to_tokens())');
  const optionTokens = JSON.parse(tokensJson || '[]');
  return { optionTokens, warnings };
}
