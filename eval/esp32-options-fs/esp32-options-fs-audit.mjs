#!/usr/bin/env node
// Deterministic live-UI audit: ESP32 board options, unharvested refusal,
// ESP32 filesystem image and download-all integrity.
//
// Runs against a byte-pinned copy of web/ (../pinned-web) on its own dev server,
// because main/web is being edited by other lanes. No source edits to main/web.
//
//   node test/esp32-options-fs-audit.mjs
//
// Evidence: test/esp32-options-fs-evidence.json
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { unzipSync } from '../pinned-web/vendor/fflate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'pinned-web');
const MAIN_WEB = '/home/danish1075/Pictures/wasm-compiler/web';
const EVIDENCE = path.join(ROOT, 'test', 'esp32-options-fs-evidence.json');
const CHROME = '/usr/bin/google-chrome';
const BOARDS = ['esp32:esp32:esp32', 'esp32:esp32:esp32c3', 'esp32:esp32:esp32s3', 'esp32:esp32:esp32c6'];
const BOOTLOADER = { classic: 0x1000, c3: 0x0, s3: 0x0, c6: 0x0 };
const BOARD_ID = { 'esp32:esp32:esp32': 'classic', 'esp32:esp32:esp32c3': 'c3',
  'esp32:esp32:esp32s3': 's3', 'esp32:esp32:esp32c6': 'c6' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const optionsJson = JSON.parse(fs.readFileSync(path.join(WEB, 'board-options.json'), 'utf8'));
const fsCatalog = JSON.parse(fs.readFileSync(path.join(WEB, 'esp32-fs.json'), 'utf8'));
const FS_ENTRY = fsCatalog.entries[0];
const canonicalJSON = (v) => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonicalJSON(v[k])}`).join(',') + '}';
};
const treeHash = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { walk(p); continue; }
      if (e.isFile()) out.push(`${path.relative(dir, p)} ${sha(fs.readFileSync(p))}`);
    }
  };
  walk(dir);
  return { count: out.length, hash: sha(out.sort().join('\n')) };
};
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const cases = [];
const bugs = [];
function check(id, category, ok, detail, data = {}) {
  const row = { ...data, id, category, ok: !!ok, detail: String(detail) };
  cases.push(row);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id} — ${String(detail).slice(0, 180)}`);
  return row;
}
function addBug(id, title, evidence) {
  if (bugs.some((b) => b.id === id)) return;
  bugs.push({ id, title, evidence });
}

const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)],
  { cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });
let browser, context, page;
let zipDownload = null;
const consoleErrors = [], pageErrors = [];
const spec = (fqbn) => optionsJson.boards.find((b) => b.fqbn === fqbn);

