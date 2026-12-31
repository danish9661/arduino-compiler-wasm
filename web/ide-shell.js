// Interactive Arduino IDE 2.x workbench shell controller.
// Wires: menubar dropdowns (keyboard + hover switching), activity-bar sidebar
// tabs, bottom console panel tabs, live editor line-number gutter + cursor
// position, and toolbar shortcuts (Ctrl+R Verify, Ctrl+U Upload).

function initMenus() {
  const bar = document.getElementById('ide-menubar');
  if (!bar) return;
  const triggers = [...bar.querySelectorAll('.menu-trigger')];
  let openMenu = null;

  const closeAll = () => {
    for (const t of triggers) {
      t.setAttribute('aria-expanded', 'false');
      const m = t.nextElementSibling;
      if (m) m.hidden = true;
    }
    openMenu = null;
  };

  const openFor = (trigger) => {
    closeAll();
    trigger.setAttribute('aria-expanded', 'true');
    const menu = trigger.nextElementSibling;
    if (menu) menu.hidden = false;
    openMenu = trigger;
  };

  for (const t of triggers) {
    t.addEventListener('click', (e) => {
      e.stopPropagation();
      if (openMenu === t) closeAll();
      else openFor(t);
    });
    t.addEventListener('mouseenter', () => {
      if (openMenu && openMenu !== t) openFor(t);
    });
    t.addEventListener('keydown', (e) => {
      const idx = triggers.indexOf(t);
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = triggers[(idx + 1) % triggers.length];
        next.focus();
        if (openMenu) openFor(next);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = triggers[(idx - 1 + triggers.length) % triggers.length];
        prev.focus();
        if (openMenu) openFor(prev);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        openFor(t);
        t.nextElementSibling?.querySelector('button:not(:disabled)')?.focus();
      } else if (e.key === 'Escape') {
        closeAll();
      }
    });
  }

  bar.addEventListener('keydown', (e) => {
    const popup = e.target.closest('.menu-popup');
    if (!popup) return;
    const items = [...popup.querySelectorAll('button:not(:disabled)')];
    const idx = items.indexOf(e.target);
    if (idx < 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1) % items.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length].focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      const trigger = openMenu;
      closeAll();
      trigger?.focus();
    }
  });

  bar.addEventListener('click', (e) => {
    const item = e.target.closest('[data-ide-action]');
    if (!item) return;
    const action = item.dataset.ideAction;
    closeAll();
    runAction(action);
  });

  document.addEventListener('click', (e) => {
    if (!bar.contains(e.target)) closeAll();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAll();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      document.getElementById('build-firmware')?.click();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'u') {
      e.preventDefault();
      const btn = document.getElementById('flash-serial');
      if (btn && !btn.disabled) btn.click();
    }
  });
}

function selectSidebar(name) {
  const sidebar = document.getElementById('ide-sidebar');
  const splitV = document.getElementById('split-sidebar');
  const btns = [...document.querySelectorAll('.activity-btn[data-side]')];
  const panes = [...document.querySelectorAll('.side-pane[data-side]')];
  if (!sidebar) return;

  const activeBtn = btns.find((b) => b.dataset.side === name);
  const already = activeBtn?.getAttribute('aria-pressed') === 'true' && !sidebar.hidden;
  if (already) {
    sidebar.hidden = true;
    splitV?.classList.add('hidden');
    activeBtn.setAttribute('aria-pressed', 'false');
    return;
  }
  sidebar.hidden = false;
  splitV?.classList.remove('hidden');
  for (const b of btns) b.setAttribute('aria-pressed', String(b.dataset.side === name));
  for (const p of panes) p.hidden = p.dataset.side !== name;
}

