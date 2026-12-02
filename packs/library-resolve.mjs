#!/usr/bin/env node
// Prototype of plan §6.4 library resolution for the AVR worktree ONLY.
// src/compile is owned by another lane; this file is a contract prototype.
// Catalog tier only: GitHub-SHA and zip tiers are named stubs (see docs/avr-library-tiers.md).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deserializePack, verifyPackFile } from './pack-format.mjs';
import { findInStore } from './library-store.mjs';

export const SCHEMA = 1;
export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

export function parseManifest(input) {
  const lines = Array.isArray(input) ? input : String(input ?? '').split('\n');
  const out = [];
  for (const raw of lines) {
    const line = String(raw).trim();
    if (!line) continue;
    if (line.startsWith('#')) continue;
    if (line.startsWith('github:')) throw new Error(`library tier not implemented: ${line} (GitHub-SHA tier is a named stub)`);
    if (line.startsWith('zip:')) throw new Error(`library tier not implemented: ${line} (zip-upload tier is a named stub)`);
    const at = line.lastIndexOf('@');
    if (at <= 0 || at === line.length - 1)
      throw new Error(`invalid library manifest entry: "${line}" (expected Name@version)`);
    out.push({ name: line.slice(0, at), version: line.slice(at + 1) });
  }
  if (!out.length) throw new Error('empty library manifest: nothing to resolve');
  return out;
}

function resolvePackPath(root, p) {
  if (typeof p !== 'string' || !p) throw new Error('catalog row has no packs.avr.path');
  return path.isAbsolute(p) ? p : path.join(root, p);
}

/**
 * Overloads:
 *   resolveLibraries({ manifest, catalogPath, root, arch, fqbn, coreFlagsHash })
 * Returns { schema, arch, fqbn, coreFlagsHash, order, libraries:[{name,version,pack,...}] }.
 * Throws named errors for every failure; never silently skips a requested library.
 */
export function resolveLibraries({
  manifest, catalogPath = path.join(ROOT, 'dist/packs/catalog.json'),
  root = ROOT, arch = 'avr', fqbn = 'arduino:avr:uno', coreFlagsHash = null,
  storeDir = null,
} = {}) {
  const requests = parseManifest(manifest);
  if (!fs.existsSync(catalogPath)) throw new Error(`catalog not found: ${catalogPath}`);
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  if (catalog.schema !== SCHEMA) throw new Error(`catalog schema ${catalog.schema} != ${SCHEMA}`);
  const expectedHash = coreFlagsHash || catalog.coreFlagsHash;
  if (!expectedHash) throw new Error('no core flagsHash: pass coreFlagsHash or catalog.coreFlagsHash');

  // One version per library name per project (plan §3.7).
  const requested = new Map();
  for (const r of requests) {
    if (requested.has(r.name) && requested.get(r.name).version !== r.version)
      throw new Error(`two versions requested for ${r.name}: ${requested.get(r.name).version} and ${r.version}`);
    requested.set(r.name, r);
  }

  const byName = new Map(catalog.libraries.map((l) => [l.name, l]));
  const resolved = new Map();
  const order = [];
  // Carry the ancestor chain with each BFS item so cycles are detected even
  // when the sibling order is breadth-first.
  const queue = [...requested.values()].map((r) => ({ ...r, path: [] }));

  while (queue.length) {
    const req = queue.shift();
    // Cycle check MUST precede the resolved-dedupe check: A -> B -> A would
    // otherwise be silently ignored because A is already resolved.
    if (req.path.includes(req.name))
      throw new Error(`dependency cycle: ${[...req.path, req.name].join(' -> ')}`);
    if (resolved.has(req.name)) continue;
    let row = byName.get(req.name);
    if (!row && storeDir) {
      // Tier order: catalog first, local store second (plan D5).
      const found = findInStore({ name: req.name, version: req.version, family: arch,
        flagsHash: expectedHash, storeDir });
      if (found) {
        const u = deserializePack(fs.readFileSync(found.packPath));
        row = {
          name: req.name, version: req.version, arch: [arch], depends: [],
          packs: { [arch]: { path: path.relative(ROOT, found.packPath),
            bytes: found.entry.bytes, sha256: found.entry.sha256 } },
          verified: { [arch]: false }, license: 'local-store',
        };
        byName.set(req.name, row);
      }
    }
    if (!row) throw new Error(`library not found in catalog or local store: ${req.name}@${req.version}`);
    if (row.version !== req.version)
      throw new Error(`version mismatch for ${req.name}: requested ${req.version}, catalog pins ${row.version}`);
    const archs = Array.isArray(row.arch) ? row.arch : [row.arch];
    if (!archs.includes(arch) && !archs.includes('*'))
      throw new Error(`architecture mismatch for ${req.name}@${req.version}: ${archs.join(',')} does not include ${arch}`);
    if (!row.packs?.[arch] && !row.packs?.['*'])
      throw new Error(`no pack for architecture ${arch}: ${req.name}@${req.version}`);

    // Pack integrity: path exists, bytes + sha256 + flagsHash all match.
    const entry = row.packs[arch] || row.packs['*'];
    const p = resolvePackPath(root, entry.path);
    if (!fs.existsSync(p)) throw new Error(`pack missing for ${req.name}@${req.version}: ${p}`);
    const buf = fs.readFileSync(p);
    if (buf.length !== entry.bytes)
      throw new Error(`pack byte-size mismatch for ${req.name}@${req.version}: ${buf.length} != ${entry.bytes}`);
    const gotSha = crypto.createHash('sha256').update(buf).digest('hex');
    if (gotSha !== entry.sha256)
      throw new Error(`pack sha256 mismatch for ${req.name}@${req.version}: ${gotSha} != ${entry.sha256}`);
    const v = verifyPackFile(p, { expectedFlagsHash: expectedHash });
    if (!v.ok) throw new Error(`pack verification failed for ${req.name}@${req.version}: ${v.errors.join('; ')}`);
    const u = deserializePack(buf);
    if (u.meta.flagsHash !== expectedHash || u.plan.flagsHash !== expectedHash)
      throw new Error(`flagsHash parity failed for ${req.name}@${req.version}`);

    resolved.set(req.name, {
      name: req.name, version: req.version,
      pack: { path: entry.path, bytes: entry.bytes, sha256: entry.sha256 },
      meta: { kind: u.meta.kind, flagsHash: u.meta.flagsHash },
      abiFlags: u.plan.abiFlags, defines: u.plan.defines,
      includeDirs: u.plan.includeDirs, artifacts: u.plan.artifacts,
    });
    order.push(req.name);
    for (const dep of row.depends || []) {
      // Always enqueue: the top-of-loop checks detect cycles BEFORE the
      // resolved-dedupe check, so A -> B -> A is an error, not a silent skip.
      queue.push({ name: dep, version: (byName.get(dep) || {}).version || 'latest', path: [...req.path, req.name] });
    }
  }

  return {
    schema: SCHEMA, arch, fqbn, coreFlagsHash: expectedHash,
    order, libraries: order.map((n) => resolved.get(n)),
  };
}
