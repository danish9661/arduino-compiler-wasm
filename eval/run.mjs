#!/usr/bin/env node
// L2 evaluation harness skeleton (plan §9.4).
//
// Three-way build: reference / browser / pack-linked. This worktree has NO
// frontend repo, engine or runner, so the browser paths are gated behind the
// clearly-marked adapter in eval/adapters/engine.mjs. The harness refuses to
// emit anything stronger than verdict:"blocked" unless BOTH a reference and a
// candidate have serial.txt + telemetry.json + needles.json evidence.
// No fake verdicts, no reused ELF from a previous run, no claim of L2 here.
//
//   node eval/run.mjs --family rp2040 --board pico --sketch blink --mode all
//   node eval/run.mjs --self-test     # featherweight evidence-gate test, no engine

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { findPacks, verifyPackFile } from '../packs/pack-format.mjs';

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const CLI = '/home/danish1075/bin/arduino-cli';
const NEEDLES = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures/needles.json'), 'utf8'));

const BOARDS = {
  pico: 'rp2040:rp2040:rpipico',
  'pico-w': 'rp2040:rp2040:rpipicow',
  pico2: 'rp2040:rp2040:rpipico2',
  'pico2-w': 'rp2040:rp2040:rpipico2w',
  f411: 'STMicroelectronics:stm32:GenF4:pnum=NUCLEO_F411RE',
  bluepill: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
  uno: 'arduino:avr:uno',
  c3: 'esp32:esp32:esp32c3',
  c6: 'esp32:esp32:esp32c6',
  esp32: 'esp32:esp32:esp32',
  s3: 'esp32:esp32:esp32s3',
};

function usage(msg) {
  if (msg) console.error(`eval/run: ${msg}`);
  console.error('usage: node eval/run.mjs [--family rp2040 --board pico --sketch blink --mode all] [--self-test] [--work <dir>]');
  process.exit(2);
}
function parseArgs() {
  const o = { family: 'rp2040', board: 'pico', sketch: 'blink', mode: 'all' };
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--self-test') o.selfTest = true;
    else if (['--family', '--board', '--sketch', '--mode', '--work'].includes(a)) o[a.slice(2)] = process.argv[++i];
    else usage(`unknown argument ${a}`);
  }
  o.work = o.work ? path.resolve(o.work) : path.join(os.tmpdir(), 'openhw-eval');
  return o;
}
function sha(p) { return createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function sizeOf(elf) {
  // rp2040 toolchain size tool; other families may return null in the skeleton.
  const tool = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-size';
  if (!fs.existsSync(tool) || !elf || !fs.existsSync(elf)) return { text: null, ram: null };
  const r = spawnSync(tool, ['-A', elf], { encoding: 'utf8' });
  if (r.status !== 0) return { text: null, ram: null };
  const sec = {};
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*(\S+)\s+(\d+)\s+(\d+)/);
    if (m && !['section', 'size'].includes(m[1])) sec[m[1]] = Number(m[2]);
  }
  return {
    text: ['.boot2', '.text', '.rodata', '.ARM.extab', '.ARM.exidx'].reduce((n, k) => n + (sec[k] || 0), 0),
    ram: ['.data', '.bss', '.ram_vector_table', '.uninitialized_ram', '.uninitialized_data'].reduce((n, k) => n + (sec[k] || 0), 0),
  };
}
function expectedNeedles(family, sketch, nf = NEEDLES) {
  const override = nf.familyOverrides?.[family]?.[sketch];
  return [...new Set(override || nf.sketches?.[sketch] || [])];
}
function needleStatus(family, sketch, nf = NEEDLES) {
  const key = `${family}/${sketch}`;
  if (nf.status?.[key]) return nf.status[key];
  // Global status entries such as blink:seeded are valid when this family has
  // its own override. They are NOT valid when the sketch is seeded only for a
  // different family (e.g. stm32/adc must not make avr/adc pass).
  if (nf.familyOverrides?.[family]?.[sketch]) {
    return nf.status?.[sketch] || 'seeded';
  }
  const otherFamily = Object.entries(nf.familyOverrides ?? {})
    .some(([f, bySketch]) => f !== family && Object.hasOwn(bySketch ?? {}, sketch));
  if (otherFamily) return 'pending';
  return nf.status?.[sketch] || (expectedNeedles(family, sketch, nf).length ? 'seeded' : 'pending');
}
function firmwareShaFromTelemetry(t) {
  const f = t?.firmware ?? {};
  return t?.firmwareSha256After ?? t?.firmwareSha256Before
    ?? f.sha256After ?? f.sha256Before ?? null;
}

