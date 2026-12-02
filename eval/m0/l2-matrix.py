#!/usr/bin/env python3
"""Real L2 harness passes for every board with an offline runner.

For each board: one bounded-output canary sketch is compiled BOTH by
arduino-cli (reference) and by the real browser UI (candidate); the app's own
artifact is downloaded, and `node eval/run.mjs` is given both artifacts. A
verdict of `pass` requires real captured serial/telemetry/needles and identical
normalized serial between reference and candidate.

No frontend repo, no hardware, no token, no fabricated evidence, no L3/ready.
"""
import hashlib, os, pathlib, shutil, subprocess, sys, json
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
BASE = os.environ.get('L2_BASE', 'http://127.0.0.1:8791/')
WORK = pathlib.Path(os.environ.get('L2_WORK', '/tmp/opencode/l2-matrix'))
CLI = '/home/danish1075/bin/arduino-cli'

def sha256_file(p):
    h = hashlib.sha256()
    with open(p, 'rb') as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()

BOARDS = [
    dict(label='uno', fqbn='arduino:avr:uno', family='avr', needle='AVR-M0-CANARY', dl='elf'),
    dict(label='pico', fqbn='rp2040:rp2040:rpipico', family='rp2040', needle='PICOSWEEP_TICK', dl='elf'),
    dict(label='pico2', fqbn='rp2040:rp2040:rpipico2', family='rp2040', needle='PICOSWEEP_TICK', dl='elf'),
    dict(label='c3', fqbn='esp32:esp32:esp32c3', family='esp32', needle='M0_ESP32_CANARY', dl='merged'),
    dict(label='c6', fqbn='esp32:esp32:esp32c6', family='esp32', needle='M0_ESP32_CANARY', dl='merged'),
    # Real stm32f1-emu core with UART + ADC inject; F1ADC_VAL: is a seeded
    # needle. F411 stays blocked (no faithful offline engine for exact FQBN).
    dict(label='bluepill', fqbn='STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
         family='stm32', needle='F1ADC_VAL:', dl='elf', sketch='adc'),
]

def sketch(needle, family, sketch_name='blink'):
    # The ADC canary comes from the shared corpus so the harness-side reference
    # build and the browser build compile exactly the same source bytes.
    corpus = ROOT / 'eval' / 'corpus' / sketch_name / f'{sketch_name}.ino'
    if corpus.exists():
        return corpus.read_text()
    # ESP32 esp-emu exits on the first needle; one print keeps both runs
    # deterministic. Other families use a bounded 20-line transcript.
    times = 1 if family == 'esp32' else 20
    return f'''void setup() {{
  Serial.begin(115200);
  for (int i = 0; i < {times}; i++) {{
    Serial.println("{needle}");
    delay(10);
  }}
}}
void loop() {{}}
'''

def run(cmd, **kw):
    return subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=kw.get('timeout', 600), **{k:v for k,v in kw.items() if k!='timeout'})

only = set(filter(None, os.environ.get('L2_BOARDS', '').split(',')))
selected = [b for b in BOARDS if not only or b['label'] in only]
if only and len(selected) != len(only):
    raise SystemExit(f'L2_BOARDS has unknown labels: {only - {b["label"] for b in selected}}')

results = []
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    for b in selected:
        d = WORK / b['label']
        if d.exists(): shutil.rmtree(d)
        d.mkdir(parents=True)
        src = d / 'sketch'
        src.mkdir()
        (src / 'sketch.ino').write_text(sketch(b['needle'], b['family'], b.get('sketch', 'blink')))
        ref_build = d / 'build'
        r = run([CLI, 'compile', '-b', b['fqbn'], '--build-path', str(ref_build), str(src)])
        ref_elf = next(ref_build.glob('*.elf'), None)
        if r.returncode != 0 or not ref_elf:
            results.append((b['label'], 'reference build failed', (r.stdout + r.stderr)[-300:]))
            continue
        if b['family'] == 'esp32':
            ref_art = next(ref_build.glob('*.merged.bin'), None) or ref_elf
        else:
            ref_art = ref_elf

        page = browser.new_page()
        page.goto(BASE, wait_until='networkidle', timeout=60000)
        page.select_option('#fqbn', b['fqbn'])
        page.wait_for_timeout(700)
        page.fill('#source', sketch(b['needle'], b['family'], b.get('sketch', 'blink')))
        page.click('#build-firmware')
        page.wait_for_function('() => (window.__fullBuildCount||0) > 0', timeout=180000)
        status = page.locator('#status').inner_text()
        button = '#download-merged' if b['dl'] == 'merged' else '#download-elf'
        # picoemu selects its loader by file extension: .elf must stay .elf.
        cand = d / ('candidate.elf' if b['dl'] == 'elf' else 'candidate.bin')
        with page.expect_download(timeout=60000) as di:
            page.click(button)
        di.value.save_as(str(cand))
        page.close()

        env = dict(os.environ,
                   OPENHW_REFERENCE_ARTIFACT=str(ref_art),
                   OPENHW_CANDIDATE_ARTIFACT=str(cand))
        report_path = ROOT / 'eval/report' / b['family'] / (b['label'] + '.json')
        # Invalidate last run's verdict BEFORE invoking the harness. A harness
        # that crashes, is killed, or exits without writing can never leave a
        # stale report that this run mistakes for its own verdict.
        report_path.unlink(missing_ok=True)
        try:
            h = run(['node', 'eval/run.mjs', '--family', b['family'], '--board', b['label'],
                     '--sketch', b.get('sketch', 'blink'), '--mode', 'browser',
                     '--work', str(d / 'harness')], env=env)
            if h.returncode not in (0, 2):
                raise RuntimeError(f'harness exit {h.returncode}: ' + (h.stdout + h.stderr)[-200:])
            if not report_path.exists():
                raise RuntimeError('harness wrote no report')
            report = json.loads(report_path.read_text())
            # The report must describe the EXACT artifacts executed this run.
            ref_sha, cand_sha = sha256_file(ref_art), sha256_file(cand)
            got_ref = (report.get('reference') or {}).get('sha256')
            got_cand = (report.get('candidate') or {}).get('sha256')
            if got_ref != ref_sha:
                raise RuntimeError(f'stale report: reference sha {got_ref} != executed {ref_sha}')
            if got_cand != cand_sha:
                raise RuntimeError(f'stale report: candidate sha {got_cand} != executed {cand_sha}')
        except Exception as e:
            results.append((b['label'], 'harness error', str(e)[:200]))
            print(b['label'], 'harness error', str(e)[:200])
            continue
        results.append((b['label'], status[:50], report.get('verdict', 'no-report'),
                        (report.get('deltas') or {}).get('needles'),
                        (report.get('deltas') or {}).get('serialMatch')))
        print(b['label'], 'status', status[:50], 'verdict', report.get('verdict'),
              'needles', (report.get('deltas') or {}).get('needles'),
              'serialMatch', (report.get('deltas') or {}).get('serialMatch'))
    browser.close()

out = ROOT / ('eval/m0/l2-matrix-' + '-'.join(sorted(only)) + '.json' if only else 'eval/m0/l2-matrix.json')
out.write_text(json.dumps(results, indent=2) + '\n')
print(f'wrote {out.relative_to(ROOT)}')
