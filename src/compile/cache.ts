// PROTOTYPE — see src/compile/README.md. Browser Cache API key contract from
// plan.md §6.5; no production integration, no benchmark, no execution claim.
export const CACHE_NAME = 'openhw-compile-v1';
declare const caches: { open(name: string): Promise<any> };
import { sha256, fileSignature as canonicalFileSignature, type FileSignatureInput } from './hash.ts';

export type { FileSignatureInput };

export const CACHE_KEYS = {
  toolchain: (version: string) => `/toolchain/${version}/clang.wasm`,
  includes: (version: string) => `/toolchain/${version}/include.tgz`,
  corePack: (family: string, fqbn: string, coreVersion: string, flagsHash: string) =>
    `/cores/${family}/${coreVersion}/${fqbn}/${flagsHash}/pack.tar.br`,
  libPack: (lib: string, version: string, family: string, flagsHash: string) =>
    `/libs/${lib}/${version}/${family}/${flagsHash}/pack.tar.br`,
  object: (sourceSha256: string, argv: readonly string[]) =>
    `/obj/${sourceSha256}/${hashArgv(argv)}`,
  elf: (fqbn: string, fileSignature: string) => `/elf/${fqbn}/${fileSignature}`,
} as const;

function hashArgv(argv: readonly string[]): string {
  return sha256(argv.join('\u0000'));
}

/** Plan §6.5 signature: sha256(names + bytes + lib SHAs + version + pack hashes). */
export function fileSignature(input: FileSignatureInput): string {
  return canonicalFileSignature(input);
}

export interface CacheEntry { bytes: Uint8Array; storedAt: number }

/** Browser-only helper; never called by the Node prototype tests. */
export async function getOrSet(
  key: string,
  make: () => Promise<Uint8Array>,
  cacheName: string = CACHE_NAME,
): Promise<Uint8Array> {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(key);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const bytes = await make();
  await cache.put(key, new Response(bytes, {
    headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
  }));
  return bytes;
}
