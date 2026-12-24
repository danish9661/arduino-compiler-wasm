#!/usr/bin/env node
// pack100-avr: build REAL library packs for every installable row of the four
// AVR FQBN manifests. Upstream source is NEVER edited: headers/sources are
// verbatim copies of the arduino-cli installed library (or the bundled core
// library), objects are real avr-gcc canary objects, flagsHash/argv are
// inherited from the read-only main core pack. Every pack is serialized with
// main's canonical pack-format.mjs and verified offline before being kept.
//
// Resumable: per-row results are saved in scratch/pack100/state.json.
// Scratch build/sketch dirs are removed after every row to stay under quota.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  PACK_SCHEMA, sha256, canonicalJSON, planBytes, serializePack,
  fileHashes, verifyPackBuffer, deserializePack,
} from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const WT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = '/home/danish1075/bin/arduino-cli';
const CFG = path.join(WT, 'scratch/pack100/arduino-cli.yaml');
fs.mkdirSync(path.dirname(CFG), { recursive: true });
if (!fs.existsSync(CFG)) {
  fs.writeFileSync(CFG, `directories:\n  data: /home/danish1075/.arduino15\n  user: ${path.join(WT, 'scratch/pack100/user')}\n`);
}
const CORE = '/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8';
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const AVR_READELF = path.join(GCCH, 'bin/avr-readelf');
const AVR_SIZE = path.join(GCCH, 'bin/avr-size');
const OBJCOPY = '/usr/bin/llvm-objcopy';
const LIBROOT = path.join(WT, 'scratch/pack100/user/libraries');
const WORK = path.join(WT, 'scratch/pack100/build');
const SKETCHES = path.join(WT, 'scratch/pack100/sketches');
const PACKS = path.join(WT, 'eval/pack100/packs');
const STATE_FILE = path.join(WT, 'scratch/pack100/state.json');
const REPORTS = path.join(WT, 'eval/pack100');
const DOCS = path.join(WT, 'docs');
const BUNDLED = new Set(['EEPROM', 'HID', 'SoftwareSerial', 'SPI', 'Wire']);
// Exact-name Library Manager release fallback for API drift. Source stays
// byte-for-byte unmodified; only the pinned release changes.
const FALLBACK_VERSIONS = { Blynk: ['0.6.1'] };
function candidateVersions(name, primary) {
  const out = [];
  for (const v of [primary, ...(FALLBACK_VERSIONS[name] || [])]) {
    if (v && !out.includes(String(v))) out.push(String(v));
  }
  return out;
}

const SLUGS = [
  'arduino-avr-uno',
  'arduino-avr-nano-cpu-atmega328old',
  'arduino-avr-mega-cpu-atmega2560',
  'arduino-avr-leonardo',
];

function parseArgs(argv) {
  const o = { pilot: false, limit: Infinity, board: null, reinstall: false, retryMissing: false, retryNames: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--pilot') o.pilot = true;
    else if (argv[i] === '--limit') o.limit = Number(argv[++i]);
    else if (argv[i] === '--board') o.board = argv[++i];
    else if (argv[i] === '--reinstall') o.reinstall = true;
    else if (argv[i] === '--retry-missing') o.retryMissing = true;
    else if (argv[i] === '--retry-names') o.retryNames = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`unknown arg: ${argv[i]}`);
  }
  return o;
}
const args = parseArgs(process.argv.slice(2));

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); };
const sha256File = (p) => sha256(fs.readFileSync(p));
const slugify = (s) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
const repoPath = (p) => path.relative(WT, p).split(path.sep).join('/');
const cliVersion = spawnSync(CLI, ['version'], { encoding: 'utf8' }).stdout.split('\n')[0];

