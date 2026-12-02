#!/usr/bin/env node
// Guard for packs/esp32-l1-proof.mjs: the proof must reproduce the HONEST
// state (classic L1 from archived ELF, C3 L1 blocked by RAM) and must never
// emit an L2 or ready claim.
//
//   node packs/test-esp32-l1-proof.mjs

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const proof = join(ROOT, 'packs/esp32-l1-proof.mjs');
const reportPath = join(ROOT, 'eval/m0/esp32/l1-final/proof.json');
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); };

const r = spawnSync(process.execPath, [proof], { encoding: 'utf8', cwd: ROOT, maxBuffer: 128 * 1024 * 1024 });
check('proof exits 0', r.status === 0, `exit=${r.status}`);
if (r.status !== 0) { console.log(r.stdout || ''); console.log(r.stderr || ''); process.exitCode = 1; process.exit(1); }

const p = JSON.parse(readFileSync(reportPath, 'utf8'));
check('reference toolchain sha verified', p.toolchain.verified === true,
  `${p.toolchain.sha256}`);
check('schema/banner', p.schema === 1 && /NATIVE L1 PROOF/.test(p.banner));

const classic = p.boards[0];
check('classic board id', classic.board === 'esp32:esp32:esp32');
check('classic valid Xtensa ELF32 EXEC',
  /ELF32/.test(classic.elf.class) && /Xtensa/.test(classic.elf.machine) && /EXEC/.test(classic.elf.type));
check('classic 0 unresolved and 0 errors',
  classic.unresolved.length === 0 && classic.errors.length === 0);
check('classic text within -10..+25 %', classic.band.text === true, `${classic.textPct} %`);
check('classic RAM within ±10 %', classic.band.ram === true, `${classic.ramPct} %`);
check('classic L1 PASS (archive-backed)', classic.l1 === true && /VERIFIED-LOCAL/.test(p.claims['esp32:esp32:esp32']));

const c3 = p.boards[1];
check('C3 board id', c3.board === 'esp32:esp32:esp32c3');
check('C3 has two real link attempts', c3.attempts.length === 2);
for (const a of c3.attempts) {
  const tag = a.lldVersion.split(' ')[1];
  check(`C3 ${tag} valid RISC-V ELF32 EXEC`,
    /ELF32/.test(a.elf.class) && /RISC-V/.test(a.elf.machine) && /EXEC/.test(a.elf.type));
  check(`C3 ${tag} 0 unresolved and 0 errors`,
    a.log.unresolved.length === 0 && a.log.errors.length === 0);
  check(`C3 ${tag} text band passes`, a.band.text === true, `${a.textPct} %`);
  check(`C3 ${tag} RAM band fails by ~81 B`, a.band.ram === false && /RAM/.test(a.blocker),
    `${a.ramPct} %, ${a.elf.ram} B vs ceiling ${Math.floor(a.reference.ram * 1.1)} B`);
  check(`C3 ${tag} L1 not claimed`, a.l1 === false);
}
check('family L1 not claimed', c3.l1 === false && p.claims['esp32:esp32:esp32c3'] === 'L1 FAIL');

check('L2 never claimed', p.claims.L2 === 'NOT CLAIMED (no engine in this worktree)');
check('ready stays false', p.claims.ready === false);

const raw = JSON.stringify(p);
check('no fake L2/PASS level string in report',
  !/L2[ \t]+(PASS|VERIFIED)/.test(raw) && !/L1[ \t]+PASS[ \t]+for[ \t]+family/.test(raw));

const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks PASS`);
process.exitCode = failed ? 1 : 0;
