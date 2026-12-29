/**
 * Cortex-M CoreSight SWD debug register access.
 * Works over any probe implementing readMem32(addr) / writeMem32(addr, val).
 */

export const REG = {
  DHCSR: 0xe000edf0,
  DCRSR: 0xe000edf4,
  DCRDR: 0xe000edf8,
  DEMCR: 0xe000edfc,
  DFSR: 0xe000ed30,
  AIRCR: 0xe000ed0c,
  CFSR: 0xe000ed28,
  HFSR: 0xe000ed2c,
  MMFAR: 0xe000ed34,
  BFAR: 0xe000ed38,
  FP_CTRL: 0xe0002000,
  FP_COMP0: 0xe0002008,
};

const DHCSR_DBGKEY = 0xa05f0000;
const DHCSR_C_DEBUGEN = 1 << 0;
const DHCSR_C_HALT = 1 << 1;
const DHCSR_C_STEP = 1 << 2;
const DHCSR_S_REGRDY = 1 << 16;
const DHCSR_S_HALT = 1 << 17;

const AIRCR_VECTKEY = 0x05fa0000;
const AIRCR_SYSRESETREQ = 1 << 2;

const DEMCR_VC_CORERESET = 1 << 0;

const FP_CTRL_KEY = 1 << 1;
const FP_CTRL_ENABLE = 1 << 0;

export const CORE_REG_NAMES = [
  'r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7',
  'r8', 'r9', 'r10', 'r11', 'r12', 'sp', 'lr', 'pc', 'xpsr',
];

const CFSR_BITS = [
  [0, 'IACCVIOL (Instruction access violation)'],
  [1, 'DACCVIOL (Data access violation)'],
  [3, 'MUNSTKERR (MemManage unstacking fault)'],
  [4, 'MSTKERR (MemManage stacking fault)'],
  [5, 'MLSPERR (MemManage lazy FP state)'],
  [7, 'MMARVALID (MMFAR holds valid fault addr)'],
  [8, 'IBUSERR (Instruction bus error)'],
  [9, 'PRECISERR (Precise data bus error)'],
  [10, 'IMPRECISERR (Imprecise data bus error)'],
  [11, 'UNSTKERR (BusFault unstacking error)'],
  [12, 'STKERR (BusFault stacking error)'],
  [13, 'LSPERR (BusFault lazy FP state)'],
  [15, 'BFARVALID (BFAR holds valid fault addr)'],
  [16, 'UNDEFINSTR (Undefined instruction)'],
  [17, 'INVSTATE (Invalid EPSR state)'],
  [18, 'INVPC (Invalid PC load)'],
  [19, 'NOCP (No coprocessor)'],
  [24, 'UNALIGNED (Unaligned access)'],
  [25, 'DIVBYZERO (Divide by zero)'],
];

export function decodeFaultRegisters({ cfsr = 0, hfsr = 0, mmfar = 0, bfar = 0, dfsr = 0 }) {
  const reasons = [];
  for (const [bit, label] of CFSR_BITS) {
    if ((cfsr >>> bit) & 1) reasons.push(label);
  }
  if ((hfsr >>> 1) & 1) reasons.push('HFSR.VECTTBL (Vector table read fault)');
  if ((hfsr >>> 30) & 1) reasons.push('HFSR.FORCED (Escalated configurable fault)');
  if ((hfsr >>> 31) & 1) reasons.push('HFSR.DEBUGEVT (Debug event fault)');
  const mmValid = Boolean((cfsr >>> 7) & 1);
  const bfValid = Boolean((cfsr >>> 15) & 1);
  return {
    cfsr: cfsr >>> 0,
    hfsr: hfsr >>> 0,
    dfsr: dfsr >>> 0,
    mmfar: mmValid ? (mmfar >>> 0) : null,
    bfar: bfValid ? (bfar >>> 0) : null,
    reasons,
    hasFault: reasons.length > 0,
  };
}

export class CortexMDebug {
  constructor(probe) {
    this.probe = probe;
    this.maxBreakpoints = 0;
    this.fpbRev = 0;
    this.breakpoints = new Map(); // addr -> slot index
  }

  async init() {
    await this.probe.writeMem32(REG.DHCSR, DHCSR_DBGKEY | DHCSR_C_DEBUGEN);
    const fpCtrl = await this.probe.readMem32(REG.FP_CTRL);
    this.fpbRev = (fpCtrl >>> 28) & 0x0f;
    const numCode1 = (fpCtrl >>> 4) & 0x0f;
    const numCode2 = (fpCtrl >>> 12) & 0x07;
    this.maxBreakpoints = (numCode2 << 4) | numCode1;
    if (this.maxBreakpoints > 0) {
      await this.probe.writeMem32(REG.FP_CTRL, FP_CTRL_KEY | FP_CTRL_ENABLE);
    }
    return { maxBreakpoints: this.maxBreakpoints, fpbRev: this.fpbRev };
  }