async function waitServer() {
  for (let i = 0; i < 240; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) return true; } catch { /* wait */ }
    await sleep(250);
  }
  return false;
}
async function selectBoard(fqbn) {
  await page.selectOption('#fqbn', fqbn);
  await page.waitForFunction((f) => window.__fullSelectedFqbn === f && !!window.__fullOptions, fqbn, { timeout: 30000 });
}
async function setOption(menu, value) {
  const sel = `#board-options select[data-menu="${menu}"]`;
  await page.selectOption(sel, value);
  await page.waitForFunction(([m, v]) => window.__fullOptions?.[m] === v, [menu, value], { timeout: 10000 });
}
async function setOptions(desired) {
  const current = await page.evaluate(() => ({ ...(window.__fullOptions ?? {}) }));
  for (const [m, v] of Object.entries(current)) {
    if (desired[m] !== undefined && desired[m] !== v) await setOption(m, desired[m]);
  }
  for (const [m, v] of Object.entries(desired)) {
    if (current[m] === undefined && v !== undefined) await setOption(m, v);
  }
}
async function hideNamedForCleanMatrix() {
  await page.evaluate(() => {
    const b = document.getElementById('named-error');
    b.hidden = true; delete b.dataset.code; b.textContent = '';
  });
}
async function build(timeout = 180000) {
  // Both counters are needed: showOptionError (unharvested option) bumps
  // __fullBuildCount only, while a worker result bumps __buildCount only.
  const before = await page.evaluate(() => ({
    n: window.__fullBuildCount || 0, app: window.__buildCount || 0,
  }));
  await page.click('#build-firmware');
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const s = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      app: window.__buildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      r: window.__fullLastResult,
    }));
    if ((s.n > before.n || s.app > before.app) && !s.busy && s.r) return s.r;
    await sleep(150);
  }
  throw new Error('build timeout');
}
async function compact(r) {
  if (!r) return null;
  // r arrived through page.evaluate (small metadata only; do not send bytes back).
  const args = (r.steps ?? []).flatMap((s) => s.argv ?? []);
  const ui = await page.evaluate(() => {
    const named = document.getElementById('named-error');
    return {
      named: { code: named.dataset.code ?? null, text: named.textContent, hidden: named.hidden },
      artifactShown: document.getElementById('artifact').classList.contains('show'),
      buttons: ['download-all', 'download-firmware', 'download-elf', 'download-merged', 'download-fs']
        .reduce((o, id) => { o[id] = { disabled: document.getElementById(id).disabled, hidden: document.getElementById(id).hidden }; return o; }, {}),
      cli: [...document.querySelectorAll('#cli-output [data-testid="cli-line"]')].map((e) => e.textContent),
    };
  });
  return {
    ok: r.ok, error: r.error?.message ?? null, fqbn: r.fqbn ?? null,
    options: r.options, reused: r.cache?.reused ?? false,
    artifact: r.artifact ? { name: r.artifact.name, size: r.artifact.size, sha256: r.artifact.sha256 } : null,
    merged: r.merged ? {
      name: r.merged.name, size: r.merged.size, sha256: r.merged.sha256,
      placed: r.merged.placed, flashSize: r.merged.flashSize, flashMode: r.merged.flashMode,
      flashFreq: r.merged.flashFreq, partitionScheme: r.merged.partitionScheme,
      fs: r.merged.fs ? { name: r.merged.fs.name, sha256: r.merged.fs.sha256, bytes: r.merged.fs.bytes,
        offset: r.merged.fs.offset, fileSetSha256: r.merged.fs.fileSetSha256 } : null,
    } : null,
    cpuTokens: [...new Set(args.filter((a) => /^-DF_CPU=\d+L$/.test(a)))].sort(),
    avrTokens: [...new Set(args.filter((a) => /^-DARDUINO_AVR_|^-DF_CPU=16000000L$/.test(a)))].sort(),
    ...ui,
  };
}
async function download(buttonId) {
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.click('#' + buttonId),
  ]);
  const p = await dl.path();
  const bytes = fs.readFileSync(p);
  return { button: buttonId, name: dl.suggestedFilename(), bytes: bytes.length, sha256: sha(bytes), buffer: bytes };
}
const defaultsFor = (fqbn) => {
  const d = {};
  for (const m of spec(fqbn).menus) {
    if (!m.available) continue;
    d[m.id] = m.options.find((o) => o.default)?.value ?? m.options[0]?.value;
  }
  return d;
};
const harvestedNonDefault = (fqbn) => {
  const out = [];
  for (const m of spec(fqbn).menus) {
    if (!m.available || m.informational) continue;
    for (const o of m.options) {
      if (!o.default && o.harvested) out.push({ menu: m.id, value: o.value, label: o.label });
    }
  }
  return out;
};

