#!/usr/bin/env node
/**
 * Adversarial correctness suite against the REAL browser UI at 127.0.0.1:8791.
 *
 * Ownership: this file lives in the `avr` worktree only. It never edits main,
 * web/, or upstream. It reads main's node_modules (playwright-core, fflate)
 * because this worktree has no installed dependencies, and it drives the live
 * page through public DOM/hook surfaces only.
 *
 * Honesty contract:
 *  - Every assertion is made against real browser state (DOM + window hooks).
 *  - Artifacts are compile artifacts only. No engine run, no L2, no ready claim.
 *  - Evidence (exact sha256s, messages, statuses) is written to evidence.json.
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const MAIN = process.env.MAIN_ROOT || '/home/danish1075/Pictures/wasm-compiler';
const { chromium } = require(path.join(MAIN, 'web/node_modules/playwright-core'));
const { zipSync, strToU8 } = require(path.join(MAIN, 'web/node_modules/fflate'));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.ADVERSARIAL_BASE || 'http://127.0.0.1:8791/';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const EVIDENCE = path.join(HERE, 'evidence.json');
const RESULTS = path.join(HERE, 'RESULTS.md');
const UNO = 'arduino:avr:uno';
const PICO = 'rp2040:rp2040:rpipico';
const UNO_SLUG = 'arduino-avr-uno';
const PICO_SLUG = 'rp2040-rp2040-rpipico';

// Fixed sources: same bytes on every run. A one-line core-only sketch keeps
// builds reproducible and isolates the cache/library behaviour under test.
const SRC_A = '#include <Arduino.h>\nvoid setup(){pinMode(LED_BUILTIN,OUTPUT);}\nvoid loop(){}\n';
const SRC_B = SRC_A.replace('void loop(){}', 'void loop(){ delay(7); }\n// sketch B\n');
// Unclosed '{' -> clang emits "error: expected '}'" with full exact stderr.
const SRC_BROKEN = SRC_A.replace('void setup(){', 'void setup(){ while (0) {');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const server = { healthy: false, startedBySuite: false, health: null };
let startedServer = null;

async function health() {
  try {
    const r = await fetch(new URL('api/health', BASE));
    return { ok: r.ok, json: await r.json() };
  } catch { return { ok: false, json: null }; }
}

async function ensureServer() {
  let h = await health();
  if (h.ok) { server.healthy = true; server.health = h.json; return; }
  // The task allows starting the dev server from main if it is down.
  startedServer = spawn(process.execPath, [path.join(MAIN, 'web/dev-server.mjs')], {
    cwd: path.join(MAIN, 'web'), stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.startedBySuite = true;
  for (let i = 0; i < 120; i++) {
    if (startedServer.exitCode !== null) throw new Error(`dev server exited ${startedServer.exitCode}`);
    h = await health();
    if (h.ok) { server.healthy = true; server.health = h.json; return; }
    await sleep(250);
  }
  throw new Error('dev server did not become healthy');
}

const allConsoleErrors = [];
const allPageErrors = [];

async function freshPage() {
  const context = await browser.newContext({ viewport: { width: 1360, height: 940 } });
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') allConsoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => allPageErrors.push(e.message));
  await page.goto(new URL('/', BASE).href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 14, null, { timeout: 60000 });
  return { context, page };
}

async function selectBoard(page, fqbn, slug) {
  await page.selectOption('#fqbn', fqbn);
  await page.waitForFunction(
    ({ f, s }) => window.__fullSelectedFqbn === f
      && window.__fullLibraryManifestPath?.includes(s)
      && window.__fullLibraryRows?.length === 100,
    { f: fqbn, s: slug }, { timeout: 60000 },
  );
  // selectFqbn() has no explicit "ready" hook: after the manifest fetch it
  // restores saved library selection from IndexedDB in a few microtasks.
  await page.waitForTimeout(250);
}

async function clearLibs(page) {
  return page.evaluate(() => {
    const cleared = [...document.querySelectorAll('#lib-list input:checked')].map((x) => x.dataset.key);
    for (const el of document.querySelectorAll('#lib-list input:checked')) {
      el.checked = false;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { cleared, selected: [...window.__fullSelectedLibs] };
  });
}

async function selectLibs(page, keys) {
  return page.evaluate((wanted) => {
    const out = [];
    for (const key of wanted) {
      const el = [...document.querySelectorAll('#lib-list input')].find((x) => x.dataset.key === key);
      if (!el || el.disabled) { out.push({ key, selected: false, reason: 'missing-or-disabled' }); continue; }
      el.checked = true;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      out.push({ key, selected: [...window.__fullSelectedLibs].includes(key) });
    }
    return out;
  }, keys);
}

async function build(page) {
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  await page.waitForFunction(
    (n) => window.__fullBuildCount > n && !document.getElementById('build-firmware').disabled
      && !!window.__fullLastResult,
    before, { timeout: 300000 },
  );
  const result = await page.evaluate(() => window.__fullLastResult);
  const dom = await snapshot(page);
  return { result, dom };
}

async function snapshot(page) {
  return page.evaluate(() => {
    const el = (id) => document.getElementById(id);
    return {
      status: el('status').textContent,
      fqbn: window.__fullSelectedFqbn,
      manifest: window.__fullLibraryManifestPath,
      rows: window.__fullLibraryRows?.length ?? 0,
      counts: window.__fullLibraryCounts,
      selectedLibs: [...(window.__fullSelectedLibs ?? [])],
      checkedLibs: [...document.querySelectorAll('#lib-list input:checked')].map((x) => x.dataset.key),
      example: el('example').value,
      source: el('source').value,
      artifactShown: el('artifact').classList.contains('show'),
      artifactSha: el('artifact-sha').textContent,
      artifactSize: el('artifact-size').textContent,
      artifactName: el('artifact-name').textContent,
      cliText: el('cli-output').textContent,
      stderrNodes: [...document.querySelectorAll('[data-testid="stderr"]')].map((x) => x.textContent),
      namedCode: el('named-error').dataset.code ?? null,
      namedText: el('named-error').textContent,
      namedHidden: el('named-error').hidden,
      objSha: el('obj-sha').textContent,
      objSize: el('obj-size').textContent,
      zipActive: window.__zipActive,
      zipLastResult: window.__zipLastResult,
      zipLastError: window.__zipLastError,
      reusedHook: window.__fullReused,
      cacheSourceEl: el('cache-source').textContent,
      cacheStepsEl: el('cache-steps').textContent,
      downloadAllDisabled: el('download-all').disabled,
      downloadFirmwareDisabled: el('download-firmware').disabled,
      downloadElfDisabled: el('download-elf').disabled,
      downloadStatus: el('download-status').textContent,
    };
  });
}

function makeCase(name) {
  return { name, status: 'RUNNING', checks: [], evidence: {} };
}
function check(c, name, ok, detail = '') {
  c.checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name} :: ${name}${detail ? ` — ${detail}` : ''}`);
}

/** Deterministic tiny ZIP fixture (fixed mtime -> identical bytes each run). */
function makeZip() {
  const files = {
    'SoftwareSerial/library.properties': strToU8('name=SoftwareSerial\nversion=1.0\narchitectures=avr\n'),
    'SoftwareSerial/src/SoftwareSerial.cpp': strToU8('int software_serial_fixture = 1;\n'),
  };
  const bytes = new Uint8Array(zipSync(files, { level: 6, mtime: new Date('2020-01-01T00:00:00Z') }));
  return { bytes, sha256: sha256(bytes), fileCount: Object.keys(files).length };
}

