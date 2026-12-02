// Expand a compile_commands.json entry's @response files into a flat argv.
// Usage: node tools/expand-cc.mjs <compile_commands.json> <match-substring> > argv.json
import { readFileSync } from 'node:fs';

const [, , dbPath, match] = process.argv;
const db = JSON.parse(readFileSync(dbPath, 'utf8'));
const entry = db.find((e) => e.file.endsWith(match) || e.command?.includes(match));
if (!entry) throw new Error(`no entry matching ${match}`);

const expand = (args) => args.flatMap((a) => {
  if (!a.startsWith('@')) return [a];
  const p = a.slice(1);
  const text = readFileSync(p, 'utf8');
  // Response files here are whitespace-separated flag lists (one per line or
  // space-separated); quotes are used for values with spaces.
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? m[3]);
  return expand(out);
});

const argv = expand(entry.arguments ?? entry.command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g).map((s) => s.replace(/^"|"$/g, '')));
process.stdout.write(JSON.stringify({ file: entry.file, directory: entry.directory, argv }, null, 2) + '\n');