// ---- evidence gate: the core of "no fake verdicts" --------------------------
function collectEvidence(dir) {
  const missing = [];
  const files = { serial: 'serial.txt', telemetry: 'telemetry.json', needles: 'needles.json' };
  const out = { ok: false, missing, serial: null, telemetry: null, needles: null };
  for (const [k, name] of Object.entries(files)) {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) { missing.push(name); continue; }
    try {
      if (k === 'serial') out.serial = fs.readFileSync(p, 'utf8');
      else out[k] = JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (e) { missing.push(`${name} (unparseable: ${e.message})`); }
  }
  if (!out.needles || typeof out.needles !== 'object' || Array.isArray(out.needles)) {
    if (!missing.includes('needles.json')) missing.push('needles.json (not an object)');
  }
  // Presence of the file is not evidence: telemetry must identify a real
  // runner and the firmware it executed. Accept any of the runner-id fields
  // actually emitted by our adapters (kind / runner / emulator.name); a blank
  // `kind` must not hide a valid `runner` string.
  if (out.telemetry) {
    const t = out.telemetry;
    const runner = [t.kind, typeof t.runner === 'string' ? t.runner : null, t.emulator?.name]
      .find(v => typeof v === 'string' && v.trim());
    if (!runner) missing.push('telemetry.json (no runner kind)');
    if (!firmwareShaFromTelemetry(t)) missing.push('telemetry.json (no firmware sha256)');
    // An emulator that exited abnormally or failed to spawn cannot back an L2
    // verdict even if it wrote a partial serial transcript first.
    if (typeof t.exitCode === 'number' && t.exitCode !== 0) {
      missing.push(`telemetry.json (nonzero exitCode ${t.exitCode})`);
    }
    if (t.spawnError) missing.push('telemetry.json (spawnError present)');
  }
  out.ok = missing.length === 0;
  return out;
}
// Any of these on one side only is a parity break, not benign banner noise.
// Exported so --self-test can pin the vocabulary without reaching into the
// normalization internals.
export function isFaultLine(line) {
  return /\b(FATAL|ASSERT|assertion\s+failed|panic|abort(?:ed|ing)?|watchdog(?:\s+reset)?|hard\s*fault|segfault|segv|sigsegv|sigabrt|sigill|sigbus|segmentation\s+fault|core\s+dumped|bus\s+fault|usage\s+fault|mem\s*manage|stack\s+overflow|out\s+of\s+memory|oom|crash(?:ed)?|exception|error|failed|failure|terminate\s+called|unhandled|killed|signal\s+\d+|undefined\s+behavior|trap|nmi)\b/i.test(String(line));
}
function normalizeSerial(s, nf = NEEDLES) {
  let text = String(s || '')
    .replace(/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?/g, '<TIME>')
    .replace(/\[\s*\d+(?:\.\d+)?\s*s\]/g, '<T>')
    .replace(/\r/g, '')
    .trim();
  // Different compilers legitimately produce different ROM boot banners
  // (load lengths, segment addresses), so needle lines carry the parity
  // signal. Never DISCARD fault lines: an extra crash in only one transcript
  // must make serialMatch false. The fault vocabulary is deliberately broad
  // (HardFault, SegFault, ERROR, ...): dropping any of these would let a
  // candidate that crashed after printing the needle masquerade as a pass.
  // Raw serial is always stored verbatim.
  const tokens = nf.quotedTokens ?? [];
  const lines = text.split('\n');
  const needleLines = lines.filter((line) => tokens.some((t) => line.includes(t)));
  if (!needleLines.length) return text;
  const faultLines = lines.filter(isFaultLine);
  return [...new Set([...needleLines, ...faultLines])].join('\n');
}

