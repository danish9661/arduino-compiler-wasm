#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Pack all remaining core-bundled libraries for esp32, rp2040, or stm32 into
// verified per-board extension packs, without modifying any upstream source or
// altering the canonical 100 rows.
//
//   node packs/pack-core-libs.mjs --family esp32 [--concurrency 4]
//   node packs/pack-core-libs.mjs --family rp2040 [--concurrency 4]
//   node packs/pack-core-libs.mjs --family stm32 [--concurrency 4]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  PACK_SCHEMA, sha256, canonicalJSON, planBytes, serializePack,
  fileHashes, verifyPackBuffer, deserializePack,
} from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.HOME ?? `${HOME_DIR}`;
const CLI = path.join(HOME, 'bin/arduino-cli');
const REGISTRY = path.join(ROOT, 'data/fqbns.json');
const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];

const FAMILIES = {
  esp32: {
    coreVersion: '3.3.10',
    libDir: path.join(HOME, '.arduino15/packages/esp32/hardware/esp32/3.3.10/libraries'),
    objcopy: () => '/usr/bin/llvm-objcopy',
    cliFqbn: (fqbn) => fqbn,
  },
  rp2040: {
    coreVersion: '6.0.0',
    libDir: path.join(HOME, '.arduino15/packages/rp2040/hardware/rp2040/6.0.0/libraries'),
    objcopy: (fqbn) => fqbn.includes('arch=riscv')
      ? path.join(HOME, '.arduino15/packages/rp2040/tools/pqt-gcc-riscv/5.0.0-9576866/bin/riscv32-unknown-elf-objcopy')
      : path.join(HOME, '.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-objcopy'),
    cliFqbn: (fqbn) => (fqbn === 'rp2040:rp2040:rpipicow' || fqbn === 'rp2040:rp2040:rpipico2w')
      ? `${fqbn}:ipbtstack=ipv4btcble`
      : fqbn,
  },
  stm32: {
    coreVersion: '2.12.0',
    libDir: path.join(HOME, '.arduino15/packages/STMicroelectronics/hardware/stm32/2.12.0/libraries'),
    objcopy: () => path.join(HOME, '.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1/bin/arm-none-eabi-objcopy'),
    cliFqbn: (fqbn) => fqbn,
  },
  renesas: {
    coreVersion: '1.6.0',
    libDir: path.join(HOME, '.arduino15/packages/arduino/hardware/renesas_uno/1.6.0/libraries'),
    objcopy: () => path.join(HOME, '.arduino15/packages/arduino/tools/arm-none-eabi-gcc/7-2017q4/bin/arm-none-eabi-objcopy'),
    cliFqbn: (fqbn) => fqbn,
  },
};

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? def : process.argv[i + 1];
}
const FAMILY = arg('family');
if (!FAMILIES[FAMILY]) throw new Error('--family must be esp32 | rp2040 | stm32 | renesas');
const CONCURRENCY = Math.max(1, Number(arg('concurrency', '4')) || 4);
const ONLY = arg('only') ? new Set(arg('only').split(',')) : null;

const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJSON = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); };
const recount = (rows) => {
  const out = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of rows) out[r.status] = (out[r.status] ?? 0) + 1;
  return out;
};
const slugOf = (s) => String(s).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');

function run(argv, timeout = 300000) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', done = false;
    const p = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (status) => { if (done) return; done = true; clearTimeout(t); resolve({ status, stdout, stderr }); };
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} finish(-99); }, timeout);
    p.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    p.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    p.on('error', () => finish(-1));
    p.on('close', (c) => finish(c));
  });
}

function properties(dir) {
  const props = {};
  const p = path.join(dir, 'library.properties');
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const j = line.indexOf('=');
      if (j > 0) props[line.slice(0, j).trim()] = line.slice(j + 1).trim();
    }
  }
  return props;
}

function allFiles(dir, prefix, out = {}) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) allFiles(p, `${prefix}/${e.name}`, out);
    else if (e.isFile()) out[`${prefix}/${e.name}`] = fs.readFileSync(p);
  }
  return out;
}

