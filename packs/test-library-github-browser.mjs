#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// REAL browser test (Playwright + /usr/bin/google-chrome). The local server is
// TEST-ONLY static file serving: no runtime compile server, no auth, no proxy.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, '..');
const REPORT = path.join(HERE, 'github-tier-browser-report.json');
const { chromium } = await import(pathToFileURL(`${HOME_DIR}/Pictures/wasm-worktrees/web/node_modules/playwright-core/index.mjs`).href);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.ts': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8' };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  const file = path.join(WORKTREE, rel === '/' ? 'test/github-tier-browser.html' : rel);
  if (!file.startsWith(WORKTREE + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, bytes) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(bytes);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

let result;
try {
  await page.goto(`${origin}/test/github-tier-browser.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ready === true, { timeout: 20000 });
  result = await page.evaluate(async () => await window.run());
} finally {
  await browser.close();
  server.close();
}

const r = result || { error: 'no result' };
// Chrome does not expose Access-Control-Allow-Origin to JS (not a safelisted
// response header); curl and Chrome's own CORS console messages do show it.
const corsConsole = consoleErrors.filter((s) => /blocked by CORS policy/.test(s));
// Expected: the two CORS probes and the deliberate 404 missing-SHA case.
const unexpectedConsole = consoleErrors.filter((s) => !/blocked by CORS policy/.test(s)
  && !/Failed to load resource: net::ERR_FAILED/.test(s)
  && !/Failed to load resource: the server responded with a status of 404/.test(s));
const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok, detail: detail || '' }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };
check('raw.githubusercontent.com fetch succeeds from browser (CORS)',
  r.probes?.raw?.ok === true && r.probes.raw.status === 200 && r.probes.raw.bytes === 363,
  JSON.stringify(r.probes?.raw));
check('API tarball endpoint blocked by CORS after redirect to codeload',
  r.probes?.apiTarball?.ok === false && corsConsole.some((s) => s.includes('redirected from') && s.includes('codeload.github.com')),
  JSON.stringify(r.probes?.apiTarball));
check('codeload.github.com blocked by CORS from app origin',
  r.probes?.codeload?.ok === false && corsConsole.some((s) => s.includes('render.githubusercontent.com')),
  JSON.stringify(r.probes?.codeload));
check('api.github.com ref/tree endpoints CORS-enabled',
  r.probes?.apiCommit?.ok === true && r.probes.apiCommit.status === 200
  && r.probes?.apiTree?.ok === true && r.probes.apiTree.status === 200,
  JSON.stringify({ commit: r.probes?.apiCommit?.status, tree: r.probes?.apiTree?.status }));
check('real pinned library resolved in browser', !!r.resolution && !r.resolution.error,
  r.resolution?.error ? r.resolution.message : JSON.stringify(r.resolution?.order));
check('depends BFS resolved GFX + BusIO from pins',
  r.resolution?.order?.join(',') === 'Adafruit SSD1306,Adafruit GFX Library,Adafruit BusIO',
  JSON.stringify(r.resolution?.order));
check('browser recomputed tree sha256 equals published', !!r.resolution?.libraries?.length
  && r.resolution.libraries.every((l) => l.treeSha256 === l.treeSha256Expected));
check('all runtime fetches were raw + HTTP 200', r.resolution?.allRuntimeFetchesRaw200 === true,
  `${r.resolution?.fetchLogCount} requests`);
check('missing commit produces named HTTP 404 browser error',
  r.failure?.code === 'GITHUB_HTTP' && /HTTP 404/.test(r.failure.message || ''), JSON.stringify(r.failure));
check('no unexpected console errors', unexpectedConsole.length === 0, unexpectedConsole.join(' | ').slice(0, 300));

const failed = checks.filter((c) => !c.ok).length;
const report = {
  schema: 1, module: 'src/compile/library-github.ts', browser: r.browser,
  origin, executablePath: '/usr/bin/google-chrome',
  generatedAt: new Date().toISOString(),
  cases: checks.length, passed: checks.length - failed, failed,
  verdict: failed ? 'fail' : 'pass',
  endpoints: r.probes, resolution: r.resolution, failureCase: r.failure,
  consoleErrors, corsConsoleEvidence: corsConsole, unexpectedConsole,
  acaoNote: 'Access-Control-Allow-Origin is not a CORS-safelisted response header, so JavaScript sees null even when the server sends it. curl measured `*` on raw/api.github.com and `https://render.githubusercontent.com` on codeload; Chrome blocked codeload with the exact reason recorded in corsConsoleEvidence.',
  checks,
  note: 'Browser-only resolver; static test server only. No L2 claim, no ready flag.',
};
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n');
console.log(`\n${report.passed}/${report.cases} passed; wrote packs/github-tier-browser-report.json`);
process.exit(failed ? 1 : 0);
