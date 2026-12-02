#!/usr/bin/env node
// Capture REAL browser artifacts through the UI at http://127.0.0.1:8791/.
//
// Read-only use of main/web and main/eval. Writes only into this worktree.
// The captured steps[] include the EXACT argv the worker ran; the local
// reference builder reuses/derives that argv and compares the hashes.
//
//   node eval/host-reference/capture-browser.mjs --board=f1
//   node eval/host-reference/capture-browser.mjs --board=f411
//   node eval/host-reference/capture-browser.mjs --board=avr-uno
//   node eval/host-reference/capture-browser.mjs                 # all three
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from '/home/danish1075/Pictures/wasm-compiler/web/node_modules/playwright-core/index.mjs';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'capture');
const BASE = process.env.OPENHW_WEB_URL || 'http://127.0.0.1:8791/';
const CHROME = '/usr/bin/google-chrome';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BOARDS = {
  'f1': {
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
    example: 'stm32-f1',
    family: 'stm32',
  },
  'f411': {
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    example: 'stm32-canary',
    family: 'stm32',
  },
  'avr-uno': {
    fqbn: 'arduino:avr:uno',
    example: null,
    family: 'avr',
    // The exact source of the pre-existing browser-candidate artifact.
    sourceFile: path.join(MAIN, 'eval/adapters-avr/browser-candidate/sketch.ino'),
  },
};

async function waitHealth() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(new URL('api/health', BASE));
      const j = await r.json();
      if (r.ok && j.ok) return j;
    } catch { /* server still starting */ }
    await sleep(500);
  }
  throw new Error(`dev server not healthy at ${BASE} (start: cd main && node web/dev-server.mjs --port 8791)`);
}

