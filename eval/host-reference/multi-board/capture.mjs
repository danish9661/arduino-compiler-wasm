#!/usr/bin/env node
// Capture REAL browser builds of a two-library (SPI + Wire) sketch on five
// boards via the live full-UI at http://127.0.0.1:8791/.
// Writes only under this worktree; main/ is read-only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from '/home/danish1075/Pictures/wasm-compiler/web/node_modules/playwright-core/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.OPENHW_WEB_URL || 'http://127.0.0.1:8791/';
const CHROME = '/usr/bin/google-chrome';
const OUT = path.join(HERE, 'capture');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const SRC = [
  '#include <SPI.h>',
  '#include <Wire.h>',
  'void setup() {',
  '  SPI.begin();',
  '  Wire.begin();',
  '}',
  'void loop() {',
  '  delay(100);',
  '}',
  '',
].join('\n');

const REGISTRY = JSON.parse(fs.readFileSync('/home/danish1075/Pictures/wasm-compiler/data/fqbns.json', 'utf8'));
const BOARDS = {
  pico: { fqbn: 'rp2040:rp2040:rpipico', family: 'rp2040' },
  pico2: { fqbn: 'rp2040:rp2040:rpipico2', family: 'rp2040' },
  esp32c3: { fqbn: 'esp32:esp32:esp32c3', family: 'esp32' },
  esp32c6: { fqbn: 'esp32:esp32:esp32c6', family: 'esp32' },
  f1: { fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', family: 'stm32' },
};

async function waitHealth() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(new URL('api/health', BASE));
      const j = await r.json();
      if (r.ok && j.ok) return j;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`dev server not healthy at ${BASE}`);
}

