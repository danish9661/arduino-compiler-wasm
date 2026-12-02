// PROTOTYPE — see src/compile/README.md. Plan §6.7: parse clang/lld stderr,
// map guest paths back to editor tabs / read-only library files, and classify
// WASI traps. Nothing here is wired to the real frontend or an engine.
export type Severity = 'error' | 'fatal error' | 'warning' | 'note';
export type PathKind = 'project' | 'lib' | 'other';

export interface Diagnostic {
  file: string | null;
  line: number | null;
  col: number | null;
  severity: Severity;
  message: string;
  snippet: string;
  pathKind: PathKind;
  tab?: string;
  library?: string;
  readOnly?: boolean;
}

export interface PathMapping {
  kind: PathKind;
  tab?: string;
  library?: string;
  readOnly: boolean;
  path: string;
}

export function mapPath(p: string): PathMapping {
  if (p.startsWith('/project/')) {
    return { kind: 'project', tab: p.slice('/project/'.length), readOnly: false, path: p };
  }
  const lib = p.match(/^\/lib\/([^/]+)\//);
  if (lib) {
    return { kind: 'lib', library: lib[1], readOnly: true, path: p };
  }
  return { kind: 'other', readOnly: false, path: p };
}

const DIAG_RE = /^(.*?):(\d+):(\d+):\s*(fatal error|error|warning|note):\s*(.*)$/;
const TOOL_RE = /^(ld\.lld|clang(?:\+\+)?|llvm-objcopy):\s*(fatal error|error|warning|note):\s*(.*)$/;

export function parseDiagnostics(stderr: string): Diagnostic[] {
  const lines = stderr.split(/\r?\n/);
  const hits: Array<{ i: number; d: Diagnostic }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(DIAG_RE) ?? line.match(TOOL_RE);
    if (!m) continue;
    const hasFile = DIAG_RE.test(line);
    const file = hasFile ? m[1] : null;
    const mapped = file ? mapPath(file) : null;
    const d: Diagnostic = {
      file,
      line: hasFile ? Number(m[2]) : null,
      col: hasFile ? Number(m[3]) : null,
      severity: (hasFile ? m[4] : m[2]) as Severity,
      message: (hasFile ? m[5] : m[3]).trim(),
      snippet: '',
      pathKind: mapped?.kind ?? 'other',
      ...(mapped?.tab ? { tab: mapped.tab } : {}),
      ...(mapped?.library ? { library: mapped.library } : {}),
      ...(mapped?.readOnly ? { readOnly: true } : {}),
    };
    hits.push({ i, d });
  }
  for (let n = 0; n < hits.length; n++) {
    const start = hits[n].i + 1;
    const end = n + 1 < hits.length ? hits[n + 1].i : lines.length;
    hits[n].d.snippet = lines.slice(start, end).join('\n').replace(/^\n+|\n+$/g, '');
  }
  return hits.map(h => h.d);
}

export interface TrapClassification {
  trapped: boolean;
  crash: { tool: string; step: string; message: string } | null;
}

export function crashMessage(tool: string, step: string): string {
  return `compiler crashed (${tool}, ${step})`;
}

export function classifyTrap(
  error: unknown,
  tool: string,
  step: string,
  priorStderr: string,
): TrapClassification {
  const isTrap = error instanceof WebAssembly.RuntimeError
    || (error instanceof Error && error.name === 'RuntimeError');
  if (!isTrap) return { trapped: false, crash: null };
  if (priorStderr.trim().length > 0) {
    // A trap with prior stderr is a normal failed step (diagnostics already shown).
    return { trapped: true, crash: null };
  }
  return { trapped: true, crash: { tool, step, message: crashMessage(tool, step) } };
}