function headerCandidates(libName, libDir, props) {
  const srcDir = fs.existsSync(path.join(libDir, 'src')) ? path.join(libDir, 'src') : libDir;
  const topHeaders = fs.existsSync(srcDir)
    ? fs.readdirSync(srcDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.h(pp|xx)?$/i.test(e.name) && e.name !== 'dummy.h')
      .map((e) => e.name)
    : [];
  const declared = String(props.includes || '').split(',').map((s) => s.trim()).filter((s) => /\.h(pp|xx)?$/i.test(s));
  const exact = topHeaders.find((h) => h.toLowerCase() === `${libName.toLowerCase()}.h`);
  const noUnder = topHeaders.find((h) => h.toLowerCase() === `${libName.replace(/_/g, '').toLowerCase()}.h`);
  return [...new Set([
    ...declared,
    ...(exact ? [exact] : []),
    ...(noUnder ? [noUnder] : []),
    ...topHeaders,
  ])].slice(0, 6);
}

const cfg = FAMILIES[FAMILY];
const coreLibs = fs.readdirSync(cfg.libDir, { withFileTypes: true })
  .filter((e) => e.isDirectory() && (!ONLY || ONLY.has(e.name)))
  .map((e) => e.name)
  .sort();

const registry = readJSON(REGISTRY);
const boards = registry.fqbns.filter((b) => b.family === FAMILY && b.corePack?.path);