function selectPanel(name) {
  const btns = [...document.querySelectorAll('.panel-tab[data-panel]')];
  const panes = [...document.querySelectorAll('.panel-pane[data-panel]')];
  const panel = document.getElementById('ide-bottom');
  const main = document.getElementById('ide-main');
  if (panel) panel.hidden = false;
  main?.classList.remove('bottom-hidden');
  for (const b of btns) {
    const on = b.dataset.panel === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  for (const p of panes) p.hidden = p.dataset.panel !== name;
}

function runAction(action) {
  const click = (id) => document.getElementById(id)?.click();
  switch (action) {
    case 'verify': click('build-firmware'); selectPanel('output'); break;
    case 'upload': click('flash-serial'); selectPanel('output'); break;
    case 'download-all': click('download-all'); break;
    case 'download-fw': click('download-firmware'); break;
    case 'download-elf': click('download-elf'); break;
    case 'share': click('share-link'); break;
    case 'import-pio': selectSidebar('board'); document.getElementById('pio-file')?.click(); break;
    case 'load-local-zip': click('bundle-local-zip-btn'); break;
    case 'check-update': window.__bundleManager?.refreshBundleStatus?.(); break;
    case 'toggle-gcc': click('compiler-backend-toggle'); break;
    case 'toggle-strict': click('strict-packs'); break;
    case 'toggle-pch': click('use-pch'); break;
    case 'toggle-live': click('live-check-toggle'); break;
    case 'side-sketch': selectSidebar('board'); break;
    case 'side-libs': selectSidebar('libs'); break;
    case 'side-fs': selectSidebar('fs'); break;
    case 'side-cache': selectSidebar('cache'); break;
    case 'panel-output': selectPanel('output'); break;
    case 'panel-problems': selectPanel('problems'); break;
    case 'panel-artifacts': selectPanel('artifacts'); break;
    case 'panel-debug': selectPanel('debug'); break;
    case 'toggle-bottom': {
      const panel = document.getElementById('ide-bottom');
      const main = document.getElementById('ide-main');
      if (panel) {
        const nextHidden = !panel.hidden;
        panel.hidden = nextHidden;
        main?.classList.toggle('bottom-hidden', nextHidden);
      }
      break;
    }
    case 'select-all': {
      const src = document.getElementById('source');
      src?.focus();
      src?.select();
      break;
    }
    case 'reset-blink': {
      const src = document.getElementById('source');
      if (src) {
        src.value = `void setup() {\n  pinMode(LED_BUILTIN, OUTPUT);\n}\n\nvoid loop() {\n  digitalWrite(LED_BUILTIN, HIGH);\n  delay(1000);\n  digitalWrite(LED_BUILTIN, LOW);\n  delay(1000);\n}\n`;
        src.dispatchEvent(new Event('input', { bubbles: true }));
      }
      break;
    }
    case 'docs': click('docs-open'); break;
    case 'docs-page': window.open('./docs.html', '_blank', 'noopener'); break;
    case 'releases': window.open('https://github.com/danish9661/arduino-compiler-wasm/releases', '_blank', 'noopener'); break;
    case 'github': window.open('https://github.com/danish9661/arduino-compiler-wasm', '_blank', 'noopener'); break;
    default: break;
  }
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const TOKEN_RE = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|^\s*#[a-zA-Z_]\w*|\b(?:void|int|long|short|char|byte|bool|boolean|float|double|unsigned|signed|const|static|volatile|extern|auto|struct|enum|class|template|typename|return|if|else|for|while|do|switch|case|break|continue|default|sizeof|typedef|using|namespace|new|delete|true|false|nullptr|NULL|uint8_t|uint16_t|uint32_t|int8_t|int16_t|int32_t|size_t)\b|\b(?:OUTPUT|INPUT|INPUT_PULLUP|HIGH|LOW|LED_BUILTIN|Serial|Wire|SPI|EEPROM)\b|\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b|\b[a-zA-Z_]\w*(?=\s*\())/gm;

function highlightCpp(src) {
  let out = '';
  let last = 0;
  TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = TOKEN_RE.exec(src)) !== null) {
    if (m.index > last) out += escapeHtml(src.slice(last, m.index));
    const tok = m[0];
    let cls = 'tok-fn';
    if (tok.startsWith('//') || tok.startsWith('/*')) cls = 'tok-cm';
    else if (tok.startsWith('"') || tok.startsWith("'")) cls = 'tok-str';
    else if (tok.trimStart().startsWith('#')) cls = 'tok-pp';
    else if (/^(?:0x[0-9a-fA-F]+|\d)/.test(tok)) cls = 'tok-num';
    else if (/^(?:OUTPUT|INPUT|INPUT_PULLUP|HIGH|LOW|LED_BUILTIN|Serial|Wire|SPI|EEPROM)$/.test(tok)) cls = 'tok-const';
    else if (/^(?:void|int|long|short|char|byte|bool|boolean|float|double|unsigned|signed|const|static|volatile|extern|auto|struct|enum|class|template|typename|return|if|else|for|while|do|switch|case|break|continue|default|sizeof|typedef|using|namespace|new|delete|true|false|nullptr|NULL|uint8_t|uint16_t|uint32_t|int8_t|int16_t|int32_t|size_t)$/.test(tok)) cls = 'tok-kw';
    out += `<span class="${cls}">${escapeHtml(tok)}</span>`;
    last = m.index + tok.length;
  }
  if (last < src.length) out += escapeHtml(src.slice(last));
  return out + (src.endsWith('\n') ? ' ' : '\n');
}

