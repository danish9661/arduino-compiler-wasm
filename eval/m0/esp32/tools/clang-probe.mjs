// Try the harvested sketch argv through clang for a given -target.
// Usage: node tools/clang-probe.mjs <argv.json> <target> <out.o> <logfile> [drop,...]
// "drop" is a comma-separated list of exact argv tokens to remove (§7 drops only).
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const [, , argvPath, target, outObj, logPath, dropsArg = ''] = process.argv;
const a = JSON.parse(readFileSync(argvPath, 'utf8'));
const drop = new Set(dropsArg.split(',').filter(Boolean));
let argv = a.argv.slice(1)
  .filter((x) => x !== '-MMD' && x !== '-o' && x !== a.argv.at(-1) && !drop.has(x));
// -D values with embedded quotes survive as single tokens from the CC DB.
const extra = (process.env.EXTRA || '').split(/\s+/).filter(Boolean);
argv = ['-target', target, ...extra, ...argv, '-o', outObj];
const cmd = ['/usr/bin/clang++', ...argv];
const r = spawnSync(cmd[0], cmd.slice(1), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const log = `$ ${cmd.map((x) => JSON.stringify(x)).join(' ')}\n[exit ${r.status}]\n${r.stdout || ''}${r.stderr || ''}`;
writeFileSync(logPath, log);
console.log(`target=${target} exit=${r.status} log=${logPath}`);
console.log((r.stderr || '').split('\n').slice(0, 12).join('\n'));
