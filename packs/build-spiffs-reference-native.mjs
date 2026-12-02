#!/usr/bin/env node
// Build a deterministic NATIVE reference of mkspiffs 0.2.3 from the same
// pinned sources as the WASI artifact.  The only deviation from the official
// host build is -ftrivial-auto-var-init=zero: the stock binary leaks three
// uninitialised _align bytes of spiffs_page_object_ix_header into every object
// index page (two runs of the official binary differ byte-for-byte).
// With this flag the reference is byte-stable and can be compared strictly.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const SRC = path.join(REPO, 'dist/fs-writer/src');
const OUT = path.resolve(process.argv[2] ?? path.join(REPO, 'dist/fs-writer/mkspiffs-native-reference'));
const WORK = path.join(REPO, '.tmp-fs-writer-native');
const tgz = {
  mk: path.join(SRC, 'mkspiffs-0.2.3.tar.gz'),
  sp: path.join(SRC, 'spiffs-f5e26c4.tar.gz'),
};
const pins = {
  mk: '6902c5fb1fecc08c044cd0b38a014beca5b010ee90f64a1048ed11e3ec6d2b8a',
  sp: '2088c854bf72b6681f4f01f54c6da318772b95f7aaf7f44e93270bff72aded38',
};
for (const k of Object.keys(tgz)) if (sha(tgz[k]) !== pins[k]) throw new Error(`E_NO_FS_WRITER: bad source hash ${tgz[k]}`);

function untar(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync('tar', ['xzf', file, '-C', dir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`untar failed: ${r.stderr}`);
  return path.join(dir, fs.readdirSync(dir).find(d => fs.statSync(path.join(dir, d)).isDirectory()));
}
const mk = untar(tgz.mk, path.join(WORK, 'mk'));
const sp = untar(tgz.sp, path.join(WORK, 'sp'));
fs.mkdirSync(path.dirname(OUT), { recursive: true });

const defs = ['-DVERSION="0.2.3"', '-DSPIFFS_VERSION="0.3.7-5-gf5e26c4"',
  '-DBUILD_CONFIG_NAME="-native-zeroinit"', '-DBUILD_CONFIG="none"', '-DSPIFFS_OBJ_META_LEN=4'];
const common = ['-O2', '-ftrivial-auto-var-init=zero', ...defs, `-I${mk}`, `-I${path.join(mk, 'include')}`, `-I${path.join(sp, 'src')}`];
const objs = [];
function cc(compiler, src, extra, obj) {
  const r = spawnSync(compiler, [...common, ...extra, '-c', src, '-o', obj], { encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(obj)) throw new Error(`compile ${src} failed: ${r.stderr}`);
  objs.push(obj);
}
cc('g++', path.join(mk, 'main.cpp'), ['-std=gnu++11'], path.join(WORK, 'main.o'));
for (const f of ['spiffs_cache', 'spiffs_check', 'spiffs_gc', 'spiffs_hydrogen', 'spiffs_nucleus'])
  cc('gcc', path.join(sp, 'src', `${f}.c`), [], path.join(WORK, `${f}.o`));
const r = spawnSync('g++', ['-O2', '-ftrivial-auto-var-init=zero', ...objs, '-o', OUT], { encoding: 'utf8' });
if (r.status !== 0) throw new Error(`link failed: ${r.stderr}`);
fs.rmSync(WORK, { recursive: true, force: true });
console.log(`built ${OUT} (sha ${sha(OUT)})`);
