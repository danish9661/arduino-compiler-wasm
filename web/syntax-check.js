/**
 * Live `-fsyntax-only` syntax checking utilities.
 * Parses clang stderr into structured diagnostics and provides a debounced
 * scheduler (default 3 s after typing pauses) that discards stale responses.
 */

const DIAG_RE = /^([^:\r\n]+):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.+)$/;

export function parseClangDiagnostics(stderr) {
  const out = [];
  for (const raw of String(stderr ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    const m = DIAG_RE.exec(line);
    if (!m) continue;
    const file = m[1];
    const lineNo = Number.parseInt(m[2], 10);
    const col = m[3] ? Number.parseInt(m[3], 10) : 1;
    const severity = m[4] === 'fatal error' ? 'error' : m[4];
    const message = m[5];
    out.push({ file, line: lineNo, col, severity, message, raw: line });
  }
  return out;
}

export function summarizeDiagnostics(diags) {
  let errors = 0;
  let warnings = 0;
  for (const d of diags ?? []) {
    if (d.severity === 'error') errors++;
    else if (d.severity === 'warning') warnings++;
  }
  return { errors, warnings, total: (diags ?? []).length };
}

/**
 * Jump the cursor in a <textarea> to the specified 1-based line and column.
 */
export function jumpTextareaToLine(textarea, line, col = 1) {
  if (!textarea) return;
  const text = textarea.value ?? '';
  const targetLine = Math.max(1, Number(line) || 1);
  const targetCol = Math.max(1, Number(col) || 1);
  let idx = 0;
  let curLine = 1;
  while (curLine < targetLine && idx < text.length) {
    const nl = text.indexOf('\n', idx);
    if (nl === -1) { idx = text.length; break; }
    idx = nl + 1;
    curLine++;
  }
  const nextNl = text.indexOf('\n', idx);
  const lineEnd = nextNl === -1 ? text.length : nextNl;
  const pos = Math.min(lineEnd, idx + targetCol - 1);
  textarea.focus();
  textarea.setSelectionRange(pos, pos);
  const lineHeight = Number.parseFloat(getComputedStyle(textarea).lineHeight) || 19;
  textarea.scrollTop = Math.max(0, (targetLine - 3) * lineHeight);
}

/**
 * Create a debounced live syntax checker.
 * @param {object} opts
 * @param {number} [opts.delayMs=3000]
 * @param {(source: string, reqId: number) => Promise<{ok:boolean, diagnostics:Array, stderr?:string, ms?:number}>} opts.runCheck
 * @param {(state: {status:string, diagnostics:Array, error?:string, ms?:number}) => void} opts.onUpdate
 */
export function createLiveSyntaxChecker({ delayMs = 3000, runCheck, onUpdate = () => {} }) {
  let timer = null;
  let seq = 0;
  let enabled = true;
  let lastSource = null;

  function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    seq++;
  }

  function schedule(getSource, { force = false } = {}) {
    if (!enabled) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = null;
      const source = typeof getSource === 'function' ? getSource() : String(getSource ?? '');
      if (!force && source === lastSource) return;
      lastSource = source;
      const reqId = ++seq;
      onUpdate({ status: 'checking', diagnostics: [] });
      try {
        const res = await runCheck(source, reqId);
        if (reqId !== seq) return; // stale
        const diags = res?.diagnostics ?? parseClangDiagnostics(res?.stderr ?? '');
        const hasErr = diags.some((d) => d.severity === 'error');
        const rawStderr = String(res?.stderr ?? '').trim();
        if (!res?.ok && diags.length === 0 && rawStderr) {
          onUpdate({ status: 'error', diagnostics: [], error: rawStderr, ms: res?.ms ?? 0 });
        } else {
          onUpdate({
            status: res?.ok && !hasErr ? 'ok' : 'issues',
            diagnostics: diags,
            ms: res?.ms ?? 0,
          });
        }
      } catch (e) {
        if (reqId !== seq) return;
        onUpdate({ status: 'error', diagnostics: [], error: e.message || String(e) });
      }
    }, delayMs);
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    if (!enabled) {
      cancel();
      onUpdate({ status: 'disabled', diagnostics: [] });
    }
  }

  function reset() {
    cancel();
    lastSource = null;
    onUpdate({ status: 'idle', diagnostics: [] });
  }

  return { schedule, cancel, setEnabled, reset, isEnabled: () => enabled };
}
