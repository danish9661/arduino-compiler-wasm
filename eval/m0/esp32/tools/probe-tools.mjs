// Probe locally available clang / lld / llvm-objcopy for Xtensa support.
// Writes exact stdout+stderr+exit codes into toolchain-probes/.
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, statSync, unlinkSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = (f) => resolve(root, 'toolchain-probes', f);
const run = (argv, log, cwd) => {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', cwd, maxBuffer: 128 * 1024 * 1024 });
  const text = `$ ${argv.map((x) => JSON.stringify(x)).join(' ')}\n[exit ${r.status}]\n${r.stdout || ''}${r.stderr || ''}`;
  writeFileSync(out(log), text);
  console.log(`${log}: exit=${r.status}`);
  return r;
};

const home = process.env.HOME;
const gcc = `${home}/.arduino15/packages/esp32/tools/esp-x32/2601/bin/xtensa-esp32-elf-gcc`;
const lld = `${home}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const elf = resolve(root, 'build/reference/sketch.ino.elf');
const raw = out('app.raw.bin');

run(['/usr/bin/clang', '-print-targets'], 'clang-print-targets.txt');
run(['/usr/bin/clang', '-target', 'xtensa-esp32-elf', '-c', 't.c', '-o', 't-xt.o'], 'clang-xtensa-minimal.log', resolve(root, 'toolchain-probes'));
run([gcc, '-c', '-x', 'c', '-o', 'xt.o', '-'], 'xtensa-gcc-object.log', resolve(root, 'toolchain-probes'));
run([lld, '--version'], 'lld-version.txt');
run([lld, '-m', 'xtensa-esp-elf', '/dev/null', '-o', 'lld-xt-test.elf'], 'lld-xtensa.log');
run([lld, 'xt.o', '-o', 'lld-xt-link.elf'], 'lld-xtensa-object.log', resolve(root, 'toolchain-probes'));
run(['/usr/bin/llvm-objcopy', '-O', 'binary', elf, raw], 'objcopy-probe.log');
if (readdirSync(out('.')).includes('app.raw.bin')) {
  const bytes = statSync(raw).size;
  writeFileSync(out('objcopy-probe-size.txt'), `${bytes}\n`);
  unlinkSync(raw); // 281 MB sparse artifact is not kept in the report folder.
  console.log(`objcopy raw binary was ${bytes} B (deleted after measuring)`);
}
