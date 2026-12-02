// Multi-tab .ino validation: our preprocessor vs the arduino-cli oracle.
//   node eval/m0/stm32/multifile/verify.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const ROOT = '/tmp/opencode/wasm-m0/stm32';
const DIR = path.join(ROOT, 'eval/m0/stm32/multifile');
const SKETCH = path.join(DIR, 'sketch');
const REF = path.join(DIR, 'build/reference');
const CAND = path.join(DIR, 'build/candidate');
const CLI = '/home/danish1075/bin/arduino-cli';
const FQBN = 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE';
const NM = '/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1/bin/arm-none-eabi-nm';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function run(cmd, args, log) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  if (log) fs.writeFileSync(log, (r.stdout || '') + (r.stderr || ''));
  if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || r.stdout || '').slice(-2000)}`);
  return r;
}
function symbols(obj) {
  const r = spawnSync(NM, ['-g', obj], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`nm failed: ${r.stderr}`);
  const defined = [], undefined = [];
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\s*[0-9a-f]*\s*([A-Za-z])\s+(\S+)$/);
    if (!m) continue;
    (m[1] === 'U' ? undefined : defined).push(m[2]);
  }
  return { defined: [...new Set(defined)].sort(), undefined: [...new Set(undefined)].sort() };
}

fs.rmSync(path.join(DIR, 'build/candidate'), { recursive: true, force: true });
fs.mkdirSync(CAND, { recursive: true });

// 1. arduino-cli oracle build (compile_commands.json + generated .cpp + .o)
run(CLI, ['compile', '--fqbn', FQBN, '--build-path', REF, SKETCH], path.join(DIR, 'build/reference-compile.log'));
const ccPath = path.join(REF, 'compile_commands.json');
const cc = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
const entry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
if (!entry) throw new Error('oracle compile_commands has no sketch entry');

// 2. our preprocessing
const outCpp = path.join(CAND, 'sketch.ino.cpp');
run(process.execPath, [path.join(ROOT, 'packs/preprocess-ino.mjs'),
  '--sketch', SKETCH, '--main', 'sketch.ino', '--out', outCpp]);
const generated = fs.readFileSync(outCpp, 'utf8');
const oracle = fs.readFileSync(path.join(REF, 'sketch/sketch.ino.cpp'), 'utf8');

// 3. compile our generated cpp with clang using harvested flags
const compiler = entry.arguments[0];
const gccRoot = path.resolve(path.dirname(compiler), '..');
const gccVer = (path.basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
const cppIncBase = path.join(gccRoot, 'arm-none-eabi/include/c++', gccVer);
const shims = ['--target=arm-none-eabi', `--gcc-toolchain=${gccRoot}`, `-fgnuc-version=${gccVer}`,
  `-isystem${cppIncBase}`, `-isystem${cppIncBase}/arm-none-eabi/thumb/v7e-m+fp/hard`];
function clangArgs(e) {
  const translated = [];
  for (let i = 1; i < e.arguments.length; i++) {
    const a = e.arguments[i];
    if (a === '-c') continue;
    if (a === '-MMD' || a === '-MF') { if (a === '-MF') i++; continue; }
    if (a === '--param') { i++; continue; }
    if (a === '-o') { i++; continue; }
    if (a === e.file) continue;
    if (a.startsWith('@')) {
      for (const line of fs.readFileSync(a.slice(1), 'utf8').split('\n')) if (line.trim()) translated.push(line.trim());
      continue;
    }
    translated.push(a);
  }
  return [...shims, ...translated];
}
const obj = path.join(CAND, 'sketch.o');
run('/usr/bin/clang++', [...clangArgs(entry), '-c', outCpp, '-o', obj], path.join(CAND, 'clang-compile.log'));

// helper.cpp is a normal user source: compile it with clang too and compare.
const helperEntry = cc.find(e => e.file.endsWith('/helper.cpp'));
const helperObj = path.join(CAND, 'helper.o');
run('/usr/bin/clang++', [...clangArgs(helperEntry), '-c', helperEntry.file, '-o', helperObj], path.join(CAND, 'helper-compile.log'));
const helperRef = symbols(path.join(REF, 'sketch/helper.cpp.o'));
const helperOur = symbols(helperObj);
const helperMatch = JSON.stringify(helperRef) === JSON.stringify(helperOur);

// 4. compare symbols with oracle object (GCC-built)
const refObj = path.join(REF, 'sketch/sketch.ino.cpp.o');
const refSym = symbols(refObj), ourSym = symbols(obj);
const missing = refSym.defined.filter(s => !ourSym.defined.includes(s));
const extra = ourSym.defined.filter(s => !refSym.defined.includes(s));
const undefMissing = refSym.undefined.filter(s => !ourSym.undefined.includes(s));
const undefExtra = ourSym.undefined.filter(s => !refSym.undefined.includes(s));
const report = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  oracle: { source: path.join(REF, 'sketch/sketch.ino.cpp'), object: refObj,
    sha256: sha(fs.readFileSync(path.join(REF, 'sketch/sketch.ino.cpp'))), symbols: refSym },
  candidate: { source: outCpp, object: obj, sha256: sha(generated), symbols: ourSym },
  helper: { source: helperEntry.file, referenceSymbols: helperRef, candidateSymbols: helperOur, symbolsMatch: helperMatch },
  byteIdentical: sha(generated) === sha(fs.readFileSync(path.join(REF, 'sketch/sketch.ino.cpp'))),
  symbolComparison: { missingDefined: missing, extraDefined: extra,
    missingUndefined: undefMissing, extraUndefined: undefExtra,
    pass: !missing.length && !extra.length && !undefMissing.length && !undefExtra.length },
  notes: ['Oracle #line uses absolute tab paths; ours uses basenames. Diagnostics locations differ but symbols do not.',
          'Oracle inserts prototypes after the first tab leading content; ours inserts immediately after #include <Arduino.h>.'],
};
fs.writeFileSync(path.join(DIR, 'multifile.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`byteIdentical=${report.byteIdentical} symbols=${report.symbolComparison.pass ? 'MATCH' : 'DIFF'}`);
if (!report.symbolComparison.pass) console.log(JSON.stringify(report.symbolComparison, null, 2));
