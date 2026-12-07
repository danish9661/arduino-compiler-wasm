#!/usr/bin/env node
// Playwright test for pure-JS post-link packaging (HEX / BIN / UF2).
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const CHROME = '/usr/bin/google-chrome';
const REPORT = path.join(WEB, 'ELF-PACKAGE-REPORT.json');
const freePort = () => new Promise((r, j) => {
  const s = net.createServer(); s.on('error', j);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
async function build(page, fqbn, example, edit = null) {
  await page.selectOption('#fqbn', fqbn);
  await page.waitForFunction(
    (f) => window.__fullSelectedFqbn === f && (window.__fullLibraryRows?.length ?? 0) > 0,
    fqbn, { timeout: 60000 });
  await page.selectOption('#example', example);
  if (edit) await page.fill('#source', edit);
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  for (let i = 0; i < 1200; i++) {
    const s = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      result: window.__fullLastResult,
    }));
    if (s.n > before && !s.busy && s.result) return s.result;
    await sleep(200);
  }
  throw new Error('build timeout');
}
const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)],
  { cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
let browser, page;
const consoleErrors = [], pageErrors = [];
try {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) break; } catch { /* wait */ }
    await sleep(250);
  }
  browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE);
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 60000 });

  const avr = await build(page, 'arduino:avr:uno', 'avr-big');
  check('AVR build produces real Intel HEX bytes + sha256',
    avr.ok && avr.packaged?.kind === 'hex' && avr.packaged?.bytes
    && /^[0-9a-f]{64}$/.test(avr.packaged.sha256),
    `${avr.packaged?.name} · ${avr.packaged?.size} B · ${avr.packaged?.sha256?.slice(0, 12)}…`);
  const hexInfo = await page.evaluate(() => {
    const b = window.__fullLastResult.packaged.bytes;
    const t = new TextDecoder().decode(new Uint8Array(b));
    return { chars: t.length, lines: t.split('\n').length, first: t.slice(0, 20), eof: t.includes(':00000001FF') };
  });
  check('HEX has linear address records and EOF',
    hexInfo.first.startsWith(':') && hexInfo.eof && hexInfo.lines > 5,
    `${hexInfo.chars} chars / ${hexInfo.lines} lines / first=${hexInfo.first}`);
  // `.data` has a RAM VMA (0x800100…) and a flash LMA. The HEX must carry
  // its bytes at the LMA; skipping RAM-addressed sections drops every
  // initialized global and string literal from the firmware.
  const avrData = await page.evaluate(async () => {
    const mod = await import('/elf-package.js');
    const elf = mod.parseELF(new Uint8Array(window.__fullLastResult.artifact.bytes));
    const SHT_NOBITS = 8;
    const ram = elf.sections.filter((s) => s.type !== SHT_NOBITS && s.size > 0
      && s.addr >= 0x800000 && s.addr < 0x810000);
    if (!ram.length) return { found: false };
    const secs = mod.flashSections(elf, { ramBase: 0x800000, flashBase: 0 });
    const missing = ram.filter((s) => !secs.some((x) => x.bytes.length === s.size
      && x.address < 0x800000
      && x.bytes.every((v, i) => v === elf.bytes[s.offset + i])));
    return { found: true, sections: ram.length, missing: missing.length, vma: ram[0].addr };
  });
  check('AVR RAM-addressed .data is emitted at its flash LMA',
    avrData.found && avrData.missing === 0,
    `ram sections=${avrData.sections} missing=${avrData.missing} first vma=0x${avrData.vma?.toString(16)}`);
  check('no wasm llvm-objcopy step in packaged build',
    !(avr.steps ?? []).some((s) => s.tool === 'llvm-objcopy'),
    (avr.steps ?? []).map((s) => s.name).join(' | '));

  const rp = await build(page, 'rp2040:rp2040:rpipico', 'rp2040-blink');
  check('RP2040 build produces UF2 with family id 0xe48bff56',
    rp.ok && rp.packaged?.kind === 'uf2' && rp.packaged?.blocks > 0,
    `${rp.packaged?.name} · ${rp.packaged?.size} B · ${rp.packaged?.blocks} blocks`);
  const uf2Info = await page.evaluate(() => {
    const b = window.__fullLastResult.packaged.bytes;
    const u = new Uint8Array(b);
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    const blocks = Math.floor(u.byteLength / 512);
    const endings = [];
    const addresses = [];
    for (let i = 0; i < blocks; i++) {
      endings.push(dv.getUint32(i * 512 + 508, true));
      addresses.push(dv.getUint32(i * 512 + 12, true));
    }
    return {
      magic: dv.getUint32(0, true), magic2: dv.getUint32(4, true),
      family: dv.getUint32(28, true), blocks,
      endingsOk: endings.every((e) => e === 0x0ab16f30),
      monotonic: addresses.every((a, i) => i === 0 || a > addresses[i - 1]),
    };
  });
  check('UF2 magic + family + per-block end magic + monotonic addresses',
    uf2Info.magic === 0x0a324655 && uf2Info.magic2 === 0x9e5d5157
    && uf2Info.family === 0xe48bff56 && uf2Info.endingsOk && uf2Info.monotonic,
    `block0 family=0x${uf2Info.family.toString(16)} blocks=${uf2Info.blocks} endings=${uf2Info.endingsOk} monotonic=${uf2Info.monotonic}`);
  const stm = await build(page, 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', 'stm32-f1');
  check('STM32 build produces section-scoped binary',
    stm.ok && stm.packaged?.kind === 'bin' && stm.packaged?.size > 1000,
    `${stm.packaged?.name} · ${stm.packaged?.size} B @ 0x${stm.packaged?.baseAddress?.toString(16)}`);
  check('packaged step advertises its own sha256 and ms',
    (stm.steps ?? []).some((s) => /js packager/.test(s.name) && /^[0-9a-f]{64}$/.test(s.sha256 ?? '')),
    (stm.steps ?? []).filter((s) => /js packager/.test(s.name)).map((s) => `${s.ms}ms`).join(','));

  const failed = await build(page, 'arduino:avr:uno', 'avr-big', 'this is not valid C++;\n');
  check('failed build drops firmware AND packaged artifacts',
    !failed.ok && !failed.artifact && !failed.packaged, failed.error?.message ?? 'failed');
  check('no console/page errors', consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`);
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${e.stack}\n${log.slice(-1200)}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}
const pass = checks.filter((c) => c.ok).length;
const rows = checks.map((c) => `| ${c.ok ? 'PASS' : 'FAIL'} | ${c.name} | ${c.detail.replace(/\|/g, '\\|')} |`).join('\n');
fs.writeFileSync(REPORT, JSON.stringify({ schema: 1, pass, failed: checks.length - pass, checks,
  honesty: 'Compile artifacts only. No engine run, no L2, no ready claim.' }, null, 2) + '\n');
console.log(`\n${pass}/${checks.length} passed; report ${REPORT}`);
process.exit(checks.length === pass ? 0 : 1);
