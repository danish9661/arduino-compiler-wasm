#!/usr/bin/env node
// Build the pinned WASI filesystem writers used by packs/fs-writer.mjs:
//   * mklittlefs.wasm — real littlefs v2.9.0 C sources (mklittlefs@4.0.2)
//   * mkspiffs.wasm   — real SPIFFS 0.3.7-5-gf5e26c4 C sources (mkspiffs@0.2.3)
//
// Sources are pinned by sha256; nothing is fetched at build time unless a
// passed cache path does not exist (then it is downloaded and verified).
// The resulting wasm files are real builds of the filesystem libraries, not
// JS image synthesis.  At runtime the UI needs only these bytes + manifest.
//
//   node packs/build-fs-writer.mjs --out dist/fs-writer \
//     --sdk <wasi-sdk-24.0-x86_64-linux> \
//     --mklittlefs-tgz <cache> --littlefs-tgz <cache> \
//     --mkspiffs-tgz <cache> --spiffs-tgz <cache>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const PINS = {
  mklittlefs: {
    tag: '4.0.2',
    commit: 'db0513ade5d4ffb757b0529ce277d0be93e4e46a',
    url: 'https://codeload.github.com/earlephilhower/mklittlefs/tar.gz/refs/tags/4.0.2',
    sha256: 'a6a6de72f9d3dbd943f0c52e206355f3a8be82244bdf4e9b5e8333fb6bddb3cb',
  },
  littlefs: {
    // Submodule commit recorded in mklittlefs@4.0.2 (git tree mode 160000).
    commit: 'd01280e64934a09ba16cac60cf9d3a37e228bb66',
    version: '0x00020009',
    url: 'https://codeload.github.com/littlefs-project/littlefs/tar.gz/d01280e64934a09ba16cac60cf9d3a37e228bb66',
    sha256: '0bb99817c5dcb838319cc4e4a7e711f933d45cdb51de4983de837c19dcf3b565',
  },
  mkspiffs: {
    tag: '0.2.3',
    commit: '4d409ec48385e17746c9b406d858b16c7511f03b',
    url: 'https://codeload.github.com/igrr/mkspiffs/tar.gz/refs/tags/0.2.3',
    sha256: '6902c5fb1fecc08c044cd0b38a014beca5b010ee90f64a1048ed11e3ec6d2b8a',
  },
  spiffs: {
    // Submodule commit recorded in mkspiffs@0.2.3 (git tree mode 160000);
    // the official host binary reports "SPIFFS ver. 0.3.7-5-gf5e26c4".
    commit: 'f5e26c4e933189593a71c6b82cda381a7b21e41c',
    version: '0.3.7-5-gf5e26c4',
    url: 'https://codeload.github.com/pellepl/spiffs/tar.gz/f5e26c4e933189593a71c6b82cda381a7b21e41c',
    sha256: '2088c854bf72b6681f4f01f54c6da318772b95f7aaf7f44e93270bff72aded38',
    // Note: mkspiffs writes the 3 uninitialised _align bytes of
    // spiffs_page_object_ix_header into the image.  The official host binary
    // leaks stack garbage there (two runs differ!), so we zero-initialise
    // automatic variables in our build to make the artifact deterministic.
    buildFlags: ['-DSPIFFS_OBJ_META_LEN=4', '-ftrivial-auto-var-init=zero'],
  },
  wasiSdk: {
    version: 'wasi-sdk-24.0-x86_64-linux',
    url: 'https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-24/wasi-sdk-24.0-x86_64-linux.tar.gz',
    sha256: 'c6c38aab56e5de88adf6c1ebc9c3ae8da72f88ec2b656fb024eda8d4167a0bc5',
  },
};

function fetchPinned(dest, pin) {
  if (fs.existsSync(dest)) {
    if (sha(dest) === pin.sha256) return dest;
    throw new Error(`E_NO_FS_WRITER: hash mismatch for ${dest}`);
  }
  const r = spawnSync('curl', ['-fsSL', '--max-time', '600', '-o', dest, pin.url], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`E_NO_FS_WRITER: download failed: ${r.stderr}`);
  if (sha(dest) !== pin.sha256) throw new Error(`E_NO_FS_WRITER: downloaded hash mismatch: ${dest}`);
  return dest;
}

function untar(tgz, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const r = spawnSync('tar', ['xzf', tgz, '-C', dest], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`E_NO_FS_WRITER: untar failed: ${r.stderr}`);
  const dirs = fs.readdirSync(dest).filter(d => fs.statSync(path.join(dest, d)).isDirectory());
  if (dirs.length !== 1) throw new Error(`E_NO_FS_WRITER: unexpected archive layout: ${dirs.join(',')}`);
  return path.join(dest, dirs[0]);
}

