/**
 * High-level SWD debug session controller combining a WebUSB probe
 * (ST-LINK or J-Link), CortexMDebug register control, and ELF symbol resolution.
 */
import { CortexMDebug } from './swd-cpu.js';
import { parseElfSymbols } from './elf-analysis.js';

export function resolveSymbolForPc(pc, symbols = []) {
  const addr = (pc >>> 0) & ~1;
  let best = null;
  for (const s of symbols) {
    const sAddr = (s.addr >>> 0) & ~1;
    if (sAddr <= addr && (!best || sAddr > ((best.addr >>> 0) & ~1))) {
      best = s;
    }
  }
  if (!best) return null;
  const offset = addr - ((best.addr >>> 0) & ~1);
  if (best.size && offset > best.size) return null;
  return { name: best.name, addr: best.addr >>> 0, offset, section: best.section ?? '' };
}

export class SwdSession {
  constructor() {
    this.probe = null;
    this.cpu = null;
    this.symbols = [];
    this.pollTimer = null;
  }

  get connected() {
    return Boolean(this.probe && this.cpu);
  }

  setElfBytes(elfBytes) {
    if (!elfBytes) { this.symbols = []; return; }
    try {
      this.symbols = parseElfSymbols(new Uint8Array(elfBytes));
    } catch {
      this.symbols = [];
    }
  }

  async connect(kind = 'stlink') {
    if (this.connected) await this.disconnect();
    if (kind === 'jlink') {
      const { JLinkProbe } = await import('./jlink.js');
      this.probe = await JLinkProbe.request();
    } else {
      const { StLinkProbe } = await import('./stlink.js');
      this.probe = await StLinkProbe.request();
    }
    this.cpu = new CortexMDebug(this.probe);
    const info = await this.cpu.init();
    return {
      kind: this.probe.kind,
      coreId: `0x${(this.probe.coreIdValue >>> 0).toString(16).padStart(8, '0')}`,
      ...info,
    };
  }

  async disconnect() {
    this.stopPolling();
    if (this.probe) {
      await this.probe.close();
    }
    this.probe = null;
    this.cpu = null;
  }

  _require() {
    if (!this.cpu || !this.probe) throw new Error('SWD probe not connected');
  }

  async halt() {
    this._require();
    const ok = await this.cpu.halt();
    const regs = ok ? await this.readRegs() : null;
    return { halted: ok, regs };
  }

  async resume() {
    this._require();
    await this.cpu.resume();
    return { halted: false };
  }

  async step() {
    this._require();
    const ok = await this.cpu.step();
    const regs = ok ? await this.readRegs() : null;
    return { halted: ok, regs };
  }

  async resetHalt() {
    this._require();
    const ok = await this.cpu.resetHalt();
    return { halted: ok, regs: ok ? await this.readRegs() : null };
  }

  async resetRun() {
    this._require();
    await this.cpu.resetRun();
    return { halted: false };
  }

  async readRegs() {
    this._require();
    const raw = await this.cpu.readRegisters();
    const hex = {};
    for (const [k, v] of Object.entries(raw)) {
      hex[k] = `0x${(v >>> 0).toString(16).padStart(8, '0')}`;
    }
    const sym = resolveSymbolForPc(raw.pc, this.symbols);
    return { raw, hex, pcSymbol: sym };
  }

  async decodeFaults() {
    this._require();
    return this.cpu.readFaults();
  }

  async readMem32(addr) {
    this._require();
    return this.probe.readMem32(addr >>> 0);
  }

  async writeMem32(addr, val) {
    this._require();
    await this.probe.writeMem32(addr >>> 0, val >>> 0);
  }

  async readMem(addr, len) {
    this._require();
    return this.probe.readMem(addr >>> 0, len);
  }

  async setBreakpoint(addr) {
    this._require();
    const parsed = typeof addr === 'string' ? Number.parseInt(addr, addr.startsWith('0x') ? 16 : 10) : Number(addr);
    const slot = await this.cpu.setBreakpoint(parsed);
    return { addr: `0x${(parsed >>> 0).toString(16).padStart(8, '0')}`, slot };
  }

  async clearBreakpoint(addr) {
    this._require();
    const parsed = typeof addr === 'string' ? Number.parseInt(addr, addr.startsWith('0x') ? 16 : 10) : Number(addr);
    return this.cpu.clearBreakpoint(parsed);
  }

  async clearBreakpoints() {
    this._require();
    await this.cpu.clearBreakpoints();
  }

  startPolling(onStop, intervalMs = 150) {
    this.stopPolling();
    let lastHalted = false;
    this.pollTimer = setInterval(async () => {
      if (!this.cpu) return;
      try {
        const halted = await this.cpu.isHalted();
        if (halted && !lastHalted) {
          const regs = await this.readRegs();
          onStop?.(regs);
        }
        lastHalted = halted;
      } catch { /* ignore transient USB disconnect */ }
    }, intervalMs);
  }

  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
