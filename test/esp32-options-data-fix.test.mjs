#!/usr/bin/env node
// Deterministic regression test for the three ESP32 board-option DATA bugs:
//   1. 81 PartitionScheme values marked harvested with no partition blob
//   2. AVR tokens (-DARDUINO_AVR_*, -DF_CPU=16000000L, crtatmega*.o, avr5.xn)
//      harvested from unrelated AVR plans and appended to ESP32 argv
//   3. CPUFreq=40 injected the default 240 MHz F_CPU define
//
// Static phase (no browser): data is checked against the INSTALLED esp32 core's
// real boards.txt / platform.txt, and the source builder is re-run in a temp
// directory and compared with the committed ESP32 data.
//
// Live phase (default; --static-only skips it): every harvested, non-default
// ESP32 option is actually built in the pinned browser UI; every unharvested,
// non-informational option must raise a named E_NO_HARVESTED_PLAN refusal before
// a build. Each case uses a distinct sketch comment so cached results cannot
// stand in for a real compile.
//
//   node test/esp32-options-data-fix.test.mjs [--static-only]
// Evidence: test/esp32-options-data-fix-report.json
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// In this worktree the audited UI is byte-pinned in pinned-web/; on main the
// same files live in web/. OPTIONS_WEB overrides either for CI.
const WEB = process.env.OPTIONS_WEB
  ? path.resolve(process.env.OPTIONS_WEB)
  : path.join(ROOT, fs.existsSync(path.join(ROOT, 'pinned-web')) ? 'pinned-web' : 'web');