function main() {
  const OUT = path.resolve(arg('--out', path.join(REPO, 'dist/fs-writer')));
  const WORK = path.resolve(arg('--work', path.join(REPO, '.tmp-fs-writer')));
  const sdkProvided = arg('--sdk', '');
  if (!sdkProvided) throw new Error('E_NO_FS_WRITER: --sdk <wasi-sdk tree> is required (pin: wasi-sdk-24.0-x86_64-linux)');
  const sdk = path.resolve(sdkProvided);
  if (!fs.existsSync(path.join(sdk, 'bin/clang'))) throw new Error(`E_NO_FS_WRITER: no bin/clang in ${sdk}`);
  fs.mkdirSync(OUT, { recursive: true });

  const compiler = (sources, includes, defines, outName) => {
    const objects = [];
    for (const src of sources) {
      const obj = path.join(OUT, `${path.basename(src, path.extname(src))}-${outName}.o`);
      const r = spawnSync(path.join(sdk, 'bin/clang'), [
        '--target=wasm32-wasip1', '-Os', '-D__NO_INLINE__', ...defines, ...includes.map(i => `-I${i}`),
        '-std=gnu99', '-c', src, '-o', obj,
      ], { encoding: 'utf8' });
      if (r.status !== 0 || !fs.existsSync(obj)) throw new Error(`E_NO_FS_WRITER: compile ${src} failed: ${r.stderr}`);
      objects.push(obj);
    }
    const wasm = path.join(OUT, outName);
    const r = spawnSync(path.join(sdk, 'bin/clang'), ['--target=wasm32-wasip1', '-Os', ...objects, '-o', wasm], { encoding: 'utf8' });
    if (r.status !== 0 || !fs.existsSync(wasm)) throw new Error(`E_NO_FS_WRITER: link ${outName} failed: ${r.stderr}`);
    for (const o of objects) fs.rmSync(o);
    return wasm;
  };

  // ---- littlefs writer ----
  const pinnedSrc = path.join(REPO, 'dist/fs-writer/src');
  const mkTgz = fetchPinned(path.resolve(arg('--mklittlefs-tgz', fs.existsSync(path.join(pinnedSrc, 'mklittlefs-4.0.2.tar.gz')) ? path.join(pinnedSrc, 'mklittlefs-4.0.2.tar.gz') : path.join(WORK, 'mklittlefs.tgz'))), PINS.mklittlefs);
  const lfTgz = fetchPinned(path.resolve(arg('--littlefs-tgz', fs.existsSync(path.join(pinnedSrc, 'littlefs.tar.gz')) ? path.join(pinnedSrc, 'littlefs.tar.gz') : path.join(WORK, 'littlefs.tgz'))), PINS.littlefs);
  const mkSrc = untar(mkTgz, path.join(WORK, 'src-mklittlefs'));
  const lfSrc = untar(lfTgz, path.join(WORK, 'src-littlefs'));
  fs.mkdirSync(path.join(WORK, 'inc'), { recursive: true });
  try { fs.symlinkSync(lfSrc, path.join(WORK, 'inc/littlefs'), 'dir'); } catch { /* exists */ }
  const lfWasm = compiler(
    [path.join(HERE, 'fs-writer/mklittlefs_wasi.c'), path.join(lfSrc, 'lfs.c'), path.join(lfSrc, 'lfs_util.c')],
    [path.join(mkSrc, 'include'), path.join(WORK, 'inc'), mkSrc],
    ['-DLFS_NAME_MAX=255'],
    'mklittlefs.wasm');

  // ---- SPIFFS writer ----
  const mksTgz = fetchPinned(path.resolve(arg('--mkspiffs-tgz', fs.existsSync(path.join(pinnedSrc, 'mkspiffs-0.2.3.tar.gz')) ? path.join(pinnedSrc, 'mkspiffs-0.2.3.tar.gz') : path.join(WORK, 'mkspiffs.tgz'))), PINS.mkspiffs);
  const spTgz = fetchPinned(path.resolve(arg('--spiffs-tgz', fs.existsSync(path.join(pinnedSrc, 'spiffs-f5e26c4.tar.gz')) ? path.join(pinnedSrc, 'spiffs-f5e26c4.tar.gz') : path.join(WORK, 'spiffs.tgz'))), PINS.spiffs);
  const mksSrc = untar(mksTgz, path.join(WORK, 'src-mkspiffs'));
  const spSrc = untar(spTgz, path.join(WORK, 'src-spiffs'));
  const spSources = fs.readdirSync(path.join(spSrc, 'src')).filter(f => f.endsWith('.c')).map(f => path.join(spSrc, 'src', f)).sort();
  const spWasm = compiler(
    [path.join(HERE, 'fs-writer/mkspiffs_wasi.c'), ...spSources],
    [path.join(mksSrc, 'include'), path.join(spSrc, 'src')],
    PINS.spiffs.buildFlags,
    'mkspiffs.wasm');

  const clangVersion = spawnSync(path.join(sdk, 'bin/clang'), ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0];
  const artifact = p => ({ bytes: fs.statSync(p).size, sha256: sha(p) });
  const manifest = {
    schema: 2,
    note: 'real filesystem C libraries built to WASI; runtime needs only these pinned wasm bytes',
    tools: {
      littlefs: {
        wasm: artifact(lfWasm),
        sources: {
          cli: PINS.mklittlefs,
          library: PINS.littlefs,
          wrapper: { path: 'packs/fs-writer/mklittlefs_wasi.c', sha256: sha(path.join(HERE, 'fs-writer/mklittlefs_wasi.c')) },
        },
      },
      spiffs: {
        wasm: artifact(spWasm),
        sources: {
          cli: PINS.mkspiffs,
          library: PINS.spiffs,
          wrapper: { path: 'packs/fs-writer/mkspiffs_wasi.c', sha256: sha(path.join(HERE, 'fs-writer/mkspiffs_wasi.c')) },
        },
      },
    },
    sdk: { version: PINS.wasiSdk.version, sha256: PINS.wasiSdk.sha256, clang: clangVersion },
    wasi: { abi: 'wasi_snapshot_preview1', preopens: ['/in', '/out'] },
  };
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const [name, info] of Object.entries(manifest.tools))
    console.log(`built ${path.join(OUT, name === 'littlefs' ? 'mklittlefs.wasm' : 'mkspiffs.wasm')} (${info.wasm.bytes} B, sha ${info.wasm.sha256.slice(0, 16)}…)`);
  console.log(`manifest ${path.join(OUT, 'manifest.json')}`);
}

try { main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