async function captureOne(browser, board, cfg) {
  const reg = REGISTRY.fqbns.find((b) => b.fqbn === cfg.fqbn);
  const manifestPath = reg.libraryManifest;
  const counts = JSON.parse(fs.readFileSync(path.join('/home/danish1075/Pictures/wasm-compiler', manifestPath), 'utf8')).counts;
  const context = await browser.newContext({ viewport: { width: 1360, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [], consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => (window.__fullBoards?.length || 0) > 0, null, { timeout: 90000 });
    await page.selectOption('#fqbn', cfg.fqbn);
    // renderLibraries() runs only after selectedLibs was loaded from IndexedDB,
    // so the lib-count text is the completion signal for the board switch.
    await page.waitForFunction(({ fqbn, manifestPath, packed }) =>
      window.__fullSelectedFqbn === fqbn && document.getElementById('fqbn').value === fqbn
      && window.__fullLibraryManifestPath === manifestPath
      && window.__fullSelectedLibs instanceof Set
      && document.getElementById('lib-count').textContent.includes(`packed ${packed}`),
    { fqbn: cfg.fqbn, manifestPath, packed: counts.packed }, { timeout: 60000 });

    // Real library rows from the board's 100-row manifest; never inject a pack.
    const selected = [];
    for (const prefix of ['4. SPI@', '5. Wire@']) {
      const row = page.locator('[data-testid="lib-row"][data-status="packed"]')
        .filter({ hasText: prefix }).first();
      if (await row.count() !== 1) throw new Error(`${board}: library row ${prefix} not found/packed`);
      const key = await row.locator('input').getAttribute('data-key');
      await row.locator('input').check();
      selected.push(key);
    }
    await page.waitForFunction((keys) => keys.every((k) => window.__fullSelectedLibs?.has(k)),
      selected, { timeout: 30000 });
    if ((await page.evaluate(() => [...window.__fullSelectedLibs])).length !== 2) {
      throw new Error(`${board}: stale library selection from IndexedDB`);
    }

    await page.fill('#source', SRC);
    const source = await page.inputValue('#source');
    const before = await page.evaluate(() => window.__fullBuildCount || 0);
    await page.click('#build-firmware');
    let result;
    for (let i = 0; i < 3600; i++) {
      const st = await page.evaluate(() => ({
        n: window.__fullBuildCount || 0,
        busy: document.getElementById('build-firmware').disabled,
        result: window.__fullLastResult,
      }));
      if (st.n > before && !st.busy && st.result) { result = st.result; break; }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!result) throw new Error(`${board}: browser build did not finish; ${pageErrors.join('|')}`);
    if (!result.ok || !result.artifact?.bytes) {
      throw new Error(`${board}: browser build failed: ${JSON.stringify(result.error ?? result).slice(0, 1600)}`);
    }
    if (result.cache?.reused) throw new Error(`${board}: build was a cached reuse, not a real compile`);

    const data = await page.evaluate(() => {
      const enc = (buf) => {
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        return btoa(bin);
      };
      const r = window.__fullLastResult;
      return {
        artifact: {
          name: r.artifact.name, size: r.artifact.size, sha256: r.artifact.sha256,
          magic: r.artifact.magic, machine: r.artifact.machine, b64: enc(r.artifact.bytes),
        },
        packaged: r.packaged ? {
          kind: r.packaged.kind, name: r.packaged.name, size: r.packaged.size,
          sha256: r.packaged.sha256, baseAddress: r.packaged.baseAddress ?? null,
          b64: enc(r.packaged.bytes),
        } : null,
        merged: r.merged ? {
          name: r.merged.name, size: r.merged.size, sha256: r.merged.sha256,
          appBinSha256: r.merged.appBinSha256, appBinBytes: r.merged.appBinBytes,
          flashMode: r.merged.flashMode, flashSize: r.merged.flashSize,
          flashFreq: r.merged.flashFreq, partitionScheme: r.merged.partitionScheme,
          placed: r.merged.placed, b64: enc(r.merged.bytes),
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
        tabs: window.__fullTabs ?? null,
        preprocessedSource: window.__fullPreprocessed?.source ?? null,
        options: window.__fullCfgOptions ?? null,
        cache: r.cache ?? null,
        libraries: r.libraries ?? null,
      };
    });

    const elf = Buffer.from(data.artifact.b64, 'base64');
    if (sha(elf) !== data.artifact.sha256) throw new Error(`${board}: ELF hash mismatch`);
    const pkg = data.packaged ? Buffer.from(data.packaged.b64, 'base64') : null;
    if (pkg && sha(pkg) !== data.packaged.sha256) throw new Error(`${board}: packaged hash mismatch`);
    const merged = data.merged ? Buffer.from(data.merged.b64, 'base64') : null;
    if (merged && sha(merged) !== data.merged.sha256) throw new Error(`${board}: merged hash mismatch`);

    const capture = {
      schema: 1,
      generatedAt: new Date().toISOString(),
      board, fqbn: cfg.fqbn, family: cfg.family,
      libraries: selected,
      sourceSha256: sha(Buffer.from(source, 'utf8')), source,
      tabs: data.tabs, preprocessedSource: data.preprocessedSource, options: data.options,
      artifact: { ...data.artifact, b64: undefined, measuredSha256: sha(elf), measuredBytes: elf.length },
      packaged: data.packaged ? { ...data.packaged, b64: undefined, measuredSha256: sha(pkg), measuredBytes: pkg.length } : null,
      merged: data.merged ? { ...data.merged, b64: undefined, measuredSha256: sha(merged), measuredBytes: merged.length } : null,
      steps: data.steps, packs: data.packs,
      cache: data.cache, resultLibraries: data.libraries,
      pageErrors, consoleErrors,
      provenance: `REAL browser UI at ${BASE}: #fqbn=${cfg.fqbn}, library rows ${selected.join(', ')}, #build-firmware; bytes from worker result`,
      honesty: 'Compile artifact only. No L1/L2/L3 verdict, no engine run, no ready flag.',
    };
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, `${board}-spi-wire.json`), JSON.stringify(capture, null, 2) + '\n');
    fs.writeFileSync(path.join(OUT, `${board}-spi-wire.elf`), elf);
    if (pkg) fs.writeFileSync(path.join(OUT, `${board}-spi-wire.${data.packaged.kind === 'hex' ? 'hex' : 'bin'}`), pkg);
    if (merged) fs.writeFileSync(path.join(OUT, `${board}-spi-wire-merged.bin`), merged);
    console.log(JSON.stringify({
      board, elf: { sha256: sha(elf), bytes: elf.length },
      packaged: data.packaged ? { kind: data.packaged.kind, sha256: sha(pkg), bytes: pkg.length } : null,
      merged: data.merged ? { sha256: sha(merged), bytes: merged.length, appBin: data.merged.appBinSha256 } : null,
      selected, packs: data.packs.map((p) => p.name),
      steps: data.steps.map((s) => ({ name: s.name, tool: s.tool, exit: s.exit })),
      pageErrors, consoleErrors,
    }, null, 2));
    return capture;
  } finally {
    await context.close();
  }
}

const arg = process.argv.find((a) => a.startsWith('--board='))?.slice('--board='.length);
const wanted = arg ? [arg] : Object.keys(BOARDS);
for (const b of wanted) if (!BOARDS[b]) throw new Error(`unknown board ${b}`);
await waitHealth();
const browser = await chromium.launch({ executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  for (const board of wanted) await captureOne(browser, board, BOARDS[board]);
} finally {
  await browser.close();
}