async function captureOne(browser, board, cfg) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [], consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => (window.__fullBoards?.length || 0) > 0, null, { timeout: 90000 });
    await page.selectOption('#fqbn', cfg.fqbn);
    await page.waitForFunction(() => window.__fullSelectedFqbn === document.getElementById('fqbn').value,
      null, { timeout: 30000 });
    if (cfg.example) await page.selectOption('#example', cfg.example);
    if (cfg.sourceFile) await page.fill('#source', fs.readFileSync(cfg.sourceFile, 'utf8'));

    const source = await page.inputValue('#source');
    const before = await page.evaluate(() => window.__fullBuildCount || 0);
    await page.click('#build-firmware');
    let result;
    for (let i = 0; i < 2400; i++) {
      const st = await page.evaluate(() => ({
        n: window.__fullBuildCount || 0,
        busy: document.getElementById('build-firmware').disabled,
        result: window.__fullLastResult,
      }));
      if (st.n > before && !st.busy && st.result) { result = st.result; break; }
      await sleep(250);
    }
    if (!result) throw new Error(`${board}: browser build did not finish (pageErrors=${pageErrors.join('|')})`);
    if (!result.ok || !result.artifact?.bytes) {
      throw new Error(`${board}: browser build failed: ${JSON.stringify(result.error ?? result).slice(0, 1200)}`);
    }

    const data = await page.evaluate(() => {
      const enc = (buf) => {
        const bytes = new Uint8Array(buf);
        let bin = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        return btoa(bin);
      };
      const r = window.__fullLastResult;
      return {
        artifact: {
          name: r.artifact.name, size: r.artifact.size, sha256: r.artifact.sha256,
          magic: r.artifact.magic, machine: r.artifact.machine,
          b64: enc(r.artifact.bytes),
        },
        packaged: r.packaged ? {
          kind: r.packaged.kind, name: r.packaged.name, size: r.packaged.size,
          sha256: r.packaged.sha256, baseAddress: r.packaged.baseAddress ?? null,
          b64: enc(r.packaged.bytes),
        } : null,
        steps: (r.steps ?? []).map((s) => ({
          name: s.name, tool: s.tool, exit: s.exit, trapped: s.trapped, thrown: s.thrown ?? null,
          bytes: s.bytes ?? null, sha256: s.sha256 ?? null,
          argv: (s.tool === 'clang' || s.tool === 'ld.lld') ? s.argv : undefined,
          stderr: s.stderr ?? '',
        })),
        packs: (r.packs ?? []).map((p) => ({
          name: p.name, key: p.key ?? null, url: p.url ?? null, path: p.path ?? null,
          bytes: p.compressedBytes ?? p.bytes ?? null, sha256: p.sha256 ?? null,
          flagsHash: p.flagsHash ?? null, files: p.files ?? null,
        })),
        planSteps: r.planSteps ?? [],
        cache: r.cache ?? null,
        tabs: window.__fullTabs ?? null,
        preprocessedSource: window.__fullPreprocessed?.source ?? null,
        options: window.__fullCfgOptions ?? null,
      };
    });

    const elf = Buffer.from(data.artifact.b64, 'base64');
    const packaged = data.packaged ? Buffer.from(data.packaged.b64, 'base64') : null;
    const elfSha = sha(elf);
    if (elfSha !== data.artifact.sha256) {
      throw new Error(`${board}: downloaded ELF sha ${elfSha} != UI-reported ${data.artifact.sha256}`);
    }
    if (data.packaged && sha(packaged) !== data.packaged.sha256) {
      throw new Error(`${board}: packaged sha mismatch`);
    }
    const sourceSha = sha(Buffer.from(source, 'utf8'));
    const capture = {
      schema: 1,
      generatedAt: new Date().toISOString(),
      board, fqbn: cfg.fqbn, family: cfg.family, example: cfg.example,
      sourcePath: cfg.sourceFile ? path.relative(MAIN, cfg.sourceFile) : null,
      sourceSha256: sourceSha,
      source,
      tabs: data.tabs,
      preprocessedSource: data.preprocessedSource,
      options: data.options,
      artifact: { ...data.artifact, b64: undefined, measuredSha256: elfSha, measuredBytes: elf.length },
      packaged: data.packaged ? { ...data.packaged, b64: undefined, measuredSha256: sha(packaged), measuredBytes: packaged.length } : null,
      steps: data.steps,
      packs: data.packs,
      planSteps: data.planSteps,
      cache: data.cache,
      pageErrors, consoleErrors,
      provenance: `REAL browser UI at ${BASE}: #fqbn=${cfg.fqbn}, #build-firmware; ELF captured from worker result.bytes`,
      honesty: 'Compile artifact only. No L1/L2/L3 verdict, no engine run, no ready flag.',
    };
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, `${board}.elf`), elf);
    fs.writeFileSync(path.join(OUT, `${board}.json`), JSON.stringify(capture, null, 2) + '\n');
    if (packaged && data.packaged) {
      const ext = data.packaged.kind === 'hex' ? 'hex' : 'bin';
      fs.writeFileSync(path.join(OUT, `${board}.${ext}`), packaged);
    }
    console.log(JSON.stringify({
      board, elfSha, elfBytes: elf.length,
      packaged: data.packaged ? { kind: data.packaged.kind, sha256: sha(packaged), bytes: packaged.length } : null,
      steps: data.steps.map((s) => ({ name: s.name, tool: s.tool, exit: s.exit })),
      packs: data.packs.map((p) => p.name),
      preprocessedSha256: data.preprocessedSource ? sha(Buffer.from(data.preprocessedSource, 'utf8')) : null,
      pageErrors, consoleErrors,
    }, null, 2));
    return capture;
  } finally {
    await context.close();
  }
}

const arg = process.argv.find((a) => a.startsWith('--board='))?.slice('--board='.length);
const wanted = arg ? [arg] : Object.keys(BOARDS);
for (const b of wanted) {
  if (!BOARDS[b]) throw new Error(`unknown board ${b}; choose ${Object.keys(BOARDS).join(', ')}`);
}
const health = await waitHealth();
console.log('server health:', health.ok === true);
const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
try {
  for (const board of wanted) await captureOne(browser, board, BOARDS[board]);
} finally {
  await browser.close();
}
