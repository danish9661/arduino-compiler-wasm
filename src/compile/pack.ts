// PROTOTYPE — see src/compile/README.md. Reads a REAL core pack (meta.json +
// plan.json, either as sidecars or from pack.tar.br) and refuses to proceed on
// flagsHash mismatch or missing provenance. No wasm compile, no fake build.
// NOTE: flags are hashed by hash.ts, an exact port of packs/pack-format.mjs
// (sha256(canonicalJSON({defines, flags}))). computeFlagsHash() now reproduces
// the real pack hash (verified against the rp2040 plan). This module also
// checks meta.flagsHash === plan.flagsHash and provenance before any use.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Plan } from './plan.ts';

export interface PackMeta {
  schema: number; kind: string; name: string; version: string;
  family: string; fqbn: string; coreVersion: string; flagsHash: string;
  arduinoCliVersion: string; builtAt: string; cliArgs: string[]; target: string;
  sourceHashes: Record<string, string>; files: Record<string, string>;
}
export interface Pack { meta: PackMeta; plan: Plan; source: string }

export class PackProvenanceError extends Error {
  constructor(msg: string) { super(`pack-provenance: ${msg}`); this.name = 'PackProvenanceError'; }
}
export class FlagsHashMismatch extends Error {
  constructor(metaHash: string, planHash: string) {
    super(`flagsHash mismatch: meta.json ${metaHash} != plan.json ${planHash}; refusing to link`);
    this.name = 'FlagsHashMismatch';
  }
}

const REQUIRED_PROVENANCE = [
  'kind', 'family', 'fqbn', 'coreVersion', 'flagsHash',
  'arduinoCliVersion', 'builtAt', 'cliArgs', 'target', 'sourceHashes', 'files',
] as const;

export function verifyPackIntegrity(meta: PackMeta, plan: Plan): void {
  for (const k of REQUIRED_PROVENANCE) {
    if (meta[k] === undefined || meta[k] === null || meta[k] === '') {
      throw new PackProvenanceError(`missing ${k} in meta.json`);
    }
  }
  const hashes = meta.sourceHashes ?? {};
  for (const k of ['compileCommands', 'buildOptions', 'coreArchive', 'linkerScript']) {
    if (!hashes[k]) throw new PackProvenanceError(`missing sourceHashes.${k}`);
  }
  if (meta.flagsHash !== plan.flagsHash) throw new FlagsHashMismatch(meta.flagsHash, plan.flagsHash);
  if (meta.family !== plan.family) throw new PackProvenanceError(`family mismatch: ${meta.family} vs ${plan.family}`);
  if (meta.fqbn !== plan.fqbn) throw new PackProvenanceError(`fqbn mismatch: ${meta.fqbn} vs ${plan.fqbn}`);
  if (meta.target !== plan.target) throw new PackProvenanceError(`target mismatch: ${meta.target} vs ${plan.target}`);
  if (!plan.steps?.length) throw new PackProvenanceError('plan.json has no steps');
}

export function loadPack(dir: string): Pack {
  const metaPath = path.join(dir, 'meta.json');
  const planPath = path.join(dir, 'plan.json');
  for (const p of [metaPath, planPath]) if (!fs.existsSync(p)) throw new PackProvenanceError(`missing ${p}`);
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as PackMeta;
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8')) as Plan;
  verifyPackIntegrity(meta, plan);
  return { meta, plan, source: dir };
}

// Minimal tar reader for pack.tar.br (brotli-compressed ustar). Only meta.json
// and plan.json are extracted; objects/headers are never touched or compiled.
function parseTar(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let off = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const name = h.subarray(0, 100).toString('latin1').replace(/\0.*$/, '').replace(/^\.\//, '');
    const prefix = h.subarray(345, 500).toString('latin1').replace(/\0.*$/, '');
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(h.subarray(124, 136).toString('latin1').replace(/\0/g, '').trim(), 8) || 0;
    if (full === 'meta.json' || full === 'plan.json') {
      out.set(full, Buffer.from(buf.subarray(off + 512, off + 512 + size)));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

export function loadPackFromArchive(brPath: string): Pack {
  if (!fs.existsSync(brPath)) throw new PackProvenanceError(`missing ${brPath}`);
  const tar = zlib.brotliDecompressSync(fs.readFileSync(brPath));
  const entries = parseTar(tar);
  const metaBuf = entries.get('meta.json');
  const planBuf = entries.get('plan.json');
  if (!metaBuf || !planBuf) throw new PackProvenanceError('pack.tar.br lacks meta.json or plan.json');
  const meta = JSON.parse(metaBuf.toString('utf8')) as PackMeta;
  const plan = JSON.parse(planBuf.toString('utf8')) as Plan;
  verifyPackIntegrity(meta, plan);
  return { meta, plan, source: brPath };
}
