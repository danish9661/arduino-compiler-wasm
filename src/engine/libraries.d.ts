export interface CorePolicy {
  readonly schema: number;
  readonly builtin: readonly string[];
  readonly autoAdd: {
    readonly onInclude: boolean;
    readonly whenAnyLibrarySelected: readonly string[];
  };
  readonly defaultMode: 'auto' | 'always';
}

export interface LibraryRow {
  rank: number | null;
  name: string;
  version: string | null;
  status: string;
  builtin: boolean;
  sha256: string | null;
  bytes: number | null;
  flagsHash: string | null;
  repoPath: string | null;
  reason: string;
}

export const DEFAULT_CORE_POLICY: CorePolicy;

export function normalizeCorePolicy(policy?: Partial<CorePolicy>): CorePolicy;
export function normalizeLibraryRow(row: Record<string, unknown>, policy?: Partial<CorePolicy>): LibraryRow;
export function normalizeLibraryRows(rows?: readonly Record<string, unknown>[], policy?: Partial<CorePolicy>): LibraryRow[];
export function isBuiltinLibrary(name: string, policy?: Partial<CorePolicy>): boolean;
export function libraryKey(row: Pick<LibraryRow, 'name' | 'version'>): string;
export function usesHeader(sourceText: string, name: string): boolean;

export function resolveLibraryRows(opts: {
  rows?: readonly Record<string, unknown>[];
  selected?: readonly string[];
  uploads?: readonly { name: string; [key: string]: unknown }[];
  source?: string;
  policy?: Partial<CorePolicy>;
}): {
  rows: LibraryRow[];
  effective: LibraryRow[];
  selected: string[];
  implicit: string[];
  shadowed: string[];
  missing: string[];
};

export function effectiveLibraryKeys(opts: Parameters<typeof resolveLibraryRows>[0]): string[];