/**
 * Build a §9.5 report. `reference` and `candidate` are
 * { artifact, evidenceDir, toolchain }. A blocked report is the ONLY outcome
 * when evidence is incomplete — it never falls back to a stale ELF or a green
 * verdict from a previous run.
 */
export function makeReport({ family, board, sketch, reference, candidate, mode, needlesFile = NEEDLES }) {
  const NF = needlesFile;
  const refEv = collectEvidence(reference?.evidenceDir || '');
  const candEv = collectEvidence(candidate?.evidenceDir || '');
  const expected = expectedNeedles(family, sketch, NF);
  const reasons = [];
  if (!refEv.ok) reasons.push(`reference evidence missing: ${refEv.missing.join(', ')}`);
  if (!candEv.ok) reasons.push(`candidate evidence missing: ${candEv.missing.join(', ')}`);
  if (!reference?.artifact || !fs.existsSync(reference.artifact)) reasons.push('reference artifact missing');
  if (!candidate?.artifact || !fs.existsSync(candidate.artifact)) reasons.push('candidate artifact missing');
  const refSha = reference?.artifact && fs.existsSync(reference.artifact) ? sha(reference.artifact) : null;
  const candSha = candidate?.artifact && fs.existsSync(candidate.artifact) ? sha(candidate.artifact) : null;
  if (refSha && candSha && refSha === candSha) {
    // Comparing an artifact with itself (e.g. both env vars pointing at the
    // same ELF) is not an L2 build comparison, even with real execution logs.
    reasons.push('candidate artifact is byte-identical to the reference — self-comparison is not an L2 verdict');
  }
  if (refEv.ok && !String(refEv.serial).trim()) reasons.push('reference serial.txt is empty — no execution evidence');
  if (candEv.ok && !String(candEv.serial).trim()) reasons.push('candidate serial.txt is empty — no execution evidence');
  // Telemetry must describe the artifact whose hash appears in this report.
  for (const [label, ev, art] of [
    ['reference', refEv, reference?.artifact], ['candidate', candEv, candidate?.artifact],
  ]) {
    if (!ev.ok || !art || !fs.existsSync(art)) continue;
    const t = ev.telemetry ?? {}, f = t.firmware ?? {};
    const before = t.firmwareSha256Before ?? f.sha256Before;
    const after = t.firmwareSha256After ?? f.sha256After;
    const executed = after ?? before;
    if (before && after && before !== after) reasons.push(`${label} telemetry firmware sha changed during the run`);
    const artSha = label === 'reference' ? refSha : candSha;
    if (executed && executed !== artSha) reasons.push(`${label} telemetry firmware sha does not match the artifact in this report`);
  }
  const needleState = needleStatus(family, sketch, NF);
  if (needleState === 'pending') {
    reasons.push(`needles for ${family}/${sketch} are pending: ${NF.pending?.[sketch] || 'no seeded evidence'} — refusing an L2 verdict`);
  }
  if (!expected.length && needleState !== 'pending') {
    // An empty needle set carries zero parity signal. Even if someone marks
    // the sketch "seeded" in status, an L2 verdict needs at least one token
    // re-derived from both serial transcripts. Never pass vacuously.
    reasons.push(`no needle seeded for ${family}/${sketch} in fixtures/needles.json — refusing an L2 verdict`);
  }

  const refSize = sizeOf(reference?.artifact), candSize = sizeOf(candidate?.artifact);
  const pct = (a, b) => (a != null && b ? +(((a - b) / b) * 100).toFixed(4) : null);
  const needles = {};
  for (const n of expected) {
    // Re-derive from captured serial: a hand-edited/stale needles.json must
    // never make a missing token pass. Consistency is enforced as well.
    const inCandidate = candEv.ok && String(candEv.serial).includes(n);
    const inReference = refEv.ok && String(refEv.serial).includes(n);
    if (candEv.ok && candEv.needles[n] === true && !inCandidate) {
      reasons.push(`candidate needles.json claims ${n} but it is absent from serial.txt`);
    }
    if (refEv.ok && refEv.needles?.[n] === true && !inReference) {
      reasons.push(`reference needles.json claims ${n} but it is absent from serial.txt`);
    }
    needles[n] = !!inCandidate;
  }
  const serialMatch = refEv.ok && candEv.ok
    ? normalizeSerial(refEv.serial, NF) === normalizeSerial(candEv.serial, NF) : false;

  const blocked = reasons.length > 0;
  const verdict = blocked ? 'blocked'
    : (Object.values(needles).every(Boolean) && serialMatch ? 'pass' : 'fail');
  const notes = [
    ...reasons,
    blocked ? 'no L2 claim: evidence gate not satisfied' : `L2 ${verdict} from captured serial/telemetry/needles`,
  ];

  return {
    board, sketch, toolchain: candidate?.toolchain || 'not-built',
    reference: {
      sha256: refSha,
      text: refSize.text, ram: refSize.ram,
      serial: refEv.ok ? refEv.serial : null,
    },
    candidate: {
      sha256: candSha,
      text: candSize.text, ram: candSize.ram,
      serial: candEv.ok ? candEv.serial : null,
    },
    deltas: {
      textPct: pct(candSize.text, refSize.text),
      ramPct: pct(candSize.ram, refSize.ram),
      serialMatch,
      needles,
    },
    verdict,
    level: 'L2',
    modes: [mode],
    blocked,
    notes,
  };
}

