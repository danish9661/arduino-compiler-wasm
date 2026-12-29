/**
 * WebUSB ST-LINK (V2 / V2-1 / V3) SWD probe driver.
 * Talks directly to the ST-LINK USB bulk endpoints to read/write Cortex-M
 * memory and control SWD debug sessions with no backend or flash loader.
 */

export const STLINK_FILTERS = [
  { vendorId: 0x0483, productId: 0x3748 }, // ST-LINK/V2
  { vendorId: 0x0483, productId: 0x374b }, // ST-LINK/V2-1
  { vendorId: 0x0483, productId: 0x3752 }, // ST-LINK/V2-1 (no MSD)
  { vendorId: 0x0483, productId: 0x374e }, // ST-LINK/V3E
  { vendorId: 0x0483, productId: 0x374f }, // ST-LINK/V3S
  { vendorId: 0x0483, productId: 0x3753 }, // ST-LINK/V3 dual VCP
  { vendorId: 0x0483, productId: 0x3754 }, // ST-LINK/V3SET
];

const STLINK_GET_VERSION = 0xf1;
const STLINK_DEBUG_COMMAND = 0xf2;
const STLINK_DFU_COMMAND = 0xf3;
const STLINK_GET_CURRENT_MODE = 0xf5;
const STLINK_GET_VERSION_EXT = 0xfb;

const STLINK_DEV_DFU_MODE = 0x00;
const STLINK_DEV_MASS_MODE = 0x01;
const STLINK_DEV_DEBUG_MODE = 0x02;

const STLINK_DEBUG_ENTER_JTAGRESET = 0x00;
const STLINK_DEBUG_ENTER_SWD_NO_RESET = 0xa3;
const STLINK_DEBUG_EXIT = 0x21;
const STLINK_DEBUG_READCOREID = 0x22;
const STLINK_DEBUG_RESETSYS = 0x03;
const STLINK_DEBUG_READMEM_32BIT = 0x07;
const STLINK_DEBUG_WRITEMEM_32BIT = 0x08;
const STLINK_DEBUG_READMEM_8BIT = 0x0c;
const STLINK_DEBUG_WRITEMEM_8BIT = 0x0d;
const STLINK_DEBUG_APIV2_ENTER = 0x30;
const STLINK_DEBUG_APIV2_GETLASTRWSTATUS = 0x3b;
const STLINK_DEBUG_APIV2_READDEBUGREG = 0x36;
const STLINK_DEBUG_APIV2_WRITEDEBUGREG = 0x35;
const STLINK_DEBUG_APIV2_SWD_SET_FREQ = 0x43;

const STLINK_DFU_EXIT = 0x07;
const STLINK_DEBUG_ERR_OK = 0x80;

export class StLinkProbe {
  constructor(device) {
    this.device = device;
    this.kind = 'stlink';
    this.epIn = null;
    this.epOut = null;
    this.version = null;
    this.coreIdValue = null;
    this.maxBlock = 1024;
  }

  static async request() {
    if (!navigator?.usb) {
      throw new Error('WebUSB API is not available in this browser (use Chrome, Edge, or Opera over HTTPS/localhost)');
    }
    const device = await navigator.usb.requestDevice({ filters: STLINK_FILTERS });
    const probe = new StLinkProbe(device);
    await probe.open();
    return probe;
  }

  async open() {
    if (!this.device.opened) await this.device.open();
    if (!this.device.configuration) await this.device.selectConfiguration(1);
    const iface = this.device.configuration.interfaces[0];
    await this.device.claimInterface(iface.interfaceNumber);

    const alt = iface.alternate;
    const inEp = alt.endpoints.find((e) => e.direction === 'in' && e.type === 'bulk');
    const outEp = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
    if (!inEp || !outEp) throw new Error('ST-LINK bulk endpoints not found');
    this.epIn = inEp.endpointNumber;
    this.epOut = outEp.endpointNumber;

    // Query version
    const ver = await this.cmd([STLINK_GET_VERSION], 6);
    const b0 = ver[0];
    const b1 = ver[1];
    this.version = {
      stlink: (b0 >> 4) & 0x0f,
      jtag: ((b0 & 0x0f) << 2) | ((b1 >> 6) & 0x03),
      swim: b1 & 0x3f,
    };

    // Leave DFU mode if needed
    const mode = await this.cmd([STLINK_GET_CURRENT_MODE], 2);
    if (mode[0] === STLINK_DEV_DFU_MODE) {
      await this.send([STLINK_DFU_COMMAND, STLINK_DFU_EXIT]);
    } else if (mode[0] === STLINK_DEV_DEBUG_MODE) {
      await this.send([STLINK_DEBUG_COMMAND, STLINK_DEBUG_EXIT]);
    }

    // Enter SWD mode
    const enterCmd = this.version.stlink >= 2 ? STLINK_DEBUG_APIV2_ENTER : 0x20;
    await this.cmd([STLINK_DEBUG_COMMAND, enterCmd, STLINK_DEBUG_ENTER_SWD_NO_RESET], 2);

    // Optional: set 1.8 MHz SWD clock on V2 (best-effort)
    if (this.version.stlink === 2) {
      try {
        await this.cmd([STLINK_DEBUG_COMMAND, STLINK_DEBUG_APIV2_SWD_SET_FREQ, 0x01, 0x00], 2);
      } catch { /* ignore older firmware */ }
    }

    // Read Core ID
    this.coreIdValue = await this.coreId();
    return this;
  }

