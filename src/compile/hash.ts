// PROTOTYPE — see src/compile/README.md. Exact port of the canonical recipe in
// packs/pack-format.mjs (read-only reference, 2026-11-27). Keep byte-for-byte
// compatibility: flagsHash = sha256(canonicalJSON({defines, flags})).
import { createHash } from 'node:crypto';

export function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Object keys sorted at every level; arrays preserved in order (ABI contract). */
export function canonicalJSON(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJSON(obj[k])).join(',') + '}';
}

export function flagsHash({ flags = [], defines = [] }: { flags?: string[]; defines?: string[] } = {}): string {
  return sha256(canonicalJSON({ defines: [...defines], flags: [...flags] }));
}

const ABI_FLAG_RE = /^(-(?:march|mcpu|mtune|mfpu|mfloat-abi|std|f(?:function-sections|data-sections|no-exceptions|no-rtti|no-threadsafe-statics|short-enums|no-lto)|O[0-3sg]|Os|mthumb)\b|--target=)/;
export function abiFlagsFrom(argv: readonly string[] = []): string[] {
  return argv.filter(a => ABI_FLAG_RE.test(a));
}

export interface FileSignatureInput {
  files: Record<string, string | Uint8Array>;
  libShas?: readonly string[];
  toolchainVersion?: string;
  packHashes?: Record<string, string>;
}

/**
 * Session ELF invalidation key (plan §6.5): sha256 over canonical JSON of
 * sorted file names + their bytes, resolved library SHAs, toolchain version and
 * pack hashes. Any one of those changing produces a different signature.
 */
export function fileSignature(input: FileSignatureInput): string {
  const files: Record<string, { bytes: number; sha256: string }> = {};
  for (const name of Object.keys(input.files).sort()) {
    const value = input.files[name];
    const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
    files[name] = { bytes: bytes.length, sha256: sha256(bytes) };
  }
  const packs: Record<string, string> = {};
  for (const k of Object.keys(input.packHashes ?? {}).sort()) packs[k] = input.packHashes![k];
  return sha256(canonicalJSON({
    files,
    libs: [...(input.libShas ?? [])].sort(),
    packs,
    toolchainVersion: input.toolchainVersion ?? 'clang-v1',
  }));
}