function exec(args_, opts = {}) {
  return spawnSync(CLI, ['--config-file', CFG, ...args_], { encoding: 'utf8', timeout: opts.timeout || 600000 });
}
function tailErr(r, n = 6) {
  const lines = ((r.stderr || '') + '\n' + (r.stdout || ''))
    .split('\n').map((s) => s.trim()).filter(Boolean);
  const errs = lines.filter((l) => /error:|fatal error:|Error during build|undefined reference/i.test(l));
  const picked = errs.length ? errs.slice(0, 3).concat(lines.slice(-3)) : lines.slice(-n);
  return picked.join(' | ');
}
const normVer = (v) => String(v || '').replace(/(\.0)+$/g, '').trim();

function properties(dir) {
  const p = path.join(dir, 'library.properties');
  const out = {};
  if (fs.existsSync(p)) for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}
function walk(dir, prefix, files, filter, root = dir) {
  // Preserve the upstream relative path: flattening nested headers to the
  // library top level (the old behaviour) produced duplicate trees such as
  // ArduinoJson/JsonVariantConst.hpp next to ArduinoJson/Variant/... (§3).
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, prefix, files, filter, root);
    else if (e.isFile() && filter(e.name)) files[`${prefix}/${path.relative(root, p).split(path.sep).join('/')}`] = fs.readFileSync(p);
  }
}
const isSource = (n) => /\.(h|hpp|hh|hxx|c|cc|cpp|S|s)$/i.test(n);

function installedLibs() {
  const r = exec(['lib', 'list', '--format', 'json']);
  if (r.status !== 0) throw new Error(`arduino-cli lib list failed: ${tailErr(r)}`);
  const rows = JSON.parse(r.stdout).installed_libraries || [];
  return new Map(rows.map((x) => [x.library.name, x.library]));
}

/** Read the core pack (meta + plan) for one AVR board from read-only main. */
function coreInfo(slug) {
  const registry = readJson(path.join(MAIN, 'data/fqbns.json'));
  const entry = registry.fqbns.find((e) => e.slug === slug);
  if (!entry || !entry.corePack) throw new Error(`no core pack for ${slug}`);
  const fh = entry.corePack.flagsHash;
  const packPath = path.join(MAIN, entry.corePack.repoPath);
  const d = deserializePack(fs.readFileSync(packPath));
  if (d.meta.flagsHash !== fh) throw new Error(`core pack flagsHash mismatch for ${slug}`);
  const props = [];
  for (let i = 0; i < d.meta.cliArgs.length; i++)
    if (d.meta.cliArgs[i] === '--build-property') props.push(['--build-property', d.meta.cliArgs[++i]]);
  if (!d.plan.steps || !d.plan.steps[0] || !d.plan.steps[0].argv)
    throw new Error(`core pack ${slug} has no harvested argv step`);
  return { flagsHash: fh, meta: d.meta, plan: d.plan, props, packPath };
}

function makeCanary(sketchDir, stem, include) {
  fs.mkdirSync(sketchDir, { recursive: true });
  for (const f of fs.readdirSync(sketchDir)) if (f.endsWith('.ino')) fs.rmSync(path.join(sketchDir, f));
  const sketch = path.join(sketchDir, `${stem}.ino`);
  fs.writeFileSync(sketch, `#include <${include}>\nvoid setup() {}\nvoid loop() {}\n`);
  return sketch;
}
function compileSketch(fqbn, sketch, buildDir, props) {
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildDir, { recursive: true });
  const r = exec(['compile', '-b', fqbn, sketch, '--build-path', buildDir, ...props.flat()]);
  return { ok: r.status === 0, err: tailErr(r) };
}

function findObjRoot(buildDir, libDirName) {
  const guess = path.join(buildDir, 'libraries', libDirName);
  if (fs.existsSync(guess)) return guess;
  const root = path.join(buildDir, 'libraries');
  if (!fs.existsSync(root)) return null;
  const norm = (s) => s.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  const hit = fs.readdirSync(root, { withFileTypes: true })
    .find((e) => e.isDirectory() && norm(e.name) === norm(libDirName));
  return hit ? path.join(root, hit.name) : null;
}