for (const board of boards) {
  const mfPath = path.join(ROOT, board.libraryManifest);
  const mf = readJSON(mfPath);
  const core = deserializePack(fs.readFileSync(path.resolve(ROOT, board.corePack.path)));
  const flagsHash = core.meta.flagsHash;
  const objcopy = cfg.objcopy(board.fqbn);
  const cliFqbn = cfg.cliFqbn(board.fqbn);

  const existingPacked = new Set(
    [...mf.rows, ...(mf.extensions ?? [])].filter((r) => r.status === 'packed').map((r) => r.name),
  );
  const existingExtByName = new Map((mf.extensions ?? []).map((r) => [r.name, r]));
  const todo = coreLibs.filter((name) => !existingPacked.has(name));
  console.log(`\n=== ${board.fqbn} (${todo.length} core libs to check) ===`);

  const results = new Map();
  let cursor = 0;
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= todo.length) return;
      const name = todo[idx];
      const libDir = path.join(cfg.libDir, name);
      const props = properties(libDir);
      const version = props.version || cfg.coreVersion;
      const libSlug = slugOf(name);
      const candidates = headerCandidates(name, libDir, props);
      const evidence = { source: 'installed-core', version, coreVersion: cfg.coreVersion, header: candidates[0] ?? null };

      if (!candidates.length) {
        results.set(name, {
          name, status: 'not-applicable-to-family', pack: null, evidence, extension: true,
          reason: `Core directory libraries/${name} has no public C/C++ header.`,
        });
        continue;
      }

      let built = null;
      let lastErr = '';
      const canaryDir = path.join(ROOT, 'scratch/core-lib-canary', board.slug, libSlug);
      const workDir = path.join(ROOT, 'scratch/core-lib-build', board.slug, libSlug);
      for (const header of candidates) {
        fs.rmSync(canaryDir, { recursive: true, force: true });
        fs.rmSync(workDir, { recursive: true, force: true });
        fs.mkdirSync(canaryDir, { recursive: true });
        fs.mkdirSync(workDir, { recursive: true });
        const sketch = path.join(canaryDir, `${libSlug}.ino`);
        fs.writeFileSync(sketch, `#include <${header}>\nvoid setup() {}\nvoid loop() {}\n`);
        const r = await run([CLI, 'compile', '-b', cliFqbn, sketch, '--build-path', workDir, '--warnings', 'none']);
        if (r.status === 0) { built = { header, workDir }; break; }
        lastErr = String(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-4).join(' | ');
      }

      if (!built) {
        results.set(name, {
          name, status: 'installable-not-packed', pack: null, evidence, extension: true,
          reason: `Core library ${name} (${version}) did not compile for ${board.fqbn}: ${lastErr.slice(0, 300)}`,
        });
        console.log(`  SKIP ${name.padEnd(26)} ${lastErr.slice(0, 90)}`);
        continue;
      }

      const srcDir = fs.existsSync(path.join(libDir, 'src')) ? path.join(libDir, 'src') : libDir;
      const files = allFiles(srcDir, `include/${name}`);
      if (fs.existsSync(path.join(libDir, 'library.properties'))) {
        files['library.properties'] = fs.readFileSync(path.join(libDir, 'library.properties'));
      }

      const objects = [];
      const objRoot = path.join(built.workDir, 'libraries', name);
      if (fs.existsSync(objRoot)) {
        const walkObj = async (d) => {
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) await walkObj(p);
            else if (e.isFile() && e.name.endsWith('.o')) {
              const stripped = path.join(built.workDir, `${libSlug}.stripped.o`);
              const s = await run([objcopy, '--strip-debug', p, stripped], 60000);
              if (s.status !== 0) throw new Error(`objcopy failed for ${p}: ${s.stderr}`);
              const rel = path.relative(objRoot, p).replaceAll(path.sep, '/');
              const key = `obj/${name}/${rel}`;
              files[key] = fs.readFileSync(stripped);
              objects.push(key);
            }
          }
        };
        await walkObj(objRoot);
      }

      const srcKeys = Object.keys(files).filter((k) => k.startsWith('include/')).sort();
      const sourceHashes = Object.fromEntries(srcKeys.map((k) => [k, sha256(files[k])]));
      const sourceSha256 = sha256(canonicalJSON(sourceHashes));
      const incDirs = [...new Set(srcKeys.map((k) => k.slice(0, k.lastIndexOf('/'))))].sort();
      const corePlan = core.plan;

      const plan = {
        schema: PACK_SCHEMA,
        kind: 'lib',
        name,
        version,
        family: FAMILY,
        fqbn: board.fqbn,
        coreVersion: cfg.coreVersion,
        flagsHash,
        abiFlags: corePlan.abiFlags ?? [],
        defines: corePlan.defines ?? [],
        includes: incDirs,
        includeDirs: incDirs,
        artifacts: { headers: `include/${name}`, objects: objects.sort() },
        objects: objects.sort(),
        header: built.header,
      };
      const planB = planBytes(plan);
      const meta = {
        schema: PACK_SCHEMA,
        kind: 'lib',
        name,
        version,
        family: FAMILY,
        fqbn: board.fqbn,
        coreVersion: cfg.coreVersion,
        flagsHash,
        sourceSha256,
        builtAt: '1970-01-01T00:00:00.000Z',
        files: fileHashes({ ...files, 'plan.json': planB }),
      };

      const buf = serializePack({ meta, plan, files });
      const v = verifyPackBuffer(buf, { expectedFlagsHash: flagsHash });
      if (!v.ok) throw new Error(`${board.fqbn}/${name}: verification failed: ${v.errors.join('; ')}`);

      const repoPath = `dist/packs/libs/${FAMILY}/${board.slug}/${libSlug}/${version}/${flagsHash.slice(0, 12)}/pack.tar.br`;
      const outPath = path.join(ROOT, repoPath);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, buf);

      const sourceFiles = Object.fromEntries(srcKeys.map((k) => [k, meta.files[k]]));
      results.set(name, {
        name,
        status: 'packed',
        pack: {
          path: repoPath,
          repoPath,
          sha256: sha256(buf),
          bytes: buf.length,
          version,
          flagsHash,
          verified: true,
          fqbn: board.fqbn,
          coreVersion: cfg.coreVersion,
          sourceSha256,
          sourceFiles,
          objects: objects.length,
          header: built.header,
        },
        reason: `Official ${FAMILY} core-bundled library (${name} ${version}, header ${built.header}) compiled and verified against ${board.fqbn}.`,
        evidence: { ...evidence, header: built.header },
        extension: true,
      });
      console.log(`  PACK ${name.padEnd(26)} ${version} objs=${objects.length} bytes=${buf.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  for (const [name, rec] of results) existingExtByName.set(name, rec);
  const extras = [...existingExtByName.values()].sort((a, b) => a.name.localeCompare(b.name));
  extras.forEach((r, i) => { r.rank = 101 + i; });
  mf.extensions = extras;
  mf.extensionCount = extras.length;
  mf.extensionCounts = recount(extras);
  writeJSON(mfPath, mf);
  console.log(`Updated ${board.slug}: extensions=${mf.extensionCount} (${mf.extensionCounts.packed} packed)`);
}

const regOut = readJSON(REGISTRY);
regOut.totalExtensionRows = 0;
for (const entry of regOut.fqbns ?? []) {
  const mf = readJSON(path.join(ROOT, entry.libraryManifest));
  const exts = mf.extensions ?? [];
  if (exts.length) {
    entry.libraryManifestExtensionCounts = recount(exts);
    entry.libraryManifestTotalRows = mf.rows.length + exts.length;
    regOut.totalExtensionRows += exts.length;
  }
}
writeJSON(REGISTRY, regOut);
console.log(`\nDone (${FAMILY}): registry totalExtensionRows=${regOut.totalExtensionRows}`);
