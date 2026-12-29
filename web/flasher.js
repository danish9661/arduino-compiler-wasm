/**
 * Browser Web Serial firmware flasher for AVR (STK500v1 over Intel HEX) and
 * ESP32 (ROM serial bootloader SLIP protocol for merged.bin / app.bin).
 */

export function parseIntelHex(hexText) {
  const bytes = [];
  let extAddr = 0;
  let maxAddr = 0;
  for (const rawLine of String(hexText ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith(':')) continue;
    const len = Number.parseInt(line.slice(1, 3), 16);
    const addr = Number.parseInt(line.slice(3, 7), 16);
    const type = Number.parseInt(line.slice(7, 9), 16);
    if (type === 0x00) {
      const base = extAddr + addr;
      for (let i = 0; i < len; i++) {
        bytes[base + i] = Number.parseInt(line.slice(9 + i * 2, 11 + i * 2), 16);
      }
      if (base + len > maxAddr) maxAddr = base + len;
    } else if (type === 0x01) {
      break;
    } else if (type === 0x02) {
      extAddr = Number.parseInt(line.slice(9, 13), 16) << 4;
    } else if (type === 0x04) {
      extAddr = Number.parseInt(line.slice(9, 13), 16) << 16;
    }
  }
  const out = new Uint8Array(maxAddr);
  out.fill(0xff);
  for (let i = 0; i < maxAddr; i++) {
    if (bytes[i] !== undefined) out[i] = bytes[i];
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function slipEncode(pkt) {
  const out = [0xc0];
  for (const b of pkt) {
    if (b === 0xc0) out.push(0xdb, 0xdc);
    else if (b === 0xdb) out.push(0xdb, 0xdd);
    else out.push(b);
  }
  out.push(0xc0);
  return new Uint8Array(out);
}

function espCmdPacket(op, data, chk = 0) {
  const buf = new Uint8Array(8 + data.length);
  const dv = new DataView(buf.buffer);
  buf[0] = 0x00; // request
  buf[1] = op;
  dv.setUint16(2, data.length, true);
  dv.setUint32(4, chk >>> 0, true);
  buf.set(data, 8);
  return slipEncode(buf);
}

function espChecksum(data) {
  let c = 0xef;
  for (let i = 0; i < data.length; i++) c ^= data[i];
  return c >>> 0;
}

async function readExact(reader, count, timeoutMs = 1500) {
  const out = [];
  const deadline = Date.now() + timeoutMs;
  while (out.length < count && Date.now() < deadline) {
    const { value, done } = await Promise.race([
      reader.read(),
      sleep(Math.max(50, deadline - Date.now())).then(() => ({ value: null, done: false })),
    ]);
    if (done) break;
    if (value) for (const b of value) out.push(b);
  }
  return new Uint8Array(out);
}

async function flashAvrStk500(port, hexBytes, onProgress) {
  await port.open({ baudRate: 115200 });
  const writer = port.writable.getWriter();
  const reader = port.readable.getReader();
  try {
    // Pulse DTR/RTS to trigger Arduino bootloader
    await port.setSignals({ dataTerminalReady: false, requestToSend: false });
    await sleep(100);
    await port.setSignals({ dataTerminalReady: true, requestToSend: true });
    await sleep(250);

    // Sync (0x30 0x20 -> 0x14 0x10)
    let synced = false;
    for (let i = 0; i < 6; i++) {
      await writer.write(new Uint8Array([0x30, 0x20]));
      const r = await readExact(reader, 2, 300);
      if (r[0] === 0x14 && r[1] === 0x10) { synced = true; break; }
      await sleep(80);
    }
    if (!synced) throw new Error('STK500 sync failed (check board/bootloader)');

    await writer.write(new Uint8Array([0x50, 0x20])); // ENTER_PROGMODE
    await readExact(reader, 2, 500);

    const image = parseIntelHex(new TextDecoder().decode(hexBytes));
    const pageSize = 128;
    const totalPages = Math.ceil(image.length / pageSize);
    for (let p = 0; p < totalPages; p++) {
      const addrWords = (p * pageSize) >> 1;
      await writer.write(new Uint8Array([0x55, addrWords & 0xff, (addrWords >> 8) & 0xff, 0x20]));
      await readExact(reader, 2, 500);

      const page = new Uint8Array(pageSize);
      page.fill(0xff);
      page.set(image.subarray(p * pageSize, (p + 1) * pageSize));
      const cmd = new Uint8Array(5 + pageSize);
      cmd[0] = 0x64; // PROG_PAGE
      cmd[1] = (pageSize >> 8) & 0xff;
      cmd[2] = pageSize & 0xff;
      cmd[3] = 0x46; // 'F' Flash
      cmd.set(page, 4);
      cmd[4 + pageSize] = 0x20;
      await writer.write(cmd);
      await readExact(reader, 2, 1000);
      onProgress(Math.round(((p + 1) / totalPages) * 100), `Flashing AVR page ${p + 1}/${totalPages}`);
    }

    await writer.write(new Uint8Array([0x51, 0x20])); // LEAVE_PROGMODE
    await readExact(reader, 2, 500);
  } finally {
    reader.releaseLock();
    writer.releaseLock();
    await port.close();
  }
}

async function flashEsp32Rom(port, binBytes, offset, onProgress) {
  await port.open({ baudRate: 115200 });
  const writer = port.writable.getWriter();
  const reader = port.readable.getReader();
  try {
    // Enter ESP32 ROM bootloader via DTR/RTS sequence
    await port.setSignals({ dataTerminalReady: false, requestToSend: true });
    await sleep(100);
    await port.setSignals({ dataTerminalReady: true, requestToSend: false });
    await sleep(50);
    await port.setSignals({ dataTerminalReady: false });

    const syncPayload = new Uint8Array(36);
    syncPayload.set([0x07, 0x07, 0x12, 0x20], 0);
    syncPayload.fill(0x55, 4);
    let synced = false;
    for (let i = 0; i < 8; i++) {
      await writer.write(espCmdPacket(0x08, syncPayload));
      const resp = await readExact(reader, 10, 250);
      if (resp.length >= 4) { synced = true; break; }
      await sleep(80);
    }
    if (!synced) throw new Error('ESP32 ROM bootloader sync failed (hold BOOT if needed)');

    // SPI_ATTACH (0x0D)
    await writer.write(espCmdPacket(0x0d, new Uint8Array(8)));
    await readExact(reader, 12, 500);

    const blockSize = 1024;
    const numBlocks = Math.ceil(binBytes.length / blockSize);
    const begin = new Uint8Array(16);
    const bdv = new DataView(begin.buffer);
    bdv.setUint32(0, binBytes.length, true);
    bdv.setUint32(4, numBlocks, true);
    bdv.setUint32(8, blockSize, true);
    bdv.setUint32(12, offset, true);
    onProgress(5, 'Erasing ESP32 flash…');
    await writer.write(espCmdPacket(0x02, begin));
    await readExact(reader, 12, 10000);

    for (let seq = 0; seq < numBlocks; seq++) {
      const chunk = new Uint8Array(blockSize);
      chunk.fill(0xff);
      chunk.set(binBytes.subarray(seq * blockSize, (seq + 1) * blockSize));
      const pkt = new Uint8Array(16 + blockSize);
      const pdv = new DataView(pkt.buffer);
      pdv.setUint32(0, blockSize, true);
      pdv.setUint32(4, seq, true);
      pdv.setUint32(8, 0, true);
      pdv.setUint32(12, 0, true);
      pkt.set(chunk, 16);
      await writer.write(espCmdPacket(0x03, pkt, espChecksum(chunk)));
      await readExact(reader, 12, 2000);
      if (seq % 16 === 0 || seq === numBlocks - 1) {
        onProgress(5 + Math.round(((seq + 1) / numBlocks) * 95), `Flashing ESP32 ${seq + 1}/${numBlocks}`);
      }
    }

    // FLASH_END (reboot = 1)
    const end = new Uint8Array(4);
    new DataView(end.buffer).setUint32(0, 1, true);
    await writer.write(espCmdPacket(0x04, end));
  } finally {
    reader.releaseLock();
    writer.releaseLock();
    await port.close();
  }
}

export async function flashResultViaWebSerial(result, onProgress = () => {}) {
  if (!result?.ok) throw new Error('Build must succeed before flashing');
  if (!navigator?.serial) {
    throw new Error('Web Serial API is not available in this browser (use Chrome or Edge over HTTPS/localhost)');
  }
  const family = result.family;
  if (family !== 'avr' && family !== 'esp32') {
    throw new Error(`Direct UART flashing is supported for AVR and ESP32; for ${family}, download the ${result.packaged?.name ?? 'firmware'} file and copy to the bootloader drive`);
  }
  const port = await navigator.serial.requestPort();
  if (family === 'avr') {
    const hexBytes = result.packaged?.bytes ?? result.artifact?.bytes;
    if (!hexBytes) throw new Error('No AVR .hex artifact available');
    await flashAvrStk500(port, new Uint8Array(hexBytes), onProgress);
    return { family: 'avr', bytes: hexBytes.byteLength };
  }
  const merged = result.merged?.bytes;
  if (merged) {
    await flashEsp32Rom(port, new Uint8Array(merged), 0x0, onProgress);
    return { family: 'esp32', offset: 0x0, bytes: merged.byteLength };
  }
  const appBin = result.packaged?.bytes;
  if (!appBin) throw new Error('No ESP32 .bin artifact available');
  await flashEsp32Rom(port, new Uint8Array(appBin), 0x10000, onProgress);
  return { family: 'esp32', offset: 0x10000, bytes: appBin.byteLength };
}

export async function extractStm32Binary(result) {
  if (!result?.ok) throw new Error('Build must succeed before flashing');
  if (result.packaged?.name?.endsWith('.bin') && result.packaged?.bytes) {
    return { bytes: new Uint8Array(result.packaged.bytes), baseAddress: 0x08000000 };
  }
  const elfBytes = result.artifact?.bytes;
  if (!elfBytes) throw new Error('No STM32 ELF or .bin artifact available');
  const { parseELF, flashSections, binaryImage } = await import('./elf-package.js');
  const elf = parseELF(new Uint8Array(elfBytes));
  const sections = flashSections(elf, { flashBase: 0x08000000 });
  const baseAddress = sections.length ? Math.min(...sections.map((s) => s.addr)) : 0x08000000;
  return { bytes: binaryImage(sections), baseAddress };
}

export async function flashStm32ViaWebUsb(result, probeOrKind = 'stlink', onProgress = () => {}) {
  const { bytes, baseAddress } = await extractStm32Binary(result);
  const { flashStm32Binary } = await import('./stm32-flash.js');
  let probe = null;
  let owned = false;
  if (typeof probeOrKind === 'string') {
    owned = true;
    if (probeOrKind === 'jlink') {
      const { JLinkProbe } = await import('./jlink.js');
      probe = await JLinkProbe.request();
    } else {
      const { StLinkProbe } = await import('./stlink.js');
      probe = await StLinkProbe.request();
    }
  } else {
    probe = probeOrKind;
  }
  try {
    return await flashStm32Binary(probe, bytes, { baseAddress, onProgress });
  } finally {
    if (owned && probe) await probe.close();
  }
}