function collectObjects({ objRoot, name, files }) {
  const objects = [];
  if (!objRoot || !fs.existsSync(objRoot)) return objects;
  const collect = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) collect(p);
      else if (e.isFile() && e.name.endsWith('.o')) {
        // Only genuine AVR objects belong in an AVR pack.
        const eh = spawnSync(AVR_READELF, ['-h', p], { encoding: 'utf8' });
        if (eh.status !== 0 || !/Atmel AVR/i.test(eh.stdout || '')) continue;
        // Drop foreign-platform stubs (compiled empty by arduino-cli).
        const sz = spawnSync(AVR_SIZE, ['-A', p], { encoding: 'utf8' });
        const used = (sz.stdout || '').split('\n').reduce((n, l) => {
          const m = l.match(/^\.(?:text|data|bss)\S*\s+(\d+)/);
          return n + (m ? +m[1] : 0);
        }, 0) > 0;
        if (!used) continue;
        const rel = path.relative(objRoot, p).split(path.sep).join('/');
        const dst = path.join(WORK, name, 'obj', rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        const s = spawnSync(OBJCOPY, ['--strip-debug', p, dst], { encoding: 'utf8' });
        if (s.status !== 0) throw new Error(`strip failed for ${rel}: ${s.stderr}`);
        files[`obj/${name}/${rel}`] = fs.readFileSync(dst);
        objects.push(`obj/${name}/${rel}`);
      }
    }
  };
  collect(objRoot);
  return objects;
}

// ---------------------------------------------------------------------------
const canonical = readJson(path.join(MAIN, 'data/top-100-libraries.json'));
const family = readJson(path.join(MAIN, 'data/top-100-libraries.avr.json'));
if (canonical.libraries.length !== 100 || family.rows.length !== 100) throw new Error('canonical/family manifests are not 100 rows');

const slugs = args.board ? SLUGS.filter((s) => s === args.board) : SLUGS;
if (!slugs.length) throw new Error(`--board ${args.board} matched no AVR slug`);

const state = fs.existsSync(STATE_FILE) ? readJson(STATE_FILE) : { rows: {} };
const saveState = () => writeJson(STATE_FILE, state);
// Seed resumable state from the current canonical manifests so an incremental
// retry never re-runs or overwrites already-recorded packed/failure rows.
for (const slug of SLUGS) {
  const mfPath = path.join(MAIN, `data/fqbns/${slug}/libraries.json`);
  if (!fs.existsSync(mfPath)) continue;
  for (const r of readJson(mfPath).rows) {
    if (r.status === 'not-applicable-to-family') continue;
    const key = `${slug}::${r.name}`;
    if (!state.rows[key]) {
      state.rows[key] = { rank: r.rank, name: r.name, status: r.status, reason: r.reason,
        ...(r.pack ? { pack: r.pack } : {}) };
    }
  }
}
saveState();
// Transient download failures must not become permanent named reasons.
if (args.retryMissing) {
  let cleared = 0;
  for (const [key, v] of Object.entries(state.rows)) {
    if (!v.pack && /did not install|no source available/.test(v.reason || '')) {
      delete state.rows[key]; cleared++;
    }
  }
  console.log(`--retry-missing: cleared ${cleared} transient install-failure rows`);
  saveState();
}
if (args.retryNames.length) {
  let cleared = 0;
  for (const [key, v] of Object.entries(state.rows)) {
    if (!v.pack && args.retryNames.includes(v.name)) { delete state.rows[key]; cleared++; }
  }
  console.log(`--retry-names: cleared ${cleared} failure rows for ${args.retryNames.join(', ')}`);
  saveState();
}
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(SKETCHES, { recursive: true });
fs.mkdirSync(PACKS, { recursive: true });

const sourceShas = {
  'packs/pack-format.mjs': sha256File(path.join(MAIN, 'packs/pack-format.mjs')),
  'packs/verify.mjs': sha256File(path.join(MAIN, 'packs/verify.mjs')),
  'data/top-100-libraries.json': sha256File(path.join(MAIN, 'data/top-100-libraries.json')),
  'data/top-100-libraries.avr.json': sha256File(path.join(MAIN, 'data/top-100-libraries.avr.json')),
  'data/fqbns.json': sha256File(path.join(MAIN, 'data/fqbns.json')),
};

