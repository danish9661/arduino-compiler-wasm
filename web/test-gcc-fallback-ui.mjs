#!/usr/bin/env node
// Playwright test for the source-identity CI GCC fallback in the full UI.
//   node web/test-gcc-fallback-ui.mjs
// Identical unmodified FastLED source ZIP -> verified CI GCC pack + exact log
// line. Modified source -> named GCC_SOURCE_MISMATCH with exact clang stderr,
// no artifact. Everything comes from read-only main; no GCC in browser.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { sourceTreeSha256FromDir } from '/home/danish1075/Pictures/wasm-compiler/packs/gcc-fallback.mjs';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const LIB_DIR = path.join(MAIN, 'scratch/arduino-user/libraries/FastLED');
const CATALOG = JSON.parse(fs.readFileSync(path.join(MAIN, 'dist/gcc-fallback/catalog.json'), 'utf8'));
const KEY = 'FastLED@3.10.10@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03';
const ENTRY = CATALOG.entries[KEY];
const EXPECTED_LINE = 'source verified identical to catalog FastLED@3.10.10 — using CI GCC pack (clang cannot compile this source)';

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

// stored-ZIP writer (same recipe as main packs/test-gcc-fallback.mjs)
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); t[i] = c; }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = (c >>> 8) ^ CRC_TABLE[(c ^ b) & 0xff];
  return (c ^ -1) >>> 0;
}
function makeZip(files, mutatePath = null) {
  const locals = [], central = [];
  let offset = 0;
  for (const name of Object.keys(files).sort()) {
    let data = files[name];
    if (mutatePath && name === mutatePath) data = Buffer.concat([data, Buffer.from('\n// modified-by-ui-test\n')]);
    const nb = Buffer.from(name, 'utf8'), crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nb.length, 26);
    locals.push(lh, nb, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nb);
    offset += lh.length + nb.length + data.length;
  }
  const cd = Buffer.concat(central), eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10); eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
function sourceFiles() {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[path.relative(LIB_DIR, p).split(path.sep).join('/')] = fs.readFileSync(p);
    }
  };
  walk(LIB_DIR);
  return out;
}

const files = sourceFiles();
const identical = makeZip(files);
const modified = makeZip(files, 'src/FastLED.h');
fs.writeFileSync('/tmp/opencode/fastled-identical.zip', identical);
fs.writeFileSync('/tmp/opencode/fastled-modified.zip', modified);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
  cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

