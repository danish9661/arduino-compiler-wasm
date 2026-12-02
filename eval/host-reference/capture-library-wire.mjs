#!/usr/bin/env node
// Capture a REAL browser build of a library-using sketch (Wire) for the
// same-toolchain hash test. Writes only eval/host-reference/capture/*.json.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../web/node_modules/playwright-core/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = 'http://127.0.0.1:8791/';
const SRC = '#include <Wire.h>\nvoid setup() { Wire.begin(); }\nvoid loop() { delay(100); }\n';
const OUT = path.join(HERE, 'capture/avr-uno-wire.json');

const b = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await b.newPage();
await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
await page.selectOption('#fqbn', 'arduino:avr:uno');
await page.waitForFunction(() => window.__fullLibraryRows?.length === 100, null, { timeout: 30000 });
const rows = page.locator('[data-testid="lib-row"][data-status="packed"]');
const n = await rows.count();
let selected = false;
for (let i = 0; i < n; i++) {
  const text = (await rows.nth(i).innerText()).split('\n')[0];
  if (text.startsWith('5. Wire@')) { await rows.nth(i).locator('input').check(); selected = true; break; }
}
if (!selected) throw new Error('Wire library row not selectable');
await page.fill('#source', SRC);
const before = await page.evaluate(() => window.__fullBuildCount || 0);
await page.click('#build-firmware');
await page.waitForFunction((x) => (window.__fullBuildCount || 0) > x, before, { timeout: 180000 });
const data = await page.evaluate(() => {
  const enc = (buf) => {
    const bytes = new Uint8Array(buf); let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const r = window.__fullLastResult;
  return {
    source: document.getElementById('source').value,
    preprocessedSource: window.__fullPreprocessed?.source ?? null,
    tabs: window.__fullTabs ?? null,
    options: window.__fullCfgOptions ?? null,
    artifact: { name: r.artifact.name, size: r.artifact.size, sha256: r.artifact.sha256, magic: r.artifact.magic, machine: r.artifact.machine, b64: enc(r.artifact.bytes) },
    packaged: r.packaged ? { kind: r.packaged.kind, name: r.packaged.name, size: r.packaged.size, sha256: r.packaged.sha256, baseAddress: r.packaged.baseAddress ?? null, b64: enc(r.packaged.bytes) } : null,
    steps: (r.steps ?? []).map((s) => ({ name: s.name, tool: s.tool, exit: s.exit, trapped: s.trapped, thrown: s.thrown ?? null, bytes: s.bytes ?? null, sha256: s.sha256 ?? null, argv: (s.tool === 'clang' || s.tool === 'ld.lld') ? s.argv : undefined, stderr: s.stderr ?? '' })),
    packs: (r.packs ?? []).map((p) => ({ name: p.name, key: p.key ?? null, url: p.url ?? null, path: p.path ?? null, bytes: p.compressedBytes ?? p.bytes ?? null, sha256: p.sha256 ?? null, flagsHash: p.flagsHash ?? null, files: p.files ?? null })),
    planSteps: r.planSteps ?? [], cache: r.cache ?? null,
  };
});
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const elf = Buffer.from(data.artifact.b64, 'base64');
if (sha(elf) !== data.artifact.sha256) throw new Error('downloaded ELF sha != UI-reported');
const cap = {
  schema: 1, generatedAt: new Date().toISOString(), board: 'avr-uno',
  fqbn: 'arduino:avr:uno', family: 'avr', example: null, sourcePath: null,
  sourceSha256: sha(Buffer.from(data.source)), source: data.source,
  tabs: data.tabs, preprocessedSource: data.preprocessedSource, options: data.options,
  artifact: { ...data.artifact, b64: undefined, measuredSha256: sha(elf), measuredBytes: elf.length },
  packaged: data.packaged ? { ...data.packaged, b64: undefined, measuredSha256: sha(Buffer.from(data.packaged.b64, 'base64')) } : null,
  steps: data.steps, packs: data.packs, planSteps: data.planSteps, cache: data.cache,
  pageErrors: [], consoleErrors: [],
  provenance: `REAL browser UI at ${BASE}, library Wire selected; ELF bytes from worker result`,
  honesty: 'Compile artifact only. No L1/L2/L3 verdict, no ready flag.',
};
fs.writeFileSync(OUT, JSON.stringify(cap, null, 2) + '\n');
console.log('captured', OUT, 'elf', cap.artifact.sha256, 'packaged', cap.packaged?.sha256);
await b.close();