// --- Phase A: install every pinned library version into worktree scratch ------
const needInstall = new Map();
for (const slug of slugs) {
  const m = readJson(path.join(MAIN, `data/fqbns/${slug}/libraries.json`));
  for (const r of m.rows) {
    if (r.status !== 'installable-not-packed') continue;
    const c = canonical.libraries[r.rank - 1];
    if (BUNDLED.has(r.name)) continue;
    const v = c.indexVersion || r.version || null;
    if (v) needInstall.set(r.name, v);
  }
}
let libs = installedLibs();
for (const [name, version] of needInstall) {
  const cur = libs.get(name);
  if (cur && normVer(cur.version) === normVer(version) && !args.reinstall) continue;
  process.stdout.write(`install ${name}@${version} ... `);
  let r = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    r = exec(['lib', 'install', `${name}@${version}`]);
    if (r.status === 0) break;
    exec(['lib', 'index']); // refresh Library Manager index (also retries DNS)
  }
  if (r.status !== 0) {
    console.log(`FAILED: ${tailErr(r, 3)}`);
  } else {
    console.log('ok');
    libs = installedLibs();
  }
}

// --- Phase B: build packs ----------------------------------------------------
libs = installedLibs();
for (const slug of slugs) {
  const spec = readJson(path.join(MAIN, `data/fqbns/${slug}/libraries.json`));
  const core = coreInfo(slug);
  console.log(`\n=== ${spec.fqbn} flagsHash=${core.flagsHash} ===`);
  const fqbn = spec.fqbn;
  let built = 0, attempted = 0;
  for (const famRow of family.rows) {
    const rank = famRow.rank;
    const cRow = canonical.libraries[rank - 1];
    const src = spec.rows[rank - 1];
    if (!src || src.rank !== rank || src.name !== cRow.name) throw new Error(`row ${rank} name mismatch`);
    if (src.status !== 'installable-not-packed') continue;
    const name = cRow.name;
    const key = `${slug}::${name}`;
    if (state.rows[key]) continue; // already attempted (packed or honestly failed): never redo
    if (attempted >= args.limit) break;
    attempted++;

    const pinned = BUNDLED.has(name) ? null : (cRow.indexVersion || src.version || null);
    const versions = BUNDLED.has(name) ? [null] : candidateVersions(name, pinned);
    let libDir = null, version = null, candidates = [], sourceLabel = '', bundled = false;
    let builtAttempt = null, lastErr = '';
    const stem = slugify(name);
    const sketchDir = path.join(SKETCHES, slug, stem);
    const buildDir = path.join(WORK, slug, stem);
    if (!BUNDLED.has(name) && !versions.length) {
      const reason = `no exact Library Manager entry named "${name}"; no source was invented or substituted under a different name`;
      state.rows[key] = { rank, name, status: 'installable-not-packed', reason, version: null };
      saveState();
      console.log(`${String(rank).padStart(3)} ${name.padEnd(36)} FAIL: ${reason.slice(0, 90)}`);
      continue;
    }
    for (const candVer of versions) {
      if (BUNDLED.has(name)) {
        libDir = path.join(CORE, 'libraries', name);
        version = properties(libDir).version || '1.8.8';
        candidates = [`${name}.h`];
        sourceLabel = `bundled arduino:avr@1.8.8 library ${name}@${version}`;
        bundled = true;
      } else {
        let lib = libs.get(name);
        const curVer = lib ? (properties(lib.install_dir).version || lib.version || '') : '';
        if (!lib || normVer(curVer) !== normVer(candVer)) {
          let ins = null;
          for (let attempt = 0; attempt < 4; attempt++) {
            ins = exec(['lib', 'install', `${name}@${candVer}`]);
            if (ins.status === 0) break;
            exec(['lib', 'index']);
          }
          if (!ins || ins.status !== 0) { lastErr = ins ? tailErr(ins, 4) : 'install failed'; continue; }
          libs = installedLibs();
          lib = libs.get(name);
        }
        if (!lib || !lib.install_dir || !fs.existsSync(lib.install_dir)) {
          lastErr = `arduino-cli did not install ${name}@${candVer} into worktree scratch; no source available, no pack fabricated`;
          continue;
        }
        libDir = lib.install_dir;
        version = properties(libDir).version || lib.version || candVer || '0.0.0';
        if (normVer(version) !== normVer(candVer)) {
          lastErr = `requested ${name}@${candVer} but installed source reports version ${version}`;
          continue;
        }
        candidates = (lib.provides_includes || []).filter((h) => /\.h(pp|xx)?$/i.test(h));
        const src0 = fs.existsSync(path.join(libDir, 'src')) ? path.join(libDir, 'src') : libDir;
        const discovered = new Set();
        const scan = (d) => {
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) scan(p);
            else if (e.isFile() && /\.h(pp|xx)?$/i.test(e.name)) discovered.add(e.name);
          }
        };
        scan(src0);
        const ranked = [...discovered].sort((a, b) => {
          const sa = slugify(name).replace(/_/g, '').toLowerCase();
          const score = (h) => h.toLowerCase().includes(sa) ? 0 : 1;
          return score(a) - score(b) || a.localeCompare(b);
        });
        candidates = [...new Set([...candidates, ...ranked])];
        if (!candidates.length) candidates = [name.replace(/[^A-Za-z0-9]/g, '') + '.h'];
        sourceLabel = `arduino-cli installed ${name}@${version} (unmodified upstream source)`;
        bundled = false;
      }

      for (let hi = 0; hi < Math.min(candidates.length, 6); hi++) {
        const header = candidates[hi];
        let sketch;
        if (bundled) {
          const probe = path.join(MAIN, `eval/m0/avr/probe-libs/${name}/${name}.ino`);
          fs.mkdirSync(sketchDir, { recursive: true });
          sketch = path.join(sketchDir, `${name}.ino`);
          fs.writeFileSync(sketch, fs.existsSync(probe) ? fs.readFileSync(probe) : `#include <${header}>\nvoid setup() {}\nvoid loop() {}\n`);
        } else {
          sketch = makeCanary(sketchDir, stem, header);
          const deps = (properties(libDir).depends || '').split(',').map((s) => s.trim()).filter(Boolean);
          if (deps.length) {
            const extra = deps.slice(0, 3).map((d) => `#include <${d.replace(/[^A-Za-z0-9]/g, '')}.h>`).join('\n');
            fs.writeFileSync(sketch, `${extra}\n${fs.readFileSync(sketch, 'utf8')}`);
          }
        }
        const res = compileSketch(fqbn, sketch, path.join(buildDir, `gcc${hi}`), core.props);
        if (res.ok) { builtAttempt = { buildDir: path.join(buildDir, `gcc${hi}`), sketch, header }; break; }
        lastErr = res.err;
      }
      if (builtAttempt) break;
    }

    if (!builtAttempt) {
      const reason = `installed ${name}@${version} but no canary header compiled for ${fqbn} with the core pack flags (${candidates.slice(0, 6).join(', ')}): ${lastErr.slice(0, 400)}`;
      state.rows[key] = { rank, name, status: 'installable-not-packed', reason, version };
      saveState();
      console.log(`${String(rank).padStart(3)} ${name.padEnd(36)} FAIL: ${lastErr.slice(0, 90)}`);
      fs.rmSync(buildDir, { recursive: true, force: true });
      continue;
    }

    try {
      const files = {};
      const srcDir = fs.existsSync(path.join(libDir, 'src')) ? path.join(libDir, 'src') : libDir;
      walk(srcDir, `include/${name}`, files, isSource);
      if (fs.existsSync(path.join(libDir, 'library.properties')))
        files['library.properties'] = fs.readFileSync(path.join(libDir, 'library.properties'));
      const objects = collectObjects({
        objRoot: findObjRoot(builtAttempt.buildDir, path.basename(libDir)), name, files,
      });

      const sourceFileSha256 = Object.fromEntries(
        Object.keys(files).filter((k) => k.startsWith(`include/${name}/`))
          .sort().map((k) => [k, sha256(files[k])]),
      );
      const sourceSha = sha256(canonicalJSON(sourceFileSha256));

      const plan = {
        schema: PACK_SCHEMA, kind: 'lib', family: 'avr', fqbn, coreVersion: '1.8.8',
        name, version, flagsHash: core.flagsHash,
        abiFlags: core.plan.abiFlags, defines: core.plan.defines,
        includeDirs: [`include/${name}`],
        artifacts: { headers: `include/${name}`, objects, canary: 'canary.json' },
        // Harvested argv from the read-only core pack plan (correct -mmcu per board).
        steps: [core.plan.steps[0]],
        notes: [
          'Headers/sources copied byte-for-byte from the arduino-cli installed library; no upstream edit.',
          'Objects are real avr-gcc canary objects with the core pack flags, debug stripped.',
          `flagsHash inherited from the core pack: ${core.flagsHash}.`,
          'Compile argv harvested from the core pack plan; link step comes from the core pack.',
        ],
      };
      files['canary.json'] = JSON.stringify({
        schema: 1, sketch: repoPath(builtAttempt.sketch), fqbn, header: builtAttempt.header,
        gccBuildExit: 0, objectCount: objects.length, headerOnly: objects.length === 0,
        sourceSha256: sourceSha, sourceFileSha256,
      }, null, 2) + '\n';
      files['NOTICE'] = [
        `Library pack ${name} ${version} for arduino:avr@1.8.8 / ${fqbn}.`,
        `Sources: ${sourceLabel}. No upstream source was edited.`,
        'Objects: real avr-gcc canary build with the core pack flags, debug stripped.',
        `flagsHash inherited from core pack: ${core.flagsHash}.`,
        '',
      ].join('\n');
      const meta = {
        schema: PACK_SCHEMA, kind: 'lib', name, version, family: 'avr', fqbn,
        coreVersion: '1.8.8', flagsHash: core.flagsHash, arduinoCliVersion: cliVersion,
        builtAt: new Date(0).toISOString(), libraryProperties: properties(libDir),
        sourceSha256: sourceSha,
        files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) },
      };
      const buf = serializePack({ meta, plan, files });
      const v = verifyPackBuffer(buf, { expectedFlagsHash: core.flagsHash });
      if (!v.ok) throw new Error(`refusing to publish: ${v.errors.join('; ')}`);
      const packKey = `${stem}@${version}@avr@${core.flagsHash}`;
      const packPath = path.join(PACKS, slug, packKey, 'pack.tar.br');
      fs.mkdirSync(path.dirname(packPath), { recursive: true });
      fs.writeFileSync(packPath, buf);
      state.rows[key] = {
        rank, name, status: 'packed', version,
        pack: {
          path: packPath, repoPath: repoPath(packPath), sha256: sha256(buf), bytes: buf.length,
          version, flagsHash: core.flagsHash, verified: v.ok, fqbn, coreVersion: '1.8.8',
          sourceSha256: sourceSha, sourceFileCount: Object.keys(sourceFileSha256).length,
          objectCount: objects.length, canaryHeader: builtAttempt.header,
        },
        reason: `real GCC canary pack built from ${sourceLabel} (header ${builtAttempt.header}, ${objects.length} objects); no upstream source edited`,
        sourceFileSha256,
      };
      saveState();
      built++;
      console.log(`${String(rank).padStart(3)} ${name.padEnd(36)} packed v${version} objects=${objects.length} bytes=${buf.length}`);
    } catch (e) {
      state.rows[key] = {
        rank, name, status: 'installable-not-packed', version,
        reason: `pack build failed for ${fqbn}: ${e.message.slice(0, 400)}`,
      };
      saveState();
      console.log(`${String(rank).padStart(3)} ${name.padEnd(36)} FAIL: ${e.message.slice(0, 90)}`);
    } finally {
      fs.rmSync(buildDir, { recursive: true, force: true });
    }
  }
  console.log(`${slug}: attempted=${attempted} built=${built}`);
}

