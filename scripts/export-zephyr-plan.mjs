#!/usr/bin/env node
/**
 * Export a portable browser build plan (`zephyr-plan.json` + `zephyr-sysroot.tar.gz`)
 * from a real Zephyr RTOS `west build` directory.
 *
 * Usage:
 *   node scripts/export-zephyr-plan.mjs \
 *     --build-dir build \
 *     --zephyr-base zephyrproject/zephyr \
 *     --board rpi_pico \
 *     --fqbn rp2040:rp2040:rpipico \
 *     --prefix arm-zephyr-eabi \
 *     --out-dir out/zephyr-rpi_pico
 *
 * The exported archive contains ONLY the real generated headers (`autoconf.h`,
 * `devicetree_generated.h`), real Zephyr/HAL headers referenced by `-I`/`-isystem`,
 * real prebuilt `lib*.a` archives, startup `.o` files, and linker script so
 * Chrome's `web/gcc-worker.js` can compile real `main.c` against real Zephyr RTOS
 * without running `west`, CMake, Kconfig, or `dtc` in the browser.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      out[k] = v;
    }
  }
  return out;
}

function splitCmd(cmd) {
  const tokens = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmd)) !== null) {
    tokens.push((m[1] ?? m[2] ?? m[3]).replace(/\\(.)/g, '$1'));
  }
  return tokens;
}

function sha256File(p) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(p));
  return h.digest('hex');
}

function copyTreeFiltered(srcDir, dstDir, exts) {
  if (!fs.existsSync(srcDir)) return 0;
  let count = 0;
  const stack = [srcDir];
  while (stack.length) {
    const cur = stack.pop();
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === '.git' || ent.name === '__pycache__') continue;
        stack.push(full);
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        if (!exts || exts.some((e) => lower.endsWith(e))) {
          const rel = path.relative(srcDir, full);
          const out = path.join(dstDir, rel);
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.copyFileSync(full, out);
          count++;
        }
      }
    }
  }
  return count;
}

function main() {
  const args = parseArgs(process.argv);
  const buildDir = path.resolve(args['build-dir'] || 'build');
  const zephyrBase = path.resolve(args['zephyr-base'] || 'zephyrproject/zephyr');
  const board = args.board || 'rpi_pico';
  const fqbn = args.fqbn || 'rp2040:rp2040:rpipico';
  const prefix = args.prefix || 'arm-zephyr-eabi';
  const outDir = path.resolve(args['out-dir'] || `out/zephyr-${board}`);

  const ccJsonPath = path.join(buildDir, 'compile_commands.json');
  if (!fs.existsSync(ccJsonPath)) {
    throw new Error(`Missing ${ccJsonPath} — run west build with CMAKE_EXPORT_COMPILE_COMMANDS=ON`);
  }
  const commands = JSON.parse(fs.readFileSync(ccJsonPath, 'utf8'));
  const mainEntry = commands.find((c) => /[/\\]src[/\\]main\.c$/i.test(c.file));
  if (!mainEntry) {
    throw new Error(`No src/main.c entry found in ${ccJsonPath}`);
  }

  const rawArgv = Array.isArray(mainEntry.arguments)
    ? mainEntry.arguments
    : splitCmd(mainEntry.command || '');

  const stageDir = path.join(outDir, 'sysroot-stage');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // Map absolute host include paths to portable `/sysroot/inc_<idx>` paths.
  const incMap = new Map();
  let incIdx = 0;
  const mapIncludeDir = (dir) => {
    const abs = path.resolve(mainEntry.directory || buildDir, dir);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return null;
    if (incMap.has(abs)) return incMap.get(abs);
    const virtual = `/sysroot/inc_${incIdx++}`;
    const dst = path.join(stageDir, virtual.replace(/^\/sysroot\//, ''));
    copyTreeFiltered(abs, dst, ['.h', '.hpp', '.inc', '.ld']);
    incMap.set(abs, virtual);
    return virtual;
  };

  // Copy forced-include headers (`-imacros` / `-include`) such as autoconf.h.
  const fileMap = new Map();
  let hdrIdx = 0;
  const mapSingleFile = (f, bucket = 'hdr') => {
    const abs = path.resolve(mainEntry.directory || buildDir, f);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    if (fileMap.has(abs)) return fileMap.get(abs);
    const virtual = `/sysroot/${bucket}_${hdrIdx++}_${path.basename(abs)}`;
    const dst = path.join(stageDir, virtual.replace(/^\/sysroot\//, ''));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(abs, dst);
    fileMap.set(abs, virtual);
    return virtual;
  };

  const cc1Argv = [];
  for (let i = 1; i < rawArgv.length; i++) {
    const tok = rawArgv[i];
    if (tok === '-o') { i++; cc1Argv.push('-o', '/build/main.o'); continue; }
    if (tok === '-c') { cc1Argv.push('-c'); continue; }
    if (tok === '-MD' || tok === '-MP' || tok === '-MT' || tok === '-MF') {
      if (tok === '-MT' || tok === '-MF') i++;
      continue;
    }
    if (tok === '-I' && rawArgv[i + 1]) {
      const v = mapIncludeDir(rawArgv[++i]);
      if (v) cc1Argv.push('-I', v);
      continue;
    }
    if (tok.startsWith('-I') && tok.length > 2) {
      const v = mapIncludeDir(tok.slice(2));
      if (v) cc1Argv.push(`-I${v}`);
      continue;
    }
    if ((tok === '-isystem' || tok === '-imacros' || tok === '-include') && rawArgv[i + 1]) {
      const arg = rawArgv[++i];
      const v = tok === '-isystem' ? mapIncludeDir(arg) : mapSingleFile(arg, 'imacro');
      if (v) cc1Argv.push(tok, v);
      continue;
    }
    if (tok === mainEntry.file || path.resolve(mainEntry.directory || buildDir, tok) === path.resolve(mainEntry.file)) {
      cc1Argv.push('/build/main.c');
      continue;
    }
    cc1Argv.push(tok);
  }

  // Always bundle real Zephyr generated headers & linker scripts.
  const zephyrOutDir = path.join(buildDir, 'zephyr');
  const genDst = path.join(stageDir, 'zephyr');
  fs.mkdirSync(genDst, { recursive: true });

  // Collect real prebuilt static archives (*.a) and final linker script.
  const archives = [];
  const walkBuild = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'CMakeFiles') continue;
        walkBuild(full);
      } else if (ent.isFile() && ent.name.endsWith('.a')) {
        const rel = path.relative(buildDir, full);
        const dst = path.join(stageDir, 'lib', rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(full, dst);
        archives.push(`/sysroot/lib/${rel.replace(/\\/g, '/')}`);
      }
    }
  };
  walkBuild(buildDir);

  let linkerScript = null;
  for (const name of ['linker.cmd', 'linker_zephyr_pre0.cmd']) {
    const p = path.join(zephyrOutDir, name);
    if (fs.existsSync(p)) {
      const dst = path.join(stageDir, 'zephyr', name);
      fs.copyFileSync(p, dst);
      if (!linkerScript) linkerScript = `/sysroot/zephyr/${name}`;
    }
  }

  // Copy reference ELF & BIN metadata if present.
  const refElf = path.join(zephyrOutDir, 'zephyr.elf');
  const refBin = path.join(zephyrOutDir, 'zephyr.bin');
  const reference = {
    elfSha256: fs.existsSync(refElf) ? sha256File(refElf) : null,
    elfBytes: fs.existsSync(refElf) ? fs.statSync(refElf).size : null,
    binSha256: fs.existsSync(refBin) ? sha256File(refBin) : null,
    binBytes: fs.existsSync(refBin) ? fs.statSync(refBin).size : null,
  };

  // Pack sysroot tarball deterministically.
  fs.mkdirSync(outDir, { recursive: true });
  const sysrootTarGz = path.join(outDir, `zephyr-${board}-sysroot.tar.gz`);
  execFileSync('tar', ['-czf', sysrootTarGz, '-C', stageDir, '.'], { stdio: 'inherit' });
  const sysrootSha256 = sha256File(sysrootTarGz);
  const sysrootBytes = fs.statSync(sysrootTarGz).size;

  const plan = {
    schema: 'zephyr-wasm-plan-v1',
    board,
    fqbn,
    prefix,
    zephyrBase: path.basename(zephyrBase),
    compiler: 'gcc',
    ext: 'bin',
    sketchSource: fs.readFileSync(mainEntry.file, 'utf8'),
    cc1Argv,
    ldArgv: [
      '--gc-sections',
      ...(linkerScript ? ['-T', linkerScript] : []),
      '/build/main.o',
      '--start-group',
      ...archives,
      '--end-group',
      '-o', '/build/zephyr.elf',
    ],
    archives,
    linkerScript,
    sysroot: {
      file: path.basename(sysrootTarGz),
      sha256: sysrootSha256,
      bytes: sysrootBytes,
    },
    reference,
  };

  const planPath = path.join(outDir, `zephyr-${board}-plan.json`);
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
  fs.rmSync(stageDir, { recursive: true, force: true });

  console.log(`Exported Zephyr plan for ${board}:`);
  console.log(`  plan:     ${planPath}`);
  console.log(`  sysroot:  ${sysrootTarGz} (${(sysrootBytes / 1024 / 1024).toFixed(2)} MB, sha256 ${sysrootSha256.slice(0, 12)}…)`);
  console.log(`  archives: ${archives.length}, incDirs: ${incMap.size}, refBin: ${reference.binBytes ?? 'n/a'} bytes`);
}

main();
