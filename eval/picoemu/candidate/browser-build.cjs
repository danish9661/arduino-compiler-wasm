// Drive the REAL browser UI at http://127.0.0.1:8791/ with playwright-core
// from read-only main/web/node_modules. Downloads are the app's own artifacts.
// No edits to main/web/upstream, no network beyond localhost, no tokens.
const { chromium } = require('/home/danish1075/Pictures/wasm-compiler/web/node_modules/playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const HERE = __dirname;
const URL = 'http://127.0.0.1:8791/';
const CHROME = '/usr/bin/google-chrome';
const SOURCE = `// Browser-built L2 canary: real fixture needle, repeated over Serial.
void setup() {
  Serial.begin(115200);
}

void loop() {
  Serial.println("PICOSWEEP_TICK");
  delay(100);
}
`;
const BOARDS = [
  { key: 'pico', fqbn: 'rp2040:rp2040:rpipico' },
  { key: 'pico2', fqbn: 'rp2040:rp2040:rpipico2' },
];
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Array.isArray(window.__fullBoards) && window.__fullBoards.length > 0, null, { timeout: 60000 });

  const report = { url: URL, source: SOURCE, boards: {}, errors };
  for (const board of BOARDS) {
    await page.selectOption('#fqbn', board.fqbn);
    await page.waitForTimeout(200);
    await page.fill('#source', SOURCE);

    const before = await page.evaluate(() => window.__buildCount || 0);
    await page.click('#build-firmware');
    await page.waitForFunction((n) => (window.__buildCount || 0) > n, before, { timeout: 180000 });
    const r = await page.evaluate(() => {
      const r = window.__lastResult || {};
      return {
        ok: !!r.ok, error: r.error?.message || null, totalMs: r.totalMs,
        artifact: r.artifact && {
          name: r.artifact.name, size: r.artifact.size,
          sha256: r.artifact.sha256, magic: r.artifact.magic, machine: r.artifact.machine,
        },
        packaged: r.packaged && { name: r.packaged.name, size: r.packaged.size, sha256: r.packaged.sha256 },
        steps: (r.steps || []).map((s) => ({ name: s.name, exit: s.exit, fatal: !!s.fatal, stderr: s.stderr || '' })),
      };
    });
    if (!r.ok || !r.artifact?.sha256) throw new Error(`${board.fqbn} build failed: ${r.error} ${JSON.stringify(r.steps.filter(s => s.fatal))}`);

    const dir = path.join(HERE, board.key);
    fs.mkdirSync(dir, { recursive: true });
    const [elfDownload] = await Promise.all([page.waitForEvent('download'), page.click('#download-elf')]);
    const elfPath = path.join(dir, elfDownload.suggestedFilename());
    await elfDownload.saveAs(elfPath);
    const localSha = sha(elfPath);
    if (localSha !== r.artifact.sha256) throw new Error(`${board.fqbn}: downloaded ELF sha ${localSha} != UI sha ${r.artifact.sha256}`);

    let firmwarePath = null;
    if (await page.locator('#download-firmware').isEnabled()) {
      const [fwDownload] = await Promise.all([page.waitForEvent('download'), page.click('#download-firmware')]);
      firmwarePath = path.join(dir, fwDownload.suggestedFilename());
      await fwDownload.saveAs(firmwarePath);
    }
    fs.writeFileSync(path.join(dir, 'browser-build.json'), JSON.stringify({
      fqbn: board.fqbn, ...r, elfPath, elfSha256: localSha, firmwarePath,
      firmwareSha256: firmwarePath ? sha(firmwarePath) : null,
      sourceSha256: crypto.createHash('sha256').update(SOURCE).digest('hex'),
    }, null, 2) + '\n');
    report.boards[board.key] = {
      fqbn: board.fqbn, elfPath, elfSha256: localSha, elfSize: r.artifact.size,
      machine: r.artifact.machine, firmwarePath, firmwareSha256: firmwarePath ? sha(firmwarePath) : null,
      totalMs: r.totalMs,
    };
    console.log(`${board.key}: ${r.artifact.name} ${r.artifact.size} B sha=${localSha} machine=${r.artifact.machine}`);
  }
  fs.writeFileSync(path.join(HERE, 'browser-build-report.json'), JSON.stringify(report, null, 2) + '\n');
  if (errors.length) console.error('browser errors:', errors);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