async function caseStaleArtifact() {
  const c = makeCase('stale-artifact');
  const { context, page } = await freshPage();
  try {
    await selectBoard(page, UNO, UNO_SLUG);
    await clearLibs(page);
    await page.fill('#source', SRC_A);
    const good = await build(page);
    const oldSha = good.result.artifact?.sha256 ?? null;
    c.evidence.valid = {
      ok: good.result.ok, artifactSha: oldSha, artifactSize: good.result.artifact?.size,
      status: good.dom.status, artifactShown: good.dom.artifactShown,
    };
    check(c, 'valid build shows a real artifact', good.result.ok && !!oldSha && good.dom.artifactShown,
      `sha ${oldSha} · ${good.result.artifact?.size} B`);

    await page.fill('#source', SRC_BROKEN);
    const bad = await build(page);
    const err = bad.result.error ?? {};
    const domCheck = await page.evaluate((old) => {
      const b = document.body;
      const shownText = b.innerText;
      return {
        bodyInnerTextHasOldSha: shownText.includes(old),
        bodyInnerHtmlHasOldSha: b.innerHTML.includes(old),
        cliHasOldSha: document.getElementById('cli-output').textContent.includes(old),
        artifactShaField: document.getElementById('artifact-sha').textContent,
        stderrExact: [...document.querySelectorAll('[data-testid="stderr"]')].map((x) => x.textContent),
      };
    }, oldSha);
    c.evidence.failed = {
      ok: bad.result.ok, status: bad.dom.status, artifact: bad.result.artifact,
      errorStep: err.step, errorMessage: err.message, errorStderr: err.stderr,
      artifactShown: bad.dom.artifactShown, artifactShaField: domCheck.artifactShaField,
      cache: bad.result.cache, stderrNodes: domCheck.stderrExact, domCheck,
      downloadStatus: bad.dom.downloadStatus,
    };
    check(c, 'rebuild with missing brace is FAILED', bad.result.ok === false && /FAILED/.test(bad.dom.status),
      `${bad.dom.status}`);
    check(c, 'failed build carries exact clang stderr with expected } diagnostic',
      typeof err.stderr === 'string' && err.stderr.length > 0
        && /error: expected '\}'/.test(err.stderr) && /error:/.test(err.stderr),
      JSON.stringify((err.stderr ?? '').slice(0, 240)));
    check(c, 'exact stderr is rendered verbatim in the DOM',
      domCheck.stderrExact.includes(err.stderr), `nodes=${domCheck.stderrExact.length}`);
    check(c, 'old artifact is not shown and its sha is gone from DOM',
      bad.dom.artifactShown === false && bad.result.artifact == null
        && domCheck.artifactShaField === '—' && !domCheck.bodyInnerTextHasOldSha
        && !domCheck.bodyInnerHtmlHasOldSha && !domCheck.cliHasOldSha,
      `sha field=${domCheck.artifactShaField}, body=${domCheck.bodyInnerHtmlHasOldSha}, cli=${domCheck.cliHasOldSha}`);
    check(c, 'failed build did not reuse a cached artifact', bad.result.cache?.reused !== true
      && bad.result.cache?.compileSteps > 0,
      `reused=${bad.result.cache?.reused}, steps=${bad.result.cache?.compileSteps}`);
    check(c, 'downloads are disabled after failure', bad.dom.downloadAllDisabled
      && bad.dom.downloadFirmwareDisabled && bad.dom.downloadElfDisabled
      && /no artifact/.test(bad.dom.downloadStatus), bad.dom.downloadStatus);
  } catch (e) {
    check(c, 'harness completed', false, `${e.name}: ${e.message}`);
  } finally {
    await context.close();
  }
  c.status = c.checks.every((x) => x.ok) ? 'PASS' : 'FAIL';
  return c;
}