if (args.pilot) {
  console.log('\nPILOT complete (manifests/reports not written).');
  process.exit(0);
}

// --- Phase C: copy the 41 pre-existing verified Uno packs into the worktree --
let copied = 0;
for (const slug of SLUGS) {
  const m = readJson(path.join(MAIN, `data/fqbns/${slug}/libraries.json`));
  for (const r of m.rows) {
    if (r.status !== 'packed' || !r.pack) continue;
    const key = `${slug}::${r.name}`;
    if (state.rows[key] && state.rows[key].pack) continue; // freshly built wins
    const srcPack = path.join(MAIN, r.pack.repoPath);
    if (!fs.existsSync(srcPack)) throw new Error(`pre-existing packed row has no file: ${srcPack}`);
    const stem = slugify(r.name);
    const packKey = `${stem}@${r.pack.version}@avr@${r.pack.flagsHash}`;
    const dst = path.join(PACKS, slug, packKey, 'pack.tar.br');
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (path.resolve(srcPack) !== path.resolve(dst)) fs.copyFileSync(srcPack, dst);
    if (sha256File(dst) !== r.pack.sha256) throw new Error(`copied pack hash mismatch: ${r.name}`);
    state.rows[key] = { ...r, pack: { ...r.pack, path: dst, repoPath: repoPath(dst) } };
    copied++;
  }
}
saveState();
console.log(`copied ${copied} pre-existing verified packs into worktree`);

