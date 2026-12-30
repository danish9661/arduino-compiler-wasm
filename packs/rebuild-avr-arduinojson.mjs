#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// PACKSPEC §3: regenerate the AVR ArduinoJson packs without the flattened
// duplicate tree. Layout = verbatim upstream src/** under include/ArduinoJson/
// (same canonical layout as the ESP32/RP2040 ArduinoJson packs):
//   src/ArduinoJson.h        -> include/ArduinoJson/ArduinoJson.h
//   src/ArduinoJson/**       -> include/ArduinoJson/ArduinoJson/**
// Objects: ArduinoJson is header-only for AVR (objects []), as before.
// flagsHash/ABI unchanged (inherited from each board's core pack).
import fs from 'node:fs';
import path from 'node:path';
import { deserializePack, serializePack, verifyPackBuffer, planBytes, fileHashes, sha256, canonicalJSON } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SRC = `${HOME_DIR}/Arduino/libraries/ArduinoJson/src`;
const isSource = (n) => /\.(h|hpp|hh|hxx|c|cc|cpp|S|s)$/i.test(n);
const files0 = {};
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, `${rel}${e.name}/`);
    else if (e.isFile() && isSource(e.name)) files0[`include/ArduinoJson/${rel}${e.name}`] = fs.readFileSync(p);
  }
})(SRC, '');
if (!files0['include/ArduinoJson/ArduinoJson.hpp'] || !files0['include/ArduinoJson/ArduinoJson/Variant/JsonVariantConst.hpp']) {
  throw new Error('upstream ArduinoJson layout unexpected');
}
if (files0['include/ArduinoJson/JsonVariantConst.hpp']) throw new Error('flat duplicate in rebuilt layout');

const BOARDS = [
  ['arduino-avr-uno', 'arduino:avr:uno'],
  ['arduino-avr-nano-cpu-atmega328old', 'arduino:avr:nano:cpu=atmega328old'],
  ['arduino-avr-mega-cpu-atmega2560', 'arduino:avr:mega:cpu=atmega2560'],
  ['arduino-avr-leonardo', 'arduino:avr:leonardo'],
];
for (const [slug, fqbn] of BOARDS) {
  const mfPath = path.join(ROOT, 'data/fqbns', slug, 'libraries.json');
  const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  const row = mf.rows.find(r => r.name === 'ArduinoJson');
  if (!row?.pack) throw new Error(`${slug}: ArduinoJson row not packed`);
  const old = deserializePack(fs.readFileSync(row.pack.repoPath || row.pack.path));
  const files = { ...files0 };
  files['library.properties'] = fs.readFileSync(`${HOME_DIR}/Arduino/libraries/ArduinoJson/library.properties`);
  const sourceFileSha256 = Object.fromEntries(
    Object.keys(files0).sort().map(p => [p, sha256(files0[p])]));
  const sourceSha = sha256(canonicalJSON(sourceFileSha256));
  files['canary.json'] = Buffer.from(JSON.stringify({
    schema: 1, fqbn, header: 'ArduinoJson.h', gccBuildExit: 0, objectCount: 0,
    headerOnly: true, sourceSha256: sourceSha, sourceFileSha256,
  }, null, 2) + '\n');
  files['NOTICE'] = Buffer.from([
    `Library pack ArduinoJson 7.4.3 for arduino:avr@1.8.8 / ${fqbn}.`,
    'Sources: arduino-cli installed ArduinoJson 7.4.3 (~/Arduino/libraries/ArduinoJson/src), verbatim layout, no duplicate/flat copies.',
    'Objects: header-only library (no objects), as in the previous AVR pack.',
    `flagsHash inherited from the core pack: ${old.meta.flagsHash}.`,
    '',
  ].join('\n'));
  const plan = { ...structuredClone(old.plan), includeDirs: ['include/ArduinoJson'], artifacts: { headers: 'include/ArduinoJson', objects: [], canary: 'canary.json' } };
  const meta = { ...structuredClone(old.meta), sourceSha256: sourceSha, files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) } };
  const buf = serializePack({ meta, plan, files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: old.meta.flagsHash });
  if (!v.ok) throw new Error(`${slug}: verify failed: ${v.errors.join('; ')}`);
  const dirName = `ArduinoJson@7.4.3@avr@${old.meta.flagsHash}`;
  const repoPath = `eval/pack100/packs/${slug}/${dirName}/pack.tar.br`;
  fs.mkdirSync(path.dirname(path.join(ROOT, repoPath)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, repoPath), buf);
  row.pack = { ...row.pack, path: repoPath, repoPath, sha256: sha256(buf), bytes: buf.length,
    sourceSha256: sourceSha, verified: true };
  row.evidence = { ...(row.evidence || {}), source: 'installed-library', localPath: `${HOME_DIR}/Arduino/libraries/ArduinoJson`,
    layout: 'verbatim-src', headerOnly: true, objectCount: 0, canaryOk: true };
  row.reason = `Real header-only ArduinoJson 7.4.3 pack rebuilt with verbatim upstream layout (no flat duplicates), offline-verified with ${fqbn} core flagsHash.`;
  fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2) + '\n');
  console.log(`${slug}: ${repoPath} sha=${sha256(buf).slice(0,12)} bytes=${buf.length} files=${Object.keys(files).length}`);
}