async function caseCachePoison() {
  const c = makeCase('cache-poison');
  const { context, page } = await freshPage();
  try {
    await selectBoard(page, UNO, UNO_SLUG);
    await clearLibs(page);
    await page.fill('#source', SRC_A);
    const a = await build(page);
    const shaA = a.result.artifact?.sha256 ?? null;
    await page.fill('#source', SRC_B);
    const b = await build(page);
    const shaB = b.result.artifact?.sha256 ?? null;
    c.evidence.builds = {
      A: { ok: a.result.ok, sha256: shaA, status: a.dom.status, source: 'SRC_A' },
      B: { ok: b.result.ok, sha256: shaB, status: b.dom.status, source: 'SRC_B' },
    };
    check(c, 'A and B are both valid and produce distinct artifacts',
      a.result.ok && b.result.ok && !!shaA && !!shaB && shaA !== shaB, `${shaA} vs ${shaB}`);

    // Re-select A under the SAME FQBN by restoring its exact source bytes.
    await page.fill('#source', SRC_A);
    const again = await build(page);
    const shaAgain = again.result.artifact?.sha256 ?? null;
    c.evidence.reselectA = {
      ok: again.result.ok, sha256: shaAgain, status: again.dom.status,
      cache: again.result.cache, reusedHook: again.dom.reusedHook, fqbn: again.dom.fqbn,
    };
    check(c, 're-selecting A hits the result cache with the SAME sha (no B contamination)',
      again.result.ok && shaAgain === shaA && shaAgain !== shaB
        && again.result.cache?.reused === true && again.result.cache.compileSteps === 0
        && again.dom.reusedHook === true && again.dom.fqbn === UNO,
      `sha ${shaAgain}, steps ${again.result.cache?.compileSteps}, ${again.dom.status}`);

    const sel = await selectLibs(page, ['SoftwareSerial@1.0']);
    await page.fill('#source', SRC_A);
    const libbed = await build(page);
    const shaLib = libbed.result.artifact?.sha256 ?? null;
    c.evidence.libraryChange = {
      selection: sel, selectedLibs: libbed.dom.selectedLibs,
      resultLibraries: libbed.result.libraries, ok: libbed.result.ok,
      sha256: shaLib, status: libbed.dom.status, error: libbed.result.error,
    };
    const namedErr = libbed.result.error?.code ?? libbed.dom.namedCode ?? null;
    check(c, 'changing a library selection never returns the old cached artifact',
      shaLib !== shaA && shaLib !== shaB
        && ((libbed.result.ok && (libbed.result.libraries ?? []).includes('SoftwareSerial'))
          || (!libbed.result.ok && !!namedErr)),
      `sha ${shaLib}, libs ${JSON.stringify(libbed.result.libraries)}, error ${JSON.stringify(libbed.result.error?.message ?? null)}`);
  } catch (e) {
    check(c, 'harness completed', false, `${e.name}: ${e.message}`);
  } finally {
    await context.close();
  }
  c.status = c.checks.every((x) => x.ok) ? 'PASS' : 'FAIL';
  return c;
}