let browser, context, page;
const consoleErrors = [], pageErrors = [];
try {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) break; } catch { /* wait */ }
    await sleep(250);
  }
  check('fixtures derive from unmodified main FastLED source',
    sourceTreeSha256FromDir(LIB_DIR).sha256 === ENTRY.sourceSha256
    && sha(identical) !== sha(modified),
    `source ${ENTRY.sourceSha256.slice(0, 12)}… · ${Object.keys(files).length} files`);

  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 14, null, { timeout: 60000 });
  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 100);
  await page.selectOption('#example', 'avr-big');

  // --- identical source: verified CI GCC pack selected -----------------------
  await page.fill('#manifest', `zip:sha256:${sha(identical)}\n`);
  await page.setInputFiles('#zip-file', '/tmp/opencode/fastled-identical.zip');
  await page.click('#resolve');
  await page.waitForFunction(() => window.__fullGccFallback?.verified === true
    && /CI GCC pack/.test(document.getElementById('status').textContent), null, { timeout: 120000 });
  const ok = await page.evaluate(() => ({
    fallback: window.__fullGccFallback, status: document.getElementById('status').textContent,
    log: document.querySelector('[data-testid="fallback-log"]')?.textContent ?? '',
    resolved: document.getElementById('resolved-name').textContent,
    artifactShown: document.getElementById('artifact').classList.contains('show'),
    artifactSize: document.getElementById('artifact-size').textContent,
    artifactSha: document.getElementById('artifact-sha').textContent,
  }));
  check('identical source selects verified CI GCC pack',
    ok.fallback.sha256 === ENTRY.sha256 && ok.fallback.bytes === ENTRY.bytes
    && ok.fallback.sourceSha256 === ENTRY.sourceSha256,
    `pack ${ok.fallback.bytes.toLocaleString()} B · sha ${ok.fallback.sha256.slice(0, 12)}…`);
  check('exact explicit log line rendered (no synthetic clang step)',
    ok.log.includes(EXPECTED_LINE) && ok.fallback.logLine === EXPECTED_LINE,
    ok.log.trim().slice(0, 120));
  check('status + artifact area show CI GCC pack, no in-page clang',
    /CI GCC pack/.test(ok.status) && ok.artifactShown
    && ok.artifactSha === ENTRY.sha256 && ok.artifactSize.includes(ENTRY.bytes.toLocaleString()),
    `${ok.status} · ${ok.resolved}`);
  // build with the selected GCC pack; its objects must be linked by the board plan
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  for (let i = 0; i < 900; i++) {
    const c = await page.evaluate(() => window.__fullBuildCount || 0);
    if (c > before) break;
    await sleep(300);
  }
  const built = await page.evaluate(() => window.__fullLastResult);
  check('CI GCC pack objects are used in the board build',
    built?.ok && (built.gccFallbacks ?? []).some((g) => g.sha256 === ENTRY.sha256)
    && (built.steps ?? []).every((s) => !/clang \(zip/.test(s.name)),
    `${built?.steps?.length} steps · artifact ${built?.artifact?.size} B · ${built?.error?.message ?? 'no error'} · ${(built?.error?.stderr ?? '').slice(0, 300)}`);

  // --- modified source: named error + exact stderr + no artifact -------------
  await page.fill('#manifest', `zip:sha256:${sha(modified)}\n`);
  await page.setInputFiles('#zip-file', '/tmp/opencode/fastled-modified.zip');
  await page.click('#resolve');
  await page.waitForFunction(() => window.__zipLastError?.code === 'GCC_SOURCE_MISMATCH', null, { timeout: 120000 });
  const bad = await page.evaluate(() => ({
    err: window.__zipLastError,
    stderr: document.querySelector('[data-testid="stderr"]')?.textContent ?? '',
    status: document.getElementById('status').textContent,
    artifactShown: document.getElementById('artifact').classList.contains('show'),
    fallback: window.__fullGccFallback,
  }));
  check('modified source is a named GCC_SOURCE_MISMATCH',
    bad.err?.code === 'GCC_SOURCE_MISMATCH'
    && /requires a CI-built pack for this source/.test(bad.err?.message ?? ''),
    (bad.err?.message ?? '').split('\n')[0]);
  check('exact catalog clang stderr rendered verbatim, no artifact',
    bad.stderr === ENTRY.clangStderr && /FAILED · GCC_SOURCE_MISMATCH/.test(bad.status)
    && !bad.artifactShown,
    `${bad.stderr.length} B stderr · status ${bad.status}`);
  check('no console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`);
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${serverLog.slice(-1200)}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

const pass = checks.filter((c) => c.ok).length;
const failed = checks.length - pass;
const rows = checks.map((c) => `| ${c.ok ? 'PASS' : 'FAIL'} | ${c.name} | ${c.detail.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`).join('\n');
const report = `# GCC-only fallback UI acceptance\n\nGenerated ${new Date().toISOString()}.\n\n`
  + `Real FastLED@3.10.10 source from read-only main; CI GCC pack \`${ENTRY.packPath}\` (${ENTRY.bytes.toLocaleString()} B, sha \`${ENTRY.sha256}\`).\n`
  + `No GCC-in-browser, no L2, no ready claim.\n\n`
  + `| Result | Check | Detail |\n|---|---|---|\n${rows}\n\nTotal: **${pass}/${checks.length} passed, ${failed} failed**.\n`;
fs.writeFileSync(path.join(WEB, 'GCC-FALLBACK-REPORT.md'), report);
console.log(`\n${pass}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
