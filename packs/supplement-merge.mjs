#!/usr/bin/env node
// Reference implementation of the frontend's `plan.extraObjs` merge.
// The real frontend lane owns src/compile/plan.ts; this module is the exact
// contract it must reproduce (docs/supplement-runtime.md).
//
// Pure: no filesystem, no network, no child processes. Takes two plan.json
// objects and returns one compile argv + one link argv + one object list.

export class SupplementMergeError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'SupplementMergeError';
  }
}
const norm = p => String(p).replace(/^\/+/, '');
function dedupe(list) {
  const seen = new Set(), out = [];
  for (const item of list) {
    const key = typeof item === 'string' ? norm(item) : JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
/** Dedupe include args WITHOUT breaking two-token flags (-isystem <path>, -I <path>). */
function dedupeIncludes(list) {
  const seen = new Set(), out = [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t === '-isystem' || t === '-I' || t === '-idirafter' || t === '-iquote') {
      const pair = [t, list[++i]];
      const key = JSON.stringify(pair);
      if (!seen.has(key)) { seen.add(key); out.push(...pair); }
    } else {
      const key = norm(t);
      if (!seen.has(key)) { seen.add(key); out.push(t); }
    }
  }
  return out;
}
function step(plan, id) {
  const s = plan?.steps?.find(x => x.id === id);
  if (!s) throw new SupplementMergeError(`plan has no '${id}' step`);
  return s;
}
function substitute(argv, values) {
  const out = [];
  for (const t of argv) {
    if (typeof t !== 'string' || !t.includes('{{')) { out.push(t); continue; }
    const exact = t.match(/^\{\{(\w+)\}\}$/);
    if (exact) {
      const v = values[exact[1]];
      if (v === undefined) throw new SupplementMergeError(`unfilled plan placeholder {{${exact[1]}}}`);
      if (Array.isArray(v)) out.push(...v);
      else out.push(v);
      continue;
    }
    out.push(t.replace(/\{\{(\w+)\}\}/g, (all, key) => {
      const v = values[key];
      if (v === undefined) throw new SupplementMergeError(`unfilled plan placeholder ${all}`);
      return Array.isArray(v) ? v.join(' ') : String(v);
    }));
  }
  return out;
}

/**
 * Merge a base pruned plan with a signature-scoped delta plan.
 * Pure reference for src/compile/plan.ts; no I/O.
 */
export function mergeSupplementPlans({ basePlan, deltaPlan, baseObjects = [], extraObjects,
  libraries = [], out = '/build/app.elf', linkerScript } = {}) {
  if (!basePlan || !deltaPlan) throw new SupplementMergeError('basePlan and deltaPlan are required');
  if (basePlan.flagsHash !== deltaPlan.flagsHash) {
    throw new SupplementMergeError(`flagsHash mismatch: base=${basePlan.flagsHash} delta=${deltaPlan.flagsHash}`);
  }
  const baseAbi = dedupe(basePlan.abiFlags || []);
  const deltaAbi = dedupe(deltaPlan.abiFlags || []);
  if (JSON.stringify(baseAbi) !== JSON.stringify(deltaAbi)) {
    throw new SupplementMergeError('ABI flags differ between base and supplement — refuse to link');
  }

  const extras = extraObjects === undefined ? (deltaPlan.extraObjs || []) : extraObjects;
  const objects = dedupe([...baseObjects, ...extras]);
  const includes = dedupeIncludes([...(basePlan.includes || []), ...(deltaPlan.includes || [])]);
  const defines = dedupe([...(basePlan.defines || []), ...(deltaPlan.defines || [])]);

  const compileTemplate = step(basePlan, 'sketch').argv;
  const linkTemplate = step(deltaPlan, 'link').argv;
  const objcopyTemplate = step(basePlan, 'objcopy').argv;

  const script = linkerScript || (linkTemplate.find(t => String(t).startsWith('--script=')) || '--script=/build/link/memmap_default.ld').slice(9);
  // Normalise the joined --script={{...}} form so both spellings resolve once.
  const normalisedLink = linkTemplate.map(t =>
    t === '--script={{LINKER_SCRIPT}}' ? '--script={{SCRIPT_PATH}}' : t);
  const linkArgv = substitute(normalisedLink, {
    OBJS: objects, LIBS: libraries,
    LINKER_SCRIPT: '--script=' + script, SCRIPT_PATH: script, OUT: out,
  }).filter(t => !String(t).includes('{{'));
  const compileArgv = substitute(compileTemplate, {
    INCLUDES: includes, DEFINES: defines, IN: '{{IN}}', OUT: '{{OUT}}',
  });
  const objcopyArgv = substitute(objcopyTemplate, { IN: '{{IN}}', OUT: '{{OUT}}' });

  return {
    flagsHash: basePlan.flagsHash,
    objects,
    extraObjects: extras.map(norm),
    includes,
    defines,
    compileArgv,
    linkArgv,
    objcopyArgv,
    out,
    counts: {
      baseObjects: baseObjects.length,
      extraObjects: extras.length,
      mergedObjects: objects.length,
      duplicateObjectsRemoved: baseObjects.length + extras.length - objects.length,
      mergedIncludes: includes.length,
      mergedDefines: defines.length,
    },
  };
}

/** Stop-the-line base-pin check (plan §5.4: immutable packs). */
export function assertBasePackSha256(meta, actualSha256) {
  const expected = meta?.basePackSha256;
  if (!expected) throw new SupplementMergeError('supplement meta has no basePackSha256');
  if (expected !== actualSha256) {
    throw new SupplementMergeError(`base pack hash mismatch: supplement pins ${expected}, cached base is ${actualSha256}`);
  }
  return true;
}