function initEditorGutter() {
  const src = document.getElementById('source');
  const gutter = document.getElementById('editor-gutter');
  const hl = document.getElementById('editor-highlight');
  const cursorEl = document.getElementById('status-cursor');
  if (!src || !gutter) return;

  const updateLines = () => {
    const count = Math.max(1, src.value.split('\n').length);
    let out = '';
    for (let i = 1; i <= count; i++) out += `${i}\n`;
    gutter.textContent = out;
    if (hl) hl.innerHTML = highlightCpp(src.value);
  };
  const updateCursor = () => {
    if (!cursorEl) return;
    const before = src.value.slice(0, src.selectionStart || 0);
    const lines = before.split('\n');
    cursorEl.textContent = `Ln ${lines.length}, Col ${lines[lines.length - 1].length + 1}`;
  };
  src.addEventListener('input', () => { updateLines(); updateCursor(); });
  src.addEventListener('click', updateCursor);
  src.addEventListener('keyup', updateCursor);
  src.addEventListener('scroll', () => {
    gutter.scrollTop = src.scrollTop;
    if (hl) {
      hl.scrollTop = src.scrollTop;
      hl.scrollLeft = src.scrollLeft;
    }
  });
  updateLines();
  updateCursor();
}

function initStatusSync() {
  const fqbn = document.getElementById('fqbn');
  const statusBoard = document.getElementById('status-board');
  const syncBoard = () => {
    if (statusBoard && fqbn) statusBoard.textContent = fqbn.value || 'No board';
  };
  fqbn?.addEventListener('change', syncBoard);
  setTimeout(syncBoard, 300);
  setTimeout(syncBoard, 1200);
}

