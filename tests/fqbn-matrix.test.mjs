import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('FQBN library matrix matches the real registry and manifests', () => {
  const out = execFileSync(process.execPath,
    [path.join(ROOT, 'scripts/gen-fqbn-library-matrix.mjs'), '--check'],
    { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /checked docs\/FQBN-LIBRARY-MATRIX\.md: up to date/);
  assert.match(out, /70 FQBNs/);
});
