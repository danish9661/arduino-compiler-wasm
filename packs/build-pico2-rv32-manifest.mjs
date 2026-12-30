#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Generate data/pico2-rv32.json: the 100-row library manifest for the RISC-V
// Pico 2 variant. Names and order come verbatim from read-only main's
// data/top-100-libraries.json; eligibility evidence is adapted from main's
// rp2040 manifest. No library pack is claimed for RV32 (none was built).

import fs from 'node:fs';
import path from 'node:path';

const WORK = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MAIN = process.env.WASM_MAIN_ROOT || `${HOME_DIR}/Pictures/wasm-compiler`;
const readJSON = p => JSON.parse(fs.readFileSync(p, 'utf8'));

const top = readJSON(path.join(MAIN, 'data/top-100-libraries.json'));
const arm = readJSON(path.join(MAIN, 'data/top-100-libraries.rp2040.json'));
const harvest = readJSON(path.join(WORK, 'eval/pico2-rv32/harvest.json'));
const hook = readJSON(path.join(WORK, 'eval/pico2-rv32/l1.json'));

const names = top.libraries.map(x => x.name);
if (names.length !== 100 || new Set(names).size !== 100) throw new Error('top-100 source is not 100 unique names');
if (names.join('\n') !== arm.rows.map(r => r.name).join('\n')) throw new Error('rp2040 evidence rows disagree with top-100 order');

const rows = arm.rows.map((r, i) => {
  let status, rawReason;
  if (r.status === 'not-applicable-to-family') {
    status = 'not-applicable-to-family';
    rawReason = `RV32 variant: ${r.reason}`;
  } else {
    // Both 'packed' (ARM core flagsHash) and 'installable-not-packed' rows are
    // installable-only here: no RISC-V library pack was built or verified.
    status = 'installable-not-packed';
    rawReason = r.status === 'packed'
      ? 'The existing pack was built for rp2040 ARM with the ARM core flagsHash; it is not attributed to arch=riscv. No RISC-V library pack was built, hashed or verified for this row.'
      : `RV32 variant: ${r.reason} No RISC-V library pack was built or verified for this row.`;
  }
  // Sanitize inherited evidence: no absolute paths, and no ARM pack reference
  // that could be mistaken for an RV32 pack claim.
  const reason = rawReason
    .replace(/\/home\/danish1075\/\.arduino15\/[^\s,;)]+/g, 'the local Arduino installation')
    .replace(/\/home\/danish1075\/Pictures\/[^\s,;)]+/g, 'an ARM-only library pack')
    .replace(/\/tmp\/[^\s,;)]+/g, 'an ARM-only library pack');
  const evidence = { ...(r.evidence || {}) };
  for (const k of ['localPath', 'pack', 'index', 'path', 'repoPath']) delete evidence[k];
  return { rank: i + 1, name: names[i], status, pack: null, reason, evidence };
});

const counts = {
  packed: rows.filter(r => r.status === 'packed').length,
  'installable-not-packed': rows.filter(r => r.status === 'installable-not-packed').length,
  'not-applicable-to-family': rows.filter(r => r.status === 'not-applicable-to-family').length,
};
const doc = {
  schema: 1,
  family: 'rp2040-rv32',
  fqbn: harvest.fqbn,
  count: 100,
  source: 'data/top-100-libraries.json (names+rank order); eligibility evidence adapted from data/top-100-libraries.rp2040.json; no RV32 library packs built',
  note: 'Evaluation manifest only. No runtime, no browser wiring, no L2, no ready claim. No row claims a pack: all statuses are installable-not-packed or not-applicable-to-family.',
  statuses: ['packed', 'installable-not-packed', 'not-applicable-to-family'],
  counts,
  corePack: {
    repoPath: harvest.pack.repoPath,
    sha256: harvest.pack.sha256,
    bytes: harvest.pack.bytes,
    flagsHash: harvest.pack.flagsHash,
    verified: harvest.pack.verified,
  },
  familyHook: 'packs/pico2-rv32-family-hook.mjs',
  l1: {
    verdict: harvest.l1.verdict,
    reason: harvest.l1.reason,
    reference: harvest.l1.reference,
    attempts: harvest.l1.attempts,
    diagnostic: harvest.l1.diagnostic,
    evidence: 'eval/pico2-rv32/l1.json',
    l2: 'NOT CLAIMED (Wokwi simulator runs only the ARM Cortex-M33 configuration of RP2350)',
    ready: false,
  },
  rows,
};
const dest = path.join(WORK, 'data/pico2-rv32.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(doc, null, 2) + '\n');
console.log(`wrote ${dest}: ${rows.length} rows, counts=${JSON.stringify(counts)}, l1=${doc.l1.verdict}`);
