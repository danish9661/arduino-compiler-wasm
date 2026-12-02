#!/usr/bin/env node
// Pack-local, idempotent transform of GNU ld's avr5.xn into a script that both
// lld 22.1.2 and lld 23.1.1 accept (B2). Reads upstream, writes to a COPY only.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const SCHEMA = 1;
export const UPSTREAM_ROOT = path.join(os.homedir(), '.arduino15');
export const PINNED_AVR5_SHA256 = '064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954';

// lld's script parser rejects the GNU `SORT(*)(...)` wildcard call form.
export const RULES = [
  { id: 'CTOR_SORT_TO_PLAIN_KEEP', from: 'KEEP(SORT(*)(.ctors))', to: 'KEEP(*(.ctors))' },
  { id: 'DTOR_SORT_TO_PLAIN_KEEP', from: 'KEEP(SORT(*)(.dtors))', to: 'KEEP(*(.dtors))' },
];

export const sha256Text = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
export const sha256 = (p) => sha256Text(fs.readFileSync(p, 'utf8'));

function contained(child, parent) {
  const c = path.resolve(child), p = path.resolve(parent);
  return c === p || c.startsWith(p + path.sep);
}
export function assertSafePaths(srcDir, outDir) {
  if (contained(path.resolve(outDir), UPSTREAM_ROOT))
    throw new Error(`refusing to write into upstream tree: ${outDir} (under ${UPSTREAM_ROOT})`);
  if (contained(path.resolve(outDir), path.resolve(srcDir)))
    throw new Error(`refusing in-place transform: out ${outDir} is inside src ${srcDir}`);
  if (contained(path.resolve(srcDir), path.resolve(outDir)))
    throw new Error(`refusing transform into an ancestor of src: ${srcDir} / ${outDir}`);
}

/** Idempotent text transform; throws on unexpected shapes. */
export function transformText(text) {
  let out = text;
  const changes = [], alreadyApplied = [];
  for (const rule of RULES) {
    const nFrom = out.split(rule.from).length - 1;
    const nTo = out.split(rule.to).length - 1;
    if (nFrom === 1 && nTo === 0) {
      out = out.replace(rule.from, rule.to);
      changes.push(rule.id);
    } else if (nFrom === 0 && nTo === 1) {
      alreadyApplied.push(rule.id);
    } else {
      throw new Error(`unexpected ${rule.id}: ${nFrom} old-form and ${nTo} new-form occurrences`);
    }
  }
  return { text: out, changes, alreadyApplied };
}

/** Copy one harvested linker script into outDir and transform the COPY. */
export function transformLinkerScript({ srcDir, outDir, rel = 'avr5.xn', expectSha256 = null }) {
  assertSafePaths(srcDir, outDir);
  const srcFile = path.join(path.resolve(srcDir), rel);
  const outFile = path.join(path.resolve(outDir), rel);
  if (!fs.existsSync(srcFile)) throw new Error(`missing harvested script: ${srcFile}`);
  const before = sha256(srcFile);
  if (expectSha256 && before !== expectSha256)
    throw new Error(`harvested ${rel} sha256 ${before} != expected ${expectSha256}`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.copyFileSync(srcFile, outFile);                       // COPY ONLY
  const { text: newText, changes, alreadyApplied } = transformText(fs.readFileSync(outFile, 'utf8'));
  if (changes.length) fs.writeFileSync(outFile, newText);
  return {
    schema: SCHEMA, tool: 'avr-linker-script',
    srcDir: path.resolve(srcDir), outDir: path.resolve(outDir), rel,
    upstreamRoot: UPSTREAM_ROOT,
    sha256: { before, after: sha256(outFile) },
    changes, alreadyApplied,
    idempotent: changes.length === 0 && alreadyApplied.length === RULES.length,
    upstreamWriteAttempted: false,
    note: 'GNU KEEP(SORT(*)(.ctors/.dtors)) -> lld-accepted KEEP(*(...)). Upstream script untouched.',
  };
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--src') o.srcDir = argv[++i];
    else if (argv[i] === '--out') o.outDir = argv[++i];
    else if (argv[i] === '--rel') o.rel = argv[++i];
    else if (argv[i] === '--manifest') o.manifest = argv[++i];
    else if (argv[i] === '--expect-sha256') o.expectSha256 = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!o.srcDir || !o.outDir) throw new Error('usage: avr-linker-script.mjs --src DIR --out DIR [--rel avr5.xn] [--manifest FILE]');
  return o;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = parseArgs(process.argv.slice(2));
  const m = transformLinkerScript({
    srcDir: a.srcDir, outDir: a.outDir,
    rel: a.rel || 'avr5.xn', expectSha256: a.expectSha256 || null,
  });
  if (a.manifest) {
    fs.mkdirSync(path.dirname(path.resolve(a.manifest)), { recursive: true });
    fs.writeFileSync(a.manifest, JSON.stringify(m, null, 2) + '\n');
  }
  console.log(JSON.stringify(m, null, 2));
}