function initResizers() {
  const root = document.documentElement;
  const splitV = document.getElementById('split-sidebar');
  const splitH = document.getElementById('split-bottom');
  const sidebar = document.getElementById('ide-sidebar');
  const main = document.getElementById('ide-main');

  try {
    const savedW = Number(localStorage.getItem('ide-sidebar-w'));
    if (savedW >= 200 && savedW <= 560) root.style.setProperty('--sidebar-w', `${savedW}px`);
    const savedH = Number(localStorage.getItem('ide-bottom-h'));
    if (savedH >= 110 && savedH <= 560) root.style.setProperty('--bottom-h', `${savedH}px`);
  } catch {}

  if (splitV && sidebar) {
    splitV.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      splitV.classList.add('dragging');
      document.body.classList.add('resizing-col');
      const startX = e.clientX;
      const startW = sidebar.getBoundingClientRect().width;
      const onMove = (ev) => {
        const next = Math.max(200, Math.min(560, Math.round(startW + (ev.clientX - startX))));
        root.style.setProperty('--sidebar-w', `${next}px`);
      };
      const onUp = () => {
        splitV.classList.remove('dragging');
        document.body.classList.remove('resizing-col');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        try { localStorage.setItem('ide-sidebar-w', String(parseInt(getComputedStyle(root).getPropertyValue('--sidebar-w'), 10))); } catch {}
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    splitV.addEventListener('dblclick', () => {
      root.style.setProperty('--sidebar-w', '300px');
      splitV.setAttribute('aria-valuenow', '300');
      try { localStorage.removeItem('ide-sidebar-w'); } catch {}
    });
    splitV.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const cur = Math.round(sidebar.getBoundingClientRect().width);
      const next = Math.max(200, Math.min(560, cur + (e.key === 'ArrowRight' ? 16 : -16)));
      root.style.setProperty('--sidebar-w', `${next}px`);
      splitV.setAttribute('aria-valuenow', String(next));
      try { localStorage.setItem('ide-sidebar-w', String(next)); } catch {}
    });
  }

  if (splitH && main) {
    splitH.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      splitH.classList.add('dragging');
      document.body.classList.add('resizing-row');
      const startY = e.clientY;
      const startH = document.getElementById('ide-bottom')?.getBoundingClientRect().height || 230;
      const onMove = (ev) => {
        const next = Math.max(110, Math.min(560, Math.round(startH - (ev.clientY - startY))));
        root.style.setProperty('--bottom-h', `${next}px`);
      };
      const onUp = () => {
        splitH.classList.remove('dragging');
        document.body.classList.remove('resizing-row');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        try { localStorage.setItem('ide-bottom-h', String(parseInt(getComputedStyle(root).getPropertyValue('--bottom-h'), 10))); } catch {}
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    splitH.addEventListener('dblclick', () => {
      root.style.setProperty('--bottom-h', '230px');
      splitH.setAttribute('aria-valuenow', '230');
      try { localStorage.removeItem('ide-bottom-h'); } catch {}
    });
    splitH.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const cur = Math.round(document.getElementById('ide-bottom')?.getBoundingClientRect().height || 230);
      const next = Math.max(110, Math.min(560, cur + (e.key === 'ArrowUp' ? 16 : -16)));
      root.style.setProperty('--bottom-h', `${next}px`);
      splitH.setAttribute('aria-valuenow', String(next));
      try { localStorage.setItem('ide-bottom-h', String(next)); } catch {}
    });
  }
}

