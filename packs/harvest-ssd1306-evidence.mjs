#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Harvest the REAL arduino-cli link evidence for the SSD1306 canary so the
// offline regression test can re-link without network or scratch.
// Writes only into this worktree under eval/pack100/ssd1306/<tag>/evidence/.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRATCH = path.join(OUT, 'scratch');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
};

const USER_LIBS = new Set(['Adafruit_SSD1306', 'Adafruit_GFX_Library', 'Adafruit_BusIO', 'Wire', 'SPI']);

const SPECS = [
  { tag: 'f1', slug: 'stm32-genf1-bluepill-f103c8', fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
    flagsHash: '5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377' },
  { tag: 'f411', slug: 'stm32-nucleo64-nucleo-f411re', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    flagsHash: '7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7' },
];

function tokens(line) {
  // The arduino-cli link line has no quoted arguments containing spaces in
  // this recipe; split on whitespace and assert that assumption explicitly.
  if (/"|'/.test(line)) throw new Error('unexpected quoted argument in link line');
  return line.trim().split(/\s+/);
}

for (const spec of SPECS) {
  const log = fs.readFileSync(path.join(SCRATCH, `${spec.tag}-verbose.log`), 'utf8');
  const line = log.split(/\r?\n/).find((l) => l.startsWith(`${HOME_DIR}/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc`)
    && /\s-o\s+\S+\.elf/.test(l));
  if (!line) throw new Error(`${spec.tag}: real link line not found`);
  const buildRoot = fs.realpathSync(path.join(SCRATCH, `ref-${spec.tag}-verbose`));
  const toolchain = line.split(' ')[0];
  const argv = tokens(line);
  const inputs = [];
  const rewritten = [];
  const libObjectTokens = [];
  for (const tok of argv) {
    if (tok === toolchain) { rewritten.push('{{CXX}}'); continue; }
    if (tok.includes(buildRoot + path.sep) && !tok.startsWith(buildRoot + path.sep)) {
      // -Wl,-Map,<path> embeds the build dir inside one argument.
      rewritten.push(tok.replaceAll(buildRoot, '{{BUILD}}'));
      continue;
    }
    if (tok.startsWith(buildRoot + path.sep)) {
      const rel = path.relative(buildRoot, tok).split(path.sep).join('/');
      if (rel === 'ssd1306.ino.elf' || rel === 'ssd1306.ino.map' || rel.endsWith('.bin') || rel.endsWith('.hex')) {
        rewritten.push(`{{BUILD}}/${rel}`);
        continue;
      }
      if (/^libraries\//.test(rel) && USER_LIBS.has(rel.split('/')[1])) {
        // Only the five selected user libraries come from the packs. The
        // core's SrcWrapper objects remain real harvested evidence inputs.
        libObjectTokens.push({ rel, token: `{{LIBOBJ}}/${path.basename(rel)}` });
        rewritten.push(`{{LIBOBJ}}/${path.basename(rel)}`);
        continue;
      }
      const dst = path.join(OUT, 'eval/pack100/ssd1306', spec.tag, 'evidence', rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(tok, dst);
      inputs.push({ rel, sha256: sha256(fs.readFileSync(tok)), bytes: fs.statSync(tok).size });
      rewritten.push(`{{BUILD}}/${rel}`);
      continue;
    }
    if (tok.startsWith(`${HOME_DIR}/`) && fs.existsSync(tok) && fs.statSync(tok).isFile()) {
      inputs.push({ abs: tok, sha256: sha256(fs.readFileSync(tok)), bytes: fs.statSync(tok).size });
    }
    rewritten.push(tok);
  }
  const mapPath = path.join(buildRoot, 'ssd1306.ino.map');
  const elfPath = path.join(buildRoot, 'ssd1306.ino.elf');
  const refCc = readJson(path.join(buildRoot, 'compile_commands.json'));
  const refLibObjs = refCc.filter((e) => /\/libraries\/(Adafruit_SSD1306|Adafruit_GFX_Library|Adafruit_BusIO|Wire|SPI)\//.test(e.file)).map((e) => {
    const obj = e.arguments[e.arguments.indexOf('-o') + 1];
    return { rel: path.relative(buildRoot, obj).split(path.sep).join('/'), sha256: sha256(fs.readFileSync(obj)), bytes: fs.statSync(obj).size };
  });
  const evidence = {
    schema: 1, tag: spec.tag, slug: spec.slug, fqbn: spec.fqbn, flagsHash: spec.flagsHash,
    generatedAt: new Date().toISOString(),
    cxx: toolchain, cxxSha256: sha256(fs.readFileSync(toolchain)),
    argv: rewritten,
    inputs,
    libObjectTokens,
    referenceLibraryObjects: refLibObjs,
    reference: {
      mapSha256: sha256(fs.readFileSync(mapPath)),
      elfSha256: sha256(fs.readFileSync(elfPath)),
      elfBytes: fs.statSync(elfPath).size,
      beginSymbolDefinition: 'libraries/Adafruit_SSD1306/Adafruit_SSD1306.cpp.o',
      sketchUndefined: ['Adafruit_SSD1306::begin(unsigned char, unsigned char, bool, bool)',
        'Adafruit_SSD1306::display()', 'Adafruit_SSD1306::Adafruit_SSD1306(unsigned char, unsigned char, TwoWire*, signed char, unsigned long, unsigned long)'],
    },
    canary: fs.readFileSync(path.join(SCRATCH, 'sketches/ssd1306/ssd1306.ino'), 'utf8'),
    note: 'Real arduino-cli canary: Wire+SPI+GFX+SSD1306+BusIO. argv is verbatim from --verbose; only build-dir paths are tokenised. No flag is hand-written.',
  };
  writeJson(path.join(OUT, 'eval/pack100/ssd1306', spec.tag, 'link-evidence.json'), evidence);
  console.log(`${spec.tag}: ${inputs.length} hashed inputs, ${refLibObjs.length} reference library objects, ${rewritten.length} argv tokens`);
}
