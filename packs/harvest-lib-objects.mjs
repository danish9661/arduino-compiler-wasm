#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Harvest real GCC objects for a packed row whose pack ships sources but
// zero objects (builder canary collected none — library-dir naming or
// header collision). Compiles a header canary with arduino-cli for the
// exact board, selects only objects whose build-library dir matches this
// library (name/props/dirname slug), strips debug, and injects them into
// the existing pack (plus any missing upstream source files). flagsHash,
// plan ABI and existing objects are untouched; manifest sha/bytes/counts
// are updated and the pack is re-verified offline.
//
//   node packs/harvest-lib-objects.mjs --slug <slug> --name <LibName>
//     --cli-fqbn <fqbn> [--config <arduino-cli.yaml>] [--objcopy <path>]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { deserializePack, serializePack, verifyPackBuffer, planBytes, fileHashes, sha256, canonicalJSON } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const arg = (n, d = null) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const SLUG = arg('slug'), NAME = arg('name'), CLI_FQBN = arg('cli-fqbn');
const CONFIG = arg('config'), OBJCOPY = arg('objcopy', '/usr/bin/llvm-objcopy');
const CLI = `${HOME_DIR}/bin/arduino-cli`;
if (!SLUG || !NAME || !CLI_FQBN) throw new Error('need --slug --name --cli-fqbn');
const slugOf = (s) => String(s).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
const propsOf = (dir) => {
  const p = path.join(dir, 'library.properties'); const o = {};
  if (fs.existsSync(p)) for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0) o[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
  return o;
};

const mfPath = path.join(ROOT, 'data/fqbns', SLUG, 'libraries.json');
const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
const row = [...(mf.rows || []), ...(mf.extensions || [])].find(r => r.name === NAME && r.status === 'packed' && r.pack);
if (!row) throw new Error(`${SLUG} ${NAME}: no packed row`);
const packRel = row.pack.repoPath || row.pack.path;
const packPath = path.isAbsolute(packRel) ? packRel : path.join(ROOT, packRel);
const pack = deserializePack(fs.readFileSync(packPath));

// Resolve installed lib dir: pack meta.sourcePath if present, else candidates.
const CANDIDATES = [
  pack.meta.sourcePath,
  path.join(ROOT, 'scratch/user/libraries', NAME),
  `${HOME_DIR}/Arduino/libraries/${NAME}`,
  `${HOME_DIR}/.arduino15/packages/arduino/hardware/avr/1.8.8/libraries/${NAME}`,
  `${HOME_DIR}/.arduino15/packages/rp2040/hardware/rp2040/6.0.0/libraries/${NAME}`,
  `${HOME_DIR}/.arduino15/packages/esp32/hardware/esp32/3.3.10/libraries/${NAME}`,
  `${HOME_DIR}/.arduino15/packages/STMicroelectronics/hardware/stm32/2.12.0/libraries/${NAME}`,
].filter(Boolean);
const libDir = CANDIDATES.find(d => fs.existsSync(path.join(d, 'library.properties'))
  && String(propsOf(d).version || '') === String(row.pack.version || propsOf(d).version));
if (!libDir) throw new Error(`${SLUG} ${NAME}: installed source not found (tried ${CANDIDATES.join(', ')})`);
const libProps = propsOf(libDir);
const srcDir = fs.existsSync(path.join(libDir, 'src')) ? path.join(libDir, 'src') : libDir;
const isSource = (n) => /\.(h|hpp|hh|hxx|c|cc|cpp|C|S|s)$/i.test(n);
const srcFiles = new Map();
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, `${rel}${e.name}/`);
    else if (e.isFile() && isSource(e.name)) srcFiles.set(`${rel}${e.name}`, p);
  }
})(srcDir, '');

// Canary compile.
const work = path.join(ROOT, 'scratch/harvest', `${SLUG}-${slugOf(NAME)}`);
fs.rmSync(work, { recursive: true, force: true });
const sketchDir = path.join(work, slugOf(NAME));
fs.mkdirSync(sketchDir, { recursive: true });
const header = String(libProps.includes || '').split(',').map(s => s.trim()).find(s => /\.h(pp|xx)?$/i.test(s)) || `${NAME}.h`;
fs.writeFileSync(path.join(sketchDir, `${slugOf(NAME)}.ino`), `#include <${header}>\nvoid setup(){}\nvoid loop(){}\n`);
const cliArgs = [...(CONFIG ? ['--config-file', CONFIG] : []), 'compile', '-b', CLI_FQBN, sketchDir, '--build-path', path.join(work, 'build'), '--warnings', 'none'];
const r = spawnSync(CLI, cliArgs, { encoding: 'utf8', timeout: 900000, env: { ...process.env, TMPDIR: path.join(ROOT, 'scratch/tmpdir') } });
if (r.status !== 0) throw new Error(`${SLUG} ${NAME}: canary failed: ${String(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-4).join(' | ')}`);