function initModeSwitch() {
  const btns = [...document.querySelectorAll('.mode-btn[data-mode]')];
  const hint = document.getElementById('mode-hint');
  const src = document.getElementById('source');
  if (!btns.length) return;

  const TEMPLATES = {
    arduino: {
      tabLabel: 'main.ino',
      framework: null,
      preferredFqbnPrefix: null,
      hint: 'Arduino sketch mode (setup / loop) · all 70 boards',
      code: `// The setup function runs once when you press reset or power the board\nvoid setup() {\n  pinMode(LED_BUILTIN, OUTPUT);\n}\n\n// The loop function runs over and over again forever\nvoid loop() {\n  digitalWrite(LED_BUILTIN, HIGH);\n  delay(1000);\n  digitalWrite(LED_BUILTIN, LOW);\n  delay(1000);\n}\n`,
    },
    'pico-sdk': {
      tabLabel: 'main.c',
      framework: 'sdk',
      preferredFqbnPrefix: 'rp2040:',
      hint: 'Bare-metal pico-sdk mode (main + stdio_init_all) · selects an RP2040/RP2350 board',
      code: `#include "pico/stdlib.h"\n\nint main() {\n  stdio_init_all();\n  const uint LED_PIN = 25;\n  gpio_init(LED_PIN);\n  gpio_set_dir(LED_PIN, GPIO_OUT);\n  while (true) {\n    gpio_put(LED_PIN, 1);\n    sleep_ms(500);\n    gpio_put(LED_PIN, 0);\n    sleep_ms(500);\n  }\n}\n`,
    },
    'esp-idf': {
      tabLabel: 'main.c',
      framework: 'sdk',
      preferredFqbnPrefix: 'esp32:',
      hint: 'Bare-metal ESP-IDF mode (app_main) · selects an ESP32 board',
      code: `#include <stdio.h>\n#include "freertos/FreeRTOS.h"\n#include "freertos/task.h"\n\nextern "C" void app_main(void) {\n  int count = 0;\n  while (1) {\n    printf("hello esp-idf %d\\n", count++);\n    vTaskDelay(pdMS_TO_TICKS(1000));\n  }\n}\n`,
    },
    zephyr: {
      tabLabel: 'main.c',
      framework: 'sdk',
      preferredFqbnPrefix: null,
      hint: 'Zephyr API compat mode (k_msleep/printk/gpio shim — no west/Kconfig/devicetree)',
      code: `#include <zephyr/kernel.h>\n#include <zephyr/sys/printk.h>\n\nint main(void) {\n  int count = 0;\n  while (1) {\n    printk("hello zephyr compat %d\\n", count++);\n    k_msleep(500);\n  }\n  return 0;\n}\n`,
    },
    platformio: {
      tabLabel: null,
      hint: 'Import a platformio.ini or project .zip below (or drop onto the editor)',
      code: null,
    },
  };

  for (const b of btns) {
    b.addEventListener('click', () => {
      const mode = b.dataset.mode;
      for (const other of btns) other.setAttribute('aria-checked', String(other === b));
      const cfg = TEMPLATES[mode];
      if (!cfg) return;
      if (hint) hint.textContent = cfg.hint;
      if (mode === 'platformio') {
        selectSidebar('board');
        document.getElementById('pio-sidebar-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        document.getElementById('pio-drop')?.classList.add('dragover');
        setTimeout(() => document.getElementById('pio-drop')?.classList.remove('dragover'), 900);
      } else if (src && cfg.code) {
        if (typeof window.__ideApplyProjectMode === 'function') {
          window.__ideApplyProjectMode(mode, cfg);
        } else {
          src.value = cfg.code;
          src.dispatchEvent(new Event('input', { bubbles: true }));
          if (cfg.tabLabel) {
            const firstTab = document.querySelector('#tab-bar .tab-btn');
            if (firstTab) firstTab.textContent = cfg.tabLabel;
          }
          window.__ideSyncExplorer?.();
        }
      }
    });
  }
}

function initPioDropzone() {
  const zones = [document.getElementById('editor-stage'), document.getElementById('pio-drop')].filter(Boolean);
  const input = document.getElementById('pio-file');
  if (!input) return;

  for (const zone of zones) {
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (!file || !/\.(ini|zip)$/i.test(file.name)) return;
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      selectSidebar('sketch');
    });
  }
}

function initMemoryMeters() {
  const box = document.getElementById('mem-meters');
  const cli = document.getElementById('cli-output');
  const fMeter = document.getElementById('meter-flash');
  const rMeter = document.getElementById('meter-ram');
  const fLbl = document.getElementById('meter-flash-label');
  const rLbl = document.getElementById('meter-ram-label');
  if (!box || !cli || !fMeter || !rMeter) return;

  const parseAndRender = () => {
    const txt = cli.textContent || '';
    const fm = txt.match(/Sketch uses\s+([\d,]+)\s+bytes\s+\((\d+)%\)/i);
    const rm = txt.match(/Global variables use\s+([\d,]+)\s+bytes\s+\((\d+)%\)/i);
    if (!fm && !rm) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    if (fm) {
      const pct = Math.min(100, Number(fm[2]));
      fMeter.value = pct;
      if (fLbl) fLbl.textContent = `${fm[1]} B (${fm[2]}%)`;
    }
    if (rm) {
      const pct = Math.min(100, Number(rm[2]));
      rMeter.value = pct;
      if (rLbl) rLbl.textContent = `${rm[1]} B (${rm[2]}%)`;
    }
  };
  new MutationObserver(parseAndRender).observe(cli, { childList: true, subtree: true, characterData: true });
}

