/**
 * WebUSB SEGGER J-Link SWD probe driver.
 * Sends raw SWD command sequences over J-Link bulk USB endpoints to read and
 * write Cortex-M memory (no vendor DLL, no backend, no flash loader).
 */

export const JLINK_FILTERS = [
  { vendorId: 0x1366 }, // SEGGER J-Link
];

const EMU_CMD_GET_VERSION = 0x01;
const EMU_CMD_SET_SPEED = 0x05;
const EMU_CMD_SELECT_IF = 0xc7;
const EMU_CMD_SWD_IO = 0xcf;
const EMU_IF_SWD = 1;

// ARM DP/AP register addresses
const DP_IDCODE = 0x00;
const DP_ABORT = 0x00;
const DP_CTRL_STAT = 0x04;
const DP_SELECT = 0x08;
const AP_CSW = 0x00;
const AP_TAR = 0x04;
const AP_DRW = 0x0c;

const SWD_ACK_OK = 0x01;

function parity32(v) {
  let x = v >>> 0;
  x ^= x >>> 16;
  x ^= x >>> 8;
  x ^= x >>> 4;
  return (0x6996 >>> (x & 0xf)) & 1;
}

function swdRequestByte(isAP, isRead, addr) {
  const a2 = (addr >> 2) & 1;
  const a3 = (addr >> 3) & 1;
  const p = (isAP ? 1 : 0) ^ (isRead ? 1 : 0) ^ a2 ^ a3;
  return 0x81 | (isAP ? 0x02 : 0) | (isRead ? 0x04 : 0) | (a2 << 3) | (a3 << 4) | (p << 5);
}

export class JLinkProbe {
  constructor(device) {
    this.device = device;
    this.kind = 'jlink';
    this.epIn = null;
    this.epOut = null;
    this.coreIdValue = null;
    this.versionText = '';
    this._lastCsw = null;
    this._lastSelect = null;
  }

  static async request() {
    if (!navigator?.usb) {
      throw new Error('WebUSB API is not available in this browser (use Chrome, Edge, or Opera over HTTPS/localhost)');
    }
    const device = await navigator.usb.requestDevice({ filters: JLINK_FILTERS });
    const probe = new JLinkProbe(device);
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
    if (!inEp || !outEp) throw new Error('J-Link bulk endpoints not found');
    this.epIn = inEp.endpointNumber;
    this.epOut = outEp.endpointNumber;

    // Query firmware version string
    try {
      await this.device.transferOut(this.epOut, new Uint8Array([EMU_CMD_GET_VERSION]));
      const lenBuf = await this.recv(2);
      const len = new DataView(lenBuf.buffer, lenBuf.byteOffset, 2).getUint16(0, true);
      if (len > 0 && len < 256) {
        const sBuf = await this.recv(len);
        this.versionText = new TextDecoder().decode(sBuf).replace(/\0+$/, '');
      }
    } catch { /* non-fatal */ }

    // Select SWD interface
    await this.device.transferOut(this.epOut, new Uint8Array([EMU_CMD_SELECT_IF, EMU_IF_SWD]));
    await this.recv(4);

    // Set 1000 kHz SWD speed
    const speedPkt = new Uint8Array([EMU_CMD_SET_SPEED, 0xe8, 0x03]);
    await this.device.transferOut(this.epOut, speedPkt);

    // JTAG-to-SWD switch sequence (50+ clocks high, 0xE79E, 50+ clocks high, 8 idle)
    const dir = new Uint8Array(18).fill(0xff);
    const out = new Uint8Array([
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0x9e, 0xe7,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0x00, 0x00,
    ]);
    await this.swdIo(144, dir, out);

    this.coreIdValue = await this.dpRead(DP_IDCODE);
    await this.dpWrite(DP_ABORT, 0x1e);
    await this.dpWrite(DP_CTRL_STAT, 0x50000000); // CSYSPWRUPREQ | CDBGPWRUPREQ
    for (let i = 0; i < 20; i++) {
      const st = await this.dpRead(DP_CTRL_STAT);
      if ((st & 0xa0000000) === 0xa0000000) break;
    }
    return this;
  }

  async close() {
    try {
      if (this.device.opened) await this.device.close();
    } catch { /* ignore */ }
  }

  async recv(length) {
    const res = await this.device.transferIn(this.epIn, length);
    if (res.status !== 'ok') throw new Error(`J-Link USB transferIn failed: ${res.status}`);
    return new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
  }

