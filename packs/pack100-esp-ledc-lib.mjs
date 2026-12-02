// Shared helpers for the ESP32 LEDC driver gap (browser `pwm-analog` sketch:
// `ld.lld: error: undefined symbol: ledc_timer_pause`).
//
// Everything here is harvested from REAL pinned arduino-cli artifacts:
//   * the canary sketch is the exact `pwm-analog` source from the board-extra
//     browser matrix (no libraries selected, just analogWrite/digitalWrite);
//   * the archive is the installed esp32@3.3.10 IDF `libesp_driver_ledc.a`
//     named by the real GNU ld map and the core pack's harvested `-lesp_driver_ledc`;
//   * it is copied byte-for-byte (no re-archive: raw lld accepts it), and its
//     sha256 plus the real map/compile_commands sha256 are recorded as provenance.
// No fabricated object, no hand-written ABI flag, no upstream/core source edit.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  ROOT, SCRATCH, CLI, SLUGS, FLAGS_HASH, profile, corePackPath, run, sha256,
  canonicalJSON, planBytes, serializePack, fileHashes, verifyPackBuffer,
  deserializePack, writeJSON, definedSymbols, archiveMemberBytes,
} from './pack100-esp-deps-lib.mjs';

export const LED_SCRATCH = path.join(ROOT, 'scratch/ledc');
export const CANONICAL_DIR = path.join(ROOT, 'dist/packs/aux/esp32');
export const OVERLAY_DIR = path.join(ROOT, 'dist/packs/aux/esp32');

// Verbatim from board-extra/eval/m0/browser-matrix-extra.mjs (PWM_ANALOG).
export const PWM_SKETCH = `void setup() {
  Serial.begin(9600);
  pinMode(3, OUTPUT);
  pinMode(4, OUTPUT);
}
void loop() {
  for (int v = 0; v <= 255; v += 51) {
    analogWrite(3, v);
    digitalWrite(4, v > 127 ? HIGH : LOW);
    Serial.println(v);
    delay(50);
  }
}`;

// The eight symbols lld reported undefined, referenced from
// esp32-hal-ledc.c.o in /obj/core.a (browser-matrix-extra.json).
export const LEDC_SYMBOLS = [
  'ledc_channel_config', 'ledc_fade_func_uninstall', 'ledc_get_duty',
  'ledc_set_duty', 'ledc_set_pin', 'ledc_timer_config', 'ledc_timer_pause',
  'ledc_update_duty',
];

export const ledcPackPath = (slug) => path.join(CANONICAL_DIR, slug.replace('esp32-esp32-', ''),
  'ledc/3.3.10', FLAGS_HASH.slice(0, 12), 'pack.tar.br');
export const ledcOverlayPath = (slug) => path.join(OVERLAY_DIR,
  slug.replace('esp32-esp32-', ''), 'ledc/overlay.tar.br');

