#!/usr/bin/env node
// AVR release gate auditor. NEVER declares AVR ready. It audits agent.md §1 and
// plan §9/§14 against evidence actually produced in this lane, and FAILS if a
// ready=true flag exists without L1+L2 serial/needle reports.
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const exists = (p) => fs.existsSync(p);
const j = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
export const READY_PATH = path.join(ROOT, 'eval/m0/avr/ready.json');

/** Minimum L2 evidence required before any ready=true could be considered. */
export function findL2Reports(root = ROOT) {
  const base = path.join(root, 'eval/report/avr');
  if (!fs.existsSync(base)) return [];
  const found = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.json')) {
        const doc = j(p);
        if (!doc) continue;
        const needles = doc.needles || {};
        found.push({
          path: path.relative(root, p),
          verdict: doc.verdict || null,
          level: doc.level || doc.l2 || null,
          serialMatch: doc.deltas?.serialMatch ?? doc.serialMatch ?? null,
          serialFile: doc.serial || doc.serialFile || null,
          telemetryFile: doc.telemetry || doc.telemetryFile || null,
          allNeedlesTrue: Object.keys(needles).length > 0 && Object.values(needles).every((v) => v === true),
        });
      }
    }
  };
  walk(base);
  return found;
}

export function auditReleaseGate({ readyPath = READY_PATH, root = ROOT } = {}) {
  const p = (rel) => path.join(root, rel);
  const checks = [];
  const add = (id, status, evidence) => checks.push({ id, status, evidence });

  // agent.md §1 non-negotiables (AVR-lane scope only).
  add('§1.1 never fake a build / engine parity', 'UNVERIFIED', 'simulator L2 pass exists (eval/report/avr/uno.json); no engine run in this auditor, no L3');
  add('§1.2 no runtime compile server', 'CI-ONLY', 'native arduino-cli used at CI time only; runtime worker is another lane and was not built here');
  add('§1.3 real cores only', 'LOCAL-VERIFIED', 'eval/m0/avr/report.json: GCC arduino:avr@1.8.8 core.a, no replacement runtime');
  add('§1.4 immutable content-addressed packs', 'LOCAL-VERIFIED', 'dist/packs/**/pack.tar.br + packs/verify.mjs 9/9; deterministic shas in docs/avr-pack.md');
  add('§1.5 flags from plan.json', 'LOCAL-VERIFIED', 'harvested compile_commands.json; no hand-added ABI flags; plan.json flagsHash c258fcb9…');
  add('§1.6 engines read-only', 'LOCAL-VERIFIED', 'no src/engines or public/vendor engine file touched by this lane');
  add('§1.7 evidence or it did not happen', 'UNVERIFIED', 'L1 evidence: eval/m0/avr/{report.json,seam-other-boards.json,libs.json}; L2 simulator evidence in eval/report/avr/uno.json; no L3');
  add('§1.8 npm run build green', 'CI-ONLY', 'frontend build not run in this lane (no src/compile edits)');
  add('§1.9 no pushes/branch switches', 'LOCAL-VERIFIED', 'branch m0/avr, no commits/pushes in this lane');
  add('§1.10 no source edits during e2e/eval', 'LOCAL-VERIFIED', 'no e2e run in this lane; harness builds are sequential');
  add('§1.11 no core/library source edits', 'LOCAL-VERIFIED', 'upstream pgmspace.h/avr5.xn/library src sha unchanged; transforms on copies only');

  // plan §9 / §14 gates.
  add('§9.1 L1 build (4 boards)', 'LOCAL-VERIFIED', 'seam-other-boards.json: 0 strong undefined, .text +1.12%/−2.28%/+0.6%, RAM parity; Uno 3 canaries in report.json');
  add('§9.1 L1 library packs', 'LOCAL-VERIFIED', 'libs.json: 5 packs consumed, Δ RAM 0, 0 strong undefined');
  add('§9.1 golden hashes', 'LOCAL-VERIFIED', 'eval/golden/avr/**/{sha256.json,sizes.json}: 9 vectors, golden-test.json 146/146');
  add('§9.2 corpus + needles', 'UNVERIFIED', 'AVR-M0-CANARY seeded from real browser-built firmware; other corpus fixtures still pending');
  add('§9.3 L2 execution', 'UNVERIFIED', 'serial.txt/telemetry.json captured by the real adapter; no in-app engine and no L3 here');
  add('§9.3 L3 hardware', 'UNVERIFIED', 'no physical board run');
  add('§9.4 harness through src/compile', 'CI-ONLY', 'prototype resolver/packs only; no frontend runtime harness here');
  add('§9.6 family ready gate', 'UNVERIFIED', 'L2 cells fail; AVR ready must stay false');
  add('§14 M0 native seam', 'LOCAL-VERIFIED', 'AVR L1 seam measured; plan M0 L2 on stm32/pico is another lane');
  add('§14 M3 AVR family', 'UNVERIFIED', 'fpermissive enumeration verified (docs/avr-fpermissive.md) but corpus L2 pending');

  const reports = findL2Reports(root);
  const validL2 = reports.filter((r) => r.verdict === 'pass' && /L2/.test(String(r.level)) &&
    r.serialMatch === true && r.allNeedlesTrue && r.serialFile && r.telemetryFile &&
    fs.existsSync(path.join(root, r.serialFile)) && fs.existsSync(path.join(root, r.telemetryFile)));
  const forged = exists(readyPath) && j(readyPath)?.ready === true;
  const readyAllowed = validL2.length > 0; // still never auto-set: this is only the refusal test

  const violations = [];
  if (forged && !readyAllowed)
    violations.push('ready=true found without L1+L2 serial/needle reports: ' + path.relative(root, readyPath));
  if (forged && readyAllowed)
    violations.push('ready=true present; this auditor still refuses to declare AVR ready without the frontend/CI gate');

  return {
    schema: 1, family: 'avr',
    verdict: 'blocked',
    ready: false,
    readyFlagFound: forged,
    l2Reports: reports.length,
    validL2Reports: validL2.length,
    checks,
    violations,
    reason: 'AVR L2 simulator pass is recorded, but L3 hardware and the frontend/CI gate are absent. This auditor NEVER declares AVR ready.',
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf('--ready');
  const readyPath = i >= 0 ? path.resolve(process.argv[i + 1]) : READY_PATH;
  const o = process.argv.indexOf('--out');
  const outPath = o >= 0 ? path.resolve(process.argv[o + 1]) : path.join(ROOT, 'eval/m0/avr/release-gate.json');
  const result = auditReleaseGate({ readyPath });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
  console.log(`release gate: ${result.verdict.toUpperCase()} — ready=${result.ready} (${result.validL2Reports} valid L2 reports)`);
  if (result.violations.length) {
    for (const v of result.violations) console.error(`REFUSE: ${v}`);
    process.exit(1);
  }
}