// ---- reference / browser / pack-linked build adapters -----------------------
function buildReference(family, board, sketch, work) {
  const fqbn = BOARDS[board];
  if (!fqbn) return { error: `no FQBN mapping for board ${board}` };
  const sketchDir = path.join(work, 'sketches', sketch);
  const corpus = path.join(ROOT, 'corpus', sketch, `${sketch}.ino`);
  const canary = path.join(ROOT, 'm0/rp2040/sketch/sketch.ino');
  const src = fs.existsSync(corpus) ? corpus : (sketch === 'blink' && fs.existsSync(canary) ? canary : null);
  if (!src) return { error: `no sketch source for ${sketch} (corpus not present)` };
  fs.mkdirSync(sketchDir, { recursive: true });
  fs.writeFileSync(path.join(sketchDir, `${sketch}.ino`), fs.readFileSync(src));
  const build = path.join(work, 'reference', family, board, sketch);
  fs.rmSync(build, { recursive: true, force: true }); // never reuse a previous ELF
  fs.mkdirSync(build, { recursive: true });
  const log = path.join(build, 'compile.log');
  const r = spawnSync(CLI, ['compile', '-b', fqbn, '--build-path', build, sketchDir, '--verbose'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  fs.writeFileSync(log, (r.stdout || '') + (r.stderr || ''));
  if (r.status !== 0) return { error: `arduino-cli compile failed (${r.status}), see ${log}` };
  const elf = fs.readdirSync(build).find(f => f.endsWith('.elf'));
  if (!elf) return { error: 'no reference ELF produced' };
  return {
    artifact: path.join(build, elf),
    evidenceDir: path.join(build, 'evidence'),
    toolchain: fqbn + ' (arduino-cli GCC)',
  };
}

async function loadEngineAdapter() {
  const envPath = process.env.OPENHW_ENGINE_ADAPTER;
  const p = envPath ? path.resolve(envPath) : path.join(ROOT, 'adapters/engine.mjs');
  try { return { adapter: await import(pathToFileURL(p).href), error: null }; }
  catch (e) { return { adapter: null, error: `engine adapter unavailable at ${p}: ${e.message}` }; }
}

function verifyPackFor(family, board) {
  const packs = findPacks(path.join(ROOT, '..', 'dist/packs'));
  const fqbn = BOARDS[board] || '';
  const slug = fqbn.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const mine = packs.filter(p => p.includes(`/cores/${family}/`) && (!slug || p.includes(slug)));
  if (!mine.length) return { error: `no ${family}/${board} core pack found` };
  const results = mine.map(p => ({ p, r: verifyPackFile(p) }));
  const good = results.find(x => x.r.ok);
  if (!good) return { error: `pack verification failed: ${results.map(x => x.r.errors.join('; ')).join(' | ')}` };
  return { pack: good.p, flagsHash: good.r.meta.flagsHash };
}

async function browserCandidate({ mode, family, board, sketch, work, reference }) {
  const { adapter, error } = await loadEngineAdapter();
  if (!adapter || adapter.ADAPTER_PRESENT !== true) {
    return { error: error || 'engine adapter reports ADAPTER_PRESENT=false — no L2 run possible in this worktree' };
  }
  // A real L2 run must execute the BROWSER artifact, never the reference ELF.
  // The artifact is supplied by the caller (the browser build/download step);
  // refuse to silently substitute the reference if it is missing.
  const candidateArtifact = process.env.OPENHW_CANDIDATE_ARTIFACT;
  if (!candidateArtifact || !fs.existsSync(candidateArtifact)) {
    return { error: 'no browser candidate artifact (set OPENHW_CANDIDATE_ARTIFACT) — refusing to run the reference as a candidate' };
  }
  const outDir = path.join(work, mode, family, board, sketch);
  fs.mkdirSync(outDir, { recursive: true });
  try {
    const res = await adapter.runInEngine({
      artifactPath: candidateArtifact, family, board, sketch, mode, workDir: outDir,
    });
    return {
      artifact: path.join(outDir, path.basename(res.artifactPath || '')),
      evidenceDir: path.join(outDir, 'evidence'),
      toolchain: res.toolchain || 'browser (clang.wasm + ld.lld)',
      engineResult: res,
    };
  } catch (e) { return { error: `engine adapter failed: ${e.message}` }; }
}

// ---- --self-test: prove the refusal gate without any engine ----------------
function selfTest() {
  const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'eval-gate-test-'));
  let failures = 0;
  const check = (name, cond) => {
    if (cond) console.log(`PASS  ${name}`);
    else { console.error(`FAIL  ${name}`); failures++; }
  };
  const base = { family: 'rp2040', board: 'pico', sketch: 'blink', mode: 'browser' };
  const mk = (label, serial = 'PICOSWEEP_TICK ok\n') => {
    const d = path.join(tmp, label);
    fs.mkdirSync(path.join(d, 'ref/evidence'), { recursive: true });
    fs.mkdirSync(path.join(d, 'cand/evidence'), { recursive: true });
    const elf = path.join(d, 'ref/app.elf'), elf2 = path.join(d, 'cand/app.elf');
    // Two DIFFERENT bytes: an identical pair is a self-comparison and must
    // be blocked by the gate, not silently used as the happy-path fixture.
    fs.writeFileSync(elf, `fake-elf-ref-${label}`); fs.writeFileSync(elf2, `fake-elf-cand-${label}`);
    for (const side of ['ref', 'cand']) {
      const art = side === 'ref' ? elf : elf2;
      const telemetry = JSON.stringify({
        kind: 'synthetic gate test',
        firmwareSha256Before: sha(art), firmwareSha256After: sha(art),
      });
      fs.writeFileSync(path.join(d, side, 'evidence', 'serial.txt'), serial);
      fs.writeFileSync(path.join(d, side, 'evidence', 'telemetry.json'), telemetry);
    }
    return {
      reference: { artifact: elf, evidenceDir: path.join(d, 'ref/evidence') },
      candidate: { artifact: elf2, evidenceDir: path.join(d, 'cand/evidence') },
      needlesPath: path.join(d, 'cand/evidence/needles.json'),
      refNeedlesPath: path.join(d, 'ref/evidence/needles.json'),
      telemetryPath: path.join(d, 'cand/evidence/telemetry.json'),
    };
  };
  const needles = (f, value = true) => {
    fs.writeFileSync(f.needlesPath, JSON.stringify({ PICOSWEEP_TICK: value }));
    fs.writeFileSync(f.refNeedlesPath, JSON.stringify({ PICOSWEEP_TICK: value }));
  };

  const a = mk('no-needles');
  let r = makeReport({ ...base, ...a });
  check('missing needles.json => blocked, never pass', r.verdict === 'blocked' && r.blocked === true);
  check('blocked report still has §9.5 fields', 'textPct' in r.deltas && 'needles' in r.deltas && r.level === 'L2');

  const b = mk('no-telemetry'); needles(b);
  fs.rmSync(path.dirname(b.telemetryPath) + '/telemetry.json');
  r = makeReport({ ...base, ...b });
  check('missing telemetry.json => blocked', r.verdict === 'blocked');

  const c = mk('no-serial'); needles(c);
  fs.rmSync(path.join(path.dirname(c.needlesPath), 'serial.txt'));
  r = makeReport({ ...base, ...c });
  check('missing serial.txt => blocked', r.verdict === 'blocked');

  const d = mk('needle-false', 'NO_NEEDLE_IN_SERIAL\n'); needles(d, false);
  r = makeReport({ ...base, ...d });
  check('complete evidence but unmet needle => fail (not pass)', r.verdict === 'fail');

  const e = mk('needle-true'); needles(e);
  r = makeReport({ ...base, ...e });
  check('complete matching evidence => pass (gate logic only, synthetic)', r.verdict === 'pass' && r.deltas.serialMatch === true);

  const f = mk('timestamp-normalized'); needles(f);
  fs.writeFileSync(path.join(path.dirname(f.needlesPath), 'serial.txt'), '2026-11-27T10:00:00 PICOSWEEP_TICK\n');
  fs.writeFileSync(path.join(path.dirname(f.refNeedlesPath), 'serial.txt'), '2026-11-27T11:22:33 PICOSWEEP_TICK\n');
  r = makeReport({ ...base, ...f });
  check('timestamp normalization makes serialMatch true', r.deltas.serialMatch === true && r.verdict === 'pass');

  const g = mk('pending-needles');
  fs.writeFileSync(g.needlesPath, '{}'); fs.writeFileSync(g.refNeedlesPath, '{}');
  r = makeReport({ ...base, sketch: 'serial-echo', ...g });
  check('pending needles => blocked even with complete evidence',
    r.verdict === 'blocked' && r.notes.some(n => n.includes('pending')));

  const h = mk('empty-serial', ''); needles(h);
  fs.writeFileSync(path.join(path.dirname(h.refNeedlesPath), 'serial.txt'), '');
  r = makeReport({ ...base, ...h });
  check('empty serial.txt on both sides => blocked, never pass', r.verdict === 'blocked');

  const i = mk('needle-without-token', 'NO_NEEDLE_IN_SERIAL\n'); needles(i);
  fs.writeFileSync(path.join(path.dirname(i.refNeedlesPath), 'serial.txt'), 'NO_NEEDLE_IN_SERIAL\n');
  r = makeReport({ ...base, ...i });
  check('needles.json claiming an absent token => blocked', r.verdict === 'blocked');

  const j = mk('artifact-replaced'); needles(j);
  fs.writeFileSync(j.candidate.artifact, 'different firmware bytes');
  r = makeReport({ ...base, ...j });
  check('artifact swapped after evidence capture => blocked', r.verdict === 'blocked');

  const k = mk('empty-telemetry'); needles(k);
  fs.writeFileSync(k.telemetryPath, '{}');
  fs.writeFileSync(path.join(path.dirname(k.refNeedlesPath), 'telemetry.json'), '{}');
  r = makeReport({ ...base, ...k });
  check('telemetry.json with no runner/firmware hash => blocked', r.verdict === 'blocked');

  const l = mk('fault-line'); needles(l);
  fs.writeFileSync(path.join(path.dirname(l.needlesPath), 'serial.txt'), 'PICOSWEEP_TICK ok\nFATAL: watchdog reset\n');
  r = makeReport({ ...base, ...l });
  check('extra FATAL line in one transcript => fail, not pass', r.verdict === 'fail');

  const m = mk('cross-family', 'F1ADC_VAL:511\n');
  fs.writeFileSync(m.needlesPath, '{"F1ADC_VAL:":true}');
  fs.writeFileSync(m.refNeedlesPath, '{"F1ADC_VAL:":true}');
  r = makeReport({ family: 'avr', board: 'uno', sketch: 'adc', mode: 'browser', ...m });
  check('ADC needle on a non-STM32 family => blocked', r.verdict === 'blocked');

  const n = mk('before-after-mismatch'); needles(n);
  const nt = JSON.parse(fs.readFileSync(n.telemetryPath, 'utf8'));
  nt.firmwareSha256Before = '0'.repeat(64);
  fs.writeFileSync(n.telemetryPath, JSON.stringify(nt));
  r = makeReport({ ...base, ...n });
  check('telemetry firmware sha changed during run => blocked', r.verdict === 'blocked');

  // Crash lines outside the old FATAL/ASSERT vocabulary must also break parity.
  for (const [tag, line] of [
    ['hardfault', 'HardFault at 0x08001234'],
    ['segfault', 'Segmentation fault (core dumped)'],
    ['error', 'ERROR: flash write failed'],
  ]) {
    const x = mk('fault-' + tag); needles(x);
    fs.writeFileSync(path.join(path.dirname(x.needlesPath), 'serial.txt'), 'PICOSWEEP_TICK ok\n' + line + '\n');
    r = makeReport({ ...base, ...x });
    check(`extra ${tag} line in one transcript => fail, not pass`,
      r.verdict === 'fail' && r.deltas.serialMatch === false);
  }

  // An empty needle set is zero parity signal: even a "seeded" status must block.
  const o = mk('empty-needles-seeded');
  fs.writeFileSync(o.needlesPath, '{}'); fs.writeFileSync(o.refNeedlesPath, '{}');
  const emptyNeedlesFile = {
    quotedTokens: ['PICOSWEEP_TICK'], sketches: { blink: [] },
    familyOverrides: { rp2040: { blink: [] } }, status: { 'rp2040/blink': 'seeded' },
  };
  r = makeReport({ ...base, ...o, needlesFile: emptyNeedlesFile });
  check('seeded status with zero needles => blocked, never vacuous pass',
    r.verdict === 'blocked' && r.notes.some(n => n.includes('no needle seeded')));

  const p = mk('nonzero-exit'); needles(p);
  const pt = JSON.parse(fs.readFileSync(p.telemetryPath, 'utf8'));
  pt.exitCode = 1;
  fs.writeFileSync(p.telemetryPath, JSON.stringify(pt));
  r = makeReport({ ...base, ...p });
  check('telemetry nonzero exitCode => blocked', r.verdict === 'blocked');

  const q = mk('runner-not-kind'); needles(q);
  const qt = JSON.parse(fs.readFileSync(q.telemetryPath, 'utf8'));
  qt.kind = ''; qt.runner = 'real emulator';
  fs.writeFileSync(q.telemetryPath, JSON.stringify(qt));
  r = makeReport({ ...base, ...q });
  check('valid runner string with blank kind is not a false block', r.verdict === 'pass');

  const s = mk('segv'); needles(s);
  fs.writeFileSync(path.join(path.dirname(s.needlesPath), 'serial.txt'), 'PICOSWEEP_TICK ok\nSIGSEGV\n');
  r = makeReport({ ...base, ...s });
  check('SIGSEGV on one side only => fail, not pass', r.verdict === 'fail' && r.deltas.serialMatch === false);

  const t = mk('self-compare'); needles(t);
  fs.writeFileSync(t.candidate.artifact, fs.readFileSync(t.reference.artifact));
  r = makeReport({ ...base, ...t });
  check('candidate byte-identical to reference => blocked (no self-comparison L2)',
    r.verdict === 'blocked' && r.notes.some(n => n.includes('self-comparison')));

  // Fixture semantics: pending sketches stay pending, no invented tokens,
  // family overrides stay scoped to their own family.
  const used = [
    ...Object.values(NEEDLES.sketches ?? {}).flat(),
    ...Object.values(NEEDLES.familyOverrides ?? {}).flatMap(Object.values).flat(),
  ];
  const validTokens = new Set(NEEDLES.quotedTokens ?? []);
  check('every shipped needle is a quoted token (no invented names)',
    used.length > 0 && used.every(n => validTokens.has(n)));
  check('all pending sketches have a stated reason',
    Object.entries(NEEDLES.status ?? {}).filter(([, v]) => v === 'pending')
      .every(([k]) => typeof NEEDLES.pending?.[k] === 'string'));
  check('ADC override is scoped to stm32; avr/adc stays pending',
    needleStatus('stm32', 'adc') === 'seeded' && needleStatus('avr', 'adc') === 'pending');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nself-test: ${failures ? failures + ' FAILED' : 'all checks passed'} (synthetic fixtures; no L2 claim)`);
  process.exit(failures ? 1 : 0);
}

// ---- main -------------------------------------------------------------------
// Guard the CLI so importing makeReport (e.g. from an adversarial fixture test)
// cannot write a tracked report or call process.exit as a side effect.
if (import.meta.main) {
const opts = parseArgs();
if (opts.selfTest) selfTest();
// A reference artifact compared to itself is not an L2 comparison. Refuse the
// mode outright instead of emitting a self-comparison "pass".
if (opts.mode === 'reference') usage('--mode reference cannot produce an L2 verdict; use browser or pack-linked');

const { family, board, sketch, mode, work } = opts;
const ref = buildReference(family, board, sketch, work);
if (ref.error) console.error(`reference: ${ref.error}`);

// Reference evidence must come from a REAL run too. When the caller supplies a
// reference artifact, that is the artifact the engine executes — the report
// must hash that same file, not a separate rebuild from eval/corpus.
const envReference = process.env.OPENHW_REFERENCE_ARTIFACT;
if (envReference && fs.existsSync(envReference)) {
  ref.artifact = path.resolve(envReference);
  ref.error = null;
  ref.toolchain = ref.toolchain || `${BOARDS[board] ?? board} (arduino-cli GCC, caller-supplied artifact)`;
}

if (!ref.error && envReference && fs.existsSync(envReference)) {
  try {
    const { adapter } = await loadEngineAdapter();
    if (!adapter || adapter.ADAPTER_PRESENT !== true) throw new Error('engine adapter unavailable');
    const res = await adapter.runInEngine({
      artifactPath: ref.artifact, family, board, sketch,
      mode: 'reference', workDir: path.join(work, 'reference-evidence', family, board, sketch),
    });
    ref.evidenceDir = res.evidenceDir;
    ref.toolchain = `${ref.toolchain} + ${res.toolchain ?? 'real emulator'}`;
  } catch (e) { console.error(`reference engine run: ${e.message}`); }
}

const candidates = {};
for (const m of (mode === 'all' ? ['browser', 'pack-linked'] : [mode])) {
  if (m === 'reference') { candidates[m] = { ...ref, toolchain: ref.toolchain || 'GCC' }; continue; }
  let packInfo = null;
  if (m === 'pack-linked') {
    try { packInfo = verifyPackFor(family, board); }
    catch (e) { packInfo = { error: e.message }; }
  }
  if (packInfo?.error) { candidates[m] = { error: packInfo.error }; continue; }
  candidates[m] = await browserCandidate({ mode: m, family, board, sketch, work, reference: ref });
  if (m === 'pack-linked' && !candidates[m].error) candidates[m].pack = packInfo;
  if (candidates[m].error) console.error(`${m}: ${candidates[m].error}`);
}

const reports = [];
for (const [m, cand] of Object.entries(candidates)) {
  const report = makeReport({
    family, board, sketch, mode: m,
    reference: ref.error ? null : ref,
    candidate: cand.error ? null : cand,
  });
  reports.push([m, report]);
  console.log(`${m}: verdict=${report.verdict} level=${report.level}`);
  if (report.notes.length) console.log('  notes: ' + report.notes.join(' | '));
}
if (reports.length) {
  const first = reports[0][1];
  const byMode = Object.fromEntries(reports.map(([m, r]) => [m, {
    verdict: r.verdict, blocked: r.blocked, deltas: r.deltas, notes: r.notes,
  }]));
  const anyBlocked = reports.some(([, r]) => r.blocked);
  const combined = {
    ...first,
    modes: reports.map(([m]) => m),
    verdict: anyBlocked ? 'blocked'
      : (reports.every(([, r]) => r.verdict === 'pass') ? 'pass' : 'fail'),
    blocked: anyBlocked,
    byMode,
    notes: [...new Set([
      ...(anyBlocked ? ['one or more modes are blocked; top-level fields reflect the first mode only'] : []),
      ...reports.flatMap(([, r]) => r.notes),
    ])],
  };
  const out = path.join(ROOT, 'report', family, `${board}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(combined, null, 2) + '\n');
  console.log(`report: ${out} verdict=${combined.verdict}`);
}
// A blocked run is not a successful evaluation.
if (Object.values(candidates).every(c => c.error) || ref.error) process.exit(2);
}
