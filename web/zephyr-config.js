/**
 * Dynamic Zephyr `prj.conf` (Kconfig) & `.overlay` (devicetree) patchers for
 * in-browser builds on top of a real `zephyr-<board>-sysroot.tar.gz`.
 *
 * Patches the real CI-exported `autoconf.h` directly from the user's `prj.conf`
 * and generates a companion `zephyr_overlay_props.h` from `.overlay` overrides
 * so Kconfig/DT tweaks take effect in Chrome without waiting for a CI rebuild.
 */

/** Parse `prj.conf` lines (`CONFIG_FOO=y|n|123|"str"` or `# CONFIG_FOO is not set`). */
export function parsePrjConf(text) {
  const entries = new Map();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const unset = /^#\s*(CONFIG_[A-Za-z0-9_]+)\s+is\s+not\s+set$/.exec(line);
    if (unset) {
      entries.set(unset[1], { kind: 'unset', raw: 'n' });
      continue;
    }
    if (line.startsWith('#')) continue;
    const kv = /^(CONFIG_[A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const [, key, rawVal] = kv;
    const val = rawVal.trim();
    if (val === 'y') entries.set(key, { kind: 'bool', value: '1', raw: val });
    else if (val === 'n') entries.set(key, { kind: 'unset', raw: val });
    else entries.set(key, { kind: 'value', value: val, raw: val });
  }
  return entries;
}

/** Patch a real `autoconf.h` string using parsed `prj.conf` entries. */
export function applyPrjConfToAutoconf(baseAutoconf, prjConfText) {
  const entries = parsePrjConf(prjConfText);
  if (!entries.size) return String(baseAutoconf ?? '');
  let out = String(baseAutoconf ?? '');
  const applied = new Set();

  out = out.replace(/^(#define\s+(CONFIG_[A-Za-z0-9_]+)\b.*)$/gm, (full, _line, key) => {
    const ent = entries.get(key);
    if (!ent) return full;
    applied.add(key);
    if (ent.kind === 'unset') return `/* #undef ${key} (overridden by prj.conf) */`;
    return `#define ${key} ${ent.value}`;
  });

  const extra = [];
  for (const [key, ent] of entries.entries()) {
    if (applied.has(key)) continue;
    if (ent.kind === 'unset') extra.push(`#undef ${key}`);
    else extra.push(`#define ${key} ${ent.value}`);
  }
  if (extra.length) {
    out += `\n/* --- Browser prj.conf overrides --- */\n${extra.join('\n')}\n`;
  }
  return out;
}

/**
 * Parse simple Zephyr devicetree `.overlay` node overrides:
 *   &i2c0 { status = "okay"; clock-frequency = <400000>; };
 */
export function parseDevicetreeOverlay(overlayText) {
  const nodes = [];
  const src = String(overlayText ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const blockRe = /&([A-Za-z0-9_]+)\s*\{([^}]*)\}\s*;/g;
  let m;
  while ((m = blockRe.exec(src)) !== null) {
    const label = m[1];
    const body = m[2];
    const props = {};
    for (const stmt of body.split(';')) {
      const s = stmt.trim();
      if (!s) continue;
      const kv = /^([A-Za-z0-9_,#-]+)\s*=\s*(.+)$/.exec(s);
      if (kv) props[kv[1]] = kv[2].trim();
      else props[s] = true;
    }
    nodes.push({ label, props });
  }
  return nodes;
}

/** Generate a C header reflecting parsed `.overlay` overrides for user code/macros. */
export function generateOverlayHeader(overlayText) {
  const nodes = parseDevicetreeOverlay(overlayText);
  if (!nodes.length) return '';
  const lines = [
    '#pragma once',
    '/* Generated in-browser from user Zephyr .overlay */',
  ];
  for (const node of nodes) {
    const L = node.label.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    for (const [prop, val] of Object.entries(node.props)) {
      const P = prop.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      if (val === true) {
        lines.push(`#define DT_OVERLAY_${L}_${P} 1`);
      } else if (/^<(.+)>$/.test(val)) {
        const inner = val.slice(1, -1).trim();
        lines.push(`#define DT_OVERLAY_${L}_${P} ${inner}`);
      } else {
        lines.push(`#define DT_OVERLAY_${L}_${P} ${val}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Apply user `prj.conf` and `.overlay` files onto an unpacked Zephyr sysroot Map
 * right before invoking `buildNonAvrGccSketch`.
 */
export function applyZephyrUserConfigs(sysrootFiles, { prjConf = '', overlay = '' }, enc = new TextEncoder()) {
  const dec = new TextDecoder();
  let autoconfPatched = false;
  if (prjConf && prjConf.trim()) {
    for (const [k, bytes] of sysrootFiles.entries()) {
      if (/(^|\/)autoconf\.h$/i.test(k)) {
        const patched = applyPrjConfToAutoconf(dec.decode(bytes), prjConf);
        sysrootFiles.set(k, enc.encode(patched));
        autoconfPatched = true;
      }
    }
  }
  let overlayHeaderPath = null;
  if (overlay && overlay.trim()) {
    const hdr = generateOverlayHeader(overlay);
    if (hdr) {
      overlayHeaderPath = '/sysroot/zephyr_overlay_props.h';
      sysrootFiles.set(overlayHeaderPath, enc.encode(hdr));
    }
  }
  return { autoconfPatched, overlayHeaderPath };
}
