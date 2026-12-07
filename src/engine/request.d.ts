import type { BoardDescriptor } from './boards.js';
import type { Catalog, CatalogEntry } from './catalog.js';
import type { CorePolicy, LibraryRow } from './libraries.js';

export class RequestError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;
  constructor(code: string, message: string, detail?: Record<string, unknown>);
}

export interface UploadEntry {
  name: string;
  sha256: string;
  version?: string;
  [key: string]: unknown;
}

export interface CompileIntent {
  board?: BoardDescriptor | string;
  fqbn?: string;
  source?: string;
  tabs?: Array<{ name: string; source: string }>;
  rows?: readonly Record<string, unknown>[];
  selected?: readonly string[];
  uploads?: readonly UploadEntry[];
  [key: string]: unknown;
}

export interface ResolvedRequest {
  board: BoardDescriptor;
  fqbn: string;
  libraries: LibraryRow[];
  catalogEntries: CatalogEntry[];
  uploads: UploadEntry[];
  selected: string[];
  implicit: string[];
  shadowed: string[];
  missing: string[];
}

export function normalizeUploads(uploads?: readonly UploadEntry[]): UploadEntry[];

export function resolveRequest(opts: CompileIntent & {
  board: BoardDescriptor;
  catalog?: Catalog | null;
  policy?: Partial<CorePolicy>;
}): ResolvedRequest;