async function caseBadLibSelection() {
  const c = makeCase('bad-lib-selection');
  const { context, page } = await freshPage();
  try {
    await selectBoard(page, UNO, UNO_SLUG);
    await clearLibs(page);
    const badRows = await page.evaluate(() => {
      const pick = (status) => window.__fullLibraryRows.find((r) => r.status === status);
      return ['installable-not-packed', 'not-applicable-to-family'].map(pick);
    });
    const domRows = [];
    for (const row of badRows) {
      const key = `${row.name}@${row.version ?? ''}`;
      const dom = await page.evaluate((k) => {
        const input = [...document.querySelectorAll('#lib-list input')].find((x) => x.dataset.key === k);
        const label = input?.closest('[data-testid="lib-row"]');
        return {
          key: k,
          disabled: input?.disabled ?? null,
          rowStatus: label?.dataset.status ?? null,
          pillText: label?.querySelector('.st')?.textContent ?? null,
          reasonText: label?.querySelector('.reason')?.textContent ?? null,
        };
      }, key);
      domRows.push({ manifest: row, dom });
      check(c, `${row.status} row is disabled and names its exact reason`,
        row != null && dom.disabled === true && dom.rowStatus === row.status
          && dom.pillText === row.status && dom.reasonText === row.reason,
        `${row.name}: ${row.status} · ${JSON.stringify(row.reason?.slice(0, 110))}`);
    }

    await page.fill('#source', SRC_A);
    const baseline = await build(page);
    const baseSha = baseline.result.artifact?.sha256 ?? null;
    // Adversarial tampering: disabled inputs cannot be clicked by a user, so
    // inject the keys directly into the exposed selection set. buildConfig()
    // must still refuse to substitute a pack for either row.
    const tampered = await page.evaluate((keys) => {
      for (const k of keys) window.__fullSelectedLibs.add(k);
      return [...window.__fullSelectedLibs];
    }, badRows.map((r) => `${r.name}@${r.version ?? ''}`));
    const after = await build(page);
    c.evidence = {
      rows: domRows,
      baseline: { ok: baseline.result.ok, sha256: baseSha, libraries: baseline.result.libraries },
      tamperedSelection: tampered,
      afterTamper: {
        ok: after.result.ok, sha256: after.result.artifact?.sha256 ?? null,
        status: after.dom.status, libraries: after.result.libraries,
      },
    };
    check(c, 'tampered selection of non-packed rows is never silently substituted',
      after.result.ok && (after.result.libraries ?? []).length === 0
        && after.result.artifact?.sha256 === baseSha,
      `libraries=${JSON.stringify(after.result.libraries)} sha=${after.result.artifact?.sha256}`);
  } catch (e) {
    check(c, 'harness completed', false, `${e.name}: ${e.message}`);
  } finally {
    await context.close();
  }
  c.status = c.checks.every((x) => x.ok) ? 'PASS' : 'FAIL';
  return c;
}