let started = Date.now();
const pinnedAtStart = treeHash(WEB);
const mainAtStart = treeHash(MAIN_WEB);
try {
  if (!(await waitServer())) throw new Error('dev server did not start: ' + serverLog.slice(-800));
  browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 14
    && typeof window.__fullSetTabs === 'function' && typeof window.__fullSetDataFiles === 'function',
  null, { timeout: 60000 });
  check('setup:pinned-snapshot', 'setup', true, `${pinnedAtStart.count} files sha=${pinnedAtStart.hash.slice(0, 16)}; base=${BASE}`);

  // A tiny sketch, same for every case.
  const TINY = '#include <Arduino.h>\nvoid setup() {}\nvoid loop() {}\n';
  await page.evaluate((src) => window.__fullSetTabs([{ name: 'main.ino', source: src }]), TINY);

  // ---- 1. option-matrix -------------------------------------------------------
  for (const fqbn of BOARDS) {
    await selectBoard(fqbn);
    await page.selectOption('#example', 'custom');
    await page.evaluate((src) => window.__fullSetTabs([{ name: 'main.ino', source: src }]), TINY);
    const defaults = defaultsFor(fqbn);
    const list = harvestedNonDefault(fqbn);
    for (const { menu, value, label } of list) {
      let row;
      try {
        await setOptions(defaults);
        await hideNamedForCleanMatrix();
        await setOption(menu, value);
        const r = await compact(await build());
        const wantBoot = `0x${BOOTLOADER[BOARD_ID[fqbn]].toString(16)}`;
        const flashValue = menu === 'FlashSize' ? value : defaults.FlashSize;
        const wantSize = (parseInt(flashValue, 10) || 4) * 1024 * 1024;
        const placed = r.merged?.placed ?? [];
        const offsetsOk = [wantBoot, '0x8000', '0xe000', '0x10000']
          .every((o) => placed.some((p) => p.startsWith(o + ' ')));
        const err = r.error ? String(r.error) : null;
        const namedErr = !r.named.hidden ? String(r.named.code ?? '') + ': ' + String(r.named.text ?? '').slice(0, 160) : null;
        const ok = r.ok && !!r.merged && offsetsOk && r.merged.size === wantSize && !err && !namedErr;
        row = check(`matrix:${BOARD_ID[fqbn]}:${menu}=${value}`, 'option-matrix', ok,
          ok ? `ok; merged ${r.merged.size} B; offsets ${placed.join(' ')}`
            : `named=${namedErr ?? 'none'} error=${err ?? 'none'} merged=${r.merged?.size ?? 'none'} offsets=${placed.join(' ') || 'none'}`,
          { fqbn, menu, value, label, okBuild: r.ok, namedErr, error: err, merged: r.merged, cpuTokens: r.cpuTokens });
        if (!ok && (namedErr || /E_NO_HARVESTED_PLAN/.test(err ?? ''))) {
          addBug('harvested-partition-schemes-fail', 'Every non-default harvested PartitionScheme is selectable but fails E_NO_HARVESTED_PLAN (no harvested partition blob), despite harvested:true in board-options.json',
            { fqbn, menu, value, named: namedErr, error: err });
        }
      } catch (e) {
        row = check(`matrix:${BOARD_ID[fqbn]}:${menu}=${value}`, 'option-matrix', false, `harness: ${e.name}: ${e.message}`);
      }
    }
  }

  // ---- 1b. flag integrity: harvested tokens must match the ESP32 plan --------
  for (const fqbn of BOARDS) {
    await selectBoard(fqbn);
    await setOptions(defaultsFor(fqbn));
    await hideNamedForCleanMatrix();
    const r = await compact(await build());
    const bad = r.avrTokens.length > 0;
    check(`flags:${BOARD_ID[fqbn]}:no-avr-tokens`, 'flag-integrity', !bad,
      bad ? `cross-architecture tokens appended to ESP32 argv: ${r.avrTokens.join(' ')}` : 'no AVR tokens in argv',
      { fqbn, avrTokens: r.avrTokens, cpuTokens: r.cpuTokens });
    if (bad) addBug('cross-architecture-harvested-tokens', 'board-options.json marks ESP32 PSRAM/DebugLevel values harvested from unrelated AVR plans; their tokens (-DARDUINO_AVR_*, -DF_CPU=16000000L) are appended verbatim to ESP32 compile/link argv',
      { fqbn, tokens: r.avrTokens });
  }
  // A harvested value whose token contradicts boards.txt (40 MHz -> 240 MHz define).
  await selectBoard(BOARDS[0]);
  await setOptions(defaultsFor(BOARDS[0]));
  await setOption('CPUFreq', '40');
  const c40 = await compact(await build());
  const wrong = c40.cpuTokens.includes('-DF_CPU=240000000L') && !c40.cpuTokens.includes('-DF_CPU=40000000L');
  check('flags:classic:CPUFreq=40-token', 'flag-integrity', !wrong,
    wrong ? `boards.txt f_cpu=40000000L but argv uses ${c40.cpuTokens.join(' ')}` : `tokens ${c40.cpuTokens.join(' ')}`,
    { fqbn: BOARDS[0], menu: 'CPUFreq', value: '40', cpuTokens: c40.cpuTokens });
  if (wrong) addBug('wrong-fcpu-token', 'CPUFreq=40 is marked harvested but injects -DF_CPU=240000000L (default 240 MHz token) instead of boards.txt f_cpu=40000000L',
    { fqbn: BOARDS[0], value: '40', tokens: c40.cpuTokens, boardsTxt: 'esp32.menu.CPUFreq.40.build.f_cpu=40000000L' });

  // ---- 2. unharvested option: named error, no artifact -----------------------
  await setOptions(defaultsFor(BOARDS[0]));
  await hideNamedForCleanMatrix();
  await setOption('CPUFreq', '80');
  const unh = await compact(await build());
  const unhOk = unh.named.code === 'E_NO_HARVESTED_PLAN' && !unh.named.hidden
    && /no harvested plan inputs/.test(unh.named.text) && !unh.merged && !unh.artifactShown
    && unh.buttons['download-all'].disabled;
  check('unharvested:CPUFreq=80', 'unharvested-option', unhOk,
    `${unh.named.code}: ${unh.named.text.slice(0, 140)} | artifactShown=${unh.artifactShown} merged=${!!unh.merged}`,
    { fqbn: BOARDS[0], menu: 'CPUFreq', value: '80', named: unh.named, okBuild: unh.ok });

  // ---- 2b. stale named error after a successful build ------------------------
  await setOptions(defaultsFor(BOARDS[0]));
  await hideNamedForCleanMatrix();
  await setOption('PartitionScheme', 'no_ota');
  await build();
  const beforeStale = await page.evaluate(() => ({ hidden: document.getElementById('named-error').hidden,
    code: document.getElementById('named-error').dataset.code }));
  await setOptions(defaultsFor(BOARDS[0]));
  const good = await compact(await build());
  const stale = !good.named.hidden && !!good.named.code && good.ok;
  check('unharvested:stale-error-after-success', 'unharvested-option', !stale,
    stale ? `successful build still shows ${good.named.code}: ${good.named.text.slice(0, 120)}`
      : `failed=${beforeStale.code}/${beforeStale.hidden} then cleared`,
    { failed: beforeStale, success: { ok: good.ok, named: good.named } });
  if (stale) addBug('stale-named-error', 'A named E_NO_HARVESTED_PLAN from a failed build remains visible (hidden=false) after a subsequent successful build; artifact panel and downloads are re-enabled while the error is still shown',
    { failed: beforeStale, success: { ok: good.ok, named: good.named, artifactShown: good.artifactShown } });

  // ---- 3. fs-image on ESP32 via "Load demo file set" -------------------------
  await selectBoard(BOARDS[0]);
  await setOptions(defaultsFor(BOARDS[0]));
  await hideNamedForCleanMatrix();
  await page.selectOption('#example', 'esp32-canary');
  const demoFiles = await page.evaluate(async () => {
    const b = document.getElementById('fs-demo'); b.click();
    for (let i = 0; i < 50; i++) {
      if (window.__fullDataFiles?.length === 1) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    return window.__fullDataFiles.map((f) => ({ name: f.name, bytes: Array.from(new Uint8Array(f.bytes)) }));
  });
  const map = Object.fromEntries(demoFiles.map((f) => [f.name, sha(Buffer.from(f.bytes))]));
  const fileSetSha = sha(Buffer.from(canonicalJSON(map)));
  check('fs:demo-set-sha', 'fs-image', fileSetSha === FS_ENTRY.fileSetSha256,
    `${fileSetSha} vs catalog ${FS_ENTRY.fileSetSha256}`,
    { files: demoFiles.map((f) => ({ name: f.name, bytes: f.bytes.length, sha256: map[f.name] })), fileSetSha });

  const fsBuild = await compact(await build());
  check('fs:esp32-build', 'fs-image', fsBuild.ok && !!fsBuild.merged?.fs && fsBuild.merged.fs.bytes === FS_ENTRY.image.bytes
    && fsBuild.merged.fs.offset === FS_ENTRY.spiffs.offset
    && fsBuild.merged.placed.some((p) => p.startsWith('0x291000 ')),
    `ok=${fsBuild.ok} fs=${fsBuild.merged?.fs?.sha256?.slice(0, 12)} offset=${fsBuild.merged?.fs?.offset} bytes=${fsBuild.merged?.fs?.bytes}`,
    { ok: fsBuild.ok, fs: fsBuild.merged?.fs, placed: fsBuild.merged?.placed, cli: fsBuild.cli.filter((l) => /^Filesystem:|^Offsets:/.test(l)) });
  const fsDownload = await download('download-fs');
  const mergedDownload = await download('download-merged');
  const elfDownload = await download('download-elf');
  const firmwareDownload = await download('download-firmware');
  zipDownload = await download('download-all');
  const appReported = fsBuild.merged?.fs?.sha256;
  check('fs:downloaded-sha-matches-app', 'fs-image',
    fsDownload.sha256 === appReported && fsDownload.sha256 === FS_ENTRY.image.sha256
    && fsDownload.bytes === FS_ENTRY.image.bytes,
    `download ${fsDownload.sha256.slice(0, 12)} app ${String(appReported).slice(0, 12)} catalog ${FS_ENTRY.image.sha256.slice(0, 12)}`,
    { download: { name: fsDownload.name, bytes: fsDownload.bytes, sha256: fsDownload.sha256 }, appReported, catalog: FS_ENTRY.image.sha256 });
  const fsOffset = fsBuild.merged?.fs?.offset ?? FS_ENTRY.spiffs.offset;
  const inMerged = mergedDownload.buffer.subarray(fsOffset, fsOffset + fsDownload.bytes);
  check('fs:merged-bytes-match-download', 'fs-image', sha(inMerged) === fsDownload.sha256,
    `merged[0x${fsOffset.toString(16)}] sha=${sha(inMerged).slice(0, 12)}`, { offset: fsOffset, sha256: sha(inMerged) });

  // ---- 3b. non-ESP32 board: FS card hidden, forced data files ----------------
  await selectBoard('rp2040:rp2040:rpipico');
  await page.selectOption('#example', 'rp2040-blink');
  const fsCardHidden = await page.evaluate(() => document.getElementById('fs-card').hidden);
  check('fs:non-esp32-card-hidden', 'fs-image', fsCardHidden === true,
    `fs-card.hidden=${fsCardHidden}`, { fqbn: 'rp2040:rp2040:rpipico', hidden: fsCardHidden });
  await page.evaluate(async () => {
    await window.__fullSetDataFiles([{ name: 'unknown.txt', bytes: new TextEncoder().encode('data\n').buffer }]);
  });
  const nonEsp = await compact(await build());
  const nonEspExpected = nonEsp.named.code === 'E_NO_FS_WRITER' || /E_NO_FS_WRITER/.test(nonEsp.error ?? '');
  check('fs:non-esp32-named-error', 'fs-image', nonEspExpected,
    nonEspExpected ? `named=${nonEsp.named.code}` : `data files silently ignored: ok=${nonEsp.ok} named=${nonEsp.named.code ?? 'none'} fs=${!!nonEsp.merged?.fs}`,
    { fqbn: 'rp2040:rp2040:rpipico', ok: nonEsp.ok, named: nonEsp.named, fs: nonEsp.merged?.fs ?? null });
  if (!nonEspExpected) addBug('non-esp32-fs-silently-ignored', 'RP2040 build with data files present silently ignores them (no E_NO_FS_WRITER, no FS artifact) instead of a named refusal',
    { fqbn: 'rp2040:rp2040:rpipico', ok: nonEsp.ok, named: nonEsp.named, fsCardHidden });

  // ---- 4. download-all integrity ---------------------------------------------
  // Use the same successful FS build's ZIP (captured above), not a rebuild.
  const fs2 = fsDownload;
  const merged2 = mergedDownload;
  const elf2 = elfDownload;
  const zip = zipDownload;
  if (!zip) throw new Error('download-all ZIP was not captured');
  const entries = unzipSync(new Uint8Array(zip.buffer));
  for (const d of [elf2, merged2, fs2]) {
    const entry = entries[d.name];
    const ok = !!entry && sha(entry) === d.sha256 && entry.length === d.bytes;
    check(`zip:entry:${d.name}`, 'download-all-integrity', ok,
      ok ? `${d.name} ${d.bytes} B sha=${d.sha256.slice(0, 12)} identical in ZIP`
        : `individual ${d.bytes} B sha=${d.sha256.slice(0, 12)}; ZIP entry ${entry ? `${entry.length} B sha=${sha(entry).slice(0, 12)}` : 'MISSING'}`,
      { name: d.name, individual: { bytes: d.bytes, sha256: d.sha256 }, zipEntry: entry ? { bytes: entry.length, sha256: sha(entry) } : null });
    if (!ok) addBug(d.name.includes('-fs.bin') ? 'download-all-missing-fs' : 'download-all-entry-mismatch',
      d.name.includes('-fs.bin') ? 'download-all ZIP omits the filesystem .bin that the UI offers as a separate download'
        : `download-all ZIP entry mismatch for ${d.name}`,
      { zipEntries: Object.keys(entries), individual: { bytes: d.bytes, sha256: d.sha256 }, zipEntry: entry ? { bytes: entry.length, sha256: sha(entry) } : null });
  }
  const missing = [elf2, merged2, fs2].filter((d) => !entries[d.name]).map((d) => d.name);
  check('zip:all-individual-downloads-present', 'download-all-integrity', missing.length === 0,
    missing.length ? `missing from ZIP: ${missing.join(', ')}` : `all ${Object.keys(entries).length} ZIP entries verified`,
    { zipEntries: Object.keys(entries).map((k) => ({ name: k, bytes: entries[k].length, sha256: sha(entries[k]) })), missing });
  check('zip:no-console-errors', 'download-all-integrity', consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`, { consoleErrors, pageErrors });
} catch (e) {
  check('harness:completed', 'harness', false, `${e.name}: ${e.message}\n${(e.stack ?? '').slice(0, 600)}\n${serverLog.slice(-600)}`);
} finally {
  const pinnedAtEnd = treeHash(WEB);
  const mainAtEnd = treeHash(MAIN_WEB);
  const pass = cases.filter((c) => c.ok).length;
  const report = {
    schema: 1,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date().toISOString(),
    base: BASE,
    provenance: 'Live UI against a byte-copy of main/web pinned at test start; main/web was NOT edited. Compile artifacts only: no engine run, no L2 / ready claim.',
    pinnedWeb: { atStart: pinnedAtStart, atEnd: pinnedAtEnd, unchanged: pinnedAtStart.hash === pinnedAtEnd.hash },
    mainWeb: { atStart: mainAtStart, atEnd: mainAtEnd, changedMidRun: mainAtStart.hash !== mainAtEnd.hash },
    catalog: { fileSetSha256: FS_ENTRY.fileSetSha256, image: FS_ENTRY.image, spiffs: FS_ENTRY.spiffs },
    totals: { pass, failed: cases.length - pass, total: cases.length, bugs: bugs.length },
    bugs,
    cases,
    consoleErrors, pageErrors,
  };
  fs.writeFileSync(EVIDENCE, JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${pass}/${cases.length} checks passed; ${bugs.length} named bugs; evidence ${EVIDENCE}`);
  if (browser) await browser.close();
  server.kill('SIGTERM');
  process.exit(pass === cases.length ? 0 : 1);
}