  async close() {
    try {
      if (this.device.opened) {
        await this.send([STLINK_DEBUG_COMMAND, STLINK_DEBUG_EXIT]);
      }
    } catch { /* ignore */ }
    try {
      if (this.device.opened) await this.device.close();
    } catch { /* ignore */ }
  }

  async send(bytes) {
    const pkt = new Uint8Array(16);
    pkt.set(bytes);
    await this.device.transferOut(this.epOut, pkt);
  }

  async recv(length) {
    const res = await this.device.transferIn(this.epIn, length);
    if (res.status !== 'ok') throw new Error(`ST-LINK USB transferIn failed: ${res.status}`);
    return new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
  }

  async cmd(bytes, rxLen = 0, txData = null) {
    await this.send(bytes);
    if (txData && txData.byteLength > 0) {
      await this.device.transferOut(this.epOut, txData);
    }
    if (rxLen > 0) return this.recv(rxLen);
    return new Uint8Array(0);
  }

  async coreId() {
    const r = await this.cmd([STLINK_DEBUG_COMMAND, STLINK_DEBUG_READCOREID], 4);
    const dv = new DataView(r.buffer, r.byteOffset, r.byteLength);
    return dv.getUint32(0, true) >>> 0;
  }

  async lastRwStatus() {
    if (this.version?.stlink >= 2) {
      const r = await this.cmd([STLINK_DEBUG_COMMAND, STLINK_DEBUG_APIV2_GETLASTRWSTATUS], 2);
      if (r[0] !== STLINK_DEBUG_ERR_OK) {
        throw new Error(`ST-LINK RW error 0x${r[0].toString(16).padStart(2, '0')}`);
      }
    }
  }

  async readMem32(addr) {
    const buf = await this.readMem(addr >>> 0, 4);
    return new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0, true) >>> 0;
  }

  async writeMem32(addr, value) {
    const payload = new Uint8Array(4);
    new DataView(payload.buffer).setUint32(0, value >>> 0, true);
    await this.writeMem(addr >>> 0, payload);
  }

  async readMem(addr, length) {
    const out = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const curAddr = (addr + offset) >>> 0;
      const chunk = Math.min(length - offset, this.maxBlock);
      const aligned = (curAddr & 3) === 0 && (chunk & 3) === 0;
      const op = aligned ? STLINK_DEBUG_READMEM_32BIT : STLINK_DEBUG_READMEM_8BIT;
      const pkt = new Uint8Array(8);
      const dv = new DataView(pkt.buffer);
      pkt[0] = STLINK_DEBUG_COMMAND;
      pkt[1] = op;
      dv.setUint32(2, curAddr, true);
      dv.setUint16(6, chunk, true);
      const data = await this.cmd(pkt, chunk);
      out.set(data.subarray(0, chunk), offset);
      offset += chunk;
    }
    return out;
  }

  async writeMem(addr, data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    let offset = 0;
    while (offset < bytes.length) {
      const curAddr = (addr + offset) >>> 0;
      const chunk = Math.min(bytes.length - offset, this.maxBlock);
      const aligned = (curAddr & 3) === 0 && (chunk & 3) === 0;
      const op = aligned ? STLINK_DEBUG_WRITEMEM_32BIT : STLINK_DEBUG_WRITEMEM_8BIT;
      const pkt = new Uint8Array(8);
      const dv = new DataView(pkt.buffer);
      pkt[0] = STLINK_DEBUG_COMMAND;
      pkt[1] = op;
      dv.setUint32(2, curAddr, true);
      dv.setUint16(6, chunk, true);
      const slice = bytes.subarray(offset, offset + chunk);
      await this.cmd(pkt, 0, slice);
      offset += chunk;
    }
  }

  async resetSys() {
    await this.cmd([STLINK_DEBUG_COMMAND, STLINK_DEBUG_RESETSYS], 2);
  }
}

export async function readStLinkVersionExt(probe) {
  try {
    const r = await probe.cmd([STLINK_GET_VERSION_EXT], 12);
    return { major: r[0], swim: r[1], jtag: r[2], msd: r[3], bridge: r[4] };
  } catch {
    return null;
  }
}