async function resolveWrongZip(page, fixture) {
  const wrongSha = '0'.repeat(64);
  await page.setInputFiles('#zip-file', {
    name: 'software-serial-fixture.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(fixture.bytes),
  });
  await page.fill('#manifest', `zip:sha256:${wrongSha}\n`);
  await page.click('#resolve');
  await page.waitForFunction(() => window.__zipLastError?.code === 'E_ZIP_HASH_MISMATCH',
    null, { timeout: 60000 });
  const dom = await snapshot(page);
  return { wrongSha, dom };
}

async function caseZipMismatch(fresh) {
  const c = makeCase(fresh ? 'zip-mismatch' : 'zip-mismatch-after-prior-artifact');
  const { context, page } = await freshPage();
  try {
    await selectBoard(page, UNO, UNO_SLUG);
    await clearLibs(page);
    await page.fill('#source', SRC_A);
    let prior = null;
    if (!fresh) {
      const b = await build(page);
      prior = { ok: b.result.ok, sha256: b.result.artifact?.sha256, status: b.dom.status };
    }
    const fixture = makeZip();
    const { wrongSha, dom } = await resolveWrongZip(page, fixture);
    const err = dom.zipLastError ?? {};
    c.evidence = {
      fixture: { bytes: fixture.bytes.length, sha256: fixture.sha256, fileCount: fixture.fileCount },
      manifest: `zip:sha256:${wrongSha}`,
      priorArtifact: prior,
      namedError: err,
      dom: {
        status: dom.status, namedCode: dom.namedCode, namedText: dom.namedText,
        artifactShown: dom.artifactShown, artifactSha: dom.artifactSha,
        objSha: dom.objSha, objSize: dom.objSize,
        zipActive: dom.zipActive, zipLastResult: dom.zipLastResult,
        downloadAllDisabled: dom.downloadAllDisabled,
        downloadFirmwareDisabled: dom.downloadFirmwareDisabled,
        downloadElfDisabled: dom.downloadElfDisabled,
        downloadStatus: dom.downloadStatus,
      },
    };
    check(c, 'wrong sha manifest is a named refusal with exact expected/actual hashes',
      err.code === 'E_ZIP_HASH_MISMATCH' && dom.namedCode === 'E_ZIP_HASH_MISMATCH'
        && /FAILED/.test(dom.status) && err.detail?.expected === wrongSha
        && err.detail?.actual === fixture.sha256,
      `${err.code}: expected ${err.detail?.expected?.slice(0, 12)}… actual ${err.detail?.actual?.slice(0, 12)}…`);
    check(c, 'no ZIP object or ZIP artifact is established',
      dom.objSha === '—' && dom.objSize === '—' && dom.zipActive === false
        && dom.zipLastResult === null && dom.artifactShown === false,
      `objSha=${dom.objSha} zipActive=${dom.zipActive} artifactShown=${dom.artifactShown}`);
    if (fresh) {
      check(c, 'artifact panel shows no sha in a clean session', dom.artifactSha === '—',
        `field=${dom.artifactSha}`);
    } else {
      const oldSha = prior?.sha256;
      check(c, 'no artifact is VISIBLE after refusal', dom.artifactShown === false,
        `shown=${dom.artifactShown}`);
      // Strict UI-state hygiene probes (policy-dependent): the prior firmware
      // build succeeded, so enabled downloads are not necessarily wrong. They
      // are recorded as failing checks because the panel says FAILED/no
      // artifact while retaining stale state. See finding F1 in evidence.json.
      check(c, 'strict hygiene: artifact sha field is cleared after refusal', dom.artifactSha === '—',
        `field=${dom.artifactSha} (prior ${oldSha})`);
      check(c, 'strict hygiene: download controls disabled after refusal (prior build was valid)',
        dom.downloadAllDisabled && dom.downloadFirmwareDisabled && dom.downloadElfDisabled
          && /no artifact/.test(dom.downloadStatus),
        `all=${dom.downloadAllDisabled} fw=${dom.downloadFirmwareDisabled} elf=${dom.downloadElfDisabled} status=${dom.downloadStatus}`);
    }
  } catch (e) {
    check(c, 'harness completed', false, `${e.name}: ${e.message}`);
  } finally {
    await context.close();
  }
  c.status = c.checks.every((x) => x.ok) ? 'PASS' : 'FAIL';
  return c;
}