/** Compile the real pwm-analog canary with arduino-cli for one FQBN. */
export function compilePwmCanary(slug) {
  const p = profile(slug);
  const sketchDir = path.join(LED_SCRATCH, 'sketch', slug, 'pwm');
  const build = path.join(LED_SCRATCH, 'build', slug);
  fs.rmSync(sketchDir, { recursive: true, force: true });
  fs.rmSync(build, { recursive: true, force: true });
  fs.mkdirSync(sketchDir, { recursive: true });
  fs.mkdirSync(build, { recursive: true });
  const sketch = path.join(sketchDir, 'pwm.ino');
  fs.writeFileSync(sketch, PWM_SKETCH + '\n');
  const r = run(CLI, ['compile', '-b', p.fqbn, sketch, '--build-path', build, '--verbose'],
    { env: { ...process.env, ARDUINO_DIRECTORIES_USER: path.join(ROOT, 'scratch') }, timeout: 420000 });
  if (r.status !== 0) throw new Error(`[${slug}] pwm canary compile failed: ${String(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-5).join(' | ')}`);
  const logPath = path.join(LED_SCRATCH, `compile-${slug}.log`);
  fs.writeFileSync(logPath, `${r.stdout || ''}${r.stderr || ''}`);
  const mapPath = path.join(build, 'pwm.ino.map');
  const ccPath = path.join(build, 'compile_commands.json');
  for (const f of [mapPath, ccPath]) if (!fs.existsSync(f)) throw new Error(`[${slug}] missing real reference artifact: ${f}`);
  const map = fs.readFileSync(mapPath, 'utf8');
  // Proof the real GNU link used the LEDC archive to satisfy these symbols.
  const mapLines = map.split('\n').filter((l) => /libesp_driver_ledc\.a\(/.test(l));
  const mapSymbols = LEDC_SYMBOLS.filter((s) => mapLines.some((l) => l.includes(s)));
  if (mapSymbols.length !== LEDC_SYMBOLS.length) {
    throw new Error(`[${slug}] real GNU ld map only shows ${mapSymbols.length}/8 LEDC symbols: ${mapLines.slice(0, 4).join(' | ')}`);
  }
  // arduino-cli emits compile_commands.json entries in a non-deterministic
  // order (parallel discovery). Digest the sorted real entries so provenance
  // is deterministic; the raw bytes stay in scratch for audit.
  const cc = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
  const ccSorted = cc.slice().sort((a, b) => `${a.file}\0${a.command}`.localeCompare(`${b.file}\0${b.command}`));
  const ccDigest = sha256(Buffer.from(canonicalJSON(ccSorted) + '\n'));
  return {
    fqbn: p.fqbn, sketch, sketchObj: path.join(build, 'sketch', 'pwm.ino.cpp.o'),
    mapPath, ccPath, logPath, mapLines: mapLines.slice(0, 12),
    mapSha256: sha256(fs.readFileSync(mapPath)), ccDigest, ccEntries: cc.length,
    ccRawSha256: sha256(fs.readFileSync(ccPath)),
  };
}

/** Harvest the real IDF archive named by the map + core plan, byte-for-byte. */
export function harvestLedcArchive(slug, canary) {
  const p = profile(slug);
  const arc = path.join(p.idfLibs, 'libesp_driver_ledc.a');
  if (!fs.existsSync(arc)) throw new Error(`[${slug}] real archive missing: ${arc}`);
  const bytes = fs.readFileSync(arc);
  const defs = definedSymbols(arc);
  const missing = LEDC_SYMBOLS.filter((s) => !defs.has(s));
  if (missing.length) throw new Error(`[${slug}] archive lacks real symbols: ${missing.join(', ')}`);
  const members = run(p.ar, ['t', arc]).stdout.split(/\r?\n/).filter(Boolean).sort();
  // Duplicate guard: the extracted member names must never collide with a
  // member of the immutable core.a (the Wire fix showed duplicates in lld).
  const core = deserializePack(fs.readFileSync(corePackPath(slug)));
  const coreA = path.join(LED_SCRATCH, 'tmp', `${slug}.core.a`);
  fs.mkdirSync(path.dirname(coreA), { recursive: true });
  fs.writeFileSync(coreA, core.files['obj/core.a']);
  const coreMembers = new Set(run(p.ar, ['t', coreA]).stdout.split(/\r?\n/).filter(Boolean));
  const collisions = members.filter((m) => coreMembers.has(m));
  if (collisions.length) throw new Error(`[${slug}] LEDC archive members duplicate core.a: ${collisions.join(', ')}`);
  const memberHashes = {};
  for (const m of members) memberHashes[m] = sha256(archiveMemberBytes(arc, m));
  // Cross-check the plan really declares this archive at the declared path.
  const target = core.plan.targets[p.fqbn];
  const declared = (target.libs || []).filter((t) => t === '-lesp_driver_ledc').length;
  if (!declared) throw new Error(`[${slug}] core plan has no -lesp_driver_ledc token`);
  if (core.files['lnk/libesp_driver_ledc.a']) throw new Error(`[${slug}] core pack already carries LEDC archive; do not duplicate`);
  const planFlags = { abiFlags: core.plan.abiFlags || [], defines: core.plan.defines || [], flagsHash: core.plan.flagsHash };
  if (planFlags.flagsHash !== FLAGS_HASH) throw new Error(`[${slug}] unexpected core flagsHash ${planFlags.flagsHash}`);
  return {
    slug, fqbn: p.fqbn, source: arc, bytes: bytes.length, sha256: sha256(bytes),
    members, memberSha256: memberHashes, symbols: LEDC_SYMBOLS.slice().sort(),
    declaredLibTokens: declared, declaredPath: 'lnk/libesp_driver_ledc.a',
    coreMemberCollisions: collisions, coreASha256: sha256(core.files['obj/core.a']),
    sketchObjSha256: sha256(fs.readFileSync(canary.sketchObj)),
    reference: { sketch: 'pwm-analog (browser matrix, no libraries)', fqbn: p.fqbn,
      mapPath: path.relative(ROOT, canary.mapPath), mapSha256: canary.mapSha256,
      compileCommandsPath: path.relative(LED_SCRATCH, canary.ccPath),
      compileCommandsEntries: canary.ccEntries, compileCommandsDigest: canary.ccDigest,
      mapLines: canary.mapLines },
    planFlags, bytesBuffer: bytes,
  };
}

/** Deterministic aux pack in the canonical serializePack format, verifyable by main verify.mjs. */
export function buildLedcPack(h, canary) {
  const files = { 'lnk/libesp_driver_ledc.a': Buffer.from(h.bytesBuffer) };
  const plan = {
    schema: 1,
    abiFlags: h.planFlags.abiFlags, defines: h.planFlags.defines, flagsHash: FLAGS_HASH,
    kind: 'core-dependency',
    artifacts: { archives: ['lnk/libesp_driver_ledc.a'] },
    dependencies: {
      schema: 1, fqbn: h.fqbn, coreVersion: '3.3.10',
      source: 'real arduino-cli pwm-analog canary GNU ld map + core pack harvested link argv',
      reason: 'core esp32-hal-ledc.c.o calls IDF LEDC driver; core plan declares -lesp_driver_ledc but the core pack omits /lnk/libesp_driver_ledc.a',
      reference: h.reference,
      archive: { path: h.declaredPath, source: path.relative(ROOT, h.source), bytes: h.bytes,
        sha256: h.sha256, memberSha256: h.memberSha256, symbols: h.symbols,
        declaredLibTokens: h.declaredLibTokens, coreMemberCollisions: h.coreMemberCollisions,
        coreASha256: h.coreASha256, sketchObjSha256: h.sketchObjSha256 },
      note: 'Archive copied byte-for-byte from pinned esp32@3.3.10 IDF; no fabricated object, no hand-written ABI flag, no upstream edit.',
    },
    steps: [],
  };
  const meta = {
    schema: 1, kind: 'lib', coreVersion: '3.3.10', fqbn: h.fqbn,
    flagsHash: FLAGS_HASH, source: 'real esp32@3.3.10 IDF libesp_driver_ledc.a',
    files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) },
  };
  const buf = serializePack({ meta, plan, files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: FLAGS_HASH });
  if (!v.ok) throw new Error(`[${h.slug}] refusing to write unverified LEDC pack: ${v.errors.join('; ')}`);
  const dest = ledcPackPath(h.slug);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  return { repoPath: path.relative(ROOT, dest), bytes: buf.length, sha256: sha256(buf), flagsHash: FLAGS_HASH };
}

