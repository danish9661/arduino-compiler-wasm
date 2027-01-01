// Registry and loader for exported non-AVR GCC-WASM browser build plans
// (`plan.json` + `sysroot.tar[.gz]`). Produced by `gcc-wasm-export-plans.yml`
// (`scripts/verify-gcc-wasm.mjs --export-browser-plan`).
//
// Resolution order for a board's plan + sysroot:
//   1. `globalThis.__gccPlanConfig.baseUrl` (local dev or CI server hosting `<planKey>/plan.json` + `sysroot.tar[.gz]`)
//   2. `GCC_WASM_PLAN_PROXY_BASE` (optional remote mirror override via `globalThis.__gccPlanConfig.proxyBase`)
//
// Never invents fake plans or falls back to Clang: if a board has no exported
// plan or the plan fetch fails, the caller surfaces an honest error.

export const GCC_WASM_PLANS = {
  'arduino:renesas_uno:minima': {
    toolchainKey: 'renesas',
    planKey: 'renesas-minima',
    family: 'renesas',
    tarball: 'renesas-gcc-wasm-7.2.0.tar.gz',
  },
  'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8': {
    toolchainKey: 'stm32',
    planKey: 'stm32-bluepill-f103c8',
    family: 'stm32',
    tarball: 'stm32-gcc-wasm-14.2.0.tar.gz',
  },
  'rp2040:rp2040:rpipico': {
    toolchainKey: 'rp2040-arm',
    planKey: 'rp2040-rpipico',
    family: 'rp2040',
    tarball: 'rp2040-gcc-wasm-16.1.0.tar.gz',
  },
  'rp2040:rp2040:rpipico2:arch=riscv': {
    toolchainKey: 'rp2350-riscv',
    planKey: 'rp2350-rpipico2-riscv',
    family: 'rp2040',
    tarball: 'rp2350-riscv-gcc-wasm-16.1.0.tar.gz',
  },
  'esp32:esp32:esp32': {
    toolchainKey: 'esp32-xtensa-classic',
    planKey: 'esp32-classic',
    family: 'esp32-xtensa',
    tarball: 'xtensa-esp32-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
  },
  'esp32:esp32:esp32s3': {
    toolchainKey: 'esp32-xtensa-s3',
    planKey: 'esp32-s3',
    family: 'esp32-xtensa',
    tarball: 'xtensa-esp32s3-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
  },
  'esp32:esp32:esp32c3': {
    toolchainKey: 'esp32-rv32',
    planKey: 'esp32-c3',
    family: 'esp32-rv32',
    tarball: 'riscv32-esp-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
  },
  'esp32:esp32:esp32c6': {
    toolchainKey: 'esp32-rv32',
    planKey: 'esp32-c6',
    family: 'esp32-rv32',
    tarball: 'riscv32-esp-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
  },
  'esp32:esp32:esp32h2': {
    toolchainKey: 'esp32-rv32',
    planKey: 'esp32-h2',
    family: 'esp32-rv32',
    tarball: 'riscv32-esp-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
  },
  'esp32:esp32:esp32p4': {
    toolchainKey: 'esp32-rv32',
    planKey: 'esp32-p4',
    family: 'esp32-rv32',
    tarball: 'riscv32-esp-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
  },
};

export function lookupGccPlanSpec(fqbn) {
  return GCC_WASM_PLANS[String(fqbn || '')] || null;
}

export function resolveGccPlanConfig() {
  const cfg = (typeof globalThis !== 'undefined' && globalThis.__gccPlanConfig) || {};
  return {
    baseUrl: cfg.baseUrl ? String(cfg.baseUrl).replace(/\/+$/, '') : null,
    toolchainBaseUrl: cfg.toolchainBaseUrl ? String(cfg.toolchainBaseUrl).replace(/\/+$/, '') : null,
    proxyBase: cfg.proxyBase ? String(cfg.proxyBase).replace(/\/+$/, '') : null,
  };
}

import { openCachedBundleZip } from './bundle-manager.js';

/**
 * Resolve `{ toolchainKey, plan, sysrootUrl|sysrootBytes, sysrootGzip, archiveUrl|archiveBytes }`
 * for a non-AVR FQBN, or return `null` when no exported plan exists for that board.
 * Checks an explicit `__gccPlanConfig.baseUrl` first, then falls back to the
 * SHA-256-verified live Worker GCC bundle ZIP (`toolchain/gcc-plans/<planKey>/`).
 */
export async function loadNonAvrGccPlan(fqbn, opts = {}) {
  const spec = lookupGccPlanSpec(fqbn);
  if (!spec) return null;
  const globalCfg = resolveGccPlanConfig();
  const baseUrl = (opts.baseUrl ?? globalCfg.baseUrl ?? globalCfg.proxyBase)?.replace(/\/+$/, '') || null;

  if (!baseUrl) {
    try {
      const bundle = await openCachedBundleZip('gcc', spec.family);
      if (bundle) {
        const planBytes = bundle.getBytes(`toolchain/gcc-plans/${spec.planKey}/plan.json`);
        if (planBytes) {
          const plan = JSON.parse(new TextDecoder().decode(planBytes));
          let sysrootFile = plan?.sysroot?.file || 'sysroot.tar.gz';
          let sysrootBytes = bundle.getBytes(`toolchain/gcc-plans/${spec.planKey}/${sysrootFile}`);
          if (!sysrootBytes && /\.tar$/i.test(sysrootFile)) {
            const gzBytes = bundle.getBytes(`toolchain/gcc-plans/${spec.planKey}/${sysrootFile}.gz`);
            if (gzBytes) {
              sysrootFile = `${sysrootFile}.gz`;
              sysrootBytes = gzBytes;
            }
          }
          if (sysrootBytes) {
            const archiveBytes = bundle.getBytes(`toolchain/gcc-wasm/${spec.tarball}`) || null;
            return {
              toolchainKey: spec.toolchainKey,
              planKey: spec.planKey,
              family: spec.family,
              plan,
              sysrootUrl: null,
              sysrootBytes,
              sysrootGzip: /\.gz$/i.test(sysrootFile),
              archiveUrl: null,
              archiveBytes,
            };
          }
        }
      }
    } catch {
      // Fall through and return null if bundle ZIP has no embedded plan.
    }
    return null;
  }

  const planDirUrl = `${baseUrl}/${spec.planKey}`;
  const res = await fetch(`${planDirUrl}/plan.json`);
  if (!res.ok) {
    throw new Error(`E_GCC_PLAN_FETCH: HTTP ${res.status} fetching ${planDirUrl}/plan.json`);
  }
  const plan = await res.json();
  let sysrootFile = plan?.sysroot?.file || 'sysroot.tar.gz';
  if (/\.tar$/i.test(sysrootFile)) {
    try {
      const gzHead = await fetch(`${planDirUrl}/${sysrootFile}.gz`, { method: 'HEAD' });
      if (gzHead.ok) sysrootFile = `${sysrootFile}.gz`;
    } catch {}
  }
  const sysrootGzip = /\.gz$/i.test(sysrootFile);
  const toolchainBaseUrl = (opts.toolchainBaseUrl ?? globalCfg.toolchainBaseUrl)?.replace(/\/+$/, '') || null;
  const archiveUrl = toolchainBaseUrl ? `${toolchainBaseUrl}/${spec.tarball}` : null;

  return {
    toolchainKey: spec.toolchainKey,
    planKey: spec.planKey,
    family: spec.family,
    plan,
    sysrootUrl: `${planDirUrl}/${sysrootFile}`,
    sysrootBytes: null,
    sysrootGzip,
    archiveUrl,
    archiveBytes: null,
  };
}
