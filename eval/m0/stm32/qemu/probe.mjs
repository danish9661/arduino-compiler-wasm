#!/usr/bin/env node
// Real QEMU runner probe. Spawns /usr/bin/qemu-system-arm, loads an ELF with
// -kernel, captures every USART channel, and (optionally) reads peripheral
// state over QMP. NEVER invents output: if the guest is stuck, serial.txt is
// empty and needles.json reports false. No verdict is written.
//
//   node probe.mjs --elf qemu-canary.elf --machine netduinoplus2 \
//       --out evidence/canary --seconds 3 --telemetry
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const QEMU = '/usr/bin/qemu-system-arm';
const NEEDLES_PATH = '/home/danish1075/Pictures/wasm-compiler/eval/fixtures/needles.json';

function parseArgs() {
  const a = process.argv.slice(2);
  const o = { seconds: 3, trace: false, telemetry: false };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--elf') o.elf = a[++i];
    else if (a[i] === '--machine') o.machine = a[++i];
    else if (a[i] === '--out') o.out = a[++i];
    else if (a[i] === '--seconds') o.seconds = Number(a[++i]);
    else if (a[i] === '--trace') o.trace = true;
    else if (a[i] === '--telemetry') o.telemetry = true;
    else throw new Error(`unknown argument ${a[i]}`);
  }
  if (!o.elf || !o.machine || !o.out) throw new Error('--elf, --machine and --out are required');
  o.elf = path.resolve(o.elf);
  o.out = path.resolve(o.out);
  return o;
}
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const must = (c, m) => { if (!c) throw new Error(m); };

function qmp(port) {
  let sock = null;
  let id = 0;
  const pending = new Map();
  let buf = '';
  function wire(s) {
    s.on('data', chunk => {
      buf += chunk.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id != null && pending.has(msg.id)) {
          pending.get(msg.id)(msg); pending.delete(msg.id);
        }
      }
    });
  }
  const ready = (async () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        sock = await new Promise((resolve, reject) => {
          const s = net.connect(port, '127.0.0.1');
          s.once('connect', () => resolve(s));
          s.once('error', reject);
        });
        wire(sock);
        return;
      } catch {
        await sleep(100);
      }
    }
    throw new Error(`QMP server did not accept a connection on port ${port}`);
  })();
  const call = (execute, args = {}) => new Promise((resolve, reject) => {
    const key = ++id;
    pending.set(key, msg => msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.return));
    sock.write(JSON.stringify({ execute, arguments: args, id: key }) + '\n');
    setTimeout(() => { if (pending.has(key)) { pending.delete(key); reject(new Error(`qmp timeout: ${execute}`)); } }, 4000);
  });
  return { ready, call, close: () => { if (sock) sock.destroy(); } };
}

async function main() {
  const o = parseArgs();
  must(fs.existsSync(o.elf), `ELF not found: ${o.elf}`);
  must(fs.existsSync(QEMU), `QEMU not found: ${QEMU}`);
  fs.mkdirSync(o.out, { recursive: true });
  const shaBefore = sha(o.elf);

  const ports = [];
  for (let i = 0; i < 3; i++) ports.push(path.join(o.out, `uart${i}.txt`));
  ports.forEach(p => { try { fs.unlinkSync(p); } catch {} });

  const port = 40000 + (process.pid % 20000);
  const args = ['-M', o.machine, '-kernel', o.elf, '-nographic', '-monitor', 'none',
    ...ports.flatMap(p => ['-serial', `file:${p}`])];
  if (o.trace) args.push('-d', 'in_asm', '-D', path.join(o.out, 'trace.log'));
  if (o.telemetry) args.push('-qmp', `tcp:127.0.0.1:${port},server`);

  const child = spawn(QEMU, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  process.once('exit', () => { try { child.kill('SIGKILL'); } catch {} });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  child.stdout.resume();

  let peripheral = null;
  if (o.telemetry) {
    const q = qmp(port);
    await q.ready;
    await q.call('qmp_capabilities');
    await sleep(Math.max(400, o.seconds * 500));
    const registers = {};
    const isF1 = ['netduino2', 'stm32vldiscovery'].includes(o.machine);
    const map = isF1 ? {
      RCC_CR: '0x40021000', RCC_CFGR: '0x40021004',
      USART1_SR: '0x40013800', USART1_BRR: '0x40013808', USART1_CR1: '0x4001380c',
    } : {
      RCC_CR: '0x40023800', RCC_CFGR: '0x40023808',
      USART2_SR: '0x40004400', USART2_BRR: '0x40004408', USART2_CR1: '0x4000440c',
    };
    for (const [name, addr] of Object.entries(map)) {
      try {
        const r = await q.call('human-monitor-command', { 'command-line': `xp/1wx ${addr}` });
        const m = String(r || '').match(/(0x[0-9a-f]+)/i);
        registers[name] = m ? m[1] : String(r || '').trim();
      } catch (e) { registers[name] = `error: ${e.message}`; }
    }
    peripheral = { registers };
    q.close();
  }
  await sleep(o.seconds * 1000);
  child.kill('SIGTERM');
  await new Promise(r => child.once('close', r));

  const channels = ports.map((p, i) => ({
    index: i,
    bytes: fs.existsSync(p) ? fs.readFileSync(p).length : 0,
  }));
  const chosen = channels.find(c => c.bytes > 0);
  const serial = chosen ? fs.readFileSync(ports[chosen.index], 'utf8') : '';
  fs.writeFileSync(path.join(o.out, 'serial.txt'), serial);

  const needlesDoc = JSON.parse(fs.readFileSync(NEEDLES_PATH, 'utf8'));
  const expected = needlesDoc.familyOverrides?.stm32?.blink || needlesDoc.sketches?.blink || [];
  const needles = {};
  for (const token of expected) {
    if (!needlesDoc.quotedTokens.includes(token)) throw new Error(`needle ${token} is not in the exact vocabulary`);
    needles[token] = serial.includes(token);
  }
  fs.writeFileSync(path.join(o.out, 'needles.json'), JSON.stringify(needles, null, 2) + '\n');

  const telemetry = {
    schema: 1,
    runner: 'qemu-system-arm',
    qemuVersion: '10.1.5',
    machine: o.machine,
    kernel: path.basename(o.elf),
    kernelSha256Before: shaBefore,
    kernelSha256After: sha(o.elf),
    runSeconds: o.seconds,
    uartChannels: channels,
    uartCapturedFrom: chosen ? `serial_hd(${chosen.index})` : null,
    peripheral,
    qemuStderrTail: stderr.split(/\r?\n/).filter(Boolean).slice(-4),
    banner: 'PROBE ONLY — no verdict; QEMU-adapted firmware is not the unmodified board firmware',
  };
  fs.writeFileSync(path.join(o.out, 'telemetry.json'), JSON.stringify(telemetry, null, 2) + '\n');
  console.log(`${o.machine}: serial=${serial.length} bytes needles=${JSON.stringify(needles)} uart=${telemetry.uartCapturedFrom || 'none'}`);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