// Select objects belonging to THIS library.
const buildLibs = path.join(work, 'build', 'libraries');
const wantedSlugs = new Set([slugOf(NAME).toLowerCase(), slugOf(libProps.name || '').toLowerCase(), slugOf(path.basename(libDir)).toLowerCase()]);
const srcNoExt = new Set([...srcFiles.keys()].map(p => p.replace(/\.(cpp|cxx|cc|c|S|s)$/i, '')));
const selected = [];
if (fs.existsSync(buildLibs)) {
  for (const d of fs.readdirSync(buildLibs, { withFileTypes: true })) {
    if (!d.isDirectory() || !wantedSlugs.has(slugOf(d.name).toLowerCase())) continue;
    const root = path.join(buildLibs, d.name);
    (function w2(dir, rel) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) w2(p, `${rel}${e.name}/`);
        else if (e.isFile() && e.name.endsWith('.o') && srcNoExt.has(`${rel}${e.name.replace(/\.o$/i, '').replace(/\.(cpp|cxx|cc|c|S|s)$/i, '')}`)) selected.push({ abs: p, rel: `${rel}${e.name}` });
      }
    })(root, '');
  }
}
if (!selected.length) throw new Error(`${SLUG} ${NAME}: canary produced no objects for this library (build libs: ${fs.existsSync(buildLibs) ? fs.readdirSync(buildLibs).join(',') : 'none'})`);

// Inject: missing upstream sources (correct relpaths) + stripped objects.
const files = { ...pack.files };
let addedSrc = 0;
for (const [rel, abs] of srcFiles) {
  const key = `include/${NAME}/${rel}`;
  if (!files[key]) { files[key] = fs.readFileSync(abs); addedSrc++; }
}
const objPrefix = (Object.keys(files).find(k => k.startsWith('obj/') && k.endsWith('.o')) || `obj/${NAME}/`).replace(/[^/]+$/, '');
for (const s of selected) {
  const stripped = path.join(work, `stripped-${slugOf(s.rel)}.o`);
  const c = spawnSync(OBJCOPY, ['--strip-debug', s.abs, stripped], { encoding: 'utf8' });
  if (c.status !== 0) throw new Error(`objcopy failed for ${s.rel}: ${c.stderr}`);
  files[`${objPrefix}${s.rel}`] = fs.readFileSync(stripped);
}
const objects = Object.keys(files).filter(k => k.startsWith('obj/') && k.endsWith('.o')).sort();
const plan = structuredClone(pack.plan);
if (plan.artifacts) plan.artifacts.objects = objects;
if (Array.isArray(plan.objects)) plan.objects = objects;
const meta = structuredClone(pack.meta);
if (addedSrc) {
  const sourceFiles = Object.fromEntries(Object.keys(files).filter(k => k.startsWith('include/')).sort().map(k => [k, sha256(files[k])]));
  meta.sourceSha256 = sha256(canonicalJSON(sourceFiles));
  if (meta.files) for (const k of Object.keys(sourceFiles)) meta.files[k] = sourceFiles[k];
}
meta.files = { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) };
const buf = serializePack({ meta, plan, files });
const v = verifyPackBuffer(buf, { expectedFlagsHash: pack.meta.flagsHash });
if (!v.ok) throw new Error(`${SLUG} ${NAME}: verify failed: ${v.errors.join('; ')}`);
fs.writeFileSync(packPath, buf);
row.pack = { ...row.pack, sha256: sha256(buf), bytes: buf.length };
if ('objects' in row.pack) row.pack.objects = objects.length;
if ('objectCount' in row.pack) row.pack.objectCount = objects.length;
delete row.pack.headerOnly;
fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2) + '\n');
console.log(`${SLUG} ${NAME}: harvested ${selected.length} objects (addedSrc=${addedSrc}) -> ${objects.length} total, pack ${buf.length} B sha=${sha256(buf).slice(0, 12)}`);
fs.rmSync(work, { recursive: true, force: true });