// --- Phase D: write updated manifests + reports + docs -----------------------
const registryEntries = [];
const registry = readJson(path.join(MAIN, 'data/fqbns.json'));
let grandBytes = 0, grandPacked = 0;
const docsRows = [];
for (const slug of SLUGS) {
  const base = readJson(path.join(MAIN, `data/fqbns/${slug}/libraries.json`));
  const regEntry = registry.fqbns.find((e) => e.slug === slug);
  const rows = [];
  for (const cRow of canonical.libraries) {
    const rank = cRow.rank;
    const orig = base.rows[rank - 1];
    const applied = state.rows[`${slug}::${cRow.name}`];
    const row = { ...orig, rank, name: cRow.name };
    if (applied) {
      row.status = applied.status;
      row.reason = applied.reason;
      if (applied.pack) row.pack = { ...applied.pack, path: applied.pack.repoPath || applied.pack.path };
      else row.pack = null;
      if (applied.version !== undefined) row.version = applied.version;
    }
    rows.push(row);
  }
  const counts = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
  for (const r of rows) counts[r.status]++;
  const packedRows = rows.filter((r) => r.status === 'packed');
  const totalBytes = packedRows.reduce((n, r) => n + r.pack.bytes, 0);
  grandBytes += totalBytes; grandPacked += packedRows.length;

  const manifest = {
    ...base,
    generatedAt: new Date().toISOString(),
    source: `data/top-100-libraries.json (canonical names/order); pack100-avr real GCC-built packs in eval/pack100/packs; verified with main packs/pack-format.mjs + packs/verify.mjs. No upstream source edited; no runtime/browser/L2/ready claim.`,
    counts,
    rows,
  };
  writeJson(path.join(WT, `data/fqbns/${slug}/libraries.json`), manifest);

  const regCopy = { ...regEntry, libraryManifestCounts: counts, libraryFlagsHash: packedRows.length ? packedRows[0].pack.flagsHash : null };
  registryEntries.push(regCopy);

  const failures = rows.filter((r) => r.status === 'installable-not-packed')
    .map((r) => ({ rank: r.rank, name: r.name, reason: r.reason, version: r.version ?? null }));
  const report = {
    schema: 1, fqbn: base.fqbn, slug, family: 'avr', board: base.board,
    coreFlagsHash: base.coreFlagsHash, generatedAt: new Date().toISOString(),
    sourceShas,
    sourceScriptShas: {
      'packs/build-pack100-avr.mjs': sha256File(path.join(WT, 'packs/build-pack100-avr.mjs')),
      'packs/test-pack100-avr.mjs': fs.existsSync(path.join(WT, 'packs/test-pack100-avr.mjs'))
        ? sha256File(path.join(WT, 'packs/test-pack100-avr.mjs')) : null,
    },
    counts, totalBytes,
    packed: packedRows.map((r) => ({
      rank: r.rank, name: r.name, version: r.pack.version, sha256: r.pack.sha256,
      bytes: r.pack.bytes, flagsHash: r.pack.flagsHash, sourceSha256: r.pack.sourceSha256 || null,
      objectCount: r.pack.objectCount ?? null, repoPath: r.pack.repoPath,
    })),
    failures,
    note: 'Evaluation artifact only. Every packed row is backed by a real verified pack under eval/pack100/packs. No L2/ready/browser claim.',
  };
  writeJson(path.join(REPORTS, `${slug}.json`), report);
  docsRows.push({ slug, fqbn: base.fqbn, flagsHash: base.coreFlagsHash, counts, totalBytes, failures });
}