function initTelemetry() {
  const memEl = document.getElementById('status-mem');
  const timeEl = document.getElementById('status-build-time');
  if (memEl && performance?.memory) {
    const updateMem = () => {
      const mb = Math.round(performance.memory.usedJSHeapSize / (1024 * 1024));
      memEl.textContent = `heap ${mb} MB`;
      memEl.hidden = false;
    };
    updateMem();
    setInterval(updateMem, 4000);
  }
  const statusEl = document.getElementById('status');
  const fillEl = document.getElementById('progress-fill');
  const detailEl = document.getElementById('progress-detail');
  if (fillEl && (statusEl || detailEl)) {
    const syncBar = () => {
      const cls = statusEl?.className || '';
      const txt = (detailEl?.textContent || '').toLowerCase();
      const busy = cls.includes('busy') || cls.includes('warn')
        || /download|verify|unpack|compil|link|assembl|load/.test(txt);
      const err = cls.includes('err') || cls.includes('fail') || /mismatch|error|failed/.test(txt);
      const ok = cls.includes('ok') && !busy;
      fillEl.classList.toggle('animating', busy && !err);
      fillEl.classList.toggle('err', err);
      fillEl.classList.toggle('done', ok && !err);
      if (busy && (!fillEl.style.width || fillEl.style.width === '0%')) {
        fillEl.style.width = '28%';
      }
    };
    const obs = new MutationObserver(syncBar);
    if (statusEl) obs.observe(statusEl, { attributes: true, childList: true, attributeFilter: ['class'] });
    if (detailEl) obs.observe(detailEl, { childList: true, characterData: true, subtree: true });
    syncBar();
  }
  if (timeEl && statusEl) {
    let t0 = 0;
    new MutationObserver(() => {
      const cls = statusEl.className || '';
      if (cls.includes('busy') && !t0) {
        t0 = performance.now();
      } else if (t0 && (cls.includes('ok') || cls.includes('fail'))) {
        const s = ((performance.now() - t0) / 1000).toFixed(1);
        timeEl.textContent = `${s}s`;
        timeEl.hidden = false;
        t0 = 0;
      }
    }).observe(statusEl, { attributes: true, childList: true, attributeFilter: ['class'] });
  }
}

