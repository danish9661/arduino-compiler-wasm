#!/usr/bin/env node
/**
 * hash-gate/check.mjs -- strict firmware artifact byte-identity gate.
 *
 * Usage:
 *   node check.mjs --reference <artifact> --candidate <artifact> --board <id>
 *
 * Exit codes:
 *   0  sha256(reference) === sha256(candidate)  (PASS)
 *   1  hashes differ; both exact digests are printed  (FAIL)
 *   2  usage error or an artifact could not be read  (ERROR)
 *
 * The ONLY comparison is `referenceSha256 === candidateSha256` on digests
 * computed from the file bytes at call time. There is no board-specific
 * expected-hash table, no size or metadata tolerance, and no relabeling
 * path: renaming or copying a different build cannot make this pass.
 *
 * This tool proves byte equality only. It is a build-integrity /
 * reproducibility check, NOT L2/L3/ready evidence. See REPORT.md.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, ERROR: 2 });

const USAGE = [
  'Usage: node check.mjs --reference <artifact> --candidate <artifact> --board <id>',
  '',
  'Exit 0 only when sha256(reference) === sha256(candidate).',
  'Exit 1 when the hashes differ (both digests are printed).',
  'Exit 2 on usage or unreadable-artifact errors.',
  'Byte-identity only; not L2/L3/ready evidence.',
].join('\n');

/** Parse --key value and --key=value forms. Throws on anything else. */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = { reference: null, candidate: null, board: null, help: false };
  const allowed = new Set(['--reference', '--candidate', '--board']);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    let key = token;
    let inlineValue;

    if (token === '--help' || token === '-h') {
      out.help = true;
      continue;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        key = token.slice(0, eq);
        inlineValue = token.slice(eq + 1);
      }
    }
    if (!allowed.has(key)) {
      throw new Error(`unknown argument: ${token}`);
    }
    const field = key.slice(2);
    if (out[field] !== null) {
      throw new Error(`${key} specified more than once`);
    }
    const value = inlineValue !== undefined ? inlineValue : argv[++i];
    if (value === undefined || value === '') {
      throw new Error(`${key} requires a non-empty value`);
    }
    out[field] = value;
  }

  if (!out.help) {
    const missing = ['reference', 'candidate', 'board'].filter((k) => out[k] === null);
    if (missing.length > 0) {
      throw new Error(`missing required argument(s): ${missing.map((m) => `--${m}`).join(', ')}`);
    }
  }
  return out;
}

/** Stream a file through SHA-256. No metadata is consulted. */
export async function sha256File(filePath) {
  const info = await stat(filePath);
  if (!info.isFile()) {
    throw new Error(`not a regular file: ${filePath}`);
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

/**
 * Evaluate one reference/candidate pair.
 * Always hashes BOTH inputs; no short-circuit on size, mtime or board name.
 */
export async function checkArtifacts({ reference, candidate, board }) {
  const [referenceSha256, candidateSha256] = await Promise.all([
    sha256File(reference),
    sha256File(candidate),
  ]);
  const match = referenceSha256 === candidateSha256; // the entire decision
  return {
    schema: 1,
    tool: 'hash-gate',
    board,
    reference,
    candidate,
    referenceSha256,
    candidateSha256,
    match,
    verdict: match ? 'PASS' : 'FAIL',
    claim: 'byte-identity only; not L2/L3/ready evidence',
  };
}

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`hash-gate: ${err.message}\n${USAGE}\n`);
    return EXIT.ERROR;
  }
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return EXIT.PASS; // informational invocation, not a gate evaluation
  }

  let result;
  try {
    result = await checkArtifacts(args);
  } catch (err) {
    process.stderr.write(`hash-gate: cannot evaluate artifacts: ${err.message}\n`);
    return EXIT.ERROR;
  }

  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.match) {
    process.stderr.write(
      `hash-gate FAIL board=${result.board}\n` +
      `  reference sha256: ${result.referenceSha256}  (${result.reference})\n` +
      `  candidate sha256: ${result.candidateSha256}  (${result.candidate})\n`,
    );
  }
  return result.match ? EXIT.PASS : EXIT.FAIL;
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  process.exitCode = await main();
}
