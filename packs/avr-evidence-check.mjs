#!/usr/bin/env node
// EVIDENCE CHECKER only — not an engine, not an L2 verdict producer.
// Validates that a corpus fixture has serial.txt + telemetry.json, that the
// transcript normalizes deterministically, and that every declared needle is a
// canonical token from eval/fixtures/needles.json (no invented names).
// Missing evidence => status "insufficient", verdict:null, NEVER pass/fail.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const NEEDLES_PATH = path.join(ROOT, 'eval/fixtures/needles.json');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** Deterministic transcript normalization (CR, ANSI, leading timestamps, blank lines). */
export function normalizeSerial(text) {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split('\n')
    .map((line) => line
      .replace(/^\s*\[[0-9]+\]\s*/, '')
      .replace(/^\s*\d+(?:\.\d+)?\s*(?:ms|s|:)\s*/, '')
      .trimEnd())
    .filter((line) => line.trim().length > 0);
}

export function canonicalTokens(needlesPath = NEEDLES_PATH) {
  const j = JSON.parse(fs.readFileSync(needlesPath, 'utf8'));
  if (j.schema !== 1 || !Array.isArray(j.quotedTokens)) throw new Error('canonical needles file has no quotedTokens');
  return new Set(j.quotedTokens);
}

/**
 * checkEvidence({ fixtureDir, evidenceDir, needlesPath }) -> JSON-safe result.
 * Throws a NAMED error for an invented needle name; returns verdict:null always.
 */
export function checkEvidence({ fixtureDir, evidenceDir = fixtureDir, needlesPath = NEEDLES_PATH } = {}) {
  const fixturePath = path.join(fixtureDir, 'fixture.json');
  if (!fs.existsSync(fixturePath)) throw new Error(`fixture.json missing: ${fixturePath}`);
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const serialPath = path.join(evidenceDir, 'serial.txt');
  const telemetryPath = path.join(evidenceDir, 'telemetry.json');
  const base = {
    schema: 1, kind: 'evidence-checker', sketch: fixture.sketch || path.basename(fixtureDir),
    family: fixture.family || 'avr', verdict: null,
    note: 'Checker validates evidence shape and needle vocabulary. It is NOT an engine and produces NO L2 verdict.',
  };
  const missing = [];
  if (!fs.existsSync(serialPath)) missing.push('serial.txt');
  if (!fs.existsSync(telemetryPath)) missing.push('telemetry.json');
  if (missing.length) {
    return { ...base, status: 'insufficient', missing, needleMatches: {}, normalizedLines: [],
      reason: `evidence missing: ${missing.join(', ')}; refusing pass/fail` };
  }

  const rawSerial = fs.readFileSync(serialPath);
  const lines = normalizeSerial(rawSerial.toString('utf8'));
  let telemetry;
  try { telemetry = JSON.parse(fs.readFileSync(telemetryPath, 'utf8')); }
  catch (e) { return { ...base, status: 'insufficient', missing: [],
    error: `telemetry.json is not valid JSON: ${e.message}`, needleMatches: {}, normalizedLines: lines }; }

  const allowed = canonicalTokens(needlesPath);
  const declared = Array.isArray(fixture.needles) ? fixture.needles : [];
  const invented = declared.filter((n) => !allowed.has(n));
  if (invented.length)
    throw new Error(`invented needle name(s) in ${fixturePath}: ${invented.join(', ')} (allowed: ${[...allowed].join(', ')})`);

  const needleMatches = {};
  for (const token of declared) {
    const count = lines.filter((l) => l.includes(token)).length;
    needleMatches[token] = { found: count > 0, count };
  }
  return {
    ...base, status: 'checked', missing: [],
    serial: { path: path.relative(ROOT, serialPath), bytes: rawSerial.length, sha256: sha(rawSerial) },
    telemetry: { path: path.relative(ROOT, telemetryPath), type: Array.isArray(telemetry) ? 'array' : typeof telemetry },
    normalization: { rule: 'CRLF->LF, ANSI stripped, leading [n]/<n>(ms|s|:) timestamps stripped, blank lines dropped' },
    normalizedLines: lines,
    needleMatches,
    declaredNeedles: declared,
    reason: declared.length ? 'needles checked against normalized transcript' : 'fixture declares no canonical needle; no needle assertion possible',
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) { console.error('usage: avr-evidence-check.mjs <fixture-dir> [--evidence-dir DIR]'); process.exit(2); }
  const ed = process.argv[3] === '--evidence-dir' ? process.argv[4] : dir;
  console.log(JSON.stringify(checkEvidence({ fixtureDir: dir, evidenceDir: ed }), null, 2));
}