function initExplorer() {
  const tabBar = document.getElementById('tab-bar');
  const tree = document.getElementById('explorer-tree');
  const list = document.getElementById('explorer-files');
  const newBtn = document.getElementById('explorer-new-file');
  const newFolderBtn = document.getElementById('explorer-new-folder');
  const refreshBtn = document.getElementById('explorer-refresh');
  const toggleRoot = document.getElementById('explorer-toggle-root');
  const rootChev = document.getElementById('explorer-root-chev');
  const ctxMenu = document.getElementById('explorer-ctx-menu');
  if (!tabBar || !list || !tree) return;

  const customFolders = new Set();
  let rootExpanded = true;
  let ctxTargetFolder = null;
  try {
    const saved = JSON.parse(localStorage.getItem('ide-explorer-folders') || '[]');
    if (Array.isArray(saved)) saved.forEach((f) => customFolders.add(String(f)));
  } catch {}
  const saveFolders = () => {
    try { localStorage.setItem('ide-explorer-folders', JSON.stringify([...customFolders])); } catch {}
  };

  const createFile = () => {
    const addBtn = [...tabBar.querySelectorAll('button')].find((b) => b.textContent.includes('+ add'));
    addBtn?.click();
    setTimeout(sync, 50);
  };
  const createFolder = () => {
    const raw = window.prompt('New folder name (e.g. src, include, data, lib):', 'src');
    const clean = (raw || '').trim().replace(/[^a-zA-Z0-9._/-]/g, '');
    if (!clean) return;
    customFolders.add(clean);
    saveFolders();
    rootExpanded = true;
    rootChev?.classList.remove('collapsed');
    list.hidden = false;
    sync();
  };

  const sync = () => {
    const tabs = [...tabBar.querySelectorAll('.tab-btn')].filter(
      (b) => b.textContent.trim() && !b.textContent.includes('+ add') && b.textContent.trim() !== '×',
    );
    list.innerHTML = '';
    for (const folderName of [...customFolders].sort()) {
      const fRow = document.createElement('div');
      fRow.className = 'exp-folder';
      fRow.dataset.folder = folderName;
      fRow.innerHTML = `<svg class="ico exp-chevron collapsed" viewBox="0 0 24 24" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg><svg class="ico ico-sm" viewBox="0 0 24 24" style="color:#c9a25e" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg><span></span>`;
      fRow.querySelector('span').textContent = folderName;
      list.appendChild(fRow);
    }
    for (const tab of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `exp-file${tab.classList.contains('active') ? ' active' : ''}`;
      const name = tab.textContent.trim();
      const extRaw = (name.split('.').pop() || '').toLowerCase();
      btn.innerHTML = `<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg><span class="exp-name"></span><span class="exp-badge ext-${extRaw}"></span>`;
      btn.querySelector('.exp-name').textContent = name;
      btn.querySelector('.exp-badge').textContent = extRaw.toUpperCase();
      btn.addEventListener('click', () => tab.click());
      list.appendChild(btn);
    }
  };

  toggleRoot?.addEventListener('click', () => {
    rootExpanded = !rootExpanded;
    toggleRoot.setAttribute('aria-expanded', String(rootExpanded));
    rootChev?.classList.toggle('collapsed', !rootExpanded);
    list.hidden = !rootExpanded;
  });
  newBtn?.addEventListener('click', (e) => { e.stopPropagation(); createFile(); });
  newFolderBtn?.addEventListener('click', (e) => { e.stopPropagation(); createFolder(); });
  refreshBtn?.addEventListener('click', (e) => { e.stopPropagation(); sync(); });

  const hideCtx = () => {
    if (ctxMenu) ctxMenu.hidden = true;
    ctxTargetFolder = null;
  };
  tree.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!ctxMenu) return;
    const folderEl = e.target.closest('[data-folder]');
    ctxTargetFolder = folderEl?.dataset.folder || null;
    const delBtn = ctxMenu.querySelector('[data-ctx="delete-folder"]');
    if (delBtn) delBtn.hidden = !ctxTargetFolder;
    ctxMenu.style.left = `${Math.min(e.clientX, window.innerWidth - 190)}px`;
    ctxMenu.style.top = `${Math.min(e.clientY, window.innerHeight - 150)}px`;
    ctxMenu.hidden = false;
  });
  ctxMenu?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ctx]');
    if (!btn) return;
    const act = btn.dataset.ctx;
    const folderToDelete = ctxTargetFolder;
    hideCtx();
    if (act === 'new-file') createFile();
    else if (act === 'new-folder') createFolder();
    else if (act === 'share') document.getElementById('share-link')?.click();
    else if (act === 'delete-folder' && folderToDelete) {
      customFolders.delete(folderToDelete);
      saveFolders();
      sync();
    }
  });
  document.addEventListener('click', (e) => {
    if (ctxMenu && !ctxMenu.contains(e.target)) hideCtx();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideCtx();
  });

  new MutationObserver(sync).observe(tabBar, { childList: true, subtree: true, attributes: true, characterData: true });
  window.__ideSyncExplorer = sync;
  setTimeout(sync, 150);
  setTimeout(sync, 800);
}

initMenus();
initEditorGutter();
initStatusSync();
initResizers();
initModeSwitch();
initPioDropzone();
initMemoryMeters();
initTelemetry();
initExplorer();

for (const b of document.querySelectorAll('.activity-btn[data-side]')) {
  b.addEventListener('click', () => selectSidebar(b.dataset.side));
}
const panelTabs = [...document.querySelectorAll('.panel-tab[data-panel]')];
for (let i = 0; i < panelTabs.length; i++) {
  const b = panelTabs[i];
  b.addEventListener('click', () => selectPanel(b.dataset.panel));
  b.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = panelTabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + panelTabs.length) % panelTabs.length];
    next.focus();
    selectPanel(next.dataset.panel);
  });
}
document.getElementById('ide-bottom-toggle')?.addEventListener('click', () => runAction('toggle-bottom'));
document.getElementById('toolbar-upload')?.addEventListener('click', () => runAction('upload'));
document.getElementById('toolbar-docs')?.addEventListener('click', () => runAction('docs'));
document.getElementById('build-firmware')?.addEventListener('click', () => selectPanel('output'));