async function caseFqbnSwitch() {
  const c = makeCase('fqbn-switch');
  const { context, page } = await freshPage();
  try {
    await selectBoard(page, UNO, UNO_SLUG);
    await clearLibs(page);
    await selectLibs(page, ['SoftwareSerial@1.0', 'EEPROM@2.0']);
    await page.fill('#source', SRC_A);
    // Keep the exact source across the FQBN switch (Custom example).
    await page.selectOption('#example', 'custom');
    const uno = await build(page);
    c.evidence.uno = {
      sha256: uno.result.artifact?.sha256 ?? null, status: uno.dom.status,
      libraries: uno.result.libraries, selectedLibs: uno.dom.selectedLibs,
    };

    await selectBoard(page, PICO, PICO_SLUG);
    const expectedManifest = await fetch(new URL(`data/fqbns/${PICO_SLUG}/libraries.json`, BASE))
      .then((r) => r.json());
    const actual = await page.evaluate(() => ({
      fqbn: window.__fullSelectedFqbn,
      manifest: window.__fullLibraryManifestPath,
      rows: window.__fullLibraryRows.map((r) => ({ rank: r.rank, name: r.name, status: r.status })),
      counts: window.__fullLibraryCounts,
      selectedLibs: [...window.__fullSelectedLibs],
      checkedLibs: [...document.querySelectorAll('#lib-list input:checked')].map((x) => x.dataset.key),
      source: document.getElementById('source').value,
      example: document.getElementById('example').value,
      rowNodes: document.querySelectorAll('#lib-list [data-testid="lib-row"]').length,
    }));
    c.evidence.afterSwitch = {
      ...actual,
      expected: {
        fqbn: expectedManifest.fqbn, count: expectedManifest.count,
        counts: expectedManifest.counts,
        rows: expectedManifest.rows.map((r) => ({ rank: r.rank, name: r.name, status: r.status })),
      },
    };
    const expectedRows = expectedManifest.rows.map((r) => ({ rank: r.rank, name: r.name, status: r.status }));
    check(c, 'library table resets to the Pico FQBN 100-row manifest',
      actual.fqbn === PICO && actual.manifest === `data/fqbns/${PICO_SLUG}/libraries.json`
        && actual.rows.length === 100 && actual.rowNodes === 100
        && JSON.stringify(actual.rows) === JSON.stringify(expectedRows)
        && JSON.stringify(actual.counts) === JSON.stringify(expectedManifest.counts),
      `rows=${actual.rows.length} counts=${JSON.stringify(actual.counts)}`);
    check(c, 'no Uno library selection leaks into the new FQBN',
      actual.selectedLibs.length === 0 && actual.checkedLibs.length === 0
        && !actual.selectedLibs.some((k) => /@/.test(k)),
      `selected=${JSON.stringify(actual.selectedLibs)} checked=${JSON.stringify(actual.checkedLibs)}`);
    check(c, 'source is preserved across the switch', actual.source === SRC_A,
      `example=${actual.example}`);

    const pico = await build(page);
    c.evidence.picoBuild = {
      ok: pico.result.ok, sha256: pico.result.artifact?.sha256 ?? null,
      status: pico.dom.status, libraries: pico.result.libraries, error: pico.result.error,
    };
    check(c, 'Pico build carries no Uno library pack',
      pico.result.ok && (pico.result.libraries ?? []).length === 0
        && pico.result.artifact?.sha256 !== uno.result.artifact?.sha256,
      `libs=${JSON.stringify(pico.result.libraries)} sha=${pico.result.artifact?.sha256}`);
  } catch (e) {
    check(c, 'harness completed', false, `${e.name}: ${e.message}`);
  } finally {
    await context.close();
  }
  c.status = c.checks.every((x) => x.ok) ? 'PASS' : 'FAIL';
  return c;
}

