#!/usr/bin/env node
// Enumerate clang-compatibility diagnostics for the five libraries bundled with
// arduino:avr@1.8.8. Flags come from each library's REAL compile_commands.json;
// §7 translations only. -w is removed so diagnostics are reported, never silenced.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { transformIncludeTree, PINNED_PGMSPACE_SHA256 } from '../../../packs/avr-progmemo.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const EVAL = path.join(ROOT, 'eval/m0/avr');
const CLI = '/home/danish1075/bin/arduino-cli';
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const CORE = '/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8';
const BUILD = path.join(EVAL, 'build/fpermissive');
const LIBS = ['EEPROM', 'HID', 'SoftwareSerial', 'SPI', 'Wire'];
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });
const transformed = transformIncludeTree({
  srcDir: path.join(GCCH, 'avr/include'), outDir: path.join(BUILD, 'transformed'),
  rel: 'avr/pgmspace.h', expectSha256: PINNED_PGMSPACE_SHA256,
});

// avr-gcc builtin include dirs (clang has no AVR sysroot here).
const vr = spawnSync(path.join(GCCH, 'bin/avr-g++'), ['-E', '-v', '-x', 'c++', '-'],
  { input: '', encoding: 'utf8' });
const v = (vr.stdout || '') + (vr.stderr || '');
const sysIncludes = [];
let grab = false;
for (const line of v.split('\n')) {
  if (line.includes('search starts here:')) { grab = true; continue; }
  if (line.includes('End of search list.')) { grab = false; continue; }
  if (grab && line.startsWith(' ')) sysIncludes.push('-isystem', path.normalize(line.trim()));
}

const DROP = new Set(['-fpermissive', '-flto', '-fno-fat-lto-objects', '-fuse-linker-plugin',
  '-MMD', '-mrelax', '-mcall-prologues', '-fintegrated-as', '-w']);
function translate(argv) {
  const out = [];
  for (const a of argv) {
    if (DROP.has(a) || a.startsWith('--param=')) continue;
    out.push(a === '-Wno-error=narrowing' ? '-Wno-narrowing' : a);
  }
  return ['-target', 'avr', ...out, ...sysIncludes];
}

const report = { schema: 1, family: 'avr', fqbn: 'arduino:avr:uno', libraries: {}, notes: [
  '-fpermissive is a GCC-only flag: clang rejects it outright, so it is dropped per plan §7 (not silenced with -w).',
  '-Wno-error=narrowing is translated to -Wno-narrowing per §7. -w is REMOVED so all diagnostics surface.',
  'Counts are clang diagnostics on each library/sketch TU compiled with the harvested, translated argv.',
] };

for (const lib of LIBS) {
  const dir = path.join(BUILD, lib);
  fs.mkdirSync(dir, { recursive: true });
  const gcc = spawnSync(CLI, ['compile', '-b', 'arduino:avr:uno', path.join(EVAL, 'probe-libs', lib),
    '--build-path', dir], { encoding: 'utf8' });
  const dbPath = path.join(dir, 'compile_commands.json');
  if (!fs.existsSync(dbPath)) {
    report.libraries[lib] = { gccCompileExit: gcc.status, error: 'no compile_commands.json', files: [] };
    continue;
  }
  const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  const entries = db.filter((e) => e.file.includes(`/libraries/${lib}/`) || e.file.includes('/sketch/'));
  const files = [];
  const compileTU = (argv, compiler, src, obj) => {
    const r = spawnSync(compiler, [...argv, src, '-o', obj], { encoding: 'utf8' });
    const text = (r.stdout || '') + (r.stderr || '');
    const lines = text.split('\n');
    return {
      exit: r.status,
      errors: lines.filter((l) => l.includes('error:')).length,
      warnings: lines.filter((l) => l.includes('warning:')).length,
      diagnostics: lines.filter((l) => l.includes('error:') || l.includes('warning:')).slice(0, 14),
    };
  };
  for (const e of entries) {
    const a = e.arguments, src = e.file;
    const i = a.indexOf(src);
    if (i < 0) continue;
    const argv0 = translate(a.slice(1, i));
    const isys = argv0.indexOf('-isystem');
    const argv1 = [...argv0.slice(0, isys), '-isystem', path.join(BUILD, 'transformed'), ...argv0.slice(isys)];
    const compiler = src.endsWith('.c') ? '/usr/bin/clang' : '/usr/bin/clang++';
    const obj = path.join(dir, path.basename(src) + '.o');
    files.push({
      file: path.relative(CORE, src).startsWith('..') ? src : path.relative(CORE, src),
      compiler: path.basename(compiler),
      harvested: compileTU(argv0, compiler, src, obj),
      withPackTransform: compileTU(argv1, compiler, src, obj),
    });
  }
  const tally = (mode) => {
    const affected = files.filter((f) => f[mode].errors || f[mode].warnings);
    return {
      filesAffected: affected.length,
      filesWithErrors: files.filter((f) => f[mode].errors > 0).length,
      totalErrors: files.reduce((n, f) => n + f[mode].errors, 0),
      totalWarnings: files.reduce((n, f) => n + f[mode].warnings, 0),
    };
  };
  report.libraries[lib] = {
    gccCompileExit: gcc.status,
    tuCount: files.length,
    harvested: tally('harvested'),
    withPackTransform: tally('withPackTransform'),
    files,
  };
  const a = report.libraries[lib].harvested, b = report.libraries[lib].withPackTransform;
  console.log(`${lib.padEnd(15)} gcc=${gcc.status} TUs=${files.length} | harvested affected=${a.filesAffected} E=${a.totalErrors} W=${a.totalWarnings} | transformed affected=${b.filesAffected} E=${b.totalErrors} W=${b.totalWarnings}`);
}
fs.writeFileSync(path.join(EVAL, 'build/fpermissive.json'), JSON.stringify(report, null, 2) + '\n');
console.log('wrote eval/m0/avr/build/fpermissive.json');
