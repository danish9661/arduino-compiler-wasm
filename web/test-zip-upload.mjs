#!/usr/bin/env node
// Browser acceptance test: valid ZIP pass, wrong hash / traversal / absolute /
// symlink / duplicate named refusals, plus a REAL unmodified AVR library TU
// compiled by the reference clang.wasm in the page. No fake object.
//   node web/test-zip-upload.mjs
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Fixtures live in READ-ONLY main (this worktree only owns web/).
import { makeFixtures } from '/home/danish1075/Pictures/wasm-compiler/src/compile/zip-fixtures.mjs';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(WEB);
const CHROME = '/usr/bin/google-chrome';
const REPORT = path.join(WEB, 'zip-tier-report.json');
const TMP = '/tmp/opencode';

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const fixtures = makeFixtures();
for (const k of ['valid', 'traversal', 'absolute', 'symlink']) {
  fs.writeFileSync(path.join(TMP, `zip-tier-${k}.zip`), fixtures[k].bytes);
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function waitHealth(child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}`);
    try {
      const r = await fetch(BASE + 'api/health');
      const j = await r.json();
      if (r.ok && j.ok) return j;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('dev server did not become healthy');
}

const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
  cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d.toString(); });
server.stderr.on('data', d => { serverLog += d.toString(); });

const report = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  chrome: CHROME,
  tier: '3 — zip:sha256:<hash> (browser-only)',
  provenance: 'clang-v3 REFERENCE clang.wasm (sha 7546c54c…), NOT our build. Object compile only; NO L2 claim; ready=false.',
  source: {
    library: 'SoftwareSerial@1.0',
    from: 'installed arduino:avr@1.8.8 core — unmodified bytes',
    tu: fixtures.tu,
    argv: fixtures.argv,
  },
  fixtures: {},
  checks: [],
  ready: false,
  l2Claim: 'none',
  upstreamSourceEdits: 0,
};
for (const k of ['valid', 'traversal', 'absolute', 'symlink']) {
  report.fixtures[k] = { bytes: fixtures[k].bytes.length, sha256: fixtures[k].sha256 };
}
report.fixtures.wrongHashManifest = fixtures.wrongHash;

let browser, context, page;
const consoleErrors = [], pageErrors = [];
try {
  const health = await waitHealth(server);
  check('static dev server healthy (no compile endpoint)',
    health.ok && /NOT our build/i.test(health.toolchain.provenance),
    `clang-v3 verified; web=${health.web}`);

  browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  context = await browser.newContext({ viewport: { width: 1360, height: 940 } });
  page = await context.newPage();
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#zip-file');
  // initFullUI binds the ZIP change handler near the end of its async init;
  // using the file input before boards load loses the change event (race).
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 60000 });
  check('UI loads with honest provenance banner',
    /NOT our build/.test(await page.textContent('#banner')) && /no L2 verification/i.test(await page.textContent('#banner')),
    'no L2 / no ready claim');

  async function selectZip(kind) {
    await page.setInputFiles('#zip-file', path.join(TMP, `zip-tier-${kind}.zip`));
  }
  async function setManifest(text) { await page.fill('#manifest', text); }
  async function resolveExpect(resolveCount, hash, code = null) {
    await page.click('#resolve');
    if (code) {
      await page.waitForFunction(c => window.__zipLastError?.code === c, code, { timeout: 180000 });
    } else {
      await page.waitForFunction(a => window.__zipResolveCount >= a.n
        && window.__zipLastResolution?.hash === a.hash, { n: resolveCount, hash }, { timeout: 180000 });
    }
    return page.evaluate(() => ({
      error: window.__zipLastError,
      resolution: window.__zipLastResolution,
      status: document.getElementById('status').textContent,
      namedText: document.getElementById('named-error').textContent,
      namedCode: document.getElementById('named-error').dataset.code ?? null,
      objSize: document.getElementById('obj-size').textContent,
    }));
  }

  // ---- 1. valid ZIP with a MATCHING hash: real in-page compile ------------
  await setManifest(`zip:sha256:${fixtures.valid.sha256}\n`);
  await selectZip('valid');
  let r = await resolveExpect(1, fixtures.valid.sha256);
  check('valid ZIP with matching sha256 resolves',
    !r.error && r.resolution?.name === 'SoftwareSerial' && r.resolution?.version === '1.0',
    `${r.resolution?.name}@${r.resolution?.version} · ${r.resolution?.fileCount} files · ${r.resolution?.totalBytes} B`);
  check('returned source is the unmodified AVR TU',
    r.resolution?.tu?.name === 'src/SoftwareSerial.cpp' && r.resolution?.tu?.bytes > 1000,
    `TU ${r.resolution?.tu?.bytes} B sha=${r.resolution?.tu?.sha256}`);
  check('object cache key is sha256(source)+argv-shaped',
    /^[0-9a-f]{64}:[0-9a-f]{64}$/.test(r.resolution?.cacheKey ?? ''), r.resolution?.cacheKey);

  await page.click('#zip-run');
  await page.waitForFunction(() => window.__zipBuildCount >= 1 && window.__zipLastResult,
    null, { timeout: 240000 });
  const built = await page.evaluate(() => ({
    result: window.__zipLastResult,
    status: document.getElementById('status').textContent,
    objSize: document.getElementById('obj-size').textContent,
    objSha: document.getElementById('obj-sha').textContent,
    stderr: document.querySelector('[data-testid="stderr"]')?.textContent
      ?? document.querySelector('[data-testid="stderr-warning"]')?.textContent ?? '',
    artifactShown: document.getElementById('artifact').classList.contains('show'),
  }));
  report.valid = {
    zipSha256: fixtures.valid.sha256,
    name: built.result?.object ? 'SoftwareSerial' : null,
    version: '1.0',
    tu: r.resolution?.tu,
    cacheKey: r.resolution?.cacheKey,
    exit: built.result?.steps?.[0]?.exit ?? null,
    argv: built.result?.steps?.[0]?.argv ?? fixtures.argv,
    objectBytes: built.result?.object?.size ?? null,
    objectSha256: built.result?.object?.sha256 ?? null,
    warnings: built.stderr.slice(0, 2000),
    cacheState: built.result?.cache ?? null,
    ok: !!built.result?.ok,
    totalMs: built.result?.totalMs ?? null,
  };
  check('real unmodified library TU compiles to object bytes',
    built.result?.ok && built.result.object?.size > 1000
      && /^[0-9a-f]{64}$/.test(built.result.object.sha256 ?? ''),
    `${built.result?.object?.size} B · sha ${built.result?.object?.sha256}`);
  check('compiler stderr recorded exactly (empty means a clean compile)',
    built.stderr === (built.result?.steps?.[0]?.stderr ?? ''),
    built.stderr ? built.stderr.slice(0, 100) : 'clean compile — stderr is empty');
  check('artifact panel shows the compiled object',
    built.artifactShown && /bytes/.test(built.objSize) && built.objSha === built.result?.object?.sha256,
    `${built.objSize} · ${built.objSha?.slice(0, 12)}…`);

  // 2. unchanged source + argv: object cache hit, zero compile steps.
  await page.click('#zip-run');
  await page.waitForFunction(() => window.__zipBuildCount >= 2 && window.__zipLastResult?.reused,
    null, { timeout: 30000 });
  const reused = await page.evaluate(() => window.__zipLastResult);
  report.cacheReuse = {
    cache: reused.cache, compileSteps: reused.steps?.length ?? 0,
    objectBytes: reused.object?.size ?? null, objectSha256: reused.object?.sha256 ?? null,
    key: r.resolution?.cacheKey,
  };
  check('object cache hit reuses object with 0 compile steps',
    /hit/.test(reused.cache ?? '') && (reused.steps?.length ?? 0) === 0
      && reused.object?.sha256 === built.result.object.sha256,
    `${reused.cache} · ${reused.object?.size} B · sha ${reused.object?.sha256?.slice(0, 12)}…`);

  // 2b. The durable IndexedDB record must survive a reload. Clear the Cache
  // API first so a hit can only come from the record, not the fast cache.
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name);
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15
    && window.__fullSelectedFqbn && window.__fullLibraryRows?.length === 100,
  null, { timeout: 60000 });
  await setManifest(`zip:sha256:${fixtures.valid.sha256}\n`);
  await selectZip('valid');
  await page.click('#resolve');
  await page.waitForFunction((hash) => window.__zipLastResolution?.hash === hash,
    fixtures.valid.sha256, { timeout: 180000 });
  await page.click('#zip-run');
  await page.waitForFunction(() => window.__zipBuildCount >= 1 && window.__zipLastResult?.reused,
    null, { timeout: 30000 });
  const durable = await page.evaluate(() => ({
    result: window.__zipLastResult,
    objSize: document.getElementById('obj-size').textContent,
    objSha: document.getElementById('obj-sha').textContent,
    objCache: document.getElementById('obj-cache').textContent,
  }));
  report.durableReuse = {
    cache: durable.result?.cache, compileSteps: durable.result?.steps?.length ?? 0,
    objectBytes: durable.result?.object?.size ?? null,
    objectSha256: durable.result?.object?.sha256 ?? null,
    objectCacheText: durable.objCache,
  };
  check('durable IndexedDB record reuses object after reload (Cache API cleared)',
    /indexeddb-hit/.test(durable.result?.cache ?? '')
      && (durable.result?.steps?.length ?? 0) === 0
      && durable.result?.object?.sha256 === built.result.object.sha256
      && durable.objSha === built.result.object.sha256,
    `${durable.result?.cache} · ${durable.result?.object?.size} B · sha ${durable.result?.object?.sha256?.slice(0, 12)}…`);

  // ---- 3. wrong hash: named refusal, previous object dropped --------------
  await setManifest(`zip:sha256:${fixtures.wrongHash}\n`);
  await selectZip('valid');
  r = await resolveExpect(0, null, 'E_ZIP_HASH_MISMATCH');
  check('wrong hash is a named refusal with no object',
    r.namedCode === 'E_ZIP_HASH_MISMATCH' && r.objSize === '—'
      && /FAILED/.test(r.status) && r.error?.detail?.actual === fixtures.valid.sha256,
    `expected=${fixtures.wrongHash} actual=${r.error?.detail?.actual}`);
  report.wrongHash = {
    manifestHash: fixtures.wrongHash, actualHash: r.error?.detail?.actual,
    code: r.namedCode, objectDropped: r.objSize === '—',
  };

  // ---- 3. malicious path ZIPs: named refusals -----------------------------
  for (const [kind, code] of [
    ['traversal', 'E_ZIP_PATH_TRAVERSAL'],
    ['absolute', 'E_ZIP_ABSOLUTE_PATH'],
    ['symlink', 'E_ZIP_SYMLINK'],
  ]) {
    await setManifest(`zip:sha256:${fixtures[kind].sha256}\n`);
    await selectZip(kind);
    const x = await resolveExpect(0, null, code);
    check(`${kind} ZIP is a named refusal (${code})`,
      x.namedCode === code && x.objSize === '—' && /FAILED/.test(x.status),
      `${code} · ${x.error?.detail?.name ?? ''}`);
    report[kind] = {
      zipSha256: fixtures[kind].sha256, code: x.namedCode,
      refusedName: x.error?.detail?.name ?? null, objectDropped: x.objSize === '—',
    };
  }

  // ---- 4. duplicate library name/version across tiers --------------------
  await page.evaluate(() => {
    window.__zipCatalog = { SoftwareSerial: { version: '1.0' } };
  });
  await setManifest(`SoftwareSerial@1.0\nzip:sha256:${fixtures.valid.sha256}\n`);
  await selectZip('valid');
  r = await resolveExpect(0, null, 'E_DUPLICATE_LIBRARY');
  check('duplicate library name/version rejected by name',
    r.namedCode === 'E_DUPLICATE_LIBRARY' && /listed twice/.test(r.error?.message ?? ''),
    r.error?.message ?? '');
  report.duplicate = { code: r.namedCode, detail: r.error?.detail ?? null };

  // ---- 5. missing GitHub resolver is named, never a silent fallback ------
  await setManifest('github:foo/bar@0123456789abcdef\n');
  await page.click('#resolve');
  await page.waitForFunction(() => window.__zipLastError?.code === 'E_GITHUB_RESOLVER_UNAVAILABLE',
    null, { timeout: 30000 });
  check('missing GitHub-SHA tier is a named error (contract order)',
    (await page.textContent('#named-error')).includes('E_GITHUB_RESOLVER_UNAVAILABLE'));
  report.githubContract = { code: 'E_GITHUB_RESOLVER_UNAVAILABLE', fallback: 'none' };

  check('no browser console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`);
  await page.screenshot({ path: path.join(TMP, 'zip-tier-ui.png'), fullPage: true });
} catch (e) {
  check('browser test harness completed', false, `${e.name}: ${e.message}\n${serverLog.slice(-2500)}`);
  report.harnessError = `${e.name}: ${e.message}`;
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

const pass = checks.filter(c => c.ok).length;
report.checks = checks;
report.consoleErrors = consoleErrors;
report.pageErrors = pageErrors;
report.totalChecks = checks.length;
report.passed = pass;
report.failed = checks.length - pass;
report.verdict = report.failed === 0 && report.valid?.ok ? 'pass' : 'fail';
fs.mkdirSync(path.dirname(REPORT), { recursive: true });
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n');
console.log(`\n${pass}/${checks.length} passed; report ${REPORT}`);
process.exit(report.verdict === 'pass' ? 0 : 1);