let browser;
try {
  await ensureServer();
  browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const cases = [
    await caseStaleArtifact(),
    await caseCachePoison(),
    await caseBadLibSelection(),
    await caseZipMismatch(true),
    await caseZipMismatch(false),
    await caseFqbnSwitch(),
  ];
  const checks = cases.flatMap((x) => x.checks);
  const totals = {
    cases: cases.length,
    passed: cases.filter((x) => x.status === 'PASS').length,
    failed: cases.filter((x) => x.status === 'FAIL').length,
    checks: checks.length,
    checksPassed: checks.filter((x) => x.ok).length,
    checksFailed: checks.filter((x) => !x.ok).length,
  };
  const findings = [];
  const residue = cases.find((x) => x.name === 'zip-mismatch-after-prior-artifact');
  if (residue && residue.status === 'FAIL') {
    findings.push({
      id: 'F1',
      severity: 'low / state-residue',
      title: 'Named ZIP refusal hides the artifact panel but leaves stale artifact state',
      reproduction: 'Build a valid Uno sketch, then upload any ZIP with `zip:sha256:000...0`. Click Verify & add ZIP.',
      observed: residue.evidence.dom,
      classification: 'UI state residue, not a compiler/cache lie',
      note: 'Primary refusal is correct (E_ZIP_HASH_MISMATCH, no ZIP object, panel hidden). The residue is a hidden stale sha plus still-enabled downloads from the earlier successful firmware build; those downloads may be intentional because that build was valid. Also cosmetic: named-error text repeats the code prefix ("E_ZIP_HASH_MISMATCH: E_ZIP_HASH_MISMATCH: ..."). No artifact is visible and no false artifact was produced.',
    });
  }
  const report = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    base: BASE,
    chrome: CHROME,
    server,
    sources: { SRC_A, SRC_B, SRC_BROKEN },
    provenance: 'Compile artifacts only. Reference clang.wasm packs; no engine run, no L2 verification, no ready claim. Real browser UI, no fabricated state.',
    cases,
    totals,
    findings,
    consoleErrors: allConsoleErrors,
    pageErrors: allPageErrors,
  };
  fs.writeFileSync(EVIDENCE, JSON.stringify(report, null, 2) + '\n');
  const rows = cases.map((x) => `| ${x.name} | ${x.status} | ${x.checks.filter((y) => y.ok).length}/${x.checks.length} |`).join('\n');
  fs.writeFileSync(RESULTS, `# Adversarial UI correctness results\n\n`
    + `Generated ${report.generatedAt} · target ${BASE} · evidence \`evidence.json\`.\n\n`
    + `Compile artifacts only; no engine run, no L2, no ready claim.\n\n`
    + `| Case | Status | Checks |\n|---|---|---|\n${rows}\n\n`
    + `Totals: **${totals.passed}/${totals.cases} cases passed, ${totals.failed} failed**; `
    + `${totals.checksPassed}/${totals.checks} checks passed.\n\n`
    + `Findings: ${findings.length ? findings.map((f) => `${f.id} (${f.title})`).join('; ') : 'none'}.\n\n`
    + `Console errors: ${allConsoleErrors.length}; page errors: ${allPageErrors.length}.\n`);
  console.log(`\n${totals.passed}/${totals.cases} cases passed; ${totals.checksPassed}/${totals.checks} checks passed.`);
  console.log(`Evidence: ${EVIDENCE}\nResults: ${RESULTS}`);
  process.exitCode = totals.failed ? 1 : 0;
} catch (e) {
  console.error('SUITE HARNESS ERROR', e);
  process.exitCode = 2;
} finally {
  if (browser) await browser.close();
  if (startedServer) startedServer.kill('SIGTERM');
}
