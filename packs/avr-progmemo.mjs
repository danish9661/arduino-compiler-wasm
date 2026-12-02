#!/usr/bin/env node
// Reusable AVR PROGMEM transform for clang-compiled sketches (plan §7, sanctioned
// pack-local transform). Applies the verified __ATTR_PROGMEM__/PSTR rewrite to a
// COPY of a harvested include tree. NEVER writes into ~/.arduino15 or in-place.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const SCHEMA = 1;
export const UPSTREAM_ROOT = path.join(os.homedir(), '.arduino15');
export const PINNED_PGMSPACE_SHA256 = '5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45';

// The two edits, verified in eval/m0/avr/progmem-fix/README.md.
export const RULES = [
  {
    id: 'ATTR_PROGMEM_TO_ADDRESS_SPACE_1',
    from: '#define __ATTR_PROGMEM__ __attribute__((__progmem__))',
    to: '#define __ATTR_PROGMEM__ __attribute__((address_space(1)))',
  },
  {
    id: 'PSTR_GENERIC_POINTER_ROUNDTRIP',
    from: '# define PSTR(s) (__extension__({static const char __c[] PROGMEM = (s); &__c[0];}))',
    to: '# define PSTR(s) (__extension__({static const char __c[] PROGMEM = (s); (const char *)(unsigned long)&__c[0];}))',
  },
];

export const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
export const sha256Text = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function contained(child, parent) {
  const c = path.resolve(child), p = path.resolve(parent);
  return c === p || c.startsWith(p + path.sep);
}

/** Hard safety gate: the upstream package tree is read-only and src !== out. */
export function assertSafePaths(srcDir, outDir) {
  if (contained(path.resolve(outDir), UPSTREAM_ROOT))
    throw new Error(`refusing to write into upstream tree: ${outDir} (under ${UPSTREAM_ROOT})`);
  if (contained(path.resolve(outDir), path.resolve(srcDir)))
    throw new Error(`refusing in-place transform: out ${outDir} is inside src ${srcDir}`);
  if (contained(path.resolve(srcDir), path.resolve(outDir)))
    throw new Error(`refusing transform into an ancestor of src: ${srcDir} / ${outDir}`);
}

/**
 * Idempotent text transform. Returns { text, changes[], alreadyApplied[] }.
 * Throws on an unexpected shape instead of guessing.
 */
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
      throw new Error(`unexpected ${rule.id}: found ${nFrom} old-form and ${nTo} new-form occurrences`);
    }
  }
  return { text: out, changes, alreadyApplied };
}

/**
 * Copy a harvested include tree (or one relative file) into outDir and apply
 * the transform to outDir/avr/pgmspace.h only. Returns a provenance manifest.
 */
export function transformIncludeTree({ srcDir, outDir, rel = 'avr/pgmspace.h', expectSha256 = null }) {
  assertSafePaths(srcDir, outDir);
  const srcFile = path.join(path.resolve(srcDir), rel);
  const outFile = path.join(path.resolve(outDir), rel);
  if (!fs.existsSync(srcFile)) throw new Error(`missing harvested file: ${srcFile}`);

  const beforeSha = sha256(srcFile);
  if (expectSha256 && beforeSha !== expectSha256)
    throw new Error(`harvested ${rel} sha256 ${beforeSha} != expected ${expectSha256}`);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.copyFileSync(srcFile, outFile);                       // COPY ONLY
  const text = fs.readFileSync(outFile, 'utf8');
  const { text: newText, changes, alreadyApplied } = transformText(text);
  if (changes.length) fs.writeFileSync(outFile, newText);

  const afterSha = sha256(outFile);
  return {
    schema: SCHEMA,
    tool: 'avr-progmemo',
    srcDir: path.resolve(srcDir), outDir: path.resolve(outDir),
    rel, upstreamRoot: UPSTREAM_ROOT,
    sha256: { before: beforeSha, after: afterSha },
    changes, alreadyApplied,
    idempotent: changes.length === 0 && alreadyApplied.length === RULES.length,
    upstreamWriteAttempted: false,
    note: 'Copies to outDir only; upstream ~/.arduino15 is never written. Re-running is a no-op.',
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
  if (!o.srcDir || !o.outDir) throw new Error('usage: avr-progmemo.mjs --src DIR --out DIR [--rel avr/pgmspace.h] [--manifest FILE]');
  return o;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = parseArgs(process.argv.slice(2));
  const m = transformIncludeTree({
    srcDir: a.srcDir, outDir: a.outDir,
    rel: a.rel || 'avr/pgmspace.h', expectSha256: a.expectSha256 || null,
  });
  if (a.manifest) {
    fs.mkdirSync(path.dirname(path.resolve(a.manifest)), { recursive: true });
    fs.writeFileSync(a.manifest, JSON.stringify(m, null, 2) + '\n');
  }
  console.log(JSON.stringify(m, null, 2));
}
