export class CatalogError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;
  constructor(code: string, message: string, detail?: Record<string, unknown>);
}

export interface CatalogEntry {
  id: string;
  fqbn: string;
  family: string;
  name: string;
  version?: string | null;
  rank?: number | null;
  builtin?: boolean;
  status: 'packed';
  bytes: number;
  sha256: string;
  flagsHash?: string | null;
  path: string;
  repoPath?: string;
  [key: string]: unknown;
}

export interface CatalogIndex {
  schema: number;
  counts?: { entries?: number; [key: string]: unknown };
  libraries: Record<string, unknown>[];
  entries: CatalogEntry[];
}

export interface CatalogListOptions {
  fqbn?: string;
  family?: string;
  builtin?: boolean;
  status?: 'packed' | null;
  query?: string;
  offset?: number;
  limit?: number;
}

export interface CatalogFindOptions {
  fqbn?: string;
  name?: string;
  version?: string;
}

export interface Catalog {
  readonly schema: number;
  readonly counts: Readonly<Record<string, unknown>>;
  readonly libraries: readonly Record<string, unknown>[];
  list(opts?: CatalogListOptions): CatalogEntry[];
  get(id: string): CatalogEntry | null;
  find(opts?: CatalogFindOptions): CatalogEntry | null;
  rowsFor(fqbn: string): CatalogEntry[];
  stats(fqbn?: string): { entries: number; byFamily: Record<string, number> };
}

export function normalizeCatalog(index: CatalogIndex): CatalogIndex;
export function createCatalog(index: CatalogIndex): Catalog;