const DATA = path.join(WEB, 'board-options.json');
const BUILDER = path.join(WEB, 'build-board-options.mjs');
const BOARDS_TXT = '/home/danish1075/.arduino15/packages/esp32/hardware/esp32/3.3.10/boards.txt';
const PLATFORM_TXT = '/home/danish1075/.arduino15/packages/esp32/hardware/esp32/3.3.10/platform.txt';
const CHROME = '/usr/bin/google-chrome';
const REPORT = path.join(ROOT, 'test', 'esp32-options-data-fix-report.json');
const BOARDS = ['esp32:esp32:esp32', 'esp32:esp32:esp32c3', 'esp32:esp32:esp32s3', 'esp32:esp32:esp32c6'];
const AVR = /-DARDUINO_AVR_|-DF_CPU=16000000L\b|atmega|\bavr5\.xn|crtatmega|libatmega/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const cases = [];
function check(id, category, ok, detail, data = {}) {
  cases.push({ id, category, ok: !!ok, detail: String(detail), ...data });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id} — ${String(detail).slice(0, 170)}`);
  return !!ok;
}
const fileSha = (f) => sha(fs.readFileSync(f));
const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const boardsTxt = fs.readFileSync(BOARDS_TXT, 'utf8');
const platformTxt = fs.readFileSync(PLATFORM_TXT, 'utf8');
const spec = (fqbn) => data.boards.find((b) => b.fqbn === fqbn);
const tokensOf = (o) => (o.planInputs ?? []).map((p) => p.token);
const defaultsFor = (fqbn) => Object.fromEntries(spec(fqbn).menus.filter((m) => m.available)
  .map((m) => [m.id, m.options.find((o) => o.default)?.value ?? m.options[0]?.value]));

// ---- static phase ----------------------------------------------------------
check('data:boards-txt-sha', 'provenance', boardsTxt.includes('esp32.menu.CPUFreq.40.build.f_cpu=40000000L'),
  `boards.txt sha256=${fileSha(BOARDS_TXT)}`);
check('data:platform-txt-rules', 'provenance',
  platformTxt.includes('-DF_CPU={build.f_cpu}') && platformTxt.includes('-DCORE_DEBUG_LEVEL={build.code_debug}')
  && platformTxt.includes('{build.defines}'), `platform.txt sha256=${fileSha(PLATFORM_TXT)}`);

let avrCount = 0, partRefused = 0, cpu40 = 0, debugTokens = 0, harvested = 0;
for (const fqbn of BOARDS) {
  const s = spec(fqbn);
  check(`data:${fqbn}:exists`, 'data', !!s && s.family === 'esp32', String(!!s));
  if (!s) continue;
  for (const menu of s.menus) {
    if (!menu.available) continue;
    for (const opt of menu.options) {
      const bad = tokensOf(opt).filter((t) => AVR.test(t));
      avrCount += bad.length;
      check(`data:${fqbn}:${menu.id}=${opt.value}:no-avr`, 'flag-integrity', bad.length === 0,
        bad.length ? `AVR tokens: ${bad.join(' ')}` : 'clean');
      if (opt.harvested) harvested++;
      if (menu.id === 'PartitionScheme' && !opt.default) {
        const partitions = opt.properties['build.partitions'];
        const named = opt.harvested === false && typeof opt.reason === 'string'
          && opt.reason.includes(partitions || 'custom') && /no harvested partition blob/.test(opt.reason);
        if (named) partRefused++;
        check(`data:${fqbn}:PartitionScheme=${opt.value}:refusal`, 'partition', named,
          opt.reason ?? `harvested=${opt.harvested}, reason missing`);
      }
      if (menu.id === 'CPUFreq' && opt.value === '40') {
        const line = boardsTxt.split(/\r?\n/).find((l) => l.startsWith(`${s.boardKey}.menu.CPUFreq.40.build.f_cpu=`));
        const want = line ? `-DF_CPU=${line.split('=').pop()}` : null;
        const got = tokensOf(opt);
        const ok = want === '-DF_CPU=40000000L' && got.length === 1 && got[0] === want;
        if (ok) cpu40++;
        check(`data:${fqbn}:CPUFreq=40:token`, 'flag-integrity', ok,
          `boards.txt ${line ?? 'missing'} -> ${got.join(' ') || 'none'}`);
      }
      if (menu.id === 'DebugLevel') {
        const v = opt.properties['build.code_debug'];
        const want = `-DCORE_DEBUG_LEVEL=${v}`;
        const ok = tokensOf(opt).length === 1 && tokensOf(opt)[0] === want;
        if (ok) debugTokens++;
        check(`data:${fqbn}:DebugLevel=${opt.value}:token`, 'flag-integrity', ok,
          `${tokensOf(opt).join(' ') || 'none'} (want ${want})`);
      }
    }
  }
}
check('data:no-avr-tokens-total', 'flag-integrity', avrCount === 0, `${avrCount} AVR tokens across ESP32 data`);
check('data:partition-refusals', 'partition', partRefused === 81, `${partRefused} named refusals (want 81)`);
check('data:cpu40-all-boards', 'flag-integrity', cpu40 === 4, `${cpu40}/4 boards use -DF_CPU=40000000L`);
check('data:debug-tokens', 'flag-integrity', debugTokens === 24, `${debugTokens}/24 DebugLevel values have boards.txt tokens`);

// Regenerate in a temp dir and compare the four ESP32 board objects byte-for-byte.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'board-options-verify-'));
let regenOk = false, regenDetail = '';
try {
  fs.copyFileSync(BUILDER, path.join(tmp, path.basename(BUILDER)));
  const p = spawn(process.execPath, [path.join(tmp, path.basename(BUILDER))], { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  p.stderr.on('data', (d) => { err += d.toString(); });
  const code = await new Promise((res) => p.on('exit', res));
  if (code !== 0) throw new Error(`builder exit ${code}: ${err.slice(-300)}`);
  const regen = JSON.parse(fs.readFileSync(path.join(tmp, 'board-options.json'), 'utf8'));
  regenOk = BOARDS.every((fqbn) => JSON.stringify(spec(fqbn)) === JSON.stringify(regen.boards.find((b) => b.fqbn === fqbn)));
  regenDetail = regenOk ? 'all 4 ESP32 board objects identical' : 'ESP32 data differs from rebuilt data';
} catch (e) {
  regenDetail = `${e.name}: ${e.message}`;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
check('data:builder-reproduces', 'provenance', regenOk, regenDetail);

// ---- live phase ------------------------------------------------------------
const LIVE = !process.argv.includes('--static-only');
let server, browser, context, page;
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
if (LIVE) {
  const PORT = Number(process.env.TEST_PORT || await freePort());
  const BASE = `http://127.0.0.1:${PORT}/`;
  server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)],
    { cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d.toString(); });
  server.stderr.on('data', (d) => { serverLog += d.toString(); });
  let ready = false;
  for (let i = 0; i < 240 && !ready; i++) {
    try { ready = (await fetch(BASE + 'api/health')).ok; } catch { /* wait */ }
    if (!ready) await sleep(250);
  }
  check('live:server', 'setup', ready, ready ? BASE : `server failed: ${serverLog.slice(-400)}`);
  if (ready) {
    browser = await chromium.launch({ executablePath: CHROME, headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    page = await context.newPage();
    page.on('pageerror', (e) => check(`live:pageerror:${e.message.slice(0, 40)}`, 'setup', false, e.message));
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__fullBoards?.length === 14
      && typeof window.__fullSetTabs === 'function', null, { timeout: 60000 });
    check('live:ui-ready', 'setup', true, 'full UI globals present');

    const setOption = async (menu, value) => {
      await page.selectOption(`#board-options select[data-menu="${menu}"]`, value);
      await page.waitForFunction(([m, v]) => window.__fullOptions?.[m] === v, [menu, value], { timeout: 10000 });
    };
    const setOptions = async (desired) => {
      const current = await page.evaluate(() => ({ ...(window.__fullOptions ?? {}) }));
      for (const [m, v] of Object.entries(desired)) if (current[m] !== v) await setOption(m, v);
    };
    const hideNamed = () => page.evaluate(() => {
      const b = document.getElementById('named-error');
      b.hidden = true; delete b.dataset.code; b.textContent = '';
    });
    const runBuild = async () => {
      const before = await page.evaluate(() => ({ n: window.__fullBuildCount || 0, a: window.__buildCount || 0 }));
      await page.click('#build-firmware');
      for (let i = 0; i < 1000; i++) {
        const s = await page.evaluate(() => ({
          n: window.__fullBuildCount || 0, a: window.__buildCount || 0,
          busy: document.getElementById('build-firmware').disabled, r: window.__fullLastResult,
        }));
        if ((s.n > before.n || s.a > before.a) && !s.busy && s.r) return s.r;
        await sleep(150);
      }
      throw new Error('build timeout');
    };
    // A distinct source per case defeats the session/IndexedDB result cache:
    // a cached artifact can never be mistaken for a real compile of this case.
    const setSketch = async (tag) => {
      await page.selectOption('#example', 'custom');
      await page.evaluate((src) => window.__fullSetTabs([{ name: 'main.ino', source: src }]),
        `// case:${tag}\n#include <Arduino.h>\nvoid setup() {}\nvoid loop() {}\n`);
    };

    for (const fqbn of BOARDS) {
      await page.selectOption('#fqbn', fqbn);
      await page.waitForFunction((f) => window.__fullSelectedFqbn === f && !!window.__fullOptions, fqbn, { timeout: 30000 });
      const s = spec(fqbn);
      const defaults = defaultsFor(fqbn);
      for (const menu of s.menus.filter((m) => m.available && !m.informational)) {
        for (const opt of menu.options.filter((o) => !o.default)) {
          const id = `live:${fqbn}:${menu.id}=${opt.value}`;
          try {
            await setSketch(id);
            await setOptions(defaults);
            await hideNamed();
            await setOption(menu.id, opt.value);
            const r = await runBuild();
            const args = (r.steps ?? []).flatMap((st) => st.argv ?? []);
            const bad = args.filter((a) => AVR.test(a));
            const named = await page.evaluate(() => {
              const b = document.getElementById('named-error');
              return { code: b.dataset.code ?? null, hidden: b.hidden, text: b.textContent };
            });
            if (opt.harvested) {
              const ok = r.ok === true && !!r.artifact && (bad.length === 0) && named.hidden;
              check(id, 'harvested-build', ok,
                ok ? `built; ${r.artifact?.sha256?.slice(0, 12)}; ${(r.steps ?? []).length} steps`
                  : `ok=${r.ok} artifact=${!!r.artifact} avr=${bad.join(' ')} named=${named.code}:${named.text.slice(0, 80)}`,
                { fqbn, menu: menu.id, value: opt.value, tokens: tokensOf(opt), cpuTokens: [...new Set(args.filter((a) => /^-DF_CPU=/.test(a)))],
                  avrTokens: bad, named, error: r.error?.message ?? null });
              if (menu.id === 'DebugLevel' && ['warn', 'info', 'debug', 'verbose'].includes(opt.value)) {
                const linked = (r.steps ?? []).some((st) => /ld\.lld/.test(st.name) && st.exit === 0) && r.ok === true;
                check(`${id}:link`, 'debuglevel-link', linked,
                  linked ? 'ld.lld exit 0' : `steps=${(r.steps ?? []).map((st) => `${st.name}:${st.exit}`).join(' | ')}`);
              }
              if (menu.id === 'CPUFreq' && opt.value === '40') {
                // The harvested base plan still carries the default F_CPU define;
                // the selected boards.txt token is appended AFTER it, so the
                // effective value is the last one (clang/gcc command-line rule).
                const fcpu = args.filter((a) => /^-DF_CPU=/.test(a));
                const ok40 = tokensOf(opt).includes('-DF_CPU=40000000L')
                  && fcpu.at(-1) === '-DF_CPU=40000000L';
                check(`${id}:boards-txt`, 'flag-integrity', ok40,
                  ok40 ? `effective F_CPU=${fcpu.at(-1)} after ${fcpu.length} defines` : `argv F_CPU: ${fcpu.join(' ')}`);
              }
            } else {
              const ok = r.ok === false && named.code === 'E_NO_HARVESTED_PLAN' && !named.hidden
                && /no harvested plan inputs/.test(named.text) && !r.artifact && !r.merged;
              check(id, 'named-refusal', ok,
                ok ? `refused: ${named.text.slice(0, 90)}` : `ok=${r.ok} named=${named.code}:${named.text.slice(0, 80)} named.hidden=${named.hidden}`,
                { fqbn, menu: menu.id, value: opt.value, reason: opt.reason ?? null, named });
            }
          } catch (e) {
            check(id, opt.harvested ? 'harvested-build' : 'named-refusal', false, `harness: ${e.name}: ${e.message}`);
          }
        }
      }
    }
  }
}

if (browser) await browser.close().catch(() => {});
if (server) server.kill('SIGTERM');

const pass = cases.filter((c) => c.ok).length;
const fail = cases.length - pass;
const report = {
  schema: 1,
  startedAt: new Date().toISOString(),
  mode: LIVE ? 'static+live' : 'static-only',
  hashes: {
    boardOptionsJson: fileSha(DATA),
    buildBoardOptionsMjs: fileSha(BUILDER),
    esp32BoardsTxt: fileSha(BOARDS_TXT),
    esp32PlatformTxt: fileSha(PLATFORM_TXT),
  },
  totals: { pass, fail, total: cases.length, harvestedOptionsInData: harvested },
  cases,
};
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n');
console.log(`TOTAL ${pass}/${cases.length} pass, ${fail} fail; report=${path.relative(ROOT, REPORT)}`);
assert.equal(fail, 0, `${fail} checks failed`);