  async isHalted() {
    const dhcsr = await this.probe.readMem32(REG.DHCSR);
    return (dhcsr & DHCSR_S_HALT) !== 0;
  }

  async halt() {
    await this.probe.writeMem32(REG.DHCSR, DHCSR_DBGKEY | DHCSR_C_DEBUGEN | DHCSR_C_HALT);
    for (let i = 0; i < 50; i++) {
      if (await this.isHalted()) return true;
    }
    return false;
  }

  async resume() {
    await this.probe.writeMem32(REG.DHCSR, DHCSR_DBGKEY | DHCSR_C_DEBUGEN);
  }

  async step() {
    if (!(await this.isHalted())) await this.halt();
    await this.probe.writeMem32(REG.DHCSR, DHCSR_DBGKEY | DHCSR_C_DEBUGEN | DHCSR_C_STEP);
    for (let i = 0; i < 50; i++) {
      if (await this.isHalted()) return true;
    }
    return false;
  }

  async resetHalt() {
    await this.probe.writeMem32(REG.DEMCR, DEMCR_VC_CORERESET);
    await this.probe.writeMem32(REG.AIRCR, AIRCR_VECTKEY | AIRCR_SYSRESETREQ);
    for (let i = 0; i < 50; i++) {
      if (await this.isHalted()) return true;
    }
    return false;
  }

  async resetRun() {
    await this.probe.writeMem32(REG.DEMCR, 0);
    await this.probe.writeMem32(REG.DHCSR, DHCSR_DBGKEY);
    await this.probe.writeMem32(REG.AIRCR, AIRCR_VECTKEY | AIRCR_SYSRESETREQ);
  }

  async readRegister(regNum) {
    await this.probe.writeMem32(REG.DCRSR, regNum & 0x1f);
    for (let i = 0; i < 20; i++) {
      const dhcsr = await this.probe.readMem32(REG.DHCSR);
      if (dhcsr & DHCSR_S_REGRDY) {
        return (await this.probe.readMem32(REG.DCRDR)) >>> 0;
      }
    }
    throw new Error(`DCRSR timeout reading register ${regNum}`);
  }

  async writeRegister(regNum, value) {
    await this.probe.writeMem32(REG.DCRDR, value >>> 0);
    await this.probe.writeMem32(REG.DCRSR, (1 << 16) | (regNum & 0x1f));
    for (let i = 0; i < 20; i++) {
      const dhcsr = await this.probe.readMem32(REG.DHCSR);
      if (dhcsr & DHCSR_S_REGRDY) return;
    }
    throw new Error(`DCRSR timeout writing register ${regNum}`);
  }

  async readRegisters() {
    const out = {};
    for (let i = 0; i < CORE_REG_NAMES.length; i++) {
      out[CORE_REG_NAMES[i]] = await this.readRegister(i);
    }
    return out;
  }

  async readFaults() {
    const [cfsr, hfsr, mmfar, bfar, dfsr] = await Promise.all([
      this.probe.readMem32(REG.CFSR),
      this.probe.readMem32(REG.HFSR),
      this.probe.readMem32(REG.MMFAR),
      this.probe.readMem32(REG.BFAR),
      this.probe.readMem32(REG.DFSR),
    ]);
    return decodeFaultRegisters({ cfsr, hfsr, mmfar, bfar, dfsr });
  }

  async setBreakpoint(addr) {
    const clean = (addr >>> 0) & ~1;
    if (this.breakpoints.has(clean)) return this.breakpoints.get(clean);
    if (this.maxBreakpoints <= 0) throw new Error('Target reports 0 FPB hardware breakpoints');
    const used = new Set(this.breakpoints.values());
    let slot = -1;
    for (let i = 0; i < this.maxBreakpoints; i++) {
      if (!used.has(i)) { slot = i; break; }
    }
    if (slot === -1) throw new Error(`All ${this.maxBreakpoints} hardware breakpoints are in use`);
    let val;
    if (this.fpbRev >= 1) {
      // FPB v2: bit 0 enables, bits [31:1] hold full address
      val = (clean | 1) >>> 0;
    } else {
      // FPB v1: half-word match in REPLACE[31:30], addr[28:2], enable bit 0
      const replace = (addr & 2) ? 0x80000000 : 0x40000000;
      val = (replace | (clean & 0x1ffffffc) | 1) >>> 0;
    }
    await this.probe.writeMem32(REG.FP_COMP0 + slot * 4, val);
    this.breakpoints.set(clean, slot);
    return slot;
  }

  async clearBreakpoint(addr) {
    const clean = (addr >>> 0) & ~1;
    const slot = this.breakpoints.get(clean);
    if (slot === undefined) return false;
    await this.probe.writeMem32(REG.FP_COMP0 + slot * 4, 0);
    this.breakpoints.delete(clean);
    return true;
  }

  async clearBreakpoints() {
    for (let i = 0; i < this.maxBreakpoints; i++) {
      await this.probe.writeMem32(REG.FP_COMP0 + i * 4, 0);
    }
    this.breakpoints.clear();
  }
}
