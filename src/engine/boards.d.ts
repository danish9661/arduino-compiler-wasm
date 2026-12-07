export class BoardError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;
  constructor(code: string, message: string, detail?: Record<string, unknown>);
}

export interface CorePackDescriptor {
  kind: 'core' | 'pruned';
  key: string;
  name: string;
  path: string;
  repoPath: string;
  url?: string;
  bytes: number | null;
  sha256: string | null;
  flagsHash: string | null;
  coreVersion: string | null;
}

export interface BoardDescriptor {
  fqbn: string;
  slug: string;
  family: string;
  name: string;
  coreVersion: string | null;
  libraryFlagsHash: string | null;
  libraryManifest: string | null;
  compileSupport: 'pack' | 'firmware-only';
  packs: CorePackDescriptor[];
  [key: string]: unknown;
}

export interface NormalizeBoardOptions {
  urlFor?: (pack: CorePackDescriptor, board: Record<string, unknown>) => string;
}

export function normalizeBoard(
  entry: Record<string, unknown>,
  overlay?: Record<string, unknown>,
  opts?: NormalizeBoardOptions,
): BoardDescriptor;

export function listBoards(
  registry: { fqbns: Record<string, unknown>[] },
  overlay?: Record<string, Record<string, unknown>>,
  opts?: NormalizeBoardOptions,
): BoardDescriptor[];

export function findBoard(
  boards: readonly BoardDescriptor[],
  fqbn: string,
): BoardDescriptor | null;

