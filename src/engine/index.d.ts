import type { BoardDescriptor, NormalizeBoardOptions } from './boards.js';
import type { Catalog, CatalogEntry, CatalogFindOptions, CatalogIndex, CatalogListOptions } from './catalog.js';
import type { CorePolicy } from './libraries.js';
import type { CompileIntent, ResolvedRequest } from './request.js';

export class EngineError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;
  constructor(code: string, message: string, detail?: Record<string, unknown>);
}

export interface CompileHost<TResult = unknown> {
  compile(request: CompileIntent & ResolvedRequest, handlers?: Record<string, unknown>): Promise<TResult>;
}

export interface CreateEngineOptions<TResult = unknown> {
  registry: { fqbns: Record<string, unknown>[] };
  overlay?: Record<string, Record<string, unknown>>;
  catalog?: CatalogIndex | null;
  policy?: Partial<CorePolicy>;
  host?: CompileHost<TResult> | null;
  urlFor?: NormalizeBoardOptions['urlFor'];
}

export interface Engine<TResult = unknown> {
  boards(): BoardDescriptor[];
  board(fqbn: string): BoardDescriptor | null;
  readonly policy: CorePolicy;
  readonly catalog: Catalog | null;
  readonly libraries: {
    list(opts?: CatalogListOptions): CatalogEntry[];
    get(id: string): CatalogEntry | null;
    find(opts?: CatalogFindOptions): CatalogEntry | null;
    rowsFor(fqbn: string): CatalogEntry[];
    stats(fqbn?: string): { entries: number; byFamily: Record<string, number> };
  };
  resolve(intent?: CompileIntent): ResolvedRequest;
  compile(intent?: CompileIntent, handlers?: Record<string, unknown>): Promise<TResult>;
}

export function createEngine<TResult = unknown>(options: CreateEngineOptions<TResult>): Engine<TResult>;

export { listBoards, normalizeBoard, findBoard } from './boards.js';
export { createCatalog, normalizeCatalog } from './catalog.js';
export { resolveRequest, normalizeUploads } from './request.js';
export {
  DEFAULT_CORE_POLICY, normalizeCorePolicy, normalizeLibraryRow, normalizeLibraryRows,
  isBuiltinLibrary, libraryKey, usesHeader, resolveLibraryRows, effectiveLibraryKeys,
} from './libraries.js';

