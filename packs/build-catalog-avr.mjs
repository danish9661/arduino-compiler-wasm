#!/usr/bin/env node
// Generate catalog.json (plan §5.3 shape) from verified library packs + Uno core flagsHash.
// Every field is read from pack bytes; no timestamp, no invented verification.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deserializePack, verifyPackFile, sha256 } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'dist/packs/catalog.json');
const coreRoot = path.join(ROOT, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
const hashes = fs.readdirSync(coreRoot).filter((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
if (!hashes.length) throw new Error('no Uno core pack; build it first');
const corePath = path.join(coreRoot, hashes[0], 'pack.tar.br');
const core = deserializePack(fs.readFileSync(corePath));
const flagsHash = core.meta.flagsHash;

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/packs/lib.manifest.json'), 'utf8'));
if (manifest.coreFlagsHash !== flagsHash) throw new Error('library manifest flagsHash differs from core pack — refusing');

function props(text) {
  const o = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) o[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return o;
}
const libraries = [];
for (const entry of manifest.libraries) {
  const packPath = path.join(ROOT, entry.packPath);
  const v = verifyPackFile(packPath, { expectedFlagsHash: flagsHash });
  if (!v.ok) throw new Error(`[${entry.library}] pack verification failed: ${v.errors.join('; ')}`);
  const p = deserializePack(fs.readFileSync(packPath));
  const lp = props(p.files['library.properties'].toString('utf8'));
  const arch = (lp.architectures || 'avr').split(',').map((s) => s.trim()).filter(Boolean);
  const depends = (lp.depends || '').split(',').map((s) => s.trim()).filter(Boolean);
  libraries.push({
    name: entry.library,
    version: entry.version,
    arch,
    depends,
    packs: {
      avr: {
        path: entry.packPath,
        bytes: entry.bytes,
        sha256: entry.sha256,
      },
    },
    verified: { avr: false },
    license: lp.license || 'LGPL-2.1',
  });
}

const catalog = {
  schema: 1,
  source: 'evaluated from verified AVR library packs; no L2 report exists in this lane',
  coreFlagsHash: flagsHash,
  libraries,
};
fs.writeFileSync(OUT, JSON.stringify(catalog, null, 2) + '\n');
console.log(`wrote ${path.relative(ROOT, OUT)}: ${libraries.length} libraries, flagsHash ${flagsHash}`);
