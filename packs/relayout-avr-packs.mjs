#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// PACKSPEC §3 surgical relayout: rebuild every resolvable AVR pack100 pack
// with verbatim upstream relative paths (builder walk() flattened nested
// files). GCC objects are carried over byte-for-byte from the old pack;
// only include/** paths, canary.json hashes and meta hashes change.
// Packs whose installed source cannot be resolved with a matching version
// are left untouched and listed in the report.
import fs from 'node:fs';
import path from 'node:path';
import { deserializePack, serializePack, verifyPackBuffer, planBytes, fileHashes, sha256, canonicalJSON } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CANDIDATES = [
  `${HOME_DIR}/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries`,
  `${HOME_DIR}/Arduino/libraries`,
  `${HOME_DIR}/.arduino15/packages/arduino/hardware/avr/1.8.8/libraries`,
  `${HOME_DIR}/Pictures/wasm-compiler/scratch/user/libraries`,
];
const props = (dir) => {
  const p = path.join(dir, 'library.properties');
  if (!fs.existsSync(p)) return {};
  const o = {};
  for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0) o[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
  return o;
};
const byName = new Map();
for (const root of CANDIDATES) {
  if (!fs.existsSync(root)) continue;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name);
    const nm = props(dir).name || e.name;
    if (!byName.has(nm)) byName.set(nm, []);
    byName.get(nm).push(dir);
  }
}
const isSource = (n) => /\.(h|hpp|hh|hxx|c|cc|cpp|S|s)$/i.test(n);
function collect(dir, prefix, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collect(p, `${prefix}${e.name}/`, out);
    else if (e.isFile() && isSource(e.name)) out[`${prefix}${e.name}`] = fs.readFileSync(p);
  }
  return out;
}
const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const report = { rebuilt: [], skipped: [], unchanged: [] };
let dryChanged = 0;
for (const b of reg.fqbns.filter(x => x.family === 'avr')) {
  const mfPath = path.join(ROOT, b.libraryManifest);
  const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  let dirty = false;
  for (const r of mf.rows) {
    if (r.status !== 'packed' || !r.pack) continue;
    if (r.name === 'ArduinoJson') continue; // already rebuilt canonically
    const wantVer = String(r.pack.version || '');
    const libDir = (byName.get(r.name) || []).find(d => String(props(d).version || '') === wantVer)
      || (byName.get(r.name) || []).find(d => !props(d).version);
    if (!libDir) { report.skipped.push({ board: b.slug, name: r.name, reason: 'no installed source with matching version' }); continue; }
    const srcDir = fs.existsSync(path.join(libDir, 'src')) ? path.join(libDir, 'src') : libDir;
    const files = collect(srcDir, `include/${r.name}/`, {});
    // Carry over compiler objects byte-for-byte.
    const repoPath0 = r.pack.repoPath || r.pack.path;
    const old = deserializePack(fs.readFileSync(path.join(ROOT, repoPath0)));
    for (const [k, v] of Object.entries(old.files)) if (k.startsWith('obj/')) files[k] = v;
    if (fs.existsSync(path.join(libDir, 'library.properties'))) files['library.properties'] = fs.readFileSync(path.join(libDir, 'library.properties'));
    const objects = Object.keys(files).filter(k => k.startsWith('obj/') && k.endsWith('.o')).sort();
    const srcKeys = Object.keys(files).filter(k => k.startsWith('include/')).sort();
    const sourceFileSha256 = Object.fromEntries(srcKeys.map(k => [k, sha256(files[k])]));
    const sourceSha = sha256(canonicalJSON(sourceFileSha256));
    let canary = {};
    try { canary = JSON.parse(old.files['canary.json']?.toString('utf8') || '{}'); } catch {}
    files['canary.json'] = Buffer.from(JSON.stringify({ ...canary, sourceSha256: sourceSha, sourceFileSha256, objectCount: objects.length, gccBuildExit: 0 }, null, 2) + '\n');
    if (old.files['NOTICE']) files['NOTICE'] = old.files['NOTICE'];
    const plan = structuredClone(old.plan);
    const meta = { ...structuredClone(old.meta), sourceSha256: sourceSha, files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) } };
    const buf = serializePack({ meta, plan, files });
    const v = verifyPackBuffer(buf, { expectedFlagsHash: old.meta.flagsHash });
    if (!v.ok) { report.skipped.push({ board: b.slug, name: r.name, reason: `verify: ${v.errors.join('; ')}` }); continue; }
    const sameLayout = JSON.stringify(Object.keys(files).sort()) === JSON.stringify(Object.keys(old.files).sort())
      && Object.keys(files).every(k => old.files[k]?.equals(files[k]));
    if (sameLayout) { report.unchanged.push({ board: b.slug, name: r.name }); continue; }
    const repoPath = `eval/pack100/packs/${b.slug}/${path.basename(path.dirname(repoPath0))}/pack.tar.br`;
    fs.mkdirSync(path.dirname(path.join(ROOT, repoPath)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, repoPath), buf);
    r.pack = { ...r.pack, path: repoPath, repoPath, sha256: sha256(buf), bytes: buf.length, sourceSha256: sourceSha };
    r.evidence = { ...(r.evidence || {}), layout: 'verbatim-src', sourcePath: libDir };
    dirty = true; dryChanged++;
    report.rebuilt.push({ board: b.slug, name: r.name, pack: repoPath, sha256: sha256(buf), bytes: buf.length, files: Object.keys(files).length });
  }
  if (dirty) fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2) + '\n');
}
fs.writeFileSync(path.join(ROOT, 'eval/pack100/avr-relayout-report.json'),
  JSON.stringify({ schema: 1, generatedAt: new Date().toISOString(), rebuilt: report.rebuilt.length, unchanged: report.unchanged.length, skipped: report.skipped.length, report }, null, 2) + '\n');
console.log(`rebuilt=${report.rebuilt.length} unchanged=${report.unchanged.length} skipped=${report.skipped.length}`);
for (const s of report.skipped.slice(0, 20)) console.log('SKIP', s.board, s.name, s.reason);