const mergedRegistry = registry.fqbns.map((e) => registryEntries.find((x) => x.slug === e.slug) || e);
let globalPacked = 0;
for (const e of mergedRegistry) {
  const mp = path.join(WT, e.libraryManifest);
  if (!fs.existsSync(mp)) continue;
  globalPacked += readJson(mp).rows.filter((r) => r.status === 'packed').length;
}
writeJson(path.join(WT, 'data/fqbns.json'), {
  ...registry, generatedAt: new Date().toISOString(), totalPackedRows: globalPacked, fqbns: mergedRegistry,
});
// Reports record the provenance source shas, including data/fqbns.json, so
// refresh that hash and rewrite the reports after the registry is final.
sourceShas['data/fqbns.json'] = sha256File(path.join(WT, 'data/fqbns.json'));
for (const slug of SLUGS) {
  const rp = path.join(REPORTS, `${slug}.json`);
  const rep = readJson(rp);
  rep.sourceShas = sourceShas;
  writeJson(rp, rep);
}

const md = [];
md.push('# pack100-avr — real library packs for all four AVR FQBNs');
md.push('');
md.push('Every packed row below is backed by a real pack built from unmodified arduino-cli installed library source (or the bundled AVR core library), with real avr-gcc canary objects and flagsHash/argv inherited from the read-only core pack. No upstream source was edited. No L2/ready/browser claim.');
md.push('');
md.push('| FQBN | flagsHash | packed | installable-not-packed | not-applicable | packed bytes |');
md.push('|---|---|---:|---:|---:|---:|');
for (const d of docsRows) {
  md.push(`| ${d.fqbn} | \`${d.flagsHash}\` | ${d.counts.packed} | ${d.counts['installable-not-packed']} | ${d.counts['not-applicable-to-family']} | ${d.totalBytes} |`);
}
md.push('');
md.push(`**Total packed rows:** ${grandPacked} &nbsp; **Total packed bytes:** ${grandBytes}`);
md.push('');
md.push('## Failures (honest named reasons)');
md.push('');
for (const d of docsRows) {
  md.push(`### ${d.fqbn}`);
  md.push('');
  if (!d.failures.length) md.push('- none');
  else for (const f of d.failures) md.push(`- **#${f.rank} ${f.name}** (${f.version || 'no pinned version'}): ${f.reason}`);
  md.push('');
}
md.push('## Sources read (unchanged)');
md.push('');
for (const [k, v] of Object.entries(sourceShas)) md.push(`- \`${k}\` sha256 \`${v}\``);
md.push('');
md.push('Packs live under `eval/pack100/packs/<slug>/`. Verify offline with `node <main>/packs/verify.mjs eval/pack100/packs` and `node packs/test-pack100-avr.mjs`.');
md.push('');
fs.mkdirSync(DOCS, { recursive: true });
fs.writeFileSync(path.join(DOCS, 'pack100-avr.md'), md.join('\n'));

console.log(`\nWrote ${SLUGS.length} manifests + reports; total packed=${grandPacked} bytes=${grandBytes}`);