  async swdIo(numBits, dirBytes, outBytes) {
    const nBytes = Math.ceil(numBits / 8);
    const pkt = new Uint8Array(4 + nBytes * 2);
    pkt[0] = EMU_CMD_SWD_IO;
    pkt[1] = 0x00;
    new DataView(pkt.buffer).setUint16(2, numBits, true);
    pkt.set(dirBytes.subarray(0, nBytes), 4);
    pkt.set(outBytes.subarray(0, nBytes), 4 + nBytes);
    await this.device.transferOut(this.epOut, pkt);
    const data = await this.recv(nBytes + 1);
    return data.subarray(0, nBytes);
  }

  async _swdTransfer(isAP, isRead, addr, value = 0) {
    const req = swdRequestByte(isAP, isRead, addr);
    if (isRead) {
      // 8 req (out) + 1 trn (in) + 3 ack (in) + 32 data (in) + 1 parity (in) + 1 trn (out) + 8 idle (out) = 54 bits
      const dir = new Uint8Array([0xff, 0x00, 0x00, 0x00, 0x00, 0xe0, 0xff]);
      const out = new Uint8Array([req, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
      const rx = await this.swdIo(54, dir, out);
      const ack = (rx[1] >> 1) & 0x07;
      if (ack !== SWD_ACK_OK) throw new Error(`J-Link SWD read ACK=0x${ack.toString(16)}`);
      let val = 0;
      for (let i = 0; i < 32; i++) {
        const bitPos = 12 + i;
        const bit = (rx[bitPos >> 3] >> (bitPos & 7)) & 1;
        val |= bit << i;
      }
      return val >>> 0;
    }
    // Write: 8 req (out) + 1 trn (in) + 3 ack (in) + 1 trn (out) + 32 data (out) + 1 parity (out) + 8 idle (out) = 54 bits
    const dir = new Uint8Array([0xff, 0xf0, 0xff, 0xff, 0xff, 0xff, 0xff]);
    const out = new Uint8Array(7);
    out[0] = req;
    const v = value >>> 0;
    for (let i = 0; i < 32; i++) {
      const bit = (v >>> i) & 1;
      const bitPos = 13 + i;
      out[bitPos >> 3] |= bit << (bitPos & 7);
    }
    if (parity32(v)) {
      const pPos = 45;
      out[pPos >> 3] |= 1 << (pPos & 7);
    }
    const rx = await this.swdIo(54, dir, out);
    const ack = (rx[1] >> 1) & 0x07;
    if (ack !== SWD_ACK_OK) throw new Error(`J-Link SWD write ACK=0x${ack.toString(16)}`);
    return 0;
  }

  async dpRead(addr) { return this._swdTransfer(false, true, addr, 0); }
  async dpWrite(addr, val) { return this._swdTransfer(false, false, addr, val); }

  async _selectAp(ap, reg) {
    const sel = ((ap & 0xff) << 24) | (reg & 0xf0);
    if (this._lastSelect !== sel) {
      await this.dpWrite(DP_SELECT, sel);
      this._lastSelect = sel;
    }
  }

  async apRead(addr) {
    await this._selectAp(0, addr);
    await this._swdTransfer(true, true, addr, 0); // posted read
    return this.dpRead(0x0c); // RDBUFF
  }

  async apWrite(addr, val) {
    await this._selectAp(0, addr);
    await this._swdTransfer(true, false, addr, val);
  }

  async _ensureCsw32() {
    const csw = 0x23000012; // 32-bit, auto-increment single
    if (this._lastCsw !== csw) {
      await this.apWrite(AP_CSW, csw);
      this._lastCsw = csw;
    }
  }

  async readMem32(addr) {
    await this._ensureCsw32();
    await this.apWrite(AP_TAR, addr >>> 0);
    return this.apRead(AP_DRW);
  }

  async writeMem32(addr, value) {
    await this._ensureCsw32();
    await this.apWrite(AP_TAR, addr >>> 0);
    await this.apWrite(AP_DRW, value >>> 0);
  }

  async readMem(addr, length) {
    const out = new Uint8Array(length);
    const dv = new DataView(out.buffer);
    let offset = 0;
    while (offset + 4 <= length) {
      dv.setUint32(offset, await this.readMem32((addr + offset) >>> 0), true);
      offset += 4;
    }
    if (offset < length) {
      const word = await this.readMem32((addr + offset) >>> 0);
      for (let i = 0; offset + i < length; i++) out[offset + i] = (word >>> (i * 8)) & 0xff;
    }
    return out;
  }

  async writeMem(addr, data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    let offset = 0;
    while (offset + 4 <= bytes.length) {
      const w = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
      await this.writeMem32((addr + offset) >>> 0, w);
      offset += 4;
    }
    if (offset < bytes.length) {
      let w = await this.readMem32((addr + offset) >>> 0);
      for (let i = 0; offset + i < bytes.length; i++) {
        w = (w & ~(0xff << (i * 8))) | (bytes[offset + i] << (i * 8));
      }
      await this.writeMem32((addr + offset) >>> 0, w);
    }
  }
}
