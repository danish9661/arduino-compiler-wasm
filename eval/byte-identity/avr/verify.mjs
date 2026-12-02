#!/usr/bin/env node
// Deterministic evidence test for the AVR Uno byte-identity question.
// Recomputes sha256 of every artifact referenced by evidence.json from disk and
// asserts the recorded values. Never fabricates or relabels a hash. Never emits
// an L1/L2/L3 verdict or a ready flag. Exits non-zero on any mismatch.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const E = JSON.parse(fs.readFileSync(path.join(HERE, 'evidence.json'), 'utf8'));
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.error(`FAIL  ${name} ${detail}`); }
};

for (const [label, rec] of Object.entries(E.artifacts)) {
  const p = path.resolve(ROOT, rec.path);
  check(`sha256 ${label}`, fs.existsSync(p) && sha(p) === rec.sha256,
    fs.existsSync(p) ? `got ${sha(p)} want ${rec.sha256}` : `missing ${p}`);
}

// The two clean arduino-cli reference builds must be byte-identical (determinism).
const a = E.artifacts.gccLtoElf1, b = E.artifacts.gccLtoElf2;
check('reference determinism (two clean arduino-cli builds)',
  fs.existsSync(path.resolve(ROOT, a.path)) && fs.existsSync(path.resolve(ROOT, b.path)) &&
  sha(path.resolve(ROOT, a.path)) === sha(path.resolve(ROOT, b.path)));

// The honest verdict recorded in evidence.json must not claim byte equality to GCC.
check('no GCC/clang byte-equality claim', E.verdictByteIdenticalToGcc === false);
check('no L2/L3/ready claim', E.claims.L1 === 'not-claimed' && E.claims.L2 === 'not-claimed' &&
  E.claims.L3 === 'not-claimed' && E.ready === false);
check('browser hex != GCC LTO hex', E.artifacts.browserHex.sha256 !== E.artifacts.gccLtoHex.sha256);
check('browser hex != GCC no-LTO hex', E.artifacts.browserHex.sha256 !== E.artifacts.gccNoLtoHex.sha256);
check('wasm clang object != GCC object', E.artifacts.wasmClangTuObject.sha256 !== E.artifacts.gccTuObject.sha256);
check('TU .text bytes identical but objects differ', E.tuTextBytesIdentical === true && E.artifacts.wasmClangTuObject.sha256 !== E.artifacts.gccTuObject.sha256);

console.log(`\n${pass} checks passed; ${fail} failed — no L1/L2/L3 verdict, ready=false`);
process.exit(fail ? 1 : 0);