/** Minimal `tar.br` aux overlay for the web recipe (same format as main's overlays). */
export function buildLedcOverlay(h) {
  const enc = new TextEncoder();
  const header = (name, size) => {
    const b = Buffer.alloc(512);
    const put = (s, o, l) => b.set(enc.encode(s).subarray(0, l), o);
    put(name, 0, 100); put('0000644\0', 100, 8); put('0000000\0', 108, 8); put('0000000\0', 116, 8);
    put((size.toString(8).padStart(11, '0') + '\0'), 124, 12); put('00000000000\0', 136, 12);
    b.fill(0x20, 148, 156); b[156] = 0x30;
    put('ustar\0', 257, 6); put('00', 263, 2); put('root', 265, 5); put('root', 297, 5);
    let sum = 0; for (const x of b) sum += x;
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    return b;
  };
  const data = Buffer.from(h.bytesBuffer);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  const tar = Buffer.concat([header('lnk/libesp_driver_ledc.a', data.length), data, pad, Buffer.alloc(1024)]);
  const br = zlib.brotliCompressSync(tar, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 },
  });
  const dest = ledcOverlayPath(h.slug);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, br);
  return { repoPath: path.relative(ROOT, dest), url: `/packs/esp32/${h.slug.replace('esp32-esp32-', '')}-ledc-overlay.tar.br`,
    bytes: br.length, sha256: sha256(br), unpackedBytes: tar.length, unpackedSha256: sha256(tar),
    files: 1, file: 'lnk/libesp_driver_ledc.a', fileSha256: h.sha256 };
}
